import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyBundledMoonlight,moonlightProfilePath,prepareMoonlightProfile} from '../src/bundled-media.ts';

const sha256=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');

async function fixture(t:import('node:test').TestContext) {
  const root=await mkdtemp(join(tmpdir(),'open-remote-media-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const files=[
    {path:'Moonlight.exe',bytes:Buffer.from('inert executable fixture')},
    {path:'LICENSE.moonlight.txt',bytes:Buffer.from('license fixture')},
    {path:'MEDIA_SOURCE.txt',bytes:Buffer.from('source fixture')},
    {path:'nested/runtime.dll',bytes:Buffer.from('inert dll fixture')},
  ];
  const manifest={schemaVersion:1,component:'moonlight',version:'6.2.0',
    asset:{url:'https://github.com/moonlight-stream/moonlight-qt/releases/download/v6.2.0/MoonlightPortable-x64-6.2.0.zip',size:1,sha256:'a'.repeat(64)},
    source:{url:'https://github.com/moonlight-stream/moonlight-qt/releases/download/v6.2.0/MoonlightSrc-6.2.0.tar.gz',size:1,sha256:'b'.repeat(64),commit:'de2467e433821664cdd2224aad8c89a625be1ad9'},
    files:files.map(file=>({path:file.path,size:file.bytes.length,sha256:sha256(file.bytes)}))};
  await mkdir(root,{recursive:true});
  for(const file of files) {
    const path=join(root,...file.path.split('/'));
    await mkdir(join(path,'..'),{recursive:true});
    await writeFile(path,file.bytes);
  }
  const manifestBytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
  await writeFile(join(root,'MEDIA_MANIFEST.json'),manifestBytes);
  return {root,manifest,files,expectedDigest:sha256(manifestBytes)};
}

test('verifies the fixed Moonlight executable and every file in the exact manifest inventory',async t=>{
  const value=await fixture(t);
  const resolved=await verifyBundledMoonlight(value.root,value.expectedDigest);
  assert.equal(resolved.executablePath,join(value.root,'Moonlight.exe'));
  assert.equal(resolved.manifest.version,'6.2.0');
});

test('rejects a changed manifest even when its files are otherwise intact',async t=>{
  const value=await fixture(t);
  await assert.rejects(verifyBundledMoonlight(value.root,'0'.repeat(64)),/manifest SHA-256/);
});

test('rejects changed runtime bytes and unlisted same-name executables',async t=>{
  const value=await fixture(t);
  await writeFile(join(value.root,'Moonlight.exe'),Buffer.alloc(value.files[0].bytes.length,1));
  await assert.rejects(verifyBundledMoonlight(value.root,value.expectedDigest),/file SHA-256/);
  const another=await fixture(t);
  await mkdir(join(another.root,'Other'));
  await writeFile(join(another.root,'Other','Moonlight.exe'),'unlisted');
  await assert.rejects(verifyBundledMoonlight(another.root,another.expectedDigest),/inventory/);
});

test('rejects traversal and unexpected files in the bundled tree',async t=>{
  const value=await fixture(t);
  value.manifest.files.push({path:'../Moonlight.exe',size:0,sha256:sha256('')});
  const bytes=Buffer.from(JSON.stringify(value.manifest,null,2)+'\n');
  await writeFile(join(value.root,'MEDIA_MANIFEST.json'),bytes);
  await assert.rejects(verifyBundledMoonlight(value.root,sha256(bytes)),/unsafe manifest path/);
  const another=await fixture(t);
  await writeFile(join(another.root,'unapproved.dll'),'unexpected');
  await assert.rejects(verifyBundledMoonlight(another.root,another.expectedDigest),/inventory/);
});

test('rejects a missing runtime file',async t=>{
  const value=await fixture(t);
  await rm(join(value.root,'Moonlight.exe'));
  await assert.rejects(verifyBundledMoonlight(value.root,value.expectedDigest),/inventory/);
});

test('rejects a linked runtime directory',async t=>{
  const value=await fixture(t),outside=await fixture(t);
  await symlink(outside.root,join(value.root,'linked'),'junction');
  await assert.rejects(verifyBundledMoonlight(value.root,value.expectedDigest),/contains a link/);
});

test('scopes writable portable profiles by service origin and account without replacing existing files',async t=>{
  const root=await mkdtemp(join(tmpdir(),'open-remote-profile-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const first=moonlightProfilePath(root,'https://control.example.test/path','user-a');
  assert.equal(first,moonlightProfilePath(root,'https://control.example.test/other','user-a'));
  assert.notEqual(first,moonlightProfilePath(root,'https://control.example.test','user-b'));
  assert.notEqual(first,moonlightProfilePath(root,'https://other.example.test','user-a'));
  await mkdir(first,{recursive:true});
  await writeFile(join(first,'existing-config.ini'),'keep me');
  assert.equal(await prepareMoonlightProfile(root,'https://control.example.test/path','user-a'),first);
  assert.deepEqual(await readFile(join(first,'portable.dat')),Buffer.alloc(0));
  assert.equal(await readFile(join(first,'existing-config.ini'),'utf8'),'keep me');
});
