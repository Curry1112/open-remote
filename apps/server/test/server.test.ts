import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/index.js';

const password = 'a-long-test-password-73!';
const inviteCode = 'test-registration-invite';
const headers = (token: string) => ({ authorization: `Bearer ${token}` });

async function fixture(t: TestContext, options: Pick<Parameters<typeof createApp>[0], 'trustProxy' | 'fileRelay'> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'open-remote-server-'));
  const databasePath = join(dir, 'test.sqlite');
  let clock = Date.parse('2026-12-06T12:00:00Z');
  let app = await createApp({ databasePath, inviteCode, now: () => clock, ...options });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  return {
    get app() { return app; }, databasePath,
    advance(ms: number) { clock += ms; },
    async reopen() { await app.close(); app = await createApp({ databasePath, inviteCode, now: () => clock, ...options }); },
    async register(username: string) {
      const r = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { username, password, inviteCode } });
      assert.equal(r.statusCode, 201, r.body);
      return r.json<{ token: string; user: { id: string; username: string } }>();
    },
    async device(token: string, name = 'Desktop') {
      const r = await app.inject({ method: 'POST', url: '/v1/devices', headers: headers(token), payload: { name, platform: 'windows', address: 'host.example.test', network: 'easytier' } });
      assert.equal(r.statusCode, 201, r.body);
      return r.json<{ device: { id: string; ownerId: string; online: boolean; lastSeen: string | null }; deviceToken: string }>();
    },
    async beat(device: { device: { id: string }; deviceToken: string }) {
      const r = await app.inject({ method: 'POST', url: `/v1/devices/${device.device.id}/heartbeat`, headers: headers(device.deviceToken) });
      assert.equal(r.statusCode, 200, r.body);
      return r.json();
    },
    async grant(ownerToken: string, guestToken: string, deviceId: string) {
      const r = await app.inject({ method: 'POST', url: `/v1/devices/${deviceId}/share`, headers: headers(ownerToken), payload: {} });
      assert.equal(r.statusCode, 200, r.body);
      const { code } = r.json();
      const claimed = await app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(guestToken), payload: { code } });
      assert.equal(claimed.statusCode, 200, claimed.body);
      return code as string;
    },
    async request(token: string, deviceId: string) {
      const r = await app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(token), payload: { deviceId } });
      assert.equal(r.statusCode, 201, r.body);
      return r.json().session;
    },
  };
}

test('health is public but registration requires the configured invite', async t => {
  const f = await fixture(t);
  assert.equal((await f.app.inject('/health')).statusCode, 200);
  assert.equal((await f.app.inject('/v1/me')).statusCode, 401);
  const denied = await f.app.inject({ method: 'POST', url: '/v1/auth/register', payload: { username: 'alice', password, inviteCode: 'wrong' } });
  assert.equal(denied.statusCode, 403);
  assert.equal(typeof denied.json().message, 'string');
  const alice = await f.register('Alice');
  assert.equal(alice.user.username, 'alice');
  assert.deepEqual((await f.app.inject({ url: '/v1/me', headers: headers(alice.token) })).json(), { user: alice.user });
});

test('accounts and bearer sessions persist without plaintext passwords or tokens', async t => {
  const f = await fixture(t);
  const alice = await f.register('alice');
  await f.register('bob');
  const db = new DatabaseSync(f.databasePath, { readOnly: true });
  const rows = db.prepare('SELECT * FROM users ORDER BY username').all();
  const stored = JSON.stringify({ users: rows, tokens: db.prepare('SELECT * FROM auth_tokens').all() });
  db.close();
  assert.ok(!stored.includes(password));
  assert.ok(!stored.includes(alice.token));
  assert.notEqual(rows[0].password_salt, rows[1].password_salt);
  assert.notEqual(rows[0].password_hash, rows[1].password_hash);
  await f.reopen();
  assert.equal((await f.app.inject({ url: '/v1/me', headers: headers(alice.token) })).statusCode, 200);
  const login = await f.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'ALICE', password } });
  assert.equal(login.statusCode, 200);
  assert.equal(login.json().user.id, alice.user.id);
  assert.notEqual(login.json().token, alice.token);
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'alice', password: 'incorrect' } })).statusCode, 401);
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/auth/register', payload: { username: 'alice', password, inviteCode } })).statusCode, 409);
});

