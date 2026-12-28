import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {defaultConfig} from '@open-remote/core';
import {Controller} from '../src/controller.ts';
import {execute,inspect} from '../src/components.ts';
import {assertHostChangeAllowed,bundledHostRoot,installBundledHost,installedHostPath,uninstallBundledHost} from '../src/host-engine.ts';

const forbidden=async():Promise<never>=>assert.fail('unexpected execution');
const empty={services:[],processes:[],registrations:[],firewall:[],ports:[],display:false};
function machine(inventory:unknown,run:typeof execute,after:unknown=empty):typeof execute{
  return async(file,args,timeout)=>{
    if(timeout!==180_000)return JSON.stringify(inventory);
    const result=await run(file,args,timeout);
    inventory=after;
    return result;
  };
}
test('missing host engine blocks both changes before diagnostics or process execution',async()=>{
  const app=new Controller({store:{load:forbidden,save:forbidden},inspect:forbidden,execute:forbidden,launch:()=>assert.fail()});
  await assert.rejects(app.installHost(),/安装器不可用/);
  await assert.rejects(app.uninstallHost(),/安装器不可用/);
});

test('failed installer verification prevents both actions even if the host is present',async()=>{
  const app=new Controller({
    store:{load:async()=>({config:defaultConfig(),user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null}),save:forbidden},
    inspect:async()=>({components:[],warnings:[],peers:[],host:{source:'bundled',installerPath:'',path:'sunshine.exe',installed:true}}),
    execute:forbidden,launch:()=>assert.fail(),host:{install:forbidden,uninstall:forbidden},
  });
  await app.initialize();
  await assert.rejects(app.installHost(),/校验失败/);
  await assert.rejects(app.uninstallHost(),/校验失败/);
});

async function fixture(t:TestContext){
  const user=await mkdtemp(join(tmpdir(),'Open Remote 测试 '));
  t.after(()=>rm(user,{recursive:true,force:true}));
  const root=bundledHostRoot(user),exe=join(root,'sunshine.exe'),uninstaller=join(root,'Uninstall.exe');
  await mkdir(root,{recursive:true});
  const stage=async()=>{await writeFile(exe,'inert');await writeFile(uninstaller,'inert');return '';};
  const service={Name:'ApolloService',PathName:`"${join(root,'tools','sunshinesvc.exe')}"`,State:'Running'};
  const registration={Name:'Apollo',Command:`"${uninstaller}"`};
  const owned={...empty,services:[service],registrations:[registration],processes:[{Name:'sunshine.exe',ExecutablePath:exe}],firewall:[{ApplicationName:exe}]};
  return {user,root,exe,uninstaller,stage,service,registration,owned};
}

test('NSIS uses a final unquoted destination with spaces and only runs once',async t=>{
  const {user,root,exe,stage,uninstaller,owned}=await fixture(t);
  assert.equal(await installedHostPath(user),null);
  const installed=await installBundledHost('Apollo-0.4.6.exe',user,machine(empty,async(file,args,timeout)=>{
    assert.ok(file.endsWith('powershell.exe'));
    assert.equal(timeout,180_000);
    const script=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
    assert.ok(script.includes(`-FilePath 'Apollo-0.4.6.exe' -ArgumentList '/S /D=${root}' -Verb RunAs -Wait -PassThru`));
    assert.ok(script.endsWith('exit $p.ExitCode'));
    return stage();
  },owned));
  assert.equal(installed,exe);
  assert.equal(await installBundledHost('Apollo-0.4.6.exe',user,machine(owned,forbidden)),exe);
  let cleanup:Promise<void>|undefined;
  await uninstallBundledHost(user,machine(owned,async(file,args)=>{
    assert.ok(file.endsWith('powershell.exe'));
    assert.ok(Buffer.from(args.at(-1)!,'base64').toString('utf16le').includes(`-FilePath '${uninstaller}' -ArgumentList '/S' -Verb RunAs`));
    cleanup=delay(100).then(async()=>{await rm(exe);await rm(uninstaller);});return '';
  }));
  assert.equal(await installedHostPath(user),null);
  await cleanup;
});

