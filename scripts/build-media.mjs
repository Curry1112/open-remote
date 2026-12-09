import {createHash} from 'node:crypto';
import {createWriteStream, existsSync} from 'node:fs';
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import yauzl from 'yauzl';
import {portable, source, validateArchiveEntries, verifyDigest} from './media-manifest.mjs';
import {verifyBundledMoonlight} from '../apps/desktop/src/bundled-media.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const staging = join(root, 'local/moonlight');
const output = resolve(root, 'apps/desktop/engines/media');
const prepared = join(staging, 'media-output');
const sourceLicenseHash = '589ed823e9a84c56feb95ac58e7cf384626b9cbf4fda2a907bc36e103de1bad2';
const preparedFixed = resolve(root, 'local/moonlight/media-output');
const outputFixed = resolve(root, 'apps/desktop/engines/media');

async function fetchPinned(asset) {
  const cached = join(staging, asset.name);
  if (existsSync(cached)) {
    if ((await stat(cached)).size !== asset.size) throw new Error(`Cached ${asset.name} has the wrong size.`);
    const bytes = await readFile(cached);
    if (bytes.length !== asset.size) throw new Error(`Cached ${asset.name} has the wrong size.`);
    verifyDigest(bytes, asset.sha256);
    return bytes;
  }
  let url = new URL(asset.url);
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (url.protocol !== 'https:' || (url.port && url.port !== '443') || !url.href.startsWith(`${url.origin}/`) ||
        !['github.com', 'release-assets.githubusercontent.com'].includes(url.hostname)) {
      throw new Error(`Refusing non-approved Moonlight download host: ${url.hostname}`);
    }
    const response = await fetch(url, {redirect: 'manual'});
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || redirects === 5) throw new Error(`Invalid redirect while downloading ${asset.name}.`);
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || !response.body) throw new Error(`Could not download pinned ${asset.name} (HTTP ${response.status}).`);
    const length = response.headers.get('content-length');
    if (length !== null && Number(length) !== asset.size) throw new Error(`${asset.name} has an unexpected Content-Length.`);
    const chunks = [];
    let size = 0;
    const reader = response.body.getReader();
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > asset.size) {
        await reader.cancel();
        throw new Error(`${asset.name} exceeds its pinned byte size.`);
      }
      chunks.push(Buffer.from(value));
    }
    if (size !== asset.size) throw new Error(`${asset.name} has an unexpected byte size.`);
    const bytes = Buffer.concat(chunks);
    verifyDigest(bytes, asset.sha256);
    await mkdir(staging, {recursive: true});
    await writeFile(cached, bytes, {flag: 'wx'});
    return bytes;
  }
  throw new Error(`Too many redirects while downloading ${asset.name}.`);
}

function sourceLicense(tarball) {
  const archive = gunzipSync(tarball, {maxOutputLength: 50 * 1024 * 1024});
  let offset = 0, license;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const fullName = prefix ? `${prefix}/${name}` : name;
    const rawSize = header.subarray(124, 136).toString('ascii').replace(/\0.*$/s, '').trim();
    if (!/^[0-7]+$/.test(rawSize)) throw new Error('Invalid Moonlight source tar member size.');
    const size = Number.parseInt(rawSize, 8);
    const body = offset + 512;
    if (!Number.isSafeInteger(size) || body + size > archive.length) throw new Error('Truncated Moonlight source tar member.');
    if (fullName === 'LICENSE' && (header[156] === 0 || header[156] === 48)) {
      if (license || size > 128 * 1024) throw new Error('Unexpected root LICENSE in Moonlight source tarball.');
      license = archive.subarray(body, body + size);
    }
    offset = body + Math.ceil(size / 512) * 512;
  }
  if (!license) throw new Error('Moonlight source archive has no root LICENSE file.');
  verifyDigest(license, sourceLicenseHash);
  return license;
}

async function archiveEntries(bytes) {
  return new Promise((resolveEntries, reject) => {
    yauzl.fromBuffer(bytes, {lazyEntries: true, decodeStrings: true, strictFileNames: true, validateEntrySizes: true}, (error, zip) => {
      if (error) return reject(error);
      const entries = [];
      zip.on('error', reject);
      zip.on('entry', entry => {
        entries.push(entry);
        if (entries.length > portable.count) {
          zip.close();
          reject(new Error('Unexpected Moonlight ZIP member count.'));
          return;
        }
        zip.readEntry();
      });
      zip.on('end', () => {
        try { resolveEntries(validateArchiveEntries(entries)); }
        catch (error) { reject(error); }
      });
      zip.readEntry();
    });
  });
}

