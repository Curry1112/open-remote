import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {defaultConfig,type LocalConfig} from '@open-remote/core';
import type {StoredState} from '../../../packages/core/src/secure-store.ts';
import type {NetworkBootstrap} from '../../../packages/core/src/network-bootstrap.ts';
import {createApp} from '../../server/src/index.ts';
import {Controller} from '../src/controller.ts';
import type {NetworkObservation} from '../src/network-engine.ts';

const bootstrap={networkName:'owned-controller-test',networkSecret:Buffer.alloc(32,9).toString('base64url'),bootstrapPeers:['tcp://relay.example.test:11010']};
async function until(check:()=>boolean) {const end=Date.now()+5000;while(!check()){assert.ok(Date.now()<end,'state transition timed out');await setImmediate();}}
async function fixture(t:TestContext,heartbeats?:unknown[]) {
  const app=await createApp({databasePath:':memory:',inviteCode:'owned-controller-invite',networkBootstrap:bootstrap});
  app.addHook('preHandler',async request=>{if(request.url.endsWith('/heartbeat'))heartbeats?.push(request.body);});
  const service={failBegin:false,offline:false};
  app.addHook('preHandler',async(request,reply)=>{
    if(service.offline&&request.url==='/v1/devices')return reply.code(503).send({message:'offline'});
  });
  app.addHook('preSerialization',async(request,reply,payload)=>{
    if(service.failBegin&&request.url.endsWith('/network/begin')){reply.code(503);return {message:'begin response unavailable'};}return payload;
  });
  const serverUrl=await app.listen({host:'127.0.0.1',port:0});
  const controllers:Controller[]=[];
  t.after(async()=>{for(const c of controllers)await c.shutdown();await app.close();});
  const make=async(name:string,mode:LocalConfig['networkMode']='owned',cleanup:Promise<void>=Promise.resolve(),initial?:StoredState)=>{
    const storage={value:initial??{config:{...defaultConfig(),serverUrl,deviceName:name,networkMode:mode,address:mode==='external'?'10.42.0.1':''},
      user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null} as StoredState};
    const runs:{signal:AbortSignal;update:(s:NetworkObservation)=>void}[]=[];
    let launched=0,terminated=0,inspected=0;
    const c=new Controller({store:{load:async()=>structuredClone(storage.value),save:async value=>{storage.value=structuredClone(value);}},
      inspect:async()=>{inspected++;return {components:[{id:'moonlight',name:'Moonlight',installed:true,path:'Moonlight.exe'}],peers:[],warnings:[]};},
      execute:async()=> 'Desktop\n',launch:()=>{launched++;return {terminate:()=>{terminated++;},onExit:()=>{}};},
      network:{run:async(material:NetworkBootstrap,signal:AbortSignal,update:(s:NetworkObservation)=>void)=>{
        assert.deepEqual(material,bootstrap);runs.push({signal,update});
        update({status:'waiting',address:null,error:null});
        await new Promise<void>(resolve=>{if(signal.aborted)resolve();else signal.addEventListener('abort',()=>{void cleanup.then(()=>{update({status:'stopped',address:null,error:null});resolve();});},{once:true});});
      }}});
    controllers.push(c);await c.initialize();
    if(!initial)await c.authenticate({mode:'register',username:name,password:'owned-controller-password',inviteCode:'owned-controller-invite'});
    return {c,storage,runs,counts:()=>({launched,terminated,inspected})};
  };
  return {app,make,service};
}

test('external setup, login, diagnostics and enrollment never join or change its network mode',async t=>{
  const f=await fixture(t),{c,runs,storage}=await f.make('external-host','external');
  await c.diagnose();await c.enroll();
  assert.equal(runs.length,0);assert.equal(c.snapshot().networkState.status,'idle');
  const before=c.snapshot().config;
  await assert.rejects(c.saveConfig({...before,address:'',networkMode:'owned'}),/移除本机/);
  assert.deepEqual(storage.value.config,before);
  await c.saveConfig({...before,address:'10.42.0.2',network:'tailscale'});
  assert.equal(c.snapshot().devices[0].address,'10.42.0.2');
  assert.equal(runs.length,0);
});

