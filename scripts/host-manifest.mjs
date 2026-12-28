import {createHash, timingSafeEqual} from 'node:crypto';

// Apollo 0.4.6 is the fixed host build used by the desktop installer.
// The installer is fetched only from the pinned GitHub release and is never executed by the build.
export const installer = Object.freeze({
  name: 'Apollo-0.4.6.exe',
  url: 'https://github.com/ClassicOldSong/Apollo/releases/download/v0.4.6/Apollo-0.4.6.exe',
  size: 17_529_901,
  sha256: '42b2aefaacb3474511517a56b96ee9f0517f30ac38b5dd2fda9fd5b478f5021a',
});

export const source = Object.freeze({
  name: 'Apollo-v0.4.6.tar.gz',
  url: 'https://github.com/ClassicOldSong/Apollo/archive/refs/tags/v0.4.6.tar.gz',
  size: 25_710_504,
  sha256: '48bc422658d2767fe04444ff40b337ef522b623427bdcf3cf7606ae4b2482113',
  commit: '0cd32abaaa141d262477d039ac447b38fe99c394',
});

export function verifyDigest(bytes, expected) {
  const actual = createHash('sha256').update(bytes).digest();
  const wanted = Buffer.from(expected, 'hex');
  if (wanted.length !== actual.length || !timingSafeEqual(actual, wanted)) throw new Error('SHA-256 mismatch for pinned Apollo asset.');
  return actual.toString('hex');
}
