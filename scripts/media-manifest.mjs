import {createHash, timingSafeEqual} from 'node:crypto';

export const portable = Object.freeze({
  name: 'MoonlightPortable-x64-6.2.0.zip',
  url: 'https://github.com/moonlight-stream/moonlight-qt/releases/download/v6.2.0/MoonlightPortable-x64-6.2.0.zip',
  size: 37_242_232,
  sha256: '6f91d268b41ed5ca8066d9d7578dc403b8db190991ff48f00b1700465f8f7ebf',
  count: 323,
  expandedSize: 106_505_953,
  inventorySha256: '6011649a0fa039b4914af8ebc610b6c4d464deca831a4a8c855b1d4840a0e8c6',
});

export const source = Object.freeze({
  name: 'MoonlightSrc-6.2.0.tar.gz',
  url: 'https://github.com/moonlight-stream/moonlight-qt/releases/download/v6.2.0/MoonlightSrc-6.2.0.tar.gz',
  size: 2_059_493,
  sha256: '217afac54e4f8734f3d97b32cb8c8b46b677e87f25b77c945343dd06f359e189',
  commit: 'de2467e433821664cdd2224aad8c89a625be1ad9',
});

const sha256 = bytes => createHash('sha256').update(bytes).digest();

export function verifyDigest(bytes, expected) {
  const actual = sha256(bytes);
  const wanted = Buffer.from(expected, 'hex');
  if (wanted.length !== actual.length || !timingSafeEqual(actual, wanted)) {
    throw new Error('SHA-256 mismatch for pinned Moonlight asset.');
  }
  return actual.toString('hex');
}

export function validateArchiveEntries(entries) {
  if (entries.length > portable.count) throw new Error('Unexpected Moonlight ZIP member count.');
  const exact = new Set(), folded = new Set(), files = new Set();
  let total = 0;
  for (const entry of entries) {
    const directory = entry.fileName.endsWith('/');
    const name = directory ? entry.fileName.slice(0, -1) : entry.fileName;
    const parts = name.split('/');
    if (!name || name.includes('\\') || name.includes('\0') || /[<>:"|?*\x00-\x1f]/.test(name) || name.startsWith('/') ||
        parts.some(part => !part || part === '.' || part === '..' || /[ .]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
      throw new Error(`unsafe ZIP member path: ${entry.fileName}`);
    }
    const type = entry.versionMadeBy >>> 8;
    const unixMode = entry.externalFileAttributes >>> 16;
    if (type === 3 && (unixMode & 0xf000) !== (directory ? 0x4000 : 0x8000)) {
      throw new Error(`unsupported ZIP member type: ${entry.fileName}`);
    }
    const key = name.toLocaleLowerCase('en-US');
    if (exact.has(name) || folded.has(key)) throw new Error(`duplicate ZIP member: ${entry.fileName}`);
    exact.add(name);
    folded.add(key);
    if (directory) {
      if (entry.uncompressedSize !== 0) throw new Error(`invalid ZIP directory size: ${entry.fileName}`);
    } else {
      if (entry.uncompressedSize > 11 * 1024 * 1024) throw new Error(`Moonlight ZIP member exceeds its size cap: ${entry.fileName}`);
      files.add(key);
      total += entry.uncompressedSize;
      if (total > portable.expandedSize) throw new Error('Moonlight ZIP exceeds its expanded size cap.');
    }
  }
  for (const name of exact) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      if (files.has(parent.toLocaleLowerCase('en-US'))) {
        throw new Error(`ZIP file is a parent of another member: ${parent}`);
      }
    }
  }
  if (entries.length !== portable.count) throw new Error('Unexpected Moonlight ZIP member count.');
  const inventory = [...entries].map(({fileName, uncompressedSize}) => [fileName, uncompressedSize, fileName.endsWith('/')])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const inventoryHash = createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
  if (total !== portable.expandedSize || inventoryHash !== portable.inventorySha256) {
    throw new Error('Moonlight ZIP inventory differs from the reviewed v6.2.0 archive.');
  }
  return entries;
}
