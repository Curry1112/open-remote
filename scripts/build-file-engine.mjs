import {execFileSync} from 'node:child_process';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cwd = join(root, 'engines/transfer');
const env = {...process.env, CGO_ENABLED: '0'};
const tags = 'croc_no_tailcat';
const go = (args) => execFileSync('go', args, {cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
const {GOOS, GOROOT, GOVERSION} = JSON.parse(go(['env', '-json', 'GOOS', 'GOROOT', 'GOVERSION']));
const modules = new Map();
const template = '{{if .Module}}{{if not .Module.Main}}{{.Module.Path}}\t{{.Module.Version}}\t{{.Module.Dir}}\t{{.Dir}}{{end}}{{end}}';
for (const line of go(['list', '-deps', '-tags', tags, '-f', template, '.']).trim().split(/\r?\n/)) {
  if (!line) continue;
  const [path, version, directory, packageDirectory] = line.split('\t');
  if (!modules.has(path)) modules.set(path, {version, directory, noticeDirectories: new Set([directory])});
  for (let current = packageDirectory; current !== directory; current = dirname(current)) {
    if (!relative(directory, current) || relative(directory, current).startsWith('..')) {
      throw new Error(`Compiled package is outside module directory: ${path}`);
    }
    modules.get(path).noticeDirectories.add(current);
  }
}

const sections = [`Open Remote file transfer engine: third-party licenses\n\nGo standard library (${GOVERSION})\n\n${await readFile(join(GOROOT, 'LICENSE'), 'utf8')}`];
const missing = [];
for (const [path, {version, directory, noticeDirectories}] of [...modules].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
  const names = [];
  for (const noticeDirectory of [...noticeDirectories].sort()) {
    const entries = await readdir(noticeDirectory, {withFileTypes: true});
    for (const entry of entries) {
      if (entry.isFile() && /^(?:licen[cs]e|copying|notice|copyright|patents)(?:$|[._-])/i.test(entry.name)) {
        names.push(relative(directory, join(noticeDirectory, entry.name)));
      }
    }
  }
  if (path === 'github.com/schollz/croc/v11') names.push('THIRD_PARTY_NOTICES.md',
    'src/codephrase/wordlists/LICENSE.txt', 'src/codephrase/wordlists/README.md',
    'src/codephrase/wordlists/google-LICENSE.md');
  if (!names.length) {
    missing.push(`${path}@${version}`);
    continue;
  }
  const notices = [];
  for (const name of names) notices.push(`${name}\n\n${await readFile(join(directory, name), 'utf8')}`);
  sections.push(`${path}@${version}\n\n${notices.join('\n\n')}`);
}
if (missing.length) throw new Error(`Missing license notices for compiled modules: ${missing.join(', ')}`);

const output = join(root, 'apps/desktop/engines');
await mkdir(output, {recursive: true});
const binary = join(output, `open-remote-transfer${GOOS === 'windows' ? '.exe' : ''}`);
execFileSync('go', ['build', '-trimpath', '-tags', tags, '-o', binary, '.'], {cwd, env, stdio: 'inherit'});
await writeFile(join(output, 'THIRD_PARTY_LICENSES.txt'), sections.join('\n\n' + '='.repeat(80) + '\n\n') + '\n');
console.log(`Built file transfer engine with licenses for ${modules.size} compiled modules.`);