test('logout invalidates only that token and login sessions expire', async t => {
  const f = await fixture(t);
  const alice = await f.register('alice');
  const second = (await f.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'alice', password } })).json().token;
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: headers(alice.token) })).statusCode, 200);
  assert.equal((await f.app.inject({ url: '/v1/me', headers: headers(alice.token) })).statusCode, 401);
  assert.equal((await f.app.inject({ url: '/v1/me', headers: headers(second) })).statusCode, 200);
  f.advance(7 * 24 * 60 * 60 * 1000);
  assert.equal((await f.app.inject({ url: '/v1/me', headers: headers(second) })).statusCode, 401);
});

test('devices are isolated and only their owner may update or remove them', async t => {
  const f = await fixture(t);
  const alice = await f.register('alice'); const bob = await f.register('bob');
  const d = await f.device(alice.token);
  assert.equal(d.device.online, false); assert.equal(d.device.lastSeen, null);
  assert.deepEqual((await f.app.inject({ url: '/v1/devices', headers: headers(bob.token) })).json().devices, []);
  assert.equal((await f.app.inject({ method: 'PATCH', url: `/v1/devices/${d.device.id}`, headers: headers(bob.token), payload: { name: 'stolen' } })).statusCode, 404);
  const changed = await f.app.inject({ method: 'PATCH', url: `/v1/devices/${d.device.id}`, headers: headers(alice.token), payload: { name: 'Renamed', address: '100.64.0.2', network: 'tailscale' } });
  assert.equal(changed.statusCode, 200); assert.equal(changed.json().device.name, 'Renamed');
  assert.equal(changed.json().device.ownerId, alice.user.id);
  assert.ok(!changed.body.includes(d.deviceToken));
  assert.equal((await f.app.inject({ method: 'DELETE', url: `/v1/devices/${d.device.id}`, headers: headers(bob.token) })).statusCode, 404);
  assert.equal((await f.app.inject({ method: 'DELETE', url: `/v1/devices/${d.device.id}`, headers: headers(alice.token) })).statusCode, 200);
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/devices/${d.device.id}/heartbeat`, headers: headers(d.deviceToken) })).statusCode, 401);
});

test('device tokens are scoped to one heartbeat and cannot authenticate as users', async t => {
  const f = await fixture(t); const alice = await f.register('alice');
  const d = await f.device(alice.token); const other = await f.device(alice.token, 'Other');
  for (const url of ['/v1/me', '/v1/devices', '/v1/sessions', '/v1/audit']) {
    assert.equal((await f.app.inject({ url, headers: headers(d.deviceToken) })).statusCode, 401);
  }
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/devices/${other.device.id}/heartbeat`, headers: headers(d.deviceToken) })).statusCode, 401);
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/devices/${d.device.id}/heartbeat`, headers: headers(alice.token) })).statusCode, 401);
  assert.equal((await f.beat(d)).device.online, true);
  f.advance(44_999);
  assert.equal((await f.app.inject({ url: '/v1/devices', headers: headers(alice.token) })).json().devices[0].online, true);
  f.advance(1);
  assert.equal((await f.app.inject({ url: '/v1/devices', headers: headers(alice.token) })).json().devices[0].online, false);
});

test('share codes grant access without transferring ownership and are single use', async t => {
  const f = await fixture(t); const alice = await f.register('alice'); const bob = await f.register('bob'); const carol = await f.register('carol');
  const d = await f.device(alice.token);
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/devices/${d.device.id}/share`, headers: headers(bob.token), payload: {} })).statusCode, 404);
  const code = await f.grant(alice.token, bob.token, d.device.id);
  const devices = (await f.app.inject({ url: '/v1/devices', headers: headers(bob.token) })).json().devices;
  assert.equal(devices.length, 1); assert.equal(devices[0].ownerId, alice.user.id);
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(carol.token), payload: { code } })).statusCode, 404);
  assert.equal((await f.app.inject({ method: 'PATCH', url: `/v1/devices/${d.device.id}`, headers: headers(bob.token), payload: { name: 'stolen' } })).statusCode, 404);
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(bob.token), payload: { deviceId: d.device.id } })).statusCode, 409);
});

