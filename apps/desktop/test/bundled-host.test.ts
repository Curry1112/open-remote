import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyBundledHost} from '../src/bundled-host.ts';

const hash=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');

async function fixture(t:import('node:test').TestContext){
  const root=await import('node:fs/promises').then(fs=>fs.mkdtemp(join(tmpdir(),'open-remote-host-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const files=[['Apollo-0.4.6.exe','installer'],['Apollo-v0.4.6.tar.gz','source'],['LICENSE.apollo.txt','license'],['HOST_SOURCE.txt','record']];
  const entries=[];
  for(const [path,value] of files){const bytes=Buffer.from(value);await writeFile(join(root,path),bytes);entries.push({path,size:bytes.length,sha256:hash(bytes)});}
  const manifest={schemaVersion:1,component:'apollo-host',version:'0.4.6',asset:{name:'Apollo-0.4.6.exe',url:'https://github.com/ClassicOldSong/Apollo/releases/download/v0.4.6/Apollo-0.4.6.exe',size:1,sha256:'a'.repeat(64)},source:{name:'Apollo-v0.4.6.tar.gz',url:'https://github.com/ClassicOldSong/Apollo/archive/refs/tags/v0.4.6.tar.gz',size:1,sha256:'b'.repeat(64),commit:'0cd32abaaa141d262477d039ac447b38fe99c394'},files:entries};
  const bytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');await writeFile(join(root,'HOST_MANIFEST.json'),bytes);return {root,digest:hash(bytes)};
}

test('verifies the fixed Apollo installer, source and license inventory',async t=>{
  const value=await fixture(t);const verified=await verifyBundledHost(value.root,value.digest);assert.equal(verified.installerPath,join(value.root,'Apollo-0.4.6.exe'));assert.equal(verified.manifest.source.commit,'0cd32abaaa141d262477d039ac447b38fe99c394');
});

test('rejects host payload substitution and unexpected files',async t=>{
  const value=await fixture(t);await writeFile(join(value.root,'Apollo-0.4.6.exe'),'changed');await assert.rejects(verifyBundledHost(value.root,value.digest),/file size or type mismatch|file SHA-256/);
  const other=await fixture(t);await writeFile(join(other.root,'unexpected.dll'),'unexpected');await assert.rejects(verifyBundledHost(other.root,other.digest),/inventory/);
});

test('rejects a linked host payload directory',async t=>{
  const value=await fixture(t),outside=await fixture(t);await mkdir(join(value.root,'linked'));await rm(join(value.root,'linked'),{recursive:true,force:true});
  await import('node:fs/promises').then(fs=>fs.symlink(outside.root,join(value.root,'linked'),'junction'));await assert.rejects(verifyBundledHost(value.root,value.digest),/contains a link/);
});
