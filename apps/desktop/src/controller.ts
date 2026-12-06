import {randomInt} from 'node:crypto';
import {platform} from 'node:os';
import {moonlightArgs,validateAddress,validateConfig} from '@open-remote/core';
import type {AuditEvent,ClipboardMessage,Device,Diagnostics,LocalConfig,LocalState,Session,User} from '@open-remote/core';
import type {StoredState} from '../../../packages/core/src/secure-store.ts';

interface EngineProcess { terminate():void; onExit(callback:(code:number|null,error?:Error)=>void):void }
interface Options {
  store:{load():Promise<StoredState>;save(data:StoredState):Promise<void>};
  inspect(config:LocalConfig):Promise<Diagnostics>;
  execute(file:string,args:string[],timeout?:number):Promise<string>;
  launch(file:string,args:string[]):EngineProcess;
}
class ApiFailure extends Error {constructor(readonly status:number,message:string){super(message);}}

export class Controller {
  private saved!:StoredState;
  private devices:Device[]=[];
  private sessions:Session[]=[];
  private incoming:Session[]=[];
  private clipboard:ClipboardMessage[]=[];
  private diagnostics:Diagnostics={components:[],peers:[],warnings:[]};
  private operation:LocalState['operation']=null;
  private child:EngineProcess|null=null;
  private activeSessionId:string|null=null;
  private lastError:string|null=null;
  private connected=false;
  private lastHeartbeat=0;
  private refreshing:Promise<void>|null=null;
  constructor(private options:Options) {}

  async initialize():Promise<void> {
    this.saved=await this.options.store.load();
    this.diagnostics=await this.options.inspect(this.saved.config);
    await this.refresh(true);
  }
  snapshot():LocalState {
    return structuredClone({config:this.saved.config,user:this.saved.user,deviceId:this.saved.deviceId,
      devices:this.devices,sessions:this.sessions,incoming:this.incoming,clipboard:this.clipboard,diagnostics:this.diagnostics,
      operation:this.operation,lastError:this.lastError,connected:this.connected});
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
      if(!this.saved.token) {this.connected=false;this.clipboard=[];return;}
      const [{devices},{sessions},userInbox,deviceInbox]=await Promise.all([
        this.api<{devices:Device[]}>('/devices'),this.api<{sessions:Session[]}>('/sessions'),
        this.api<{messages:ClipboardMessage[]}>('/clipboard'),
        this.saved.deviceId&&this.saved.deviceToken?this.api<{messages:ClipboardMessage[]}>('/clipboard','GET',undefined,true):Promise.resolve({messages:[]}),
      ]);
      this.devices=devices;this.sessions=sessions;this.connected=true;this.lastError=null;
      this.clipboard=[...userInbox.messages,...deviceInbox.messages];
      if(this.activeSessionId&&!sessions.some(s=>s.id===this.activeSessionId&&s.status==='approved'&&devices.some(d=>d.id===s.deviceId&&d.online)))this.terminate();
    } catch(error) {
      this.connected=false;
      this.clipboard=[];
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
    await this.stop();
    if(this.saved.token) {
      try {await this.api('/auth/logout','POST',{});} catch {this.lastError='已清除本机登录；服务不可达，服务器令牌将按到期时间失效。';}
    }
    this.saved.user=null;this.saved.token=null;this.devices=[];this.sessions=[];this.clipboard=[];this.connected=false;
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
  async request(id:string):Promise<LocalState> {await this.api('/sessions','POST',{deviceId:id});return this.refresh();}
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
    return output.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  }
  private async launch(id:string,kind:'pair'|'stream'):Promise<LocalState> {
    if(this.child)throw new Error('请先结束当前配对或串流');
    const {device,session}=await this.approved(id);
    const pin=kind==='pair'?String(randomInt(1000,10000)):undefined;
    const args=moonlightArgs(kind,device.address,this.saved.config.profile);
    if(pin)args.push('--pin',pin);
    const child=this.options.launch(this.moonlight(),args);
    this.child=child;this.activeSessionId=session.id;this.operation={kind,deviceId:id,...(pin?{pin}:{})};
    child.onExit((code,error)=>{
      if(this.child!==child)return;
      this.child=null;this.operation=null;
      if(error||code!==0)this.lastError='Moonlight 未正常完成，请检查配对、组网地址及上游串流统计。';
      if(kind==='stream') {
        const active=this.activeSessionId;this.activeSessionId=null;
        if(active)void this.api(`/sessions/${encodeURIComponent(active)}/end`,'POST',{}).catch(()=>{this.lastError='串流已退出，但会话结束状态尚未同步。';});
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
  async stop():Promise<LocalState> {
    const active=this.activeSessionId;this.terminate();
    if(active)try {await this.api(`/sessions/${encodeURIComponent(active)}/end`,'POST',{});} catch {this.lastError='本机串流已结束，服务器会话状态尚未同步。';}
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
  async diagnose():Promise<LocalState>{this.diagnostics=await this.options.inspect(this.saved.config);return this.snapshot();}
  async audit():Promise<AuditEvent[]>{return (await this.api<{events:AuditEvent[]}>('/audit')).events;}
}
