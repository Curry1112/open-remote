import assert from 'node:assert/strict';
import { test } from 'node:test';
import { networkBootstrapFromEnvironment } from '../src/network-config.js';

test('network bootstrap remains disabled when all EasyTier settings are empty', () => {
  assert.equal(networkBootstrapFromEnvironment({}), undefined);
  assert.equal(networkBootstrapFromEnvironment({
    EASYTIER_NETWORK_NAME: '', EASYTIER_NETWORK_SECRET: '', EASYTIER_BOOTSTRAP_PEERS: '',
  }), undefined);
});

test('network bootstrap reads the configured network and explicit peers', () => {
  assert.deepEqual(networkBootstrapFromEnvironment({
    EASYTIER_NETWORK_NAME: 'private_overlay',
    EASYTIER_NETWORK_SECRET: 'A'.repeat(43),
    EASYTIER_BOOTSTRAP_PEERS: 'tcp://relay.example.test:11010,udp://192.0.2.4:11010',
  }), {
    networkName: 'private_overlay',
    networkSecret: 'A'.repeat(43),
    bootstrapPeers: ['tcp://relay.example.test:11010', 'udp://192.0.2.4:11010'],
  });
});

test('partial and invalid network bootstrap settings fail with a fixed message', () => {
  for (const env of [
    { EASYTIER_NETWORK_NAME: 'private_overlay' },
    { EASYTIER_NETWORK_NAME: 'private_overlay', EASYTIER_NETWORK_SECRET: 'secret' },
    { EASYTIER_NETWORK_NAME: 'private_overlay', EASYTIER_NETWORK_SECRET: 'A'.repeat(43), EASYTIER_BOOTSTRAP_PEERS: 'tcp://relay.example.test' },
  ]) {
    assert.throws(() => networkBootstrapFromEnvironment(env), { message: 'EASYTIER network bootstrap configuration is invalid' });
  }
});