test('share expiry and concurrent claims never authorize a second user', async t => {
  const f = await fixture(t); const alice = await f.register('alice'); const bob = await f.register('bob'); const carol = await f.register('carol');
  const d = await f.device(alice.token);
  const share = () => f.app.inject({ method: 'POST', url: `/v1/devices/${d.device.id}/share`, headers: headers(alice.token), payload: { expiresInMinutes: 1 } });
  const old = (await share()).json().code; f.advance(60_000);
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(bob.token), payload: { code: old } })).statusCode, 404);
  const fresh = (await share()).json().code;
  const results = await Promise.all([bob, carol].map(u => f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(u.token), payload: { code: fresh } })));
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 404]);
});

test('session requests need target approval and device credentials cannot approve other targets', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const guest = await f.register('guest'); const outsider = await f.register('outsider');
  const d = await f.device(owner.token); const other = await f.device(owner.token, 'Other');
  await f.beat(d); await f.grant(owner.token, guest.token, d.device.id);
  const session = await f.request(guest.token, d.device.id);
  assert.equal(session.status, 'pending'); assert.equal(session.requesterName, 'guest');
  assert.equal((await f.app.inject({ url: '/v1/sessions', headers: headers(outsider.token) })).json().sessions.length, 0);
  const decide = (token: string, approve = true) => f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(token), payload: { approve } });
  assert.equal((await decide(guest.token)).statusCode, 404);
  assert.equal((await decide(outsider.token)).statusCode, 404);
  assert.equal((await decide(other.deviceToken)).statusCode, 404);
  assert.equal((await f.beat(d)).requests[0].id, session.id);
  const approved = await decide(d.deviceToken);
  assert.equal(approved.statusCode, 200); assert.equal(approved.json().session.status, 'approved');
  assert.equal((await decide(owner.token, false)).statusCode, 409);
  await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/end`, headers: headers(guest.token) });
  const another = await f.request(guest.token, d.device.id);
  const rejected = await f.app.inject({ method: 'POST', url: `/v1/sessions/${another.id}/decision`, headers: headers(owner.token), payload: { approve: false } });
  assert.equal(rejected.json().session.status, 'rejected');
});

test('one requester cannot create duplicate active requests for a device', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const guest = await f.register('guest');
  const d = await f.device(owner.token); await f.beat(d); await f.grant(owner.token, guest.token, d.device.id);
  const session = await f.request(guest.token, d.device.id);
  const repeat = () => f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: d.device.id } });
  assert.equal((await repeat()).statusCode, 409);
  await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(owner.token), payload: { approve: true } });
  assert.equal((await repeat()).statusCode, 409);
  const events = (await f.app.inject({ url: '/v1/audit', headers: headers(owner.token) })).json().events;
  assert.equal(events.filter((e: { action: string }) => e.action === 'session.requested').length, 1);
  await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/end`, headers: headers(guest.token) });
  assert.equal((await repeat()).statusCode, 201);
});

test('startup ends only legacy sessions with stale endpoints and audits them once', async t => {
  const f = await fixture(t, { fileRelay: { address: '203.0.113.10:9009', password: 'test-relay' } });
  const owner = await f.register('owner'), guest = await f.register('guest'), other = await f.register('other');
  const host = await f.device(owner.token);
  const deviceId = host.device.id;
  await f.beat(host);
  for (const user of [guest, other]) await f.grant(owner.token, user.token, deviceId);
  const stale = await f.request(guest.token, deviceId);
  const pending = await f.request(other.token, deviceId);
  const current = await f.request(owner.token, deviceId);
  for (const session of [stale, current]) {
    const result = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } });
    assert.equal(result.statusCode, 200);
  }

  // Older servers kept active snapshots across device address and network changes.
  const db = new DatabaseSync(f.databasePath);
  try {
    db.prepare("UPDATE sessions SET address = 'old.example.test' WHERE id = ?").run(stale.id);
    db.prepare("UPDATE sessions SET network = 'manual' WHERE id = ?").run(pending.id);
  } finally { db.close(); }
  await f.reopen();
  const post = (path: string, payload: object) => f.app.inject({ method: 'POST', url: `/v1/sessions/${stale.id}/${path}`, headers: headers(guest.token), payload });
  const clipboard = await post('clipboard', { text: 'blocked' });
  const file = await post('files', { name: 'file.bin', size: 1, sha256: 'a'.repeat(64) });
  assert.deepEqual([clipboard.statusCode, file.statusCode], [409, 409]);
  const sessions = (await f.app.inject({ url: '/v1/sessions', headers: headers(owner.token) })).json().sessions;
  assert.deepEqual(sessions, [
    { ...current, status: 'approved' },
    { ...pending, network: 'manual', status: 'ended' },
    { ...stale, address: 'old.example.test', status: 'ended' },
  ]);
  assert.equal((await f.request(guest.token, deviceId)).status, 'pending');
  await f.reopen();
  const events = (await f.app.inject({ url: '/v1/audit', headers: headers(owner.token) })).json().events;
  const ended = events.filter((e: { action: string }) => e.action === 'session.ended');
  assert.deepEqual(ended.map((e: { sessionId: string }) => e.sessionId).sort(), [stale.id, pending.id].sort());
});

