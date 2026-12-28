import {app,BrowserWindow,clipboard,dialog,ipcMain,Menu,nativeImage,Notification,safeStorage,shell,Tray} from 'electron';
import type {IpcMainInvokeEvent} from 'electron';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {SecureStore} from '../../../packages/core/src/secure-store.ts';
import {matchesEndpoint,type ComponentStatus,type LocalConfig,type LocalState} from '@open-remote/core';
import {Controller} from './controller.ts';
import {inspect,execute,checkExecutable} from './components.ts';
import {FileEngine} from './file-engine.ts';
import {NetworkEngine,NetworkEngineError,parseNetworkBrokerLocation} from './network-engine.ts';
import {verifyBundledMoonlight} from './bundled-media.ts';
import {verifyBundledHost} from './bundled-host.ts';
import {installBundledHost,installedHostPath,uninstallBundledHost} from './host-engine.ts';

declare const __OPEN_REMOTE_MEDIA_MANIFEST_SHA256__:string;
declare const __OPEN_REMOTE_HOST_MANIFEST_SHA256__:string;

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
let pendingOperations=0;
let modalActive=false;
let refreshTask:Promise<void>|null=null;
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
    if(name==='joinNetwork'||name==='leaveNetwork') {
      if(args.length)throw new Error('网络操作不接受参数。');
      if(name==='leaveNetwork')return operation();
    }
    pendingOperations++;
    const task=busy.then(()=>operation(...args)).finally(()=>{pendingOperations--;});
    busy=task.catch(()=>{});
    return task;
  });
}
async function duringDialog<T>(operation:()=>Promise<T>):Promise<T> {
  // Keep heartbeats alive during native dialogs while other IPC operations remain queued.
  modalActive=true;
  try {return await operation();}
  finally {modalActive=false;await refreshTask;}
}
function id(value:unknown):string {
  if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(value))throw new Error('资源标识无效');
  return value;
}
function recipientName(state:LocalState,sessionId:string):string {
  const session=state.sessions.find(item=>item.id===sessionId&&item.status==='approved');
  if(!state.connected||!state.user||!session)throw new Error('请先登录并等待会话批准。');
  const device=state.devices.find(item=>matchesEndpoint(session,item));
  if(!device)throw new Error('被控设备离线或会话地址已失效。');
  if(device.id===state.deviceId)return session.requesterName;
  if(session.requesterId!==state.user.id)throw new Error('仅允许本机会话参与方发送。');
  return device.name;
}
async function start() {
  await app.whenReady();
  let bundledMoonlightPath:string|undefined,mediaWarning:string|undefined;
  try {
    const root=join(app.isPackaged?process.resourcesPath:app.getAppPath(),'engines','media');
    const trustedDigest=typeof __OPEN_REMOTE_MEDIA_MANIFEST_SHA256__==='string'?__OPEN_REMOTE_MEDIA_MANIFEST_SHA256__:'';
    bundledMoonlightPath=(await verifyBundledMoonlight(root,trustedDigest)).executablePath;
  } catch(error) {
    mediaWarning=`随包 Moonlight 校验失败，已回退到外部组件：${error instanceof Error?error.message:'资源无效'}`;
  }
  const programFiles=process.env.ProgramFiles??'C:\\Program Files';
  const hostRoot=join(app.isPackaged?process.resourcesPath:app.getAppPath(),'engines','host');
  const hostDigest=typeof __OPEN_REMOTE_HOST_MANIFEST_SHA256__==='string'?__OPEN_REMOTE_HOST_MANIFEST_SHA256__:'';
  const inspectComponents=async(config:LocalConfig)=>{
    let installerPath:string|undefined,hostWarning:string|undefined;
    try {
      installerPath=(await verifyBundledHost(hostRoot,hostDigest)).installerPath;
    } catch(error) {
      hostWarning=`随包 Apollo 主机安装器校验失败：${error instanceof Error?error.message:'资源无效'}`;
    }
    let blockedReason:string|undefined;
    const path=await installedHostPath(programFiles).catch(()=>{
      blockedReason='无法安全读取内置主机目录，请检查权限或链接路径。';
    });
    const result=await inspect(config,{bundledMoonlightPath,bundledMoonlightWarning:mediaWarning,
      bundledHostPath:path||undefined,bundledHostInstallerPath:installerPath,bundledHostWarning:hostWarning});
    if(blockedReason&&result.host)result.host.blockedReason=blockedReason;
    return result;
  };
  app.on('second-instance',show);
  const store=new SecureStore(join(app.getPath('userData'),'state.bin'),{
    isEncryptionAvailable:()=>safeStorage.isEncryptionAvailable()&&(process.platform!=='linux'||safeStorage.getSelectedStorageBackend()!=='basic_text'),
    encryptString:value=>safeStorage.encryptString(value),decryptString:value=>safeStorage.decryptString(value),
  });
  const fileEngine=new FileEngine(join(app.isPackaged?process.resourcesPath:app.getAppPath(),'engines',`open-remote-transfer${process.platform==='win32'?'.exe':''}`));
  const networkEngine=new NetworkEngine(async()=>{
    if(process.platform!=='win32'||process.arch!=='x64')throw new NetworkEngineError('deployment-unavailable');
    const locator=join(app.isPackaged?process.resourcesPath:app.getAppPath(),'engines','open-remote-network-helper.exe');
    return parseNetworkBrokerLocation(await execute(locator,['locate-v1']));
  });
  controller=new Controller({store,userDataRoot:app.getPath('userData'),inspect:inspectComponents,execute,files:fileEngine,network:networkEngine,
    host:{
      install:async()=>{
        const {installerPath}=await verifyBundledHost(hostRoot,hostDigest);
        await installBundledHost(installerPath,programFiles,execute);
      },
      uninstall:()=>uninstallBundledHost(programFiles,execute),
    },
    launch:(file,args,options)=>{
    const child=spawn(file,args,{shell:false,windowsHide:true,stdio:'ignore',...(options?.cwd?{cwd:options.cwd}:{})});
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
  handle('joinNetwork',()=>controller.joinNetwork());handle('leaveNetwork',()=>controller.leaveNetwork());
  handle('installHost',()=>controller.installHost());handle('uninstallHost',()=>controller.uninstallHost());
  handle('share',value=>controller.share(id(value)));handle('claim',code=>controller.claim(code));
  handle('revoke',value=>controller.revoke(id(value)));handle('remove',value=>controller.remove(id(value)));
  handle('revokeUser',(device,user)=>controller.revokeUser(id(device),id(user)));
  handle('request',value=>controller.request(id(value)));handle('decide',(value,approve)=>controller.decide(id(value),approve));
  handle('end',value=>controller.end(id(value)));
  handle('pair',value=>controller.pair(id(value)));handle('listApps',value=>controller.listApps(id(value)));
  handle('stream',(value,mobile)=>controller.stream(id(value),mobile));handle('stop',()=>controller.stop());
  handle('sendClipboard',async(value)=>{
    const sessionId=id(value),state=await controller.refresh();
    const target=recipientName(state,sessionId);
    const result=await duringDialog(()=>dialog.showMessageBox(window!,{type:'question',title:'发送剪贴板文本',message:`将当前剪贴板文本发送给「${target}」？`,
      detail:'确认后读取当前文本，最多 16 KiB，2 分钟内有效。文本经控制服务转发，服务运营者有能力读取内容。',buttons:['取消','发送文本'],defaultId:0,cancelId:0,noLink:true}));
    if(result.response!==1)return controller.snapshot();
    return controller.sendClipboard(sessionId,()=>clipboard.readText());
  });
  handle('receiveClipboard',async(value)=>{
    const messageId=id(value),state=await controller.refresh();
    const message=state.clipboard.find(item=>item.id===messageId);
    if(!message)throw new Error('剪贴板消息已失效或不在本机收件箱。');
    const result=await duringDialog(()=>dialog.showMessageBox(window!,{type:'question',title:'接收剪贴板文本',message:`用「${message.senderName}」发送的文本替换本机剪贴板？`,
      detail:`文本大小 ${message.byteLength} 字节。接收后消息立即删除；本机剪贴板原有内容将被替换。`,buttons:['取消','接收文本'],defaultId:0,cancelId:0,noLink:true}));
    if(result.response!==1)return controller.snapshot();
    const text=await controller.takeClipboard(messageId);
    try {await clipboard.writeText(text);}catch {throw new Error('文本已取出，但无法写入系统剪贴板。请让对方重新发送。');}
    return controller.refresh();
  });
  handle('dismissClipboard',value=>controller.dismissClipboard(id(value)));
  handle('sendFile',async value=>{
    const sessionId=id(value),state=await controller.refresh();
    const target=recipientName(state,sessionId);
    if(!state.filesAvailable)throw new Error('请先启用文件服务。');
    if(state.fileTask)throw new Error('请先完成或取消当前文件传输。');
    const result=await duringDialog(()=>dialog.showOpenDialog(window!,{title:`选择发送给「${target}」的文件`,buttonLabel:'发送文件',properties:['openFile']}));
    if(result.canceled)return controller.snapshot();
    if(result.filePaths.length!==1)throw new Error('每次请选择一个普通文件。');
    return controller.sendFile(sessionId,result.filePaths[0]);
  });
  handle('receiveFile',async value=>{
    const transferId=id(value),state=await controller.refresh();
    const transfer=state.files.find(item=>item.id===transferId&&item.direction==='receive'&&item.status==='offered');
    if(!state.connected||!state.user||!transfer||state.fileTask)throw new Error('文件任务已失效，或当前仍有文件传输。');
    const confirmation=await duringDialog(()=>dialog.showMessageBox(window!,{type:'question',title:'接收文件',message:`接收「${transfer.senderName}」发送的「${transfer.name}」？`,
      detail:`文件大小 ${transfer.size.toLocaleString()} 字节。接下来选择保存目录；校验后保存，不覆盖已有同名文件，不自动打开。管理服务可获得传输代码。`,
      buttons:['取消','选择接收目录'],defaultId:0,cancelId:0,noLink:true}));
    if(confirmation.response!==1)return controller.snapshot();
    const result=await duringDialog(()=>dialog.showOpenDialog(window!,{title:'选择文件保存目录',buttonLabel:'接收至此目录',properties:['openDirectory']}));
    if(result.canceled)return controller.snapshot();
    if(result.filePaths.length!==1)throw new Error('请选择一个保存目录。');
    return controller.receiveFile(transferId,result.filePaths[0]);
  });
  handle('declineFile',value=>controller.declineFile(id(value)));
  handle('cancelFile',value=>controller.cancelFile(id(value)));
  handle('diagnose',()=>controller.diagnose());handle('audit',()=>controller.audit());
  handle('chooseComponent',async(value:ComponentStatus['id'])=>{
    if(!['moonlight','sunshine','easytier','tailscale'].includes(value))throw new Error('组件无效');
    const result=await duringDialog(()=>dialog.showOpenDialog(window!,{title:'选择已安装组件',properties:['openFile'],filters:[{name:'Windows executable',extensions:['exe']}]}));
    if(result.canceled)return controller.snapshot();
    checkExecutable(value,result.filePaths[0]);
    return controller.setComponent(value,result.filePaths[0]);
  });
  handle('openHostSettings',()=>shell.openExternal('https://localhost:47990'));
  handle('openProject',()=>shell.openExternal('https://github.com/Curry1112/open-remote'));
  if(devUrl)await window.loadURL(devUrl);else await window.loadFile(page);
  timer=setInterval(()=>{
    if(quitting||refreshTask||(pendingOperations>0&&!modalActive))return;
    const task=(async()=>{
      const state=await controller.refresh();
      for(const request of state.incoming)if(!notified.has(request.id)){
        notified.add(request.id);
        if(Notification.isSupported()){
          const notification=new Notification({title:'新的远程连接请求',body:`${request.requesterName} 请求连接 ${request.deviceName}。打开控制台批准或拒绝。`});
          notification.on('click',show);notification.show();
        }
      }
    })();
    refreshTask=task.catch(()=>{}).finally(()=>{refreshTask=null;});
    busy=Promise.all([busy,refreshTask]).then(()=>{});
  },3000);
  app.on('before-quit',event=>{
    if(cleanupComplete)return;
    event.preventDefault();
    if(quitting&&timer===null)return;
    quitting=true;
    if(timer)clearInterval(timer);timer=null;
    const leaving=controller.leaveNetwork();
    void Promise.all([busy,leaving]).then(()=>controller.shutdown()).finally(()=>{tray?.destroy();cleanupComplete=true;app.quit();});
  });
}
