import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {test} from 'node:test';
import {stageNetworkArtifact, verifyNetworkArtifact} from './network-artifact.mjs';

const metadata = {projectCommit: 'a'.repeat(40), repository: 'Curry1112/open-remote', runId: '123', runAttempt: '1'};
const names = ['easytier-core.exe', 'easytier-cli.exe', 'wintun.dll', 'network-helper.exe',
  'LICENSE.open-remote.txt', 'LICENSE.easytier.txt', 'LICENSE.wintun.txt', 'THIRD_PARTY_LICENSES.txt',
  'SOURCE.txt', 'easytier-windows.patch', 'rust-tun-owned.patch', 'build.json'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'open-remote-artifact-'));
  t.after(() => {
    assert(isAbsolute(root) && root.startsWith(join(tmpdir(), 'open-remote-artifact-')));
    return rm(root, {recursive: true, force: true});
  });
  const payload = join(root, 'engines/network/setup-payload');
  const output = join(root, 'local/network-artifact');
  await mkdir(payload, {recursive: true});
  await mkdir(join(root, 'local'));
  await writeFile(join(root, 'local/network-setup.exe'), 'inert setup fixture; never execute');
  const files = {};
  for (const name of names) {
    const bytes = Buffer.from(name === 'SOURCE.txt' ? `Project commit: ${metadata.projectCommit}\n` : `inert ${name}`);
    files[name] = hash(bytes);
    await writeFile(join(payload, name), bytes);
  }
  await writeFile(join(payload, 'inventory.json'), JSON.stringify({files}));
  return {root, payload, output};
}

test('snapshot preserves exact setup/public records and binds source and run metadata', async t => {
  const {root, payload, output} = await fixture(t);
  const digest = await stageNetworkArtifact(root, metadata);
  const manifest = await verifyNetworkArtifact(output, digest);
  assert.equal(digest, hash(await readFile(join(output, 'NETWORK_ARTIFACT.json'))));
  assert.deepEqual(manifest.source, metadata);
  const delivered = names.filter(name => !/\.(exe|dll)$/.test(name)).concat('inventory.json', 'network-setup.exe').sort();
  assert.deepEqual((await readdir(output)).sort(), delivered.concat('NETWORK_ARTIFACT.json').sort());
  for (const name of delivered) {
    const origin = name === 'network-setup.exe' ? join(root, 'local', name) : join(payload, name);
    assert.deepEqual(await readFile(join(output, name)), await readFile(origin));
  }
  await assert.rejects(stageNetworkArtifact(root, metadata), /already exists/);
});

test('staging rejects stale sources, invalid inventories and unsafe input files before creating output', async t => {
  const changes = {
    'source commit': async ({payload}) => writeFile(join(payload, 'SOURCE.txt'), `Project commit: ${'b'.repeat(40)}\n`),
    'corrupt core': async ({payload}) => writeFile(join(payload, 'easytier-core.exe'), 'changed'),
    'missing file': async ({payload}) => rm(join(payload, 'LICENSE.wintun.txt')),
    'extra file': async ({payload}) => writeFile(join(payload, 'secret.toml'), 'private fixture'),
    'empty setup': async ({root}) => writeFile(join(root, 'local/network-setup.exe'), ''),
    'inventory names': async ({payload}) => writeFile(join(payload, 'inventory.json'), '{"files":{}}'),
  };
  for (const [name, change] of Object.entries(changes)) await t.test(name, async t => {
    const paths = await fixture(t);
    await change(paths);
    await assert.rejects(stageNetworkArtifact(paths.root, metadata));
    await assert.rejects(readFile(join(paths.output, 'NETWORK_ARTIFACT.json')), {code: 'ENOENT'});
  });
  await t.test('valid inventory with stale source commit', async t => {
    const {root, payload} = await fixture(t);
    const bytes = Buffer.from(`Project commit: ${'b'.repeat(40)}\n`);
    await writeFile(join(payload, 'SOURCE.txt'), bytes);
    const inventory = JSON.parse(await readFile(join(payload, 'inventory.json'), 'utf8'));
    inventory.files['SOURCE.txt'] = hash(bytes);
    await writeFile(join(payload, 'inventory.json'), JSON.stringify(inventory));
    await assert.rejects(stageNetworkArtifact(root, metadata), /source commit/);
  });
  await t.test('linked payload directory', async t => {
    const {root} = await fixture(t);
    // Check the same directory boundary without requiring Windows file-symlink privileges.
    const linkedRoot = join(root, 'linked-root');
    await mkdir(linkedRoot);
    await mkdir(join(linkedRoot, 'engines'));
    await symlink(join(root, 'engines/network'), join(linkedRoot, 'engines/network'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(stageNetworkArtifact(linkedRoot, metadata), /regular directory/);
  });
});

test('verification rejects changed snapshots, manifest substitution and unexpected files', async t => {
  for (const mode of ['changed setup', 'missing record', 'extra file', 'manifest substitution', 'linked directory']) {
    await t.test(mode, async t => {
      const {root, output} = await fixture(t);
      const digest = await stageNetworkArtifact(root, metadata);
      if (mode === 'changed setup') await writeFile(join(output, 'network-setup.exe'), 'changed');
      if (mode === 'missing record') await rm(join(output, 'SOURCE.txt'));
      if (mode === 'extra file') await writeFile(join(output, 'secret.toml'), 'private fixture');
      if (mode === 'manifest substitution') await writeFile(join(output, 'NETWORK_ARTIFACT.json'), '{}');
      if (mode === 'linked directory') await symlink(join(root, 'engines'), join(output, 'extra'), process.platform === 'win32' ? 'junction' : 'dir');
      await assert.rejects(verifyNetworkArtifact(output, digest));
    });
  }
});
