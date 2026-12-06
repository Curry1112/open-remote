import {app,BrowserWindow,dialog,ipcMain,Menu,nativeImage,Notification,safeStorage,shell,Tray} from 'electron';
import type {IpcMainInvokeEvent} from 'electron';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {SecureStore} from '../../../packages/core/src/secure-store.ts';
import type {ComponentStatus,LocalConfig} from '@open-remote/core';
import {Controller} from './controller.ts';
import {inspect,execute,checkExecutable} from './components.ts';

if(process.env.OPEN_REMOTE_DATA_DIR&&!app.isPackaged)app.setPath('userData',process.env.OPEN_REMOTE_DATA_DIR);
app.setName('Open Remote');
const locked=app.requestSingleInstanceLock();
if(!locked){app.quit();}else{void start();}
let window:BrowserWindow|null=null;
let tray:Tray|null=null;
let controller:Controller;
let quitting=false;
let cleanupComplete=false;
let timer:ReturnType<typeof setInterval>|null=null;
let busy:Promise<unknown>=Promise.resolve();
const notified=new Set<string>();
const devUrl=!app.isPackaged&&process.env.OPEN_REMOTE_DEV_URL==='http://127.0.0.1:5173'?process.env.OPEN_REMOTE_DEV_URL:null;
const page=join(__dirname,'renderer','index.html');

