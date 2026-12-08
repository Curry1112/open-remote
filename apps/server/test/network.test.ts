import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/index.js';

const password = 'a-long-test-password-73!';
const inviteCode = 'owned-network-test-invite';
const bootstrap = {
  networkName: 'open_remote_test',
  networkSecret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  bootstrapPeers: ['tcp://127.0.0.1:11010'],
};
const headers = (token: string) => ({ authorization: `Bearer ${token}` });

async function fixture(t: TestContext, withBootstrap = true) {
  const dir = await mkdtemp(join(tmpdir(), 'open-remote-network-'));
  let clock = Date.parse('2026-12-08T12:00:00Z');
  const app = await createApp({ databasePath: join(dir, 'test.sqlite'), inviteCode, now: () => clock,
    fileRelay: { address: '203.0.113.10:9009', password: 'network-test-relay-password' },
    ...(withBootstrap ? { networkBootstrap: bootstrap } : {}) });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  return {
    app,
    advance(ms: number) { clock += ms; },
    async user(username: string) {
      const response = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { username, password, inviteCode } });
      assert.equal(response.statusCode, 201, response.body);
      return response.json<{ token: string }>();
    },
    async owned(token: string) {
      const response = await app.inject({ method: 'POST', url: '/v1/devices', headers: headers(token), payload: {
        name: 'Owned host', platform: 'windows', address: '100.64.0.1', network: 'easytier', networkMode: 'owned',
      } });
      assert.equal(response.statusCode, 201, response.body);
      return response.json<{ device: { id: string; online: boolean; networkGeneration: number | null; networkSequence: number }; deviceToken: string }>();
    },
    publish(device: { device: { id: string }; deviceToken: string }, generation: number, sequence: number, address: string | null) {
      return app.inject({ method: 'POST', url: `/v1/devices/${device.device.id}/heartbeat`, headers: headers(device.deviceToken), payload: { generation, sequence, address } });
    },
  };
}

test('owned devices get an initial generation and cannot be registered without bootstrap or an IPv4 address', async t => {
  const f = await fixture(t); const owner = await f.user('owner');
  const created = await f.owned(owner.token);
  assert.equal(created.device.networkGeneration, 1);
  assert.equal(created.device.networkSequence, 0);
  assert.equal(created.device.online, false);
  for (const change of [{ network: 'manual' }, { address: 'host.example.test' }, { address: '2001:db8::1' }]) {
    const response = await f.app.inject({ method: 'POST', url: '/v1/devices', headers: headers(owner.token), payload: {
      name: 'Invalid owned', platform: 'windows', address: '100.64.0.3', network: 'easytier', networkMode: 'owned', ...change,
    } });
    assert.equal(response.statusCode, 400, response.body);
  }
});

test('owned generation CAS and heartbeat reject stale, repeated and unversioned updates', async t => {
  const f = await fixture(t); const owner = await f.user('owner'); const device = await f.owned(owner.token);
  const beat = (body?: object) => f.app.inject({ method: 'POST', url: `/v1/devices/${device.device.id}/heartbeat`, headers: headers(device.deviceToken), ...(body ? { payload: body } : {}) });
  assert.equal((await beat()).statusCode, 409);
  assert.equal((await beat({ address: null })).statusCode, 400);
  assert.equal((await f.publish(device, 1, 1, '100.64.0.1')).statusCode, 200);
  assert.equal((await f.publish(device, 1, 1, '100.64.0.1')).statusCode, 409);
  assert.equal((await f.publish(device, 1, 2, '2001:db8::1')).statusCode, 400);
  assert.equal((await f.publish(device, 2, 2, '100.64.0.2')).statusCode, 409);
  const begin = () => f.app.inject({ method: 'POST', url: `/v1/devices/${device.device.id}/network/begin`, headers: headers(device.deviceToken), payload: { expectedGeneration: 1 } });
  const results = await Promise.all([begin(), begin()]);
  assert.deepEqual(results.map(result => result.statusCode).sort(), [200, 409]);
  const current = results.find(result => result.statusCode === 200)!.json().device;
  assert.equal(current.networkGeneration, 2);
  assert.equal(current.online, false);
  assert.equal((await f.publish(device, 1, 3, '100.64.0.1')).statusCode, 409);
  assert.equal((await f.publish(device, 2, 1, '100.64.0.2')).statusCode, 200);
  const offline = await f.publish(device, 2, 2, null);
  assert.equal(offline.statusCode, 200, offline.body);
  assert.equal(offline.json().device.address, '100.64.0.2');
  assert.equal(offline.json().device.online, false);
  assert.equal((await f.publish(device, 2, 3, '100.64.0.2')).statusCode, 409);
});

