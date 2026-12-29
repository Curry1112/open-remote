import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { FastifyRequest } from 'fastify';
import { createApp } from '../src/index.js';

const password = 'File-transfer-test-password-2026!';
const inviteCode = 'file-test-invite';
const relay = { address: '203.0.113.10:9009', password: 'private-relay-test-password' };
const file = { name: 'private-file-marker-8274.bin', size: 7, sha256: 'a'.repeat(64) };
const headers = (token: string) => ({ authorization: `Bearer ${token}` });
type Transfer = { id: string; sessionId: string; from: string; senderName: string; name: string; size: number; sha256: string; status: string; createdAt: string; expiresAt: string; direction: string };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};

async function fixture(t: TestContext, options: { enabled?: boolean; prepare?: (app: Awaited<ReturnType<typeof createApp>>) => void } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'open-remote-files-'));
  const databasePath = join(dir, 'test.sqlite');
  let clock = Date.parse('2026-12-06T12:00:00Z');
  const appOptions = { databasePath, inviteCode, now: () => clock, ...(options.enabled === false ? {} : { fileRelay: relay }) };
  let app = await createApp(appOptions);
  options.prepare?.(app);
  let sequence = 0;
  t.after(async () => {
    await app.close();
    const target = resolve(dir);
    assert.equal(dirname(target).toLowerCase(), resolve(tmpdir()).toLowerCase());
    assert.ok(basename(target).startsWith('open-remote-files-'));
    await rm(target, { recursive: true, force: true });
  });
  const api = {
    get app() { return app; }, databasePath,
    advance(ms: number) { clock += ms; },
    async reopen() { await app.close(); app = await createApp(appOptions); },
    async register() {
      const n = ++sequence;
      const result = await app.inject({ method: 'POST', url: '/v1/auth/register', remoteAddress: `198.51.100.${n}`, payload: { username: `user-${n}`, password, inviteCode } });
      assert.equal(result.statusCode, 201, result.body);
      return result.json<{ token: string; user: { id: string; username: string } }>();
    },
    async device(token: string) {
      const result = await app.inject({ method: 'POST', url: '/v1/devices', headers: headers(token), payload: { name: 'File host', platform: 'windows', address: 'host.example.test', network: 'manual' } });
      assert.equal(result.statusCode, 201, result.body);
      return result.json<{ device: { id: string }; deviceToken: string }>();
    },
    async beat(host: { device: { id: string }; deviceToken: string }) {
      const result = await app.inject({ method: 'POST', url: `/v1/devices/${host.device.id}/heartbeat`, headers: headers(host.deviceToken) });
      assert.equal(result.statusCode, 200, result.body);
    },
    async grant(owner: string, guest: string, deviceId: string) {
      const share = await app.inject({ method: 'POST', url: `/v1/devices/${deviceId}/share`, headers: headers(owner), payload: {} });
      assert.equal(share.statusCode, 200, share.body);
      const claim = await app.inject({ method: 'POST', url: '/v1/devices/claim', headers: headers(guest), payload: { code: share.json().code } });
      assert.equal(claim.statusCode, 200, claim.body);
    },
    async session(token: string, host: { device: { id: string }; deviceToken: string }, approve = true) {
      const result = await app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(token), payload: { deviceId: host.device.id } });
      assert.equal(result.statusCode, 201, result.body);
      const session = result.json().session as { id: string };
      if (approve) {
        const decision = await app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: true } });
        assert.equal(decision.statusCode, 200, decision.body);
      }
      return session;
    },
    offer(token: string, sessionId: string, payload: unknown = file) {
      return app.inject({ method: 'POST', url: `/v1/sessions/${sessionId}/files`, headers: headers(token), payload: payload as object });
    },
    action(token: string, id: string, action: string) {
      return app.inject({ method: 'POST', url: `/v1/files/${id}/${action}`, headers: headers(token) });
    },
    async list(token: string) {
      const result = await app.inject({ url: '/v1/files', headers: headers(token) });
      assert.equal(result.statusCode, 200, result.body);
      return result.json<{ available: boolean; transfers: Transfer[] }>();
    },
  };
  return {
    ...api, get app() { return app; },
    async flow(approve = true) {
      const owner = await api.register(); const guest = await api.register(); const outsider = await api.register();
      const host = await api.device(owner.token); const other = await api.device(owner.token);
      await api.beat(host); await api.grant(owner.token, guest.token, host.device.id);
      const session = await api.session(guest.token, host, approve);
      return { owner, guest, outsider, host, other, session };
    },
  };
}

