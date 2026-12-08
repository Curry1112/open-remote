import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {defaultConfig} from '@open-remote/core';
import type {LocalState} from '@open-remote/core';
import {NetworkSettings} from '../renderer/src/App.tsx';

function fixture():LocalState {
  return {config:defaultConfig(),user:{id:'user',username:'owner'},deviceId:null,devices:[],sessions:[],incoming:[],clipboard:[],
    filesAvailable:false,files:[],fileTask:null,diagnostics:{components:[],peers:[],warnings:[]},operation:null,lastError:null,connected:true,
    networkState:{status:'idle',address:null,generation:null,sequence:0,error:null}};
}

const callbacks={onModeChange:()=>{},onNetworkChange:()=>{},onAddressChange:()=>{},onJoin:()=>{},onLeave:()=>{}};
function render(state:LocalState,options:{blocked?:boolean;changed?:boolean}={}) {
  return renderToStaticMarkup(createElement(NetworkSettings,{state,draft:state.config,blocked:options.blocked??false,
    configChanged:options.changed??false,...callbacks}));
}

test('external network settings retain editable address and provider without join controls',()=>{
  const state=fixture();state.config.address='10.42.0.1';
  const html=render(state);
  assert.match(html,/<select id="network"[^>]*>/);
  assert.doesNotMatch(html,/<select id="network"[^>]*disabled/);
  assert.match(html,/<input id="address"[^>]*value="10\.42\.0\.1"/);
  assert.doesNotMatch(html,/<input id="address"[^>]*readOnly/);
  assert.doesNotMatch(html,/加入专用网络<\/button>/);
});

test('owned runtime address stays read-only and never changes the saved draft',()=>{
  const state=fixture();state.config={...state.config,networkMode:'owned'};
  state.networkState={...state.networkState,status:'ready',address:'10.126.126.3'};
  const before=structuredClone(state.config),html=render(state);
  assert.match(html,/<input id="address"[^>]*readOnly/);
  assert.match(html,/<input id="address"[^>]*value="10\.126\.126\.3"/);
  assert.match(html,/<select id="network"[^>]*disabled/);
  assert.match(html,/地址就绪/);
  assert.deepEqual(state.config,before);
  assert.equal(state.config.address,'');
});

test('enrolled devices cannot switch ownership mode and retain the removal explanation',()=>{
  const state=fixture();state.deviceId='enrolled-device';
  const html=render(state);
  assert.match(html,/<select id="network-mode"[^>]*disabled/);
  assert.match(html,/移除本机后重新登记/);
  assert.doesNotMatch(html,/<select id="network"[^>]*disabled/);
});

test('joining can be cancelled during other UI activity and has no invented address',()=>{
  const state=fixture();state.config={...state.config,networkMode:'owned'};
  state.networkState={...state.networkState,status:'joining'};
  const html=render(state,{blocked:true});
  assert.match(html,/<button[^>]*>取消加入<\/button>/);
  assert.doesNotMatch(html,/<button[^>]*disabled[^>]*>取消加入<\/button>/);
  assert.match(html,/<input id="address"[^>]*value=""/);
  assert.match(html,/Windows 授权/);
});

test('join requires saved settings, a login and connected service; cleanup errors remain visible',()=>{
  const state=fixture();state.config={...state.config,networkMode:'owned'};
  for(const condition of ['changed','logged-out','disconnected'] as const) {
    const current=structuredClone(state);
    if(condition==='logged-out')current.user=null;
    if(condition==='disconnected')current.connected=false;
    assert.match(render(current,{changed:condition==='changed'}),/<button[^>]*disabled[^>]*>加入专用网络<\/button>/);
  }
  state.networkState={...state.networkState,status:'failed',error:'本次网络资源清理未确认，请先检查组件状态'};
  assert.match(render(state),/清理未确认/);
});