if(process.platform==='win32')test('Windows inventory reads a stopped service, 32-bit record, display and firewall rules',async()=>{
  let result='';
  const simulate:typeof execute=async(file,args)=>{
    const script=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
    const mocks=String.raw`
function Test-Path {param($LiteralPath) $LiteralPath -eq 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Sunshine'}
function Get-ItemProperty { [pscustomobject]@{UninstallString='external'} }
function Get-CimInstance {param($ClassName,$Filter)
  switch($ClassName) {
    'Win32_Service' { if($Filter.Contains("Name='sunshinesvc'") -and $Filter -notmatch 'State'){[pscustomobject]@{Name='sunshinesvc';State='Stopped'}} }
    'Win32_Process' { [pscustomobject]@{Name='sunshine.exe';ExecutablePath='C:\中文 主机\sunshine.exe'} }
    'Win32_PnPEntity' { [pscustomobject]@{HardwareID=@('Root\SudoMaker\SudoVDA')} }
  }
}
function New-Object { [pscustomobject]@{Rules=@([pscustomobject]@{Name='Apollo';ApplicationName='external'},[pscustomobject]@{Name='Other'})} }
`;
    const fixture=script.replace('[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()',`New-TestIP`);
    const listeners=`
function New-TestIP {
  $ip=[pscustomobject]@{}
  $ip | Add-Member ScriptMethod GetActiveTcpListeners { @([pscustomobject]@{Port=47990},[pscustomobject]@{Port=48000}) }
  $ip | Add-Member ScriptMethod GetActiveUdpListeners { @([pscustomobject]@{Port=47998},[pscustomobject]@{Port=48010}) }
  $ip
}
`;
    result=await execute(file,[...args.slice(0,-1),Buffer.from(mocks+listeners+fixture,'utf16le').toString('base64')]);
    return result;
  };
  await assert.rejects(assertHostChangeAllowed('unused','install',simulate),/已有/);
  assert.deepEqual(JSON.parse(result),{
    services:[{Name:'sunshinesvc',PathName:null,State:'Stopped'}],processes:[{Name:'sunshine.exe',ExecutablePath:String.raw`C:\中文 主机\sunshine.exe`}],
    registrations:[{Name:'Sunshine',Command:'external'}],display:true,ports:[47990,47998],firewall:[{ApplicationName:'external'}],
  });
});

test('conflicting listeners and missing port inventory stop installation before UAC',async t=>{
  const {user}=await fixture(t);
  for(const ports of [[47984],[47989],[47990],[48010],[47998],[47999],[48000]]){
    await assert.rejects(installBundledHost('setup.exe',user,machine({...empty,ports},forbidden)),new RegExp('端口.*'+ports[0]));
  }
  await assert.rejects(assertHostChangeAllowed(user,'install',async()=>JSON.stringify({...empty,ports:null})),/无法检查/);
});

test('machine checks include stopped services, installation records, processes and shared displays',async t=>{
  const {user,root,service,registration,owned}=await fixture(t);
  const check=(action:'install'|'uninstall',value:unknown)=>assertHostChangeAllowed(user,action,async()=>JSON.stringify(value));
  await check('install',empty);
  await check('uninstall',owned);
  await assert.rejects(check('install',owned),/已有/);
  await assert.rejects(check('install',{...empty,display:true}),/SudoVDA/);
  await assert.rejects(check('uninstall',empty),/归属/);
  for(const action of ['install','uninstall'] as const){
    const base=action==='install'?empty:owned;
    for(const conflict of [
      {services:[{...service,Name:'SunshineSvc'}]},
      {services:[{...service,PathName:`"${join(root,'other','sunshinesvc.exe')}"`}]},
      {registrations:[{...registration,Command:registration.Command+' /extra'}]},
      {processes:[{Name:'sunshine.exe',ExecutablePath:join(user,'sunshine.exe')}]},
      {processes:[{Name:'sunshine.exe',ExecutablePath:null}]},
      {firewall:[{ApplicationName:join(user,'external','sunshine.exe')}]},
      {firewall:[{ApplicationName:null}]},
      {services:[service,{Name:'sunshinesvc',PathName:null}]},
      {registrations:[registration,{Name:'Sunshine',Command:null}]},
    ])await assert.rejects(check(action,{...base,...conflict}),/已有|归属/);
    await assert.rejects(check(action,{}),/无法检查/);
    await assert.rejects(assertHostChangeAllowed(user,action,async()=>{throw new Error('unavailable');}),/无法检查/);
  }
});

