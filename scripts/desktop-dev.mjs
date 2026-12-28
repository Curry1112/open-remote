import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createServer} from 'vite';
import electron from 'electron';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const {mediaManifestSha256} = await import('./build-media.mjs');
const {hostManifestSha256} = await import('./build-host.mjs');
await import('./build-file-engine.mjs');
await build({entryPoints: {main: 'apps/desktop/src/main.ts', preload: 'apps/desktop/src/preload.ts'},
  outdir: 'apps/desktop/dist', outExtension: {'.js': '.cjs'}, bundle: true, platform: 'node',
  format: 'cjs', target: 'node24', external: ['electron'], sourcemap: true,
  define: {__OPEN_REMOTE_MEDIA_MANIFEST_SHA256__: JSON.stringify(mediaManifestSha256),
    __OPEN_REMOTE_HOST_MANIFEST_SHA256__: JSON.stringify(hostManifestSha256)}});
const vite = await createServer({configFile: 'apps/desktop/vite.config.ts', server: {host: '127.0.0.1', port: 5173, strictPort: true}});
await vite.listen();
const env = {...process.env, OPEN_REMOTE_DEV_URL: 'http://127.0.0.1:5173'};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['apps/desktop'], {stdio: 'inherit', env});
child.on('exit', async code => {await vite.close(); process.exit(code ?? 0);});
