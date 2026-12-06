import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {SecureStore} from '../src/secure-store.ts';

test('credentials are encrypted on disk, survive reopen, and corruption is reported', async () => {
  const dir = await mkdtemp(join(tmpdir(),'open-remote-store-'));
  const key = randomBytes(32);
  const protector = {
    isEncryptionAvailable: () => true,
    encryptString(text:string) {const iv=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',key,iv);const body=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]);},
    decryptString(buffer:Buffer) {const decipher=createDecipheriv('aes-256-gcm',key,buffer.subarray(0,12));decipher.setAuthTag(buffer.subarray(12,28));return Buffer.concat([decipher.update(buffer.subarray(28)),decipher.final()]).toString('utf8');},
  };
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

test('no plaintext credential fallback when OS encryption is unavailable', async () => {
  const store=new SecureStore('unused.bin',{isEncryptionAvailable:()=>false,encryptString:()=>Buffer.alloc(0),decryptString:()=>''});
  await assert.rejects(()=>store.save({} as any),/加密/);
});