test('session creation is limited to thirty requests per account per minute', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const guest = await f.register('guest');
  const d = await f.device(owner.token); await f.beat(d); await f.grant(owner.token, guest.token, d.device.id);
  for (let i = 0; i < 30; i++) {
    const session = await f.request(guest.token, d.device.id);
    const rejected = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(owner.token), payload: { approve: false } });
    assert.equal(rejected.statusCode, 200);
  }
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: d.device.id } })).statusCode, 429);
  await f.request(owner.token, d.device.id);
  const events = (await f.app.inject({ url: '/v1/audit', headers: headers(guest.token) })).json().events;
  assert.equal(events.filter((e: { action: string }) => e.action === 'session.requested').length, 30);
});

test('pending requests expire at 120 seconds and cannot be approved afterwards', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const d = await f.device(owner.token); await f.beat(d);
  const session = await f.request(owner.token, d.device.id); f.advance(120_000);
  assert.deepEqual((await f.beat(d)).requests, []);
  const expired = (await f.app.inject({ url: '/v1/sessions', headers: headers(owner.token) })).json().sessions[0];
  assert.equal(expired.status, 'ended');
  const event = (await f.app.inject({ url: '/v1/audit', headers: headers(owner.token) })).json().events.find((e: { action: string }) => e.action === 'session.expired');
  assert.equal(event.actorType, 'system');
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(owner.token), payload: { approve: true } })).statusCode, 409);
});

