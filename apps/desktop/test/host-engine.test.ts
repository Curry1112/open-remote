import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {defaultConfig} from '@open-remote/core';
import {Controller} from '../src/controller.ts';
import {execute,inspect} from '../src/components.ts';
import {assertHostChangeAllowed,bundledHostRoot,installBundledHost,installedHostPath,uninstallBundledHost} from '../src/host-engine.ts';

const forbidden=async():Promise<never>=>assert.fail('unexpected execution');
const empty={services:[],processes:[],registrations:[],firewall:[],display:false};
function machine(inventory:unknown,run:typeof execute):typeof execute{
  return async(file,...args)=>file.endsWith('powershell.exe')?JSON.stringify(inventory):run(file,...args);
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
  const service={Name:'ApolloService',PathName:`"${join(root,'tools','sunshinesvc.exe')}"`};
  const registration={Name:'Apollo',Command:`"${uninstaller}"`};
  const owned={...empty,services:[service],registrations:[registration],processes:[{Name:'sunshine.exe',ExecutablePath:exe}],firewall:[{ApplicationName:exe}]};
  return {user,root,exe,uninstaller,stage,service,registration,owned};
}

test('NSIS uses a final unquoted destination with spaces and only runs once',async t=>{
  const {user,root,exe,stage,uninstaller,owned}=await fixture(t);
  assert.equal(await installedHostPath(user),null);
  const installed=await installBundledHost('Apollo-0.4.6.exe',user,machine(empty,async(file,args,timeout,options)=>{
    assert.equal(file,'Apollo-0.4.6.exe');
    assert.deepEqual(args,['/S',`/D=${root}`]);
    assert.equal(timeout,180_000);
    assert.equal(options?.windowsVerbatimArguments,true);
    if(process.platform==='win32'){
      // Inspect the raw Windows command line, without parsing the NSIS tail as argv.
      const probe='[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Environment]::CommandLine;#';
      const raw=await execute('powershell.exe',['-NoProfile','-NonInteractive','-Command',probe,...args],10000,options);
      assert.equal(raw.slice(raw.lastIndexOf('/S ')).trimEnd(),`/S /D=${root}`);
    }
    return stage();
  }));
  assert.equal(installed,exe);
  assert.equal(await installBundledHost('Apollo-0.4.6.exe',user,forbidden),exe);
  let cleanup:Promise<void>|undefined;
  await uninstallBundledHost(user,machine(owned,async(file,args)=>{
    assert.equal(file,uninstaller);assert.deepEqual(args,['/S']);
    cleanup=delay(100).then(()=>rm(exe,{force:true}));return '';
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
    result=await execute(file,[...args.slice(0,-1),Buffer.from(mocks+script,'utf16le').toString('base64')]);
    return result;
  };
  await assert.rejects(assertHostChangeAllowed('unused','install',simulate),/已有/);
  assert.deepEqual(JSON.parse(result),{
    services:[{Name:'sunshinesvc',PathName:null}],processes:[{Name:'sunshine.exe',ExecutablePath:String.raw`C:\中文 主机\sunshine.exe`}],
    registrations:[{Name:'Sunshine',Command:'external'}],display:true,firewall:[{ApplicationName:'external'}],
  });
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

test('cancelled, incomplete and failed changes preserve existing configuration',async t=>{
  const {user,root,exe,stage,owned}=await fixture(t);
  await mkdir(join(root,'config'));
  const config=join(root,'config','sunshine.conf');
  await writeFile(config,'preserve');
  await assert.rejects(installBundledHost('setup.exe',user,machine(empty,async()=>{throw new Error('cancelled');})),/cancelled/);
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
  await symlink(join(user,'host'),join(other,'host'),'junction');
  await assert.rejects(installedHostPath(other),/链接/);
  await assert.rejects(uninstallBundledHost(other,forbidden),/链接/);
});

test('controller refreshes host selection before changes and reports the installation after a restart',async t=>{
  const {user,exe,stage,owned}=await fixture(t);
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
      install:async()=>{await installBundledHost('setup.exe',user,machine(inventory,async()=>{calls++;return stage();}));},
      uninstall:()=>uninstallBundledHost(user,machine(inventory,async()=>{calls++;await rm(exe);return '';})),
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
