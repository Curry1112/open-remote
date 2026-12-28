import {createHash} from 'node:crypto';
import {lstat,readFile,readdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';

export interface BundledHostManifest {
  schemaVersion: 1;
  component: 'apollo-host';
  version: '0.4.6';
  asset: {name: string; url: string; size: number; sha256: string};
  source: {name: string; url: string; size: number; sha256: string; commit: string};
  files: {path: string; size: number; sha256: string}[];
}
export interface VerifiedBundledHost {installerPath: string;manifest: BundledHostManifest}
const sha256Pattern=/^[0-9a-f]{64}$/;
const hash=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const safePath=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=512&&!value.includes('\\')&&!value.includes('\0')&&!value.startsWith('/')&&!/^[a-z]:/i.test(value)&&value.split('/').every(part=>part!==''&&part!=='.'&&part!=='..');

function validateManifest(value:unknown):BundledHostManifest {
  if(!value||typeof value!=='object')throw new Error('Apollo host manifest schema is invalid');
  const manifest=value as BundledHostManifest;
  if(manifest.schemaVersion!==1||manifest.component!=='apollo-host'||manifest.version!=='0.4.6'||!manifest.asset||!manifest.source||!Array.isArray(manifest.files)||manifest.files.length!==4||!/^https:\/\//.test(manifest.asset.url)||!/^https:\/\//.test(manifest.source.url)||!Number.isSafeInteger(manifest.asset.size)||manifest.asset.size<=0||!sha256Pattern.test(manifest.asset.sha256)||!Number.isSafeInteger(manifest.source.size)||manifest.source.size<=0||!sha256Pattern.test(manifest.source.sha256)||!/^[0-9a-f]{40}$/.test(manifest.source.commit))throw new Error('Apollo host manifest schema is invalid');
  const paths=new Set<string>();
  for(const file of manifest.files){if(!file||!safePath(file.path)||!Number.isSafeInteger(file.size)||file.size<0||file.size>32*1024*1024||!sha256Pattern.test(file.sha256))throw new Error('Apollo host manifest entry is invalid');const key=file.path.toLowerCase();if(paths.has(key))throw new Error('Apollo host manifest contains duplicate paths');paths.add(key);}
  for(const required of ['Apollo-0.4.6.exe','Apollo-v0.4.6.tar.gz','LICENSE.apollo.txt','HOST_SOURCE.txt'])if(!paths.has(required.toLowerCase()))throw new Error(`Apollo host manifest is missing ${required}`);
  return manifest;
}

async function walk(root:string):Promise<string[]> {
  const files:string[]=[];
  const visit=async(directory:string,relative:string):Promise<void>=>{for(const entry of await readdir(directory,{withFileTypes:true})){const path=relative?`${relative}/${entry.name}`:entry.name;const full=join(directory,entry.name),info=await lstat(full);if(info.isSymbolicLink())throw new Error('Apollo host payload contains a link');if(info.isDirectory())await visit(full,path);else if(info.isFile())files.push(path);else throw new Error('Apollo host payload contains a special file');}};
  await visit(root,'');return files.sort();
}

export async function verifyBundledHost(bundleRoot:string,expectedManifestSha256:string):Promise<VerifiedBundledHost>{
  if(!sha256Pattern.test(expectedManifestSha256))throw new Error('Invalid trusted Apollo host manifest digest');
  const root=resolve(bundleRoot),rootInfo=await lstat(root);if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink())throw new Error('Apollo host root is not a regular directory');
  const manifestPath=join(root,'HOST_MANIFEST.json'),info=await lstat(manifestPath);if(!info.isFile()||info.isSymbolicLink()||info.size>1024*1024)throw new Error('Apollo host manifest file is invalid');
  const manifestBytes=await readFile(manifestPath);if(hash(manifestBytes)!==expectedManifestSha256)throw new Error('Apollo host manifest SHA-256 does not match this build');
  const manifest=validateManifest(JSON.parse(manifestBytes.toString('utf8'))),expected=[...manifest.files.map(file=>file.path),'HOST_MANIFEST.json'].sort(),actual=await walk(root);
  if(JSON.stringify(actual)!==JSON.stringify(expected))throw new Error('Apollo host payload inventory differs from manifest');
  for(const item of manifest.files){const path=join(root,...item.path.split('/')),file=await lstat(path);if(!file.isFile()||file.isSymbolicLink()||file.size!==item.size)throw new Error(`Apollo host file size or type mismatch: ${item.path}`);if(hash(await readFile(path))!==item.sha256)throw new Error(`Apollo host file SHA-256 mismatch: ${item.path}`);}
  return {installerPath:join(root,'Apollo-0.4.6.exe'),manifest};
}
