import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {access} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {parseEasyTier,parseTailscale} from '@open-remote/core';
import type {ComponentStatus,Diagnostics,LocalConfig} from '@open-remote/core';

const exec=promisify(execFile);
export interface ProcessOptions {cwd?:string}
export async function execute(file:string,args:string[],timeout=10_000,options?:ProcessOptions):Promise<string> {
  const result=await exec(file,args,{windowsHide:true,timeout,maxBuffer:2*1024*1024,encoding:'utf8',...(options?.cwd?{cwd:options.cwd}:{})});
  return result.stdout;
}

export const componentNames: Record<ComponentStatus['id'],string[]>={
  moonlight:['moonlight.exe'], sunshine:['sunshine.exe'], easytier:['easytier-cli.exe'], tailscale:['tailscale.exe'],
};
export function checkExecutable(id:ComponentStatus['id'],path:string) {
  if (!componentNames[id]?.includes(basename(path).toLowerCase())) throw new Error('请选择该组件的正式 .exe 可执行文件');
}

export async function inspect(config:LocalConfig,options:{bundledMoonlightPath?:string;bundledMoonlightWarning?:string}={}):Promise<Diagnostics> {
  const warnings:string[]=[];
  if(options.bundledMoonlightWarning)warnings.push(options.bundledMoonlightWarning);
  let processes: {Name:string;ExecutablePath:string|null}[]=[];
  let processesKnown=false;
  if (process.platform==='win32') {
    try {
      const result=await execute('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='sunshine.exe' OR Name='moonlight.exe' OR Name='easytier-core.exe' OR Name='tailscaled.exe'\" | Select-Object Name,ExecutablePath | ConvertTo-Json -Compress"]);
      const parsed=result.trim()?JSON.parse(result):[];
      processes=Array.isArray(parsed)?parsed:[parsed];
      processesKnown=true;
    } catch {warnings.push('无法读取系统进程；组件是否运行将显示未知。');}
  }
  const pf=process.env.ProgramFiles??'C:\\Program Files';
  const candidates:Record<ComponentStatus['id'],string[]>={
    moonlight:[join(pf,'Moonlight Game Streaming','Moonlight.exe'),join(pf,'Moonlight','Moonlight.exe')],
    sunshine:[join(pf,'Sunshine','sunshine.exe'),join(pf,'Apollo','sunshine.exe')],
    easytier:[join(pf,'EasyTier','easytier-cli.exe')],
    tailscale:[join(pf,'Tailscale','tailscale.exe')],
  };
  for (const p of processes) {
    if (!p.ExecutablePath) continue;
    const name=p.Name.toLowerCase();
    if(name==='sunshine.exe')candidates.sunshine.unshift(p.ExecutablePath);
    if(name==='moonlight.exe')candidates.moonlight.unshift(p.ExecutablePath);
    if(name==='easytier-core.exe')candidates.easytier.unshift(join(dirname(p.ExecutablePath),'easytier-cli.exe'));
  }
  const labels={moonlight:'Moonlight',sunshine:'Apollo / Sunshine',easytier:'EasyTier',tailscale:'Tailscale'};
  const components:ComponentStatus[]=[];
  for(const id of Object.keys(candidates) as ComponentStatus['id'][]) {
    const selected=config[`${id}Path`];
    let path=selected;
    let installed=false;
    let source:ComponentStatus['source']='external';
    const choices=id==='moonlight'&&options.bundledMoonlightPath
      ?[options.bundledMoonlightPath,...(selected?[selected]:[])]:selected?[selected]:candidates[id];
    for (const candidate of choices) {
      try {
        checkExecutable(id,candidate);await access(candidate);path=candidate;installed=true;
        source=id==='moonlight'&&candidate===options.bundledMoonlightPath?'bundled':'external';
        break;
      } catch { /* Try only the documented installation locations. */ }
    }
    const processName=id==='easytier'?'easytier-core.exe':id==='tailscale'?'tailscaled.exe':componentNames[id][0];
    components.push({id,name:labels[id],path,installed,...(id==='moonlight'?{source}:{}),running:processesKnown?processes.some(p=>p.Name.toLowerCase()===processName):undefined});
  }
  const peers:Diagnostics['peers']=[];
  const network=components.find(c=>c.id===config.network);
  if(network?.installed) {
    try {peers.push(...(network.id==='easytier'?parseEasyTier(await execute(network.path,['--output','json','peer'])):parseTailscale(await execute(network.path,['status','--json']))));}
    catch {warnings.push(`${network.name} 状态读取失败，请确认后台服务和本机 RPC 可访问。`);}
  }
  if(config.network!=='manual'&&!network?.installed)warnings.push('尚未找到所选组网组件。只检测已有实例，不会自动修改网络。');
  warnings.push('网络链路延迟不是端到端串流延迟；实际收帧、解码与渲染请查看 Moonlight 统计。');
  return {components,peers,warnings};
}