test('owned network begin is audited only after its generation CAS commits', async t => {
  const f = await fixture(t); const owner = await f.user('owner'); const device = await f.owned(owner.token);
  const begin = (expectedGeneration: number) => f.app.inject({ method: 'POST', url: `/v1/devices/${device.device.id}/network/begin`, headers: headers(device.deviceToken), payload: { expectedGeneration } });
  const events = async () => (await f.app.inject({ url: '/v1/audit', headers: headers(owner.token) })).json<{ events: Array<{ action: string; deviceId: string }> }>().events;

  assert.equal((await begin(1)).statusCode, 200);
  assert.equal((await begin(1)).statusCode, 409);
  assert.deepEqual((await events()).filter(event => event.action === 'device.network.begin').map(({ action, deviceId }) => ({ action, deviceId })), [{
    action: 'device.network.begin', deviceId: device.device.id,
  }]);
});

test('bootstrap requires a user bearer and disables caching on success and errors', async t => {
  const f = await fixture(t); const owner = await f.user('owner'); const device = await f.owned(owner.token);
  const fetch = (token?: string) => f.app.inject({ url: '/v1/network/bootstrap', ...(token ? { headers: headers(token) } : {}) });
  const success = await fetch(owner.token);
  assert.equal(success.statusCode, 200, success.body);
  assert.equal(success.headers['cache-control'], 'no-store');
  assert.deepEqual(success.json(), { bootstrap });
  for (const token of [undefined, device.deviceToken]) {
    const denied = await fetch(token);
    assert.equal(denied.statusCode, 401, denied.body);
    assert.equal(denied.headers['cache-control'], 'no-store');
  }
});

