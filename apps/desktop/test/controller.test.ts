import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../../server/src/index.ts';
import {defaultConfig} from '@open-remote/core';
import {createManagementClient,ManagementError} from '@open-remote/core/management';
import type {StoredState} from '../../../packages/core/src/secure-store.ts';
import {Controller} from '../src/controller.ts';

test('two real accounts enroll, share, approve before stream; revoke terminates owned process', async () => {
  const server=await createApp({databasePath:':memory:',inviteCode:'test-invite-code'});
  await server.listen({host:'127.0.0.1',port:0});
  const serverUrl=server.listeningOrigin;
  let launched=0,terminated=0;
  const make=async(name:string,address:string)=>{
    let saved:StoredState={config:{...defaultConfig(),serverUrl,deviceName:name,address,network:'manual'},user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
    const c=new Controller({store:{load:async()=>structuredClone(saved),save:async(value:StoredState)=>{saved=structuredClone(value);}},
      inspect:async()=>({components:[{id:'moonlight',name:'Moonlight',installed:true,path:'Moonlight.exe'}],peers:[],warnings:[]}),
      execute:async()=> 'Desktop\nSteam Big Picture\n',
      launch:()=>{launched++;return {terminate:()=>{terminated++;},onExit:()=>{}};}});
    await c.initialize();
    await c.authenticate({mode:'register',username:name,password:'test-controller-password-123',inviteCode:'test-invite-code'});
    return c;
  };
  try {
    const host=await make('host-user','10.42.0.1');
    const client=await make('client-user','10.42.0.2');
    await host.enroll();
    const deviceId=host.snapshot().deviceId!;
    const share=await host.share(deviceId);
    await client.claim(share.code);
    await client.request(deviceId);
    await assert.rejects(()=>client.stream(deviceId),/批准/);
    assert.equal(launched,0);
    await host.refresh(true);
    const pending=host.snapshot().incoming[0];
    assert.equal(pending.requesterName,'client-user');
    await host.decide(pending.id,true);
    await client.refresh(true);
    assert.deepEqual(await client.listApps(deviceId),['Desktop','Steam Big Picture']);
    await client.stream(deviceId);
    assert.equal(launched,1);
    await host.revoke(deviceId);
    await client.refresh(true);
    assert.equal(terminated,1);
    assert.equal(client.snapshot().operation,null);
    await assert.rejects(()=>client.stream(deviceId),/批准|访问/);
  } finally {await server.close();}
});

test('approved app names survive listing, saving, and streaming exactly', async () => {
  const server=await createApp({databasePath:':memory:',inviteCode:'test-invite-code'});
  const serverUrl=await server.listen({host:'127.0.0.1',port:0});
  const executed:{file:string;args:string[]}[]=[],launched:{file:string;args:string[]}[]=[];
  let terminated=0;
  const make=async(name:string,address:string)=>{
    let saved:StoredState={config:{...defaultConfig(),serverUrl,deviceName:name,address,network:'manual'},user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
    const c=new Controller({store:{load:async()=>structuredClone(saved),save:async(value:StoredState)=>{saved=structuredClone(value);}},
      inspect:async()=>({components:[{id:'moonlight',name:'Moonlight',installed:true,path:'Moonlight.exe'}],peers:[],warnings:[]}),
      execute:async(file,args)=>{executed.push({file,args});return 'Desktop\r\nVirtual Display\r\n 游戏, "测试" \r\n \r\n';},
      launch:(file,args)=>{launched.push({file,args});return {terminate:()=>{terminated++;},onExit:()=>{}};}});
    await c.initialize();
    await c.authenticate({mode:'register',username:name,password:'test-controller-password-123',inviteCode:'test-invite-code'});
    return c;
  };
  try {
    const host=await make('host-user','10.42.0.1');
    const client=await make('client-user','10.42.0.2');
    await host.enroll();
    const device=host.snapshot().devices.find(item=>item.id===host.snapshot().deviceId)!;
    const share=await host.share(device.id);
    await client.claim(share.code);
    await client.request(device.id);
    await assert.rejects(()=>client.listApps(device.id),/批准/);
    assert.equal(executed.length,0);
    for(const [index,expectedApp] of ['Virtual Display',' 游戏, "测试" '].entries()) {
      if(index>0)await client.request(device.id);
      await host.refresh(true);
      await host.decide(host.snapshot().incoming[0].id,true);
      const apps=await client.listApps(device.id);
      assert.deepEqual(apps,['Desktop','Virtual Display',' 游戏, "测试" ']);
      assert.deepEqual(executed[index],{file:'Moonlight.exe',args:['list',device.address]});
      const config=client.snapshot().config;
      await client.saveConfig({...config,profile:{...config.profile,app:apps[index+1]}});
      await client.stream(device.id);
      assert.equal(launched.length,index+1);
      assert.equal(launched[index].file,'Moonlight.exe');
      assert.deepEqual(launched[index].args.slice(0,2),['stream',device.address]);
      assert.equal(launched[index].args[2],expectedApp);
      await client.stop();
      assert.equal(terminated,index+1);
      assert.equal(client.snapshot().operation,null);
    }
    assert.equal(executed.length,2);
  } finally {await server.close();}
});

test('bundled Moonlight commands share a persistent account-scoped portable profile',async t=>{
  const server=await createApp({databasePath:':memory:',inviteCode:'test-invite-code'});
  const serverUrl=await server.listen({host:'127.0.0.1',port:0});
  const userDataRoot=await mkdtemp(join(tmpdir(),'open-remote-media-controller-'));
  t.after(()=>rm(userDataRoot,{recursive:true,force:true}));
  const executions:{file:string;args:string[];cwd?:string}[]=[],launches:{file:string;args:string[];cwd?:string;terminate:()=>void}[]=[];
  const make=async(name:string,address:string,bundled:boolean)=>{
    let saved:StoredState={config:{...defaultConfig(),serverUrl,deviceName:name,address,network:'manual'},user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
    const controller=new Controller({store:{load:async()=>structuredClone(saved),save:async(value:StoredState)=>{saved=structuredClone(value);}},
      userDataRoot:bundled?userDataRoot:undefined,
      inspect:async()=>({components:[{id:'moonlight',name:'Moonlight',installed:true,path:bundled?'Bundled Moonlight.exe':'External Moonlight.exe',...(bundled?{source:'bundled' as const}:{source:'external' as const})}],peers:[],warnings:[]}),
      execute:async(file,args,_timeout,options)=>{executions.push({file,args,...(options?.cwd?{cwd:options.cwd}:{})});return 'Desktop\n';},
      launch:(file,args,options)=>{let terminated=false;const child={file,args,...(options?.cwd?{cwd:options.cwd}:{}),terminate:()=>{terminated=true;}};launches.push(child);return {terminate:child.terminate,onExit:()=>{}};}});
    await controller.initialize();
    await controller.authenticate({mode:'register',username:name,password:'test-controller-password-123',inviteCode:'test-invite-code'});
    return controller;
  };
  try {
    const host=await make('bundle-host','10.42.0.1',false),client=await make('bundle-client','10.42.0.2',true);
    await host.enroll();
    const deviceId=host.snapshot().deviceId!;
    const share=await host.share(deviceId);await client.claim(share.code);await client.request(deviceId);
    await host.refresh(true);await host.decide(host.snapshot().incoming[0].id,true);await client.refresh(true);
    assert.deepEqual(await client.listApps(deviceId),['Desktop']);
    await client.pair(deviceId);await client.stop();
    await client.request(deviceId);await host.refresh(true);await host.decide(host.snapshot().incoming[0].id,true);await client.refresh(true);
    await client.stream(deviceId);
    const profile=executions[0].cwd!;
    assert.ok(profile.startsWith(join(userDataRoot,'moonlight')));
    assert.ok(executions.every(call=>call.cwd===profile));
    assert.ok(launches.every(call=>call.cwd===profile));
    assert.deepEqual(await readFile(join(profile,'portable.dat')),Buffer.alloc(0));
    await client.shutdown();
    assert.equal(launches.filter(call=>call.cwd===profile).length,2);
    assert.deepEqual(launches.map(call=>call.cwd),[profile,profile]);
  } finally {await server.close();}
});

for(const scenario of [
  {name:'stream exit cannot reuse approval while session end is pending',finish:'exit',mode:'wait',reopen:false},
  {name:'stream exit cannot reuse approval after session end fails',finish:'exit',mode:'fail',reopen:false},
  {name:'manual stop cannot reuse approval after session end fails',finish:'stop',mode:'fail',reopen:false},
  {name:'reopening after stream exit and failed session end cannot reuse approval',finish:'exit',mode:'fail',reopen:true},
  {name:'reopening after manual stop and failed session end cannot reuse approval',finish:'stop',mode:'fail',reopen:true},
] as const)test(scenario.name,{timeout:15_000},async()=>{
  const server=await createApp({databasePath:':memory:',inviteCode:'media-exit-invite'});
  let endMode:'wait'|'fail'|'ok'=scenario.mode;
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>(),finished=Promise.withResolvers<void>();
  let firstEndRequest:string|undefined;
  server.addHook('onRequest',async(request,reply)=>{
    if(request.method!=='POST'||!request.url.endsWith('/end'))return;
    firstEndRequest??=request.id;
    entered.resolve();
    if(endMode==='wait')await release.promise;
    else if(endMode==='fail')return reply.code(503).send({message:'Session end temporarily unavailable'});
  });
  server.addHook('onResponse',async request=>{if(request.id===firstEndRequest)finished.resolve();});
  const serverUrl=await server.listen({host:'127.0.0.1',port:0});
  let launched=0;
  let exit:((code:number|null,error?:Error)=>void)|undefined;
  const states=new Map<string,StoredState>();
  const make=async(username:string)=>{
    const saved=states.get(username)??{config:{...defaultConfig(),serverUrl,deviceName:username,address:`${username}.example.test`,network:'manual'},
      user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
    const controller=new Controller({store:{load:async()=>structuredClone(saved),save:async value=>{states.set(username,structuredClone(value));}},
      inspect:async()=>({components:[{id:'moonlight',name:'Moonlight',installed:true,path:'Moonlight.exe'}],peers:[],warnings:[]}),
      execute:async()=> 'Desktop\n',launch:()=>{launched++;return {terminate:()=>{},onExit:callback=>{exit=callback;}};}});
    await controller.initialize();
    if(!saved.user)await controller.authenticate({mode:'register',username,password:'media-exit-test-password',inviteCode:'media-exit-invite'});
    return controller;
  };
  let client:Controller|undefined;
  try {
    const host=await make('media-host');
    client=await make('media-client');
    await host.enroll();
    const deviceId=host.snapshot().deviceId!;
    await client.claim((await host.share(deviceId)).code);
    await client.request(deviceId);
    await host.refresh(true);
    const original=host.snapshot().incoming[0].id;
    await host.decide(original,true);
    await client.stream(deviceId);
    const oldExit=exit!;
    if(scenario.finish==='exit')oldExit(0);else await client.stop();
    await entered.promise;
    if(scenario.reopen) {await client.shutdown();client=await make('media-client');}
    assert.equal((await host.refresh(true)).sessions.find(item=>item.id===original)?.status,'approved');
    await assert.rejects(()=>client!.stream(deviceId),/批准|重新申请|结束/);
    await assert.rejects(()=>client!.pair(deviceId),/批准|重新申请|结束/);
    await assert.rejects(()=>client!.listApps(deviceId),/批准|重新申请|结束/);
    assert.equal(launched,1);
    assert.equal(client.snapshot().operation,null);
    assert.equal(client.snapshot().sessions.find(item=>item.id===original)?.status,'ended');
    assert.match(client.snapshot().lastError??'',/同步/);
    if(endMode==='fail')await assert.rejects(()=>client!.request(deviceId),/unavailable/);
    endMode='ok';
    await client.request(deviceId);
    await host.refresh(true);
    const next=host.snapshot().incoming[0].id;
    assert.notEqual(next,original);
    await assert.rejects(()=>client!.stream(deviceId),/批准/);
    await host.decide(next,true);
    await client.stream(deviceId);
    assert.equal(launched,2);
    release.resolve();
    await finished.promise;
    oldExit(0);
    assert.equal((await client.refresh()).operation?.kind,'stream');
    assert.equal(client.snapshot().sessions.find(item=>item.id===next)?.status,'approved');
  } finally {
    endMode='ok';release.resolve();
    await client?.shutdown();
    await server.close();
  }
});

async function mediaFixture(t:TestContext) {
  const server=await createApp({databasePath:':memory:',inviteCode:'media-store-invite'});
  const service={failSessions:false,failEnd:false};
  server.addHook('onRequest',async(request,reply)=>{
    if(service.failEnd&&request.url.endsWith('/end'))return reply.code(503).send({message:'Session end temporarily unavailable'});
    if(service.failSessions&&request.url==='/v1/sessions')return reply.code(503).send({message:'Session sync temporarily unavailable'});
  });
  const serverUrl=await server.listen({host:'127.0.0.1',port:0});
  const controllers:Controller[]=[];
  t.after(async()=>{for(const controller of controllers)await controller.shutdown();await server.close();});
  const make=async(username:string)=>{
    const storage={value:{config:{...defaultConfig(),serverUrl,deviceName:username,address:`${username}.example.test`,network:'manual'},
      user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null} as StoredState,beforeSave:async()=>{}};
    const processes:{exit:((code:number|null)=>void);terminated:boolean;args:string[]}[]=[];
    const open=async()=>{
      const controller=new Controller({store:{load:async()=>structuredClone(storage.value),save:async value=>{const copy=structuredClone(value);await storage.beforeSave();storage.value=copy;}},
        inspect:async()=>({components:[{id:'moonlight',name:'Moonlight',installed:true,path:'Moonlight.exe'}],peers:[],warnings:[]}),
        execute:async()=> 'Desktop\n',launch:(_file,args)=>{
          const process={exit:(_code:number|null)=>{},terminated:false,args};processes.push(process);
          return {terminate:()=>{process.terminated=true;},onExit:callback=>{process.exit=callback;}};
        }});
      controllers.push(controller);await controller.initialize();return controller;
    };
    const controller=await open();
    await controller.authenticate({mode:'register',username,password:'media-exit-test-password',inviteCode:'media-store-invite'});
    return {controller,storage,processes,open};
  };
  const host=await make('store-host'),client=await make('store-client');
  await host.controller.enroll();
  const deviceId=host.controller.snapshot().deviceId!;
  await client.controller.claim((await host.controller.share(deviceId)).code);
  await client.controller.request(deviceId);
  await host.controller.refresh(true);
  const sessionId=host.controller.snapshot().incoming[0].id;
  await host.controller.decide(sessionId,true);
  return {host:host.controller,client:client.controller,storage:client.storage,processes:client.processes,open:client.open,deviceId,sessionId,serverUrl,service,make};
}

test('host ends one approved session and the requester can cancel a new request without losing access',async t=>{
  const {host,client,processes,deviceId,sessionId}=await mediaFixture(t);
  await client.stream(deviceId);
  await client.sendClipboard(sessionId,async()=>'test message');
  assert.equal((await host.refresh()).clipboard.length,1);
  const ended=await host.end(sessionId);
  assert.equal(ended.sessions.find(s=>s.id===sessionId)?.status,'ended');
  assert.equal(ended.clipboard.length,0);
  assert.equal((await client.refresh()).operation,null);
  assert.equal(processes[0].terminated,true);
  const pending=(await client.request(deviceId)).sessions.find(s=>s.status==='pending')!;
  assert.notEqual(pending.id,sessionId);
  await client.end(pending.id);
  assert.equal((await host.refresh(true)).incoming.length,0);
  assert.equal(host.snapshot().sessions.find(s=>s.id===pending.id)?.status,'ended');
  assert.ok((await client.request(deviceId)).sessions.some(s=>s.status==='pending'));
});

test('ending one of two shared streams preserves the other and requires fresh approval to reconnect',async t=>{
  const {host,client,processes,deviceId,sessionId,make}=await mediaFixture(t);
  const other=await make('store-other');
  await other.controller.claim((await host.share(deviceId)).code);
  await other.controller.request(deviceId);
  const otherId=(await host.refresh(true)).incoming[0].id;
  await host.decide(otherId,true);
  await client.stream(deviceId);
  await other.controller.stream(deviceId);

  const ended=await host.end(sessionId);
  assert.equal(ended.sessions.find(s=>s.id===otherId)?.status,'approved');
  assert.equal((await client.refresh()).operation,null);
  assert.equal(processes[0].terminated,true);
  assert.equal((await other.controller.refresh()).operation?.kind,'stream');
  assert.equal(other.processes[0].terminated,false);

  await client.request(deviceId);
  const retryId=(await host.refresh(true)).incoming[0].id;
  assert.notEqual(retryId,sessionId);
  await assert.rejects(()=>client.stream(deviceId),/批准/);
  await host.decide(retryId,true);
  assert.equal((await client.stream(deviceId)).operation?.kind,'stream');
});

test('revoking one account clears only its access, media approval and clipboard',async t=>{
  const {host,client,processes,deviceId,sessionId,make,storage,serverUrl}=await mediaFixture(t);
  const other=await make('store-other');
  await other.controller.claim((await host.share(deviceId)).code);
  await other.controller.request(deviceId);
  const otherId=(await host.refresh(true)).incoming[0].id;
  await host.decide(otherId,true);
  await client.stream(deviceId);await other.controller.stream(deviceId);
  await client.sendClipboard(sessionId,async()=>'first');
  await other.controller.sendClipboard(otherId,async()=>'second');
  const first=client.snapshot().user!,second=other.controller.snapshot().user!;
  assert.deepEqual(host.snapshot().devices[0].sharedWith,[first,second]);
  assert.equal(client.snapshot().devices[0].sharedWith,undefined);
  await assert.rejects(client.revokeUser(deviceId,second.id),/共享账号/);
  await assert.rejects(host.revokeUser(deviceId,host.snapshot().user!.id),/共享账号/);
  const pendingCode=await host.share(deviceId);
  const revoked=await host.revokeUser(deviceId,first.id);
  assert.deepEqual(revoked.devices[0].sharedWith,[second]);
  assert.deepEqual(revoked.clipboard.map(message=>message.sessionId),[otherId]);
  assert.equal(revoked.sessions.find(s=>s.id===sessionId)?.status,'ended');
  assert.equal((await client.refresh()).devices.length,0);
  assert.equal(processes[0].terminated,true);
  assert.equal((await other.controller.refresh()).operation?.kind,'stream');
  assert.equal(other.processes[0].terminated,false);
  await assert.rejects(client.request(deviceId),/Device not found/);
  await assert.rejects(client.claim(pendingCode.code),/invalid or expired/);
  await assert.rejects(host.revokeUser(deviceId,first.id),/共享账号/);
  await client.claim((await host.share(deviceId)).code);
  const oldMedia=await fetch(`${serverUrl}/v1/sessions/${sessionId}/media`,{headers:{Authorization:`Bearer ${storage.value.token}`}});
  assert.equal(oldMedia.status,409);
  await client.request(deviceId);
  const pending=(await host.refresh(true)).incoming[0];
  await host.revokeUser(deviceId,first.id);
  await assert.rejects(host.decide(pending.id,true),/no longer pending/);
  assert.equal((await other.controller.refresh()).operation?.kind,'stream');
});

test('ending another request leaves the active stream alone and failed ends can be retried',async t=>{
  const {host,client,processes,deviceId,sessionId,service}=await mediaFixture(t);
  await client.stream(deviceId);
  await host.request(deviceId);
  await client.refresh();
  const other=host.snapshot().sessions.find(s=>s.status==='pending')!;
  await assert.rejects(()=>client.end(other.id),/会话/);
  assert.equal((await host.refresh(true)).incoming[0].id,other.id);
  service.failEnd=true;
  await assert.rejects(()=>host.end(sessionId),/unavailable/);
  assert.equal(host.snapshot().sessions.find(s=>s.id===sessionId)?.status,'approved');
  service.failEnd=false;
  await host.end(other.id);
  assert.equal((await client.refresh()).operation?.kind,'stream');
  assert.equal(processes[0].terminated,false);
  await host.end(sessionId);
  await client.refresh();
  assert.equal(processes[0].terminated,true);
});

test('requester can end an approval after pairing without starting a stream',async t=>{
  const {host,client,processes,deviceId,sessionId}=await mediaFixture(t);
  await client.pair(deviceId);
  processes[0].exit(0);
  await client.end(sessionId);
  assert.equal((await host.refresh()).sessions.find(s=>s.id===sessionId)?.status,'ended');
  await assert.rejects(()=>client.stream(deviceId),/批准/);
  assert.equal(processes.length,1);
});

test('failed durable media saves never launch, including a second attempt',async t=>{
  const {client,storage,processes,deviceId}=await mediaFixture(t);
  storage.beforeSave=async()=>{throw new Error('Encrypted state write failed');};
  for(let attempt=0;attempt<2;attempt++)await assert.rejects(()=>client.stream(deviceId),/write failed|批准|重新申请/);
  assert.equal(processes.length,0);
  storage.beforeSave=async()=>{};
});

test('media consumption survives unclean reopen and remains scoped to its server and account',async t=>{
  const {host,client,storage,processes,open,deviceId,sessionId,serverUrl}=await mediaFixture(t);
  const unrelated=[{serverUrl:'https://other.example.test',userId:storage.value.user!.id,sessionId},
    {serverUrl,userId:'different-user',sessionId}];
  storage.value.consumedSessions=structuredClone(unrelated);
  const first=await open();
  await first.pair(deviceId);
  assert.deepEqual(storage.value.consumedSessions,[...unrelated,{serverUrl,userId:storage.value.user!.id,sessionId}]);
  processes[0].exit(0);
  assert.deepEqual(await first.listApps(deviceId),['Desktop']);
  await first.stream(deviceId);
  assert.equal((await first.refresh()).operation?.kind,'stream');
  const reopened=await open();
  for(const action of ['pair','stream','listApps'] as const)await assert.rejects(()=>reopened[action](deviceId),/批准|重新申请/);
  assert.equal(processes.length,2);
  await reopened.logout();
  await reopened.authenticate({mode:'register',username:'other-store-client',password:'media-exit-test-password',inviteCode:'media-store-invite'});
  await reopened.logout();
  assert.equal(storage.value.consumedSessions?.length,3);
  await reopened.authenticate({mode:'login',username:'store-client',password:'media-exit-test-password'});
  await assert.rejects(()=>reopened.stream(deviceId),/批准|重新申请/);
  await reopened.request(deviceId);
  assert.deepEqual(storage.value.consumedSessions,unrelated);
  await host.refresh(true);
  const next=host.snapshot().incoming[0].id;
  assert.notEqual(next,sessionId);
  await assert.rejects(()=>reopened.stream(deviceId),/批准/);
  await host.decide(next,true);
  await reopened.stream(deviceId);
  processes[1].exit(0);
  assert.equal((await reopened.refresh()).sessions.find(item=>item.id===next)?.status,'approved');
  assert.equal(reopened.snapshot().operation?.kind,'stream');
  assert.equal(client.snapshot().operation,null);
});

test('revocation observed while a media save is pending prevents process launch',{timeout:15_000},async t=>{
  const {host,client,storage,processes,deviceId}=await mediaFixture(t);
  const entered=Promise.withResolvers<void>(),observed=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  t.after(()=>release.resolve());
  let writes=0;
  storage.beforeSave=async()=>{if(++writes===1)entered.resolve();else observed.resolve();await release.promise;};
  const launching=client.stream(deviceId);
  const settled=launching.then(()=> 'launched',()=> 'rejected');
  assert.equal(await Promise.race([entered.promise.then(()=> 'saving'),settled]),'saving');
  const rejected=assert.rejects(launching,/批准|重新申请|失效/);
  await host.revoke(deviceId);
  const refreshing=client.refresh();
  await observed.promise;
  storage.beforeSave=async()=>{};
  release.resolve();
  await refreshing;
  await rejected;
  assert.equal(processes.length,0);
});

test('a stopped process cannot reuse approval after management synchronization recovers',async t=>{
  const {client,processes,deviceId,service}=await mediaFixture(t);
  await client.stream(deviceId);
  service.failSessions=true;
  await client.refresh();
  assert.equal(processes[0].terminated,true);
  service.failSessions=false;
  await assert.rejects(()=>client.stream(deviceId),/批准|重新申请/);
  assert.equal(processes.length,1);
});

test('logout preserves device ownership binding and rejects switching its owner account', async () => {
  const server=await createApp({databasePath:':memory:',inviteCode:'test-invite-code'});
  const serverUrl=await server.listen({host:'127.0.0.1',port:0});
  let saved:StoredState={config:{...defaultConfig(),serverUrl,address:'10.42.0.1',network:'manual'},user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
  const controller=new Controller({store:{load:async()=>structuredClone(saved),save:async value=>{saved=structuredClone(value);}},
    inspect:async()=>({components:[],peers:[],warnings:[]}),execute:async()=>'',launch:()=>{throw new Error('must not launch');}});
  try {
    await controller.initialize();
    await controller.authenticate({mode:'register',username:'owner-user',password:'test-controller-password-123',inviteCode:'test-invite-code'});
    await controller.enroll();
    await controller.logout();
    await assert.rejects(()=>controller.authenticate({mode:'register',username:'another-user',password:'test-controller-password-123',inviteCode:'test-invite-code'}),/账户/);
    assert.equal(controller.snapshot().user,null);
  } finally {await server.close();}
});

test('logged-out enrolled devices reject metadata changes without saving but allow profile changes', async () => {
  const server=await createApp({databasePath:':memory:',inviteCode:'test-invite-code'});
  const serverUrl=await server.listen({host:'127.0.0.1',port:0});
  let saves=0;
  let saved:StoredState={config:{...defaultConfig(),serverUrl,address:'host.example.test',network:'manual'},user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
  const controller=new Controller({store:{load:async()=>structuredClone(saved),save:async value=>{saved=structuredClone(value);saves++;}},
    inspect:async()=>({components:[],peers:[],warnings:[]}),execute:async()=>'',launch:()=>{throw new Error('must not launch');}});
  try {
    await controller.initialize();
    await controller.authenticate({mode:'register',username:'owner-user',password:'test-controller-password-123',inviteCode:'test-invite-code'});
    await controller.enroll();
    await controller.logout();
    const before=controller.snapshot().config;
    const savedBefore=saves;
    for(const change of [{deviceName:'Renamed host'},{address:'new-host.example.test'},{network:'tailscale' as const}]) {
      await assert.rejects(()=>controller.saveConfig({...before,...change}),/登录原账号/);
      assert.deepEqual(controller.snapshot().config,before);
      assert.deepEqual(saved.config,before);
      assert.equal(saves,savedBefore);
    }
    await controller.saveConfig({...before,profile:{...before.profile,bitrate:35}});
    assert.equal(saved.config.profile.bitrate,35);
    await controller.authenticate({mode:'login',username:'owner-user',password:'test-controller-password-123'});
    const state=controller.snapshot();
    const device=state.devices.find(item=>item.id===state.deviceId)!;
    assert.deepEqual({name:device.name,address:device.address,network:device.network},
      {name:state.config.deviceName,address:state.config.address,network:state.config.network});
    assert.equal(state.config.profile.bitrate,35);
  } finally {await server.close();}
});

test('only the requester can send a session profile, and Windows launches exactly the confirmed settings',async t=>{
  const {client,host,storage,deviceId,serverUrl,processes,sessionId}=await mediaFixture(t);
  const phone=createManagementClient({serverUrl,allowLocalHttp:true,token:storage.value.token!});
  const defaults=client.snapshot().config.profile;
  let id=sessionId;
  for(const [index,profile] of [
    {app:' Desktop ',resolution:'1280x720',fps:30,bitrate:8,codec:'h264',fullscreen:false},
    {app:'游戏',resolution:'2560x1440',fps:120,bitrate:45,codec:'hevc',fullscreen:true},
  ].entries()) {
    const preset=profile as typeof defaults;
    const updated=await phone.sendProfile(id,preset);
    assert.deepEqual(updated.streamProfile,preset);
    assert.equal((await host.refresh()).sessions.find(s=>s.id===id)?.streamProfile,undefined);
    assert.deepEqual((await client.refresh()).sessions.find(s=>s.id===id)?.streamProfile,preset);
    await assert.rejects(client.stream(deviceId,{sessionId:id,profile:defaults}),/重新确认/);
    await assert.rejects(client.stream(deviceId,{sessionId:'stale',profile:preset}),/重新确认/);
    assert.equal(processes.length,index);
    await client.stream(deviceId,{sessionId:id,profile:preset});
    assert.deepEqual(processes[index].args,['stream',updated.address,preset.app,'--resolution',preset.resolution,'--fps',String(preset.fps),
      '--bitrate',index?'45000':'8000','--video-codec',index?'HEVC':'H.264','--video-decoder','hardware',
      '--display-mode',index?'fullscreen':'windowed','--audio-config','stereo']);
    assert.deepEqual(client.snapshot().config.profile,defaults);
    await client.stop();
    await assert.rejects(phone.sendProfile(id,preset),(e:unknown)=>e instanceof ManagementError&&e.status===409);
    assert.equal((await phone.sessions()).find(s=>s.id===id)?.streamProfile,undefined);
    if(!index) {
      id=(await phone.request(deviceId)).id;
      await assert.rejects(phone.sendProfile(id,preset),(e:unknown)=>e instanceof ManagementError&&e.status===409);
      await host.refresh(true);await host.decide(id,true);
    }
  }
});

test('an external host address change stops the live player and requires another approval',async t=>{
  const {client,host,processes,deviceId}=await mediaFixture(t);
  await client.stream(deviceId);
  await host.saveConfig({...host.snapshot().config,address:'new.example.test'});
  assert.equal((await client.refresh()).operation,null);
  assert.equal(processes[0].terminated,true);
  await assert.rejects(client.stream(deviceId),/批准/);
  assert.equal((await client.request(deviceId)).sessions[0].address,'new.example.test');
});
