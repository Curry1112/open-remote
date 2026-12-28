import React from 'react';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { create, act, type ReactTestRenderer } from 'react-test-renderer';
import App from '../App';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const owner = { id: 'owner', username: '林同学' };
const guest = { id: 'guest', username: '周同学' };
const device = (id = 'workstation', overrides = {}) => ({ id, name: `设备-${id}`, platform: 'Windows',
  address: '100.64.0.20', network: 'tailscale', ownerId: owner.id, online: true, lastSeen: '2026-12-10T00:00:00Z',
  createdAt: '2026-12-10T00:00:00Z', networkGeneration: null, networkSequence: 0, ...overrides });
const session = (id = 'session-1', overrides = {}) => ({ id, deviceId: 'workstation', deviceName: '工作站',
  address: '100.64.0.20', network: 'tailscale', requesterId: guest.id, requesterName: guest.username,
  status: 'pending', createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z', ...overrides });
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture(options: { saved?: boolean; user?: typeof owner } = {}) {
  const calls: { method: string; args?: unknown }[] = [];
  const user = options.user ?? owner;
  let devices = [device()]; let sessions: ReturnType<typeof session>[] = [];
  let stored: unknown = options.saved ? { serverUrl: 'https://remote.example', token: 'saved-token' } : null;
  let storedProfile: unknown = null;
  const client = {
    async login(input: unknown) { calls.push({ method: 'login', args: input }); return { token: 'new-token', user }; },
    async register(input: unknown) { calls.push({ method: 'register', args: input }); return { token: 'new-token', user }; },
    async me() { calls.push({ method: 'me' }); return user; },
    async devices() { calls.push({ method: 'devices' }); return devices; },
    async sessions() { calls.push({ method: 'sessions' }); return sessions; },
    async share(id: string) { calls.push({ method: 'share', args: id }); return { code: 'REAL-SHARE-42', expiresAt: '2026-12-11T00:00:00Z' }; },
    async claim(code: string) { calls.push({ method: 'claim', args: code }); const claimed = device('claimed', { ownerId: 'another-owner' }); devices = [...devices, claimed]; return claimed; },
    async request(id: string) { calls.push({ method: 'request', args: id }); const item = session('requested', { requesterId: user.id }); sessions = [item]; return item; },
    async decide(id: string, approve: boolean) { calls.push({ method: 'decide', args: [id, approve] }); return session(id, { status: approve ? 'approved' : 'rejected' }); },
    async sendProfile(id: string, profile: unknown) {
      calls.push({ method: 'sendProfile', args: [id, profile] });
      return session(id, { status: 'approved', streamProfile: profile });
    },
    async end(id: string) { calls.push({ method: 'end', args: id }); return session(id, { status: 'ended' }); },
    async logout() { calls.push({ method: 'logout' }); },
  };
  const services = {
    createClient(input: unknown) { calls.push({ method: 'createClient', args: input }); return client; },
    credentials: {
      async read() { calls.push({ method: 'read' }); return stored; },
      async write(value: unknown) { calls.push({ method: 'write', args: value }); stored = value; },
      async clear() { calls.push({ method: 'clear' }); stored = null; },
    },
    streamProfile: {
      async read() { calls.push({ method: 'readProfile' }); return storedProfile; },
      async write(value: unknown) { calls.push({ method: 'writeProfile', args: value }); storedProfile = value; },
      async clear() { calls.push({ method: 'clearProfile' }); storedProfile = null; },
    },
    async copyAddress(value: string) { calls.push({ method: 'copy', args: value }); },
    async openPlayer(...args: unknown[]) { calls.push({ method: 'openPlayer', args }); return true; },
    async openMoonlight(name: string, app: string) { calls.push({ method: 'openMoonlight', args: [name, app] }); return true; },
  };
  return { calls, client, services, setDevices(value: typeof devices) { devices = value; },
    setSessions(value: typeof sessions) { sessions = value; }, getStored: () => stored, getProfile: () => storedProfile };
}
type Fixture = ReturnType<typeof fixture>;
async function render(f: Fixture) { let ui!: ReactTestRenderer; await act(async () => { ui = create(<App services={f.services as never} />); }); return ui; }
const host = (ui: ReactTestRenderer, type: string, props: Record<string, unknown>) => ui.root.findAll(node => node.type === type && Object.entries(props).every(([key, value]) => node.props[key] === value));
const text = (ui: ReactTestRenderer) => JSON.stringify(ui.toJSON());
async function fill(ui: ReactTestRenderer, label: string, value: string) { await act(async () => { host(ui, 'TextInput', { accessibilityLabel: label })[0].props.onChangeText(value); }); }
async function press(ui: ReactTestRenderer, id: string) { const button = host(ui, 'Pressable', { testID: id })[0]; assert.ok(button, `Missing button ${id}`); assert.equal(button.props.disabled, false, `${id} is disabled`); await act(async () => { await button.props.onPress(); }); }
async function login(ui: ReactTestRenderer) { await fill(ui, '服务地址', 'https://remote.example/'); await fill(ui, '用户名', 'lin'); await fill(ui, '密码', 'secret-value'); await press(ui, 'authenticate'); }
async function dispose(ui: ReactTestRenderer) { await act(async () => ui.unmount()); }

test('login stores only origin and token, clears the password and lists real devices', async () => {
  const f = fixture(); const ui = await render(f); await login(ui);
  assert.deepEqual(f.getStored(), { serverUrl: 'https://remote.example', token: 'new-token' });
  assert.match(text(ui), /设备-workstation/); assert.match(text(ui), /林同学/); assert.doesNotMatch(text(ui), /secret-value|new-token/);
  await press(ui, 'logout'); assert.equal(host(ui, 'TextInput', { accessibilityLabel: '密码' })[0].props.value, '');
  await dispose(ui);
});

test('register alone requests an invitation code and calls register', async () => {
  const f = fixture(); const ui = await render(f);
  assert.equal(host(ui, 'TextInput', { accessibilityLabel: '注册邀请码' }).length, 0);
  await press(ui, 'auth-mode'); await fill(ui, '注册邀请码', 'invitation'); await login(ui);
  const call = f.calls.find(call => call.method === 'register'); assert.ok(call);
  assert.equal((call.args as { inviteCode: string }).inviteCode, 'invitation'); await dispose(ui);
});

test('missing device state is unknown; only owners share and only explicitly online devices request', async () => {
  const f = fixture({ saved: true, user: guest });
  f.setDevices([device(), device('offline', { online: false }), device('unknown', { online: undefined, address: undefined })]);
  const ui = await render(f); assert.match(text(ui), /未知/);
  assert.equal(host(ui, 'Pressable', { testID: 'share-workstation' }).length, 0);
  assert.equal(host(ui, 'Pressable', { testID: 'request-offline' })[0].props.disabled, true);
  assert.equal(host(ui, 'Pressable', { testID: 'request-unknown' })[0].props.disabled, true);
  await press(ui, 'request-workstation'); assert.deepEqual(f.calls.find(c => c.method === 'request')?.args, 'workstation'); await dispose(ui);
});

test('owners display server-issued share codes and guests can claim with an entered code', async () => {
  const f = fixture({ saved: true }); const ui = await render(f);
  await press(ui, 'share-workstation'); assert.match(text(ui), /REAL-SHARE-42/);
  await fill(ui, '设备分享码', '  SHARED-CODE  '); await press(ui, 'claim');
  assert.equal(f.calls.find(call => call.method === 'claim')?.args, 'SHARED-CODE'); assert.match(text(ui), /设备-claimed/); await dispose(ui);
});

test('visible action names remain in their accessible labels for voice control', async () => {
  const f = fixture({ saved: true }); f.setSessions([session('approved', { status: 'approved', requesterId: owner.id })]); const ui = await render(f);
  const check = (id: string) => {
    const button = host(ui, 'Pressable', { testID: id })[0]; assert.ok(button, `Missing button ${id}`);
    const visible = button.findAll(node => node.type === 'Text').map(node => node.children.join('')).join('');
    assert.ok(visible.length > 0); assert.ok(button.props.accessibilityLabel.includes(visible), `${id}: ${button.props.accessibilityLabel} must contain ${visible}`);
  };
  try {
    check('view-workstation'); check('share-workstation');
    await press(ui, 'tab-sessions'); check('copy-approved'); check('end-approved');
  } finally { await dispose(ui); }
});

test('owners can approve, reject and end active sessions through the actual handlers', async () => {
  const f = fixture({ saved: true }); f.setSessions([session('approve'), session('reject')]); const ui = await render(f);
  await press(ui, 'tab-sessions'); await press(ui, 'approve-approve'); await press(ui, 'reject-reject'); await press(ui, 'end-approve');
  assert.deepEqual(f.calls.filter(c => ['decide', 'end'].includes(c.method)).map(c => [c.method, c.args]), [['decide', ['approve', true]], ['decide', ['reject', false]], ['end', 'approve']]);
  assert.equal(host(ui, 'Pressable', { testID: 'copy-approve' }).length, 0); await dispose(ui);
});

test('requesters cannot approve and unrelated sessions cannot be ended', async () => {
  const f = fixture({ saved: true, user: guest }); f.setSessions([session('own'), session('other', { requesterId: 'someone-else' })]); const ui = await render(f); await press(ui, 'tab-sessions');
  assert.equal(host(ui, 'Pressable', { testID: 'approve-own' }).length, 0);
  assert.equal(host(ui, 'Pressable', { testID: 'end-other' }).length, 0);
  await press(ui, 'end-own'); await dispose(ui);
});

test('requester can copy a matching approved session snapshot', async () => {
  const f = fixture({ saved: true, user: guest }); f.setDevices([device('workstation', { address: '100.64.0.10' })]); f.setSessions([session('approved', { status: 'approved', address: '100.64.0.10' })]);
  const ui = await render(f); await press(ui, 'tab-sessions'); await press(ui, 'copy-approved');
  assert.deepEqual(f.calls.filter(c => c.method === 'copy').map(c => c.args), ['100.64.0.10']);
  assert.match(text(ui), /Moonlight/); assert.match(text(ui), /VPN/); assert.match(text(ui), /配对/); await dispose(ui);
});

test('pending, ended and malformed bound addresses never offer copy', async () => {
  const f = fixture({ saved: true }); f.setSessions([session('pending'), session('ended', { status: 'ended' }), session('missing', { status: 'approved', address: '' }), session('invalid', { status: 'approved', address: 'https://wrong.example/path' })]);
  const ui = await render(f); await press(ui, 'tab-sessions'); assert.equal(host(ui, 'Pressable', { testID: 'copy-invalid' }).length, 0);
  assert.equal(ui.root.findAll(node => node.type === 'Pressable' && String(node.props.testID).startsWith('copy-')).length, 0); await dispose(ui);
});

test('restore verifies the saved token before displaying the account', async () => {
  const f = fixture({ saved: true }); const pending = deferred<typeof owner>(); f.client.me = () => pending.promise;
  const ui = await render(f); assert.doesNotMatch(text(ui), /林同学/); assert.equal(f.calls.filter(c => c.method === 'devices').length, 0);
  await act(async () => pending.resolve(owner)); assert.match(text(ui), /林同学/); await dispose(ui);
});

test('failed secure persistence revokes the new token and stays signed out', async () => {
  const f = fixture(); f.services.credentials.write = async () => { throw new Error('keystore unavailable'); };
  const ui = await render(f); await login(ui); assert.equal(f.getStored(), null); assert.ok(f.calls.some(c => c.method === 'logout'));
  assert.match(text(ui), /安全存储/); assert.doesNotMatch(text(ui), /林同学/); assert.equal(host(ui, 'TextInput', { accessibilityLabel: '密码' })[0].props.value, ''); await dispose(ui);
});

for (const status of [401, 403]) test(`HTTP ${status} clears credentials, account, data and share codes`, async () => {
  const f = fixture({ saved: true }); const ui = await render(f); await press(ui, 'share-workstation');
  f.client.devices = async () => { throw Object.assign(new Error('expired'), { status }); };
  await press(ui, 'refresh'); assert.equal(f.getStored(), null); assert.doesNotMatch(text(ui), /REAL-SHARE-42|设备-workstation|林同学/);
  assert.match(text(ui), /登录/); await dispose(ui);
});

test('network failures preserve current lists and provide manual retry', async () => {
  const f = fixture({ saved: true }); const ui = await render(f); const realDevices = f.client.devices;
  f.client.devices = async () => { throw new TypeError('network down'); }; await press(ui, 'refresh');
  assert.match(text(ui), /设备-workstation/); assert.match(text(ui), /重试|刷新/); assert.ok(f.getStored());
  f.client.devices = realDevices; await press(ui, 'refresh'); await dispose(ui);
});

test('a refresh completing after logout cannot repopulate the new login screen', async () => {
  const f = fixture({ saved: true }); const ui = await render(f); const pending = deferred<ReturnType<typeof device>[]>(); f.client.devices = () => pending.promise;
  await act(async () => { host(ui, 'Pressable', { testID: 'refresh' })[0].props.onPress(); });
  assert.equal(host(ui, 'Pressable', { testID: 'share-workstation' })[0].props.disabled, true);
  await press(ui, 'logout'); await act(async () => pending.resolve([device('stale')]));
  assert.doesNotMatch(text(ui), /设备-stale|林同学/); assert.equal(f.getStored(), null); await dispose(ui);
});

test('an authentication response after unmount is revoked and never persisted', async () => {
  const f = fixture(); const pending = deferred<{ token: string; user: typeof owner }>(); f.client.login = () => pending.promise;
  const ui = await render(f); await fill(ui, '服务地址', 'https://remote.example'); await fill(ui, '用户名', 'lin'); await fill(ui, '密码', 'secret');
  await act(async () => { host(ui, 'Pressable', { testID: 'authenticate' })[0].props.onPress(); }); await dispose(ui);
  await act(async () => pending.resolve({ token: 'late-token', user: owner })); assert.equal(f.getStored(), null); assert.ok(f.calls.some(c => c.method === 'logout'));
});

test('unavailable secure storage explains the failure without restoring an account', async () => {
  const f = fixture({ saved: true }); f.services.credentials.read = async () => { throw new Error('unavailable'); };
  const ui = await render(f); assert.match(text(ui), /安全存储/); assert.doesNotMatch(text(ui), /林同学/);
  assert.equal(f.calls.some(c => c.method === 'me'), false); await dispose(ui);
});

test('invalid remote HTTP service origins never reach authentication', async () => {
  const f = fixture(); const ui = await render(f); await fill(ui, '服务地址', 'http://remote.example'); await fill(ui, '用户名', 'lin'); await fill(ui, '密码', 'secret'); await press(ui, 'authenticate');
  assert.equal(f.calls.some(c => c.method === 'login'), false); assert.match(text(ui), /HTTPS/); await dispose(ui);
});

test('a late write finishing after unmount clears its record and revokes the issued token', async () => {
  const f = fixture(); const pending = deferred<void>(); const original = f.services.credentials.write;
  f.services.credentials.write = async value => { await original(value); await pending.promise; };
  const ui = await render(f); await fill(ui, '服务地址', 'https://remote.example'); await fill(ui, '用户名', 'lin'); await fill(ui, '密码', 'secret');
  await act(async () => { host(ui, 'Pressable', { testID: 'authenticate' })[0].props.onPress(); }); await dispose(ui);
  await act(async () => pending.resolve()); assert.equal(f.getStored(), null); assert.ok(f.calls.some(c => c.method === 'logout'));
});

test('a secure write which rejects after creating a record is cleaned up', async () => {
  const f = fixture(); const original = f.services.credentials.write;
  f.services.credentials.write = async value => { await original(value); throw new Error('write failed'); };
  const ui = await render(f); await login(ui); assert.equal(f.getStored(), null); assert.ok(f.calls.some(c => c.method === 'logout')); await dispose(ui);
});

test('an old unauthorized response cannot clear a later account', async () => {
  const f = fixture({ saved: true }); const ui = await render(f); const pending = deferred<ReturnType<typeof device>[]>(); const original = f.client.devices;
  f.client.devices = () => pending.promise; await act(async () => { host(ui, 'Pressable', { testID: 'refresh' })[0].props.onPress(); });
  await press(ui, 'logout'); f.client.devices = original; await login(ui);
  await act(async () => pending.reject(Object.assign(new Error('expired old token'), { status: 401 })));
  assert.match(text(ui), /林同学/); assert.ok(f.getStored()); await dispose(ui);
});

test('leaving the devices tab clears the visible share code', async () => {
  const f = fixture({ saved: true }); const ui = await render(f); await press(ui, 'share-workstation'); assert.match(text(ui), /REAL-SHARE-42/);
  await press(ui, 'tab-sessions'); await press(ui, 'tab-devices'); assert.doesNotMatch(text(ui), /REAL-SHARE-42/); await dispose(ui);
});

import { defaultServices } from '../src/services';
import { dimensions, screen, Linking, Platform, nativeFetchCalls, nativeModules, setNativeFetchResponse } from './native-shim';
test('default native services inject the Expo transport with redirects forbidden', async () => {
  const original = globalThis.fetch; let globalCalls = 0;
  const nativeUser = { id: 'owner', username: 'lin' };
  globalThis.fetch = async () => { ++globalCalls; return new Response(JSON.stringify({ user: nativeUser })); };
  setNativeFetchResponse(new Response(JSON.stringify({ user: nativeUser })));
  try {
    const user = await defaultServices.createClient({ serverUrl: 'https://remote.example', token: 'native-token' }).me();
    assert.deepEqual(user, nativeUser); assert.equal(nativeFetchCalls.length, 1); assert.equal(globalCalls, 0);
    assert.equal(nativeFetchCalls[0].init?.redirect, 'error');
  } finally { globalThis.fetch = original; }
});





test('tabs remain disabled during a deferred share and later navigation clears its code', async () => {
  const f = fixture({ saved: true }); const pending = deferred<{ code: string; expiresAt: string }>(); f.client.share = () => pending.promise;
  const ui = await render(f); await act(async () => { host(ui, 'Pressable', { testID: 'share-workstation' })[0].props.onPress(); });
  const target = host(ui, 'Pressable', { testID: 'tab-sessions' })[0]; assert.equal(target.props.disabled, true); assert.equal(target.props.accessibilityState.disabled, true);
  await act(async () => { if (!target.props.disabled) target.props.onPress(); });
  assert.equal(host(ui, 'Pressable', { testID: 'tab-devices' })[0].props.accessibilityState.selected, true);
  await act(async () => pending.resolve({ code: 'DEFERRED-SHARE', expiresAt: '2026-12-11T00:00:00Z' })); assert.match(text(ui), /DEFERRED-SHARE/);
  await press(ui, 'tab-sessions'); await press(ui, 'tab-devices'); assert.doesNotMatch(text(ui), /DEFERRED-SHARE/); await dispose(ui);
});

for (const [mode, status, expected] of [
  ['register', 409, /用户名.*已.*使用/], ['register', 403, /邀请码.*无效/], ['login', 401, /用户名或密码.*不正确/],
] as const) test(`${mode} HTTP ${status} displays an authentication-specific error`, async () => {
  const f = fixture(); f.client[mode] = async () => { throw Object.assign(new Error('rejected authentication'), { status }); }; const ui = await render(f);
  if (mode === 'register') { await press(ui, 'auth-mode'); await fill(ui, '注册邀请码', 'incorrect-invite'); }
  await login(ui); const error = host(ui, 'Text', { accessibilityRole: 'alert' })[0].children.join(''); assert.match(error, expected); assert.doesNotMatch(error, /会话|地址已变化|登录已失效/);
  assert.equal(f.getStored(), null); assert.equal(host(ui, 'TextInput', { accessibilityLabel: '密码' })[0].props.value, ''); await dispose(ui);
});

test('HTTP 401 from an authenticated initial list still clears the newly saved account', async () => {
  const f = fixture(); f.client.devices = async () => { throw Object.assign(new Error('expired token'), { status: 401 }); };
  const ui = await render(f); await login(ui); assert.equal(f.getStored(), null); assert.doesNotMatch(text(ui), /林同学/); assert.match(text(ui), /登录已失效/); await dispose(ui);
});

test('an expired claim code preserves existing approved sessions and the signed-in account', async () => {
  const f = fixture({ saved: true, user: guest }); f.setSessions([session('approved', { status: 'approved' })]); f.client.claim = async () => { throw Object.assign(new Error('expired share code'), { status: 410 }); };
  const ui = await render(f); await fill(ui, '设备分享码', 'EXPIRED-CODE'); await press(ui, 'claim'); assert.ok(f.getStored());
  await press(ui, 'tab-sessions'); assert.equal(host(ui, 'Pressable', { testID: 'copy-approved' }).length, 1); await dispose(ui);
});

test('mobile connection settings persist validated quality preferences', async () => {
  const f = fixture({ saved: true }); const ui = await render(f);
  await press(ui, 'tab-settings');
  await fill(ui, '主机应用名称', 'Steam Big Picture');
  await press(ui, 'resolution-2560x1440'); await press(ui, 'fps-120'); await fill(ui, '视频码率 · Mbps', '35'); await press(ui, 'codec-hevc');
  await press(ui, 'save-stream-profile');
  assert.deepEqual(f.getProfile(), { app: 'Steam Big Picture', resolution: '2560x1440', fps: 120, bitrate: 35, codec: 'hevc', fullscreen: true });
  assert.match(text(ui), /设置已保存|偏好已保存/);
  await dispose(ui);
});

test('approved mobile sessions copy the bound address and attempt to open Moonlight', async () => {
  const f = fixture({ saved: true, user: guest }); f.setSessions([session('approved', { status: 'approved' })]); const ui = await render(f);
  await press(ui, 'tab-sessions'); await press(ui, 'stream-approved');
  assert.deepEqual(f.calls.filter(call => ['copy', 'openMoonlight'].includes(call.method)).map(call => call.method), ['copy', 'openMoonlight']);
  assert.match(text(ui), /打开 Moonlight/); await dispose(ui);
});

test('unavailable Android and iOS launchers preserve the copied address and explain manual opening', async t => {
  const openURL = t.mock.method(Linking, 'openURL', async () => { throw new Error('No handler'); });
  for (const os of ['android', 'ios']) {
    Platform.OS = os;
    const f = fixture({ saved: true, user: guest });
    f.services.openMoonlight = defaultServices.openMoonlight;
    f.setSessions([session('one', { status: 'approved' })]);
    const ui = await render(f);
    try {
      await press(ui, 'tab-sessions'); await press(ui, 'stream-one');
      assert.deepEqual(f.calls.filter(c => c.method === 'copy').map(c => c.args), [device().address]);
      assert.match(text(ui), /地址已复制。请手动打开 Moonlight/);
      assert.deepEqual(openURL.mock.calls.map(call => call.arguments), os === 'ios' ? [['moonlight://']] : []);
    } finally { Platform.OS = 'ios'; await dispose(ui); }
  }
});

test('a host managing guest approvals cannot start or copy their streams', async () => {
  const f = fixture({ saved: true }); f.setSessions([session('guest', { status: 'approved' })]);
  const ui = await render(f); await press(ui, 'tab-sessions');
  for (const id of ['stream-guest', 'player-guest', 'copy-guest', 'send-profile-guest']) assert.equal(host(ui, 'Pressable', { testID: id }).length, 0);
  await press(ui, 'end-guest'); await dispose(ui);
});

for (const action of ['copy', 'stream', 'player', 'send-profile']) test(action + ' rechecks authorization and endpoint before acting', async () => {
  for (const reason of ['ended', 'offline', 'address', 'network', 'requester', 'removed']) {
    const f = fixture({ saved: true, user: guest });
    f.setSessions([session('one', { status: 'approved' })]);
    const ui = await render(f); await press(ui, 'tab-sessions');
    if (reason === 'ended') f.setSessions([session('one', { status: 'ended' })]);
    if (reason === 'offline') f.setDevices([device('workstation', { online: false })]);
    if (reason === 'address') f.setDevices([device('workstation', { address: '100.64.0.99' })]);
    if (reason === 'network') f.setDevices([device('workstation', { network: 'manual' })]);
    if (reason === 'requester') f.setSessions([session('one', { status: 'approved', requesterId: owner.id })]);
    if (reason === 'removed') f.setDevices([]);
    await press(ui, action + '-one');
    assert.equal(f.calls.some(c => ['copy', 'openMoonlight', 'openPlayer', 'sendProfile'].includes(c.method)), false, reason);
    assert.equal(host(ui, 'Pressable', { testID: action + '-one' }).length, 0);
    await dispose(ui);
  }
});

test('invalid bitrate text stays editable and produces a local error', async () => {
  const f = fixture({ saved: true }); const ui = await render(f); await press(ui, 'tab-settings');
  for (const value of ['', 'abc', '1e2', '1.5', '0', '151']) {
    await fill(ui, '视频码率 · Mbps', value);
    assert.equal(host(ui, 'TextInput', { accessibilityLabel: '视频码率 · Mbps' })[0].props.value, value);
    await press(ui, 'save-stream-profile'); assert.equal(f.getProfile(), null);
    assert.match(host(ui, 'Text', { accessibilityRole: 'alert' })[0].children.join(''), /码率/);
  }
  await dispose(ui);
});

test('restoring a preference late cannot overwrite a new edit', async () => {
  const f = fixture({ saved: true }); const read = deferred<unknown>(); f.services.streamProfile.read = () => read.promise;
  const ui = await render(f); await press(ui, 'tab-settings'); await fill(ui, '主机应用名称', '  Game  ');
  await act(async () => read.resolve({ app: 'Old', bitrate: 44, fps: 30, resolution: '1280x720', codec: 'auto', fullscreen: true }));
  await press(ui, 'save-stream-profile');
  assert.equal((f.getProfile() as { app: string }).app, '  Game  '); await dispose(ui);
});

test('Android hands off the paired name and exact app, with separate explicit Windows delivery', async () => {
  Platform.OS = 'android';
  const f = fixture({ saved: true, user: guest });
  const laptop = device('laptop', { address: '100.64.0.21' });
  f.setDevices([device(), laptop]);
  f.setSessions([session('one', { status: 'approved' }), session('two', { status: 'approved', deviceId: laptop.id, address: laptop.address })]);
  nativeModules.MoonlightLauncher = { open: f.services.openMoonlight };
  f.services.openMoonlight = defaultServices.openMoonlight;
  const ui = await render(f);
  try {
    await press(ui, 'tab-settings'); await fill(ui, '主机应用名称', ' 游戏 '); await press(ui, 'fps-90');
    await press(ui, 'save-stream-profile'); await press(ui, 'tab-sessions');
    await fill(ui, 'Moonlight 已配对主机名（选填）', 'My PC');
    assert.match(text(ui), /重名时请留空/);
    await press(ui, 'stream-two'); await press(ui, 'stream-one');
    assert.deepEqual(f.calls.filter(c => c.method === 'copy').map(c => c.args), [laptop.address, device().address]);
    assert.deepEqual(f.calls.filter(c => c.method === 'openMoonlight').map(c => c.args), [['', ' 游戏 '], ['My PC', ' 游戏 ']]);
    assert.equal(f.calls.some(c => c.method === 'sendProfile'), false);
    await press(ui, 'send-profile-one');
    assert.deepEqual(f.calls.find(c => c.method === 'sendProfile')?.args, ['one', f.getProfile()]);
    assert.match(text(ui), /按移动端设置串流/);
  } finally { delete nativeModules.MoonlightLauncher; Platform.OS = 'ios'; await dispose(ui); }
});

for (const action of ['stream', 'player']) test(action + ' stops on revocation during the clipboard write, even after reapproval', async () => {
  const f = fixture({ saved: true, user: guest });
  f.setSessions([session('one', { status: 'approved' })]);
  const ui = await render(f);
  try {
    await press(ui, 'tab-sessions');
    const write = deferred<void>();
    f.services.copyAddress = () => write.promise;
    let launch!: Promise<void>;
    await act(async () => { launch = host(ui, 'Pressable', { testID: action + '-one' })[0].props.onPress(); });
    f.setSessions([session('one', { status: 'ended' }), session('two', { status: 'approved' })]);
    await act(async () => { write.resolve(); await launch; });
    assert.equal(f.calls.some(call => ['openMoonlight', 'openPlayer'].includes(call.method)), false);
    assert.equal(host(ui, 'Pressable', { testID: action + '-one' }).length, 0);
    assert.equal(host(ui, 'Pressable', { testID: action + '-two' }).length, 1);
  } finally { await dispose(ui); }
});

test('logout during verification prevents copying and launching', async () => {
  const f = fixture({ saved: true, user: guest }); f.setSessions([session('one', { status: 'approved' })]);
  const ui = await render(f); await press(ui, 'tab-sessions');
  const pending = deferred<ReturnType<typeof device>[]>(); f.client.devices = () => pending.promise;
  await act(async () => { host(ui, 'Pressable', { testID: 'stream-one' })[0].props.onPress(); });
  await press(ui, 'logout'); await act(async () => pending.resolve([device()]));
  assert.equal(f.calls.some(c => ['copy', 'openMoonlight'].includes(c.method)), false); await dispose(ui);
});

test('phone rotation, tablet and narrow split views recompute the device grid in place', async () => {
  const f = fixture({ saved: true }); const ui = await render(f);
  try {
    for (const [width, height] of [[390, 844], [844, 390], [699, 1024], [700, 1024], [1194, 834], [507, 768]]) {
      Object.assign(dimensions, { width, height });
      await act(async () => ui.update(<App services={f.services as never} />));
      const cards = host(ui, 'View', {}).filter(n => Array.isArray(n.props.style) && n.props.style.some((style: any) => style?.width === '48%'));
      assert.equal(cards.length, width >= 700 ? 1 : 0);
      assert.match(text(ui), width > height ? /横屏/ : /竖屏/);
    }
  } finally { Object.assign(dimensions, { width: 390, height: 844 }); await dispose(ui); }
});

for (const os of ['ios', 'android']) for (const tablet of [true, false]) {
  const kind = tablet ? 'tablet' : 'phone';
  test(os + ' ' + kind + ' recommends by device, saves and relaunches the selected 144 FPS profile', async t => {
    const f = fixture({ saved: true, user: guest });
    f.setSessions([session('one', { status: 'approved' })]);
    Platform.OS = os; Platform.isPad = os === 'ios' && tablet;
    Object.assign(screen, tablet ? { width: 834, height: 1194 } : { width: 844, height: 390 });
    Object.assign(dimensions, tablet ? { width: 507, height: 768 } : { width: 844, height: 390 });
    const open = t.mock.fn(async (..._args: string[]) => true);
    nativeModules.MoonlightLauncher = { openPlayer: open };
    const link = t.mock.method(Linking, 'openURL', async () => {});
    f.services.openPlayer = defaultServices.openPlayer;
    let ui = await render(f);
    try {
      await press(ui, 'tab-settings');
      const preset = host(ui, 'Pressable', { testID: 'preset-' + kind })[0];
      assert.match(preset.props.accessibilityLabel, /推荐/);
      await fill(ui, '主机应用名称', ' 游戏 ');
      await press(ui, 'codec-hevc'); await press(ui, 'preset-' + kind); await press(ui, 'save-stream-profile');
      const resolution = tablet ? '1920x1080' : '2560x1440';
      const bitrate = tablet ? 40 : 60;
      assert.deepEqual(f.getProfile(), { app: ' 游戏 ', resolution, fps: 144, bitrate, codec: 'hevc', fullscreen: true });
      await dispose(ui); ui = await render(f);
      await press(ui, 'tab-sessions');
      if (os === 'android') await fill(ui, 'Moonlight 已配对主机名（选填）', 'Studio');
      await press(ui, 'player-one'); await press(ui, 'player-one');
      const url = 'openremote-player://v1/' + resolution + '/144/' + bitrate + '/hevc';
      const expected = os === 'android' ? [' 游戏 ', url, {
        serverUrl: 'https://remote.example', token: 'saved-token', userId: guest.id, sessionId: 'one',
        deviceId: 'workstation', address: '100.64.0.20', network: 'tailscale',
      }] : [url];
      if (os === 'android') assert.equal(f.calls.some(call => call.method === 'copy'), false);
      assert.deepEqual((os === 'android' ? open : link).mock.calls.map(c => c.arguments), [expected, expected]);
      assert.equal(f.calls.some(c => ['openMoonlight', 'sendProfile'].includes(c.method)), false);
    } finally {
      delete nativeModules.MoonlightLauncher; Platform.OS = 'ios'; Platform.isPad = false;
      Object.assign(dimensions, { width: 390, height: 844 }); Object.assign(screen, dimensions); await dispose(ui);
    }
  });
}

test('missing player does not silently launch stock Moonlight or claim 144 Hz', async () => {
  const f = fixture({ saved: true, user: guest });
  f.setSessions([session('one', { status: 'approved' })]);
  f.services.openPlayer = async () => false;
  const ui = await render(f);
  await press(ui, 'tab-sessions'); await press(ui, 'player-one');
  assert.match(text(ui), /无法打开 Open Remote Player/);
  assert.equal(f.calls.some(c => c.method === 'openMoonlight'), false);
  await dispose(ui);
});
