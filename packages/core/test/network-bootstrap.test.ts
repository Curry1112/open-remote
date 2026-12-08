import assert from 'node:assert/strict';
import test from 'node:test';
import { validateNetworkBootstrap, type NetworkBootstrap } from '../src/network-bootstrap.ts';

const secret = Buffer.alloc(32, 7).toString('base64url');
const valid: NetworkBootstrap = {
  networkName: 'open_remote_private',
  networkSecret: secret,
  bootstrapPeers: ['tcp://relay.example.com:11010', 'udp://[2001:db8::10]:11010'],
};

test('accepts a canonical private network bootstrap and returns only validated values', () => {
  assert.deepEqual(validateNetworkBootstrap(valid), valid);
});

test('rejects missing and unknown fields without echoing secrets', () => {
  for (const input of [
    {...valid, networkName: ''},
    {...valid, extra: 'unexpected'},
    {networkName: valid.networkName, networkSecret: valid.networkSecret},
    {...valid, networkSecret: 'not-a-secret'},
  ]) {
    assert.throws(() => validateNetworkBootstrap(input), error => {
      assert.equal((error as Error).message, '网络加入材料无效');
      assert.equal((error as Error).message.includes(valid.networkSecret), false);
      return true;
    });
  }
});

test('requires an application network name and rejects the reserved default', () => {
  for (const name of ['default', 'DEFAULT', 'has space', 'a/b', 'a.', 'é', '']) {
    assert.throws(() => validateNetworkBootstrap({...valid, networkName: name}), /网络加入材料无效/);
  }
  assert.doesNotThrow(() => validateNetworkBootstrap({...valid, networkName: 'A-1_private'}));
  assert.throws(() => validateNetworkBootstrap({...valid, networkName: 'a'.repeat(65)}), /网络加入材料无效/);
});

test('requires exactly 32 bytes in canonical base64url form', () => {
  for (const value of [
    Buffer.alloc(31, 7).toString('base64url'),
    Buffer.alloc(33, 7).toString('base64url'),
    `${secret.slice(0, -1)}=`,
    `${secret.slice(0, -1)}+`,
    `${secret.slice(0, -1)}_` + 'A',
    secret.slice(0, -1),
    'A'.repeat(42) + 'B',
  ]) {
    assert.throws(() => validateNetworkBootstrap({...valid, networkSecret: value}), /网络加入材料无效/);
  }
});

test('requires one or two bootstrap peers', () => {
  for (const peers of [[], ['tcp://relay.example.com:11010', 'udp://relay.example.com:11010', 'tcp://relay.example.com:11011']]) {
    assert.throws(() => validateNetworkBootstrap({...valid, bootstrapPeers: peers}), /网络加入材料无效/);
  }
});

test('accepts explicit TCP and UDP ports for DNS, IPv4 and bracketed IPv6 hosts', () => {
  assert.doesNotThrow(() => validateNetworkBootstrap({...valid, bootstrapPeers: [
    'tcp://127.0.0.1:1', 'UDP://[::1]:65535',
  ]}));
  assert.doesNotThrow(() => validateNetworkBootstrap({...valid, bootstrapPeers: ['tcp://localhost:11010']}));
});

test('rejects userinfo, paths, queries, fragments, whitespace and unsupported URI forms', () => {
  const invalidPeers = [
    'tcp://user@relay.example.com:11010', 'tcp://@relay.example.com:11010',
    'tcp://relay.example.com:11010/', 'tcp://relay.example.com:11010/path',
    'tcp://relay.example.com:11010?x=1', 'tcp://relay.example.com:11010#part',
    'http://relay.example.com:11010', 'tcp://relay.example.com',
    'tcp://relay.example.com:0', 'tcp://relay.example.com:65536',
    'tcp://relay.example.com:abc', 'tcp://relay.example.com:11010 ',
    'tcp://relay.example.com:11010\n', 'tcp://relay.example.com:11010\\path',
    'tcp://relay..example.com:11010', 'tcp://2001:db8::1:11010',
  ];
  for (const peer of invalidPeers) assert.throws(() => validateNetworkBootstrap({...valid, bootstrapPeers: [peer]}), /网络加入材料无效/);
});

test('rejects a peer whose UTF-8 form exceeds 512 bytes', () => {
  const peer = `tcp://${'a'.repeat(494)}.example:11010`;
  assert.ok(Buffer.byteLength(peer, 'utf8') > 512);
  assert.throws(() => validateNetworkBootstrap({...valid, bootstrapPeers: [peer]}), /网络加入材料无效/);
});

test('rejects non-plain values and does not accept inherited or symbol fields', () => {
  assert.throws(() => validateNetworkBootstrap(null), /网络加入材料无效/);
  assert.throws(() => validateNetworkBootstrap([]), /网络加入材料无效/);
  const inherited = Object.create({networkName: valid.networkName});
  Object.assign(inherited, {networkSecret: secret, bootstrapPeers: valid.bootstrapPeers});
  assert.throws(() => validateNetworkBootstrap(inherited), /网络加入材料无效/);
  const symbol = {...valid, [Symbol('extra')]: 'value'};
  assert.throws(() => validateNetworkBootstrap(symbol), /网络加入材料无效/);
});