test('only requester, target owner or target device can end a session', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const guest = await f.register('guest'); const outsider = await f.register('outsider');
  const d = await f.device(owner.token); await f.beat(d); await f.grant(owner.token, guest.token, d.device.id);
  const session = await f.request(guest.token, d.device.id);
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/end`, headers: headers(outsider.token) })).statusCode, 404);
  const ended = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/end`, headers: headers(guest.token) });
  assert.equal(ended.statusCode, 200); assert.equal(ended.json().session.status, 'ended');
  const next = await f.request(guest.token, d.device.id);
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${next.id}/end`, headers: headers(d.deviceToken) })).statusCode, 200);
});

test('only the owner can revoke an account, scoped to a single device and audit audience', async t => {
  const f = await fixture(t);
  const owner = await f.register('owner'), guest = await f.register('guest'), other = await f.register('other');
  const first = await f.device(owner.token), second = await f.device(owner.token);
  for (const host of [first, second]) {
    await f.grant(owner.token, guest.token, host.device.id);
    await f.grant(owner.token, other.token, host.device.id);
  }
  const remove = (token: string, id: string) => f.app.inject({
    method: 'DELETE', url: `/v1/devices/${first.device.id}/access/${id}`, headers: headers(token),
  });
  assert.equal((await remove(guest.token, other.user.id)).statusCode, 404);
  assert.equal((await remove(first.deviceToken, guest.user.id)).statusCode, 401);
  assert.equal((await remove(owner.token, owner.user.id)).statusCode, 404);
  assert.equal((await remove(owner.token, 'x'.repeat(65))).statusCode, 400);
  assert.equal((await remove(owner.token, guest.user.id)).statusCode, 200);
  assert.equal((await remove(owner.token, guest.user.id)).statusCode, 404);
  await f.reopen();
  const devices = async (token: string) => (await f.app.inject({ url: '/v1/devices', headers: headers(token) })).json().devices;
  assert.deepEqual((await devices(guest.token)).map((d: { id: string }) => d.id), [second.device.id]);
  const visible = await devices(other.token);
  assert.equal(visible.length, 2);
  assert.ok(visible.every((d: object) => !('sharedWith' in d)));
  for (const actor of [owner, guest, other]) {
    const events = (await f.app.inject({ url: '/v1/audit', headers: headers(actor.token) })).json().events;
    const revoked = events.filter((e: { action: string }) => e.action === 'device.user_revoked');
    assert.equal(revoked.length, actor === other ? 0 : 1);
  }
});

test('revocation removes grants, invalidates unused codes and ends shared sessions', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const guest = await f.register('guest'); const carol = await f.register('carol');
  const d = await f.device(owner.token); await f.beat(d); await f.grant(owner.token, guest.token, d.device.id);
  const sharedSession = await f.request(guest.token, d.device.id); const ownSession = await f.request(owner.token, d.device.id);
  await f.app.inject({ method: 'POST', url: `/v1/sessions/${sharedSession.id}/decision`, headers: headers(owner.token), payload: { approve: true } });
  const unused = (await f.app.inject({ method: 'POST', url: `/v1/devices/${d.device.id}/share`, headers: headers(owner.token), payload: {} })).json().code;
  assert.equal((await f.app.inject({ method: 'DELETE', url: `/v1/devices/${d.device.id}/access`, headers: headers(guest.token) })).statusCode, 404);
  assert.equal((await f.app.inject({ method: 'DELETE', url: `/v1/devices/${d.device.id}/access`, headers: headers(owner.token) })).statusCode, 200);
  assert.deepEqual((await f.app.inject({ url: '/v1/devices', headers: headers(guest.token) })).json().devices, []);
  const sessions = (await f.app.inject({ url: '/v1/sessions', headers: headers(owner.token) })).json().sessions;
  assert.equal(sessions.find((s: { id: string }) => s.id === sharedSession.id).status, 'ended');
  assert.equal(sessions.find((s: { id: string }) => s.id === ownSession.id).status, 'pending');
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(carol.token), payload: { code: unused } })).statusCode, 404);
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: d.device.id } })).statusCode, 404);
  await f.reopen();
  assert.deepEqual((await f.app.inject({ url: '/v1/devices', headers: headers(guest.token) })).json().devices, []);
});

test('deleting a device preserves ended session history but invalidates its credential', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const d = await f.device(owner.token); await f.beat(d);
  const session = await f.request(owner.token, d.device.id);
  assert.equal((await f.app.inject({ method: 'DELETE', url: `/v1/devices/${d.device.id}`, headers: headers(owner.token) })).statusCode, 200);
  const history = (await f.app.inject({ url: '/v1/sessions', headers: headers(owner.token) })).json().sessions;
  assert.equal(history[0].id, session.id); assert.equal(history[0].status, 'ended');
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/devices/${d.device.id}/heartbeat`, headers: headers(d.deviceToken) })).statusCode, 401);
});

test('revoked guests keep session snapshots without learning later device changes', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const guest = await f.register('guest');
  const d = await f.device(owner.token); await f.beat(d); await f.grant(owner.token, guest.token, d.device.id);
  const original = await f.request(guest.token, d.device.id);
  await f.app.inject({ method: 'DELETE', url: `/v1/devices/${d.device.id}/access`, headers: headers(owner.token) });
  await f.app.inject({ method: 'PATCH', url: `/v1/devices/${d.device.id}`, headers: headers(owner.token), payload: { name: 'Private renamed host', address: 'private-new-endpoint.test', network: 'tailscale' } });
  await f.reopen();
  const listing = await f.app.inject({ url: '/v1/sessions', headers: headers(guest.token) });
  const ending = await f.app.inject({ method: 'POST', url: `/v1/sessions/${original.id}/end`, headers: headers(guest.token) });
  assert.equal(listing.statusCode, 200); assert.equal(ending.statusCode, 200);
  for (const session of [listing.json().sessions[0], ending.json().session]) {
    assert.equal(session.status, 'ended');
    assert.equal(session.deviceName, original.deviceName);
    assert.equal(session.address, original.address);
    assert.equal(session.network, original.network);
  }
  assert.ok(!listing.body.includes('private-new-endpoint.test'));
  assert.ok(!ending.body.includes('Private renamed host'));
});

