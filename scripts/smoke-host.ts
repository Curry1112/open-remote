import assert from 'node:assert/strict';
import {cp,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {_electron as electron,expect} from '@playwright/test';
import electronPath from 'electron';
import {bundledHostRoot} from '../apps/desktop/src/host-engine.ts';

const desktop=resolve('apps/desktop');
const work=await mkdtemp(join(tmpdir(),'Open Remote host '));
// Exercise the tilde in Windows short paths even when the volume has 8.3 names disabled.
const profile=join(work,'profile'),missing=join(work,'without-engines~1');
const env=Object.fromEntries(Object.entries(process.env).filter((pair):pair is [string,string]=>
  pair[1]!==undefined&&!/^(path|programfiles|programw6432|electron_run_as_node|open_remote_dev_url|open_remote_data_dir)$/i.test(pair[0])));

async function check(scenario:'clean'|'reopened'|'missing'){
  const installed=scenario==='reopened',verified=scenario!=='missing';
  const userData=verified?profile:join(work,'fresh'),programFiles=verified?work:missing;
  await mkdir(userData,{recursive:true});
  // Restrict discovery to the fixture. Never invoke either host action.
  const app=await electron.launch({executablePath:String(electronPath),args:[verified?desktop:missing],
    env:{...env,PATH:work,ProgramFiles:programFiles,ProgramW6432:programFiles,OPEN_REMOTE_DATA_DIR:userData},timeout:30_000});
  try {
    assert.deepEqual(await app.evaluate(({app})=>[app.isPackaged,app.getPath('userData'),process.env.ProgramFiles]),[false,userData,programFiles]);
    const page=await app.firstWindow();
    await page.getByRole('button',{name:'组件诊断',exact:true}).click();
    const panel=page.locator('section').filter({has:page.getByRole('heading',{name:'内置 Windows 被控端'})});
    const action=panel.getByRole('button',{name:installed?'卸载内置主机':'安装内置主机',exact:true});
    await expect(action).toBeVisible();
    const {ipc,host,component,warning}=await page.evaluate(async()=>{
      const api=window.openRemote,{diagnostics}=await api.state();
      return {ipc:typeof api.installHost==='function'&&typeof api.uninstallHost==='function',
        host:diagnostics.host,component:diagnostics.components.find(item=>item.id==='sunshine'),
        warning:diagnostics.warnings.some(item=>item.includes('主机安装器校验失败'))};
    });
    assert.ok(ipc&&host&&component);
    assert.equal(Boolean(host.installerPath),verified);
    assert.equal(warning,!verified);
    assert.equal(host.installed,installed);
    assert.equal(component.installed,installed);
    if(installed){
      assert.equal(component.source,'bundled');
      await expect(panel).toContainText('服务状态未知');
      await expect(panel).toContainText('主机进程状态未知');
      assert.equal(host.path,join(bundledHostRoot(work),'sunshine.exe'));
      assert.equal(component.path,host.path);
    }else if(verified){
      await expect(action).toBeEnabled();
      await expect(panel).toContainText('安装器已校验');
    }else{
      await expect(action).toBeDisabled();
      await expect(panel).toContainText('校验失败');
      await expect(panel).not.toContainText('安装器已校验');
    }
    console.log('Host diagnostics passed:',scenario);
  }finally{await app.close();}
}

try {
  await check('clean');
  await mkdir(bundledHostRoot(work),{recursive:true});
  await writeFile(join(bundledHostRoot(work),'sunshine.exe'),'inert');
  await check('reopened');
  await cp(join(desktop,'dist'),join(missing,'dist'),{recursive:true});
  await cp(join(desktop,'package.json'),join(missing,'package.json'));
  await check('missing');
}finally{await rm(work,{recursive:true,force:true,maxRetries:3});}
