import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {defaultConfig} from '@open-remote/core';
import type {StoredState} from '../packages/core/src/secure-store.ts';
import {createApp} from '../apps/server/src/index.ts';
import {Controller} from '../apps/desktop/src/controller.ts';
import {FileEngine} from '../apps/desktop/src/file-engine.ts';
import {startFileRelay} from './file-test-relay.ts';

const binary=resolve('apps/desktop/engines',`open-remote-transfer${process.platform==='win32'?'.exe':''}`);
await mkdir(resolve('local'),{recursive:true});
const output=await mkdtemp(resolve('local','files-smoke-'));
const relay=process.env.FILE_RELAY_ADDRESS||process.env.FILE_RELAY_PASSWORD
  ? {address:process.env.FILE_RELAY_ADDRESS!,password:process.env.FILE_RELAY_PASSWORD!,close:async()=>{}}
  : await startFileRelay(binary);
const inviteCode=randomBytes(24).toString('hex'),password=randomBytes(24).toString('hex');
const server=await createApp({databasePath:':memory:',inviteCode,fileRelay:{address:relay.address,password:relay.password}});
const serverUrl=await server.listen({host:'127.0.0.1',port:0});
const checks:string[]=[];
const controllers:Controller[]=[];
async function wait(check:()=>Promise<boolean>,message:string) {
  const end=Date.now()+45_000;
  while(Date.now()<end) {if(await check())return;await delay(500);}
  throw new Error(message);
}
async function desktop(name:string) {
  let saved:StoredState={config:{...defaultConfig(),serverUrl,deviceName:name,address:`${name}.test`,network:'manual'},
    user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
  const controller=new Controller({store:{load:async()=>saved,save:async value=>{saved=structuredClone(value);}},files:new FileEngine(binary),
    inspect:async()=>({components:[],peers:[],warnings:[]}),execute:async()=>'',launch:()=>{throw new Error('Must not launch media');}});
  controllers.push(controller);await controller.initialize();
  await controller.authenticate({mode:'register',username:name,password,inviteCode});
  return controller;
}
try {
  const host=await desktop('file-smoke-host'),client=await desktop('file-smoke-client');
  await host.enroll();const deviceId=host.snapshot().deviceId!;
  await client.claim((await host.share(deviceId)).code);await client.request(deviceId);
  const sessionId=client.snapshot().sessions[0].id;await host.decide(sessionId,true);
  const source=join(output,'source'),target=join(output,'target');await mkdir(source);await mkdir(target);
  async function offer(sender:Controller,receiver:Controller,name:string,body:Buffer) {
    const path=join(source,name);await writeFile(path,body);
    await sender.sendFile(sessionId,path);
    await wait(async()=>{await receiver.refresh(true);return receiver.snapshot().files.some(file=>file.name===name&&file.status==='offered'&&file.direction==='receive');},'File offer did not arrive');
    return receiver.snapshot().files.find(file=>file.name===name&&file.status==='offered'&&file.direction==='receive')!;
  }
  for(const [index,name,body] of [[0,'跨端二进制.bin',randomBytes(2*1024*1024)],[1,'empty.txt',Buffer.alloc(0)]] as const) {
    const sender=index===0?client:host,receiver=index===0?host:client;
    const file=await offer(sender,receiver,name,body);
    await receiver.receiveFile(file.id,target);
    await wait(async()=>{await receiver.refresh(true);await sender.refresh(true);return receiver.snapshot().files.some(item=>item.id===file.id&&item.status==='completed')&&!receiver.snapshot().fileTask&&!sender.snapshot().fileTask;},'Real encrypted file transfer did not finish');
    assert.deepEqual(await readFile(join(target,name)),body);
    assert.equal(createHash('sha256').update(body).digest('hex'),file.sha256);
  }
  checks.push('real croc helper/private IPv4 relay delivered bidirectional binary and zero-byte files through approved service sessions');
  const collision='existing.bin',original=Buffer.from('existing data must survive');await writeFile(join(target,collision),original);
  const conflict=await offer(client,host,collision,randomBytes(1024));await host.receiveFile(conflict.id,target);
  await wait(async()=>{await host.refresh(true);await client.refresh(true);return host.snapshot().files.some(file=>file.id===conflict.id&&file.status==='failed')&&!host.snapshot().fileTask&&!client.snapshot().fileTask;},'Conflict did not settle');
  assert.deepEqual(await readFile(join(target,collision)),original);
  assert.equal((await readdir(target)).some(name=>name.startsWith('.open-remote-')),false);
  checks.push('existing destination survives and rejected transfer staging is cleaned');
  const cancelled=await offer(client,host,'cancelled.bin',randomBytes(1024));await client.cancelFile(cancelled.id);
  await host.refresh(true);assert.equal(client.snapshot().fileTask,null);
  assert.equal(host.snapshot().files.find(file=>file.id===cancelled.id)?.status,'cancelled');
  assert.equal((await readdir(target)).includes('cancelled.bin'),false);
  checks.push('cancel stops a real waiting sender and clears its snapshot');
  const revoked=await offer(client,host,'revoked.bin',randomBytes(1024));await host.revoke(deviceId);await client.refresh(true);
  await wait(async()=>!client.snapshot().fileTask,'Revocation did not stop the helper');
  await assert.rejects(()=>host.receiveFile(revoked.id,target));
  assert.equal((await readdir(target)).includes('revoked.bin'),false);
  checks.push('sharing revocation stops the owned helper and prevents receiving');
  for(const controller of controllers) {
    const json=JSON.stringify(controller.snapshot());
    for(const secret of [relay.password,source,target])assert.equal(json.includes(secret),false);
  }
  assert.equal((await readdir(target)).some(name=>name.startsWith('.open-remote-')),false);
  checks.push('renderer snapshots contain no relay password or selected file paths');
  await writeFile(join(output,'result.json'),JSON.stringify({checks},null,2));
  console.log(JSON.stringify({passed:checks.length,checks,output},null,2));
} finally {
  await Promise.all(controllers.map(controller=>controller.shutdown()));
  await server.close();await relay.close();
}
