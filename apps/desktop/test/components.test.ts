import test from 'node:test';
import assert from 'node:assert/strict';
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
