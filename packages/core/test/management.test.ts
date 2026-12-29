import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createManagementClient, ManagementError, normalizeServiceUrl, type ManagementClient } from '@open-remote/core/management';

const timestamp = '2026-12-10T10:00:00.000Z';
const user = { id: 'owner-id', username: 'owner' };
const token = 'test-user-token';
const credentials = { username: 'owner', password: 'a-long-test-password-73!' };
const device = {
  id: 'device-id', name: 'Desktop', platform: 'windows', address: '100.64.0.8', network: 'tailscale',
  ownerId: user.id, online: true, lastSeen: timestamp, createdAt: timestamp,
  networkGeneration: null, networkSequence: 0,
};
const session = {
  id: 'session-id', deviceId: device.id, deviceName: device.name, address: device.address, network: device.network,
  requesterId: 'guest-id', requesterName: 'guest', status: 'pending', createdAt: timestamp, updatedAt: timestamp,
};
const share = { code: 'a'.repeat(24), expiresAt: timestamp };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});
const clientFor = (body: unknown) => createManagementClient({ serverUrl: 'https://remote.example', fetch: async () => json(body) });
const invalidResponse = (error: unknown) => error instanceof ManagementError && error.status === 0 && /response/i.test(error.message);

test('management subpath unwraps each API response and sends only fixed management routes', async () => {
  const cases: {
    call: (api: ManagementClient) => Promise<unknown>; method: string; path: string;
    body?: unknown; response: unknown; expected: unknown; authenticated?: boolean;
  }[] = [
    { call: api => api.login(credentials), method: 'POST', path: '/v1/auth/login', body: credentials, response: { token, user }, expected: { token, user }, authenticated: false },
    { call: api => api.register({ ...credentials, inviteCode: 'invite' }), method: 'POST', path: '/v1/auth/register', body: { ...credentials, inviteCode: 'invite' }, response: { token, user }, expected: { token, user }, authenticated: false },
    { call: api => api.me(), method: 'GET', path: '/v1/me', response: { user }, expected: user },
    { call: api => api.devices(), method: 'GET', path: '/v1/devices', response: { devices: [device] }, expected: [device] },
    { call: api => api.sessions(), method: 'GET', path: '/v1/sessions', response: { sessions: [session] }, expected: [session] },
    { call: api => api.share('target/id?#'), method: 'POST', path: '/v1/devices/target%2Fid%3F%23/share', body: {}, response: share, expected: share },
    { call: api => api.claim(share.code), method: 'POST', path: '/v1/devices/claim', body: { code: share.code }, response: { device }, expected: device },
    { call: api => api.request(device.id), method: 'POST', path: '/v1/sessions', body: { deviceId: device.id }, response: { session }, expected: session },
    { call: api => api.decide('session/id?#', true), method: 'POST', path: '/v1/sessions/session%2Fid%3F%23/decision', body: { approve: true }, response: { session: { ...session, status: 'approved' } }, expected: { ...session, status: 'approved' } },
    { call: api => api.decide(session.id, false), method: 'POST', path: '/v1/sessions/session-id/decision', body: { approve: false }, response: { session: { ...session, status: 'rejected' } }, expected: { ...session, status: 'rejected' } },
    { call: api => api.end('session/id?#'), method: 'POST', path: '/v1/sessions/session%2Fid%3F%23/end', body: {}, response: { session: { ...session, status: 'ended' } }, expected: { ...session, status: 'ended' } },
    { call: api => api.logout(), method: 'POST', path: '/v1/auth/logout', body: {}, response: { ok: true }, expected: undefined },
  ];
  for (const entry of cases) {
    let calls = 0;
    const api = createManagementClient({ serverUrl: 'https://remote.example/', token, fetch: async (url, init) => {
      calls++;
      assert.equal(String(url), `https://remote.example${entry.path}`);
      assert.ok(!String(url).includes(token));
      assert.equal(init?.method, entry.method);
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('authorization'), entry.authenticated === false ? null : `Bearer ${token}`);
      assert.equal(headers.get('accept'), 'application/json');
      assert.equal(headers.get('cache-control'), 'no-store');
      assert.equal(init?.cache, 'no-store');
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      assert.ok(init?.signal instanceof AbortSignal);
      assert.deepEqual(init?.body === undefined ? undefined : JSON.parse(String(init.body)), entry.body);
      if (entry.body !== undefined) assert.equal(headers.get('content-type'), 'application/json');
      return json(entry.response);
    } });
    assert.deepEqual(await entry.call(api), entry.expected, entry.path);
    assert.equal(calls, 1);
    assert.equal('heartbeat' in api, false);
    assert.equal('createDevice' in api, false);
  }
});