test('audit is account scoped and never returns passwords, tokens or sharing codes', async t => {
  const f = await fixture(t); const owner = await f.register('owner'); const guest = await f.register('guest'); const outsider = await f.register('outsider');
  const d = await f.device(owner.token); await f.beat(d); const code = await f.grant(owner.token, guest.token, d.device.id);
  await f.request(guest.token, d.device.id);
  const r = await f.app.inject({ url: '/v1/audit', headers: headers(owner.token) });
  assert.equal(r.statusCode, 200); assert.ok(r.json().events.some((e: { action: string }) => e.action === 'device.claimed'));
  for (const secret of [password, inviteCode, owner.token, guest.token, d.deviceToken, code]) assert.ok(!r.body.includes(secret));
  const otherEvents = (await f.app.inject({ url: '/v1/audit', headers: headers(outsider.token) })).json().events;
  assert.ok(otherEvents.every((e: { deviceId: string | null }) => e.deviceId === null));
  const raw = await readFile(f.databasePath); assert.ok(!raw.includes(Buffer.from(d.deviceToken))); assert.ok(!raw.includes(Buffer.from(code)));
});

test('request validation rejects unsafe addresses, mass assignment and oversized bodies', async t => {
  const f = await fixture(t); const owner = await f.register('owner');
  const base = { name: 'Desktop', platform: 'windows', address: 'host.test', network: 'manual' };
  for (const body of [{ ...base, ownerId: 'other' }, { ...base, network: 'unknown' }, { ...base, address: 'host;shutdown' }, { ...base, name: '   ' }]) {
    assert.equal((await f.app.inject({ method: 'POST', url: '/v1/devices', headers: headers(owner.token), payload: body })).statusCode, 400);
  }
  const large = await f.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'owner', password: 'x'.repeat(20_000) } });
  assert.equal(large.statusCode, 413); assert.ok(!large.body.includes('stack')); assert.equal(typeof large.json().message, 'string');
});

test('authentication endpoints rate limit repeated password attempts', async t => {
  const f = await fixture(t); const results: number[] = [];
  for (let i = 0; i < 11; i++) results.push((await f.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'missing', password } })).statusCode);
  assert.ok(results.includes(401)); assert.equal(results.at(-1), 429);
});

test('a configured trusted proxy gives forwarded clients separate authentication limits', async t => {
  const f = await fixture(t, { trustProxy: '172.30.69.2' });
  const attempt = (client: string) => f.app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: '172.30.69.2', headers: { 'x-forwarded-for': client }, payload: { username: 'missing', password } });
  for (let i = 0; i < 10; i++) assert.equal((await attempt('198.51.100.10')).statusCode, 401);
  assert.equal((await attempt('198.51.100.10')).statusCode, 429);
  assert.equal((await attempt('198.51.100.11')).statusCode, 401);
});

test('untrusted sources cannot evade limits by changing forwarded headers', async t => {
  for (const options of [{}, { trustProxy: ['172.30.69.2'] }]) {
    const f = await fixture(t, options);
    for (let i = 0; i < 11; i++) {
      const r = await f.app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: '203.0.113.20', headers: { 'x-forwarded-for': `198.51.100.${i + 1}` }, payload: { username: 'missing', password } });
      assert.equal(r.statusCode, i < 10 ? 401 : 429);
    }
  }
});

test('proxy trust accepts explicit IP ranges and rejects blanket or named trust', async () => {
  for (const trustProxy of ['true', '1', 'localhost', '0.0.0.0/0', '::/0', '172.30.69.2/33', '172.30.69.2,203.0.113.1']) {
    await assert.rejects(async () => { const app = await createApp({ databasePath: ':memory:', inviteCode, trustProxy }); await app.close(); }, /explicit IP/);
  }
  const app = await createApp({ databasePath: ':memory:', inviteCode, trustProxy: ['172.30.69.2', '2001:db8::/32'] });
  await app.close();
});
