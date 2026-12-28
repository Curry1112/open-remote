import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {defaultConfig} from '@open-remote/core';
import {inspect} from '../src/components.ts';

test('bundled host status survives a fresh inspection and an external component selection',async t=>{
  const root=await mkdtemp(join(tmpdir(),'open-remote-components-'));
  const env=process.env;
  process.env={...env,ProgramFiles:root,PATH:''};
  t.after(()=>{process.env=env;});
  t.after(()=>rm(root,{recursive:true,force:true}));
  const bundled=join(root,'host','sunshine.exe'),external=join(root,'sunshine.exe');
  await mkdir(join(root,'host'));
  await writeFile(bundled,'inert');await writeFile(external,'external');
  for(const sunshinePath of [bundled,external]) {
    const result=await inspect({...defaultConfig(),network:'manual',sunshinePath},{bundledHostPath:bundled});
    const component=result.components.find(c=>c.id==='sunshine')!;
    assert.equal(component.path,sunshinePath);
    assert.equal(component.source,sunshinePath===bundled?'bundled':'external');
    assert.equal(result.host?.installed,true);
    assert.equal(result.host.path,bundled);
  }
  const stale=join(root,'missing','sunshine.exe');
  const fallback=await inspect({...defaultConfig(),network:'manual',sunshinePath:stale},{bundledHostPath:bundled});
  const selected=fallback.components.find(c=>c.id==='sunshine')!;
  assert.equal(selected.path,bundled);
  assert.equal(selected.installed,true);
  assert.equal(selected.source,'bundled');
  await rm(bundled);
  const missing=await inspect({...defaultConfig(),network:'manual',sunshinePath:external},{bundledHostPath:bundled});
  assert.equal(missing.host?.installed,false);
  assert.equal(missing.host.path,'');
});

test('an unavailable process query reports unknown, not stopped',async()=>{
  const previous=process.env.PATH;
  process.env.PATH='';
  try {
    const result=await inspect({...defaultConfig(),network:'manual'});
    assert.equal(result.components.length,4);
    assert.ok(result.components.every(component=>component.running===undefined));
    if(process.platform==='win32')assert.ok(result.warnings.some(warning=>warning.includes('无法读取系统进程')));
  } finally {
    if(previous===undefined)delete process.env.PATH;else process.env.PATH=previous;
  }
});

test('verified bundled Moonlight takes precedence over a selected external install',async t=>{
  const root=await mkdtemp(join(tmpdir(),'open-remote-components-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const bundled=join(root,'resources','Moonlight.exe'),external=join(root,'external','Moonlight.exe');
  await mkdir(join(root,'resources'),{recursive:true});
  await mkdir(join(root,'external'),{recursive:true});
  await writeFile(bundled,'bundle');await writeFile(external,'external');
  const result=await inspect({...defaultConfig(),moonlightPath:external},{bundledMoonlightPath:bundled});
  const component=result.components.find(value=>value.id==='moonlight')!;
  assert.equal(component.path,bundled);
  assert.equal(component.source,'bundled');
});

test('stale selected host path does not hide a known external installation',async t=>{
  const pf=await mkdtemp(join(tmpdir(),'open-remote-components-'));
  const previous=process.env.ProgramFiles,previousPath=process.env.PATH;
  t.after(async()=>{
    if(previous===undefined)delete process.env.ProgramFiles;else process.env.ProgramFiles=previous;
    if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;
    await rm(pf,{recursive:true,force:true});
  });
  process.env.ProgramFiles=pf;process.env.PATH='';
  await mkdir(join(pf,'Apollo'));
  await writeFile(join(pf,'Apollo','sunshine.exe'),'inert');
  const result=await inspect({...defaultConfig(),network:'manual',sunshinePath:join(pf,'stale','sunshine.exe')});
  assert.match(result.host?.blockedReason??'',/外部/);
  const selected=result.components.find(c=>c.id==='sunshine')!;
  assert.equal(selected.path,join(pf,'Apollo','sunshine.exe'));
  assert.equal(selected.source,'external');
  assert.equal(selected.installed,true);
});

test('invalid bundled Moonlight falls back to the selected external component with a diagnostic warning',async t=>{
  const root=await mkdtemp(join(tmpdir(),'open-remote-components-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const external=join(root,'Moonlight.exe');
  await writeFile(external,'external');
  const result=await inspect({...defaultConfig(),moonlightPath:external},{bundledMoonlightWarning:'bundled media failed integrity validation'});
  const component=result.components.find(value=>value.id==='moonlight')!;
  assert.equal(component.path,external);
  assert.equal(component.source,'external');
  assert.ok(result.warnings.includes('bundled media failed integrity validation'));
});
