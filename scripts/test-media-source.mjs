import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import test from 'node:test';
import {source} from './media-manifest.mjs';

const moduleUrl = new URL('./media-source.mjs', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function tarMember(name, bytes, {type = '0', size = bytes.length, prefix = ''} = {}) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write('0000644\0', 100, 8);
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  header.write(type, 156, 1);
  header.write('ustar\0', 257, 6);
  header.write(prefix, 345, 155);
  header.fill(32, 148, 156);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
}

const tarball = entries => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
const fixtureBytes = Buffer.from('fixed license\r\n');
const fixtureMember = {member: 'nested/LICENSE', path: 'licenses/fixture.txt', size: fixtureBytes.length, sha256: hash(fixtureBytes)};

test('reads the requested regular source license bytes without changing them', async () => {
  assert.ok(existsSync(moduleUrl), 'The pure media source reader is not implemented.');
  const {readLicenseMembers} = await import(moduleUrl);
  const archive = tarball([
    tarMember('../ignored', Buffer.from('not extracted')),
    tarMember('LICENSE', fixtureBytes, {prefix: 'nested'}),
  ]);
  const licenses = readLicenseMembers(archive, [fixtureMember]);
  assert.equal(licenses.length, 1);
  assert.deepEqual(licenses[0], {...fixtureMember, bytes: fixtureBytes});
});

test('requires each license exactly once as a regular tar member', async () => {
  const {readLicenseMembers} = await import(moduleUrl);
  const member = tarMember(fixtureMember.member, fixtureBytes);
  assert.throws(() => readLicenseMembers(tarball([]), [fixtureMember]), /missing required source license/i);
  assert.throws(() => readLicenseMembers(tarball([member, member]), [fixtureMember]), /duplicate source license/i);
  for (const type of ['1', '2', '5', 'x']) {
    assert.throws(() => readLicenseMembers(tarball([
      tarMember(fixtureMember.member, fixtureBytes, {type}),
    ]), [fixtureMember]), /not a regular file/);
  }
});

test('checks the fixed license size and digest', async () => {
  const {readLicenseMembers} = await import(moduleUrl);
  assert.throws(() => readLicenseMembers(tarball([
    tarMember(fixtureMember.member, Buffer.concat([fixtureBytes, Buffer.from('extra')])),
  ]), [fixtureMember]), /source license size/);
  const changed = Buffer.from(fixtureBytes);
  changed[0] ^= 1;
  assert.throws(() => readLicenseMembers(tarball([
    tarMember(fixtureMember.member, changed),
  ]), [fixtureMember]), /SHA-256 mismatch/);
});

test('rejects invalid sizes and truncated tar member extents', async () => {
  const {readLicenseMembers} = await import(moduleUrl);
  const invalid = tarMember(fixtureMember.member, fixtureBytes);
  invalid.fill(56, 124, 135);
  assert.throws(() => readLicenseMembers(tarball([invalid]), [fixtureMember]), /Invalid Moonlight source tar member size/);
  const truncated = tarMember('other', Buffer.alloc(0), {size: 4096});
  assert.throws(() => readLicenseMembers(tarball([truncated]), [fixtureMember]), /Truncated Moonlight source tar member/);
  const truncatedPadding = tarMember('other', Buffer.from('x')).subarray(0, 513);
  assert.throws(() => readLicenseMembers(gzipSync(truncatedPadding), [fixtureMember]), /Truncated Moonlight source tar member/);
  assert.throws(() => readLicenseMembers(gzipSync(Buffer.alloc(100, 1)), [fixtureMember]), /Truncated Moonlight source tar header/);
});

test('bounds source decompression and rejects malformed gzip bytes', async () => {
  const {readLicenseMembers} = await import(moduleUrl);
  assert.throws(() => readLicenseMembers(gzipSync(Buffer.alloc(50 * 1024 * 1024 + 1)), [fixtureMember]),
    error => error.code === 'ERR_BUFFER_TOO_LARGE');
  assert.throws(() => readLicenseMembers(Buffer.from('not gzip'), [fixtureMember]),
    error => error.code === 'Z_DATA_ERROR');
});

test('only accepts the complete fixed Moonlight source archive', async () => {
  const {readMoonlightSource} = await import(moduleUrl);
  assert.throws(() => readMoonlightSource(Buffer.alloc(1)), /source archive size/);
  assert.throws(() => readMoonlightSource(Buffer.alloc(source.size)), /SHA-256 mismatch/);
});

test('records seven immutable source licenses and the six reviewed source pins', async () => {
  const {sourceLicenses, sourcePins} = await import(moduleUrl);
  assert.equal(sourceLicenses.length, 7);
  assert.equal(sourcePins.length, 6);
  assert.equal(sourceLicenses[0].path, 'LICENSE.moonlight.txt');
  assert.equal(sourcePins[0].commit, source.commit);
  assert.ok(Object.isFrozen(sourceLicenses) && sourceLicenses.every(Object.isFrozen));
  assert.ok(Object.isFrozen(sourcePins) && sourcePins.every(Object.isFrozen));
  assert.equal(new Set(sourceLicenses.map(item => item.member)).size, 7);
  assert.equal(new Set(sourceLicenses.map(item => item.path)).size, 7);
  assert.deepEqual(sourceLicenses.map(({size, sha256}) => [size, sha256]), [
    [35141, '589ed823e9a84c56feb95ac58e7cf384626b9cbf4fda2a907bc36e103de1bad2'],
    [35530, '91dce0f5e08fded79f0eaecd83d8eef8611ed82dfdac4a0eedcbcdcb5f5eb3c8'],
    [26430, 'fdc16967e0022d62197de82a6efd65638af8741a34248c72ae99df328ff3bb73'],
    [1079, 'f0fe7e9419c8b564491532bb8482b25d299d9f1b84aba74bb911b61bcd23e0c5'],
    [1060, '77f94e3be39938801163844b8bf9a4f12badcc0da136e9886e7da14a816d74d3'],
    [1072, '3fdda5f011d8490331950398e86427d67dfae05e048681476c2c6b8c34bdd033'],
    [884, '97f35b302b361680ec1e891e95d2d52097bb95abff361434916d99dc1305f127'],
  ]);
});