test('installer success requires a running service and an uninstall record for this host',async t=>{
  const {user,exe,stage,service,owned,uninstaller}=await fixture(t);
  for(const after of [empty,{...owned,services:[{...service,State:'Stopped'}]},
    {...owned,services:[{...service,PathName:'elsewhere'}]},{...owned,registrations:[]}]){
    await assert.rejects(installBundledHost('setup.exe',user,machine(empty,stage,after)),/服务|卸载记录/);
    await rm(exe);await rm(uninstaller);
  }
  await assert.rejects(installBundledHost('setup.exe',user,machine(empty,async()=>{await writeFile(exe,'inert');return '';},owned)),/卸载程序/);
});

test('uninstall reports leftover service, registration or firewall rules after the files disappear',async t=>{
  const {user,exe,stage,owned,uninstaller}=await fixture(t);
  for(const field of ['services','registrations','firewall','processes'] as const){
    await stage();
    await assert.rejects(uninstallBundledHost(user,machine(owned,async()=>{
      await rm(exe);await rm(uninstaller);return '';
    },{...empty,[field]:owned[field]})),/卸载.*残留/);
  }
});

test('controller refreshes the uninstall action after a partial change without losing the original error',async t=>{
  const {user,exe,stage}=await fixture(t);
  const conflict=Object.assign(new Error('port in use'),{code:'EADDRINUSE'});
  const app=new Controller({
    store:{load:async()=>({config:defaultConfig(),user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null}),save:forbidden},
    inspect:async()=>{
      const path=await installedHostPath(user)??'';
      return {components:[],warnings:[],peers:[],host:{source:'bundled',installerPath:'setup.exe',path,installed:Boolean(path)}};
    },
    execute:forbidden,launch:()=>assert.fail(),
    host:{
      install:async()=>{await stage();throw conflict;},
      uninstall:async()=>{await rm(exe);throw conflict;},
    },
  });
  await app.initialize();
  t.mock.method(app,'stop',forbidden);
  await assert.rejects(app.installHost(),error=>error===conflict);
  assert.equal(app.snapshot().diagnostics.host?.installed,true);
  await assert.rejects(app.uninstallHost(),error=>error===conflict);
  assert.equal(app.snapshot().diagnostics.host?.installed,false);
});

test('host changes explain cancellation, timeout and launcher failure without exposing the command',async t=>{
  const {user,stage,owned}=await fixture(t);
  const fail=(details:object,inventory:unknown=empty)=>machine(inventory,async()=>{throw Object.assign(new Error('PowerShell -EncodedCommand'),details);});
  await assert.rejects(installBundledHost('setup.exe',user,fail({killed:true})),/安装.*超时.*仍可能/);
  await assert.rejects(installBundledHost('setup.exe',user,fail({code:1})),error=>{
    assert.ok(error instanceof Error);
    assert.match(error.message,/安装.*UAC.*重新诊断/);
    assert.doesNotMatch(error.message,/EncodedCommand/);
    return true;
  });
  await stage();
  await assert.rejects(uninstallBundledHost(user,fail({code:1223},owned)),/UAC.*取消.*卸载/);
});

