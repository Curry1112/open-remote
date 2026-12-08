import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const schemaV1 = `
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_tokens (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL, address TEXT NOT NULL,
      network TEXT NOT NULL CHECK(network IN ('easytier','tailscale','manual')),
      owner_id TEXT NOT NULL REFERENCES users(id), token_hash TEXT NOT NULL UNIQUE,
      last_seen INTEGER, created_at INTEGER NOT NULL, deleted_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS device_access (
      device_id TEXT NOT NULL REFERENCES devices(id), user_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY(device_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS share_codes (
      code_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id), expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
      requester_id TEXT NOT NULL REFERENCES users(id),
      device_name TEXT NOT NULL, address TEXT NOT NULL,
      network TEXT NOT NULL CHECK(network IN ('easytier','tailscale','manual')),
      status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','ended')),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), action TEXT NOT NULL,
      actor_type TEXT NOT NULL, actor_id TEXT NOT NULL, device_id TEXT, session_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_pending ON sessions(status, created_at);
    CREATE INDEX IF NOT EXISTS sessions_requester ON sessions(requester_id);
    CREATE INDEX IF NOT EXISTS devices_owner ON devices(owner_id);
    CREATE INDEX IF NOT EXISTS audit_user ON audit_events(user_id, created_at);
  `;
const migrationV1ToV2 = `
    ALTER TABLE devices ADD COLUMN network_generation INTEGER
      CHECK(network_generation IS NULL OR (typeof(network_generation) = 'integer' AND network_generation BETWEEN 1 AND 9007199254740991));
    ALTER TABLE devices ADD COLUMN network_sequence INTEGER NOT NULL DEFAULT 0
      CHECK(typeof(network_sequence) = 'integer' AND network_sequence BETWEEN 0 AND 9007199254740991);
    ALTER TABLE devices ADD COLUMN network_closed INTEGER NOT NULL DEFAULT 0
      CHECK(typeof(network_closed) = 'integer' AND network_closed IN (0, 1));
  `;
const objectsSql = "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name";
const schemaObjects = (source: string, migration?: string) => {
  const db = new DatabaseSync(':memory:');
  try { db.exec(source); if (migration) db.exec(migration); return JSON.stringify(db.prepare(objectsSql).all()); }
  finally { db.close(); }
};
const expectedV1 = schemaObjects(schemaV1);
const expectedV2 = schemaObjects(schemaV1, migrationV1ToV2);

export function applyV1ToV2(db: DatabaseSync) {
  db.exec(migrationV1ToV2);
  db.exec('PRAGMA user_version = 2;');
}

function checkDatabase(db: DatabaseSync) {
  const version = db.prepare('PRAGMA user_version').get()!.user_version;
  if (version !== 0 && version !== 1 && version !== 2) throw new Error(`Unsupported database version ${version}; use a compatible server or restore a complete backup`);
  const objects = db.prepare(objectsSql).all();
  const empty = objects.length === 0;
  const actual = JSON.stringify(objects);
  const valid = (version === 2 && actual === expectedV2) ||
    ((version === 0 || version === 1) && actual === expectedV1);
  if (!valid && !(version === 0 && empty)) {
    throw new Error('Unsupported database schema; use a compatible server or restore a complete backup');
  }
  return { version, empty };
}

export function openDatabase(path: string): DatabaseSync {
  // Read-only inspection must not recover an incompatible file's hot rollback journal.
  if (path !== ':memory:' && existsSync(path)) {
    const probe = new DatabaseSync(path, { readOnly: true });
    try { checkDatabase(probe); } finally { probe.close(); }
  }
  const db = new DatabaseSync(path);
  try {
    const { version } = checkDatabase(db);
    db.exec('PRAGMA busy_timeout = 5000;');
    if (version === 0 || version === 1) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = checkDatabase(db);
        if (current.version === 0 || current.version === 1) {
          if (current.empty) db.exec(schemaV1);
          applyV1ToV2(db);
        }
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* preserve the migration error */ }
        throw error;
      }
    }
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
