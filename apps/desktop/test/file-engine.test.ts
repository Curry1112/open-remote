import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,type ChildProcessWithoutNullStreams,type SpawnOptionsWithoutStdio} from 'node:child_process';
import {createHash} from 'node:crypto';
import {watch} from 'node:fs';
import {mkdtemp,writeFile,readFile,readdir,rm,mkdir,symlink} from 'node:fs/promises';
import {join,dirname,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout} from 'node:timers/promises';
import {FileEngine,type FileCredentials} from '../src/file-engine.ts';

const payload=Buffer.from([0,255,1,2,3,13,10,128]);
const sha256=createHash('sha256').update(payload).digest('hex');
const offer={name:'测试文件.bin',size:payload.length,sha256};
const credentials:FileCredentials={secret:'a'.repeat(48),relay:{address:'127.0.0.1:9009',password:'private-relay-password'}};

async function fixture(body:string) {
  const root=await mkdtemp(join(tmpdir(),'open-remote-file-test-'));
  const script=join(root,'helper.cjs');
  const record=join(root,'record.json');
  await writeFile(script,`const fs=require('node:fs/promises');
const {join}=require('node:path');
const record=${JSON.stringify(record)};
const payload=Buffer.from('${payload.toString('base64')}','base64');
let text='';
process.stdin.setEncoding('utf8');
process.stdin.on('data',part=>text+=part);
process.stdin.on('end',()=>run(JSON.parse(text)).catch(()=>process.exit(1)));
async function run(input) {${body}}
`);
  const calls:{file:string;args:string[];options:SpawnOptionsWithoutStdio;child:ChildProcessWithoutNullStreams}[]=[];
  const launch=(file:string,args:string[],options:SpawnOptionsWithoutStdio)=>{
    const child=spawn(process.execPath,[script],options);
    calls.push({file,args,options,child});
    return child;
  };
  return {root,record,calls,launch,engine:new FileEngine(process.execPath,launch),cleanup:()=>rm(root,{recursive:true,force:true})};
}

async function waitForFile(path:string) {
  for(let attempt=0;attempt<200;attempt++) {
    try {return await readFile(path,'utf8');} catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
      await setTimeout(10);
    }
  }
  throw new Error('fixture did not start');
}

test('prepare streams a private snapshot and sends it after the source changes',async()=>{
  const f=await fixture('await fs.writeFile(record,JSON.stringify({input,contents:(await fs.readFile(input.path)).toString("base64")}));');
  let prepared:Awaited<ReturnType<FileEngine['prepare']>>|undefined;
  try {
    const source=join(f.root,offer.name);
    await writeFile(source,payload);
    prepared=await f.engine.prepare(source,new AbortController().signal);
    assert.deepEqual({name:prepared.name,size:prepared.size,sha256:prepared.sha256},offer);
    await writeFile(source,'changed after preparation');
    await prepared.send(credentials,new AbortController().signal);
    const result=JSON.parse(await readFile(f.record,'utf8'));
    assert.equal(result.contents,payload.toString('base64'));
    assert.ok(isAbsolute(result.input.path));
    assert.notEqual(dirname(result.input.path),f.root);
    assert.equal(result.input.name,offer.name);
    assert.equal(result.input.mode,'send');
    assert.equal(result.input.secret,credentials.secret);
    assert.deepEqual(result.input.relay,credentials.relay);
    await prepared.dispose();
    prepared=undefined;
    await assert.rejects(readFile(result.input.path),{code:'ENOENT'});
    assert.equal(await readFile(source,'utf8'),'changed after preparation');
  } finally {await prepared?.dispose();await f.cleanup();}
});

