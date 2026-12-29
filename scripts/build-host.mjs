import {createHash} from 'node:crypto';
import {mkdir, readFile, rm, writeFile, rename} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {installer, source, verifyDigest} from './host-manifest.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cache = join(root, 'local', 'host-cache');
const output = join(root, 'apps', 'desktop', 'engines', 'host');
const staging = join(root, 'local', 'host-output');

async function fetchPinned(asset) {
  const cached = join(cache, asset.name);
  try {
    const bytes = await readFile(cached);
    if (bytes.length === asset.size) { verifyDigest(bytes, asset.sha256); return bytes; }
  } catch { /* Fetch a missing or invalid cache entry below. */ }
  let url = new URL(asset.url);
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (url.protocol !== 'https:' || (url.port && url.port !== '443') ||
        !['github.com', 'release-assets.githubusercontent.com', 'codeload.github.com'].includes(url.hostname)) {
      throw new Error(`Refusing non-approved Apollo download host: ${url.hostname}`);
    }
    const response = await fetch(url, {redirect: 'manual'});
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || redirects === 5) throw new Error(`Invalid redirect while downloading ${asset.name}.`);
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || !response.body) throw new Error(`Could not download pinned ${asset.name} (HTTP ${response.status}).`);
    const chunks = [];
    let size = 0;
    const reader = response.body.getReader();
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > asset.size) { await reader.cancel(); throw new Error(`${asset.name} exceeds its pinned byte size.`); }
      chunks.push(Buffer.from(value));
    }
    if (size !== asset.size) throw new Error(`${asset.name} has an unexpected byte size.`);
    const bytes = Buffer.concat(chunks);
    verifyDigest(bytes, asset.sha256);
    await mkdir(cache, {recursive: true});
    await writeFile(cached, bytes);
    return bytes;
  }
  throw new Error(`Too many redirects while downloading ${asset.name}.`);
}

const installerBytes = await fetchPinned(installer);
const sourceBytes = await fetchPinned(source);
await rm(staging, {recursive: true, force: true});
await mkdir(staging, {recursive: true});
await writeFile(join(staging, installer.name), installerBytes);
await writeFile(join(staging, source.name), sourceBytes);
await writeFile(join(staging, 'LICENSE.apollo.txt'), await readFile(join(root, 'apps', 'desktop', 'host-license.apollo.txt')));
await writeFile(join(staging, 'HOST_SOURCE.txt'), [
  'Apollo Windows host installer v0.4.6',
  `Installer: ${installer.url}`,
  `Installer SHA-256: ${installer.sha256} (${installer.size} bytes)`,
  `Source archive: ${source.url}`,
  `Source archive SHA-256: ${source.sha256} (${source.size} bytes)`,
  `Source commit: ${source.commit}`,
  'The installer is executed only after an explicit in-app install action.',
  'The installed host still requires isolated Windows verification for capture, encoding, input, audio, UAC and uninstall behavior.',
].join('\n') + '\n');
const record = async path => {
  const bytes = await readFile(join(staging, path));
  return {path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
};
const files = await Promise.all([installer.name, source.name, 'LICENSE.apollo.txt', 'HOST_SOURCE.txt'].map(record));
const manifestBytes = Buffer.from(JSON.stringify({
  schemaVersion: 1, component: 'apollo-host', version: '0.4.6',
  asset: installer, source, files: files.sort((a, b) => a.path.localeCompare(b.path)),
}, null, 2) + '\n');
await writeFile(join(staging, 'HOST_MANIFEST.json'), manifestBytes);
await rm(output, {recursive: true, force: true});
await mkdir(dirname(output), {recursive: true});
await rename(staging, output);
export const hostManifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
console.log(`Prepared verified Apollo host payload (${files.length} files); no executable was run.`);
