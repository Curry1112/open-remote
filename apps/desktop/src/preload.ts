import {contextBridge,ipcRenderer} from 'electron';
import type {DesktopApi} from '@open-remote/core';

const invoke=(method:string,...args:unknown[])=>ipcRenderer.invoke(`open-remote:${method}`,...args);
const api:DesktopApi={
  state:()=>invoke('state'),saveConfig:config=>invoke('saveConfig',config),authenticate:input=>invoke('authenticate',input),
  logout:()=>invoke('logout'),enroll:()=>invoke('enroll'),share:id=>invoke('share',id),claim:code=>invoke('claim',code),
  joinNetwork:()=>invoke('joinNetwork'),leaveNetwork:()=>invoke('leaveNetwork'),
  installHost:()=>invoke('installHost'),uninstallHost:()=>invoke('uninstallHost'),
  revoke:id=>invoke('revoke',id),remove:id=>invoke('remove',id),request:id=>invoke('request',id),
  revokeUser:(device,user)=>invoke('revokeUser',device,user),
  decide:(id,approve)=>invoke('decide',id,approve),end:id=>invoke('end',id),
  pair:id=>invoke('pair',id),listApps:id=>invoke('listApps',id),
  stream:(id,mobile)=>invoke('stream',id,mobile),stop:()=>invoke('stop'),diagnose:()=>invoke('diagnose'),
  sendClipboard:id=>invoke('sendClipboard',id),receiveClipboard:id=>invoke('receiveClipboard',id),dismissClipboard:id=>invoke('dismissClipboard',id),
  sendFile:id=>invoke('sendFile',id),receiveFile:id=>invoke('receiveFile',id),declineFile:id=>invoke('declineFile',id),cancelFile:id=>invoke('cancelFile',id),
  chooseComponent:id=>invoke('chooseComponent',id),openHostSettings:()=>invoke('openHostSettings'),
  openProject:()=>invoke('openProject'),audit:()=>invoke('audit'),
};
contextBridge.exposeInMainWorld('openRemote',api);