test('saving owned mode joins once and reopening a registered device starts a fresh generation',async t=>{
  const f=await fixture(t),host=await f.make('auto-host','external');
  const result=await host.c.saveConfig({...host.c.snapshot().config,networkMode:'owned',network:'easytier',address:''});
  assert.equal(result.networkState.status,'joining');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});
  const first=await host.c.refresh(true);
  await host.c.shutdown();
  const reopened=await f.make('auto-host','owned',Promise.resolve(),host.storage.value);
  await until(()=>reopened.runs.length===1);
  assert.equal(reopened.c.snapshot().networkState.generation,2);
  assert.equal(reopened.c.snapshot().deviceId,first.deviceId);
  await reopened.c.leaveNetwork();
  await reopened.c.refresh(true);
  assert.equal(reopened.runs.length,1);
});

test('a failed startup sync defers automatic join until recovery, and explicit leave cancels it',async t=>{
  const f=await fixture(t),host=await f.make('offline-reopen');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});
  await host.c.refresh(true);await host.c.shutdown();
  f.service.offline=true;
  const reopened=await f.make('offline-reopen','owned',Promise.resolve(),host.storage.value);
  assert.equal(reopened.c.snapshot().connected,false);
  assert.equal(reopened.runs.length,0);
  f.service.offline=false;
  assert.equal((await reopened.c.refresh()).networkState.status,'joining');
  await until(()=>reopened.runs.length===1);
  await reopened.c.leaveNetwork();
  await reopened.c.refresh();
  assert.equal(reopened.runs.length,1);
  f.service.offline=true;
  const cancelled=await f.make('offline-reopen','owned',Promise.resolve(),reopened.storage.value);
  await cancelled.c.leaveNetwork();
  f.service.offline=false;
  assert.equal((await cancelled.c.refresh()).networkState.status,'idle');
});

test('owned join returns immediately, enrolls only a real address and starts a fresh generation on rejoin',async t=>{
  const f=await fixture(t),{c,runs,storage}=await f.make('owned-host');
  await assert.rejects(c.enroll(),/加入|地址/);
  const joining=c.snapshot();
  assert.equal(joining.networkState.status,'joining');assert.equal(joining.deviceId,null);
  await until(()=>runs.length===1);
  assert.equal(c.snapshot().networkState.status,'waiting');
  assert.equal(c.snapshot().deviceId,null);
  runs[0].update({status:'ready',address:'10.126.126.2',error:null});
  const ready=await c.refresh(true),id=ready.deviceId!;
  assert.ok(id);assert.equal(ready.devices.find(d=>d.id===id)?.online,true);
  assert.equal(ready.networkState.generation,1);assert.ok(ready.networkState.sequence>0);
  assert.equal(ready.config.address,'');assert.equal(storage.value.config.address,'');
  assert.equal(JSON.stringify(ready).includes(bootstrap.networkSecret),false);
  assert.equal(JSON.stringify(storage.value).includes(bootstrap.networkSecret),false);
  await c.saveConfig({...ready.config,deviceName:'Renamed owned host'});
  assert.equal(c.snapshot().devices.find(d=>d.id===id)?.name,'Renamed owned host');
  await c.leaveNetwork();
  assert.equal(c.snapshot().networkState.address,null);assert.equal(runs[0].signal.aborted,true);
  await c.refresh(true);
  assert.equal(c.snapshot().devices.find(d=>d.id===id)?.online,false);
  runs[0].update({status:'ready',address:'10.126.126.99',error:null});
  assert.equal(c.snapshot().networkState.address,null);
  await c.joinNetwork();await until(()=>runs.length===2);
  const waiting=await c.refresh(true);
  assert.equal(waiting.networkState.generation,2);assert.equal(waiting.devices.find(d=>d.id===id)?.online,false);
  runs[1].update({status:'ready',address:'10.126.126.3',error:null});
  const rejoined=await c.refresh(true);
  assert.equal(rejoined.devices.find(d=>d.id===id)?.address,'10.126.126.3');
  assert.equal(rejoined.devices.find(d=>d.id===id)?.online,true);
});

