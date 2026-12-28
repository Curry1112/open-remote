import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../src/index.js';

const password = 'a-long-test-password-73!';
const inviteCode = 'backup-test-invite';
const fileRelay = { address: '203.0.113.10:9009', password: 'private-relay-test-password' };
const networkBootstrap = {
  networkName: 'open_remote_backup',
  networkSecret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  bootstrapPeers: ['tcp://127.0.0.1:11010'],
};

test('stopped-service directory backup restores persistent state without reviving ephemeral offers', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'open-remote-backup-'));
  const sourceDir = join(dir, 'source');
  const backupDir = join(dir, 'backup');
  const restoredDir = join(dir, 'restored');
  const clock = Date.parse('2026-12-07T12:00:00Z');
  const options = { inviteCode, now: () => clock, fileRelay };
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  t.after(async () => {
    try { await app?.close(); }
    finally {
      const target = resolve(dir);
      assert.equal(dirname(target).toLowerCase(), resolve(tmpdir()).toLowerCase());
      assert.ok(basename(target).startsWith('open-remote-backup-'));
      await rm(target, { recursive: true, force: true });
    }
  });
  await mkdir(sourceDir);
  app = await createApp({ ...options, databasePath: join(sourceDir, 'test.sqlite') });

  async function api(method: 'GET' | 'POST' | 'PATCH', url: string, token?: string, payload?: object, status = 200) {
    assert.ok(app);
    const result = await app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
    assert.equal(result.statusCode, status, result.body);
    return result.json();
  }
  const register = (username: string) => api('POST', '/v1/auth/register', undefined, { username, password, inviteCode }, 201);
  async function snapshot(token: string) {
    return {
      me: await api('GET', '/v1/me', token),
      devices: await api('GET', '/v1/devices', token),
      sessions: await api('GET', '/v1/sessions', token),
      audit: await api('GET', '/v1/audit', token),
    };
  }

  const owner = await register('owner');
  const guest = await register('guest');
  const nextGuest = await register('next-guest');
  const loggedOut = await api('POST', '/v1/auth/login', undefined, { username: 'owner', password });
  await api('POST', '/v1/auth/logout', loggedOut.token);
  await api('GET', '/v1/me', loggedOut.token, undefined, 401);

  const deviceInput = { name: 'Original host', platform: 'windows', address: 'original.example.test', network: 'easytier' };
  const host = await api('POST', '/v1/devices', owner.token, deviceInput, 201);
  await api('POST', `/v1/devices/${host.device.id}/heartbeat`, host.deviceToken);
  const consumedShare = await api('POST', `/v1/devices/${host.device.id}/share`, owner.token, {});
  await api('POST', '/v1/devices/claim', guest.token, { code: consumedShare.code });
  const unusedShare = await api('POST', `/v1/devices/${host.device.id}/share`, owner.token, {});
  const requested = await api('POST', '/v1/sessions', guest.token, { deviceId: host.device.id }, 201);
  const approved = await api('POST', `/v1/sessions/${requested.session.id}/decision`, host.deviceToken, { approve: true });
  assert.equal(approved.session.status, 'approved');
  assert.equal(approved.session.deviceName, deviceInput.name);
  assert.equal(approved.session.address, deviceInput.address);
  assert.equal(approved.session.network, deviceInput.network);
  const changed = await api('PATCH', `/v1/devices/${host.device.id}`, owner.token,
    { name: 'Changed host', address: 'changed.example.test', network: 'tailscale' });

  const [ended] = (await api('GET', '/v1/sessions', guest.token)).sessions;
  assert.deepEqual(ended, { ...approved.session, status: 'ended', updatedAt: ended.updatedAt });
  const fresh = await api('POST', '/v1/sessions', guest.token, { deviceId: host.device.id }, 201);
  const renewed = await api('POST', `/v1/sessions/${fresh.session.id}/decision`, host.deviceToken, { approve: true });
  assert.equal(renewed.session.address, changed.device.address);
  const clipboard = await api('POST', `/v1/sessions/${renewed.session.id}/clipboard`, guest.token,
    { text: 'synthetic-backup-clipboard-marker' }, 201);
  const offered = await api('POST', `/v1/sessions/${renewed.session.id}/files`, guest.token,
    { name: 'backup-offer.bin', size: 7, sha256: 'a'.repeat(64) }, 201);
  const credentials = await api('POST', `/v1/files/${offered.transfer.id}/start`, guest.token);
  assert.match(credentials.secret, /^[a-f0-9]{4}-[a-f0-9]{48}$/);
  assert.deepEqual(credentials.relay, fileRelay);
  assert.deepEqual((await api('GET', '/v1/clipboard', host.deviceToken)).messages, [clipboard.message]);
  assert.equal(offered.transfer.status, 'offered');
  assert.deepEqual(await api('GET', '/v1/files', guest.token), { available: true, transfers: [offered.transfer] });
  assert.deepEqual(await api('GET', '/v1/files', host.deviceToken),
    { available: true, transfers: [{ ...offered.transfer, direction: 'receive' }] });

  const users = [owner, guest, nextGuest];
  const before = await Promise.all(users.map(user => snapshot(user.token)));
  assert.deepEqual(before.map(state => state.me), users.map(user => ({ user: user.user })));
  assert.deepEqual(before[0].devices.devices, [{ ...changed.device, sharedWith: [guest.user] }]);
  assert.deepEqual(before[1].devices.devices, [changed.device]);
  assert.equal(changed.device.ownerId, owner.user.id);
  assert.deepEqual(before[2].devices.devices, []);
  assert.deepEqual(before[0].sessions.sessions, [renewed.session, ended]);
  assert.deepEqual(before[1].sessions.sessions, [renewed.session, ended]);
  assert.deepEqual(before[2].sessions.sessions, []);
  const actions = before[0].audit.events.map((event: { action: string }) => event.action);
  for (const action of ['auth.logged_out', 'device.claimed', 'session.approved', 'clipboard.sent', 'file.offered', 'file.started']) {
    assert.ok(actions.includes(action), action);
  }
  assert.ok(before[2].audit.events.every((event: { deviceId: string | null }) => event.deviceId === null));

  await app.close();
  app = undefined;
  await cp(sourceDir, backupDir, { recursive: true });
  await cp(backupDir, restoredDir, { recursive: true });
  app = await createApp({ ...options, databasePath: join(restoredDir, 'test.sqlite') });

  assert.deepEqual(await api('GET', '/health'), { ok: true });
  assert.deepEqual(await Promise.all(users.map(user => snapshot(user.token))), before);
  await api('GET', '/v1/me', loggedOut.token, undefined, 401);
  for (const token of [guest.token, host.deviceToken]) {
    assert.deepEqual(await api('GET', '/v1/clipboard', token), { messages: [] });
    assert.deepEqual(await api('GET', '/v1/files', token), { available: true, transfers: [] });
  }
  await api('POST', `/v1/clipboard/${clipboard.message.id}/take`, host.deviceToken, undefined, 404);
  await api('POST', `/v1/files/${offered.transfer.id}/start`, guest.token, undefined, 404);
  await api('POST', `/v1/files/${offered.transfer.id}/accept`, host.deviceToken, undefined, 404);

  const heartbeat = await api('POST', `/v1/devices/${host.device.id}/heartbeat`, host.deviceToken);
  assert.deepEqual(heartbeat.device, changed.device);
  const login = await api('POST', '/v1/auth/login', undefined, { username: 'OWNER', password });
  assert.deepEqual(login.user, owner.user);
  assert.notEqual(login.token, owner.token);
  assert.notEqual(login.token, loggedOut.token);
  await api('POST', '/v1/devices/claim', nextGuest.token, { code: consumedShare.code }, 404);
  const claimed = await api('POST', '/v1/devices/claim', nextGuest.token, { code: unusedShare.code });
  assert.deepEqual(claimed.device, changed.device);
  assert.deepEqual((await api('GET', '/v1/devices', nextGuest.token)).devices, [changed.device]);
});

