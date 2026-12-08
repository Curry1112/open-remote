import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';

test('Compose separates server joining settings from relay settings', async () => {
  const compose = await readFile(resolve(process.cwd(), 'deploy/compose.yaml'), 'utf8');
  const relay = await readFile(resolve(process.cwd(), 'deploy/compose.relay.yaml'), 'utf8');
  const server = compose.match(/  server:\r?\n[\s\S]*?    expose:/)?.[0];

  assert.ok(server);
  for (const [target, source] of [
    ['EASYTIER_NETWORK_NAME', 'OPEN_REMOTE_NETWORK_NAME'],
    ['EASYTIER_NETWORK_SECRET', 'OPEN_REMOTE_NETWORK_SECRET'],
    ['EASYTIER_BOOTSTRAP_PEERS', 'OPEN_REMOTE_NETWORK_BOOTSTRAP_PEERS'],
  ]) assert.ok(server.includes(`${target}: \u0024{${source}:-}`), `${target} must come from ${source}`);
  assert.match(relay, /\$\{EASYTIER_NETWORK_NAME:/);
  assert.match(relay, /\$\{EASYTIER_NETWORK_SECRET:/);
});