function show(){window?.show();window?.focus();}
function trusted(event:IpcMainInvokeEvent) {
  if(!window||event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame)throw new Error('IPC source denied');
  const current=new URL(event.senderFrame.url);
  if(devUrl?current.origin!==devUrl:current.href.split('#')[0]!==pathToFileURL(page).href)throw new Error('IPC origin denied');
}
function handle(name:string,operation:(...args:any[])=>unknown) {
  ipcMain.handle(`open-remote:${name}`,(event,...args)=>{
    trusted(event);
    if(quitting)throw new Error('程序正在退出，请稍后重新打开。');
    if(name==='state')return controller.snapshot();
    const task=busy.then(()=>operation(...args));
    busy=task.catch(()=>{});
    return task;
  });
}
function id(value:unknown):string {
  if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(value))throw new Error('资源标识无效');
  return value;
}
async function start() {
  await app.whenReady();
  app.on('second-instance',show);
  const store=new SecureStore(join(app.getPath('userData'),'state.bin'),{
    isEncryptionAvailable:()=>safeStorage.isEncryptionAvailable()&&(process.platform!=='linux'||safeStorage.getSelectedStorageBackend()!=='basic_text'),
    encryptString:value=>safeStorage.encryptString(value),decryptString:value=>safeStorage.decryptString(value),
  });
  controller=new Controller({store,inspect,execute,launch:(file,args)=>{
    const child=spawn(file,args,{shell:false,windowsHide:true,stdio:'ignore'});
    let exitHandler:((code:number|null,error?:Error)=>void)|null=null;
    child.once('error',error=>exitHandler?.(null,error));
    child.once('exit',code=>exitHandler?.(code));
    return {terminate:()=>{child.kill();},onExit:callback=>{exitHandler=callback;}};
  }});
  try{await controller.initialize();}
  catch(error){dialog.showErrorBox('Open Remote 无法启动',error instanceof Error?error.message:'本机配置读取失败');app.quit();return;}
  window=new BrowserWindow({width:1220,height:840,minWidth:980,minHeight:680,show:false,title:'Open Remote',backgroundColor:'#f5f4ef',
    autoHideMenuBar:true,webPreferences:{preload:join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',(event,url)=>{
    if(devUrl?new URL(url).origin!==devUrl:url.split('#')[0]!==pathToFileURL(page).href)event.preventDefault();
  });
  window.webContents.on('will-attach-webview',event=>event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  window.webContents.session.setPermissionCheckHandler(()=>false);
  window.webContents.session.webRequest.onHeadersReceived((details,callback)=>callback({responseHeaders:{...details.responseHeaders,
    'Content-Security-Policy':[devUrl?"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:5173; object-src 'none'; base-uri 'none'":"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'"],
  }}));
  window.on('close',event=>{if(!quitting){event.preventDefault();window?.hide();}});
  window.once('ready-to-show',show);
  Menu.setApplicationMenu(null);
  const pixels=Buffer.alloc(16*16*4);
  for(let y=2;y<14;y++)for(let x=2;x<14;x++)if(x<5||x>10||y<5||y>10){
    const offset=(y*16+x)*4;pixels[offset]=132;pixels[offset+1]=170;pixels[offset+2]=23;pixels[offset+3]=255;
  }
  const icon=nativeImage.createFromBitmap(pixels,{width:16,height:16});
  tray=new Tray(icon);
  tray.setToolTip('Open Remote · 双击打开控制台');
  tray.setContextMenu(Menu.buildFromTemplate([{label:'打开 Open Remote',click:show},{type:'separator'},{label:'退出并停止本程序串流',click:()=>{quitting=true;app.quit();}}]));
  tray.on('double-click',show);
  handle('state',()=>controller.snapshot());
  handle('saveConfig',async(config:LocalConfig)=>{
    const startupChanged=controller.snapshot().config.startAtLogin!==config.startAtLogin;
    const result=await controller.saveConfig(config);
    if(process.platform==='win32'&&startupChanged)app.setLoginItemSettings({openAtLogin:result.config.startAtLogin,path:process.execPath,args:app.isPackaged?[]:[app.getAppPath()]});
    return result;
  });
  handle('authenticate',(input)=>controller.authenticate(input));
  handle('logout',()=>controller.logout());handle('enroll',()=>controller.enroll());
  handle('share',value=>controller.share(id(value)));handle('claim',code=>controller.claim(code));
  handle('revoke',value=>controller.revoke(id(value)));handle('remove',value=>controller.remove(id(value)));
  handle('request',value=>controller.request(id(value)));handle('decide',(value,approve)=>controller.decide(id(value),approve));
  handle('pair',value=>controller.pair(id(value)));handle('listApps',value=>controller.listApps(id(value)));
  handle('stream',value=>controller.stream(id(value)));handle('stop',()=>controller.stop());
  handle('diagnose',()=>controller.diagnose());handle('audit',()=>controller.audit());
  handle('chooseComponent',async(value:ComponentStatus['id'])=>{
    if(!['moonlight','sunshine','easytier','tailscale'].includes(value))throw new Error('组件无效');
    const result=await dialog.showOpenDialog(window!,{title:'选择已安装组件',properties:['openFile'],filters:[{name:'Windows executable',extensions:['exe']}]});
    if(result.canceled)return controller.snapshot();
    checkExecutable(value,result.filePaths[0]);
    return controller.setComponent(value,result.filePaths[0]);
  });
  handle('openHostSettings',()=>shell.openExternal('https://localhost:47990'));
  handle('openProject',()=>shell.openExternal('https://github.com/Curry1112/open-remote'));
  if(devUrl)await window.loadURL(devUrl);else await window.loadFile(page);
  timer=setInterval(()=>{
    if(quitting)return;
    const task=busy.then(async()=>{
      const state=await controller.refresh();
      for(const request of state.incoming)if(!notified.has(request.id)){
        notified.add(request.id);
        if(Notification.isSupported()){
          const notification=new Notification({title:'新的远程连接请求',body:`${request.requesterName} 请求连接 ${request.deviceName}。打开控制台批准或拒绝。`});
          notification.on('click',show);notification.show();
        }
      }
    });
    busy=task.catch(()=>{});
  },3000);
  app.on('before-quit',event=>{
    if(cleanupComplete)return;
    event.preventDefault();
    if(quitting&&timer===null)return;
    quitting=true;
    if(timer)clearInterval(timer);timer=null;
    void busy.then(()=>controller.stop()).finally(()=>{tray?.destroy();cleanupComplete=true;app.quit();});
  });
}
