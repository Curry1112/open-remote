import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join,dirname,isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron as electron,expect} from '@playwright/test';
import electronPath from 'electron';
import {createApp} from '../apps/server/src/index.ts';
import {FileEngine} from '../apps/desktop/src/file-engine.ts';
import {startFileRelay} from './file-test-relay.ts';

if(process.platform!=='win32')throw new Error('This smoke check requires Windows safeStorage.');
const cli=process.argv.slice(2);
assert.ok(cli.length===0||(cli.length===2&&cli[0]==='--installed'&&isAbsolute(cli[1])),'Usage: smoke-desktop.ts [--installed <absolute exe>]');
const installed=cli[1];
if(installed&&!(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted'&&process.env.RUNNER_OS==='Windows'))throw new Error('Installed app checks require a disposable GitHub-hosted Windows runner.');
const output=resolve('local',`smoke-${Date.now()}`);
const overrideData=join(output,'user-data');
let userData=installed?join(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath('ApplicationData')"],{encoding:'utf8',windowsHide:true,timeout:10_000}).trim(),'Open Remote'):overrideData;
if(installed)assert.equal(existsSync(userData),false,'Installed smoke requires an absent default Open Remote data directory.');
await mkdir(output,{recursive:true});
const inviteCode=randomBytes(24).toString('hex');
const password=randomBytes(24).toString('hex');
const fileEnginePath=installed?join(dirname(installed),'resources','engines','open-remote-transfer.exe'):resolve('apps/desktop/engines/open-remote-transfer.exe');
const fileRelay=await startFileRelay(fileEnginePath);
let clockOffset=0;
const server=await createApp({databasePath:':memory:',inviteCode,now:()=>Date.now()+clockOffset,fileRelay:{address:fileRelay.address,password:fileRelay.password}});
let holdSave=false;
let clipboardPolls=0;
const saveEntered=Promise.withResolvers<void>();
const releaseSave=Promise.withResolvers<void>();
server.addHook('onRequest',async request=>{if(request.method==='GET'&&request.url==='/v1/clipboard')clipboardPolls++;});
server.addHook('preHandler',async request=>{
  if(holdSave&&request.method==='PATCH'){saveEntered.resolve();await releaseSave.promise;}
});
const serverUrl=await server.listen({host:'127.0.0.1',port:0});
const env:Record<string,string>={...Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined)),OPEN_REMOTE_DATA_DIR:overrideData};
delete env.ELECTRON_RUN_AS_NODE;
delete env.OPEN_REMOTE_DEV_URL;
const launchOptions={executablePath:installed??String(electronPath),args:installed?[]:[resolve('apps/desktop')],env,timeout:45_000};
let application:Awaited<ReturnType<typeof electron.launch>>|undefined;
const errors:string[]=[];
const checks:string[]=[];
async function restoreClipboard() {
  if(!application)return;
  await application.evaluate(async({clipboard,dialog})=>{
    const saved=(globalThis as any).__clipboardSmoke;
    if(!saved)return;
    saved.hold?.resolve();
    dialog.showMessageBox=saved.showMessageBox;
    // Do not replace something the user copied while this check was running.
    if(saved.ownedTexts.includes(await clipboard.readText())) {
      if(saved.items.length)await clipboard.write(saved.items);else clipboard.clear();
    }
    delete (globalThis as any).__clipboardSmoke;
  });
}
try {
  application=await electron.launch(launchOptions);
  const runtime=await application.evaluate(({app})=>({packaged:app.isPackaged,executable:process.execPath,resources:process.resourcesPath,userData:app.getPath('userData')}));
  assert.equal(runtime.userData,userData);
  userData=runtime.userData;
  if(installed) {
    assert.equal(runtime.packaged,true);
    assert.equal(runtime.executable.toLowerCase(),installed.toLowerCase());
    assert.equal(runtime.resources.toLowerCase(),join(dirname(installed),'resources').toLowerCase());
    assert.equal(existsSync(join(userData,'state.bin')),false,'Installed smoke must start without saved state.');
    assert.equal(existsSync(overrideData),false,'Packaged app must ignore the development data-directory override.');
    checks.push('installed executable uses packaged resources and default clean userData, ignoring the development override');
  }
  const page=await application.firstWindow();
  page.on('pageerror',error=>errors.push(error.message));
  await page.getByRole('heading',{name:'登录控制服务',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>typeof (window as any).require),'undefined');
  checks.push('production renderer loaded with Node unavailable');
  assert.deepEqual(await page.evaluate(()=>['sendClipboard','receiveClipboard','dismissClipboard'].map(key=>typeof (window.openRemote as any)[key])),['function','function','function']);
  assert.equal(await page.evaluate(()=>Object.keys(window.openRemote).some(key=>/^(read|write)(Text|Clipboard)$/.test(key))),false);
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.getByLabel('控制服务地址',{exact:true}).fill(serverUrl);
  await page.getByLabel('本机设备名称',{exact:true}).fill('Smoke Host');
  await page.getByLabel('连接网络',{exact:true}).selectOption('manual');
  await page.getByLabel('本机连接地址',{exact:true}).fill('10.42.0.1');
  assert.equal(await page.locator('#bitrate').inputValue(),'20');
  await page.getByRole('button',{name:'保存设置',exact:true}).click();
  await page.getByText('设置已保存。后续连接将使用这些参数。',{exact:true}).waitFor();
  checks.push('default 20 Mbps settings saved through real IPC');
  await page.getByRole('button',{name:'设备',exact:true}).click();
  await page.getByRole('button',{name:'注册',exact:true}).click();
  await page.getByLabel('用户名',{exact:true}).fill('smoke-host');
  await page.getByLabel('密码',{exact:true}).fill(password);
  await page.getByLabel('邀请码',{exact:true}).fill(inviteCode);
  await page.getByRole('button',{name:'使用邀请码注册',exact:true}).click();
  await page.getByRole('button',{name:'退出',exact:true}).waitFor();
  await page.getByRole('button',{name:'登记本机',exact:true}).click();
  await page.getByRole('heading',{name:'Smoke Host',exact:true}).waitFor();
  const state=await page.evaluate(()=>window.openRemote.state());
  assert.ok(state.deviceId);
  assert.equal(state.diagnostics.components.find(component=>component.id==='moonlight')?.source,'bundled');
  await page.getByRole('button',{name:'组件诊断',exact:true}).click();
  await expect(page.getByText('随包客户端',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'设备',exact:true}).click();
  checks.push('packaged UI reports the verified bundled Moonlight control client without launching it');
  assert.equal(state.config.profile.bitrate,20);
  checks.push('real UI registration and device enrollment');
  const request=async(path:string,method:string,body:unknown,token?:string)=>{
    const result=await fetch(`${serverUrl}/v1${path}`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});
    assert.ok(result.ok,`${method} ${path}: ${result.status}`);
    return result.json() as Promise<any>;
  };
  const guest=await request('/auth/register','POST',{username:'smoke-guest',password,inviteCode});
  const shareDevice=page.getByRole('button',{name:'分享设备',exact:true});
  const shareResult=page.locator('.share-result');
  await shareDevice.click();
  const code=await shareResult.locator('code').innerText();
  await shareResult.getByRole('button',{name:'收起',exact:true}).click();
  await expect(shareResult).toHaveCount(0);
  await request('/devices/claim','POST',{code},guest.token);
  const {session}=await request('/sessions','POST',{deviceId:state.deviceId},guest.token);
  await page.getByRole('button',{name:'批准',exact:true}).waitFor({timeout:20_000});
  await page.getByRole('button',{name:'批准',exact:true}).click();
  await expect.poll(()=>page.evaluate(async()=>(await window.openRemote.state()).incoming.length)).toBe(0);
  const sessions=await fetch(`${serverUrl}/v1/sessions`,{headers:{Authorization:`Bearer ${guest.token}`}}).then(r=>r.json()) as any;
  assert.equal(sessions.sessions.find((s:any)=>s.id===session.id)?.status,'approved');
  checks.push('real share claim, incoming heartbeat, UI approval reflected by server');
  const other=await request('/auth/register','POST',{username:'smoke-other',password,inviteCode});
  const secondShare=await page.evaluate(id=>window.openRemote.share(id),state.deviceId);
  await request('/devices/claim','POST',{code:secondShare.code},other.token);
  const {session:second}=await request('/sessions','POST',{deviceId:state.deviceId},other.token);
  await page.getByRole('button',{name:'批准',exact:true}).click({timeout:20_000});
  const inbound=page.getByRole('region',{name:'本机已批准的会话'});
  const clipboardRecipient=page.getByLabel('剪贴板接收方',{exact:true});
  const fileRecipient=page.getByLabel('文件接收方',{exact:true});
  const send=page.getByRole('button',{name:'发送当前文本',exact:true});
  const sendFile=page.getByRole('button',{name:'选择并发送文件',exact:true});
  await clipboardRecipient.selectOption(second.id);
  await fileRecipient.selectOption(session.id);
  await expect(clipboardRecipient).toHaveValue(second.id);
  await fileRecipient.selectOption(second.id);
  await inbound.getByRole('button',{name:'结束会话 · smoke-other',exact:true}).click();
  await expect(inbound.getByRole('button')).toHaveCount(1);
  await expect(clipboardRecipient).toHaveValue('');
  await expect(fileRecipient).toHaveValue('');
  await expect(send).toBeDisabled();
  await expect(sendFile).toBeDisabled();
  checks.push('ending a selected session clears both recipients without redirecting either send to the remaining guest');
  await shareDevice.click();
  const unclaimed=await shareResult.locator('code').innerText();
  const revokeOther=page.getByRole('button',{name:'撤销共享 · smoke-other',exact:true});
  page.once('dialog',dialog=>void dialog.dismiss());
  await revokeOther.click();
  await expect(revokeOther).toBeVisible();
  assert.ok(await shareResult.locator('code').innerText()===unclaimed,'Cancel must preserve the pending share code');
  page.once('dialog',dialog=>void dialog.accept());
  await revokeOther.click();
  await expect(revokeOther).toHaveCount(0);
  await expect(shareResult).toHaveCount(0);
  const reclaim=await fetch(`${serverUrl}/v1/devices/claim`,{method:'POST',headers:{Authorization:`Bearer ${other.token}`,'Content-Type':'application/json'},body:JSON.stringify({code:unclaimed})});
  assert.equal(reclaim.status,404);
  await expect(page.getByRole('button',{name:'撤销共享 · smoke-guest',exact:true})).toBeVisible();
  await expect(inbound.getByRole('button',{name:'结束会话 · smoke-guest',exact:true})).toBeVisible();
  const remaining=await fetch(`${serverUrl}/v1/devices`,{headers:{Authorization:`Bearer ${other.token}`}});
  assert.equal(remaining.status,200);
  assert.deepEqual((await remaining.json()).devices,[]);
  checks.push('cancel keeps the share code and access, confirmed revocation clears the code and leaves the other guest approved');
  const sentText='Open Remote host clipboard · 中文\nsecond line';
  const receivedText='Open Remote guest clipboard · 接收';
  await application.evaluate(async({clipboard,ClipboardItem,dialog},ownedTexts)=>{
    const backup={async copy(items:Electron.ClipboardItem[]){return Promise.all(items.filter(item=>item.types.length>0).map(async item=>new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type=>[type,await item.getType(type)]))))));}};
    if((await backup.copy([{types:[],async getType(){throw new Error('Empty clipboard has no data');}}])).length!==0)throw new Error('Empty clipboard items must not be copied');
    const items=await backup.copy(await clipboard.read());
    const saved={items,showMessageBox:dialog.showMessageBox,ownedTexts,responses:[] as number[],prompts:[] as any[],hold:null as ReturnType<typeof Promise.withResolvers<void>>|null,waiting:null as ReturnType<typeof Promise.withResolvers<void>>|null};
    (globalThis as any).__clipboardSmoke=saved;
    dialog.showMessageBox=(async(...args:any[])=>{
      const options=args.at(-1);
      saved.prompts.push({title:options.title,message:options.message,defaultId:options.defaultId,cancelId:options.cancelId});
      const response=saved.responses.shift();
      if(response===undefined)throw new Error('Unexpected native confirmation');
      if(saved.hold){saved.waiting!.resolve();await saved.hold.promise;saved.hold=null;}
      return {response,checkboxChecked:false};
    }) as typeof dialog.showMessageBox;
    await clipboard.writeText(ownedTexts[0]);
    const actual=await clipboard.readText();
    if(actual!==ownedTexts[0])throw new Error(`Smoke clipboard mismatch: ${JSON.stringify({empty:actual==='',lfEquivalent:actual.replace(/\r\n/g,'\n')===ownedTexts[0]})}`);
  },[sentText,receivedText]);
  try {
    await clipboardRecipient.selectOption(session.id);
    await expect(sendFile).toBeDisabled();
    await send.evaluate(button=>button.addEventListener('click',()=>{
      void navigator.clipboard.readText().then(()=>{(window as any).__clipboardReadAllowed=true;},()=>{(window as any).__clipboardReadAllowed=false;});
    },{once:true}));
    await application.evaluate(()=>{(globalThis as any).__clipboardSmoke.responses.push(0);});
    await send.click();
    await page.waitForFunction(()=>!document.querySelector('.operation-note'));
    await page.waitForFunction(()=>(window as any).__clipboardReadAllowed!==undefined);
    assert.equal(await page.evaluate(()=>(window as any).__clipboardReadAllowed),false);
    await page.evaluate(()=>{delete (window as any).__clipboardReadAllowed;});
    assert.deepEqual((await request('/clipboard','GET',undefined,guest.token)).messages,[]);
    assert.equal(await application.evaluate(({clipboard},text)=>clipboard.readText().then(value=>value===text),sentText),true,'Smoke clipboard changed before confirmed send');
    await application.evaluate(()=>{(globalThis as any).__clipboardSmoke.responses.push(1);});
    await send.click();
    await page.waitForFunction(()=>!document.querySelector('.operation-note'));
    const {messages}=await request('/clipboard','GET',undefined,guest.token);
    assert.equal(messages.length,1);
    assert.equal(messages[0].from,'host');
    assert.equal((await request(`/clipboard/${messages[0].id}/take`,'POST',{},guest.token)).text,sentText);
    const {message}=await request(`/sessions/${session.id}/clipboard`,'POST',{text:receivedText},guest.token);
    await page.getByRole('button',{name:'接收文本',exact:true}).waitFor({timeout:20_000});
    assert.equal(JSON.stringify(await page.evaluate(()=>window.openRemote.state())).includes(receivedText),false);
    assert.equal((await page.locator('body').innerText()).includes(receivedText),false);
    const forbidden=await fetch(`${serverUrl}/v1/clipboard/${message.id}/take`,{method:'POST',headers:{Authorization:`Bearer ${guest.token}`,'Content-Type':'application/json'},body:'{}'});
    assert.equal(forbidden.status,404);
    await application.evaluate(()=>{(globalThis as any).__clipboardSmoke.responses.push(0);});
    await page.getByRole('button',{name:'接收文本',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.operation-note'));
    assert.equal(await application.evaluate(({clipboard})=>clipboard.readText()),sentText);
    assert.equal((await page.evaluate(()=>window.openRemote.state())).clipboard.length,1);
    await application.evaluate(()=>{(globalThis as any).__clipboardSmoke.responses.push(1);});
    await page.getByRole('button',{name:'接收文本',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.operation-note'));
    assert.equal(await application.evaluate(({clipboard})=>clipboard.readText()),receivedText);
    assert.equal((await page.evaluate(()=>window.openRemote.state())).clipboard.length,0);
    checks.push('native confirmation branches gate real OS clipboard send/receive; cancel preserves clipboard and message');
    await request(`/sessions/${session.id}/clipboard`,'POST',{text:receivedText},guest.token);
    await page.getByRole('button',{name:'丢弃文本',exact:true}).waitFor({timeout:20_000});
    await page.getByRole('button',{name:'丢弃文本',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.operation-note'));
    assert.equal((await page.evaluate(()=>window.openRemote.state())).clipboard.length,0);
    const encryptedClipboard=await readFile(join(userData,'state.bin'));
    assert.equal(await application.evaluate(({safeStorage},{bytes,values})=>values.some(value=>safeStorage.decryptString(Buffer.from(bytes)).includes(value)),{bytes:Array.from(encryptedClipboard),values:[sentText,receivedText]}),false);
    const confirmations=await application.evaluate(()=>{const saved=(globalThis as any).__clipboardSmoke;return {prompts:saved.prompts,remaining:saved.responses.length};});
    assert.equal(confirmations.prompts.length,4);
    assert.ok(confirmations.prompts.slice(0,2).every((prompt:any)=>prompt.message.includes('「smoke-guest」')));
    assert.equal(confirmations.remaining,0);
    assert.ok(confirmations.prompts.every((prompt:any)=>prompt.defaultId===0&&prompt.cancelId===0));
    checks.push('clipboard IPC exposes IDs/metadata only; browser clipboard read denied; sender cannot take; dismiss consumes; plaintext absent from renderer and persisted state');
    await application.evaluate(()=>{
      const saved=(globalThis as any).__clipboardSmoke;
      saved.hold=Promise.withResolvers<void>();saved.waiting=Promise.withResolvers<void>();saved.responses.push(0);
    });
    await send.click();
    await application.evaluate(()=>(globalThis as any).__clipboardSmoke.waiting.promise);
    clockOffset+=46_000;
    await delay(15_200);
    const {devices:whileConfirming}=await request('/devices','GET',undefined,guest.token);
    assert.equal(whileConfirming.find((device:any)=>device.id===state.deviceId)?.online,true,'A native confirmation must not stop host heartbeats');
    const pollsBefore=clipboardPolls;
    const drained=page.evaluate(()=>window.openRemote.dismissClipboard('not-in-local-inbox').then(()=>false,()=>true));
    await application.evaluate(()=>(globalThis as any).__clipboardSmoke.hold.resolve());
    assert.equal(await drained,true);
    await page.waitForFunction(()=>!document.querySelector('.operation-note'));
    assert.ok(clipboardPolls-pollsBefore<=4,`Native confirmation accumulated ${clipboardPolls-pollsBefore} clipboard polls`);
    assert.equal((await page.evaluate(()=>window.openRemote.state())).connected,true);
    checks.push('holding a native confirmation preserves host heartbeats and avoids queued refresh bursts');
  } finally {await restoreClipboard();}
  const fileSource=join(output,'file-source'),fileTarget=join(output,'file-target');
  await mkdir(fileSource);await mkdir(fileTarget);
  const sendBody=randomBytes(128*1024),receiveBody=randomBytes(256*1024);
  const sendPath=join(fileSource,'native-send.bin'),receivePath=join(fileSource,'native-receive.bin');
  await writeFile(sendPath,sendBody);await writeFile(receivePath,receiveBody);
  const fileEngine=new FileEngine(fileEnginePath);
  await application.evaluate(({dialog})=>{
    const saved={open:dialog.showOpenDialog,message:dialog.showMessageBox,paths:[] as (string|null)[],responses:[] as number[],titles:[] as string[]};
    (globalThis as any).__fileSmoke=saved;
    dialog.showOpenDialog=(async(...args:any[])=>{
      saved.titles.push(args.at(-1).title);
      const path=saved.paths.shift();if(path===undefined)throw new Error('Unexpected file picker');
      return {canceled:path===null,filePaths:path===null?[]:[path]};
    }) as typeof dialog.showOpenDialog;
    dialog.showMessageBox=(async()=>{
      const response=saved.responses.shift();if(response===undefined)throw new Error('Unexpected file confirmation');
      return {response,checkboxChecked:false};
    }) as typeof dialog.showMessageBox;
  });
  try {
    await fileRecipient.selectOption(session.id);
    await application.evaluate(()=>{(globalThis as any).__fileSmoke.paths.push(null);});
    await sendFile.click();await page.waitForFunction(()=>!document.querySelector('.operation-note'));
    assert.deepEqual((await request('/files','GET',undefined,guest.token)).transfers,[]);
    await application.evaluate((_electron,path)=>{(globalThis as any).__fileSmoke.paths.push(path);},sendPath);
    await sendFile.click();
    let outgoing:any;
    for(let index=0;index<100&&!outgoing;index++) {
      outgoing=(await request('/files','GET',undefined,guest.token)).transfers.find((file:any)=>file.name==='native-send.bin');
      if(!outgoing)await delay(100);
    }
    assert.ok(outgoing,'Native send did not create an offer');
    assert.equal(outgoing.sessionId,session.id);
    assert.deepEqual(await application.evaluate(()=>(globalThis as any).__fileSmoke.titles),Array(2).fill('选择发送给「smoke-guest」的文件'));
    const receiveCredentials=await request(`/files/${outgoing.id}/accept`,'POST',{},guest.token);
    await fileEngine.receive(fileTarget,outgoing,receiveCredentials,new AbortController().signal,async()=>{});
    await request(`/files/${outgoing.id}/finish`,'POST',{},guest.token);
    await expect.poll(()=>page.evaluate(async()=>(await window.openRemote.state()).fileTask),{timeout:30_000}).toBe(null);
    assert.deepEqual(await readFile(join(fileTarget,'native-send.bin')),sendBody);
    checks.push('native source picker cancel creates no task; confirmed selection sends actual binary file through real helper and private relay');

    const prepared=await fileEngine.prepare(receivePath,new AbortController().signal);
    const sendAbort=new AbortController();
    let sending:Promise<void>|undefined;
    try {
      const {transfer}=await request(`/sessions/${session.id}/files`,'POST',{name:prepared.name,size:prepared.size,sha256:prepared.sha256},guest.token);
      const credentials=await request(`/files/${transfer.id}/start`,'POST',{},guest.token);
      sending=prepared.send(credentials,sendAbort.signal);
      void sending.catch(()=>{});
      const receiveButton=page.getByRole('button',{name:'接收文件',exact:true});
      await receiveButton.waitFor({timeout:20_000});
      await application.evaluate(()=>{(globalThis as any).__fileSmoke.responses.push(0);});
      await receiveButton.click();await page.waitForFunction(()=>!document.querySelector('.operation-note'));
      assert.equal((await request('/files','GET',undefined,guest.token)).transfers.find((file:any)=>file.id===transfer.id).status,'offered');
      await application.evaluate(()=>{const saved=(globalThis as any).__fileSmoke;saved.responses.push(1);saved.paths.push(null);});
      await receiveButton.click();await page.waitForFunction(()=>!document.querySelector('.operation-note'));
      assert.equal((await request('/files','GET',undefined,guest.token)).transfers.find((file:any)=>file.id===transfer.id).status,'offered');
      await application.evaluate((_electron,path)=>{const saved=(globalThis as any).__fileSmoke;saved.responses.push(1);saved.paths.push(path);},fileTarget);
      await receiveButton.click();
      await expect.poll(()=>page.evaluate(async()=>{
        const state=await window.openRemote.state();
        return !state.fileTask&&state.files.some(file=>file.name==='native-receive.bin'&&file.status==='completed');
      }),{timeout:30_000}).toBe(true);
      await sending;
      assert.deepEqual(await readFile(join(fileTarget,'native-receive.bin')),receiveBody);
      const snapshot=JSON.stringify(await page.evaluate(()=>window.openRemote.state()));
      for(const secret of [credentials.secret,fileRelay.password,fileSource,fileTarget])assert.equal(snapshot.includes(secret),false);
      const persisted=await readFile(join(userData,'state.bin'));
      assert.equal(await application.evaluate(({safeStorage},{bytes,secrets})=>secrets.some(value=>safeStorage.decryptString(Buffer.from(bytes)).includes(value)),
        {bytes:Array.from(persisted),secrets:[credentials.secret,fileRelay.password,fileSource,fileTarget]}),false);
      checks.push('native receive confirmation and directory cancel preserve offer; approval saves verified file without leaking paths or transport credentials into renderer or encrypted state');
    } finally {sendAbort.abort();await sending?.catch(()=>{});await prepared.dispose();}
  } finally {
    await application.evaluate(({dialog})=>{
      const saved=(globalThis as any).__fileSmoke;if(!saved)return;
      dialog.showOpenDialog=saved.open;dialog.showMessageBox=saved.message;delete (globalThis as any).__fileSmoke;
    });
  }
  await expect(page.getByRole('button',{name:'分享设备',exact:true})).toBeEnabled();
  const encrypted=await readFile(join(userData,'state.bin'));
  assert.equal(encrypted.includes(Buffer.from(password)),false);
  assert.equal(encrypted.includes(Buffer.from('smoke-host')),false);
  const protectedState=await application.evaluate(({safeStorage},bytes)=>{
    const content=JSON.parse(safeStorage.decryptString(Buffer.from(bytes)));
    return {encrypted:safeStorage.isEncryptionAvailable(),account:content.user?.username,token:typeof content.token==='string',deviceToken:typeof content.deviceToken==='string',bitrate:content.config.profile.bitrate};
  },Array.from(encrypted));
  assert.deepEqual(protectedState,{encrypted:true,account:'smoke-host',token:true,deviceToken:true,bitrate:20});
  checks.push('actual Windows safeStorage encrypts persisted account and device credentials');
  const fixtureExe=join(output,'Moonlight.exe');
  await writeFile(fixtureExe,'');
  const {device:remote,deviceToken}=await request('/devices','POST',{name:'Smoke Stream Target',address:'stream-target.invalid',network:'manual',platform:'win32'},guest.token);
  await request(`/devices/${remote.id}/heartbeat`,'POST',{},deviceToken);
  const remoteShare=await request(`/devices/${remote.id}/share`,'POST',{},guest.token);
  await page.getByLabel('设备分享码',{exact:true}).fill(remoteShare.code);
  await page.getByRole('button',{name:'添加设备',exact:true}).click();
  const remoteCard=page.locator('.device-card').filter({has:page.getByRole('heading',{name:/^Smoke Stream Target/})});
  const devices=page.getByRole('navigation',{name:'主导航'});
  await expect(devices.getByRole('button',{name:/Smoke Stream Target/,pressed:true})).toBeVisible();
  await devices.getByRole('button',{name:/Smoke Host/}).click();
  await expect(page.getByRole('heading',{name:'Smoke Host',exact:true})).toBeVisible();
  await expect(remoteCard).toHaveCount(0);
  await devices.getByRole('button',{name:/Smoke Stream Target/}).click();
  await expect(remoteCard).toBeVisible();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await remoteCard.getByRole('button',{name:'申请连接',exact:true}).click();
  await remoteCard.getByRole('button',{name:'取消申请',exact:true}).click();
  await expect(remoteCard.getByText('连接已结束',{exact:true})).toBeVisible();
  await remoteCard.getByRole('button',{name:'申请连接',exact:true}).click();
  await expect(remoteCard.getByRole('button',{name:'取消申请',exact:true})).toBeEnabled();
  const {requests}=await request(`/devices/${remote.id}/heartbeat`,'POST',{},deviceToken);
  assert.equal(requests.length,1);
  await request(`/devices/${remote.id}`,'PATCH',{name:'Smoke Stream Target renamed'},guest.token);
  await request(`/sessions/${requests[0].id}/decision`,'POST',{approve:true},deviceToken);
  // An inert executable and a test-only list IPC keep this UI check off the actual media/network path.
  await application.evaluate(({dialog,ipcMain},{path,deviceId})=>{
    const saved={open:dialog.showOpenDialog,deviceId,apps:['Desktop','Virtual Display',' 游戏, "测试" '],fail:false,fileTitle:''};
    (globalThis as any).__appSmoke=saved;
    dialog.showOpenDialog=async(...args:any[])=>{
      if(args.at(-1).title==='选择已安装组件')return {canceled:false,filePaths:[path]};
      saved.fileTitle=args.at(-1).title;
      return {canceled:true,filePaths:[]};
    };
    ipcMain.removeHandler('open-remote:listApps');
    ipcMain.handle('open-remote:listApps',(_event,id)=>{
      if(id!==saved.deviceId)throw new Error('Unexpected list target');
      if(saved.fail)throw new Error('受控应用列表读取失败');
      return saved.apps;
    });
  },{path:fixtureExe,deviceId:remote.id});
  try {
    await page.evaluate(()=>window.openRemote.chooseComponent('moonlight'));
    const list=remoteCard.getByRole('button',{name:'读取主机应用列表',exact:true});
    await list.waitFor({timeout:20_000});
    for(const recipient of [clipboardRecipient,fileRecipient]) {
      await expect(recipient).toHaveValue('');
      await expect(recipient.locator('option:not([value=""])')).toHaveText(['Smoke Stream Target renamed']);
      await recipient.selectOption(requests[0].id);
    }
    await sendFile.click();
    await expect.poll(()=>application!.evaluate(()=>(globalThis as any).__appSmoke.fileTitle)).toBe('选择发送给「Smoke Stream Target renamed」的文件');
    await devices.getByRole('button',{name:/Smoke Host/}).click();
    for(const recipient of [clipboardRecipient,fileRecipient]) {
      await expect(recipient).toHaveValue('');
      await expect(recipient.locator('option:not([value=""])')).toHaveText(['smoke-guest']);
    }
    await inbound.getByRole('button',{name:'结束会话 · smoke-guest',exact:true}).click();
    await expect(inbound).toHaveCount(0);
    assert.equal(await page.evaluate(async id=>(await window.openRemote.state()).sessions.find(s=>s.id===id)?.status,session.id),'ended');
    await devices.getByRole('button',{name:/Smoke Stream Target/}).click();
    await expect(send).toBeDisabled();
    await expect(sendFile).toBeDisabled();
    checks.push('device changes scope and reset both send controls even when switching back to an approved session');
    const virtualNote='本次列表包含 Virtual Display。选择该应用、保存后可开始虚拟显示串流；虚拟显示不保证物理屏熄灭。';
    const absentNote='本次列表未包含 Virtual Display。需要虚拟显示时，请在被控端检查 Apollo 与现有驱动后重新读取。';
    await list.click();
    await expect(remoteCard.getByText(virtualNote,{exact:true})).toBeVisible();
    const app=remoteCard.getByLabel('主机应用',{exact:true});
    for(const name of ['Virtual Display',' 游戏, "测试" ']) {
      await app.selectOption(name);
      await remoteCard.getByRole('button',{name:'保存应用选择',exact:true}).click();
      await expect.poll(()=>page.evaluate(async()=>(await window.openRemote.state()).config.profile.app)).toBe(name);
    }
    await remoteCard.screenshot({path:join(output,'virtual-display.png')});
    checks.push('controlled advertised Virtual Display guide and exact app selection persist through the real settings IPC; no media process launched');
    await application.evaluate(()=>{(globalThis as any).__appSmoke.apps=['Desktop',' Virtual Display '];});
    await list.click();
    await expect(remoteCard.getByText(absentNote,{exact:true})).toBeVisible();
    await application.evaluate(()=>{(globalThis as any).__appSmoke.apps=[];});
    await list.click();
    await expect(remoteCard.getByText('主机未返回应用。请确认已完成 Moonlight 配对，并在主机上检查应用配置。',{exact:true})).toBeVisible();
    await application.evaluate(()=>{(globalThis as any).__appSmoke.apps=['Desktop','Virtual Display'];});
    await list.click();
    await expect(remoteCard.getByText(virtualNote,{exact:true})).toBeVisible();
    await app.selectOption('Desktop');
    await remoteCard.getByRole('button',{name:'保存应用选择',exact:true}).click();
    await expect.poll(()=>page.evaluate(async()=>(await window.openRemote.state()).config.profile.app)).toBe('Desktop');
    await application.evaluate(()=>{(globalThis as any).__appSmoke.fail=true;});
    await list.click();
    await expect(page.getByRole('alert').filter({hasText:'受控应用列表读取失败'})).toBeVisible();
    await expect(remoteCard.getByText(virtualNote,{exact:true})).toHaveCount(0);
    await expect(app).toHaveCount(0);
    checks.push('missing, whitespace-different and empty app lists have distinct factual guidance; a failed reload clears the old capability');
    await remoteCard.getByRole('button',{name:'结束会话',exact:true}).click();
    await expect(remoteCard.getByRole('button',{name:'申请连接',exact:true})).toBeEnabled();
    await expect(list).toHaveCount(0);
    checks.push('host and requester end individual sessions and cancel pending requests over desktop IPC');
  } finally {
    await application.evaluate(({dialog,ipcMain})=>{
      dialog.showOpenDialog=(globalThis as any).__appSmoke.open;
      ipcMain.removeHandler('open-remote:listApps');delete (globalThis as any).__appSmoke;
    });
    await request(`/devices/${remote.id}/access`,'DELETE',{},guest.token);
    await request(`/devices/${remote.id}`,'DELETE',{},guest.token);
  }
  await expect(remoteCard).toHaveCount(0,{timeout:15_000});
  await expect(devices.getByRole('button',{name:/Smoke Host/,pressed:true})).toBeVisible();
  await page.screenshot({path:join(output,'devices.png'),fullPage:true});
  await page.getByRole('button',{name:'设置',exact:true}).click();
  await page.screenshot({path:join(output,'settings.png'),fullPage:true});
  await page.getByRole('button',{name:'设备',exact:true}).click();
  await page.getByRole('button',{name:'退出',exact:true}).click();
  await page.getByLabel('用户名',{exact:true}).waitFor();
  assert.equal((await page.evaluate(()=>window.openRemote.state())).user,null);
  await application.close();
  application=await electron.launch(launchOptions);
  const reopened=await application.firstWindow();
  reopened.on('pageerror',error=>errors.push(error.message));
  await reopened.getByRole('heading',{name:'登录控制服务',exact:true}).waitFor();
  const persisted=await reopened.evaluate(()=>window.openRemote.state());
  assert.equal(persisted.deviceId,state.deviceId);
  assert.equal(persisted.config.serverUrl,serverUrl);
  assert.equal(persisted.user,null);
  checks.push('encrypted state reopens and logout preserves device enrollment');
  await reopened.getByLabel('用户名',{exact:true}).fill('smoke-host');
  await reopened.getByLabel('密码',{exact:true}).fill(password);
  await reopened.getByRole('button',{name:'登录账号',exact:true}).click();
  await reopened.getByRole('heading',{name:'Smoke Host',exact:true}).waitFor();
  reopened.once('dialog',dialog=>void dialog.dismiss());
  await reopened.getByRole('button',{name:'移除设备',exact:true}).click();
  assert.equal((await reopened.evaluate(()=>window.openRemote.state())).deviceId,state.deviceId);
  reopened.once('dialog',dialog=>void dialog.accept());
  await reopened.getByRole('button',{name:'移除设备',exact:true}).click();
  await reopened.getByRole('heading',{name:'还没有可访问的设备',exact:true}).waitFor();
  assert.equal((await reopened.evaluate(()=>window.openRemote.state())).deviceId,null);
  checks.push('owner can cancel then confirm device removal through native dialog');
  await reopened.getByRole('button',{name:'登记本机',exact:true}).click();
  await reopened.getByRole('heading',{name:'Smoke Host',exact:true}).waitFor();
  await reopened.getByRole('button',{name:'设置',exact:true}).click();
  await reopened.getByLabel('本机设备名称',{exact:true}).fill('Shutdown Smoke');
  holdSave=true;
  await reopened.getByRole('button',{name:'保存设置',exact:true}).click();
  await saveEntered.promise;
  const child=application.process();
  const closed=application.waitForEvent('close',{timeout:15_000});
  await application.evaluate(({app})=>app.quit()).catch(()=>{});
  await delay(300);
  assert.equal(child.exitCode,null,'quit must wait for queued operations before cleanup');
  assert.equal(child.signalCode,null);
  releaseSave.resolve();
  await closed;
  application=undefined;
  checks.push('quit drains an in-flight IPC operation before final cleanup');
  assert.deepEqual(errors,[]);
  await writeFile(join(output,'result.json'),JSON.stringify({checks,errors},null,2));
  console.log(JSON.stringify({passed:checks.length,checks,output},null,2));
} catch(error) {
  const page=application?.windows()[0];
  if(page)await page.screenshot({path:join(output,'failure.png'),fullPage:true,mask:[page.locator('input[type=password]'),page.locator('#invite-code'),page.locator('.share-result code')]}).catch(()=>{});
  throw error;
} finally {
  releaseSave.resolve();
  await restoreClipboard();
  await application?.close();
  await server.close();
  await fileRelay.close();
}
