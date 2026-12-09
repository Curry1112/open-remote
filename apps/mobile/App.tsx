import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { normalizeServiceUrl, type ManagementClient, type ManagementDevice, type Session, type User } from '@open-remote/core/management';
import { defaultServices, type MobileServices } from './src/services';

type Account = { client: ManagementClient; user: User; serverUrl: string };
type Share = { deviceId: string; code: string; expiresAt: string };
const statuses = { pending: '等待批准', approved: '已批准', rejected: '已拒绝', ended: '已结束' };
const networks: Record<string, string> = { external: '外部网络', easytier: 'EasyTier', tailscale: 'Tailscale', manual: '手动网络' };
const networkName = (network: string | undefined) => network ? networks[network] ?? '未知' : '未知';
function statusOf(error: unknown): number {
  return error !== null && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : 0;
}
function errorMessage(error: unknown): string {
  const status = statusOf(error);
  if (status === 409 || status === 410) return '会话已失效或设备地址已变化，请刷新后重新申请。';
  if (status === 400) return '提交的信息无效，请检查后重试。';
  if (status >= 500) return '服务暂时不可用，请稍后手动刷新重试。';
  return '请求失败，请检查网络或服务地址后重试。';
}
function validAddress(value: string | undefined): value is string {
  if (!value || value.length > 253 || !/^[A-Za-z0-9\[\]:][A-Za-z0-9.\[\]:_-]*$/.test(value)) return false;
  try {
    const host = value.includes(':') && value.split(':').length > 2 && !value.startsWith('[') ? `[${value}]` : value;
    return Boolean(new URL(`http://${host}`).hostname);
  } catch { return false; }
}
function Action({ id, label, onPress, disabled = false, subtle = false }: { id: string; label: string; onPress(): void | Promise<void>; disabled?: boolean; subtle?: boolean }) {
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, subtle && styles.subtleButton, disabled && styles.disabled, pressed && !disabled && styles.pressed]}>
    <Text style={[styles.buttonText, subtle && styles.subtleButtonText]}>{label}</Text>
  </Pressable>;
}
function Field({ label, value, onChangeText, disabled, secret = false, url = false }: { label: string; value: string; onChangeText(value: string): void; disabled: boolean; secret?: boolean; url?: boolean }) {
  return <View style={styles.field}><Text style={styles.label}>{label}</Text><TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText}
    editable={!disabled} secureTextEntry={secret} autoCapitalize="none" autoCorrect={false} keyboardType={url ? 'url' : 'default'}
    textContentType={secret ? 'password' : url ? 'URL' : 'none'} placeholder={url ? 'https://remote.example.com' : undefined}
    placeholderTextColor="#72786e" style={styles.input} /></View>;
}