test('bootstrap reports unconfigured state without caching and rejects malformed material before opening the database', async t => {
  const f = await fixture(t, false); const owner = await f.user('owner');
  const absent = await f.app.inject({ url: '/v1/network/bootstrap', headers: headers(owner.token) });
  assert.equal(absent.statusCode, 503, absent.body);
  assert.equal(absent.headers['cache-control'], 'no-store');

  const dir = await mkdtemp(join(tmpdir(), 'open-remote-invalid-bootstrap-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const databasePath = join(dir, 'not-created', 'test.sqlite');
  await assert.rejects(createApp({ databasePath, inviteCode, networkBootstrap: { ...bootstrap, networkSecret: 'invalid' } }), /网络加入材料无效/);
  await assert.rejects(access(join(dir, 'not-created')), { code: 'ENOENT' });
});

test('expired owned lease ends guest session listing and clears queued clipboard and file state', async t => {
  const f = await fixture(t); const owner = await f.user('owner'); const guest = await f.user('guest'); const host = await f.owned(owner.token);
  assert.equal((await f.publish(host, 1, 1, '100.64.0.1')).statusCode, 200);
  const share = await f.app.inject({ method: 'POST', url: `/v1/devices/${host.device.id}/share`, headers: headers(owner.token), payload: {} });
  const claim = await f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(guest.token), payload: { code: share.json().code } });
  assert.equal(claim.statusCode, 200, claim.body);
  const requested = await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: host.device.id } });
  const session = requested.json().session;
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } })).statusCode, 200);
  const clipboard = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/clipboard`, headers: headers(guest.token), payload: { text: 'private queued text' } });
  assert.equal(clipboard.statusCode, 201, clipboard.body);
  const file = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/files`, headers: headers(guest.token), payload: { name: 'queued.bin', size: 7, sha256: 'a'.repeat(64) } });
  assert.equal(file.statusCode, 201, file.body);

  f.advance(45_000);
  const sessions = await f.app.inject({ url: '/v1/sessions', headers: headers(guest.token) });
  assert.equal(sessions.json().sessions[0].status, 'ended');
  assert.deepEqual((await f.app.inject({ url: '/v1/clipboard', headers: headers(guest.token) })).json().messages, []);
  const transfers = (await f.app.inject({ url: '/v1/files', headers: headers(guest.token) })).json().transfers;
  assert.equal(transfers.find((item: { id: string }) => item.id === file.json().transfer.id).status, 'cancelled');
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/files/${file.json().transfer.id}/start`, headers: headers(guest.token) })).statusCode, 409);
});

test('clipboard access expires an owned lease before returning queued text', async t => {
  const f = await fixture(t); const owner = await f.user('owner'); const guest = await f.user('guest'); const host = await f.owned(owner.token);
  assert.equal((await f.publish(host, 1, 1, '100.64.0.1')).statusCode, 200);
  const share = await f.app.inject({ method: 'POST', url: `/v1/devices/${host.device.id}/share`, headers: headers(owner.token), payload: {} });
  await f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(guest.token), payload: { code: share.json().code } });
  const requested = await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: host.device.id } });
  const session = requested.json().session;
  await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } });
  const queued = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/clipboard`, headers: headers(guest.token), payload: { text: 'expire before take' } });
  assert.equal(queued.statusCode, 201);
  f.advance(45_000);
  const take = await f.app.inject({ method: 'POST', url: `/v1/clipboard/${queued.json().message.id}/take`, headers: headers(host.deviceToken) });
  assert.equal(take.statusCode, 404);
  assert.deepEqual((await f.app.inject({ url: '/v1/clipboard', headers: headers(guest.token) })).json().messages, []);
  assert.equal((await f.app.inject({ url: '/v1/sessions', headers: headers(guest.token) })).json().sessions[0].status, 'ended');
});