test('the helper receives credentials only over bounded stdin and a controlled environment',async()=>{
  const f=await fixture('await fs.writeFile(record,JSON.stringify(input));');
  const previous={proxy:process.env.HTTP_PROXY,croc:process.env.CROC_SECRET,extra:process.env.OPEN_REMOTE_UNRELATED};
  process.env.HTTP_PROXY='http://private.invalid';
  process.env.CROC_SECRET='unrelated-croc-secret';
  process.env.OPEN_REMOTE_UNRELATED='unrelated-user-value';
  let prepared:Awaited<ReturnType<FileEngine['prepare']>>|undefined;
  try {
    const source=join(f.root,offer.name);
    await writeFile(source,payload);
    prepared=await f.engine.prepare(source,new AbortController().signal);
    await prepared.send(credentials,new AbortController().signal);
    const call=f.calls[0];
    assert.equal(call.file,process.execPath);
    assert.deepEqual(call.args,[]);
    assert.equal(call.options.shell,false);
    assert.equal(call.options.windowsHide,true);
    assert.equal(call.options.env?.HTTP_PROXY,undefined);
    assert.equal(call.options.env?.CROC_SECRET,undefined);
    assert.equal(call.options.env?.OPEN_REMOTE_UNRELATED,undefined);
    assert.ok(!JSON.stringify(call.args).includes(credentials.secret));
    await assert.rejects(prepared.send({...credentials,secret:'s'.repeat(16*1024)},new AbortController().signal),/参数/);
    assert.equal(f.calls.length,1);
  } finally {
    for(const [key,value] of [['HTTP_PROXY',previous.proxy],['CROC_SECRET',previous.croc],['OPEN_REMOTE_UNRELATED',previous.extra]]) {
      if(value===undefined)delete process.env[key!];else process.env[key!]=value;
    }
    await prepared?.dispose();await f.cleanup();
  }
});

test('prepare rejects directories and cancellation without launching a helper',async()=>{
  const f=await fixture('process.exit(0);');
  try {
    await assert.rejects(f.engine.prepare(f.root,new AbortController().signal),/普通文件/);
    const source=join(f.root,offer.name);
    await writeFile(source,payload);
    const cancel=new AbortController();cancel.abort();
    await assert.rejects(f.engine.prepare(source,cancel.signal),{name:'AbortError'});
    assert.equal(f.calls.length,0);
  } finally {await f.cleanup();}
});

test('prepare rejects a source symbolic link',async t=>{
  const f=await fixture('process.exit(0);');
  try {
    const source=join(f.root,offer.name),alias=join(f.root,'alias.bin');
    await writeFile(source,payload);
    try {await symlink(source,alias,'file');} catch(error) {
      if((error as NodeJS.ErrnoException).code==='EPERM') {t.skip('file symlinks require Windows developer mode or privilege');return;}
      throw error;
    }
    await assert.rejects(f.engine.prepare(alias,new AbortController().signal),/普通文件/);
  } finally {await f.cleanup();}
});

test('cancelling preparation removes the partial snapshot and preserves its source',async()=>{
  const f=await fixture('process.exit(0);');
  const keys=['TEMP','TMP','TMPDIR'] as const;
  const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  let watcher:ReturnType<typeof watch>|undefined;
  try {
    const source=join(f.root,offer.name);
    const contents=Buffer.alloc(8*1024*1024,137);
    await writeFile(source,contents);
    for(const key of keys)process.env[key]=f.root;
    const cancel=new AbortController();
    let sawSnapshot=false;
    watcher=watch(f.root,(_event,name)=>{
      if(name?.toString().startsWith('open-remote-send-')) {sawSnapshot=true;cancel.abort();}
    });
    const preparation=f.engine.prepare(source,cancel.signal);
    try {await assert.rejects(preparation,{name:'AbortError'});}
    finally {await preparation.then(prepared=>prepared.dispose(),()=>{});}
    assert.equal(sawSnapshot,true);
    assert.equal(f.calls.length,0);
    assert.ok(!(await readdir(f.root)).some(name=>name.startsWith('open-remote-send-')));
    assert.deepEqual(await readFile(source),contents);
  } finally {
    watcher?.close();
    for(const key of keys) {if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}
    await f.cleanup();
  }
});

test('empty files can be snapshotted and received',async()=>{
  const f=await fixture('await fs.writeFile(join(input.path,input.name),Buffer.alloc(0));');
  let prepared:Awaited<ReturnType<FileEngine['prepare']>>|undefined;
  try {
    const source=join(f.root,'empty.bin'),destination=join(f.root,'downloads');
    await writeFile(source,'');await mkdir(destination);
    prepared=await f.engine.prepare(source,new AbortController().signal);
    const emptyOffer={name:'empty.bin',size:0,sha256:createHash('sha256').digest('hex')};
    assert.deepEqual({name:prepared.name,size:prepared.size,sha256:prepared.sha256},emptyOffer);
    await f.engine.receive(destination,emptyOffer,credentials,new AbortController().signal,async()=>{});
    assert.equal((await readFile(join(destination,'empty.bin'))).length,0);
    assert.deepEqual(await readdir(destination),['empty.bin']);
  } finally {await prepared?.dispose();await f.cleanup();}
});