test('cancelled, incomplete and failed changes preserve existing configuration',async t=>{
  const {user,root,exe,stage,owned}=await fixture(t);
  await mkdir(join(root,'config'));
  const config=join(root,'config','sunshine.conf');
  await writeFile(config,'preserve');
  await assert.rejects(installBundledHost('setup.exe',user,machine(empty,async()=>{throw Object.assign(new Error('cancelled'),{code:1223});})),/UAC.*取消.*安装/);
  await assert.rejects(installBundledHost('setup.exe',user,machine(empty,async()=>'')),/未找到 sunshine/);
  await writeFile(join(root,'existing.log'),'retain');
  await assert.rejects(installBundledHost('setup.exe',user,forbidden),/已有文件/);
  await writeFile(exe,'inert');
  await assert.rejects(uninstallBundledHost(user,forbidden),/未找到内置主机卸载程序/);
  await stage();
  await assert.rejects(uninstallBundledHost(user,machine(owned,async()=>'')),/仍存在/);
  assert.equal(await readFile(config,'utf8'),'preserve');
});

test('never follow a linked host parent or use a nested uninstaller',async t=>{
  const {user,root,exe}=await fixture(t);
  await writeFile(exe,'inert');
  await mkdir(join(root,'config'));
  await writeFile(join(root,'config','Uninstall.exe'),'inert');
  await assert.rejects(uninstallBundledHost(user,forbidden),/未找到内置主机卸载程序/);
  const other=join(user,'other');
  await mkdir(other);
  await symlink(dirname(root),dirname(bundledHostRoot(other)),'junction');
  await assert.rejects(installedHostPath(other),/链接/);
  await assert.rejects(uninstallBundledHost(other,forbidden),/链接/);
});

test('controller refreshes host selection before changes and reports the installation after a restart',async t=>{
  const {user,exe,stage,owned,uninstaller}=await fixture(t);
  const env=process.env;
  process.env={...env,ProgramFiles:user,PATH:''};
  t.after(()=>{process.env=env;});
  const external=join(user,'sunshine.exe');
  const config={...defaultConfig(),network:'manual' as const,sunshinePath:external};
  let calls=0;
  const conflict={...empty,services:[{Name:'sunshinesvc',PathName:null}]};
  let inventory:unknown=conflict;
  const controller=()=>new Controller({
    store:{load:async()=>({config,user:null,token:null,deviceId:null,deviceToken:null,deviceOwnerId:null}),save:forbidden},
    inspect:async cfg=>inspect(cfg,{bundledHostPath:await installedHostPath(user)??undefined,bundledHostInstallerPath:'setup.exe'}),
    execute:forbidden,launch:()=>assert.fail('unexpected launch'),
    host:{
      install:async()=>{await installBundledHost('setup.exe',user,machine(inventory,async()=>{calls++;return stage();},owned));},
      uninstall:()=>uninstallBundledHost(user,machine(inventory,async()=>{calls++;await rm(exe);await rm(uninstaller);return '';})),
    },
  });
  const app=controller();await app.initialize();
  await writeFile(external,'inert');
  await assert.rejects(app.installHost(),/外部/);
  assert.equal(calls,0);
  await rm(external);config.sunshinePath=exe;
  await assert.rejects(app.installHost(),/已有/);
  assert.equal(calls,0);inventory=empty;
  const installed=await app.installHost();
  assert.equal(installed.diagnostics.host?.installed,true);
  assert.equal(installed.diagnostics.components.find(c=>c.id==='sunshine')?.source,'bundled');
  config.sunshinePath=external;await writeFile(external,'inert');
  const reopened=controller();await reopened.initialize();
  assert.equal(reopened.snapshot().diagnostics.host?.path,exe);
  await assert.rejects(reopened.uninstallHost(),/外部/);
  assert.equal(calls,1);
  await rm(external);
  inventory=conflict;
  await assert.rejects(reopened.uninstallHost(),/归属/);
  assert.equal(calls,1);inventory=owned;
  assert.equal((await reopened.uninstallHost()).diagnostics.host?.installed,false);
  assert.equal(calls,2);
});
