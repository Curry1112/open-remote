import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {SecureStore} from '../src/secure-store.ts';

function createProtector() {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(text:string) {const iv=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',key,iv);const body=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]);},
    decryptString(buffer:Buffer) {const decipher=createDecipheriv('aes-256-gcm',key,buffer.subarray(0,12));decipher.setAuthTag(buffer.subarray(12,28));return Buffer.concat([decipher.update(buffer.subarray(28)),decipher.final()]).toString('utf8');},
  };
}

test('credentials are encrypted on disk, survive reopen, and corruption is reported', async () => {
  const dir = await mkdtemp(join(tmpdir(),'open-remote-store-'));
  const protector = createProtector();
  try {
    const path=join(dir,'state.bin');
    const store=new SecureStore(path,protector);
    const data=await store.load();
    assert.equal(data.token,null);
    data.token='test-only-secret-never-plaintext';
    await store.save(data);
    assert.equal((await readFile(path)).includes(Buffer.from(data.token)),false);
    assert.equal((await new SecureStore(path,protector).load()).token,data.token);
    await writeFile(path,'broken-state');
    await assert.rejects(()=>store.load(),/解密/);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('new and legacy state load with an empty consumed-session list', async t => {
  const dir=await mkdtemp(join(tmpdir(),'open-remote-store-'));
  const protector=createProtector();
  try {
    const path=join(dir,'state.bin');
    const store=new SecureStore(path,protector);
    const data=await store.load();
    await t.test('new state',()=>assert.deepEqual(data.consumedSessions,[]));
    delete data.consumedSessions;
    const encrypted=protector.encryptString(JSON.stringify(data));
    await writeFile(path,encrypted);
    await t.test('legacy state',async()=>{
      assert.deepEqual((await store.load()).consumedSessions,[]);
      assert.deepEqual(await readFile(path),encrypted);
    });
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('device removal survives restart and an invalid removal flag fails closed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'open-remote-store-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'state.bin'),protector=createProtector(),store=new SecureStore(path,protector);
  const data=await store.load();
  await store.save({...data,ownedDeviceRemoved:true});
  assert.equal((await new SecureStore(path,protector).load()).ownedDeviceRemoved,true);
  const invalid=protector.encryptString(JSON.stringify({...data,ownedDeviceRemoved:'false'}));
  await writeFile(path,invalid);
  await assert.rejects(store.load(),/解密/);
  assert.deepEqual(await readFile(path),invalid);
});

test('legacy network configuration loads as external without rewriting the encrypted file', async () => {
  const dir=await mkdtemp(join(tmpdir(),'open-remote-store-'));
  const protector=createProtector();
  try {
    const path=join(dir,'state.bin');
    const store=new SecureStore(path,protector);
    const data=await store.load();
    delete (data.config as Partial<typeof data.config>).networkMode;
    const encrypted=protector.encryptString(JSON.stringify(data));
    await writeFile(path,encrypted);

    const loaded=await store.load();

    assert.equal(loaded.config.networkMode,'external');
    assert.deepEqual(await readFile(path),encrypted);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('consumed sessions are encrypted on disk and survive reopen', async () => {
  const dir=await mkdtemp(join(tmpdir(),'open-remote-store-'));
  const protector=createProtector();
  try {
    const path=join(dir,'state.bin');
    const store=new SecureStore(path,protector);
    const data={...await store.load(),consumedSessions:[
      {serverUrl:'https://server.example.test',userId:'user-a',sessionId:'session-a'},
      {serverUrl:'http://127.0.0.1:8787',userId:'u'.repeat(64),sessionId:'s'.repeat(64)},
    ]};
    await store.save(data);
    const encrypted=await readFile(path);
    for (const record of data.consumedSessions) {
      for (const value of Object.values(record)) assert.equal(encrypted.includes(Buffer.from(value)),false);
    }
    assert.deepEqual((await new SecureStore(path,protector).load()).consumedSessions,data.consumedSessions);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('invalid consumed sessions fail load without overwriting the original file', async t => {
  const dir=await mkdtemp(join(tmpdir(),'open-remote-store-'));
  const protector=createProtector();
  const record={serverUrl:'https://server.example.test',userId:'user-a',sessionId:'session-a'};
  const invalid:Record<string,unknown>={
    null:null,object:{},string:'session-a',boolean:false,
    'null record':[null],'empty record':[{}],'array record':[[]],'string record':['session-a'],
    'missing server URL':[{userId:record.userId,sessionId:record.sessionId}],
    'missing user ID':[{serverUrl:record.serverUrl,sessionId:record.sessionId}],
    'missing session ID':[{serverUrl:record.serverUrl,userId:record.userId}],
    'non-string server URL':[{...record,serverUrl:42}],
    'non-string user ID':[{...record,userId:42}],
    'non-string session ID':[{...record,sessionId:42}],
    'empty user ID':[{...record,userId:''}],
    'empty session ID':[{...record,sessionId:''}],
    'long user ID':[{...record,userId:'u'.repeat(65)}],
    'long session ID':[{...record,sessionId:'s'.repeat(65)}],
    'trailing slash':[{...record,serverUrl:`${record.serverUrl}/`}],
    'uppercase host':[{...record,serverUrl:'https://SERVER.example.test'}],
    'default port':[{...record,serverUrl:'https://server.example.test:443'}],
    'remote HTTP':[{...record,serverUrl:'http://server.example.test'}],
    'URL path':[{...record,serverUrl:`${record.serverUrl}/api`}],
    'malformed URL':[{...record,serverUrl:'invalid'}],
    'invalid second record':[record,null],
  };
  try {
    const path=join(dir,'state.bin');
    const store=new SecureStore(path,protector);
    const data=await store.load();
    for (const [name,consumedSessions] of Object.entries(invalid)) {
      await t.test(name,async()=>{
        const encrypted=protector.encryptString(JSON.stringify({...data,consumedSessions}));
        await writeFile(path,encrypted);
        await assert.rejects(()=>store.load(),/本机配置解密失败.*原文件未被覆盖/);
        assert.deepEqual(await readFile(path),encrypted);
      });
    }
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('no plaintext credential fallback when OS encryption is unavailable', async () => {
  const store=new SecureStore('unused.bin',{isEncryptionAvailable:()=>false,encryptString:()=>Buffer.alloc(0),decryptString:()=>''});
  await assert.rejects(()=>store.save({} as any),/加密/);
});