test('file access expires an owned lease before exposing transfer credentials', async t => {
  const f = await fixture(t); const owner = await f.user('owner'); const guest = await f.user('guest'); const host = await f.owned(owner.token);
  assert.equal((await f.publish(host, 1, 1, '100.64.0.1')).statusCode, 200);
  const share = await f.app.inject({ method: 'POST', url: `/v1/devices/${host.device.id}/share`, headers: headers(owner.token), payload: {} });
  await f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(guest.token), payload: { code: share.json().code } });
  const requested = await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: host.device.id } });
  const session = requested.json().session;
  await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } });
  const offered = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/files`, headers: headers(guest.token), payload: { name: 'secret.bin', size: 7, sha256: 'b'.repeat(64) } });
  assert.equal(offered.statusCode, 201, offered.body);
  const id = offered.json().transfer.id;
  f.advance(45_000);
  const start = await f.app.inject({ method: 'POST', url: `/v1/files/${id}/start`, headers: headers(guest.token) });
  assert.equal(start.statusCode, 409);
  assert.ok(!start.body.includes('secret'));
  assert.equal((await f.app.inject({ url: '/v1/files', headers: headers(guest.token) })).json().transfers[0].status, 'cancelled');
  assert.equal((await f.app.inject({ url: '/v1/sessions', headers: headers(guest.token) })).json().sessions[0].status, 'ended');
});

test('same-generation owned address changes revoke approved sessions, clipboard and active file credentials', async t => {
  const f = await fixture(t); const owner = await f.user('owner'); const guest = await f.user('guest'); const host = await f.owned(owner.token);
  assert.equal((await f.publish(host, 1, 1, '100.64.0.1')).statusCode, 200);
  const share = await f.app.inject({ method: 'POST', url: `/v1/devices/${host.device.id}/share`, headers: headers(owner.token), payload: {} });
  assert.equal((await f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(guest.token), payload: { code: share.json().code } })).statusCode, 200);
  const requested = await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: host.device.id } });
  assert.equal(requested.statusCode, 201, requested.body);
  const session = requested.json().session;
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } })).statusCode, 200);

  const queued: Array<{ id: string; recipient: string }> = [];
  for (const [sender, recipient] of [[guest.token, host.deviceToken], [host.deviceToken, guest.token]]) {
    const message = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/clipboard`, headers: headers(sender), payload: { text: 'queued before address change' } });
    assert.equal(message.statusCode, 201, message.body);
    queued.push({ id: message.json().message.id, recipient });
  }
  const offered = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/files`, headers: headers(guest.token), payload: { name: 'active.bin', size: 7, sha256: 'a'.repeat(64) } });
  assert.equal(offered.statusCode, 201, offered.body);
  const fileId = offered.json().transfer.id;
  const start = await f.app.inject({ method: 'POST', url: `/v1/files/${fileId}/start`, headers: headers(guest.token) });
  const accept = await f.app.inject({ method: 'POST', url: `/v1/files/${fileId}/accept`, headers: headers(host.deviceToken) });
  assert.equal(start.statusCode, 200, start.body);
  assert.equal(accept.statusCode, 200, accept.body);
  assert.deepEqual(accept.json(), start.json());
  const credentials = start.json();
  assert.equal(typeof credentials.secret, 'string');
  assert.equal(typeof credentials.relay.password, 'string');
  assert.equal((await f.app.inject({ url: '/v1/files', headers: headers(guest.token) })).json().transfers[0].status, 'transferring');

  const changed = await f.publish(host, 1, 2, '100.64.0.2');
  assert.equal(changed.statusCode, 200, changed.body);
  assert.deepEqual({ address: changed.json().device.address, online: changed.json().device.online,
    generation: changed.json().device.networkGeneration, sequence: changed.json().device.networkSequence },
  { address: '100.64.0.2', online: true, generation: 1, sequence: 2 });
  const oldSession = (await f.app.inject({ url: '/v1/sessions', headers: headers(guest.token) })).json().sessions.find((item: { id: string }) => item.id === session.id);
  assert.equal(oldSession.status, 'ended');
  assert.equal(oldSession.address, '100.64.0.1');
  for (const { id, recipient } of queued) {
    assert.deepEqual((await f.app.inject({ url: '/v1/clipboard', headers: headers(recipient) })).json().messages, []);
    assert.equal((await f.app.inject({ method: 'POST', url: `/v1/clipboard/${id}/take`, headers: headers(recipient) })).statusCode, 404);
  }
  for (const token of [guest.token, host.deviceToken]) {
    const listed = await f.app.inject({ url: '/v1/files', headers: headers(token) });
    assert.equal(listed.json().transfers.find((item: { id: string }) => item.id === fileId).status, 'cancelled');
    assert.ok(!listed.body.includes(credentials.secret));
    assert.ok(!listed.body.includes(credentials.relay.password));
  }
  for (const [action, token] of [['start', guest.token], ['accept', host.deviceToken], ['finish', host.deviceToken]]) {
    const denied = await f.app.inject({ method: 'POST', url: `/v1/files/${fileId}/${action}`, headers: headers(token) });
    assert.equal(denied.statusCode, 409, denied.body);
    assert.ok(!Object.hasOwn(denied.json(), 'secret'));
    assert.ok(!Object.hasOwn(denied.json(), 'relay'));
    assert.ok(!denied.body.includes(credentials.secret));
    assert.ok(!denied.body.includes(credentials.relay.password));
  }

  assert.equal((await f.publish(host, 1, 3, '100.64.0.2')).statusCode, 200);
  assert.equal((await f.app.inject({ url: '/v1/sessions', headers: headers(guest.token) })).json().sessions[0].status, 'ended');
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } })).statusCode, 409);
  const next = await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: host.device.id } });
  assert.equal(next.statusCode, 201, next.body);
  assert.equal(next.json().session.status, 'pending');
  assert.equal(next.json().session.address, '100.64.0.2');
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${next.json().session.id}/clipboard`, headers: headers(guest.token), payload: { text: 'fresh approval required' } })).statusCode, 409);
});

