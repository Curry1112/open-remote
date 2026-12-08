import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {PassThrough} from 'node:stream';
import {setImmediate} from 'node:timers/promises';
import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {NetworkEngine,type NetworkObservation} from '../src/network-engine.ts';

const bootstrap={networkName:'revocation-test',networkSecret:Buffer.alloc(32,8).toString('base64url'),bootstrapPeers:['tcp://relay.example.test:11010']};
function packet(value:unknown) {
  const body=Buffer.from(JSON.stringify(value)),prefix=Buffer.alloc(4);prefix.writeUInt32LE(body.length);
  return Buffer.concat([prefix,body]);
}

for(const reason of ['protocol','EOF'] as const)test(`${reason} revokes a ready observation before broker close`,async()=>{
  const started=Promise.withResolvers<void>(),observed:NetworkObservation[]=[];
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>true});
  child.stdin.resume();
  const engine=new NetworkEngine(async()=> 'C:\\Program Files\\Open Remote Network\\network-helper.exe',()=>{
    started.resolve();return child as unknown as ChildProcessWithoutNullStreams;
  });
  const running=engine.run(bootstrap,new AbortController().signal,state=>observed.push(state)).catch(error=>error as Error);
  await started.promise;
  try {
    child.stdout.write(packet({version:1,status:'ready',sequence:1,address:'10.126.126.2',error:null}));
    assert.equal(observed.at(-1)?.status,'ready');
    if(reason==='protocol')child.stdout.write(packet({version:1,status:'failed',sequence:2,address:null,error:'untrusted diagnostics'}));
    else {const ended=once(child.stdout,'end');child.stdout.end();await ended;}
    assert.equal(observed.at(-1)?.address,null);
    assert.equal(observed.at(-1)?.status,'failed');
  } finally {child.emit('close',1);await running;}
});

for(const reason of ['protocol failure','terminal state'] as const)test(`abort preserves the bounded cleanup deadline after ${reason}`,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const started=Promise.withResolvers<void>(),abort=new AbortController();
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>true});
  child.stdin.resume();
  const engine=new NetworkEngine(async()=> 'C:\\Program Files\\Open Remote Network\\network-helper.exe',()=>{
    started.resolve();return child as unknown as ChildProcessWithoutNullStreams;
  });
  let settled=false,error:unknown;
  const running=engine.run(bootstrap,abort.signal,()=>{}).then(()=>{settled=true;},failure=>{settled=true;error=failure;});
  await started.promise;
  try {
    if(reason==='protocol failure') {
      const prefix=Buffer.alloc(4);prefix.writeUInt32LE(513);child.stdout.write(prefix);
    } else child.stdout.write(packet({version:1,status:'stopped',sequence:1,address:null,error:null}));
    abort.abort();
    t.mock.timers.tick(5000);
    await setImmediate();
    if(reason==='terminal state') {
      t.mock.timers.tick(5000);
      await setImmediate();
    }
    assert.equal(settled,true,'cleanup must settle without waiting for a broker close event');
    assert.ok(error instanceof Error&&error.message.includes('清理未确认'));
  } finally {child.emit('close',1);await running;}
});
