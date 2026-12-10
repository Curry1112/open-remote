import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createManagementClient, ManagementError } from '@open-remote/core/management';
import { createApp } from '../src/index.js';

const credentials = { password: 'a-long-test-password-73!', inviteCode: 'mobile-test-invite' };
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'open-remote-mobile-'));
  let now = Date.parse('2026-12-10T10:00:00Z');
  const app = await createApp({ databasePath: join(dir, 'mobile.sqlite'), inviteCode: credentials.inviteCode, now: () => now });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const transport: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.origin, 'https://management.example');
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const result = await app.inject({
      method: init?.method as 'GET' | 'POST', url: parsed.pathname, headers,
      ...(init?.body === undefined ? {} : { payload: String(init.body) }),
    });
    return new Response(result.body, { status: result.statusCode, headers: { 'content-type': 'application/json' } });
  };
  const client = (token?: string) => createManagementClient({ serverUrl: 'https://management.example', token, fetch: transport });
  const anonymous = client();
  async function account(username: string) {
    const result = await anonymous.register({ username, ...credentials });
    return { ...result, api: client(result.token) };
  }
  async function host(token: string, address = '100.64.0.8') {
    const response = await app.inject({ method: 'POST', url: '/v1/devices', headers: auth(token), payload: {
      name: 'Desktop host', platform: 'windows', address, network: 'tailscale',
    } });
    assert.equal(response.statusCode, 201, response.body);
    const created = response.json<{ device: { id: string }; deviceToken: string }>();
    const beat = await app.inject({ method: 'POST', url: `/v1/devices/${created.device.id}/heartbeat`, headers: auth(created.deviceToken) });
    assert.equal(beat.statusCode, 200, beat.body);
    return created;
  }
  return { app, client, anonymous, account, host, advance(ms: number) { now += ms; } };
}

test('mobile owner and guest share, claim, approve and end a server-bound desktop session', async t => {
  const f = await fixture(t);
  const owner = await f.account('owner');
  const guest = await f.account('guest');
  const outsider = await f.account('outsider');
  assert.deepEqual(await owner.api.me(), owner.user);
  const login = await f.anonymous.login({ username: 'OWNER', password: credentials.password });
  assert.equal(login.user.id, owner.user.id);
  const host = await f.host(owner.token);
  assert.deepEqual(await guest.api.devices(), []);
  const [desktop] = await owner.api.devices();
  assert.equal(desktop.online, true);
  assert.equal(desktop.address, '100.64.0.8');
  assert.equal(desktop.network, 'tailscale');
  const shared = await owner.api.share(desktop.id);
  const claimed = await guest.api.claim(shared.code);
  assert.equal(claimed.ownerId, owner.user.id);
  assert.deepEqual(await guest.api.devices(), [desktop]);
  const pending = await guest.api.request(desktop.id);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.address, desktop.address);
  assert.equal(pending.network, desktop.network);
  assert.deepEqual(await owner.api.sessions(), [pending]);
  assert.deepEqual(await outsider.api.sessions(), []);
  const denied = (error: unknown) => error instanceof ManagementError && error.status === 404;
  await assert.rejects(outsider.api.request(desktop.id), denied);
  await assert.rejects(outsider.api.share(desktop.id), denied);
  await assert.rejects(outsider.api.decide(pending.id, true), denied);
  await assert.rejects(outsider.api.end(pending.id), denied);
  await assert.rejects(guest.api.decide(pending.id, true), denied);
  const approved = await owner.api.decide(pending.id, true);
  assert.equal(approved.status, 'approved');
  assert.equal(approved.address, '100.64.0.8');
  assert.equal(approved.network, 'tailscale');
  const changed = await f.app.inject({ method: 'PATCH', url: `/v1/devices/${host.device.id}`, headers: auth(owner.token), payload: { address: '100.64.0.9' } });
  assert.equal(changed.statusCode, 200, changed.body);
  assert.equal((await guest.api.devices())[0].address, '100.64.0.9');
  assert.equal((await guest.api.sessions())[0].address, '100.64.0.8');
  const ended = await guest.api.end(pending.id);
  assert.equal(ended.status, 'ended');
  assert.equal(ended.address, '100.64.0.8');
  assert.equal((await owner.api.sessions())[0].status, 'ended');
  await guest.api.logout();
  await assert.rejects(guest.api.me(), (error: unknown) => error instanceof ManagementError && error.status === 401);
});

test('mobile client preserves real server authentication and stale-session statuses', async t => {
  const f = await fixture(t);
  const owner = await f.account('owner');
  await assert.rejects(f.anonymous.register({ username: 'wronginvite', ...credentials, inviteCode: 'wrong' }),
    (error: unknown) => error instanceof ManagementError && error.status === 403);
  await assert.rejects(f.anonymous.me(), (error: unknown) => error instanceof ManagementError && error.status === 401);
  const host = await f.host(owner.token);
  const pending = await owner.api.request(host.device.id);
  f.advance(120_000);
  await assert.rejects(owner.api.decide(pending.id, true), (error: unknown) => error instanceof ManagementError && error.status === 409);
  assert.equal((await owner.api.sessions())[0].status, 'ended');
  assert.equal((await owner.api.devices())[0].online, false);
});

test('real server hostnames with trailing dots and underscores round-trip through device and session DTOs', async t => {
  const f = await fixture(t);
  const owner = await f.account('owner');
  for (const address of ['host.example.', 'my_pc']) {
    const host = await f.host(owner.token, address);
    const listed = (await owner.api.devices()).find(device => device.id === host.device.id);
    assert.equal(listed?.address, address);
    const session = await owner.api.request(host.device.id);
    assert.equal(session.address, address);
    await owner.api.end(session.id);
  }
});