export default function App({ services = defaultServices }: { services?: MobileServices }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [devices, setDevices] = useState<ManagementDevice[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [share, setShare] = useState<Share | null>(null);
  const [tab, setTab] = useState<'devices' | 'sessions'>('devices');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [serverUrl, setServerUrl] = useState('');
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [claimCode, setClaimCode] = useState('');
  const [busy, setBusy] = useState('恢复登录');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const live = useRef(true);
  const epoch = useRef(0);
  const busyRef = useRef(true);
  const accountRef = useRef<Account | null>(null);
  const storageQueue = useRef<Promise<unknown>>(Promise.resolve());
  const current = (generation: number) => live.current && epoch.current === generation;
  function queueStorage<T>(operation: () => Promise<T>): Promise<T> {
    const result = storageQueue.current.then(operation, operation);
    storageQueue.current = result.catch(() => {});
    return result;
  }
  function showAccount(value: Account | null) { accountRef.current = value; setAccount(value); }
  function resetView() {
    showAccount(null); setDevices([]); setSessions([]); setShare(null); setClaimCode(''); setSecret(''); setInviteCode(''); setNotice(''); setTab('devices');
  }
  async function expire(generation: number) {
    if (!current(generation)) return;
    const next = ++epoch.current;
    resetView(); busyRef.current = false; setBusy(''); setError('登录已失效，请重新登录。');
    try { await queueStorage(() => services.credentials.clear()); }
    catch { if (current(next)) setError('登录已失效，安全存储清除失败，请重试退出登录。'); }
  }
  async function load(generation: number, client: ManagementClient) {
    const [nextDevices, nextSessions] = await Promise.all([client.devices(), client.sessions()]);
    if (current(generation)) { setDevices(nextDevices); setSessions(nextSessions); }
  }
  async function restore() {
    const generation = ++epoch.current;
    busyRef.current = true; setBusy('恢复登录'); setError('');
    let stage: 'storage' | 'network' = 'storage';
    try {
      const saved = await queueStorage(() => services.credentials.read());
      if (!saved || !current(generation)) return;
      stage = 'network';
      const client = services.createClient(saved);
      const user = await client.me();
      if (!current(generation)) return;
      setServerUrl(saved.serverUrl); showAccount({ client, user, serverUrl: saved.serverUrl });
      await load(generation, client);
    } catch (failure) {
      if (!current(generation)) return;
      if ([401, 403].includes(statusOf(failure))) await expire(generation);
      else setError(stage === 'storage' ? '安全存储不可用，无法恢复登录，请重试。' : errorMessage(failure));
    } finally { if (current(generation)) { busyRef.current = false; setBusy(''); } }
  }
  async function run(label: string, operation: (client: ManagementClient, generation: number) => Promise<void>) {
    const active = accountRef.current;
    if (!active || busyRef.current) return;
    const generation = epoch.current;
    busyRef.current = true; setBusy(label); setError(''); setNotice('');
    try { await operation(active.client, generation); }
    catch (failure) {
      if (!current(generation)) return;
      if ([401, 403].includes(statusOf(failure))) await expire(generation);
      else setError(errorMessage(failure));
    } finally { if (current(generation)) { busyRef.current = false; setBusy(''); } }
  }
  async function authenticate() {
    if (busyRef.current || !serverUrl.trim() || !username.trim() || !secret || mode === 'register' && !inviteCode.trim()) return;
    const generation = ++epoch.current;
    busyRef.current = true; setBusy(mode === 'login' ? '登录' : '注册'); setError(''); setNotice('');
    let issued: ManagementClient | undefined;
    let persisted = false;
    try {
      let origin: string;
      try { origin = normalizeServiceUrl(serverUrl, services.allowLocalHttp); }
      catch { setError('服务地址无效，请使用 HTTPS；本机 HTTP 需显式启用开发配置。'); return; }
      const anonymous = services.createClient({ serverUrl: origin });
      const input = { username: username.trim(), password: secret };
      const result = mode === 'login' ? await anonymous.login(input) : await anonymous.register({ ...input, inviteCode: inviteCode.trim() });
      issued = services.createClient({ serverUrl: origin, token: result.token });
      if (!current(generation)) return;
      setSecret('');
      try {
        persisted = await queueStorage(async () => {
          if (!current(generation)) return false;
          try { await services.credentials.write({ serverUrl: origin, token: result.token }); }
          catch (failure) { await services.credentials.clear(); throw failure; }
          // Logout and unmount invalidate writes before another queued account can persist.
          if (!current(generation)) { await services.credentials.clear(); return false; }
          return true;
        });
      } catch { if (current(generation)) setError('安全存储不可用，登录信息未保存，请重试。'); return; }
      if (!persisted || !current(generation)) return;
      setServerUrl(origin); showAccount({ client: issued, user: result.user, serverUrl: origin });
      await load(generation, issued);
    } catch (failure) {
      if (current(generation)) {
        const status = statusOf(failure);
        if (!issued && mode === 'register' && status === 409) setError('用户名已被使用，请更换用户名。');
        else if (!issued && mode === 'register' && status === 403) setError('注册邀请码无效，请检查后重试。');
        else if (!issued && mode === 'login' && status === 401) setError('用户名或密码不正确，请重试。');
        else if ([401, 403].includes(status)) await expire(generation);
        else setError(errorMessage(failure));
      }
    } finally {
      if (issued && !persisted) void issued.logout().catch(() => {});
      if (current(generation)) { setSecret(''); busyRef.current = false; setBusy(''); }
    }
  }
  async function logout() {
    const previous = accountRef.current;
    const generation = ++epoch.current;
    resetView(); busyRef.current = true; setBusy('退出登录'); setError('');
    if (previous) void previous.client.logout().catch(() => {});
    try { await queueStorage(() => services.credentials.clear()); }
    catch { if (current(generation)) setError('安全存储清除失败，请重试退出登录。'); }
    finally { if (current(generation)) { busyRef.current = false; setBusy(''); } }
  }
  function updateSession(value: Session) {
    setSessions(previous => [value, ...previous.filter(item => item.id !== value.id)]);
  }
  useEffect(() => {
    live.current = true;
    void restore();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active' && accountRef.current && !busyRef.current) void run('刷新列表', (client, generation) => load(generation, client));
    });
    return () => { live.current = false; ++epoch.current; subscription.remove(); };
  }, [services]);

  const disabled = Boolean(busy);
  return <SafeAreaProvider><SafeAreaView style={styles.safeArea}><KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <View style={styles.brandRow}><View style={styles.brandMark}><Text style={styles.brandLetter}>O</Text></View><View><Text style={styles.brand}>OPEN / REMOTE</Text><Text style={styles.eyebrow}>随身管理 · MOBILE CONSOLE</Text></View></View>
      <Text style={styles.title}>{account ? '连接，从容掌握。' : '让远程，近一点。'}</Text>
      <Text style={styles.intro}>{account ? `${account.user.username} · 管理设备与连接授权` : '登录你的管理服务，查看设备与会话。'}</Text>
      {account && <Text style={styles.origin} selectable>{account.serverUrl}</Text>}
      {error ? <View style={styles.errorBox}><Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.errorText}>{error}</Text></View> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
      {busy ? <View style={styles.busyRow}><ActivityIndicator color="#245b43" size="small" /><Text style={styles.meta}>{busy}…</Text></View> : null}
      {!account ? <View style={styles.authCard}>
        <Text style={styles.sectionNumber}>01 / 身份验证</Text><Text style={styles.sectionTitle}>{mode === 'login' ? '欢迎回来' : '创建账号'}</Text>
        <Field label="服务地址" value={serverUrl} onChangeText={setServerUrl} disabled={disabled} url />
        <Field label="用户名" value={username} onChangeText={setUsername} disabled={disabled} />
        <Field label="密码" value={secret} onChangeText={setSecret} disabled={disabled} secret />
        {mode === 'register' && <Field label="注册邀请码" value={inviteCode} onChangeText={setInviteCode} disabled={disabled} />}
        <Action id="authenticate" label={mode === 'login' ? '登录' : '创建账号'} onPress={authenticate} disabled={disabled || !serverUrl.trim() || !username.trim() || !secret || mode === 'register' && !inviteCode.trim()} />
        <Action id="auth-mode" label={mode === 'login' ? '切换到注册' : '返回登录'} onPress={() => { setMode(mode === 'login' ? 'register' : 'login'); setInviteCode(''); setError(''); }} disabled={disabled} subtle />
        {error && <><Action id="restore" label="重试恢复登录" onPress={restore} disabled={disabled} subtle /><Action id="clear-login" label="清除本机登录" onPress={logout} disabled={disabled} subtle /></>}
        <Text style={styles.footnote}>登录凭据仅保存在系统安全存储。串流由手机上的 Moonlight 完成。</Text>
      </View> : <>
        <View style={styles.toolbar}><View style={styles.flex}><Action id="refresh" label="刷新列表" onPress={() => run('刷新列表', (client, generation) => load(generation, client))} disabled={disabled} subtle /></View><View style={styles.flex}><Action id="logout" label="退出登录" onPress={logout} subtle /></View></View>
        <View style={styles.tabs}>{(['devices', 'sessions'] as const).map(value => <Pressable key={value} testID={`tab-${value}`} accessibilityRole="tab" accessibilityState={{ selected: tab === value, disabled }} accessibilityLabel={value === 'devices' ? '设备' : '会话'} disabled={disabled} onPress={() => { setShare(null); setTab(value); }} style={[styles.tab, tab === value && styles.activeTab]}>
          <Text style={[styles.tabText, tab === value && styles.activeTabText]}>{value === 'devices' ? '设备' : '会话'} <Text style={styles.count}>{value === 'devices' ? devices.length : sessions.length}</Text></Text>
        </Pressable>)}</View>
        {tab === 'devices' ? <>
          <View style={styles.sectionHeading}><Text style={styles.sectionNumber}>01 / 设备空间</Text><Text style={styles.meta}>{devices.length} 台已授权</Text></View>
          {!devices.length && <View style={styles.empty}><Text style={styles.emptyTitle}>还没有设备</Text><Text style={styles.meta}>在桌面端添加主机，或输入所有者给你的分享码。</Text></View>}
          {devices.map(device => <View key={device.id} style={styles.card}>
            <View style={styles.cardHeading}><View style={styles.flex}><Text style={styles.cardTitle}>{device.name}</Text><Text style={styles.meta}>{device.platform || '平台未知'} · {device.ownerId === account.user.id ? '我的设备' : '已授权'}</Text></View>
              <View style={[styles.status, device.online === true && styles.online]}><Text style={[styles.statusText, device.online === true && styles.onlineText]}>{device.online === true ? '在线' : device.online === false ? '离线' : '状态未知'}</Text></View></View>
            <Text style={styles.dataLabel}>当前地址 · {networkName(device.network)}</Text><Text style={styles.address} selectable>{device.address || '地址未知'}</Text>
            <View style={styles.actions}><View style={styles.flex}><Action id={`request-${device.id}`} label={`申请连接 ${device.name}`} onPress={() => run('申请连接', async (client, generation) => {
              if (device.online !== true) return;
              const value = await client.request(device.id); if (current(generation)) { updateSession(value); setShare(null); setTab('sessions'); setNotice('连接申请已提交。'); }
            })} disabled={disabled || device.online !== true} /></View>
              {device.ownerId === account.user.id && <View style={styles.flex}><Action id={`share-${device.id}`} label={`分享 ${device.name}`} onPress={() => run('生成分享码', async (client, generation) => {
                const value = await client.share(device.id); if (current(generation)) setShare({ deviceId: device.id, ...value });
              })} disabled={disabled} subtle /></View>}</View>
            {share?.deviceId === device.id && <View style={styles.shareBox}><Text style={styles.dataLabel}>短期分享码</Text><Text style={styles.shareCode} selectable>{share.code}</Text><Text style={styles.meta}>有效至 {new Date(share.expiresAt).toLocaleString('zh-CN')}</Text></View>}
          </View>)}
          <View style={styles.claimCard}><Text style={styles.sectionTitle}>接入一台共享设备</Text><Text style={styles.meta}>请向设备所有者索取有效的分享码。</Text><Field label="设备分享码" value={claimCode} onChangeText={setClaimCode} disabled={disabled} />
            <Action id="claim" label="认领设备" disabled={disabled || !claimCode.trim()} onPress={() => run('认领设备', async (client, generation) => {
              await client.claim(claimCode.trim()); if (!current(generation)) return; await load(generation, client); if (current(generation)) { setClaimCode(''); setNotice('设备已认领。'); }
            })} /></View>
        </> : <>
          <View style={styles.sectionHeading}><Text style={styles.sectionNumber}>02 / 连接会话</Text><Text style={styles.meta}>授权状态与绑定地址</Text></View>
          {!sessions.length && <View style={styles.empty}><Text style={styles.emptyTitle}>暂时没有会话</Text><Text style={styles.meta}>从设备页申请连接，或等待其他用户发来申请。</Text></View>}
          {sessions.map(session => {
            const owned = devices.some(device => device.id === session.deviceId && device.ownerId === account.user.id);
            const active = session.status === 'pending' || session.status === 'approved';
            const copyable = session.status === 'approved' && validAddress(session.address);
            return <View key={session.id} style={styles.card}><View style={styles.cardHeading}><Text style={[styles.cardTitle, styles.flex]}>{session.deviceName}</Text><View style={[styles.status, session.status === 'approved' && styles.online]}><Text style={styles.statusText}>{statuses[session.status]}</Text></View></View>
              <Text style={styles.meta}>申请人 · {session.requesterName}</Text><Text style={styles.dataLabel}>会话绑定地址 · {networkName(session.network)}</Text><Text style={styles.address} selectable>{validAddress(session.address) ? session.address : '地址未知'}</Text>
              {owned && session.status === 'pending' && <View style={styles.actions}><View style={styles.flex}><Action id={`approve-${session.id}`} label={`批准 ${session.requesterName} 的申请`} disabled={disabled} onPress={() => run('批准申请', async (client, generation) => {
                const value = await client.decide(session.id, true); if (current(generation)) updateSession(value);
              })} /></View><View style={styles.flex}><Action id={`reject-${session.id}`} label={`拒绝 ${session.requesterName} 的申请`} disabled={disabled} subtle onPress={() => run('拒绝申请', async (client, generation) => {
                const value = await client.decide(session.id, false); if (current(generation)) updateSession(value);
              })} /></View></View>}
              {copyable && <Action id={`copy-${session.id}`} label={`复制 ${session.deviceName} 的会话地址`} disabled={disabled} onPress={() => run('复制地址', async (_client, generation) => {
                if (session.status !== 'approved' || !validAddress(session.address)) return;
                await services.copyAddress(session.address); if (current(generation)) setNotice('已复制会话绑定地址。');
              })} />}
              {active && (owned || session.requesterId === account.user.id) && <Action id={`end-${session.id}`} label={`结束 ${session.deviceName} 的会话`} disabled={disabled} subtle onPress={() => run('结束会话', async (client, generation) => {
                const value = await client.end(session.id); if (current(generation)) updateSession(value);
              })} />}
            </View>;
          })}
          <View style={styles.guide}><Text style={styles.sectionTitle}>继续在 Moonlight 中连接</Text><Text style={styles.guideText}>1. 在手机上打开已安装的 Moonlight，手动添加已批准会话的绑定地址。</Text><Text style={styles.guideText}>2. 按 Moonlight 提示在主机端完成 PIN 配对，再选择应用开始串流。</Text><Text style={styles.guideText}>3. 使用 EasyTier、Tailscale 或其他 VPN 地址时，手机须先具备可达该地址的 VPN 路由。</Text><Text style={styles.footnote}>批准会话仅更新连接授权。此管理端不启动主机、VPN 或串流。</Text></View>
        </>}
      </>}
      <Text style={styles.footer}>OPEN REMOTE · 设备在远方，控制在手边</Text>
    </ScrollView>
  </KeyboardAvoidingView></SafeAreaView></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f5f3eb' }, fill: { flex: 1 }, flex: { flex: 1 },
  page: { width: '100%', maxWidth: 680, alignSelf: 'center', padding: 24, paddingTop: 28, paddingBottom: 32 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 30 },
  brandMark: { width: 42, height: 42, borderRadius: 12, backgroundColor: '#203e31', alignItems: 'center', justifyContent: 'center' },
  brandLetter: { fontSize: 27, fontWeight: '800', color: '#f5f3eb' }, brand: { color: '#23352c', fontWeight: '800', fontSize: 15, letterSpacing: 2 },
  eyebrow: { color: '#626b61', fontSize: 10, letterSpacing: 1.3, marginTop: 4 },
  title: { fontSize: 31, lineHeight: 42, fontWeight: '700', color: '#1e3026', letterSpacing: -0.7 },
  intro: { color: '#5d685e', fontSize: 14, lineHeight: 23, marginTop: 8, marginBottom: 8 }, origin: { color: '#5d685e', fontSize: 12, lineHeight: 20 },
  authCard: { marginTop: 26, borderTopWidth: 2, borderColor: '#243e30', paddingTop: 24 },
  sectionNumber: { color: '#47604c', fontSize: 11, fontWeight: '700', letterSpacing: 1.5 },
  sectionTitle: { color: '#233b2c', fontSize: 21, fontWeight: '600', lineHeight: 30, marginBottom: 8, marginTop: 8 },
  field: { marginTop: 17, marginBottom: 4 }, label: { color: '#33473a', fontSize: 13, fontWeight: '600', marginBottom: 8 },
  input: { minHeight: 50, paddingHorizontal: 14, paddingVertical: 12, borderWidth: 1, borderColor: '#c8cfc0', borderRadius: 10, backgroundColor: '#fffef8', color: '#20372a', fontSize: 16 },
  button: { minHeight: 48, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: '#245b43', borderRadius: 10, justifyContent: 'center', alignItems: 'center', marginTop: 10 },
  buttonText: { color: '#fffdf5', fontSize: 14, fontWeight: '600', textAlign: 'center', lineHeight: 21 },
  subtleButton: { backgroundColor: '#e9ede2', borderWidth: 1, borderColor: '#d4dccd' }, subtleButtonText: { color: '#2e503a' }, disabled: { opacity: 0.44 }, pressed: { opacity: 0.75 },
  footnote: { fontSize: 12, lineHeight: 21, color: '#667160', marginTop: 16 },
  toolbar: { flexDirection: 'row', gap: 12, marginTop: 16, marginBottom: 24 },
  tabs: { flexDirection: 'row', borderBottomWidth: 1, borderColor: '#cbd4c3', marginBottom: 24 },
  tab: { minHeight: 50, flex: 1, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 3, borderColor: 'transparent' }, activeTab: { borderColor: '#28553c' },
  tabText: { color: '#687263', fontSize: 17, fontWeight: '600' }, activeTabText: { color: '#21462f' }, count: { fontSize: 12 },
  sectionHeading: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' },
  card: { padding: 18, borderWidth: 1, borderColor: '#d5dbcd', backgroundColor: '#fffef9', borderRadius: 16, marginBottom: 14 },
  cardHeading: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 6 }, cardTitle: { color: '#23392c', fontSize: 20, lineHeight: 28, fontWeight: '600', marginBottom: 4 },
  meta: { color: '#65715f', fontSize: 12, lineHeight: 20 }, dataLabel: { color: '#677261', fontSize: 11, marginTop: 16, marginBottom: 6, letterSpacing: 0.5 },
  address: { color: '#263c2d', fontSize: 18, fontWeight: '500', lineHeight: 26, marginBottom: 6 },
  status: { backgroundColor: '#edf0e7', borderRadius: 7, paddingVertical: 5, paddingHorizontal: 9 }, statusText: { color: '#51634b', fontSize: 11, fontWeight: '600' },
  online: { backgroundColor: '#e0eddf' }, onlineText: { color: '#2d6137' }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  shareBox: { marginTop: 16, borderTopWidth: 1, borderColor: '#dce2d4', paddingTop: 2 }, shareCode: { color: '#245b43', fontSize: 25, fontWeight: '700', letterSpacing: 2, marginBottom: 8 },
  claimCard: { marginTop: 18, paddingTop: 14, borderTopWidth: 1, borderColor: '#cbd4c3' },
  empty: { padding: 24, borderWidth: 1, borderStyle: 'dashed', borderColor: '#bfcbb5', borderRadius: 12, marginBottom: 8 }, emptyTitle: { color: '#344b37', fontSize: 18, fontWeight: '600', marginBottom: 8 },
  guide: { marginTop: 16, borderTopWidth: 1, borderColor: '#cbd4c3', paddingTop: 12 }, guideText: { color: '#4c604c', fontSize: 13, lineHeight: 23, marginTop: 10 },
  errorBox: { backgroundColor: '#f7e8de', borderLeftWidth: 3, borderColor: '#a5442f', borderRadius: 6, padding: 12, marginTop: 16 }, errorText: { color: '#833b29', fontSize: 13, lineHeight: 21 },
  notice: { color: '#28593d', backgroundColor: '#e5eddd', padding: 12, borderRadius: 8, fontSize: 13, lineHeight: 21, marginTop: 16 },
  busyRow: { flexDirection: 'row', gap: 9, alignItems: 'center', marginTop: 16 }, footer: { textAlign: 'center', color: '#71806b', fontSize: 10, letterSpacing: 1.2, marginTop: 36, lineHeight: 18 },
});
