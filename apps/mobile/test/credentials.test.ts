import assert from 'node:assert/strict';
import test from 'node:test';
import { createCredentialStore, createStreamProfileStore, type SecureStorage } from '../src/credentials.ts';

const credentials = { serverUrl: 'https://service.example', token: 'server-issued-token' };

function storage(initial: string | null = null) {
  let value = initial;
  const calls: Array<[string, string?, string?]> = [];
  const native: SecureStorage = {
    async isAvailableAsync() { calls.push(['available']); return true; },
    async getItemAsync(key) { calls.push(['read', key]); return value; },
    async setItemAsync(key, next) { calls.push(['write', key, next]); value = next; },
    async deleteItemAsync(key) { calls.push(['clear', key]); value = null; },
  };
  return { native, calls };
}

test('stores one validated origin/token record in secure storage and restores it', async () => {
  const { native, calls } = storage();
  const store = createCredentialStore(native);
  await store.write({ ...credentials, serverUrl: 'https://service.example/' });
  assert.deepEqual(await store.read(), credentials);
  await store.clear();
  assert.equal(await store.read(), null);
  const writes = calls.filter(([operation]) => operation === 'write');
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0][2]!), credentials);
  assert.equal(calls.find(([operation]) => operation === 'read')![1], writes[0][1]);
  assert.equal(calls.find(([operation]) => operation === 'clear')![1], writes[0][1]);
  assert.equal(writes[0][1]!.includes(credentials.token), false);
});

test('empty secure storage has no credentials', async () => {
  const { native, calls } = storage();
  assert.equal(await createCredentialStore(native).read(), null);
  assert.equal(calls.some(([operation]) => operation === 'clear'), false);
});

test('unavailable secure storage rejects all operations without falling back', async () => {
  const { native, calls } = storage();
  native.isAvailableAsync = async () => false;
  const store = createCredentialStore(native);
  await assert.rejects(store.read(), /安全存储/);
  await assert.rejects(store.write(credentials), /安全存储/);
  await assert.rejects(store.clear(), /安全存储/);
  assert.deepEqual(calls, []);
});

test('invalid persisted records are removed before restore', async () => {
  for (const invalid of [
    '{broken json',
    'null',
    '[]',
    JSON.stringify({ serverUrl: credentials.serverUrl }),
    JSON.stringify({ ...credentials, token: '' }),
    JSON.stringify({ ...credentials, token: 'bad/token' }),
    JSON.stringify({ ...credentials, token: 'x'.repeat(513) }),
    JSON.stringify({ ...credentials, token: 'contains space' }),
    JSON.stringify({ ...credentials, token: 'unicode\u00a0space' }),
    JSON.stringify({ ...credentials, token: 'control\u0000character' }),
    JSON.stringify({ ...credentials, serverUrl: 'http://remote.example' }),
  ]) {
    const { native, calls } = storage(invalid);
    assert.equal(await createCredentialStore(native).read(), null);
    assert.equal(calls.filter(([operation]) => operation === 'clear').length, 1);
  }
});

test('invalid credentials cannot be written', async () => {
  const { native, calls } = storage();
  const store = createCredentialStore(native);
  for (const token of ['\n', 'bad/token', 'x'.repeat(513)]) await assert.rejects(store.write({ ...credentials, token }), /凭据/);
  await assert.rejects(store.write({ ...credentials, serverUrl: 'http://remote.example' }));
  assert.equal(calls.some(([operation]) => operation === 'write'), false);
});

test('local HTTP requires the explicit development option', async () => {
  const local = { ...credentials, serverUrl: 'http://localhost:8787' };
  const { native } = storage();
  await assert.rejects(createCredentialStore(native).write(local));
  const store = createCredentialStore(native, { allowLocalHttp: true });
  await store.write(local);
  assert.deepEqual(await store.read(), local);
});

test('native read/write/delete failures surface to the caller', async () => {
  const { native } = storage();
  const store = createCredentialStore(native);
  native.getItemAsync = async () => { throw new Error('read denied'); };
  await assert.rejects(store.read(), /read denied/);
  native.setItemAsync = async () => { throw new Error('write denied'); };
  await assert.rejects(store.write(credentials), /write denied/);
  native.deleteItemAsync = async () => { throw new Error('delete denied'); };
  await assert.rejects(store.clear(), /delete denied/);
});

test('failure to remove an invalid record blocks restoration', async () => {
  const { native } = storage('not json');
  native.deleteItemAsync = async () => { throw new Error('delete denied'); };
  await assert.rejects(createCredentialStore(native).read(), /delete denied/);
});


test('the API token alphabet and 512-character boundary remain valid', async () => {
  const { native } = storage(); const store = createCredentialStore(native);
  const record = { ...credentials, token: 'A'.repeat(507) + '0._~-' };
  assert.equal(record.token.length, 512); await store.write(record); assert.deepEqual(await store.read(), record);
});

test('stream preferences are validated and kept in a separate secure record', async () => {
  const { native, calls } = storage();
  const store = createStreamProfileStore(native);
  const profile = { app: '  Desktop  ', resolution: '2560x1440' as const, fps: 120 as const, bitrate: 35, codec: 'hevc' as const, fullscreen: false };
  await store.write(profile);
  assert.deepEqual(await store.read(), profile);
  assert.equal(calls.filter(([operation, key]) => operation === 'write' && key === 'open-remote.credentials.v1').length, 0);
  await assert.rejects(store.write({ ...profile, bitrate: 0 }), /码率/);
  await assert.rejects(store.write({ ...profile, app: '--quit' }), /应用/);
  await store.clear();
  assert.equal(await store.read(), null);
});