test('file offers expose metadata to the requester and target device with separate directions', async t => {
  const f = await fixture(t); const { owner, guest, outsider, host, other, session } = await f.flow();
  const offered = await f.offer(guest.token, session.id);
  assert.equal(offered.statusCode, 201, offered.body);
  const sent = offered.json().transfer as Transfer;
  assert.deepEqual(Object.keys(sent).sort(), ['createdAt', 'direction', 'expiresAt', 'from', 'id', 'name', 'senderName', 'sessionId', 'sha256', 'size', 'status']);
  assert.equal(sent.from, 'requester'); assert.equal(sent.senderName, guest.user.username); assert.equal(sent.direction, 'send'); assert.equal(sent.status, 'offered');
  assert.equal(Date.parse(sent.expiresAt) - Date.parse(sent.createdAt), 600_000);
  assert.deepEqual((await f.list(guest.token)).transfers, [sent]);
  assert.deepEqual((await f.list(host.deviceToken)).transfers, [{ ...sent, direction: 'receive' }]);
  for (const token of [owner.token, outsider.token, other.deviceToken]) {
    assert.deepEqual((await f.list(token)).transfers, []);
    assert.equal((await f.offer(token, session.id)).statusCode, 404);
    for (const action of ['start', 'accept', 'finish', 'decline', 'cancel', 'fail']) assert.equal((await f.action(token, sent.id, action)).statusCode, 404);
  }
  const reply = await f.offer(host.deviceToken, session.id);
  assert.equal(reply.statusCode, 201, reply.body); assert.equal(reply.json().transfer.from, 'host'); assert.equal(reply.json().transfer.senderName, 'File host');
  assert.equal((await f.list(guest.token)).transfers.find(item => item.id === reply.json().transfer.id)?.direction, 'receive');
  const started = await f.action(host.deviceToken, reply.json().transfer.id, 'start'); assert.equal(started.statusCode, 200, started.body);
  const accepted = await f.action(guest.token, reply.json().transfer.id, 'accept'); assert.equal(accepted.statusCode, 200, accepted.body);
  assert.deepEqual(accepted.json(), started.json());
});

test('owner requester and local target device remain different file principals', async t => {
  const f = await fixture(t); const owner = await f.register(); const host = await f.device(owner.token); await f.beat(host);
  const session = await f.session(owner.token, host);
  const offer = await f.offer(owner.token, session.id); assert.equal(offer.statusCode, 201, offer.body);
  const id = offer.json().transfer.id;
  assert.equal((await f.list(owner.token)).transfers[0].direction, 'send'); assert.equal((await f.list(host.deviceToken)).transfers[0].direction, 'receive');
  assert.equal((await f.action(owner.token, id, 'accept')).statusCode, 404);
  assert.equal((await f.action(host.deviceToken, id, 'start')).statusCode, 404);
});

test('file start and accept credentials are once-only and finish requires the receiving principal', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  const offer = await f.offer(guest.token, session.id); assert.equal(offer.statusCode, 201, offer.body); const id = offer.json().transfer.id;
  assert.equal((await f.action(host.deviceToken, id, 'finish')).statusCode, 409);
  const starts = await Promise.all([f.action(guest.token, id, 'start'), f.action(guest.token, id, 'start')]);
  assert.deepEqual(starts.map(result => result.statusCode).sort(), [200, 409]);
  const credentials = starts.find(result => result.statusCode === 200)!.json();
  assert.deepEqual(Object.keys(credentials).sort(), ['relay', 'secret']); assert.match(credentials.secret, /^[a-f0-9]{4}-[a-f0-9]{48}$/); assert.deepEqual(credentials.relay, relay);
  const accepts = await Promise.all([f.action(host.deviceToken, id, 'accept'), f.action(host.deviceToken, id, 'accept')]);
  assert.deepEqual(accepts.map(result => result.statusCode).sort(), [200, 409]);
  assert.deepEqual(accepts.find(result => result.statusCode === 200)!.json(), credentials);
  assert.equal((await f.list(guest.token)).transfers[0].status, 'transferring');
  assert.equal((await f.action(guest.token, id, 'finish')).statusCode, 404);
  const completed = await f.action(host.deviceToken, id, 'finish'); assert.equal(completed.statusCode, 200, completed.body); assert.equal(completed.json().transfer.status, 'completed');
  for (const [token, action] of [[guest.token, 'start'], [host.deviceToken, 'accept'], [host.deviceToken, 'finish'], [guest.token, 'cancel'], [host.deviceToken, 'fail']]) {
    const result = await f.action(token, id, action); assert.equal(result.statusCode, 409, result.body); assert.ok(!result.body.includes(credentials.secret));
  }
});