test('owned address changes end the old media approval and transient revocation needs a new service generation',async t=>{
  const f=await fixture(t),host=await f.make('address-host'),client=await f.make('address-client','external');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});
  const ready=await host.c.refresh(true),id=ready.deviceId!;
  await client.c.claim((await host.c.share(id)).code);
  await client.c.request(id);await host.c.refresh(true);await host.c.decide(host.c.snapshot().incoming[0].id,true);
  await client.c.stream(id);assert.equal(client.counts().launched,1);
  host.runs[0].update({status:'ready',address:'10.126.126.3',error:null});
  await host.c.refresh(true);await client.c.refresh(true);
  assert.equal(client.counts().terminated,1);assert.equal(client.c.snapshot().operation,null);
  await assert.rejects(client.c.stream(id),/批准/);
  host.runs[0].update({status:'waiting',address:null,error:null});
  assert.equal(host.c.snapshot().networkState.address,null);
  await host.c.refresh(true);
  host.runs[0].update({status:'ready',address:'10.126.126.4',error:null});
  const recovered=await host.c.refresh(true);
  assert.equal(recovered.networkState.generation,2);
  assert.equal(recovered.devices.find(d=>d.id===id)?.online,true);
  assert.equal(recovered.devices.find(d=>d.id===id)?.address,'10.126.126.4');
});

test('lost begin response stops the attempt without starting core or guessing the next generation',async t=>{
  const f=await fixture(t),host=await f.make('lost-begin-host');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});await host.c.refresh(true);await host.c.leaveNetwork();
  f.service.failBegin=true;
  await host.c.joinNetwork();await until(()=>host.c.snapshot().networkState.status==='failed');
  assert.equal(host.runs.length,1);assert.equal(host.c.snapshot().networkState.address,null);
  await host.c.refresh(true);
  assert.equal(host.c.snapshot().devices.find(d=>d.id===host.c.snapshot().deviceId)?.online,false);
});

test('waiting after begin does not close a generation before its first ready observation',async t=>{
  const heartbeats:unknown[]=[];
  const f=await fixture(t,heartbeats),host=await f.make('waiting-generation-host');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});
  await host.c.refresh(true);await host.c.leaveNetwork();
  heartbeats.length=0;
  await host.c.joinNetwork();await until(()=>host.runs.length===2);await host.c.refresh(true);
  assert.equal(host.c.snapshot().networkState.generation,2);
  assert.deepEqual(heartbeats,[]);
  host.runs[1].update({status:'ready',address:'10.126.126.3',error:null});
  await host.c.refresh(true);
  assert.equal(host.c.snapshot().networkState.generation,2);
});

test('leave publishes offline while native cleanup is still pending',async t=>{
  const heartbeats:unknown[]=[],cleanup=Promise.withResolvers<void>();
  const f=await fixture(t,heartbeats),host=await f.make('leaving-host','owned',cleanup.promise);
  try {
    await until(()=>host.runs.length===1);
    host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});await host.c.refresh(true);
    heartbeats.length=0;
    const leaving=host.c.leaveNetwork();
    assert.equal(host.c.snapshot().networkState.address,null);
    await until(()=>heartbeats.some(body=>(body as {address:unknown}).address===null));
    assert.equal(host.c.snapshot().networkState.status,'leaving');
    cleanup.resolve();await leaving;
  } finally {cleanup.resolve();}
});

test('a rejected owned heartbeat stops the local run instead of keeping a stale address ready',async t=>{
  const f=await fixture(t),host=await f.make('stale-heartbeat-host');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});await host.c.refresh(true);
  const saved=host.storage.value;
  const result=await f.app.inject({method:'POST',url:`/v1/devices/${saved.deviceId}/network/begin`,headers:{authorization:`Bearer ${saved.deviceToken}`},payload:{expectedGeneration:1}});
  assert.equal(result.statusCode,200);
  await host.c.refresh(true);
  assert.equal(host.runs[0].signal.aborted,true);
  assert.equal(host.c.snapshot().networkState.address,null);
});

test('a remotely removed stopped owned device can enroll again without losing the owner login',async t=>{
  const f=await fixture(t),host=await f.make('deleted-stopped-host');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});await host.c.refresh(true);await host.c.leaveNetwork();
  const {deviceId,token,user}=host.storage.value;
  const deleted=await f.app.inject({method:'DELETE',url:`/v1/devices/${deviceId}`,headers:{authorization:`Bearer ${token}`}});
  assert.equal(deleted.statusCode,200);
  const recovered=await host.c.refresh(true);
  assert.equal(recovered.deviceId,null);assert.equal(recovered.connected,true);assert.equal(recovered.lastError,null);
  assert.deepEqual(recovered.user,user);assert.equal(host.storage.value.token,token);
  assert.equal(host.storage.value.deviceToken,null);assert.equal(host.storage.value.deviceOwnerId,null);
  await host.c.joinNetwork();await until(()=>host.runs.length===2);
  assert.equal(host.c.snapshot().deviceId,null);
  host.runs[1].update({status:'ready',address:'10.126.126.3',error:null});
  const ready=await host.c.refresh(true);
  assert.ok(ready.deviceId);assert.notEqual(ready.deviceId,deviceId);
  assert.equal(ready.devices.find(device=>device.id===ready.deviceId)?.address,'10.126.126.3');
  assert.equal(ready.devices.find(device=>device.id===ready.deviceId)?.online,true);
});

