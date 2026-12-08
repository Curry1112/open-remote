import {spawn,type ChildProcessWithoutNullStreams,type SpawnOptionsWithoutStdio} from 'node:child_process';
import {isIP} from 'node:net';
import {win32} from 'node:path';
import {validateNetworkBootstrap,type NetworkBootstrap} from '../../../packages/core/src/network-bootstrap.ts';

const errors={cancelled:'网络加入已取消',denied:'网络提权或身份验证被拒绝',timeout:'网络组件响应超时',
  'deployment-unavailable':'请先安装受保护的 Open Remote Network 组件',protocol:'网络组件协议无效',
  'core-exited':'网络组件已退出', 'address-lost':'网络地址已失效','cleanup-unconfirmed':'本次网络资源清理未确认，请先检查组件状态'} as const;
export type NetworkError=keyof typeof errors;
export class NetworkEngineError extends Error {
  constructor(readonly code:NetworkError,readonly cleanupUnconfirmed=false){super(errors[code]+(cleanupUnconfirmed&&code!=='cleanup-unconfirmed'?`；${errors['cleanup-unconfirmed']}`:''));}
}
export interface NetworkObservation {status:'waiting'|'ready'|'stopped'|'failed';address:string|null;error:NetworkError|null}
type Launch=(file:string,args:string[],options:SpawnOptionsWithoutStdio)=>ChildProcessWithoutNullStreams;

function frame(value:unknown):Buffer {
  const body=Buffer.from(JSON.stringify(value)),prefix=Buffer.alloc(4);prefix.writeUInt32LE(body.length);
  return Buffer.concat([prefix,body]);
}

export function networkErrorMessage(code:NetworkError):string {return errors[code];}

export function parseNetworkBrokerLocation(output:string):string {
  try {
    if(Buffer.byteLength(output,'utf8')>2048)throw new Error();
    const text=output.trim(),value=JSON.parse(text);
    if(JSON.stringify(value)!==text||Object.keys(value).sort().join(',')!=='path,version'||value.version!==1||
      typeof value.path!=='string'||!/^[a-z]:\\/i.test(value.path)||win32.normalize(value.path)!==value.path||
      win32.basename(value.path)!=='network-helper.exe'||win32.basename(win32.dirname(value.path))!=='Open Remote Network')throw new Error();
    return value.path;
  } catch {throw new NetworkEngineError('deployment-unavailable');}
}

function observation(body:Buffer,previous:number):NetworkObservation&{sequence:number} {
  const text=new TextDecoder('utf-8',{fatal:true}).decode(body),value=JSON.parse(text);
  if(!value||typeof value!=='object'||Array.isArray(value)||JSON.stringify(value)!==text||
    Object.keys(value).sort().join(',')!=='address,error,sequence,status,version'||value.version!==1||
    !Number.isSafeInteger(value.sequence)||value.sequence<=previous||
    !['waiting','ready','stopped','failed'].includes(value.status)||
    (value.status==='ready'?(typeof value.address!=='string'||isIP(value.address)!==4):value.address!==null)||
    (value.status==='failed'?!(typeof value.error==='string'&&Object.hasOwn(errors,value.error)):value.error!==null))throw new Error(errors.protocol);
  return value;
}

// Only main supplies the fixed, verified installation resolver; renderer input never selects a program.
export class NetworkEngine {
  constructor(private readonly resolveBroker:()=>Promise<string>,private readonly launch:Launch=spawn) {}

