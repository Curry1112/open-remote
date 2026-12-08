import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { FastifyRequest } from 'fastify';
import { createApp } from '../src/index.js';

const password = 'clipboard-test-password';
const inviteCode = 'clipboard-test-invite';
const headers = (token: string) => ({ authorization: `Bearer ${token}` });
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};

async function fixture(t: TestContext, prepare?: (app: Awaited<ReturnType<typeof createApp>>) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'open-remote-clipboard-'));
  const databasePath = join(dir, 'test.sqlite');
  let clock = Date.parse('2026-12-06T12:00:00Z');
  let app = await createApp({ databasePath, inviteCode, now: () => clock });
  prepare?.(app);
  let sequence = 0;
  t.after(async () => {
    await app.close();
    const target = resolve(dir);
    assert.equal(dirname(target).toLowerCase(), resolve(tmpdir()).toLowerCase());
    assert.ok(basename(target).startsWith('open-remote-clipboard-'));
    await rm(target, { recursive: true, force: true });
  });
  const api = {
    get app() { return app; }, databasePath,
    advance(ms: number) { clock += ms; },
    async reopen() { await app.close(); app = await createApp({ databasePath, inviteCode, now: () => clock }); },
    async register() {
      const n = ++sequence;
      const result = await app.inject({ method: 'POST', url: '/v1/auth/register', remoteAddress: `198.51.100.${n}`, payload: { username: `user-${n}`, password, inviteCode } });
      assert.equal(result.statusCode, 201, result.body);
      return result.json<{ token: string; user: { id: string; username: string } }>();
    },
    async device(token: string) {
      const result = await app.inject({ method: 'POST', url: '/v1/devices', headers: headers(token), payload: { name: 'Clipboard host', platform: 'windows', address: 'host.example.test', network: 'manual' } });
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
    send(token: string, sessionId: string, text: string) {
      return app.inject({ method: 'POST', url: `/v1/sessions/${sessionId}/clipboard`, headers: headers(token), payload: { text } });
    },
    async messages(token: string) {
      const result = await app.inject({ url: '/v1/clipboard', headers: headers(token) });
      assert.equal(result.statusCode, 200, result.body);
      return result.json().messages as { id: string; sessionId: string; from: string; senderName: string; byteLength: number; createdAt: string; expiresAt: string }[];
    },
    take(token: string, id: string) { return app.inject({ method: 'POST', url: `/v1/clipboard/${id}/take`, headers: headers(token) }); },
    dismiss(token: string, id: string) { return app.inject({ method: 'DELETE', url: `/v1/clipboard/${id}`, headers: headers(token) }); },
  };
  return {
    ...api,
    get app() { return app; },
    async flow(approve = true) {
      const owner = await api.register(); const guest = await api.register(); const outsider = await api.register();
      const host = await api.device(owner.token); const other = await api.device(owner.token);
      await api.beat(host); await api.grant(owner.token, guest.token, host.device.id);
      const session = await api.session(guest.token, host, approve);
      return { owner, guest, outsider, host, other, session };
    },
  };
}

test('clipboard directions derive from requester and target credentials, with metadata only', async t => {
  const f = await fixture(t); const { owner, guest, outsider, host, other, session } = await f.flow();
  const outbound = await f.send(guest.token, session.id, 'private clipboard 文本');
  assert.equal(outbound.statusCode, 201, outbound.body);
  assert.deepEqual(Object.keys(outbound.json().message).sort(), ['byteLength', 'createdAt', 'expiresAt', 'from', 'id', 'senderName', 'sessionId']);
  const message = outbound.json().message;
  assert.equal(message.from, 'requester'); assert.equal(message.senderName, guest.user.username);
  assert.equal(message.byteLength, Buffer.byteLength('private clipboard 文本'));
  assert.equal(Date.parse(message.expiresAt) - Date.parse(message.createdAt), 120_000);
  assert.ok(!outbound.body.includes('private clipboard'));
  assert.deepEqual(await f.messages(host.deviceToken), [message]);
  for (const token of [owner.token, guest.token, outsider.token, other.deviceToken]) assert.deepEqual(await f.messages(token), []);
  for (const token of [owner.token, outsider.token, other.deviceToken]) {
    assert.equal((await f.send(token, session.id, 'impersonation')).statusCode, 404);
    assert.equal((await f.take(token, message.id)).statusCode, 404);
    assert.equal((await f.dismiss(token, message.id)).statusCode, 404);
  }
  const reply = await f.send(host.deviceToken, session.id, 'host reply');
  assert.equal(reply.statusCode, 201, reply.body);
  assert.equal(reply.json().message.from, 'host'); assert.equal(reply.json().message.senderName, 'Clipboard host');
  assert.deepEqual(await f.messages(guest.token), [reply.json().message]);
  assert.equal((await f.take(host.deviceToken, reply.json().message.id)).statusCode, 404);
  assert.equal((await f.take(guest.token, message.id)).statusCode, 404);
  assert.deepEqual((await f.take(host.deviceToken, message.id)).json(), { text: 'private clipboard 文本' });
});

