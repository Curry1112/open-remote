import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {appendFile, lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const payloadNames = ['easytier-core.exe', 'easytier-cli.exe', 'wintun.dll', 'network-helper.exe',
  'LICENSE.open-remote.txt', 'LICENSE.easytier.txt', 'LICENSE.wintun.txt', 'THIRD_PARTY_LICENSES.txt',
  'SOURCE.txt', 'easytier-windows.patch', 'rust-tun-owned.patch', 'build.json'];
const publicNames = payloadNames.filter(name => !/\.(exe|dll)$/.test(name)).concat('inventory.json');
const artifactNames = publicNames.concat('network-setup.exe').sort();
const manifestName = 'NETWORK_ARTIFACT.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function exactKeys(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...names].sort());
}

function validateMetadata(value) {
  if (!exactKeys(value, ['projectCommit', 'repository', 'runId', 'runAttempt']) ||
      !/^[a-f0-9]{40}$/.test(value.projectCommit) ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.repository) ||
      !/^[1-9][0-9]*$/.test(value.runId) || !/^[1-9][0-9]*$/.test(value.runAttempt)) {
    throw new Error('Invalid network artifact source metadata.');
  }
}

async function regularDirectory(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Expected regular directory: ${path}`);
}

async function regularBytes(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0 || info.size > 256 * 1024 * 1024) {
    throw new Error(`Expected nonempty regular file within size limit: ${path}`);
  }
  const bytes = await readFile(path);
  if (bytes.length !== info.size) throw new Error(`File size changed: ${path}`);
  return bytes;
}

async function exactDirectory(path, names) {
  await regularDirectory(path);
  if (JSON.stringify((await readdir(path)).sort()) !== JSON.stringify([...names].sort())) {
    throw new Error(`Unexpected network artifact file set: ${path}`);
  }
}

export async function stageNetworkArtifact(root, metadata) {
  validateMetadata(metadata);
  const payload = join(root, 'engines/network/setup-payload');
  for (const path of [root, join(root, 'engines'), join(root, 'engines/network'), join(root, 'local')]) {
    await regularDirectory(path);
  }
  await exactDirectory(payload, payloadNames.concat('inventory.json'));
  const inventoryBytes = await regularBytes(join(payload, 'inventory.json'));
  const inventory = JSON.parse(inventoryBytes.toString('utf8'));
  if (!exactKeys(inventory, ['files']) || !exactKeys(inventory.files, payloadNames) ||
      Object.values(inventory.files).some(digest => typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) {
    throw new Error('Invalid network payload inventory.');
  }
  const snapshot = new Map([['inventory.json', inventoryBytes]]);
  for (const name of payloadNames) {
    const bytes = await regularBytes(join(payload, name));
    if (hash(bytes) !== inventory.files[name]) throw new Error(`Network payload SHA-256 mismatch: ${name}`);
    if (publicNames.includes(name)) snapshot.set(name, bytes);
  }
  const sourceCommits = snapshot.get('SOURCE.txt').toString('utf8').match(/^Project commit: [a-f0-9]{40}\r?$/gm);
  if (sourceCommits?.length !== 1 || sourceCommits[0].trim() !== `Project commit: ${metadata.projectCommit}`) {
    throw new Error('Network payload source commit differs from the current checkout.');
  }
  snapshot.set('network-setup.exe', await regularBytes(join(root, 'local/network-setup.exe')));
  const manifest = {version: 1, source: metadata, files: artifactNames.map(name => ({
    name, size: snapshot.get(name).length, sha256: hash(snapshot.get(name)),
  }))};
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const output = join(root, 'local/network-artifact');
  try { await mkdir(output); } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Network artifact output already exists; preserving it.');
    throw error;
  }
  for (const [name, bytes] of snapshot) await writeFile(join(output, name), bytes, {flag: 'wx'});
  await writeFile(join(output, manifestName), manifestBytes, {flag: 'wx'});
  const digest = hash(manifestBytes);
  await verifyNetworkArtifact(output, digest);
  return digest;
}

export async function verifyNetworkArtifact(output, manifestSha256) {
  await exactDirectory(output, artifactNames.concat(manifestName));
  const bytes = await regularBytes(join(output, manifestName));
  if (typeof manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifestSha256) || hash(bytes) !== manifestSha256) {
    throw new Error('Network artifact manifest SHA-256 mismatch.');
  }
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (!exactKeys(manifest, ['version', 'source', 'files']) || manifest.version !== 1 ||
      !Array.isArray(manifest.files) || manifest.files.length !== artifactNames.length) {
    throw new Error('Invalid network artifact manifest.');
  }
  validateMetadata(manifest.source);
  for (const [index, file] of manifest.files.entries()) {
    if (!exactKeys(file, ['name', 'size', 'sha256']) || file.name !== artifactNames[index] ||
        !Number.isSafeInteger(file.size) || file.size <= 0 || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new Error('Invalid network artifact file record.');
    }
    const actual = await regularBytes(join(output, file.name));
    if (actual.length !== file.size || hash(actual) !== file.sha256) {
      throw new Error(`Network artifact file SHA-256 mismatch: ${file.name}`);
    }
  }
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const action = process.argv[2];
  if (process.argv.length !== 3 || !['stage', 'verify'].includes(action) || process.env.GITHUB_ACTIONS !== 'true' ||
      process.env.RUNNER_ENVIRONMENT !== 'github-hosted' || process.env.RUNNER_OS !== 'Windows' || process.platform !== 'win32') {
    throw new Error('Network artifact CLI requires stage|verify on a GitHub-hosted Windows runner.');
  }
  if (action === 'stage') {
    const projectCommit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim();
    if (projectCommit !== process.env.GITHUB_SHA || !process.env.GITHUB_OUTPUT) throw new Error('Current workflow source or output is unavailable.');
    const digest = await stageNetworkArtifact(root, {projectCommit, repository: process.env.GITHUB_REPOSITORY,
      runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT});
    const manifest = await verifyNetworkArtifact(join(root, 'local/network-artifact'), digest);
    const setupSha256 = manifest.files.find(file => file.name === 'network-setup.exe').sha256;
    await appendFile(process.env.GITHUB_OUTPUT, `manifest-sha256=${digest}\nsetup-sha256=${setupSha256}\n`);
    console.log(`Staged network setup SHA-256 ${setupSha256}; native acceptance is still required.`);
  } else {
    await verifyNetworkArtifact(join(root, 'local/network-artifact'), process.env.NETWORK_ARTIFACT_MANIFEST_SHA256);
    console.log('Verified exact staged network artifact; no executable was run by this script.');
  }
}
