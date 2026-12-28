import {build} from 'esbuild';
import {build as viteBuild} from 'vite';

const serverOnly = process.argv.includes('--server');
await build({entryPoints: ['apps/server/src/main.ts'], outfile: 'apps/server/dist/main.js',
  bundle: true, platform: 'node', format: 'esm', target: 'node24', packages: 'external', sourcemap: true});
if (!serverOnly) {
  const {mediaManifestSha256} = await import('./build-media.mjs');
  const {hostManifestSha256} = await import('./build-host.mjs');
  await import('./build-file-engine.mjs');
  await import('./build-network-broker.mjs');
  await build({entryPoints: {main: 'apps/desktop/src/main.ts', preload: 'apps/desktop/src/preload.ts'},
    outdir: 'apps/desktop/dist', outExtension: {'.js': '.cjs'}, bundle: true, platform: 'node',
    format: 'cjs', target: 'node24', external: ['electron'], sourcemap: true,
    define: {__OPEN_REMOTE_MEDIA_MANIFEST_SHA256__: JSON.stringify(mediaManifestSha256),
      __OPEN_REMOTE_HOST_MANIFEST_SHA256__: JSON.stringify(hostManifestSha256)}});
  await viteBuild({configFile: 'apps/desktop/vite.config.ts'});
}
