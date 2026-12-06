import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../../server/src/index.ts';
import {defaultConfig} from '@open-remote/core';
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