test('file decline, cancellation and failure follow their role and state boundaries', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  for (const [action, token, status] of [['decline', host.deviceToken, 'declined'], ['cancel', guest.token, 'cancelled'], ['fail', host.deviceToken, 'failed']]) {
    const offer = await f.offer(guest.token, session.id); assert.equal(offer.statusCode, 201, offer.body); const id = offer.json().transfer.id;
    assert.equal((await f.action(guest.token, id, 'decline')).statusCode, 404);
    const result = await f.action(token, id, action); assert.equal(result.statusCode, 200, result.body); assert.equal(result.json().transfer.status, status);
    assert.equal((await f.action(guest.token, id, 'start')).statusCode, 409);
  }
  const offer = await f.offer(guest.token, session.id); assert.equal(offer.statusCode, 201);
  assert.equal((await f.action(host.deviceToken, offer.json().transfer.id, 'accept')).statusCode, 200);
  assert.equal((await f.action(host.deviceToken, offer.json().transfer.id, 'decline')).statusCode, 409);
  assert.equal((await f.action(guest.token, offer.json().transfer.id, 'cancel')).statusCode, 200);
});

test('the receiver may accept before sender startup and acceptance extends the deadline from that moment', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  const offered = await f.offer(guest.token, session.id); assert.equal(offered.statusCode, 201, offered.body); const transfer = offered.json().transfer;
  f.advance(30_000);
  const accepted = await f.action(host.deviceToken, transfer.id, 'accept'); assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal(Date.parse((await f.list(guest.token)).transfers[0].expiresAt) - Date.parse(transfer.createdAt), 3_630_000);
  const started = await f.action(guest.token, transfer.id, 'start'); assert.equal(started.statusCode, 200, started.body);
  assert.deepEqual(started.json(), accepted.json());
});

test('file metadata strictly validates Windows names, bounded integer sizes and lowercase SHA-256', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  const invalid = [
    ...['', '.', '..', '../escape', 'C:\\escape', 'folder/file', 'file:stream', 'NUL', 'nul.txt', 'CONIN$', 'CLOCK$.txt', 'COM1.exe', 'LPT².txt', 'AUX .txt', 'trailing.', 'trailing ', 'bad\u0000name', 'bad\u001fname', 'bad\u007fname', 'bad\u0085name', 'bad\u200dname', 'bad\ue000name', 'bad\u0378name', 'bad\ud800name', 'bad\u00a0name', 'bad\u2028name', 'bad\u2029name', 'a'.repeat(256), '你'.repeat(86), 'e\u0301.txt', '.ssh', '.gnupg', 'SSH~1', 'GNUPG~123', '.ſſh'].map(name => ({ ...file, name })),
    ...[-1, 0.5, 2_147_483_649, '7', null].map(size => ({ ...file, size })),
    ...['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64), 'a'.repeat(64) + '\n', null].map(sha256 => ({ ...file, sha256 })),
    { ...file, from: 'host' }, { name: file.name },
  ];
  for (let index = 0; index < invalid.length; index++) {
    const result = await f.offer(index < 24 ? guest.token : host.deviceToken, session.id, invalid[index]); assert.equal(result.statusCode, 400, JSON.stringify(invalid[index]) + result.body);
  }
  for (const size of [0, 2_147_483_648]) {
    const offer = await f.offer(host.deviceToken, session.id, { ...file, name: '测试 😀.bin', size }); assert.equal(offer.statusCode, 201, offer.body);
    assert.equal((await f.action(host.deviceToken, offer.json().transfer.id, 'cancel')).statusCode, 200);
  }
  const boundary = await f.offer(host.deviceToken, session.id, { ...file, name: '你'.repeat(85) }); assert.equal(boundary.statusCode, 201, boundary.body);
});