test('owner requester user and local device tokens still have distinct clipboard directions', async t => {
  const f = await fixture(t); const owner = await f.register(); const host = await f.device(owner.token); await f.beat(host);
  const session = await f.session(owner.token, host);
  const sent = await f.send(owner.token, session.id, 'to local host');
  assert.equal(sent.statusCode, 201, sent.body); assert.equal(sent.json().message.from, 'requester');
  assert.deepEqual(await f.messages(owner.token), []); assert.equal((await f.messages(host.deviceToken)).length, 1);
  const reply = await f.send(host.deviceToken, session.id, 'to requesting account');
  assert.equal(reply.statusCode, 201); assert.equal(reply.json().message.from, 'host');
  assert.equal((await f.messages(owner.token)).length, 1);
});

test('clipboard take is once-only even concurrently, and only the recipient can dismiss', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  const sent = await f.send(host.deviceToken, session.id, 'take once');
  assert.equal(sent.statusCode, 201, sent.body);
  const results = await Promise.all([f.take(guest.token, sent.json().message.id), f.take(guest.token, sent.json().message.id)]);
  assert.deepEqual(results.map(result => result.statusCode).sort(), [200, 404]);
  const next = await f.send(guest.token, session.id, 'discard this');
  assert.equal(next.statusCode, 201);
  assert.equal((await f.dismiss(guest.token, next.json().message.id)).statusCode, 404);
  assert.equal((await f.dismiss(host.deviceToken, next.json().message.id)).statusCode, 200);
  assert.equal((await f.take(host.deviceToken, next.json().message.id)).statusCode, 404);
  assert.deepEqual(await f.messages(host.deviceToken), []);
});

test('pending, rejected and offline sessions cannot transfer clipboard text', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow(false);
  assert.equal((await f.send(guest.token, session.id, 'pending')).statusCode, 409);
  const rejected = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/decision`, headers: headers(host.deviceToken), payload: { approve: false } });
  assert.equal(rejected.statusCode, 200);
  assert.equal((await f.send(host.deviceToken, session.id, 'rejected')).statusCode, 409);
  const next = await f.session(guest.token, host);
  const queued = await f.send(host.deviceToken, next.id, 'before offline');
  assert.equal(queued.statusCode, 201);
  f.advance(45_000);
  assert.equal((await f.send(guest.token, next.id, 'offline')).statusCode, 409);
  assert.equal((await f.take(guest.token, queued.json().message.id)).statusCode, 409);
  await f.beat(host);
  assert.equal((await f.take(guest.token, queued.json().message.id)).statusCode, 200);
});

test('clipboard byte limits accept exact UTF8 boundaries and reject empty, NUL or oversized text', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  for (const text of ['a'.repeat(16_384), '你'.repeat(5_461) + 'a', '😀'.repeat(4_096), '\u0001'.repeat(16_384)]) {
    const sent = await f.send(guest.token, session.id, text);
    assert.equal(sent.statusCode, 201, sent.body); assert.equal(sent.json().message.byteLength, 16_384);
    assert.equal((await f.take(host.deviceToken, sent.json().message.id)).json().text, text);
  }
  for (const text of ['', 'before\u0000after']) assert.equal((await f.send(guest.token, session.id, text)).statusCode, 400);
  for (const text of ['a'.repeat(16_385), '你'.repeat(5_462), '😀'.repeat(4_097)]) assert.equal((await f.send(guest.token, session.id, text)).statusCode, 413);
  for (const payload of [{}, { text: 1 }, { text: 'body', from: 'host' }]) {
    assert.equal((await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/clipboard`, headers: headers(guest.token), payload })).statusCode, 400);
  }
});

