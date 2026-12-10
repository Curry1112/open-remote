import {createHash} from 'node:crypto';
import {lstat,readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';

export interface BundledMoonlightManifest {
  schemaVersion:1;
  component:'moonlight';
  version:'6.2.0';
  asset:{url:string;size:number;sha256:string};
  source:{url:string;size:number;sha256:string;commit:string};
  files:{path:string;size:number;sha256:string}[];
}
export interface VerifiedBundledMoonlight {executablePath:string;manifest:BundledMoonlightManifest}

const maxManifestBytes=1024*1024;
const maxMediaFileBytes=11*1024*1024;
const hash=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const sha256Pattern=/^[0-9a-f]{64}$/;

function safeFilePath(path:unknown):path is string {
  return typeof path==='string'&&path.length>0&&path.length<=512&&!path.includes('\\')&&!path.includes('\0')&&
    !path.startsWith('/')&&!/^[a-zA-Z]:/.test(path)&&path.split('/').every(part=>part!==''&&part!=='.'&&part!=='..');
}

function validateManifest(value:unknown):BundledMoonlightManifest {
  if(!value||typeof value!=='object')throw new Error('manifest schema');
  const manifest=value as BundledMoonlightManifest;
  if(manifest.schemaVersion!==1||manifest.component!=='moonlight'||manifest.version!=='6.2.0'||
    !manifest.asset||!manifest.source||!Array.isArray(manifest.files)||manifest.files.length===0||manifest.files.length>1024||
    !/^https:\/\//.test(manifest.asset.url)||!/^https:\/\//.test(manifest.source.url)||
    !Number.isSafeInteger(manifest.asset.size)||manifest.asset.size<=0||!sha256Pattern.test(manifest.asset.sha256)||
    !Number.isSafeInteger(manifest.source.size)||manifest.source.size<=0||!sha256Pattern.test(manifest.source.sha256)||
    !/^[0-9a-f]{40}$/.test(manifest.source.commit))throw new Error('manifest schema');
  const exact=new Set<string>(),folded=new Set<string>();
  for(const file of manifest.files) {
    if(!file||!safeFilePath(file.path)||!Number.isSafeInteger(file.size)||file.size<0||file.size>maxMediaFileBytes||!sha256Pattern.test(file.sha256))throw new Error('unsafe manifest path or entry');
    const key=file.path.toLowerCase();
    if(exact.has(file.path)||folded.has(key))throw new Error('duplicate manifest path');
    exact.add(file.path);folded.add(key);
  }
  if(!exact.has('Moonlight.exe')||!exact.has('LICENSE.moonlight.txt')||!exact.has('MEDIA_SOURCE.txt'))throw new Error('required manifest file missing');
  return manifest;
}

async function walk(root:string):Promise<{files:string[];directories:string[]}> {
  const files:string[]=[],directories:string[]=[];
  const visit=async(directory:string,relative:string):Promise<void>=>{
    const entries=await readdir(directory,{withFileTypes:true});
    for(const entry of entries) {
      const name=relative?`${relative}/${entry.name}`:entry.name;
      const full=join(directory,entry.name),info=await lstat(full);
      if(info.isSymbolicLink())throw new Error('media tree contains a link');
      if(info.isDirectory()) {directories.push(name);await visit(full,name);}
      else if(info.isFile())files.push(name);
      else throw new Error('media tree contains a special file');
    }
  };
  await visit(root,'');
  return {files,directories};
}

export async function verifyBundledMoonlight(bundleRoot:string,expectedManifestSha256:string):Promise<VerifiedBundledMoonlight> {
  if(!sha256Pattern.test(expectedManifestSha256))throw new Error('invalid trusted manifest digest');
  const root=resolve(bundleRoot);
  const rootInfo=await lstat(root);
  if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink())throw new Error('media root is not a regular directory');
  const manifestPath=join(root,'MEDIA_MANIFEST.json');
  const manifestInfo=await lstat(manifestPath);
  if(!manifestInfo.isFile()||manifestInfo.isSymbolicLink()||manifestInfo.size>maxManifestBytes)throw new Error('manifest file is invalid');
  const manifestBytes=await readFile(manifestPath);
  if(hash(manifestBytes)!==expectedManifestSha256)throw new Error('manifest SHA-256 does not match this build');
  const manifest=validateManifest(JSON.parse(manifestBytes.toString('utf8')));
  const expected=new Set(manifest.files.map(file=>file.path));
  expected.add('MEDIA_MANIFEST.json');
  const parents=new Set<string>();
  for(const path of expected) {
    const parts=path.split('/');
    for(let index=1;index<parts.length;index++)parents.add(parts.slice(0,index).join('/'));
  }
  const actual=await walk(root);
  const actualFiles=[...actual.files].sort(),expectedFiles=[...expected].sort();
  const actualDirectories=[...actual.directories].sort(),expectedDirectories=[...parents].sort();
  if(JSON.stringify(actualFiles)!==JSON.stringify(expectedFiles)||JSON.stringify(actualDirectories)!==JSON.stringify(expectedDirectories))throw new Error('media tree inventory differs from manifest');
  for(const item of manifest.files) {
    const path=join(root,...item.path.split('/'));
    const info=await lstat(path);
    if(!info.isFile()||info.isSymbolicLink()||info.size!==item.size)throw new Error(`media file size or type mismatch: ${item.path}`);
    const bytes=await readFile(path);
    if(bytes.length!==item.size||hash(bytes)!==item.sha256)throw new Error(`media file SHA-256 mismatch: ${item.path}`);
  }
  return {executablePath:join(root,'Moonlight.exe'),manifest};
}

export function moonlightProfilePath(userDataRoot:string,serverUrl:string,userId:string):string {
  const origin=new URL(serverUrl).origin;
  if(!userId)throw new Error('Moonlight profile requires an authenticated account');
  const key=hash(JSON.stringify([origin,userId]));
  return join(userDataRoot,'moonlight',key);
}

export async function prepareMoonlightProfile(userDataRoot:string,serverUrl:string,userId:string):Promise<string> {
  const profile=moonlightProfilePath(userDataRoot,serverUrl,userId);
  await mkdir(profile,{recursive:true});
  const marker=join(profile,'portable.dat');
  try {
    const info=await lstat(marker);
    if(!info.isFile()||info.isSymbolicLink()||info.size!==0)throw new Error('Moonlight portable marker is invalid');
  } catch(error) {
    if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
    await mkdir(dirname(marker),{recursive:true});
    await writeFile(marker,Buffer.alloc(0),{flag:'wx'});
  }
  return profile;
}