test('unconfigured file relay disables offers and validates relay configuration at startup', async t => {
  for (const fileRelay of [
    { address: 'relay.example.test:9009', password: 'secret' }, { address: '[::1]:9009', password: 'secret' },
    { address: '127.0.0.1:0', password: 'secret' }, { address: '127.0.0.1:65536', password: 'secret' },
    { address: '0.0.0.0:9009', password: 'secret' }, { address: '224.0.0.1:9009', password: 'secret' },
    { address: '239.255.255.255:9009', password: 'secret' }, { address: '255.255.255.255:9009', password: 'secret' },
    { address: '127.0.0.1:9009', password: '' }, { address: '127.0.0.1:9009', password: 'x'.repeat(257) },
    ...[' secret', 'secret ', '\u0085secret', 'secret\u0085', 'bad\u0000secret', 'bad\rsecret', 'bad\nsecret', '密'.repeat(86)]
      .map(password => ({ address: '127.0.0.1:9009', password })),
  ]) {
    await assert.rejects(async () => { const app = await createApp({ databasePath: ':memory:', inviteCode, fileRelay }); await app.close(); }, /FILE_RELAY/);
  }
  const f = await fixture(t, { enabled: false }); const { guest, host, session } = await f.flow();
  assert.deepEqual(await f.list(guest.token), { available: false, transfers: [] });
  const offered = await f.offer(guest.token, session.id); assert.equal(offered.statusCode, 503, offered.body);
  assert.deepEqual(await f.list(host.deviceToken), { available: false, transfers: [] });
});

test('file sessions must be approved and online and offline cancellation cannot revive after heartbeat', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow(false);
  assert.equal((await f.offer(guest.token, session.id)).statusCode, 409);
  const rejected = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: false } }); assert.equal(rejected.statusCode, 200);
  assert.equal((await f.offer(host.deviceToken, session.id)).statusCode, 409);
  const next = await f.session(guest.token, host);
  const offered = await f.offer(guest.token, next.id); assert.equal(offered.statusCode, 201, offered.body); const id = offered.json().transfer.id;
  assert.equal((await f.action(guest.token, id, 'start')).statusCode, 200);
  f.advance(45_000);
  assert.equal((await f.action(host.deviceToken, id, 'accept')).statusCode, 409);
  assert.equal((await f.list(guest.token)).transfers[0].status, 'cancelled');
  await f.beat(host);
  assert.equal((await f.action(host.deviceToken, id, 'accept')).statusCode, 409);
  const queued = await f.offer(host.deviceToken, next.id); assert.equal(queued.statusCode, 201);
  f.advance(45_000); await f.beat(host);
  assert.equal((await f.list(guest.token)).transfers.find(item => item.id === queued.json().transfer.id)?.status, 'cancelled');
});