async function extractVerified(bytes, destination, entries) {
  const files = [];
  await new Promise((resolveExtraction, reject) => {
    yauzl.fromBuffer(bytes, {lazyEntries: true, decodeStrings: true, strictFileNames: true, validateEntrySizes: true}, (error, zip) => {
      if (error) return reject(error);
      let settled = false;
      const fail = error => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(error);
      };
      zip.on('error', fail);
      zip.on('end', () => { if (!settled) resolveExtraction(); });
      zip.on('entry', entry => {
        (async () => {
          if (!entry.fileName.endsWith('/')) {
            const target = join(destination, ...entry.fileName.split('/'));
            const expected = entries.find(item => item.fileName === entry.fileName).uncompressedSize;
            let size = 0;
            const hash = createHash('sha256');
            const meter = new Transform({transform(chunk, _encoding, callback) {
              size += chunk.length;
              if (size > expected || size > 11 * 1024 * 1024) return callback(new Error(`Moonlight ZIP member exceeded its pinned size: ${entry.fileName}`));
              hash.update(chunk);
              callback(null, chunk);
            }});
            await mkdir(dirname(target), {recursive: true});
            const stream = await new Promise((resolveStream, rejectStream) => {
              zip.openReadStream(entry, (error, readable) => error ? rejectStream(error) : resolveStream(readable));
            });
            await pipeline(stream, meter, createWriteStream(target, {flags: 'wx'}));
            if (size !== expected) throw new Error(`Moonlight ZIP member has an unexpected size: ${entry.fileName}`);
            files.push({path: entry.fileName, size, sha256: hash.digest('hex')});
          }
          zip.readEntry();
        })().catch(fail);
      });
      zip.readEntry();
    });
  });
  return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

await mkdir(staging, {recursive: true});
const portableBytes = await fetchPinned(portable);
const sourceBytes = await fetchPinned(source);
const license = sourceLicense(sourceBytes);
const entries = await archiveEntries(portableBytes);
if (resolve(prepared) !== preparedFixed) throw new Error('Unexpected Moonlight staging output path.');
await rm(prepared, {recursive: true, force: true});
await mkdir(prepared, {recursive: true});
const runtimeFiles = await extractVerified(portableBytes, prepared, entries);
await writeFile(join(prepared, 'LICENSE.moonlight.txt'), license);
await writeFile(join(prepared, 'MEDIA_SOURCE.txt'), [
  'Moonlight portable x64 v6.2.0',
  `Official portable asset: ${portable.url}`,
  `Portable asset SHA-256: ${portable.sha256} (${portable.size} bytes)`,
  `Corresponding source: ${source.url}`,
  `Source archive SHA-256: ${source.sha256} (${source.size} bytes)`,
  `Source commit: ${source.commit}`,
  'LICENSE.moonlight.txt is the exact root LICENSE from the verified source archive.',
  'The portable archive contains no bundled THIRD-PARTY-LICENSES file; this provenance and license copy are not a complete license or redistribution audit.',
].join('\n') + '\n');
const recordFile = async path => {
  const bytes = await readFile(join(prepared, path));
  return {path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
};
const files = [...runtimeFiles, await recordFile('LICENSE.moonlight.txt'), await recordFile('MEDIA_SOURCE.txt')]
  .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const manifest = {
  schemaVersion: 1,
  component: 'moonlight',
  version: '6.2.0',
  asset: {url: portable.url, size: portable.size, sha256: portable.sha256,
    memberCount: portable.count, expandedSize: portable.expandedSize, inventorySha256: portable.inventorySha256},
  source: {url: source.url, size: source.size, sha256: source.sha256, commit: source.commit},
  files,
};
const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
await writeFile(join(prepared, 'MEDIA_MANIFEST.json'), manifestBytes);
export const mediaManifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
await verifyBundledMoonlight(prepared, mediaManifestSha256);
if (resolve(output) !== outputFixed) throw new Error('Unexpected Moonlight payload output path.');
await mkdir(dirname(output), {recursive: true});
await rm(output, {recursive: true, force: true});
await rename(prepared, output);
console.log(`Prepared verified Moonlight portable payload (${files.length} files); no executable was run.`);