test('owned offline publication, address changes and lease expiry end old approvals permanently', async t => {
  const f = await fixture(t); const owner = await f.user('owner'); const guest = await f.user('guest'); const host = await f.owned(owner.token);
  assert.equal((await f.publish(host, 1, 1, '100.64.0.1')).statusCode, 200);
  const share = await f.app.inject({ method: 'POST', url: `/v1/devices/${host.device.id}/share`, headers: headers(owner.token), payload: {} });
  const claim = await f.app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(guest.token), payload: { code: share.json().code } });
  assert.equal(claim.statusCode, 200, claim.body);
  const request = await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: host.device.id } });
  assert.equal(request.statusCode, 201, request.body);
  const session = request.json().session;
  const approve = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } });
  assert.equal(approve.statusCode, 200, approve.body);
  assert.equal(approve.json().session.status, 'approved');

  assert.equal((await f.publish(host, 1, 2, null)).statusCode, 200);
  const historyAfterOffline = (await f.app.inject({ url: '/v1/sessions', headers: headers(owner.token) })).json().sessions[0];
  assert.equal(historyAfterOffline.status, 'ended');
  assert.equal(historyAfterOffline.address, '100.64.0.1');
  assert.equal((await f.publish(host, 1, 3, '100.64.0.1')).statusCode, 409);
  assert.equal((await f.app.inject({ url: '/v1/sessions', headers: headers(owner.token) })).json().sessions[0].status, 'ended');

  const begun = await f.app.inject({ method: 'POST', url: `/v1/devices/${host.device.id}/network/begin`, headers: headers(host.deviceToken), payload: { expectedGeneration: 1 } });
  assert.equal(begun.json().device.networkGeneration, 2);
  assert.equal((await f.publish(host, 2, 1, '100.64.0.1')).statusCode, 200);

  const next = await f.app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(guest.token), payload: { deviceId: host.device.id } });
  assert.equal(next.statusCode, 201, next.body);
  const nextSession = next.json().session;
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${nextSession.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } })).statusCode, 200);
  f.advance(45_000);
  assert.equal((await f.publish(host, 2, 2, '100.64.0.1')).statusCode, 200);
  const sessions = (await f.app.inject({ url: '/v1/sessions', headers: headers(owner.token) })).json().sessions;
  assert.equal(sessions.find((item: { id: string }) => item.id === nextSession.id).status, 'ended');
});

test('external device metadata PATCH and unversioned heartbeat remain compatible', async t => {
  const f = await fixture(t); const owner = await f.user('owner');
  const created = await f.app.inject({ method: 'POST', url: '/v1/devices', headers: headers(owner.token), payload: {
    name: 'External', platform: 'windows', address: 'host.example.test', network: 'easytier',
  } });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().device.networkGeneration, null);
  assert.equal(created.json().device.networkSequence, 0);
  const device = created.json();
  assert.equal((await f.app.inject({ method: 'PATCH', url: `/v1/devices/${device.device.id}`, headers: headers(owner.token), payload: { address: '100.64.0.2', network: 'tailscale' } })).statusCode, 200);
  assert.equal((await f.app.inject({ method: 'POST', url: `/v1/devices/${device.device.id}/heartbeat`, headers: headers(device.deviceToken) })).statusCode, 200);
});
