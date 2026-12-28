import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const tests = dirname(fileURLToPath(import.meta.url));
const mobile = dirname(tests);
const mobileRequire = createRequire(join(mobile, 'package.json'));
const react = dirname(mobileRequire.resolve('react/package.json'));
const folder = await mkdtemp(join(tmpdir(), 'open-remote-mobile-test-'));
try {
  const shim = join(tests, 'native-shim.tsx');
  await build({ entryPoints: [join(tests, 'App.test.tsx'), join(tests, 'credentials.test.ts')], outdir: folder,
    outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node', format: 'esm', jsx: 'automatic',
    alias: { react, 'expo/fetch': shim, expo: shim, 'react-native': shim, 'react-native-safe-area-context': shim, 'expo-secure-store': shim, 'expo-clipboard': shim },
    banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(join(mobile, 'package.json'))});` },
  });
  const result = spawnSync(process.execPath, ['--test', '--test-force-exit', join(folder, 'App.test.mjs'), join(folder, 'credentials.test.mjs')], { stdio: 'inherit' });
  process.exitCode = result.status ?? 1;
} finally { await rm(folder, { recursive: true, force: true }); }
