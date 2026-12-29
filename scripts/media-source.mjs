import {gunzipSync} from 'node:zlib';
import {source, verifyDigest} from './media-manifest.mjs';

export const sourceLicenses = Object.freeze([
  Object.freeze({member: 'LICENSE', path: 'LICENSE.moonlight.txt', size: 35141, sha256: '589ed823e9a84c56feb95ac58e7cf384626b9cbf4fda2a907bc36e103de1bad2'}),
  Object.freeze({member: 'moonlight-common-c/moonlight-common-c/LICENSE.txt', path: 'licenses/LICENSE.moonlight-common-c.txt', size: 35530, sha256: '91dce0f5e08fded79f0eaecd83d8eef8611ed82dfdac4a0eedcbcdcb5f5eb3c8'}),
  Object.freeze({member: 'h264bitstream/LICENSE', path: 'licenses/LICENSE.h264bitstream.txt', size: 26430, sha256: 'fdc16967e0022d62197de82a6efd65638af8741a34248c72ae99df328ff3bb73'}),
  Object.freeze({member: 'qmdnsengine/qmdnsengine/LICENSE.txt', path: 'licenses/LICENSE.qmdnsengine.txt', size: 1079, sha256: 'f0fe7e9419c8b564491532bb8482b25d299d9f1b84aba74bb911b61bcd23e0c5'}),
  Object.freeze({member: 'moonlight-common-c/moonlight-common-c/enet/LICENSE', path: 'licenses/LICENSE.ENet.txt', size: 1060, sha256: '77f94e3be39938801163844b8bf9a4f12badcc0da136e9886e7da14a816d74d3'}),
  Object.freeze({member: 'moonlight-common-c/moonlight-common-c/nanors/LICENSE', path: 'licenses/LICENSE.nanors.txt', size: 1072, sha256: '3fdda5f011d8490331950398e86427d67dfae05e048681476c2c6b8c34bdd033'}),
  Object.freeze({member: 'app/SDL_GameControllerDB/LICENSE', path: 'licenses/LICENSE.SDL_GameControllerDB.txt', size: 884, sha256: '97f35b302b361680ec1e891e95d2d52097bb95abff361434916d99dc1305f127'}),
]);

export const sourcePins = Object.freeze([
  Object.freeze({path: '.', repository: 'moonlight-stream/moonlight-qt', commit: 'de2467e433821664cdd2224aad8c89a625be1ad9'}),
  Object.freeze({path: 'moonlight-common-c/moonlight-common-c', repository: 'moonlight-stream/moonlight-common-c', commit: 'f900dd4767759c7b9d0e93bcea666b55c69ea62f'}),
  Object.freeze({path: 'qmdnsengine/qmdnsengine', repository: 'cgutman/qmdnsengine', commit: '920c097ffa742e2968290f15d4dde6693aec02e5'}),
  Object.freeze({path: 'app/SDL_GameControllerDB', repository: 'gabomdq/SDL_GameControllerDB', commit: '8d9fefd7b810f2541f78cc7a8ccbd185bc84c7a5'}),
  Object.freeze({path: 'moonlight-common-c/moonlight-common-c/enet', repository: 'cgutman/enet', commit: 'aca87840b57f045a1f7f9299e4b1b9b8e2a5e2f1'}),
  Object.freeze({path: 'moonlight-common-c/moonlight-common-c/nanors', repository: 'sleepybishop/nanors', commit: 'b1e3c22ca0cdc0bb83e3cd6ed1a2fc77869ed99a'}),
]);

export function readLicenseMembers(tarball, records) {
  const archive = gunzipSync(tarball, {maxOutputLength: 50 * 1024 * 1024});
  const wanted = new Map(records.map(record => [record.member, record]));
  const found = new Map();
  let offset = 0;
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
    const paddedSize = Math.ceil(size / 512) * 512;
    if (!Number.isSafeInteger(size) || body + paddedSize > archive.length) {
      throw new Error('Truncated Moonlight source tar member.');
    }
    const record = wanted.get(fullName);
    if (record) {
      const type = header[156];
      if (type !== 0 && type !== 48) throw new Error(`Moonlight source license is not a regular file: ${fullName}`);
      if (found.has(fullName)) throw new Error(`Duplicate source license in Moonlight archive: ${fullName}`);
      if (size !== record.size) throw new Error(`Moonlight source license size mismatch: ${fullName}`);
      const bytes = archive.subarray(body, body + size);
      verifyDigest(bytes, record.sha256);
      found.set(fullName, {...record, bytes});
    }
    offset = body + paddedSize;
  }
  if (offset < archive.length && offset + 512 > archive.length) throw new Error('Truncated Moonlight source tar header.');
  const missing = [...wanted.keys()].filter(name => !found.has(name));
  if (missing.length) throw new Error(`Moonlight source archive is missing required source license: ${missing[0]}`);
  return records.map(record => found.get(record.member));
}

export function readMoonlightSource(bytes) {
  if (bytes.length !== source.size) throw new Error('Moonlight source archive size mismatch.');
  verifyDigest(bytes, source.sha256);
  return {archive: bytes, licenses: readLicenseMembers(bytes, sourceLicenses)};
}