test('receive publishes the verified file exclusively and cleans its staging directory',async()=>{
  const f=await fixture('await fs.writeFile(record,JSON.stringify({input,initial:await fs.readdir(input.path)}));await fs.writeFile(join(input.path,input.name),payload);');
  try {
    const destination=join(f.root,'downloads');await mkdir(destination);
    await writeFile(join(destination,'neighbor.txt'),'keep');
    let checked=false;
    await f.engine.receive(destination,offer,credentials,new AbortController().signal,async()=>{
      const entries=await readdir(destination);
      assert.equal(entries.length,2);
      assert.equal(entries.filter(name=>name.startsWith('.open-remote-transfer-')).length,1);
      assert.ok(entries.includes('neighbor.txt'));
      assert.ok(!entries.includes(offer.name));
      checked=true;
    });
    assert.equal(checked,true);
    assert.deepEqual(await readFile(join(destination,offer.name)),payload);
    assert.deepEqual((await readdir(destination)).sort(),['neighbor.txt',offer.name].sort());
    const record=JSON.parse(await readFile(f.record,'utf8'));
    assert.deepEqual(record.initial,[]);
    assert.equal(dirname(record.input.path),destination);
    assert.equal(record.input.mode,'receive');
  } finally {await f.cleanup();}
});

test('receive preserves an existing destination file',async()=>{
  const f=await fixture('await fs.writeFile(join(input.path,input.name),payload);');
  try {
    const destination=join(f.root,'downloads');await mkdir(destination);
    await writeFile(join(destination,offer.name),'existing user file');
    await assert.rejects(f.engine.receive(destination,offer,credentials,new AbortController().signal,async()=>{}),/已存在|覆盖/);
    assert.equal(await readFile(join(destination,offer.name),'utf8'),'existing user file');
    assert.deepEqual(await readdir(destination),[offer.name]);
  } finally {await f.cleanup();}
});

for(const [label,body] of [
  ['extra file','await fs.writeFile(join(input.path,input.name),payload);await fs.writeFile(join(input.path,"extra.bin"),"unexpected");'],
  ['wrong name','await fs.writeFile(join(input.path,"wrong.bin"),payload);'],
  ['directory','await fs.mkdir(join(input.path,input.name));'],
  ['size mismatch','await fs.writeFile(join(input.path,input.name),payload.subarray(1));'],
  ['hash mismatch','await fs.writeFile(join(input.path,input.name),Buffer.alloc(payload.length,7));'],
] as const) {
  test(`receive rejects ${label} and cleans only its staging directory`,async()=>{
    const f=await fixture(body);
    try {
      const destination=join(f.root,'downloads');await mkdir(destination);
      await writeFile(join(destination,'neighbor.txt'),'keep');
      let checked=false;
      await assert.rejects(f.engine.receive(destination,offer,credentials,new AbortController().signal,async()=>{checked=true;}));
      assert.equal(checked,false);
      assert.deepEqual(await readdir(destination),['neighbor.txt']);
      assert.equal(await readFile(join(destination,'neighbor.txt'),'utf8'),'keep');
    } finally {await f.cleanup();}
  });
}

test('receive rejects links without deleting their target',async()=>{
  const f=await fixture('await fs.symlink(input.path,join(input.path,input.name),"junction");');
  try {
    const destination=join(f.root,'downloads');await mkdir(destination);
    await writeFile(join(destination,'neighbor.txt'),'keep');
    await assert.rejects(f.engine.receive(destination,offer,credentials,new AbortController().signal,async()=>{}));
    assert.deepEqual(await readdir(destination),['neighbor.txt']);
  } finally {await f.cleanup();}
});

