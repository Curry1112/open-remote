import {lstat,readdir} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {execute} from './components.ts';

export function bundledHostRoot(programFiles:string):string{return join(programFiles,'Open Remote Host','apollo-0.4.6');}

// Both NSIS actions can stop and delete machine-wide services, including stopped instances.
const powershell=join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const encoded=(script:string)=>['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')];

export const hostServicesQuery=`Get-CimInstance Win32_Service -Filter "Name='ApolloService' OR Name='sunshinesvc' OR Name='SunshineService' OR PathName LIKE '%sunshinesvc.exe%' OR PathName LIKE '%sunshine.exe%'" | Select-Object Name,PathName,State`;
const inventoryScript=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$registrations=foreach($hive in 'HKLM:','HKCU:'){
  foreach($view in 'SOFTWARE','SOFTWARE\WOW6432Node'){
    foreach($name in 'Apollo','Sunshine'){
      $key="$hive\$view\Microsoft\Windows\CurrentVersion\Uninstall\$name"
      if(Test-Path -LiteralPath $key){
        @{Name=$name; Command=(Get-ItemProperty -LiteralPath $key).UninstallString}
      }
    }
  }
}
$ip=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
@{
  ports=@(
    $ip.GetActiveTcpListeners() | Where-Object Port -in 47984,47989,47990,48010 | ForEach-Object Port
    $ip.GetActiveUdpListeners() | Where-Object Port -in 47998,47999,48000 | ForEach-Object Port
  )
  services=@(${hostServicesQuery})
  processes=@(Get-CimInstance Win32_Process -Filter "Name='sunshine.exe' OR Name='sunshinesvc.exe'" | Select-Object Name,ExecutablePath)
  registrations=@($registrations)
  firewall=@((New-Object -ComObject HNetCfg.FwPolicy2).Rules | Where-Object Name -eq 'Apollo' | Select-Object ApplicationName)
  display=[bool](Get-CimInstance Win32_PnPEntity -Filter "PNPClass='Display'" | Where-Object { $_.HardwareID -contains 'Root\SudoMaker\SudoVDA' -or $_.HardwareID -contains 'SudoVDA' })
} | ConvertTo-Json -Depth 3 -Compress`;

interface HostInventory {
  services:{Name:string;PathName:string|null;State:string}[];
  processes:{Name:string;ExecutablePath:string|null}[];
  registrations:{Name:string;Command:string|null}[];
  firewall:{ApplicationName:string|null}[];
  display:boolean;
  ports:number[];
}

async function readHostInventory(run:typeof execute):Promise<HostInventory>{
  try {
    const inventory:HostInventory=JSON.parse(await run(powershell,encoded(inventoryScript)));
    if(!Array.isArray(inventory.services)||!Array.isArray(inventory.processes)||!Array.isArray(inventory.registrations)||
      !Array.isArray(inventory.ports)||!inventory.ports.every(Number.isInteger)||
      !Array.isArray(inventory.firewall)||typeof inventory.display!=='boolean')throw new Error();
    return inventory;
  } catch {throw new Error('无法检查 Windows 主机服务、端口、安装记录、防火墙或显示驱动，请重新诊断。');}
}

const matches=(value:unknown,path:string)=>typeof value==='string'&&[path,`"${path}"`].some(p=>p.toLowerCase()===value.toLowerCase());

export function hostServiceState(root:string,services:HostInventory['services']){
  if(!services.length)return 'missing';
  const service=services[0];
  if(services.length!==1||service?.Name?.toLowerCase()!=='apolloservice'||!matches(service.PathName,join(root,'tools','sunshinesvc.exe')))return 'conflict';
  if(service.State==='Running')return 'running';
  if(service.State==='Stopped')return 'stopped';
  return 'unknown';
}

function ownsRegistration(root:string,registrations:HostInventory['registrations']){
  return registrations.length===1&&registrations[0]?.Name==='Apollo'&&matches(registrations[0].Command,join(root,'Uninstall.exe'));
}

export async function assertHostChangeAllowed(programFiles:string,action:'install'|'uninstall',run:typeof execute):Promise<void>{
  const inventory=await readHostInventory(run);
  const {services,processes,registrations,firewall,display}=inventory;
  if(action==='install'){
    if(services.length||processes.length||registrations.length||firewall.length)throw new Error('已有 Apollo / Sunshine 服务、进程、安装记录或防火墙规则，请使用现有主机。');
    if(inventory.ports.length)throw new Error(`Apollo 默认端口已占用（${inventory.ports.join('、')}），已取消安装。`);
    if(display)throw new Error('已有 SudoVDA 虚拟显示驱动，安装可能覆盖该驱动，已取消操作。');
    return;
  }
  const root=bundledHostRoot(programFiles),service=join(root,'tools','sunshinesvc.exe');
  const ownedProcesses=processes.every(p=>p?.Name?.toLowerCase()==='sunshine.exe'
    ?matches(p.ExecutablePath,join(root,'sunshine.exe')):p?.Name?.toLowerCase()==='sunshinesvc.exe'&&matches(p.ExecutablePath,service));
  // Apollo's uninstaller deletes every firewall rule named Apollo.
  const ownedRules=firewall.every(rule=>matches(rule?.ApplicationName,join(root,'sunshine.exe')));
  if(!['running','stopped'].includes(hostServiceState(root,services))||!ownsRegistration(root,registrations)||!ownedProcesses||!ownedRules)throw new Error('无法确认 Apollo 服务、进程、防火墙规则或卸载记录的归属，已取消卸载。请从 Windows 设置核对现有主机。');
}

async function hostFiles(programFiles:string){
  const root=resolve(bundledHostRoot(programFiles));
  for(const directory of [resolve(programFiles),dirname(root),root]){
    const info=await lstat(directory).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(!info)return {};
    if(!info.isDirectory()||info.isSymbolicLink())throw new Error('内置主机目录无效，拒绝使用链接路径。');
  }
  const files:{host?:string;uninstaller?:string;occupied?:boolean}={};
  async function visit(directory:string):Promise<void>{
    for(const entry of await readdir(directory,{withFileTypes:true})){
      const path=join(directory,entry.name);
      if(entry.isSymbolicLink())throw new Error('内置主机目录包含链接，拒绝操作。');
      if(directory===root&&!(entry.isDirectory()&&entry.name.toLowerCase()==='config'))files.occupied=true;
      if(entry.isDirectory())await visit(path);
      if(directory!==root||!entry.isFile())continue;
      if(entry.name.toLowerCase()==='sunshine.exe')files.host=path;
      if(entry.name.toLowerCase()==='uninstall.exe')files.uninstaller=path;
    }
  }
  await visit(root);
  return files;
}

export async function installedHostPath(programFiles:string):Promise<string|null>{
  return (await hostFiles(programFiles)).host??null;
}

// Both NSIS binaries require elevation. ShellExecute keeps the final /D= tail intact.
async function runNsis(file:string,programFiles:string,install:boolean,run:typeof execute){
  const quote=(value:string)=>"'"+value.replaceAll("'","''")+"'";
  const args=install?`/S /D=${bundledHostRoot(programFiles)}`:'/S';
  const script=`$ErrorActionPreference='Stop'
