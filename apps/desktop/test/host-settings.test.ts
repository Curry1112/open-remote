import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {HostStatus} from '@open-remote/core';
import {HostSettings} from '../renderer/src/App.tsx';

function render(changes:Partial<HostStatus>={}) {
  const host:HostStatus={installed:false,path:'',installerPath:'setup.exe',source:'bundled',...changes};
  return renderToStaticMarkup(createElement(HostSettings,{host,blocked:false,onChange:()=>{},onSettings:()=>{}}));
}
test('host panel offers uninstall after a restart with the host present',()=>{
  assert.match(render(),/<button[^>]*>安装内置主机<\/button>/);
  const html=render({installed:true,path:'host/sunshine.exe'});
  assert.match(html,/host\/sunshine.exe/);
  assert.match(html,/<button[^>]*>卸载内置主机<\/button>/);
  assert.doesNotMatch(html,/安装内置主机|disabled/);
});
test('host files do not imply that the service or its streaming process started',()=>{
  assert.match(render({installed:true}),/服务状态未知/);
  assert.match(render({installed:true,service:'missing'}),/未找到服务/);
  assert.match(render({installed:true,service:'conflict'}),/服务归属不明/);
  assert.match(render({installed:true,service:'stopped'}),/服务已停止/);
  const html=render({installed:true,service:'running',running:false});
  assert.match(html,/服务运行中/);
  assert.match(html,/主机进程未运行/);
});
test('unverified host resources never show success or enable a host change',()=>{
  for(const installed of [false,true]){
    const html=render({installerPath:'',installed});
    assert.doesNotMatch(html,/安装器已校验/);
    assert.match(html,/校验失败/);
    assert.match(html,/<button[^>]*disabled[^>]*>(安装|卸载)内置主机<\/button>/);
  }
});
test('external host conflict explains the disabled action without hiding the bundled host',()=>{
  const html=render({installed:true,path:'host/sunshine.exe',blockedReason:'检测到外部主机'});
  assert.match(html,/检测到外部主机/);
  assert.match(html,/host\/sunshine.exe/);
  assert.match(html,/<button[^>]*disabled[^>]*>卸载内置主机<\/button>/);
});