test('clipboard expires at two minutes and each direction only keeps its latest text', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  const first = await f.send(guest.token, session.id, 'first'); assert.equal(first.statusCode, 201);
  const reverse = await f.send(host.deviceToken, session.id, 'reverse'); assert.equal(reverse.statusCode, 201);
  const latest = await f.send(guest.token, session.id, 'latest'); assert.equal(latest.statusCode, 201);
  assert.equal((await f.take(host.deviceToken, first.json().message.id)).statusCode, 404);
  assert.deepEqual(await f.messages(host.deviceToken), [latest.json().message]);
  assert.deepEqual(await f.messages(guest.token), [reverse.json().message]);
  f.advance(119_999); await f.beat(host);
  assert.equal((await f.messages(host.deviceToken)).length, 1);
  f.advance(1);
  assert.deepEqual(await f.messages(host.deviceToken), []); assert.deepEqual(await f.messages(guest.token), []);
  assert.equal((await f.take(host.deviceToken, latest.json().message.id)).statusCode, 404);
});

test('session end, sharing revocation and device deletion clear both clipboard directions', async t => {
  for (const action of ['end', 'revoke', 'delete']) {
    const f = await fixture(t); const { owner, guest, host, session } = await f.flow();
    const first = await f.send(guest.token, session.id, 'to host'); assert.equal(first.statusCode, 201);
    const second = await f.send(host.deviceToken, session.id, 'to guest'); assert.equal(second.statusCode, 201);
    const result = action === 'end'
      ? await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/end`, headers: headers(guest.token) })
      : await f.app.inject({ method: 'DELETE', url: `/v1/devices/${host.device.id}${action === 'revoke' ? '/access' : ''}`, headers: headers(owner.token) });
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(await f.messages(guest.token), []);
    if (action !== 'delete') assert.deepEqual(await f.messages(host.deviceToken), []);
    assert.equal((await f.take(guest.token, second.json().message.id)).statusCode, 404);
    assert.equal((await f.take(host.deviceToken, first.json().message.id)).statusCode, 404);
    assert.equal((await f.send(guest.token, session.id, 'late send')).statusCode, 409);
  }
});

test('clipboard identities and session permission are checked before reading request bodies', async t => {
  let parsed = 0;
  const f = await fixture(t, app => {
    app.addContentTypeParser('application/x-clipboard-probe', { parseAs: 'string' }, (_request, body, done) => { parsed++; done(null, { text: String(body) }); });
  });
  const { owner, guest, outsider, host, other, session } = await f.flow();
  for (const token of ['', owner.token, outsider.token, other.deviceToken]) {
    const result = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/clipboard`, headers: { ...headers(token), 'content-type': 'application/x-clipboard-probe' }, payload: 'untrusted body' });
    assert.equal(result.statusCode, 404, result.body); assert.equal(parsed, 0);
  }
  const allowed = await f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/clipboard`, headers: { ...headers(guest.token), 'content-type': 'application/x-clipboard-probe' }, payload: 'allowed body' });
  assert.equal(allowed.statusCode, 201, allowed.body); assert.equal(parsed, 1);
});

test('clipboard authorization is checked again after asynchronous body parsing', async t => {
  for (const revoke of [false, true]) {
    const entered = deferred(); const release = deferred();
    const f = await fixture(t, app => {
      app.addContentTypeParser('application/x-clipboard-slow', { parseAs: 'string' }, async (_request: FastifyRequest, body: string) => { entered.resolve(); await release.promise; return { text: body }; });
    });
    const { owner, guest, host, session } = await f.flow();
    await f.messages(host.deviceToken);
    const slow = f.app.inject({ method: 'POST', url: `/v1/sessions/${session.id}/clipboard`, headers: { ...headers(guest.token), 'content-type': 'application/x-clipboard-slow' }, payload: 'must never be queued' });
    const response = Promise.resolve(slow);
    await entered.promise;
    const invalidated = revoke
      ? await f.app.inject({ method: 'DELETE', url: `/v1/devices/${host.device.id}/access`, headers: headers(owner.token) })
      : await f.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: headers(guest.token) });
    assert.equal(invalidated.statusCode, 200);
    release.resolve();
    assert.equal((await response).statusCode, revoke ? 409 : 404);
    assert.deepEqual(await f.messages(host.deviceToken), []);
  }
});

test('clipboard is ephemeral across server restarts and audit events exclude all text', async t => {
  const f = await fixture(t); const { owner, guest, host, session } = await f.flow();
  const text = 'private-clipboard-marker-never-persisted-7462';
  const sent = await f.send(guest.token, session.id, text); assert.equal(sent.statusCode, 201);
  await f.take(host.deviceToken, sent.json().message.id);
  const discarded = await f.send(host.deviceToken, session.id, text); assert.equal(discarded.statusCode, 201);
  await f.dismiss(guest.token, discarded.json().message.id);
  const retained = await f.send(guest.token, session.id, text); assert.equal(retained.statusCode, 201);
  for (const token of [owner.token, guest.token]) {
    const audit = await f.app.inject({ url: '/v1/audit', headers: headers(token) });
    assert.equal(audit.statusCode, 200); assert.ok(!audit.body.includes(text));
    const actions = audit.json().events.map((event: { action: string }) => event.action);
    for (const action of ['clipboard.sent', 'clipboard.received', 'clipboard.dismissed']) assert.ok(actions.includes(action));
  }
  await f.reopen();
  assert.deepEqual(await f.messages(host.deviceToken), []);
  assert.equal((await f.take(host.deviceToken, retained.json().message.id)).statusCode, 404);
  assert.ok(!(await readFile(f.databasePath)).includes(Buffer.from(text)));
});

test('clipboard writes and metadata polling have bounded per-principal rate limits', async t => {
  const f = await fixture(t); const { guest, host, session } = await f.flow();
  for (let i = 0; i < 60; i++) assert.equal((await f.send(guest.token, session.id, 'latest text')).statusCode, 201);
  assert.equal((await f.send(guest.token, session.id, 'over rate')).statusCode, 429);
  assert.equal((await f.send(host.deviceToken, session.id, 'separate principal')).statusCode, 201);
  for (let i = 0; i < 120; i++) assert.equal((await f.app.inject({ url: '/v1/clipboard', headers: headers(guest.token) })).statusCode, 200);
  assert.equal((await f.app.inject({ url: '/v1/clipboard', headers: headers(guest.token) })).statusCode, 429);
});

test('the clipboard queue caps at 512 messages while allowing replacement at capacity', async t => {
  const f = await fixture(t);
  const pending: { token: string; host: { device: { id: string }; deviceToken: string }; session: { id: string }; messageId: string }[] = [];
  for (let batch = 0; batch < 9; batch++) {
    const owner = await f.register();
    for (let index = 0; index < 30 && pending.length < 257; index++) {
      const host = await f.device(owner.token); await f.beat(host);
      const session = await f.session(owner.token, host);
      if (pending.length < 256) {
        const sent = await f.send(owner.token, session.id, 'queued to host'); assert.equal(sent.statusCode, 201);
        const reply = await f.send(host.deviceToken, session.id, 'queued to account'); assert.equal(reply.statusCode, 201);
        pending.push({ token: owner.token, host, session, messageId: sent.json().message.id });
      } else pending.push({ token: owner.token, host, session, messageId: '' });
    }
  }
  const overflow = pending[256];
  assert.equal((await f.send(overflow.token, overflow.session.id, 'cannot exceed memory bound')).statusCode, 429);
  const existing = pending[255];
  const replaced = await f.send(existing.token, existing.session.id, 'replacement at capacity');
  assert.equal(replaced.statusCode, 201, replaced.body);
  assert.equal((await f.take(existing.host.deviceToken, existing.messageId)).statusCode, 404);
  assert.deepEqual(await f.messages(existing.host.deviceToken), [replaced.json().message]);
  assert.equal((await f.messages(pending[0].host.deviceToken)).length, 1);
});