test('directory backup preserves owned network generation and sequence across restore', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'open-remote-owned-backup-'));
  const sourceDir = join(dir, 'source');
  const backupDir = join(dir, 'backup');
  const restoredDir = join(dir, 'restored');
  const clock = Date.parse('2026-12-08T12:00:00Z');
  const options = { inviteCode, now: () => clock, fileRelay, networkBootstrap };
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  t.after(async () => {
    try { await app?.close(); }
    finally {
      const target = resolve(dir);
      assert.equal(dirname(target).toLowerCase(), resolve(tmpdir()).toLowerCase());
      assert.ok(basename(target).startsWith('open-remote-owned-backup-'));
      await rm(target, { recursive: true, force: true });
    }
  });
  await mkdir(sourceDir);
  app = await createApp({ ...options, databasePath: join(sourceDir, 'test.sqlite') });

  async function api(method: 'GET' | 'POST', url: string, token?: string, payload?: object, status = 200) {
    assert.ok(app);
    const result = await app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
    assert.equal(result.statusCode, status, result.body);
    return result.json();
  }

  const registered = await api('POST', '/v1/auth/register', undefined, { username: 'owned-owner', password, inviteCode }, 201);
  const created = await api('POST', '/v1/devices', registered.token, {
    name: 'Owned host', platform: 'windows', address: '100.64.0.10', network: 'easytier', networkMode: 'owned',
  }, 201);
  const deviceId = created.device.id;
  const deviceToken = created.deviceToken;
  await api('POST', `/v1/devices/${deviceId}/heartbeat`, deviceToken, { generation: 1, sequence: 1, address: '100.64.0.10' });
  const begun = await api('POST', `/v1/devices/${deviceId}/network/begin`, deviceToken, { expectedGeneration: 1 });
  assert.equal(begun.device.networkGeneration, 2);
  await api('POST', `/v1/devices/${deviceId}/heartbeat`, deviceToken, { generation: 2, sequence: 1, address: '100.64.0.11' });
  const offline = await api('POST', `/v1/devices/${deviceId}/heartbeat`, deviceToken, { generation: 2, sequence: 2, address: null });
  assert.equal(offline.device.networkGeneration, 2);
  assert.equal(offline.device.networkSequence, 2);
  assert.equal(offline.device.address, '100.64.0.11');
  assert.equal(offline.device.online, false);

  await app.close();
  app = undefined;
  await cp(sourceDir, backupDir, { recursive: true });
  await cp(backupDir, restoredDir, { recursive: true });
  app = await createApp({ ...options, databasePath: join(restoredDir, 'test.sqlite') });

  const restored = (await api('GET', '/v1/devices', registered.token)).devices;
  assert.deepEqual(restored, [offline.device]);
  assert.equal(restored[0].networkGeneration, 2);
  assert.equal(restored[0].networkSequence, 2);
  assert.equal(restored[0].address, '100.64.0.11');
  assert.equal(restored[0].online, false);
  await api('POST', `/v1/devices/${deviceId}/heartbeat`, deviceToken, { generation: 1, sequence: 3, address: '100.64.0.10' }, 409);
  await api('POST', `/v1/devices/${deviceId}/heartbeat`, deviceToken, { generation: 2, sequence: 3, address: '100.64.0.12' }, 409);
  const next = await api('POST', `/v1/devices/${deviceId}/network/begin`, deviceToken, { expectedGeneration: 2 });
  assert.equal(next.device.networkGeneration, 3);
  await api('POST', `/v1/devices/${deviceId}/heartbeat`, deviceToken, { generation: 3, sequence: 1, address: '100.64.0.12' });
});