test('receive rechecks authorization and cancellation immediately before publication',async()=>{
  const f=await fixture('await fs.writeFile(join(input.path,input.name),payload);');
  try {
    const destination=join(f.root,'downloads');await mkdir(destination);
    await assert.rejects(f.engine.receive(destination,offer,credentials,new AbortController().signal,async()=>{throw new Error('revoked');}));
    assert.deepEqual(await readdir(destination),[]);
    const cancel=new AbortController();
    await assert.rejects(f.engine.receive(destination,offer,credentials,cancel.signal,async()=>{cancel.abort();}),{name:'AbortError'});
    assert.deepEqual(await readdir(destination),[]);
  } finally {await f.cleanup();}
});

test('receive rejects unsafe metadata before starting a helper or creating staging',async()=>{
  const f=await fixture('process.exit(0);');
  try {
    const destination=join(f.root,'downloads');await mkdir(destination);
    for(const name of ['../escape','CON.txt','CON .txt','CLOCK$.txt','CONIN$','CONOUT$','COM¹.txt','LPT²',
      'bad\u007f','bad\u0085.bin','bad\ud800.bin','bad\u200d.bin','bad\u00a0.bin','bad\ue000.bin',
      'bad\u2028.bin','trailing.','x'.repeat(256),'e\u0301.txt','.ssh','SSH~2','GNUPG~9','ſsh~3']) {
      await assert.rejects(f.engine.receive(destination,{...offer,name},credentials,new AbortController().signal,async()=>{}),/文件名/);
    }
    await assert.rejects(f.engine.receive(destination,{...offer,size:2*1024**3+1},credentials,new AbortController().signal,async()=>{}),/大小/);
    await assert.rejects(f.engine.receive(destination,{...offer,sha256:'0'.repeat(63)},credentials,new AbortController().signal,async()=>{}),/摘要/);
    assert.equal(f.calls.length,0);
    assert.deepEqual(await readdir(destination),[]);
  } finally {await f.cleanup();}
});

test('a failed helper never exposes raw output or local paths',async()=>{
  const f=await fixture('process.stdout.write(input.path+input.secret);process.stderr.write(input.relay.password+input.path);process.exitCode=1;');
  try {
    const destination=join(f.root,'downloads');await mkdir(destination);
    await assert.rejects(f.engine.receive(destination,offer,credentials,new AbortController().signal,async()=>{}),(error:unknown)=>{
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes(f.root));
      assert.ok(!error.message.includes(credentials.secret));
      assert.ok(!error.message.includes(credentials.relay.password));
      return true;
    });
    assert.deepEqual(await readdir(destination),[]);
  } finally {await f.cleanup();}
});

test('cancellation waits for the owned helper close before deleting staging',async()=>{
  const f=await fixture(`
await fs.writeFile(join(input.path,input.name),payload);
await fs.writeFile(record,JSON.stringify(input));
setInterval(()=>{},1000);
`);
  try {
    const engine=new FileEngine(process.execPath,(file,args,options)=>{
      const child=f.launch(file,args,options),emit=child.emit;
      child.emit=(event:string|symbol,...args:unknown[])=>{
        // Model delayed pipe closure consistently on Windows and Unix.
        if(event==='close') {globalThis.setTimeout(()=>Reflect.apply(emit,child,[event,...args]),75);return true;}
        return Reflect.apply(emit,child,[event,...args]) as boolean;
      };
      return child;
    });
    const destination=join(f.root,'downloads');await mkdir(destination);
    await writeFile(join(destination,'neighbor.txt'),'keep');
    const cancel=new AbortController();
    let settled=false;
    const operation=engine.receive(destination,offer,credentials,cancel.signal,async()=>{});
    const rejection=assert.rejects(operation,{name:'AbortError'}).finally(()=>{settled=true;});
    const input=JSON.parse(await waitForFile(f.record));
    const child=f.calls[0].child;
    let closed=false;child.once('close',()=>{closed=true;});
    const exited=new Promise(resolve=>child.once('exit',resolve));
    cancel.abort();await exited;
    assert.equal(closed,false);
    assert.equal(settled,false);
    assert.deepEqual(await readdir(input.path),[offer.name]);
    await rejection;
    assert.equal(closed,true);
    assert.deepEqual(await readdir(destination),['neighbor.txt']);
  } finally {await f.cleanup();}
});
