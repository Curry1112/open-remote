import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {dirname} from 'node:path';
import {defaultConfig,validateConfig,validateServerUrl} from './index.ts';
import type {LocalConfig,User} from './types.ts';

export interface StoredState {
  config: LocalConfig; user: User | null; token: string | null;
  deviceId: string | null; deviceToken: string | null; deviceOwnerId: string | null;
  ownedDeviceRemoved?: boolean;
  consumedSessions?: {serverUrl: string; userId: string; sessionId: string}[];
}
interface Protector {
  isEncryptionAvailable(): boolean;
  encryptString(value:string): Buffer;
  decryptString(value:Buffer): string;
}

export class SecureStore {
  private pending: Promise<void> = Promise.resolve();
  constructor(private path: string, private protector: Protector) {}
  async load(): Promise<StoredState> {
    let buffer: Buffer;
    try {buffer=await readFile(this.path);}
    catch(error:any) {
      if (error.code==='ENOENT') return {config:defaultConfig(),user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null,consumedSessions:[]};
      throw error;
    }
    try {
      if (!this.protector.isEncryptionAvailable()) throw new Error('OS encryption unavailable');
      const data=JSON.parse(this.protector.decryptString(buffer));
      data.config=validateConfig(data.config);
      for (const key of ['token','deviceId','deviceToken','deviceOwnerId']) if (data[key]!==null && typeof data[key]!=='string') throw new Error('Invalid credentials');
      if (data.user!==null && (typeof data.user?.id!=='string'||typeof data.user?.username!=='string')) throw new Error('Invalid user');
      if (data.ownedDeviceRemoved!==undefined && typeof data.ownedDeviceRemoved!=='boolean') throw new Error('Invalid device removal state');
      if (data.consumedSessions===undefined) data.consumedSessions=[];
      if (!Array.isArray(data.consumedSessions)) throw new Error('Invalid consumed sessions');
      for (const session of data.consumedSessions) {
        if (!session || typeof session!=='object' || validateServerUrl(session.serverUrl)!==session.serverUrl
          || typeof session.userId!=='string' || session.userId.length<1 || session.userId.length>64
          || typeof session.sessionId!=='string' || session.sessionId.length<1 || session.sessionId.length>64) throw new Error('Invalid consumed session');
      }
      return data;
    } catch {throw new Error('本机配置解密失败，请恢复原 Windows 用户或备份；原文件未被覆盖。');}
  }
  async save(data: StoredState): Promise<void> {
    if (!this.protector.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，拒绝明文保存。');
    const encrypted=this.protector.encryptString(JSON.stringify(data));
    const write=this.pending.then(async()=>{
      await mkdir(dirname(this.path),{recursive:true});
      await writeFile(`${this.path}.tmp`,encrypted,{mode:0o600});
      await rename(`${this.path}.tmp`,this.path);
    });
    this.pending=write.catch(()=>{});
    return write;
  }
}
