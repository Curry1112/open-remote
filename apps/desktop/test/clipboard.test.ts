import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../../server/src/index.ts';
import {defaultConfig} from '@open-remote/core';
import type {StoredState} from '../../../packages/core/src/secure-store.ts';
import {Controller} from '../src/controller.ts';

type Desktop={controller:Controller;saved():StoredState;saves:StoredState[]};
const password='clipboard-test-password';

async function fixture() {
  const server=await createApp({databasePath:':memory:',inviteCode:'clipboard-test-invite'});
  const requests:{url:string;method:string;role:string}[]=[];
  server.addHook('onRequest',async request=>{
    const authorization=request.headers.authorization??'';
    requests.push({url:request.url,method:request.method,role:authorization.startsWith('Bearer dev_')?'device':'user'});
  });
  const serverUrl=await server.listen({host:'127.0.0.1',port:0});
  const make=async(username:string,mode:'register'|'login'='register'):Promise<Desktop>=>{
    let saved:StoredState={config:{...defaultConfig(),serverUrl,deviceName:username,address:`${username}.example.test`,network:'manual'},
      user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null};
    const saves:StoredState[]=[];
    const controller=new Controller({store:{load:async()=>structuredClone(saved),save:async value=>{saved=structuredClone(value);saves.push(saved);}},
      inspect:async()=>({components:[],peers:[],warnings:[]}),execute:async()=>{throw new Error('Clipboard must not invoke an engine');},
      launch:()=>{throw new Error('Clipboard must not launch an engine');}});
    await controller.initialize();
    await controller.authenticate({mode,username,password,...(mode==='register'?{inviteCode:'clipboard-test-invite'}:{})});
    return {controller,saved:()=>structuredClone(saved),saves};
  };
  const host=await make('clipboard-host');
  const client=await make('clipboard-client');
  await host.controller.enroll();
  const connect=async(requester:Desktop,target:Desktop,approve=true)=>{
    const deviceId=target.controller.snapshot().deviceId!;
    await requester.controller.claim((await target.controller.share(deviceId)).code);
    await requester.controller.request(deviceId);
    const session=requester.controller.snapshot().sessions.find(item=>item.deviceId===deviceId&&item.status==='pending')!;
    if(approve)await target.controller.decide(session.id,true);
    return session.id;
  };
  let closing:Promise<void>|undefined;
  return {host,client,make,connect,requests,close:()=>closing??=server.close()};
}

test('real controllers exchange once-only text and merge user/device inboxes without persisting bodies',async()=>{
  const f=await fixture();
  try {
    const {host,client}=f;
    const clientToHost=await f.connect(client,host);
    await client.controller.enroll();
    const hostToClient=await f.connect(host,client);
    const hostText='host clipboard: 仅取出一次';
    const requesterText='requester clipboard: 不进入状态';
    await host.controller.sendClipboard(clientToHost,async()=>hostText);
    await host.controller.sendClipboard(hostToClient,async()=>requesterText);
    const state=await client.controller.refresh(true);
    assert.equal(state.clipboard.length,2);
    assert.deepEqual(state.clipboard.map(message=>message.from).sort(),['host','requester']);
    for(const message of state.clipboard)assert.equal('text' in message,false);
    assert.equal(JSON.stringify(state).includes(hostText),false);
    assert.equal(JSON.stringify(state).includes(requesterText),false);
    const fromHost=state.clipboard.find(message=>message.from==='host')!;
    const fromRequester=state.clipboard.find(message=>message.from==='requester')!;
    assert.equal(fromHost.byteLength,Buffer.byteLength(hostText,'utf8'));
    const beforeUnknown=f.requests.length;
    await assert.rejects(()=>client.controller.takeClipboard('not-in-local-inbox'),/收件箱/);
    assert.equal(f.requests.length,beforeUnknown,'Unknown message IDs must not reach the service');
    assert.equal(await client.controller.takeClipboard(fromHost.id),hostText);
    await assert.rejects(()=>client.controller.takeClipboard(fromHost.id),/收件箱/);
    await client.controller.dismissClipboard(fromRequester.id);
    assert.deepEqual(client.controller.snapshot().clipboard,[]);

    await client.controller.sendClipboard(clientToHost,async()=>requesterText);
    const hostInbox=(await host.controller.refresh(true)).clipboard;
    assert.equal(await host.controller.takeClipboard(hostInbox[0].id),requesterText);
    await host.controller.sendClipboard(clientToHost,async()=>hostText);
    const userInbox=(await client.controller.refresh()).clipboard;
    await client.controller.dismissClipboard(userInbox[0].id);
    assert.deepEqual(client.controller.snapshot().clipboard,[]);
    for(const desktop of [host,client]) {
      const persisted=JSON.stringify(desktop.saves);
      assert.equal(persisted.includes(hostText),false);
      assert.equal(persisted.includes(requesterText),false);
      assert.equal('clipboard' in desktop.saved(),false);
    }
  } finally {await f.close();}
});