if ([Environment]::GetFolderPath('ProgramFiles') -ne ${quote(programFiles)}) { exit 1 }
try {
  $p=Start-Process -FilePath ${quote(file)} -ArgumentList ${quote(args)} -Verb RunAs -Wait -PassThru
} catch {
  if ($_.Exception.GetBaseException().NativeErrorCode -eq 1223) { exit 1223 }
  throw
}
exit $p.ExitCode`;
  try {await run(powershell,encoded(script),180_000);}
  catch(error) {
    const action=install?'安装':'卸载';
    if(error instanceof Error&&'code' in error&&error.code===1223)throw new Error(`UAC 授权已取消，Apollo ${action}未完成。`);
    if(error instanceof Error&&'killed' in error&&error.killed)throw new Error(`等待 Apollo ${action}超时，程序仍可能在运行。请等待其退出后重新诊断。`);
    throw new Error(`Apollo ${action}未完成。请检查 UAC 授权和 Windows 日志，然后重新诊断。`,{cause:error});
  }
}

export async function installBundledHost(installer:string,programFiles:string,run:typeof execute):Promise<string>{
  let files=await hostFiles(programFiles);
  if(!files.host){
    // Apollo migrates root files and removes *.log and *.txt during installation.
    if(files.occupied)throw new Error('内置主机目录中已有文件，已取消安装以避免覆盖。请先检查该目录。');
    await assertHostChangeAllowed(programFiles,'install',run);
    await runNsis(installer,programFiles,true,run);
    files=await hostFiles(programFiles);
  }
  if(!files.host)throw new Error('Apollo 安装器已退出，但未找到 sunshine.exe。请检查 UAC、端口冲突和安装日志。');
  if(!files.uninstaller)throw new Error('内置主机缺少卸载程序，请检查 Apollo 安装日志。');
  const {services,registrations}=await readHostInventory(run),root=bundledHostRoot(programFiles);
  if(!ownsRegistration(root,registrations))throw new Error('未找到指向内置主机的 Apollo 卸载记录，请检查 Windows 设置。');
  if(hostServiceState(root,services)!=='running')throw new Error('无法确认内置 Apollo 服务正在运行，请检查服务路径和启动日志后重新诊断。');
  return files.host;
}

export async function uninstallBundledHost(programFiles:string,run:typeof execute):Promise<void>{
  const {host,uninstaller}=await hostFiles(programFiles);
  if(!host)return;
  if(!uninstaller)throw new Error('未找到内置主机卸载程序，请从 Windows 设置完成卸载，避免删除正在使用的服务。');
  await assertHostChangeAllowed(programFiles,'uninstall',run);
  await runNsis(uninstaller,programFiles,false,run);
  // NSIS can return while its temporary copy is still removing files.
  for(let attempt=0;attempt<20;attempt++){
    const pending=await Promise.all([host,uninstaller].map(file=>lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error;})));
    if(!pending.some(Boolean))break;
    await delay(250);
  }
  const files=await hostFiles(programFiles);
  if(files.host||files.uninstaller)throw new Error('等待卸载完成超时，主程序或卸载程序仍存在。请稍后重新诊断。');
  const {services,processes,registrations,firewall}=await readHostInventory(run);
  if(services.length||processes.length||registrations.length||firewall.length)throw new Error('卸载后仍有残留的主机服务、进程、卸载记录或防火墙规则，请在 Windows 中核对。');
}
