import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),cwd=join(root,'engines/network');
const env={...process.env,GOOS:'windows',GOARCH:'amd64',CGO_ENABLED:'0'};
const go=args=>execFileSync('go',args,{cwd,env,encoding:'utf8'});
const runtime=JSON.parse(go(['env','-json','GOROOT','GOVERSION']));
const dependency=JSON.parse(go(['list','-mod=readonly','-m','-json','golang.org/x/sys']));
const output=join(root,'apps/desktop/engines');
await mkdir(output,{recursive:true});
go(['build','-mod=readonly','-trimpath','-o',join(output,'open-remote-network-helper.exe'),'./cmd/network-helper']);
await writeFile(join(output,'NETWORK_BROKER_LICENSES.txt'),[
  `Open Remote network broker: Go standard library (${runtime.GOVERSION})`,await readFile(join(runtime.GOROOT,'LICENSE'),'utf8'),
  `${dependency.Path}@${dependency.Version}`,await readFile(join(dependency.Dir,'LICENSE'),'utf8'),
  await readFile(join(dependency.Dir,'PATENTS'),'utf8'),
].join('\n\n')+'\n');
console.log('Built Windows network broker without running native code.');
