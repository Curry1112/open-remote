import {randomInt,randomUUID} from 'node:crypto';
import {platform} from 'node:os';
import {basename} from 'node:path';
import {moonlightArgs,validateAddress,validateConfig} from '@open-remote/core';
import type {AuditEvent,ClipboardMessage,Device,Diagnostics,FileTask,FileTransfer,LocalConfig,LocalState,Session,User} from '@open-remote/core';
import type {StoredState} from '../../../packages/core/src/secure-store.ts';
import type {FileCredentials,FileEngine} from './file-engine.ts';

interface EngineProcess { terminate():void; onExit(callback:(code:number|null,error?:Error)=>void):void }
interface Options {
  store:{load():Promise<StoredState>;save(data:StoredState):Promise<void>};
  inspect(config:LocalConfig):Promise<Diagnostics>;
  execute(file:string,args:string[],timeout?:number):Promise<string>;
  launch(file:string,args:string[]):EngineProcess;
  files?:Pick<FileEngine,'prepare'|'receive'>;
}
type FileJob={localId:string;view:FileTask;abort:AbortController;done:Promise<void>;transfer:FileTransfer|null;published:boolean};
class ApiFailure extends Error {constructor(readonly status:number,message:string){super(message);}}

export class Controller {
  private saved!:StoredState;
  private devices:Device[]=[];
  private sessions:Session[]=[];
  private incoming:Session[]=[];
  private clipboard:ClipboardMessage[]=[];
  private files:FileTransfer[]=[];
  private filesAvailable=false;
  private fileJob:FileJob|null=null;
  private diagnostics:Diagnostics={components:[],peers:[],warnings:[]};
  private operation:LocalState['operation']=null;
  private child:EngineProcess|null=null;
  private activeSessionId:string|null=null;
  private lastError:string|null=null;
  private fileNotice:string|null=null;
  private connected=false;
  private lastHeartbeat=0;
  private refreshing:Promise<void>|null=null;
  constructor(private options:Options) {}

