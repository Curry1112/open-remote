import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createApp} from '../../server/src/index.ts';
import {defaultConfig} from '@open-remote/core';
import type {StoredState} from '../../../packages/core/src/secure-store.ts';
import {Controller} from '../src/controller.ts';

const password='file-controller-test-password';
const sha256='a'.repeat(64);
const deferred=()=>Promise.withResolvers<void>();

async function fixture(failFinish=false) {
  const server=await createApp({databasePath:':memory:',inviteCode:'file-test-invite',fileRelay:{address:'127.0.0.1:19009',password:'relay-test-password'}});
  if(failFinish)server.addHook('onRequest',async(request,reply)=>{
    if(request.url.endsWith('/finish'))await reply.code(503).send({message:'Temporarily unavailable'});
  });
  const serverUrl=await server.listen({host:'127.0.0.1',port:0});
  const pending=deferred();
  let sends=0,receives=0,disposed=0,aborts=0;
  const make=async(username:string)=>{
    let saved:StoredState={config:{...defaultConfig(),serverUrl,deviceName:username,address:`${username}.test`,network:'manual'},
      user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
    const controller=new Controller({store:{load:async()=>structuredClone(saved),save:async value=>{saved=structuredClone(value);}},
      inspect:async()=>({components:[],peers:[],warnings:[]}),execute:async()=>'',launch:()=>{throw new Error('No media engine');},
      files:{prepare:async(_path,signal)=>{
        signal.throwIfAborted();
        return {name:'payload.bin',size:8,sha256,send:async(credentials,signal)=>{
          assert.ok(credentials.secret);assert.equal(credentials.relay.address,'127.0.0.1:19009');sends++;
          await new Promise<void>((resolve,reject)=>{
            const abort=()=>{aborts++;reject(signal.reason);};
            signal.addEventListener('abort',abort,{once:true});
            void pending.promise.then(()=>{signal.removeEventListener('abort',abort);resolve();});
            if(signal.aborted)abort();
          });
        },dispose:async()=>{disposed++;}};
      },receive:async(_directory,_offer,_credentials,signal,beforePublish)=>{
        receives++;signal.throwIfAborted();await beforePublish();pending.resolve();
      }},
    });
    await controller.initialize();
    await controller.authenticate({mode:'register',username,password,inviteCode:'file-test-invite'});
    return {controller,saved:()=>saved};
  };
  const host=await make('file-host'),client=await make('file-client');
  await host.controller.enroll();
  const id=host.controller.snapshot().deviceId!;
  await client.controller.claim((await host.controller.share(id)).code);
  await client.controller.request(id);
  const sessionId=client.controller.snapshot().sessions[0].id;
  await host.controller.decide(sessionId,true);
  const wait=async(check:()=>boolean)=>{for(let i=0;i<200&&!check();i++)await delay(10);assert.ok(check(),'background operation did not settle');};
  let close:Promise<void>|undefined;
  return {host,client,sessionId,wait,counters:()=>({sends,receives,disposed,aborts}),
    closeServer:()=>close??=server.close(),
    async cleanup(){pending.resolve();try {await host.controller.shutdown();await client.controller.shutdown();}finally {await(close??=server.close());}}};
}

test('approved controllers send in background, confirm receipt, and expose metadata only',async()=>{
  const f=await fixture();
  try {
    const source='C:\\private-source\\payload.bin';
    const state=await f.client.controller.sendFile(f.sessionId,source);
    assert.equal(state.fileTask?.phase,'preparing');
    await f.wait(()=>f.counters().sends===1);
    const host=await f.host.controller.refresh(true);
    assert.equal(host.files.length,1);assert.equal(host.files[0].direction,'receive');
    for(const snapshot of [host,f.client.controller.snapshot()]) {
      const json=JSON.stringify(snapshot);
      for(const forbidden of ['relay-test-password','private-source','secret'])assert.equal(json.includes(forbidden),false);
    }
    await f.host.controller.receiveFile(host.files[0].id,'C:\\private-destination');
    await f.wait(()=>f.counters().receives===1&&f.counters().disposed===1&&f.host.controller.snapshot().fileTask===null);
    const received=await f.client.controller.refresh();
    assert.equal(received.files[0].status,'completed');
    assert.equal('files' in f.host.saved(),false);
  } finally {await f.cleanup();}
});

test('a cancellation returns while sender is waiting and disposes its snapshot',async()=>{
  const f=await fixture();
  try {
    const initial=await f.client.controller.sendFile(f.sessionId,'C:\\private\\payload.bin');
    await f.wait(()=>f.counters().sends===1);
    const task=f.client.controller.snapshot().fileTask!;
    assert.notEqual(initial.fileTask!.id,task.id);
    await f.client.controller.cancelFile(initial.fileTask!.id);
    assert.equal(f.counters().aborts,1);assert.equal(f.counters().disposed,1);
    assert.equal(f.client.controller.snapshot().fileTask,null);
    const host=await f.host.controller.refresh(true);
    assert.equal(host.files[0].status,'cancelled');
    await assert.rejects(()=>f.host.controller.receiveFile(task.id,'C:\\downloads'),/失效|接收/);
  } finally {await f.cleanup();}
});

test('a saved file stays visible after completion acknowledgement fails and polling recovers',async()=>{
  const f=await fixture(true);
  try {
    await f.client.controller.sendFile(f.sessionId,'C:\\private\\payload.bin');
    await f.wait(()=>f.counters().sends===1);
    const incoming=await f.host.controller.refresh(true);
    await f.host.controller.receiveFile(incoming.files[0].id,'C:\\downloads');
    await f.wait(()=>f.counters().receives===1&&f.host.controller.snapshot().fileTask===null);
    const message='文件已保存到所选目录，但完成状态尚未同步。';
    assert.equal(f.host.controller.snapshot().lastError,message);
    const refreshed=await f.host.controller.refresh();
    assert.equal(refreshed.lastError,message);
    assert.equal(refreshed.files[0].status,'transferring');
  } finally {await f.cleanup();}
});

test('publication ignores an offered poll captured before acceptance',async()=>{
  const f=await fixture();
  const originalFetch=globalThis.fetch,allowAccept=deferred(),allowPoll=deferred();
  let acceptEntered=false,pollCaptured=false,holdPoll=false,poll:Promise<unknown>|undefined;
  try {
    await f.client.controller.sendFile(f.sessionId,'C:\\private\\payload.bin');
    await f.wait(()=>f.counters().sends===1);
    const incoming=await f.host.controller.refresh(true),id=incoming.files[0].id;
    globalThis.fetch=async(input,init)=>{
      const host=new Headers(init?.headers).get('Authorization')===`Bearer ${f.host.saved().deviceToken}`;
      if(host&&String(input).endsWith('/accept')) {acceptEntered=true;await allowAccept.promise;}
      const response=await originalFetch(input,init);
      if(host&&holdPoll&&init?.method==='GET'&&String(input).endsWith('/files')) {pollCaptured=true;await allowPoll.promise;}
      return response;
    };
    await f.host.controller.receiveFile(id,'C:\\downloads');
    await f.wait(()=>acceptEntered);
    holdPoll=true;
    poll=f.host.controller.refresh();
    await f.wait(()=>pollCaptured);
    allowAccept.resolve();
    await f.wait(()=>f.counters().receives===1);
    allowPoll.resolve();
    await poll;
    await f.wait(()=>f.host.controller.snapshot().fileTask===null);
    const state=await f.host.controller.refresh();
    assert.equal(state.files[0].status,'completed');
    assert.equal(state.lastError,null);
  } finally {
    allowAccept.resolve();allowPoll.resolve();globalThis.fetch=originalFetch;
    await poll?.catch(()=>{});
    await f.cleanup();
  }
});

test('revocation and management disconnect abort owned transfers without exposing credentials',async()=>{
  for(const action of ['revoke','disconnect']) {
    const f=await fixture();
    try {
      await f.client.controller.sendFile(f.sessionId,'C:\\private\\payload.bin');
      await f.wait(()=>f.counters().sends===1);
      if(action==='revoke')await f.host.controller.revoke(f.host.controller.snapshot().deviceId!);else await f.closeServer();
      await f.client.controller.refresh();
      await f.wait(()=>f.counters().disposed===1&&f.client.controller.snapshot().fileTask===null);
      assert.equal(f.counters().aborts,1);assert.equal(f.client.controller.snapshot().fileTask,null);
    } finally {await f.cleanup();}
  }
});