test('reopening clears a remotely removed owned registration before polling device inboxes',async t=>{
  const f=await fixture(t),host=await f.make('deleted-reopened-host');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});await host.c.refresh(true);await host.c.shutdown();
  const saved=structuredClone(host.storage.value);
  const deleted=await f.app.inject({method:'DELETE',url:`/v1/devices/${saved.deviceId}`,headers:{authorization:`Bearer ${saved.token}`}});
  assert.equal(deleted.statusCode,200);
  const reopened=await f.make('deleted-reopened-host','owned',Promise.resolve(),saved),state=reopened.c.snapshot();
  assert.equal(state.deviceId,null);assert.equal(state.connected,true);assert.equal(state.lastError,null);
  assert.deepEqual(state.user,saved.user);assert.equal(reopened.storage.value.token,saved.token);
  assert.equal(reopened.runs.length,0);assert.equal(state.networkState.status,'idle');
  const again=await f.make('deleted-reopened-host','owned',Promise.resolve(),reopened.storage.value);
  assert.equal(again.c.snapshot().networkState.status,'idle');
  assert.match(again.c.snapshot().networkState.error??'',/移除/);
  await again.c.joinNetwork();await until(()=>again.runs.length===1);
  again.runs[0].update({status:'ready',address:'10.126.126.3',error:null});
  const newId=(await again.c.refresh(true)).deviceId;
  assert.ok(newId);assert.notEqual(newId,saved.deviceId);
  await again.c.shutdown();
  const resumed=await f.make('deleted-reopened-host','owned',Promise.resolve(),again.storage.value);
  assert.equal(resumed.c.snapshot().networkState.status,'joining');
  await until(()=>resumed.runs.length===1);
  await resumed.c.remove(newId);
  const local=await f.make('deleted-reopened-host','owned',Promise.resolve(),resumed.storage.value);
  assert.equal(local.c.snapshot().networkState.status,'idle');
  assert.equal(local.c.snapshot().deviceId,null);
});

test('remotely removing an owned device while waiting aborts its run before another ready observation',async t=>{
  const f=await fixture(t),host=await f.make('deleted-waiting-host');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});await host.c.refresh(true);await host.c.leaveNetwork();
  await host.c.joinNetwork();await until(()=>host.runs.length===2);
  const saved=host.storage.value;
  const deleted=await f.app.inject({method:'DELETE',url:`/v1/devices/${saved.deviceId}`,headers:{authorization:`Bearer ${saved.token}`}});
  assert.equal(deleted.statusCode,200);
  const recovered=await host.c.refresh(true);
  assert.equal(host.runs[1].signal.aborted,true);assert.equal(recovered.deviceId,null);
  assert.equal(recovered.connected,true);assert.equal(recovered.networkState.address,null);
  host.runs[1].update({status:'ready',address:'10.126.126.3',error:null});
  assert.equal(host.c.snapshot().networkState.address,null);assert.equal(host.c.snapshot().deviceId,null);
});

test('local address revocation stops this application media process before remote synchronization',async t=>{
  const f=await fixture(t),host=await f.make('local-address-host'),target=await f.make('local-address-target','external');
  await until(()=>host.runs.length===1);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});await host.c.refresh(true);
  await target.c.enroll();const id=target.c.snapshot().deviceId!;
  await host.c.claim((await target.c.share(id)).code);await host.c.request(id);
  await target.c.refresh(true);await target.c.decide(target.c.snapshot().incoming[0].id,true);
  host.runs[0].update({status:'waiting',address:null,error:null});
  await assert.rejects(host.c.stream(id),/专用网络/);
  host.runs[0].update({status:'ready',address:'10.126.126.2',error:null});
  await host.c.stream(id);assert.equal(host.counts().launched,1);
  host.runs[0].update({status:'waiting',address:null,error:null});
  assert.equal(host.counts().terminated,1);assert.equal(host.c.snapshot().operation,null);
  assert.equal(host.c.snapshot().networkState.address,null);
});
