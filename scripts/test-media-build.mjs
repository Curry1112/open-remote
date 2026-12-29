import assert from 'node:assert/strict';
import test from 'node:test';
import {portable, validateArchiveEntries, verifyDigest} from './media-manifest.mjs';

test('rejects a downloaded asset with a mismatched SHA-256 digest', () => {
  assert.throws(() => verifyDigest(Buffer.from('wrong bytes'), '0'.repeat(64)), /SHA-256 mismatch/);
});

test('rejects unsafe ZIP member paths', () => {
  for (const fileName of ['../escape.dll', '/absolute.dll', 'C:/escape.dll', 'nested\\escape.dll', 'nested/../escape.dll', 'con.txt']) {
    assert.throws(() => validateArchiveEntries([{fileName, uncompressedSize: 1}]), /unsafe ZIP member path/);
  }
});

test('rejects duplicate, unexpected, and linked ZIP members', () => {
  assert.throws(() => validateArchiveEntries([
    {fileName: 'Moonlight.exe', uncompressedSize: 1},
    {fileName: 'moonlight.exe', uncompressedSize: 1},
  ]), /duplicate ZIP member/);
  const unexpected = Array.from({length: portable.count}, (_, index) => ({
    fileName: index === 0 ? 'unapproved.dll' : `approved/${index}.bin`,
    uncompressedSize: index === 0 ? 1 : 0,
  }));
  assert.throws(() => validateArchiveEntries(unexpected), /inventory differs/);
  assert.throws(() => validateArchiveEntries([{
    fileName: 'Moonlight.exe', uncompressedSize: 1,
    versionMadeBy: 3 << 8, externalFileAttributes: 0xa1ff0000,
  }]), /unsupported ZIP member type/);
});