test('service origins require HTTPS, with an explicit allowlist for development HTTP', () => {
  assert.equal(normalizeServiceUrl('https://REMOTE.example:443/'), 'https://remote.example');
  assert.equal(normalizeServiceUrl('https://remote.example:8443'), 'https://remote.example:8443');
  for (const origin of ['http://localhost:8787', 'http://127.0.0.1:8787', 'http://[::1]:8787', 'http://10.0.2.2:8787']) {
    assert.throws(() => normalizeServiceUrl(origin), ManagementError);
    assert.equal(normalizeServiceUrl(origin, true), origin);
    assert.doesNotThrow(() => createManagementClient({ serverUrl: origin, allowLocalHttp: true }));
  }
  for (const origin of [
    '', 'remote.example', 'https:remote.example', 'ftp://remote.example', '//remote.example',
    'https://remote.example/path', 'https://remote.example/.', 'https://remote.example/?',
    'https://remote.example/#', 'https://remote.example?token=secret', 'https://user:secret@remote.example',
    'https://@remote.example', 'https://remote.example\\', 'https://remote.example\n',
    'http://remote.example', 'http://192.168.1.2', 'http://0.0.0.0', 'http://localhost.evil',
    'http://127.1', 'http://0x7f000001', 'http://127.0.0.2', 'http://[::ffff:127.0.0.1]',
  ]) assert.throws(() => normalizeServiceUrl(origin, true), ManagementError, origin);
});

test('missing device online and address remain unknown while unexpected fields are not returned', async () => {
  const { online: _online, address: _address, ...incomplete } = device;
  const [result] = await clientFor({ devices: [{ ...incomplete, deviceToken: 'private-token' }] }).devices();
  assert.equal(result.online, undefined);
  assert.equal(result.address, undefined);
  assert.equal('deviceToken' in result, false);
  const [nullable] = await clientFor({ devices: [{ ...device, online: null, address: null }] }).devices();
  assert.equal(nullable.online, undefined);
  assert.equal(nullable.address, undefined);
  assert.deepEqual(await clientFor({ user: { ...user, privateToken: 'private-token' } }).me(), user);
});

test('runtime DTO parsing rejects malformed identity, token, address, network and session state', async () => {
  for (const body of [null, {}, { user: [] }, { user: { ...user, id: '' } }, { user: { ...user, username: 42 } }]) {
    await assert.rejects(clientFor(body).me(), invalidResponse);
  }
  for (const body of [{ token: '', user }, { token: 'token\r\nheader', user }, { token: 42, user }, { token, user: null }]) {
    await assert.rejects(clientFor(body).login(credentials), invalidResponse);
  }
  for (const bad of [
    { ...device, online: 'true' }, { ...device, address: 'https://attacker.test' },
    { ...device, address: '999.1.2.3' }, { ...device, address: 'host\nname' },
    { ...device, address: 'host.example/path' }, { ...device, address: 'host.example?token=secret' },
    { ...device, address: '2001:db8:::1' }, { ...device, address: '[2001:db8:::1]' },
    { ...device, network: 'unknown' }, { ...device, ownerId: null },
    { ...device, createdAt: 'yesterday' }, { ...device, createdAt: '2026-02-31T10:00:00.000Z' },
    { ...device, networkGeneration: -1 }, { ...device, networkSequence: 0.5 },
  ]) await assert.rejects(clientFor({ devices: [bad] }).devices(), invalidResponse);
  await assert.rejects(clientFor({ devices: {} }).devices(), invalidResponse);
  for (const bad of [
    { ...session, address: undefined }, { ...session, address: null }, { ...session, address: '' },
    { ...session, address: '[2001:db8::8]?key=value' }, { ...session, address: '[2001:db8::8]/' },
    { ...session, address: '[2001:db8::8]#fragment' },
    { ...session, network: 'external' }, { ...session, status: 'connected' }, { ...session, deviceId: 42 },
    { ...session, requesterId: '' }, { ...session, updatedAt: 'tomorrow' },
  ]) await assert.rejects(clientFor({ sessions: [bad] }).sessions(), invalidResponse);
  await assert.rejects(clientFor({ sessions: null }).sessions(), invalidResponse);
  await assert.rejects(clientFor({ code: 'not-a-share-code', expiresAt: timestamp }).share(device.id), invalidResponse);
  await assert.rejects(clientFor({ ...share, expiresAt: 'never' }).share(device.id), invalidResponse);
  await assert.rejects(clientFor({ ok: false }).logout(), invalidResponse);
});

