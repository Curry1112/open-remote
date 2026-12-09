import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {defaultConfig} from '@open-remote/core';
import {inspect} from '../src/components.ts';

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