test('controllers reject pending, wrong-machine and revoked sessions before reading the clipboard',async()=>{
  const f=await fixture();
  try {
    const {host,client}=f;
    const sessionId=await f.connect(client,host,false);
    const forbiddenRead=async()=>assert.fail('unexpected clipboard read');
    await assert.rejects(()=>client.controller.sendClipboard(sessionId,forbiddenRead),/批准/);
    await assert.rejects(()=>host.controller.sendClipboard(sessionId,forbiddenRead),/批准/);
    await host.controller.decide(sessionId,true);
    const otherMachine=await f.make('clipboard-host','login');
    await assert.rejects(()=>otherMachine.controller.sendClipboard(sessionId,forbiddenRead),/本机|参与/);
    for(const text of ['','a\0b','文'.repeat(5462)]) {
      await assert.rejects(()=>client.controller.sendClipboard(sessionId,async()=>text),/16 KiB/);
    }
    await client.controller.sendClipboard(sessionId,async()=>'approved text');
    assert.deepEqual((await otherMachine.controller.refresh()).clipboard,[],'Owner account must not receive the host device inbox');
    const message=(await host.controller.refresh(true)).clipboard[0];
    await host.controller.revoke(host.controller.snapshot().deviceId!);
    assert.deepEqual(host.controller.snapshot().clipboard,[]);
    await assert.rejects(()=>host.controller.takeClipboard(message.id),/收件箱/);
    await assert.rejects(()=>client.controller.sendClipboard(sessionId,forbiddenRead),/批准/);
  } finally {await f.close();}
});

test('host logout clears clipboard and retains heartbeats without reading either inbox',async()=>{
  const f=await fixture();
  try {
    const {host,client}=f;
    const sessionId=await f.connect(client,host);
    await client.controller.sendClipboard(sessionId,async()=>'text while host signed in');
    const message=(await host.controller.refresh(true)).clipboard[0];
    await host.controller.logout();
    assert.deepEqual(host.controller.snapshot().clipboard,[]);
    await client.controller.sendClipboard(sessionId,async()=>'text while host signed out');
    const start=f.requests.length;
    const state=await host.controller.refresh(true);
    assert.equal(state.user,null);
    assert.deepEqual(state.clipboard,[]);
    const signedOutRequests=f.requests.slice(start);
    assert.equal(signedOutRequests.some(request=>request.method==='POST'&&request.url.endsWith('/heartbeat')&&request.role==='device'),true);
    assert.equal(signedOutRequests.some(request=>request.url==='/v1/clipboard'),false);
    await assert.rejects(()=>host.controller.takeClipboard(message.id),/收件箱|登录/);
    await assert.rejects(()=>host.controller.sendClipboard(sessionId,async()=>assert.fail('unexpected clipboard read')),/登录|批准/);
    await host.controller.authenticate({mode:'login',username:'clipboard-host',password});
    assert.equal(host.controller.snapshot().clipboard.length,1);
  } finally {await f.close();}
});

test('a real service connection failure clears local clipboard metadata',async()=>{
  const f=await fixture();
  try {
    const sessionId=await f.connect(f.client,f.host);
    await f.client.controller.sendClipboard(sessionId,async()=>'text before disconnect');
    const message=(await f.host.controller.refresh(true)).clipboard[0];
    await f.close();
    const state=await f.host.controller.refresh();
    assert.equal(state.connected,false);
    assert.deepEqual(state.clipboard,[]);
    await assert.rejects(()=>f.host.controller.takeClipboard(message.id),/收件箱|登录/);
  } finally {await f.close();}
});