test('valid IPv6 and hostname session snapshots retain their exact server spelling', async () => {
  for (const address of ['host.example.test', '2001:db8::8', '[2001:db8::8]', 'host.example.', 'my_pc']) {
    const [result] = await clientFor({ sessions: [{ ...session, address }] }).sessions();
    assert.equal(result.address, address);
  }
});

test('HTTP failures preserve useful statuses and never expose response bodies or credentials', async () => {
  for (const status of [400, 401, 403, 404, 409, 410, 429, 500, 503]) {
    const api = createManagementClient({ serverUrl: 'https://remote.example', token, fetch: async () => json({
      message: `${token} ${credentials.password} ${'x'.repeat(10_000)}`,
    }, status) });
    await assert.rejects(api.devices(), (error: unknown) => {
      assert.ok(error instanceof ManagementError);
      assert.equal(error.status, status);
      assert.ok(error.message.length > 0 && error.message.length < 200);
      assert.ok(!error.message.includes(token));
      assert.ok(!error.message.includes(credentials.password));
      return true;
    });
  }
  const api = createManagementClient({ serverUrl: 'https://remote.example', token, fetch: async () => {
    throw new Error(`${token} ${credentials.password}`);
  } });
  await assert.rejects(api.me(), (error: unknown) => error instanceof ManagementError && error.status === 0
    && !error.message.includes(token) && !error.message.includes(credentials.password));
});

test('redirects and invalid JSON are rejected before returning management data', async () => {
  const redirected = json({ user });
  Object.defineProperty(redirected, 'redirected', { value: true });
  const wrongOrigin = json({ user });
  Object.defineProperty(wrongOrigin, 'url', { value: 'https://attacker.test/v1/me' });
  for (const response of [new Response(null, { status: 302, headers: { location: 'https://attacker.test' } }),
    redirected, wrongOrigin, new Response('not json')]) {
    const api = createManagementClient({ serverUrl: 'https://remote.example', token, fetch: async () => response });
    await assert.rejects(api.me(), ManagementError);
  }
});

test('requests time out and abort even when an injected transport ignores cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal: AbortSignal | null | undefined;
  const api = createManagementClient({ serverUrl: 'https://remote.example', fetch: async (_url, init) => {
    signal = init?.signal;
    return new Promise<Response>(() => {});
  } });
  const result = assert.rejects(api.me(), (error: unknown) => error instanceof ManagementError && error.status === 0 && /timed out/i.test(error.message));
  t.mock.timers.tick(15_000);
  await result;
  assert.equal(signal?.aborted, true);
});

test('response body reads are covered by the same request timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const response = json({ user });
  response.json = () => new Promise(() => {});
  const api = createManagementClient({ serverUrl: 'https://remote.example', fetch: async () => response });
  const result = assert.rejects(api.me(), (error: unknown) => error instanceof ManagementError && /timed out/i.test(error.message));
  await Promise.resolve();
  t.mock.timers.tick(15_000);
  await result;
});

test('invalid identifiers and unsafe bearer tokens fail before transport', async () => {
  let calls = 0;
  const api = createManagementClient({ serverUrl: 'https://remote.example', fetch: async () => { calls++; return json({}); } });
  for (const id of ['', '.', '..', 'target\r\n', 'x'.repeat(65)]) {
    for (const run of [() => api.share(id), () => api.request(id), () => api.decide(id, true), () => api.end(id)]) {
      await assert.rejects(async () => run(), ManagementError);
    }
  }
  assert.equal(calls, 0);
  assert.throws(() => createManagementClient({ serverUrl: 'https://remote.example', token: 'token\nheader' }), ManagementError);
});
