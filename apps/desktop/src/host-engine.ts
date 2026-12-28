import {lstat,readdir} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {execute} from './components.ts';

export function bundledHostRoot(userDataRoot:string):string{return join(userDataRoot,'host','apollo-0.4.6');}

// Both NSIS actions can stop and delete machine-wide services, including stopped instances.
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
@{
  services=@(Get-CimInstance Win32_Service -Filter "Name='ApolloService' OR Name='sunshinesvc' OR Name='SunshineService' OR PathName LIKE '%sunshinesvc.exe%' OR PathName LIKE '%sunshine.exe%'" | Select-Object Name,PathName)
  processes=@(Get-CimInstance Win32_Process -Filter "Name='sunshine.exe' OR Name='sunshinesvc.exe'" | Select-Object Name,ExecutablePath)
  registrations=@($registrations)
  firewall=@((New-Object -ComObject HNetCfg.FwPolicy2).Rules | Where-Object Name -eq 'Apollo' | Select-Object ApplicationName)
  display=[bool](Get-CimInstance Win32_PnPEntity -Filter "PNPClass='Display'" | Where-Object { $_.HardwareID -contains 'Root\SudoMaker\SudoVDA' -or $_.HardwareID -contains 'SudoVDA' })
} | ConvertTo-Json -Depth 3 -Compress`;

interface HostInventory {
  services:{Name:string;PathName:string|null}[];
  processes:{Name:string;ExecutablePath:string|null}[];
  registrations:{Name:string;Command:string|null}[];
  firewall:{ApplicationName:string|null}[];
  display:boolean;
}

export async function assertHostChangeAllowed(userDataRoot:string,action:'install'|'uninstall',run:typeof execute):Promise<void>{
  let inventory:HostInventory;
  try {
    const powershell=join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    inventory=JSON.parse(await run(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(inventoryScript,'utf16le').toString('base64')]));
    if(!Array.isArray(inventory.services)||!Array.isArray(inventory.processes)||!Array.isArray(inventory.registrations)||
      !Array.isArray(inventory.firewall)||typeof inventory.display!=='boolean')throw new Error();
  } catch {throw new Error('无法检查 Windows 主机服务、安装记录、防火墙或显示驱动，已取消操作。');}
  const {services,processes,registrations,firewall,display}=inventory;
  if(action==='install'){
    if(services.length||processes.length||registrations.length||firewall.length)throw new Error('已有 Apollo / Sunshine 服务、进程、安装记录或防火墙规则，请使用现有主机。');
    if(display)throw new Error('已有 SudoVDA 虚拟显示驱动，安装可能覆盖该驱动，已取消操作。');
    return;
  }
  const root=bundledHostRoot(userDataRoot),service=join(root,'tools','sunshinesvc.exe');
  const matches=(value:unknown,path:string)=>typeof value==='string'&&[path,`"${path}"`].some(p=>p.toLowerCase()===value.toLowerCase());
  const ownedService=services.length===1&&services[0]?.Name?.toLowerCase()==='apolloservice'&&matches(services[0].PathName,service);
  const ownedRegistration=registrations.length===1&&registrations[0]?.Name==='Apollo'&&matches(registrations[0].Command,join(root,'Uninstall.exe'));
  const ownedProcesses=processes.every(p=>p?.Name?.toLowerCase()==='sunshine.exe'
    ?matches(p.ExecutablePath,join(root,'sunshine.exe')):p?.Name?.toLowerCase()==='sunshinesvc.exe'&&matches(p.ExecutablePath,service));
  // Apollo's uninstaller deletes every firewall rule named Apollo.
  const ownedRules=firewall.every(rule=>matches(rule?.ApplicationName,join(root,'sunshine.exe')));
  if(!ownedService||!ownedRegistration||!ownedProcesses||!ownedRules)throw new Error('无法确认 Apollo 服务、进程、防火墙规则或卸载记录的归属，已取消卸载。请从 Windows 设置核对现有主机。');
}

async function hostFiles(userDataRoot:string){
  const root=resolve(bundledHostRoot(userDataRoot));
  for(const directory of [resolve(userDataRoot),dirname(root),root]){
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

export async function installedHostPath(userDataRoot:string):Promise<string|null>{
  return (await hostFiles(userDataRoot)).host??null;
}

export async function installBundledHost(installer:string,userDataRoot:string,run:typeof execute):Promise<string>{
  const {host,occupied}=await hostFiles(userDataRoot);
  if(host)return host;
  // Apollo migrates root files and removes *.log and *.txt during installation.
  if(occupied)throw new Error('内置主机目录中已有文件，已取消安装以避免覆盖。请先检查该目录。');
  await assertHostChangeAllowed(userDataRoot,'install',run);
  // NSIS consumes the entire unquoted final /D= argument, including spaces.
  await run(installer,['/S',`/D=${bundledHostRoot(userDataRoot)}`],180_000,{windowsVerbatimArguments:true});
  const installed=await installedHostPath(userDataRoot);
  if(!installed)throw new Error('Apollo 安装器已退出，但未找到 sunshine.exe。请检查 UAC、端口冲突和安装日志。');
  return installed;
}

export async function uninstallBundledHost(userDataRoot:string,run:typeof execute):Promise<void>{
  const {host,uninstaller}=await hostFiles(userDataRoot);
  if(!host)return;
  if(!uninstaller)throw new Error('未找到内置主机卸载程序，请从 Windows 设置完成卸载，避免删除正在使用的服务。');
  await assertHostChangeAllowed(userDataRoot,'uninstall',run);
  await run(uninstaller,['/S'],180_000);
  // NSIS can return while its temporary copy is still removing files.
  for(let attempt=0;attempt<20;attempt++){
    const pending=await lstat(host).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(!pending)break;
    await delay(250);
  }
  if(await installedHostPath(userDataRoot))throw new Error('等待卸载完成超时，sunshine.exe 仍存在。请稍后重新诊断。');
}
