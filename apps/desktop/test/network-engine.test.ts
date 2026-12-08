import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import type {ChildProcessWithoutNullStreams,SpawnOptionsWithoutStdio} from 'node:child_process';
import {NetworkEngine,parseNetworkBrokerLocation,type NetworkObservation} from '../src/network-engine.ts';

const bootstrap={networkName:'open-remote-test',networkSecret:Buffer.alloc(32,7).toString('base64url'),bootstrapPeers:['tcp://relay.example.test:11010']};
const packet=(value:unknown)=>{const body=Buffer.from(JSON.stringify(value)),prefix=Buffer.alloc(4);prefix.writeUInt32LE(body.length);return Buffer.concat([prefix,body]);};
const state=(status:string,sequence:number,address:string|null=null,error:string|null=null)=>({version:1,status,sequence,address,error});

function fixture() {
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>{child.emit('close',1);return true;}});
  const launched=Promise.withResolvers<void>();
  const input:Buffer[]=[];
  child.stdin.on('data',chunk=>input.push(Buffer.from(chunk)));
  let invocation:{file:string;args:string[];options:SpawnOptionsWithoutStdio}|undefined;
  const engine=new NetworkEngine(async()=> 'C:\\Program Files\\Open Remote Network\\network-helper.exe',(file,args,options)=>{
    invocation={file,args,options};launched.resolve();return child as unknown as ChildProcessWithoutNullStreams;
  });
  return {child,engine,input,launched:launched.promise,invocation:()=>invocation};
}

test('network engine keeps bootstrap on framed stdin and accepts fragmented observed states',async()=>{
  const f=fixture(),abort=new AbortController(),observations:NetworkObservation[]=[];
  const running=f.engine.run(bootstrap,abort.signal,value=>observations.push(value));
  await f.launched;
  const frame=packet(state('ready',1,'10.126.126.2'));
  for(const byte of frame)f.child.stdout.write(Buffer.from([byte]));
  assert.deepEqual(observations,[{status:'ready',address:'10.126.126.2',error:null}]);
  const {file,args,options}=f.invocation()!;
  assert.equal(file,'C:\\Program Files\\Open Remote Network\\network-helper.exe');
  assert.deepEqual(args,['join-v1']);
  assert.equal(options.shell,false);assert.equal(options.windowsHide,true);
  assert.equal(JSON.stringify({args,options}).includes(bootstrap.networkSecret),false);
  const bytes=Buffer.concat(f.input),size=bytes.readUInt32LE();
  assert.deepEqual(JSON.parse(bytes.subarray(4,4+size).toString()),{version:1,action:'join',...bootstrap});
  abort.abort();
  assert.equal(f.child.stdin.writableEnded,true);
  f.child.stdout.write(packet(state('stopped',2)));
  f.child.emit('close',0);
  await running;
  assert.equal(observations.at(-1)?.status,'stopped');
});

for(const [name,body] of [
  ['duplicate fields','{"version":1,"status":"waiting","sequence":1,"sequence":2,"address":null,"error":null}'],
  ['unknown fields',JSON.stringify({...state('waiting',1),networkSecret:bootstrap.networkSecret})],
  ['ready without an address',JSON.stringify(state('ready',1))],
  ['IPv6 ready',JSON.stringify(state('ready',1,'::1'))],
  ['error text',JSON.stringify(state('failed',1,null,bootstrap.networkSecret))],
  ['waiting with an address',JSON.stringify(state('waiting',1,'10.0.0.1'))],
  ['invalid state',JSON.stringify(state('authenticated',1))],
] as const)test(`network engine rejects ${name} without exposing payload`,async()=>{
  const f=fixture(),abort=new AbortController();
  const running=f.engine.run(bootstrap,abort.signal,()=>{});
  const rejected=assert.rejects(running,error=>error instanceof Error&&!error.message.includes(bootstrap.networkSecret)&&/协议|清理/.test(error.message));
  await f.launched;
  const data=Buffer.from(body),prefix=Buffer.alloc(4);prefix.writeUInt32LE(data.length);
  f.child.stdout.write(Buffer.concat([prefix,data]));
  await rejected;
});

test('network engine rejects an oversized prefix before buffering its body',async()=>{
  const f=fixture(),abort=new AbortController();
  const running=f.engine.run(bootstrap,abort.signal,()=>{}),rejected=assert.rejects(running,/协议|清理/);
  await f.launched;
  const prefix=Buffer.alloc(4);prefix.writeUInt32LE(513);f.child.stdout.write(prefix);
  await rejected;
});

test('network engine rejects stale states and abnormal exit, discarding native diagnostics',async()=>{
  const f=fixture(),abort=new AbortController(),observations:NetworkObservation[]=[];
  const running=f.engine.run(bootstrap,abort.signal,value=>observations.push(value)),rejected=assert.rejects(running,/协议|清理/);
  await f.launched;
  f.child.stderr.write(bootstrap.networkSecret);
  f.child.stdout.write(packet(state('waiting',2)));
  f.child.stdout.write(packet(state('ready',1,'10.126.126.2')));
  await rejected;
  assert.equal(observations.some(value=>value.status==='ready'),false);
  const next=fixture();
  const exited=next.engine.run(bootstrap,new AbortController().signal,()=>{}),failed=assert.rejects(exited,/清理|退出/);
  await next.launched;next.child.emit('close',0);await failed;
});

test('cancel before resolving the fixed broker path never starts a process',async()=>{
  const path=Promise.withResolvers<string>(),abort=new AbortController();let launched=false;
  const engine=new NetworkEngine(()=>path.promise,()=>{launched=true;throw new Error('must not start');});
  const running=engine.run(bootstrap,abort.signal,()=>{});
  abort.abort();path.resolve('C:\\Program Files\\Open Remote Network\\network-helper.exe');
  await assert.rejects(running,/取消/);assert.equal(launched,false);
});

test('network engine revalidates materials and never launches on invalid input',async()=>{
  const f=fixture();
  await assert.rejects(f.engine.run({...bootstrap,bootstrapPeers:['tcp://@relay.test:1']},new AbortController().signal,()=>{}),/加入材料/);
  assert.equal(f.invocation(),undefined);
});

test('network broker location accepts only the checked local installation response',()=>{
  const path='C:\\Program Files\\Open Remote Network\\network-helper.exe';
  assert.equal(parseNetworkBrokerLocation(JSON.stringify({version:1,path})+'\n'),path);
  for(const value of [JSON.stringify({version:1,path:'network-helper.exe'}),JSON.stringify({version:1,path:'\\\\server\\share\\network-helper.exe'}),
    JSON.stringify({version:1,path:'C:\\Program Files\\Open Remote Network\\..\\network-helper.exe'}),
    JSON.stringify({version:1,path,secret:'hidden'}),'{}','{"version":1,"version":1,"path":"ignored"}', 'x'.repeat(2049)]) {
    assert.throws(()=>parseNetworkBrokerLocation(value),/组件/);
  }
});