test('ending, revoking access and deleting the target cancel both file directions and clear credentials', async t => {
  for (const action of ['end', 'revoke', 'revoke-user', 'delete']) {
    const f = await fixture(t); const { owner, guest, host, session } = await f.flow();
    const outgoing = await f.offer(guest.token, session.id); const incoming = await f.offer(host.deviceToken, session.id);
    assert.equal(outgoing.statusCode, 201); assert.equal(incoming.statusCode, 201);
    const id = outgoing.json().transfer.id;
    const result = action === 'end'
      ? await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/end`, headers: headers(guest.token) })
      : await f.app.inject({ method: 'DELETE', url: `/v1/devices/${host.device.id}${action === 'revoke-user' ? '/access/' + guest.user.id : action === 'revoke' ? '/access' : ''}`, headers: headers(owner.token) });
    assert.equal(result.statusCode, 200, result.body);
    const listed = await f.list(guest.token); assert.equal(listed.transfers.length, 2); assert.ok(listed.transfers.every(item => item.status === 'cancelled'));
    assert.equal((await f.action(guest.token, id, 'start')).statusCode, 409);
    assert.equal((await f.action(host.deviceToken, incoming.json().transfer.id, 'start')).statusCode, action === 'delete' ? 404 : 409);
  }
});

test('file offer and every action authenticate before body parsing', async t => {
  let parsed = 0;
  const f = await fixture(t, { prepare: app => {
    app.addContentTypeParser('application/x-file-probe', { parseAs: 'string' }, (_request, _body, done) => { parsed++; done(null, file); });
  } });
  const { owner, guest, outsider, host, other, session } = await f.flow();
  const offered = await f.offer(guest.token, session.id); assert.equal(offered.statusCode, 201, offered.body); const id = offered.json().transfer.id;
  for (const token of ['', owner.token, outsider.token, other.deviceToken]) {
    for (const url of [`/v1/sessions/${session.id}/files`, ...['start', 'accept', 'finish', 'decline', 'cancel', 'fail'].map(action => `/v1/files/${id}/${action}`)]) {
      const result = await f.app.inject({ method: 'POST', url, headers: { ...headers(token), 'content-type': 'application/x-file-probe' }, payload: 'untrusted body' });
      assert.equal(result.statusCode, 404, result.body); assert.equal(parsed, 0);
    }
  }
  const result = await f.app.inject({ method: 'POST', url: `/v1/files/${id}/start`, headers: { ...headers(guest.token), 'content-type': 'application/x-file-probe' }, payload: 'body' });
  assert.equal(result.statusCode, 200, result.body); assert.equal(parsed, 1);
});

test('file authorization is rechecked after asynchronous body parsing for every mutation', async t => {
  for (const action of ['offer', 'start', 'accept', 'finish', 'decline', 'cancel', 'fail', 'logout', 'offline']) {
    const entered = deferred(); const release = deferred();
    const f = await fixture(t, { prepare: app => {
      app.addContentTypeParser('application/x-file-slow', { parseAs: 'string' }, async (_request: FastifyRequest, _body: string) => { entered.resolve(); await release.promise; return action === 'offer' || action === 'logout' ? file : {}; });
    } });
    const { owner, guest, host, session } = await f.flow();
    let id = '';
    if (action !== 'offer' && action !== 'logout') {
      const offered = await f.offer(guest.token, session.id); assert.equal(offered.statusCode, 201, offered.body); id = offered.json().transfer.id;
      if (action === 'finish') assert.equal((await f.action(host.deviceToken, id, 'accept')).statusCode, 200);
    }
    const url = action === 'offer' || action === 'logout' ? `/v1/sessions/${session.id}/files` : `/v1/files/${id}/${action === 'offline' ? 'accept' : action}`;
    const token = ['accept', 'finish', 'decline', 'offline'].includes(action) ? host.deviceToken : guest.token;
    const response = Promise.resolve(f.app.inject({ method: 'POST', url, headers: { ...headers(token), 'content-type': 'application/x-file-slow' }, payload: 'wait' }));
    await entered.promise;
    if (action === 'offline') f.advance(45_000);
    else {
      const invalidated = action === 'logout'
        ? await f.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: headers(guest.token) })
        : await f.app.inject({ method: 'DELETE', url: `/v1/devices/${host.device.id}/access`, headers: headers(owner.token) });
      assert.equal(invalidated.statusCode, 200);
    }
    release.resolve(); assert.equal((await response).statusCode, action === 'logout' ? 404 : 409);
    const listed = await f.list(host.deviceToken);
    assert.ok(listed.transfers.every(item => item.status === 'cancelled'));
  }
});

test('file offers expire after ten minutes, accepted transfers after one hour and terminal entries after five minutes', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  const first = await f.offer(guest.token, session.id); assert.equal(first.statusCode, 201);
  f.advance(600_000); await f.beat(host);
  assert.deepEqual((await f.list(guest.token)).transfers, []); assert.equal((await f.action(guest.token, first.json().transfer.id, 'start')).statusCode, 404);
  const next = await f.offer(guest.token, session.id); assert.equal(next.statusCode, 201);
  assert.equal((await f.action(host.deviceToken, next.json().transfer.id, 'accept')).statusCode, 200);
  const accepted = (await f.list(host.deviceToken)).transfers[0]; assert.equal(Date.parse(accepted.expiresAt) - Date.parse(accepted.createdAt), 3_600_000);
  f.advance(3_600_000); await f.beat(host); assert.deepEqual((await f.list(guest.token)).transfers, []);
  const terminal = await f.offer(guest.token, session.id); assert.equal(terminal.statusCode, 201);
  assert.equal((await f.action(host.deviceToken, terminal.json().transfer.id, 'decline')).statusCode, 200);
  f.advance(300_000); await f.beat(host); assert.deepEqual((await f.list(guest.token)).transfers, []);
});

test('only one active transfer per direction is allowed and file rate limits are separate per principal', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  const first = await f.offer(guest.token, session.id); assert.equal(first.statusCode, 201);
  assert.equal((await f.offer(guest.token, session.id)).statusCode, 409);
  assert.equal((await f.offer(host.deviceToken, session.id)).statusCode, 201);
  for (let index = 0; index < 28; index++) assert.equal((await f.offer(guest.token, session.id)).statusCode, 409);
  assert.equal((await f.action(guest.token, first.json().transfer.id, 'start')).statusCode, 429);
  assert.equal((await f.action(host.deviceToken, first.json().transfer.id, 'accept')).statusCode, 200);
  for (let index = 0; index < 120; index++) assert.equal((await f.app.inject({ url: '/v1/files', headers: headers(guest.token) })).statusCode, 200);
  assert.equal((await f.app.inject({ url: '/v1/files', headers: headers(guest.token) })).statusCode, 429);
  assert.equal((await f.app.inject({ url: '/v1/files', headers: headers(host.deviceToken) })).statusCode, 200);
});

test('file queue is capped at 128 metadata entries', async t => {
  const f = await fixture(t);
  const pending: { token: string; host: { device: { id: string }; deviceToken: string }; session: { id: string } }[] = [];
  for (let batch = 0; batch < 5; batch++) {
    const owner = await f.register();
    for (let index = 0; index < 30 && pending.length < 65; index++) {
      const host = await f.device(owner.token); await f.beat(host); const session = await f.session(owner.token, host);
      pending.push({ token: owner.token, host, session });
      if (pending.length <= 64) {
        assert.equal((await f.offer(owner.token, session.id)).statusCode, 201);
        assert.equal((await f.offer(host.deviceToken, session.id)).statusCode, 201);
      }
    }
  }
  assert.equal((await f.offer(pending[64].token, pending[64].session.id)).statusCode, 429);
  const existing = (await f.list(pending[0].token)).transfers[0];
  assert.equal((await f.action(pending[0].host.deviceToken, existing.id, 'decline')).statusCode, 200);
  assert.equal((await f.offer(pending[64].host.deviceToken, pending[64].session.id)).statusCode, 429);
  f.advance(300_000); for (const item of pending) await f.beat(item.host);
  assert.equal((await f.offer(pending[64].host.deviceToken, pending[64].session.id)).statusCode, 201);
});

test('file metadata and secrets disappear across restart and never enter audit or SQLite', async t => {
  const f = await fixture(t); const { owner, guest, host, session } = await f.flow();
  const offer = await f.offer(guest.token, session.id); assert.equal(offer.statusCode, 201, offer.body); const id = offer.json().transfer.id;
  const started = await f.action(guest.token, id, 'start'); assert.equal(started.statusCode, 200); const secret = started.json().secret;
  assert.equal((await f.action(host.deviceToken, id, 'accept')).statusCode, 200);
  assert.equal((await f.action(host.deviceToken, id, 'finish')).statusCode, 200);
  for (const token of [owner.token, guest.token]) {
    const audit = await f.app.inject({ url: '/v1/audit', headers: headers(token) }); assert.equal(audit.statusCode, 200);
    for (const value of [file.name, file.sha256, secret, relay.password, relay.address]) assert.ok(!audit.body.includes(value));
    const actions = audit.json().events.map((event: { action: string }) => event.action);
    for (const action of ['file.offered', 'file.started', 'file.accepted', 'file.completed']) assert.ok(actions.includes(action));
  }
  const listed = JSON.stringify(await f.list(guest.token)); assert.ok(!listed.includes(secret)); assert.ok(!listed.includes(relay.password)); assert.ok(!listed.includes(relay.address));
  await f.reopen(); assert.deepEqual((await f.list(guest.token)).transfers, []);
  assert.equal((await f.action(host.deviceToken, id, 'finish')).statusCode, 404);
  const stored = await readFile(f.databasePath);
  for (const value of [file.name, file.sha256, secret, relay.password]) assert.ok(!stored.includes(Buffer.from(value)));
});
