import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createApp } from './index.js';
import { networkBootstrapFromEnvironment } from './network-config.js';

const databasePath = resolve(process.env.DATABASE_PATH ?? 'data/open-remote.sqlite');
const inviteCode = process.env.REGISTRATION_CODE || randomBytes(18).toString('base64url');
const networkBootstrap = networkBootstrapFromEnvironment(process.env);
const port = Number(process.env.PORT ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535');
const trustProxy = process.env.TRUST_PROXY?.split(',').map(entry => entry.trim());
const fileRelay = process.env.FILE_RELAY_ADDRESS === undefined && process.env.FILE_RELAY_PASSWORD === undefined ? undefined
  : { address: process.env.FILE_RELAY_ADDRESS ?? '', password: process.env.FILE_RELAY_PASSWORD ?? '' };
await mkdir(dirname(databasePath), { recursive: true });
const app = await createApp({ databasePath, inviteCode, trustProxy, fileRelay, networkBootstrap });
try {
  const address = await app.listen({ host: process.env.HOST ?? '127.0.0.1', port });
  if (!process.env.REGISTRATION_CODE) console.log(`Registration code for this process: ${inviteCode}`);
  console.log(`Open Remote control service listening at ${address}`);
} catch {
  await app.close();
  console.error('Unable to start the control service; check the host, port and database path.');
  process.exitCode = 1;
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => { await app.close(); });
}
