import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/index.js';
import { openDatabase } from '../src/database.js';

// Historical schema, with the same newline cooking as the original JavaScript template literal.
const legacySchema = (await readFile(new URL('./fixtures/legacy-schema.sql', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const objectsSql = "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name";
const tables = ['users', 'auth_tokens', 'devices', 'device_access', 'share_codes', 'sessions', 'audit_events'];
const inviteCode = 'database-safety-test-invite';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'open-remote-database-'));
  const databasePath = join(dir, 'test.sqlite');
  const apps: Awaited<ReturnType<typeof createApp>>[] = [];
  t.after(async () => {
    for (const app of apps) await app.close();
    const target = resolve(dir);
    assert.equal(dirname(target).toLowerCase(), resolve(tmpdir()).toLowerCase());
    assert.ok(basename(target).startsWith('open-remote-database-'));
    await rm(target, { recursive: true, force: true });
  });
  return {
    databasePath,
    async open() {
      const app = await createApp({ databasePath, inviteCode });
      apps.push(app);
      return app;
    },
    seed(sql: string) {
      const db = new DatabaseSync(databasePath);
      try { db.exec(sql); } finally { db.close(); }
    },
  };
}

function snapshot(databasePath: string, includeRows = false) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return {
      version: db.prepare('PRAGMA user_version').get()!.user_version,
      journal: db.prepare('PRAGMA journal_mode').get()!.journal_mode,
      objects: db.prepare(objectsSql).all(),
      rows: includeRows ? tables.map(name => db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()) : [],
    };
  } finally { db.close(); }
}

test('new disk database is stamped version 1 with the original tables and indexes', async t => {
  const f = await fixture(t);
  const app = await f.open();
  assert.equal((await app.inject('/health')).statusCode, 200);
  await app.close();
  const saved = snapshot(f.databasePath);
  assert.equal(saved.version, 1);
  assert.equal(saved.journal, 'wal');
  assert.equal(saved.objects.filter(row => row.type === 'table').length, 7);
  assert.equal(saved.objects.filter(row => row.type === 'index').length, 4);
});

test('memory database is versioned and keeps connection constraints', () => {
  const db = openDatabase(':memory:');
  try {
    assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 1);
    assert.equal(db.prepare('PRAGMA foreign_keys').get()!.foreign_keys, 1);
    assert.equal(db.prepare('PRAGMA busy_timeout').get()!.timeout, 5000);
    assert.throws(() => db.exec("INSERT INTO auth_tokens VALUES ('orphan', 'missing-user', 9999999999999, 1)"), /FOREIGN KEY constraint failed/);
  } finally { db.close(); }
});

test('empty unversioned disk database initializes normally', async t => {
  const f = await fixture(t);
  f.seed('PRAGMA user_version = 0');
  const app = await f.open();
  await app.close();
  assert.equal(snapshot(f.databasePath).version, 1);
});

test('exact legacy database adoption preserves every table and stored object', async t => {
  const f = await fixture(t);
  f.seed(`${legacySchema}
    INSERT INTO users VALUES ('owner', 'owner', 'hash-1', 'salt-1', 1), ('guest', 'guest', 'hash-2', 'salt-2', 2);
    INSERT INTO auth_tokens VALUES ('user-token-hash', 'owner', 9999999999999, 1);
    INSERT INTO devices VALUES ('host', 'Legacy host', 'windows', 'host.test', 'manual', 'owner', 'device-token-hash', 3, 1, NULL);
    INSERT INTO device_access VALUES ('host', 'guest');
    INSERT INTO share_codes VALUES ('share-code-hash', 'host', 9999999999999);
    INSERT INTO sessions VALUES ('session', 'host', 'guest', 'Original host', 'old-host.test', 'easytier', 'approved', 1, 2);
    INSERT INTO audit_events VALUES ('event', 'owner', 'session.approved', 'device', 'host', 'host', 'session', 3);
  `);
  const before = snapshot(f.databasePath, true);
  assert.equal(before.version, 0);
  const app = await f.open();
  await app.close();
  const after = snapshot(f.databasePath, true);
  assert.equal(after.version, 1);
  assert.equal(after.journal, 'wal');
  assert.deepEqual(after.objects, before.objects);
  assert.deepEqual(after.rows, before.rows);
});

