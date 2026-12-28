import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {copyFile,mkdtemp,readFile,readdir,stat} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {_electron as electron} from '@playwright/test';
import {UUID} from 'builder-util-runtime';
import {verifyBundledHost} from '../apps/desktop/src/bundled-host.ts';
import type {StoredState} from '../packages/core/src/secure-store.ts';

if(!(process.platform==='win32'&&process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted'&&process.env.RUNNER_OS==='Windows'))throw new Error('Installer smoke requires a disposable GitHub-hosted Windows runner.');
assert.ok(process.env.RUNNER_TEMP&&isAbsolute(process.env.RUNNER_TEMP),'An absolute runner temporary directory is required.');
const execute=promisify(execFile);
async function powershell(script:string) {
  const command=Buffer.from(`$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ${script}`,'utf16le').toString('base64');
  const {stdout}=await execute('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',command],{timeout:10_000,windowsHide:true});
  return JSON.parse(stdout);
}
const literal=(value:string)=>`'${value.replaceAll("'","''")}'`;
const folders=await powershell(`@{data=[Environment]::GetFolderPath('ApplicationData'); desktop=[Environment]::GetFolderPath('DesktopDirectory'); programs=[Environment]::GetFolderPath('Programs')} | ConvertTo-Json -Compress`);
for(const folder of Object.values(folders))assert.ok(typeof folder==='string'&&isAbsolute(folder),'Windows shell folders must be absolute.');
const userData=join(folders.data,'Open Remote'),statePath=join(userData,'state.bin');
const shortcuts=[join(folders.desktop,'Open Remote.lnk'),join(folders.programs,'Open Remote.lnk')];
const metadata=JSON.parse(await readFile(resolve('apps/desktop/package.json'),'utf8'));
const config=JSON.parse(await readFile(resolve('apps/desktop/electron-builder.json'),'utf8'));
const guid=String(config.nsis.guid??UUID.v5(config.appId,UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')));
const installKey=`Software\\${guid}`,uninstallKey=`Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${guid}`;
async function registration() {
  return powershell(`
    $current=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser,[Microsoft.Win32.RegistryView]::Registry64)
    $machine=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
    $install=$current.OpenSubKey(${literal(installKey)}); $uninstall=$current.OpenSubKey(${literal(uninstallKey)})
    @{installExists=$null -ne $install; uninstallExists=$null -ne $uninstall;
      machineExists=($null -ne $machine.OpenSubKey(${literal(installKey)})) -or ($null -ne $machine.OpenSubKey(${literal(uninstallKey)}));
      location=if($install){$install.GetValue('InstallLocation')};
      name=if($uninstall){$uninstall.GetValue('DisplayName')}; version=if($uninstall){$uninstall.GetValue('DisplayVersion')};
      icon=if($uninstall){$uninstall.GetValue('DisplayIcon')}; uninstall=if($uninstall){$uninstall.GetValue('UninstallString')};
      quiet=if($uninstall){$uninstall.GetValue('QuietUninstallString')}} | ConvertTo-Json -Compress`);
}
async function absentRegistration() {
  const entry=await registration();
  assert.equal(entry.installExists||entry.uninstallExists||entry.machineExists,false,'Exact Open Remote product registry keys must be absent.');
}
assert.equal(existsSync(userData),false,'Default Open Remote data must be absent before installer smoke.');
for(const shortcut of shortcuts)assert.equal(existsSync(shortcut),false,`Shortcut already exists: ${shortcut}`);
await absentRegistration();
const checks=['clean runner has no default Open Remote data, product registry keys or shortcuts'];
const installerName=`Open Remote Setup ${metadata.version}.exe`;
const matches=(await readdir(resolve('release'))).filter(name=>name===installerName);
assert.equal(matches.length,1,'Exactly the current version installer is required.');
const installer=resolve('release',matches[0]);
assert.ok((await stat(installer)).isFile(),'Current installer must be a file.');
const work=await mkdtemp(join(process.env.RUNNER_TEMP,'Open Remote installer '));
const installDir=join(work,'Open Remote app'),executable=join(installDir,'Open Remote.exe');
const uninstaller=join(installDir,'Uninstall Open Remote.exe'),copiedUninstaller=join(work,'uninstall.exe');
const env:Record<string,string>={...Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined))};
delete env.ELECTRON_RUN_AS_NODE;
delete env.OPEN_REMOTE_DEV_URL;
delete env.OPEN_REMOTE_DATA_DIR;
let owned=false;
let application:Awaited<ReturnType<typeof electron.launch>>|undefined;
let encrypted:Buffer;
let plaintext:string|undefined;
async function install() {
  owned=true;
  // NSIS consumes the entire unquoted final /D= argument, including spaces.
  await execute(installer,['/S','/currentuser',`/D=${installDir}`],{timeout:60_000,windowsHide:true,windowsVerbatimArguments:true,env});
}
async function installedFilesAndRegistration() {
  for(const file of ['Open Remote.exe','Uninstall Open Remote.exe','resources/app.asar','LICENSE.electron.txt','LICENSES.chromium.html'])assert.ok((await stat(join(installDir,file))).size>0,`Installed file must be nonempty: ${file}`);
  const copies=[
    ['LICENSE.open-remote.txt','LICENSE'],['THIRD_PARTY_NOTICES.md','THIRD_PARTY_NOTICES.md'],
    ['licenses/react.txt','node_modules/react/LICENSE'],['licenses/react-dom.txt','node_modules/react-dom/LICENSE'],['licenses/scheduler.txt','node_modules/scheduler/LICENSE'],
    ['resources/engines/open-remote-transfer.exe','apps/desktop/engines/open-remote-transfer.exe'],
    ['resources/engines/THIRD_PARTY_LICENSES.txt','apps/desktop/engines/THIRD_PARTY_LICENSES.txt'],
    ['resources/engines/open-remote-network-helper.exe','apps/desktop/engines/open-remote-network-helper.exe'],
    ['resources/engines/NETWORK_BROKER_LICENSES.txt','apps/desktop/engines/NETWORK_BROKER_LICENSES.txt'],
  ];
  for(const [target,source] of copies)assert.ok((await readFile(join(installDir,target))).equals(await readFile(resolve(source))),`Installed bytes differ from the current build: ${target}`);
  const hostDigest=createHash('sha256').update(await readFile(resolve('apps/desktop/engines/host/HOST_MANIFEST.json'))).digest('hex');
  await verifyBundledHost(join(installDir,'resources','engines','host'),hostDigest);
  const mediaRoot=resolve('apps/desktop/engines/media');
  const mediaManifestBytes=await readFile(join(mediaRoot,'MEDIA_MANIFEST.json'));
  const bundledManifest=JSON.parse(mediaManifestBytes.toString('utf8')) as {files?:{path?:string}[]};
  assert.ok(bundledManifest.files?.some(file=>file.path==='Moonlight.exe'),'Bundled media manifest must name Moonlight.exe');
  for(const file of ['LICENSE.moonlight.txt','MEDIA_SOURCE.txt'])assert.ok(bundledManifest.files?.some(item=>item.path===file),`Bundled media manifest must name ${file}`);
  for(const item of bundledManifest.files??[]) {
    assert.ok(typeof item.path==='string'&&item.path.length>0&&!item.path.includes('\\')&&item.path.split('/').every(part=>part&&part!=='.'&&part!=='..'),`Unsafe bundled media manifest path: ${String(item.path)}`);
    const source=join(mediaRoot,...item.path.split('/')),target=join(installDir,'resources','engines','media',...item.path.split('/'));
    assert.ok((await stat(target)).isFile(),`Bundled media file is missing: ${item.path}`);
    assert.ok((await readFile(target)).equals(await readFile(source)),`Installed bundled media differs from the current build: ${item.path}`);
  }
  assert.ok((await readFile(join(installDir,'resources','engines','media','MEDIA_MANIFEST.json'))).equals(mediaManifestBytes),'Installed media manifest differs from the current build.');
  for(const shortcut of shortcuts)assert.ok(existsSync(shortcut),`Installed shortcut missing: ${shortcut}`);
  const targets=await powershell(`$shell=New-Object -ComObject WScript.Shell; @(${shortcuts.map(literal).join(',')} | ForEach-Object {$shell.CreateShortcut($_).TargetPath}) | ConvertTo-Json -Compress`);
  assert.deepEqual(targets.map((target:string)=>target.toLowerCase()),[executable,executable].map(target=>target.toLowerCase()));
  const entry=await registration();
  assert.equal(entry.installExists&&entry.uninstallExists&&!entry.machineExists,true,'Installer must register only this per-user product.');
  assert.equal(entry.location,installDir);
  assert.equal(entry.name,`Open Remote ${metadata.version}`);
  assert.equal(entry.version,metadata.version);
  assert.equal(entry.icon,`${executable},0`);
  assert.equal(entry.uninstall,`"${uninstaller}" /currentuser`);
  assert.equal(entry.quiet,`"${uninstaller}" /currentuser /S`);
}
async function reopen(check:string) {
  assert.ok((await readFile(statePath)).equals(encrypted),'Encrypted fixture changed before reopen.');
  application=await electron.launch({executablePath:executable,args:[],env,timeout:45_000});
  const page=await application.firstWindow();
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.getByRole('button',{name:'退出',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>typeof (window as any).require),'undefined');
  const runtime=await application.evaluate(({app,safeStorage},bytes)=>({packaged:app.isPackaged,executable:process.execPath,resources:process.resourcesPath,userData:app.getPath('userData'),encrypted:safeStorage.isEncryptionAvailable(),stored:safeStorage.decryptString(Buffer.from(bytes))}),Array.from(encrypted));
  assert.equal(runtime.packaged&&runtime.encrypted,true,'Reopened app must be packaged with Windows encryption.');
  assert.equal(runtime.userData,userData);
  assert.equal(runtime.executable.toLowerCase(),executable.toLowerCase());
  assert.equal(runtime.resources.toLowerCase(),join(installDir,'resources').toLowerCase());
  if(plaintext===undefined)plaintext=runtime.stored;
  assert.equal(runtime.stored===plaintext,true,'Reopened encrypted fixture credentials and configuration differ.');
  const saved=JSON.parse(runtime.stored) as StoredState;
  assert.equal(saved.user?.username,'smoke-host');
  assert.equal(saved.config.deviceName,'Shutdown Smoke');
  assert.ok(saved.user?.id&&saved.token&&saved.deviceId&&saved.deviceToken&&saved.deviceOwnerId===saved.user.id,'Smoke identity and credentials must remain populated.');
  assert.equal(encrypted.includes(Buffer.from(saved.token!))||encrypted.includes(Buffer.from(saved.deviceToken!)),false,'Persisted credentials must remain encrypted.');
  const state=await page.evaluate(()=>window.openRemote.state());
  assert.equal(state.connected,false,'This reopen checks offline persistence; the smoke server must be closed.');
  assert.equal(JSON.stringify(state.config)===JSON.stringify(saved.config)&&JSON.stringify(state.user)===JSON.stringify(saved.user)&&state.deviceId===saved.deviceId,true,'Real state IPC must read the retained fixture.');
  await page.getByRole('button',{name:'设置',exact:true}).click();
  assert.equal(await page.getByLabel('本机设备名称',{exact:true}).inputValue(),'Shutdown Smoke');
  assert.equal(await page.getByLabel('控制服务地址',{exact:true}).inputValue(),saved.config.serverUrl);
  assert.equal(await page.locator('#bitrate').inputValue(),'20');
  await application.close();application=undefined;
  assert.deepEqual(errors,[]);
  assert.ok((await readFile(statePath)).equals(encrypted),'Offline reopen must preserve encrypted fixture bytes.');
  checks.push(check);
}
async function uninstall() {
  await copyFile(uninstaller,copiedUninstaller);
  // Running the external copy with final _?= disables NSIS self-copy and waits for the real uninstaller.
  await execute(copiedUninstaller,['/S','/currentuser',`_?=${installDir}`],{timeout:60_000,windowsHide:true,windowsVerbatimArguments:true,env});
  owned=false;
}
async function removed() {
  for(const file of [executable,uninstaller,join(installDir,'resources'),...shortcuts])assert.equal(existsSync(file),false,`Uninstall left an installed product path: ${file}`);
  await absentRegistration();
  assert.ok((await readFile(statePath)).equals(encrypted),'Normal uninstall must preserve encrypted fixture bytes.');
}
try {
  await install();
  await installedFilesAndRegistration();
  checks.push('silent per-user installation exits successfully; packaged files, license bytes, two shortcut targets and exact registry values match');
  const smoke=await execute(process.execPath,['--import','tsx',resolve('scripts/smoke-desktop.ts'),'--installed',executable],{timeout:240_000,windowsHide:true,env});
  process.stdout.write(smoke.stdout);
  process.stderr.write(smoke.stderr);
  checks.push('complete installed desktop suite passes with real UI, clipboard, files, encryption, restart and quit');
  encrypted=await readFile(statePath);
  await reopen('installed app reopens offline with packaged UI, IPC and retained encrypted identity, credentials and configuration');
  await install();
  await installedFilesAndRegistration();
  await reopen('same-version overwrite install preserves readable encrypted identity, credentials and configuration');
  await uninstall();
  await removed();
  checks.push('normal uninstall exits successfully, removes program, resources, shortcuts and exact registry keys, and retains state bytes');
  await install();
  await installedFilesAndRegistration();
  await reopen('reinstall after uninstall reopens the same encrypted identity, credentials and configuration');
  await uninstall();
  await removed();
  checks.push('final uninstall removes installed product paths and registry keys while retaining encrypted state');
  console.log(JSON.stringify({suite:'installer',passed:checks.length,checks,installer,installDir,userData},null,2));
} finally {
  await application?.close().catch(()=>{console.error('Could not close the owned installed app during failure cleanup.');});
  if(owned&&existsSync(uninstaller))await uninstall().catch(()=>{console.error('Could not uninstall the owned test installation during failure cleanup.');});
}