  async run(value:NetworkBootstrap,signal:AbortSignal,onState:(state:NetworkObservation)=>void):Promise<void> {
    const bootstrap=validateNetworkBootstrap(value);
    const path=await this.resolveBroker();
    if(signal.aborted)throw new NetworkEngineError('cancelled');
    if(!win32.isAbsolute(path))throw new NetworkEngineError('deployment-unavailable');
    const env:NodeJS.ProcessEnv={};
    for(const key of ['SystemRoot','WINDIR'])if(process.env[key])env[key]=process.env[key];
    let child:ChildProcessWithoutNullStreams;
    try {child=this.launch(path,['join-v1'],{cwd:win32.dirname(path),env,shell:false,windowsHide:true,stdio:'pipe'});}
    catch {throw new NetworkEngineError('deployment-unavailable');}
    await new Promise<void>((resolve,reject)=>{
      let failure:Error|undefined,terminal:NetworkObservation|undefined,closed=false,sequence=0,heartbeatSequence=0;
      let filled=0,target=4;
      const buffer=Buffer.alloc(516);
      let heartbeat:ReturnType<typeof setTimeout>|undefined,writeTimer:ReturnType<typeof setTimeout>|undefined;
      let stateTimer:ReturnType<typeof setTimeout>|undefined,cancelTimer:ReturnType<typeof setTimeout>|undefined;
      const clear=()=>{clearTimeout(heartbeat);clearTimeout(writeTimer);clearTimeout(stateTimer);clearTimeout(cancelTimer);};
      const fail=(code:NetworkError)=>{
        if(closed||failure)return;
        failure=new NetworkEngineError(code,true);
        clear();onState({status:'failed',address:null,error:code});
        child.stdin.destroy();child.kill();
        if(!closed){cancelTimer=setTimeout(()=>{
          closed=true;signal.removeEventListener('abort',abort);reject(failure);
        },5000);cancelTimer.unref();}
      };
      const deadline=()=>{clearTimeout(stateTimer);stateTimer=setTimeout(()=>fail('timeout'),5000);stateTimer.unref();};
      const write=(value:unknown)=>{
        if(closed||failure||terminal||signal.aborted)return;
        clearTimeout(writeTimer);writeTimer=setTimeout(()=>fail('timeout'),5000);writeTimer.unref();
        child.stdin.write(frame(value),error=>{
          clearTimeout(writeTimer);
          if(error){fail('protocol');return;}
          if(!closed&&!failure&&!terminal&&!signal.aborted){heartbeat=setTimeout(()=>write({version:1,action:'heartbeat',sequence:++heartbeatSequence}),2000);heartbeat.unref();}
        });
      };
      const abort=()=>{
        if(closed||failure||terminal)return;
        clear();
        // EOF is also a stop request. Keep the broker alive long enough to report bounded cleanup.
        child.stdin.end(frame({version:1,action:'leave'}));
        cancelTimer=setTimeout(()=>fail('cleanup-unconfirmed'),25_000);cancelTimer.unref();
      };
      child.stdout.on('data',(chunk:Buffer)=>{
        if(closed||failure)return;
        try {
          let offset=0;
          while(offset<chunk.length) {
            const count=Math.min(target-filled,chunk.length-offset);
            chunk.copy(buffer,filled,offset,offset+count);filled+=count;offset+=count;
            if(filled!==target)continue;
            if(target===4) {
              const length=buffer.readUInt32LE();
              if(!length||length>512)throw new Error(errors.protocol);
              target=4+length;continue;
            }
            const current=observation(buffer.subarray(4,target),sequence);sequence=current.sequence;
            if(terminal)throw new Error(errors.protocol);
            if(current.status==='stopped'||current.status==='failed') {
              terminal=current;clearTimeout(heartbeat);clearTimeout(writeTimer);deadline();
              if(!child.stdin.writableEnded)child.stdin.end();
            } else if(!signal.aborted)deadline();
            if(!signal.aborted||terminal)onState({status:current.status,address:current.address,error:current.error});
            filled=0;target=4;
          }
        } catch {fail('protocol');}
      });
      child.stderr.resume();
      child.stdout.on('end',()=>{if(!terminal)fail('protocol');});
      child.stdin.on('error',()=>{if(!signal.aborted&&!terminal)fail('protocol');});
      child.once('error',()=>fail('deployment-unavailable'));
      child.once('close',code=>{
        if(closed)return;
        closed=true;clear();signal.removeEventListener('abort',abort);
        if(failure)reject(failure);
        else if(terminal?.status==='failed')reject(new NetworkEngineError(terminal.error!));
        else if(code!==0||terminal?.status!=='stopped'||filled!==0)reject(new NetworkEngineError('cleanup-unconfirmed'));
        else resolve();
      });
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)abort();else {deadline();write({version:1,action:'join',...bootstrap});}
    });
  }
}