  async initialize():Promise<void> {
    this.saved=await this.options.store.load();
    this.diagnostics=await this.options.inspect(this.saved.config);
    await this.refresh(true);
  }
  private endedLocally(id:string):boolean {
    return id!==this.activeSessionId&&!!this.saved.consumedSessions?.some(record=>record.sessionId===id&&
      record.serverUrl===this.saved.config.serverUrl&&record.userId===this.saved.user?.id);
  }
  snapshot():LocalState {
    return structuredClone({config:this.saved.config,user:this.saved.user,deviceId:this.saved.deviceId,
      devices:this.devices,sessions:this.sessions,incoming:this.incoming,clipboard:this.clipboard,diagnostics:this.diagnostics,
      filesAvailable:this.filesAvailable,files:this.files,fileTask:this.fileJob?.view??null,
      operation:this.operation,lastError:this.lastError??(this.sessions.some(session=>this.endedLocally(session.id))
        ?'本机会话已结束，服务器状态尚未同步。重新申请连接可重试结束旧会话。':this.fileNotice),connected:this.connected});
  }
  private async api<T>(path:string,method='GET',body?:unknown,device=false,tokenOverride?:string):Promise<T> {
    const token=tokenOverride??(device?this.saved.deviceToken:this.saved.token);
    let response:Response;
    try {response=await fetch(`${this.saved.config.serverUrl}/v1${path}`,{
      method,redirect:'error',signal:AbortSignal.timeout(10_000),
      headers:{...(body!==undefined?{'Content-Type':'application/json'}:{}),...(token?{Authorization:`Bearer ${token}`}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{}),
    });} catch {throw new Error('无法连接管理服务，请检查地址、TLS 证书与服务器状态。');}
    const data=await response.json() as any;
    if(!response.ok)throw new ApiFailure(response.status,typeof data.message==='string'?data.message:'管理服务请求失败');
    return data as T;
  }
  async refresh(forceHeartbeat=false):Promise<LocalState> {
    if(!this.refreshing) {
      this.refreshing=this.sync(forceHeartbeat).finally(()=>{this.refreshing=null;});
    }
    await this.refreshing;
    return this.snapshot();
  }
  private async sync(forceHeartbeat:boolean):Promise<void> {
    const observedFile=this.fileJob?.transfer?.id;
    const serverUrl=this.saved.config.serverUrl,userId=this.saved.user?.id;
    try {
      if(this.saved.deviceId&&this.saved.deviceToken&&(forceHeartbeat||Date.now()-this.lastHeartbeat>=10_000)) {
        try {
          const result=await this.api<{requests:Session[]}>(`/devices/${encodeURIComponent(this.saved.deviceId)}/heartbeat`,'POST',{},true);
          this.incoming=result.requests;
          this.lastHeartbeat=Date.now();
        } catch(error) {
          if(error instanceof ApiFailure&&error.status===401) {
            this.saved.deviceId=null;this.saved.deviceToken=null;this.saved.deviceOwnerId=null;this.incoming=[];
            await this.options.store.save(this.saved);
            this.lastError='本机设备授权已失效，请重新登记。';
          } else throw error;
        }
      }
      if(!this.saved.token) {this.connected=false;this.clipboard=[];this.files=[];this.filesAvailable=false;this.abortFile();return;}
      const [{devices},{sessions},userInbox,deviceInbox,userFiles,deviceFiles]=await Promise.all([
        this.api<{devices:Device[]}>('/devices'),this.api<{sessions:Session[]}>('/sessions'),
        this.api<{messages:ClipboardMessage[]}>('/clipboard'),
        this.saved.deviceId&&this.saved.deviceToken?this.api<{messages:ClipboardMessage[]}>('/clipboard','GET',undefined,true):Promise.resolve({messages:[]}),
        this.api<{available:boolean;transfers:FileTransfer[]}>('/files'),
        this.saved.deviceId&&this.saved.deviceToken?this.api<{available:boolean;transfers:FileTransfer[]}>('/files','GET',undefined,true):Promise.resolve({available:false,transfers:[]}),
      ]);
      const confirmedEnded=new Set(sessions.filter(session=>session.status!=='approved').map(session=>session.id));
      for(const session of sessions)if(session.status==='approved'&&this.endedLocally(session.id))session.status='ended';
      this.devices=devices;this.sessions=sessions;this.connected=true;this.lastError=null;
      this.clipboard=[...userInbox.messages,...deviceInbox.messages];
      this.files=[...userFiles.transfers,...deviceFiles.transfers];
      this.filesAvailable=userFiles.available&&!!this.options.files;
      const job=this.fileJob;
      if(job) {
        const session=sessions.find(s=>s.id===job.view.sessionId&&s.status==='approved');
        const transfer=this.files.find(f=>f.id===job.transfer?.id&&f.direction===job.view.direction);
        if(!session||!devices.some(d=>d.id===session.deviceId&&d.online)||
          (observedFile&&observedFile===job.transfer?.id&&(!transfer||!['offered','transferring'].includes(transfer.status))))this.abortFile();
      }
      if(this.activeSessionId&&!sessions.some(s=>s.id===this.activeSessionId&&s.status==='approved'&&devices.some(d=>d.id===s.deviceId&&d.online)))this.terminate();
      const records=this.saved.consumedSessions??[];
      const retained=records.filter(record=>record.serverUrl!==serverUrl||record.userId!==userId||!confirmedEnded.has(record.sessionId));
      if(retained.length!==records.length) {this.saved.consumedSessions=retained;await this.options.store.save(this.saved);}
    } catch(error) {
      this.connected=false;
      this.clipboard=[];
      this.files=[];this.filesAvailable=false;this.abortFile();
      this.lastError=error instanceof Error?error.message:'服务同步失败';
      this.terminate();
      if(error instanceof ApiFailure&&error.status===401) {
        this.saved.token=null;this.saved.user=null;this.devices=[];this.sessions=[];
        await this.options.store.save(this.saved);
      }
    }
  }
  async saveConfig(input:LocalConfig):Promise<LocalState> {
    const config=validateConfig(input);
    if(this.saved.deviceId&&!this.saved.token&&(['deviceName','address','network'] as const).some(key=>config[key]!==this.saved.config[key])) {
      throw new Error('请先登录原账号后修改本机设备名称、地址或网络。');
    }
    // Executable paths are changed only by the native file picker, never by renderer input.
    for(const id of ['moonlight','sunshine','easytier','tailscale'] as const)config[`${id}Path`]=this.saved.config[`${id}Path`];
    if(config.serverUrl!==this.saved.config.serverUrl) {
      if(this.saved.deviceId)throw new Error('请先移除本机设备，再更换管理服务，避免遗留设备凭据。');
      if(this.saved.token)await this.logout();
    }
    if(this.saved.deviceId&&this.saved.token) {
      validateAddress(config.address);
      await this.api(`/devices/${encodeURIComponent(this.saved.deviceId)}`,'PATCH',{name:config.deviceName,address:config.address,network:config.network});
    }
    this.saved.config=config;
    await this.options.store.save(this.saved);
    return this.refresh(true);
  }
  async setComponent(id:'moonlight'|'sunshine'|'easytier'|'tailscale',path:string):Promise<LocalState> {
    this.saved.config[`${id}Path`]=path;
    await this.options.store.save(this.saved);
    return this.diagnose();
  }
  async authenticate(input:{mode:'login'|'register';username:string;password:string;inviteCode?:string}):Promise<LocalState> {
    if(!['login','register'].includes(input.mode))throw new Error('无效登录操作');
    const result=await this.api<{token:string;user:User}>(`/auth/${input.mode}`,'POST',{
      username:input.username,password:input.password,...(input.mode==='register'?{inviteCode:input.inviteCode}:{}),
    });
    if(this.saved.deviceOwnerId&&this.saved.deviceOwnerId!==result.user.id) {
      await this.api('/auth/logout','POST',{},false,result.token);
      throw new Error('请先登录原账户移除本机设备，再切换所属账户。');
    }
    this.saved.token=result.token;this.saved.user=result.user;this.lastError=null;
    await this.options.store.save(this.saved);
    return this.refresh(true);
  }
  async logout():Promise<LocalState> {
    await this.shutdown();
    if(this.saved.token) {
      try {await this.api('/auth/logout','POST',{});} catch {this.lastError='已清除本机登录；服务不可达，服务器令牌将按到期时间失效。';}
    }
    this.saved.user=null;this.saved.token=null;this.devices=[];this.sessions=[];this.clipboard=[];this.files=[];this.filesAvailable=false;this.fileNotice=null;this.connected=false;
    await this.options.store.save(this.saved);
    return this.snapshot();
  }
  async enroll():Promise<LocalState> {
    if(!this.saved.token)throw new Error('请先登录');
    if(this.saved.deviceId)throw new Error('本机已经登记');
    const c=this.saved.config;validateAddress(c.address);
    const result=await this.api<{device:Device;deviceToken:string}>('/devices','POST',{name:c.deviceName,address:c.address,network:c.network,platform:platform()});
    this.saved.deviceId=result.device.id;this.saved.deviceToken=result.deviceToken;this.saved.deviceOwnerId=result.device.ownerId;
    await this.options.store.save(this.saved);
    return this.refresh(true);
  }
  async share(id:string):Promise<{code:string;expiresAt:string}> {
    return this.api(`/devices/${encodeURIComponent(id)}/share`,'POST',{expiresInMinutes:10});
  }
  async claim(code:string):Promise<LocalState> {
    if(typeof code!=='string'||code.length>128)throw new Error('分享码无效');
    await this.api('/devices/claim','POST',{code:code.trim()});
    return this.refresh();
  }
  async revoke(id:string):Promise<LocalState> {await this.api(`/devices/${encodeURIComponent(id)}/access`,'DELETE');return this.refresh(true);}
  async remove(id:string):Promise<LocalState> {
    await this.api(`/devices/${encodeURIComponent(id)}`,'DELETE');
    if(this.saved.deviceId===id){this.saved.deviceId=null;this.saved.deviceToken=null;this.saved.deviceOwnerId=null;this.incoming=[];await this.options.store.save(this.saved);}
    return this.refresh(true);
  }
  async request(id:string):Promise<LocalState> {
    for(const session of this.sessions)if(session.deviceId===id&&this.endedLocally(session.id))await this.endSession(session.id);
    await this.api('/sessions','POST',{deviceId:id});return this.refresh();
  }
  async decide(id:string,approve:boolean):Promise<LocalState> {
    if(typeof approve!=='boolean')throw new Error('批准操作无效');
    const device=this.incoming.some(s=>s.id===id);
    await this.api(`/sessions/${encodeURIComponent(id)}/decision`,'POST',{approve},device);
    return this.refresh(true);
  }
  private async approved(id:string):Promise<{device:Device;session:Session}> {
    await this.refresh();
    const device=this.devices.find(d=>d.id===id);
    const session=this.sessions.find(s=>s.deviceId===id&&s.requesterId===this.saved.user?.id&&s.status==='approved');
    if(!this.connected||!device||!session)throw new Error('请先申请连接，并等待被控端批准。');
    if(!device.online)throw new Error('被控设备离线');
    validateAddress(device.address);
    return {device,session};
  }
  private moonlight():string {
    const component=this.diagnostics.components.find(c=>c.id==='moonlight'&&c.installed);
    if(!component)throw new Error('未找到 Moonlight，请在组件诊断中选择已安装的 Moonlight.exe。');
    return component.path;
  }
  async listApps(id:string):Promise<string[]> {
    const {device}=await this.approved(id);
    const output=await this.options.execute(this.moonlight(),moonlightArgs('list',device.address),20_000);
    return output.split(/\r?\n/).filter(line=>line.trim().length>0);
  }
  private async launch(id:string,kind:'pair'|'stream'):Promise<LocalState> {
    if(this.child)throw new Error('请先结束当前配对或串流');
    const {device,session}=await this.approved(id);
    const pin=kind==='pair'?String(randomInt(1000,10000)):undefined;
    const args=moonlightArgs(kind,device.address,this.saved.config.profile);
    if(pin)args.push('--pin',pin);
    const executable=this.moonlight();
    const record={serverUrl:this.saved.config.serverUrl,userId:this.saved.user!.id,sessionId:session.id};
    const records=this.saved.consumedSessions??=[];
    if(!records.some(item=>item.serverUrl===record.serverUrl&&item.userId===record.userId&&item.sessionId===record.sessionId))records.push(record);
    // Reserve the session while saving so concurrent file-task refreshes can still use it.
    this.activeSessionId=session.id;
    let child:EngineProcess;
    try {
      await this.options.store.save(this.saved);
      if(this.saved.config.serverUrl!==record.serverUrl||this.saved.user?.id!==record.userId||!this.connected||this.activeSessionId!==session.id||
        !this.sessions.some(item=>item.id===session.id&&item.status==='approved')||!this.devices.some(item=>item.id===id&&item.online)) {
        throw new Error('会话批准已失效，请重新申请连接。');
      }
      child=this.options.launch(executable,args);
    } catch(error) {if(this.activeSessionId===session.id)this.terminate();throw error;}
    this.child=child;this.operation={kind,deviceId:id,...(pin?{pin}:{})};
    child.onExit((code,error)=>{
      if(this.child!==child)return;
      this.child=null;this.operation=null;
      if(error||code!==0)this.lastError='Moonlight 未正常完成，请检查配对、组网地址及上游串流统计。';
      if(kind==='stream') {
        const active=this.activeSessionId;this.activeSessionId=null;
        if(active)void this.endSession(active).catch(()=>{this.lastError='串流已退出，但会话结束状态尚未同步。';});
      }
    });
    return this.snapshot();
  }
  async pair(id:string):Promise<LocalState>{return this.launch(id,'pair');}
  async stream(id:string):Promise<LocalState>{return this.launch(id,'stream');}
  private terminate():void {
    const child=this.child;this.child=null;this.operation=null;this.activeSessionId=null;
    child?.terminate();
  }
  private async endSession(id:string):Promise<void> {
    const session=this.sessions.find(item=>item.id===id);
    if(session)session.status='ended';
    if(this.fileJob?.view.sessionId===id)this.abortFile();
    await this.api(`/sessions/${encodeURIComponent(id)}/end`,'POST',{});
  }
  async stop():Promise<LocalState> {
    const active=this.activeSessionId;this.terminate();
    if(active)try {await this.endSession(active);} catch {this.lastError='本机串流已结束，服务器会话状态尚未同步。';}
    return this.snapshot();
  }
  async sendClipboard(sessionId:string,text:string):Promise<LocalState> {
    await this.refresh();
    const session=this.sessions.find(item=>item.id===sessionId);
    if(!this.connected||!this.saved.user||!session||session.status!=='approved')throw new Error('请先登录并等待会话批准。');
    if(!this.devices.some(device=>device.id===session.deviceId&&device.online))throw new Error('被控设备离线');
    const host=session.deviceId===this.saved.deviceId;
    if(!host&&session.requesterId!==this.saved.user.id)throw new Error('仅允许本机会话参与方交换剪贴板文本。');
    await this.api(`/sessions/${encodeURIComponent(sessionId)}/clipboard`,'POST',{text},host);
    return this.refresh();
  }
  private clipboardMessage(id:string):ClipboardMessage {
    const message=this.clipboard.find(item=>item.id===id);
    if(!this.connected||!this.saved.token||!message)throw new Error('剪贴板消息已失效或不在本机收件箱。');
    return message;
  }
  async takeClipboard(id:string):Promise<string> {
    const message=this.clipboardMessage(id);
    const {text}=await this.api<{text:string}>(`/clipboard/${encodeURIComponent(id)}/take`,'POST',{},message.from==='requester');
    this.clipboard=this.clipboard.filter(item=>item.id!==id);
    return text;
  }
  async dismissClipboard(id:string):Promise<LocalState> {
    const message=this.clipboardMessage(id);
    await this.api(`/clipboard/${encodeURIComponent(id)}`,'DELETE',undefined,message.from==='requester');
    this.clipboard=this.clipboard.filter(item=>item.id!==id);
    return this.refresh();
  }
  private fileSession(id:string):Session {
    const session=this.sessions.find(item=>item.id===id&&item.status==='approved');
    if(!this.connected||!this.saved.user||!session)throw new Error('请先登录并等待会话批准。');
    if(!this.devices.some(device=>device.id===session.deviceId&&device.online))throw new Error('被控设备离线');
    if(session.deviceId!==this.saved.deviceId&&session.requesterId!==this.saved.user.id)throw new Error('仅允许本机会话参与方传输文件。');
    return session;
  }
  private fileEntry(id:string,direction?:FileTransfer['direction']):FileTransfer {
    const entry=this.files.find(item=>item.id===id&&(!direction||item.direction===direction));
    if(!entry)throw new Error('文件任务已失效或不属于本机。');
    this.fileSession(entry.sessionId);
    return entry;
  }
  private fileApi<T>(transfer:FileTransfer,action:string):Promise<T> {
    const device=(transfer.direction==='send')===(transfer.from==='host');
    return this.api<T>(`/files/${encodeURIComponent(transfer.id)}/${action}`,'POST',{},device);
  }
  private abortFile():void {this.fileJob?.abort.abort();}
  private beginFile(view:FileTask,work:(job:FileJob)=>Promise<void>):LocalState {
    if(!this.options.files||!this.filesAvailable)throw new Error('文件服务未启用或传输组件不可用。');
    if(this.fileJob)throw new Error('请先完成或取消当前文件传输。');
    this.fileNotice=null;
    const job:FileJob={localId:view.id,view,abort:new AbortController(),done:Promise.resolve(),transfer:null,published:false};
    this.fileJob=job;
    job.done=Promise.resolve().then(()=>work(job)).catch(async()=>{
      if(job.published) {this.fileNotice='文件已保存到所选目录，但完成状态尚未同步。';return;}
      if(!job.abort.signal.aborted)this.lastError='文件传输未完成：请检查中继、文件校验及目标目录；已有同名文件不会被覆盖。';
      if(job.transfer)await this.fileApi(job.transfer,job.abort.signal.aborted?'cancel':'fail').catch(()=>{});
    }).finally(()=>{if(this.fileJob===job)this.fileJob=null;});
    return this.snapshot();
  }
  async sendFile(sessionId:string,source:string):Promise<LocalState> {
    await this.refresh();
    const session=this.fileSession(sessionId);
    return this.beginFile({id:randomUUID(),sessionId,name:basename(source),direction:'send',phase:'preparing'},async job=>{
      const prepared=await this.options.files!.prepare(source,job.abort.signal);
      try {
        await this.refresh();this.fileSession(sessionId);job.abort.signal.throwIfAborted();
        const result=await this.api<{transfer:FileTransfer}>(`/sessions/${encodeURIComponent(sessionId)}/files`,'POST',
          {name:prepared.name,size:prepared.size,sha256:prepared.sha256},session.deviceId===this.saved.deviceId);
        job.transfer=result.transfer;job.view.id=result.transfer.id;job.view.name=prepared.name;
        job.abort.signal.throwIfAborted();
        const credentials=await this.fileApi<FileCredentials>(result.transfer,'start');
        job.abort.signal.throwIfAborted();job.view.phase='running';
        await prepared.send(credentials,job.abort.signal);
      } finally {await prepared.dispose();}
    });
  }
  async receiveFile(id:string,directory:string):Promise<LocalState> {
    await this.refresh();
    const transfer=this.fileEntry(id,'receive');
    if(transfer.status!=='offered')throw new Error('文件任务已失效，不能再次接收。');
    return this.beginFile({id,sessionId:transfer.sessionId,name:transfer.name,direction:'receive',phase:'running'},async job=>{
      job.transfer=transfer;
      const credentials=await this.fileApi<FileCredentials>(transfer,'accept');
      job.abort.signal.throwIfAborted();
      await this.options.files!.receive(directory,transfer,credentials,job.abort.signal,async()=>{
        job.view.phase='verifying';
        if(this.refreshing)await this.refreshing;
        await this.refresh();
        const current=this.fileEntry(id,'receive');
        if(current.status!=='transferring')throw new Error('文件会话已失效');
        job.abort.signal.throwIfAborted();
      });
      job.published=true;
      await this.fileApi(transfer,'finish');
    });
  }
  async declineFile(id:string):Promise<LocalState> {
    await this.refresh();
    await this.fileApi(this.fileEntry(id,'receive'),'decline');
    return this.refresh();
  }
  async cancelFile(id:string):Promise<LocalState> {
    const job=this.fileJob?.view.id===id||this.fileJob?.localId===id?this.fileJob:null;
    if(job) {
      job.abort.abort();
      if(job.transfer)await this.fileApi(job.transfer,'cancel').catch(()=>{});
      await job.done;
    } else {
      await this.refresh();
      await this.fileApi(this.fileEntry(id),'cancel');
    }
    return this.refresh();
  }
  async shutdown():Promise<void> {
    const job=this.fileJob;
    this.abortFile();
    if(job)await job.done;
    await this.stop();
  }
  async diagnose():Promise<LocalState>{this.diagnostics=await this.options.inspect(this.saved.config);return this.snapshot();}
  async audit():Promise<AuditEvent[]>{return (await this.api<{events:AuditEvent[]}>('/audit')).events;}
}
