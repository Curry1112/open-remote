import {spawn,type ChildProcessWithoutNullStreams,type SpawnOptionsWithoutStdio} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants,createWriteStream} from 'node:fs';
import {link,lstat,mkdtemp,open,readdir,realpath,rm,stat,type FileHandle} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Transform,Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

export interface FileCredentials {
  secret:string;
  relay:{address:string;password:string};
}
export interface PreparedFile {
  name:string;
  size:number;
  sha256:string;
  send(credentials:FileCredentials,signal:AbortSignal):Promise<void>;
  dispose():Promise<void>;
}

type Offer={name:string;size:number;sha256:string};
type Launch=(file:string,args:string[],options:SpawnOptionsWithoutStdio)=>ChildProcessWithoutNullStreams;
type Request={mode:'send'|'receive';path:string;name:string;size:number}&FileCredentials;
const maximumSize=2*1024**3;
class FileError extends Error {}

function checkCancelled(signal:AbortSignal) {
  if(signal.aborted)throw new DOMException('文件传输已取消','AbortError');
}

function checkName(name:string) {
  const folded=name.toUpperCase().toLowerCase().replace(/^(.+)~[0-9]+$/,'.$1');
  const stem=name.split('.')[0].trimEnd().toUpperCase();
  if(!name||Buffer.byteLength(name,'utf8')>255||name!==name.normalize('NFC')||
    /[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/u.test(name)||/[<>:"/\\|?*]/.test(name)||/[. ]$/.test(name)||
    /^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/.test(stem)||
    folded==='.ssh'||folded==='.gnupg')throw new FileError('文件名不受支持，请使用安全的 Windows 文件名');
}

function checkOffer(offer:Offer) {
  checkName(offer.name);
  if(!Number.isSafeInteger(offer.size)||offer.size<0||offer.size>maximumSize)throw new FileError('文件大小必须在 0 到 2 GiB 之间');
  if(!/^[a-f0-9]{64}$/.test(offer.sha256))throw new FileError('文件 SHA-256 摘要无效');
}

function safeError(error:unknown,signal:AbortSignal,message:string) {
  checkCancelled(signal);
  return error instanceof FileError?error:new FileError(message);
}

async function openOrdinaryFile(path:string) {
  const original=await lstat(path);
  if(!original.isFile()||original.isSymbolicLink())throw new FileError('请选择一个普通文件，不支持目录或符号链接');
  const file=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
  try {
    const actual=await file.stat();
    if(!actual.isFile()||actual.ino!==original.ino||actual.dev!==original.dev)throw new FileError('所选文件已发生变化，请重新选择');
    return {file,info:actual};
  } catch(error) {await file.close();throw error;}
}

async function removeTemporaryDirectory(path:string,parent:string) {
  const target=resolve(path),boundary=resolve(parent);
  if(!isAbsolute(path)||dirname(target)!==boundary)throw new FileError('无法安全清理本次传输的临时目录');
  try {
    const info=await lstat(target);
    if(!info.isDirectory()||info.isSymbolicLink())throw new FileError('无法安全清理本次传输的临时目录');
  } catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  await rm(target,{recursive:true,force:true});
}

async function measure(file:FileHandle,signal:AbortSignal,target?:string) {
  const hash=createHash('sha256');
  let size=0;
  const count=(chunk:Buffer)=>{
    size+=chunk.length;
    if(size>maximumSize)throw new FileError('文件大小不能超过 2 GiB');
    hash.update(chunk);
  };
  if(target) {
    const meter=new Transform({transform(chunk:Buffer,_encoding,callback){
      try {count(chunk);callback(null,chunk);} catch(error) {callback(error as Error);}
    }});
    await pipeline(file.createReadStream({autoClose:false}),meter,createWriteStream(target,{flags:'wx',mode:0o600}),{signal});
  } else {
    const meter=new Writable({write(chunk:Buffer,_encoding,callback){
      try {count(chunk);callback();} catch(error) {callback(error as Error);}
    }});
    await pipeline(file.createReadStream({autoClose:false}),meter,{signal});
  }
  return {size,sha256:hash.digest('hex')};
}

export class FileEngine {
  constructor(private readonly binaryPath:string,private readonly launch:Launch=spawn) {
    if(!isAbsolute(binaryPath))throw new FileError('文件传输组件路径必须是绝对路径');
  }

  async prepare(source:string,signal:AbortSignal):Promise<PreparedFile> {
    let directory:string|undefined,parent:string|undefined;
    try {
      checkCancelled(signal);
      if(!isAbsolute(source))throw new FileError('请选择绝对路径的普通文件');
      const name=basename(source);checkName(name);
      const {file,info}=await openOrdinaryFile(source);
      let metadata:{size:number;sha256:string};
      try {
        if(info.size>maximumSize)throw new FileError('文件大小不能超过 2 GiB');
        parent=await realpath(tmpdir());
        directory=await mkdtemp(join(parent,'open-remote-send-'));
        metadata=await measure(file,signal,join(directory,name));
      } finally {await file.close();}
      checkCancelled(signal);
      const snapshot=join(directory,name),snapshotDirectory=directory,snapshotParent=parent!;
      let disposed=false;
      return {name,...metadata,
        send:async(credentials,sendSignal)=>{
          if(disposed)throw new FileError('发送快照已清理，请重新选择文件');
          await this.run({mode:'send',path:snapshot,name,size:metadata.size,secret:credentials.secret,relay:{address:credentials.relay.address,password:credentials.relay.password}},snapshotDirectory,sendSignal);
        },
        dispose:async()=>{
          try {await removeTemporaryDirectory(snapshotDirectory,snapshotParent);} catch {throw new FileError('无法清理发送快照');}
          disposed=true;
        },
      };
    } catch(error) {
      if(directory)await removeTemporaryDirectory(directory,parent!).catch(()=>{throw new FileError('无法清理发送快照');});
      throw safeError(error,signal,'无法准备所选文件');
    }
  }

  async receive(directory:string,offer:Offer,credentials:FileCredentials,signal:AbortSignal,beforePublish:()=>Promise<void>):Promise<void> {
    let staging:string|undefined,parent:string|undefined,published=false;
    try {
      checkCancelled(signal);checkOffer(offer);
      if(!isAbsolute(directory))throw new FileError('请选择已有的绝对路径文件夹');
      parent=await realpath(directory);
      if(!(await stat(parent)).isDirectory())throw new FileError('请选择已有文件夹');
      staging=await mkdtemp(join(parent,'.open-remote-transfer-'));
      await this.run({mode:'receive',path:staging,name:offer.name,size:offer.size,secret:credentials.secret,relay:{address:credentials.relay.address,password:credentials.relay.password}},staging,signal);
      checkCancelled(signal);
      const stagingInfo=await lstat(staging);
      if(!stagingInfo.isDirectory()||stagingInfo.isSymbolicLink())throw new FileError('接收临时目录无效');
      const entries=await readdir(staging,{withFileTypes:true});
      if(entries.length!==1||entries[0].name!==offer.name||!entries[0].isFile()||entries[0].isSymbolicLink())throw new FileError('接收结果必须只包含一个匹配的普通文件');
      const source=join(staging,offer.name);
      const {file,info}=await openOrdinaryFile(source);
      try {
        if(info.size!==offer.size)throw new FileError('接收文件的大小不符');
        const actual=await measure(file,signal);
        if(actual.size!==offer.size||actual.sha256!==offer.sha256)throw new FileError('接收文件的 SHA-256 摘要不符');
      } finally {await file.close();}
      try {await beforePublish();} catch {throw new FileError('保存前授权检查失败，文件未保存');}
      checkCancelled(signal);
      try {await link(source,join(parent,offer.name));} catch(error) {
        const code=(error as NodeJS.ErrnoException).code;
        if(code==='EEXIST')throw new FileError('目标文件已存在，不能覆盖');
        if(['EXDEV','ENOTSUP','EOPNOTSUPP','ENOSYS','EINVAL','EPERM','EACCES'].includes(code??''))throw new FileError('所选文件系统不支持硬链接或没有创建权限，无法安全保存文件');
        throw error;
      }
      published=true;
    } catch(error) {throw safeError(error,signal,'文件接收失败，文件未保存');}
    finally {
      if(staging)try {await removeTemporaryDirectory(staging,parent!);} catch {
        // Publication has already succeeded; the caller must report the saved file accurately.
        if(!published)throw new FileError('无法清理本次接收的临时目录');
      }
    }
  }

  private async run(request:Request,directory:string,signal:AbortSignal):Promise<void> {
    checkCancelled(signal);
    const input=JSON.stringify(request)+'\n';
    if(Buffer.byteLength(input,'utf8')>16*1024)throw new FileError('文件传输参数过长');
    const env:NodeJS.ProcessEnv={TEMP:directory,TMP:directory,TMPDIR:directory};
    if(process.platform==='win32')for(const key of ['SystemRoot','WINDIR'])if(process.env[key])env[key]=process.env[key];
    await new Promise<void>((resolve,reject)=>{
      let child:ChildProcessWithoutNullStreams;
      try {child=this.launch(this.binaryPath,[],{cwd:directory,env,shell:false,windowsHide:true,stdio:'pipe'});}
      catch {reject(new FileError('无法启动文件传输组件'));return;}
      let failed=false,cancelled=false,timedOut=false;
      const abort=()=>{cancelled=true;child.kill();};
      const timer=setTimeout(()=>{timedOut=true;child.kill();},60*60*1000);
      timer.unref();
      child.on('error',()=>{failed=true;});
      child.stdin.on('error',()=>{failed=true;});
      child.stdout.resume();child.stderr.resume();
      child.once('close',code=>{
        clearTimeout(timer);signal.removeEventListener('abort',abort);
        if(cancelled||signal.aborted)reject(new DOMException('文件传输已取消','AbortError'));
        else if(timedOut)reject(new FileError('文件传输超时'));
        else if(failed||code!==0)reject(new FileError('文件传输组件运行失败'));
        else resolve();
      });
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)abort();else child.stdin.end(input);
    });
  }
}