test('version 1 reopens with SQLite statistics', async t => {
  const f = await fixture(t);
  const app = await f.open();
  await app.close();
  f.seed('ANALYZE');
  const reopened = await f.open();
  await reopened.close();
  assert.equal(snapshot(f.databasePath).version, 1);
});

const rejected = [
  { name: 'newer version', schema: legacySchema, version: 2 },
  { name: 'negative version', schema: legacySchema, version: -1 },
  { name: 'empty version 1', schema: '', version: 1 },
  { name: 'unrelated unversioned database', schema: 'CREATE TABLE unrelated (value TEXT)', version: 0 },
  { name: 'partial legacy schema', schema: legacySchema.slice(0, legacySchema.indexOf('    CREATE TABLE IF NOT EXISTS auth_tokens')), version: 0 },
  { name: 'extra trigger', schema: `${legacySchema} CREATE TRIGGER extra_trigger AFTER INSERT ON users BEGIN DELETE FROM auth_tokens; END;`, version: 1 },
  { name: 'extra view', schema: `${legacySchema} CREATE VIEW extra_view AS SELECT username FROM users;`, version: 0 },
  { name: 'extra index', schema: `${legacySchema} CREATE INDEX extra_index ON devices(name);`, version: 0 },
  { name: 'changed foreign key', schema: legacySchema.replace('owner_id TEXT NOT NULL REFERENCES users(id)', 'owner_id TEXT NOT NULL'), version: 0 },
  { name: 'changed CHECK literal', schema: legacySchema.replace("'manual'", "'Manual'"), version: 1 },
  { name: 'removed UNIQUE', schema: legacySchema.replace('username TEXT NOT NULL UNIQUE', 'username TEXT NOT NULL'), version: 0 },
  { name: 'reordered columns', schema: legacySchema.replace('id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE', 'username TEXT NOT NULL UNIQUE, id TEXT PRIMARY KEY'), version: 0 },
  { name: 'extra column', schema: legacySchema.replace('device_id TEXT, session_id TEXT,', 'device_id TEXT, session_id TEXT, extra TEXT,'), version: 1 },
  { name: 'changed named index', schema: legacySchema.replace('sessions_requester ON sessions(requester_id)', 'sessions_requester ON sessions(device_id)'), version: 0 },
];

for (const { name, schema, version } of rejected) {
  test(`rejects ${name} without changing the main database`, async t => {
    const f = await fixture(t);
    f.seed(`${schema}; PRAGMA user_version = ${version};`);
    const before = snapshot(f.databasePath);
    const bytes = await readFile(f.databasePath);
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(f.open, /Unsupported database (version|schema)/);
      assert.deepEqual(await readFile(f.databasePath), bytes);
      assert.deepEqual(snapshot(f.databasePath), before);
    }
  });
}

test('read-only preflight refuses hot-journal recovery without changing the incompatible database', async t => {
  const f = await fixture(t);
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA journal_mode = DELETE; PRAGMA cache_size = 8; CREATE TABLE unrelated (value BLOB); INSERT INTO unrelated VALUES (zeroblob(300000)); PRAGMA user_version = 2;');
    db.exec('BEGIN IMMEDIATE; UPDATE unrelated SET value = zeroblob(400000);');
    process.exit(0);
  `, f.databasePath], { stdio: ['ignore', 'pipe', 'pipe'] });
  const bytes = await readFile(f.databasePath);
  const journalPath = `${f.databasePath}-journal`;
  const journal = await readFile(journalPath);
  assert.deepEqual(journal.subarray(0, 8), Buffer.from([0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]));
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(f.open, /readonly database/);
    assert.deepEqual(await readFile(f.databasePath), bytes);
    assert.deepEqual(await readFile(journalPath), journal);
  }
});
