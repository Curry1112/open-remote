import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createConnection,createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';

export async function startFileRelay(binary:string) {
  const listeners=[createServer(),createServer()];
  const ports:number[]=[];
  try {
    for(const listener of listeners) {
      await new Promise<void>((resolve,reject)=>{listener.once('error',reject);listener.listen(0,'127.0.0.1',resolve);});
      const address=listener.address();assert.ok(address&&typeof address!=='string');ports.push(address.port);
    }
  } finally {await Promise.all(listeners.filter(listener=>listener.listening).map(listener=>new Promise<void>((resolve,reject)=>listener.close(error=>error?reject(error):resolve()))));}
  const password=randomBytes(32).toString('hex');
  const child=spawn(binary,['relay'],{shell:false,windowsHide:true,stdio:'ignore',env:{
    ...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),
    FILE_RELAY_HOST:'127.0.0.1',FILE_RELAY_PORTS:ports.join(','),FILE_RELAY_PASSWORD:password,
  }});
  let failure:Error|undefined;
  child.on('error',error=>{failure=error;});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  const close=async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await closed;};
  try {
    let ready=false;
    for(let index=0;index<100&&!ready;index++) {
      if(failure||child.exitCode!==null)throw new Error('Private test relay failed to start');
      ready=await new Promise<boolean>(resolve=>{
        const socket=createConnection({host:'127.0.0.1',port:ports[0]});
        socket.setTimeout(100);socket.once('connect',()=>{socket.destroy();resolve(true);});
        socket.once('error',()=>resolve(false));socket.once('timeout',()=>{socket.destroy();resolve(false);});
      });
      if(!ready)await delay(100);
    }
    assert.ok(ready,'Private test relay did not listen within ten seconds');
    return {address:`127.0.0.1:${ports[0]}`,password,close};
  } catch(error) {await close();throw error;}
}
