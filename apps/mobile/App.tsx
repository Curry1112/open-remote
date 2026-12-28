import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Dimensions, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { matchesEndpoint, normalizeServiceUrl, type ManagementClient, type ManagementDevice, type Session, type User } from '@open-remote/core/management';
import { defaultServices, type MobileServices } from './src/services';
import { defaultStreamProfile, highFrameRatePresets, playerUrl, profileSummary, validateStreamProfile, type StreamProfile } from './src/stream-profile';

type Account = { client: ManagementClient; token: string; user: User; serverUrl: string };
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
function canConnect(session: Session, userId: string, devices: ManagementDevice[]) {
  return session.status === 'approved' && session.requesterId === userId && validAddress(session.address)
    && devices.some(device => matchesEndpoint(session, device));
}
function Action({ id, label, text = label, onPress, disabled = false, subtle = false, compact = false }: { id: string; label: string; text?: string; onPress(): void | Promise<void>; disabled?: boolean; subtle?: boolean; compact?: boolean }) {
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, subtle && styles.subtleButton, compact && styles.compactButton, disabled && styles.disabled, pressed && !disabled && styles.pressed]}>
    <Text style={[styles.buttonText, subtle && styles.subtleButtonText]}>{text}</Text>
  </Pressable>;
}
function Field({ label, value, onChangeText, disabled, secret = false, url = false, numeric = false }: { label: string; value: string; onChangeText(value: string): void; disabled: boolean; secret?: boolean; url?: boolean; numeric?: boolean }) {
  return <View style={styles.field}><Text style={styles.label}>{label}</Text><TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText}
    editable={!disabled} secureTextEntry={secret} autoCapitalize="none" autoCorrect={false} keyboardType={url ? 'url' : numeric ? 'number-pad' : 'default'}
    textContentType={secret ? 'password' : url ? 'URL' : 'none'} placeholder={url ? 'https://remote.example.com' : undefined}
    placeholderTextColor="#626f82" style={styles.input} /></View>;
}

export default function App({ services = defaultServices }: { services?: MobileServices }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [devices, setDevices] = useState<ManagementDevice[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [share, setShare] = useState<Share | null>(null);
  const [tab, setTab] = useState<'devices' | 'sessions' | 'settings'>('devices');
  const [profile, setProfile] = useState<StreamProfile>(defaultStreamProfile);
  const [profileDraft, setProfileDraft] = useState<StreamProfile>(defaultStreamProfile);
  const [bitrate, setBitrate] = useState(String(defaultStreamProfile.bitrate));
  const [pairedHost, setPairedHost] = useState({ sessionId: '', name: '' });
  const editedProfile = useRef(false);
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
  const { width, height } = useWindowDimensions();
  const wide = width >= 700;
  const screen = Dimensions.get('screen');
  const tablet = Platform.OS === 'ios' ? Platform.isPad : Math.min(screen.width, screen.height) >= 600;
  const landscape = width > height;
  const current = (generation: number) => live.current && epoch.current === generation;
  function queueStorage<T>(operation: () => Promise<T>): Promise<T> {
    const result = storageQueue.current.then(operation, operation);
    storageQueue.current = result.catch(() => {});
    return result;
  }
  function showAccount(value: Account | null) { accountRef.current = value; setAccount(value); }
  function resetView() {
    setPairedHost({ sessionId: '', name: '' });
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
    return { nextDevices, nextSessions };
  }
  async function restoreStreamProfile() {
    const generation = epoch.current;
    try {
      const saved = await services.streamProfile.read();
      if (current(generation) && saved && !editedProfile.current) {
        setProfile(saved); setProfileDraft(saved); setBitrate(String(saved.bitrate));
      }
    } catch { if (current(generation) && !editedProfile.current) setError('画质设置无法从安全存储恢复，将使用默认值。'); }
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
      setServerUrl(saved.serverUrl); showAccount({ client, user, ...saved });
      await load(generation, client);
    } catch (failure) {
      if (!current(generation)) return;
      if ([401, 403].includes(statusOf(failure))) await expire(generation);
      else setError(stage === 'storage' ? '安全存储不可用，无法恢复登录，请重试。' : errorMessage(failure));
    } finally { if (current(generation)) { busyRef.current = false; setBusy(''); } }
  }
  async function run(label: string, operation: (client: ManagementClient, generation: number) => Promise<unknown>) {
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
      setServerUrl(origin); showAccount({ client: issued, user: result.user, serverUrl: origin, token: result.token });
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
  const draftBitrate = /^\d+$/.test(bitrate) ? Number(bitrate) : NaN;
  async function saveStreamProfile(_client: ManagementClient, generation: number) {
    let next: StreamProfile;
    try { next = validateStreamProfile({ ...profileDraft, bitrate: draftBitrate }); }
    catch (failure) { setError((failure as Error).message); return; }
    try { await services.streamProfile.write(next); }
    catch { if (current(generation)) setError('安全存储不可用，串流偏好未保存。'); return; }
    if (!current(generation)) return;
    setProfile(next); setProfileDraft(next); setBitrate(String(next.bitrate));
    setNotice('本机串流偏好已保存。可在已批准的会话中启动配套播放器或发送给 Windows 控制端。');
  }
  function changeProfile<K extends keyof StreamProfile>(key: K, value: StreamProfile[K]) {
    editedProfile.current = true;
    setProfileDraft(previous => ({ ...previous, [key]: value }));
  }
  function updateSession(value: Session) {
    setSessions(previous => [value, ...previous.filter(item => item.id !== value.id)]);
  }
  function connect(session: Session, action: 'copy' | 'stream' | 'player' | 'send') {
    return run('核对连接授权', async (client, generation) => {
      async function authorized() {
        const { nextDevices, nextSessions } = await load(generation, client);
        if (!current(generation)) return false;
        const latest = nextSessions.find(item => item.id === session.id);
        if (latest && canConnect(latest, accountRef.current!.user.id, nextDevices) && latest.deviceId === session.deviceId
          && latest.address === session.address && latest.network === session.network) return true;
        setError('会话已失效、主机离线或地址已变化，请核对后重新申请。');
        return false;
      }
      if (!await authorized()) return;
      if (action === 'send') {
        const updated = await client.sendProfile(session.id, profile);
        if (current(generation)) {
          updateSession(updated);
          setNotice('已发送。请在同一账号的 Windows 控制端刷新并选择「按移动端设置串流」。');
        }
        return;
      }
      if (action !== 'player' || Platform.OS !== 'android') {
        await services.copyAddress(session.address);
        if (!current(generation)) return;
        if (action === 'copy') { setNotice('已复制会话绑定地址。'); return; }
        if (!await authorized()) return;
      }
      const name = pairedHost.sessionId === session.id ? pairedHost.name : '';
      if (action === 'player') {
        const { serverUrl, token, user } = accountRef.current!;
        const opened = await services.openPlayer(profile.app, playerUrl(profile), {
          serverUrl, token, userId: user.id, sessionId: session.id, deviceId: session.deviceId, address: session.address, network: session.network,
        });
        if (!current(generation)) return;
        if (Platform.OS === 'android') {
          if (!opened) setError('无法打开内置播放器，请检查安装版本或结束已有播放。');
        } else if (!opened) setError('地址已复制。无法打开 Open Remote Player，请安装配套播放器，或使用 Moonlight 手动设置画质。');
        else setNotice('已请求使用保存的画质。请在播放器内核对主机和实际帧率。');
        return;
      }
      const opened = await services.openMoonlight(name, profile.app);
      if (current(generation)) setNotice(opened
        ? '地址已复制，已请求打开 Moonlight。请在播放器中核对主机、应用和画质。'
        : '地址已复制。请手动打开 Moonlight 添加主机并选择应用。');
    });
  }
  useEffect(() => {
    live.current = true;
    void restore();
    void restoreStreamProfile();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active' && accountRef.current && !busyRef.current) void run('刷新列表', (client, generation) => load(generation, client));
    });
    return () => { live.current = false; ++epoch.current; subscription.remove(); };
  }, [services]);

  const disabled = Boolean(busy);
  return <SafeAreaProvider><SafeAreaView style={styles.safeArea}><KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView contentContainerStyle={[styles.page, wide && styles.tabletPage]} keyboardShouldPersistTaps="handled">
      <View style={styles.brandRow}><View style={styles.brandMark}><Text style={styles.brandLetter}>O</Text></View><View style={styles.flex}><Text style={styles.brand}>Open Remote</Text><Text style={styles.eyebrow}>远程设备，随时连接</Text></View>
        {account && <Action id="refresh" label="刷新列表" text="刷新" onPress={() => run('刷新列表', (client, generation) => load(generation, client))} disabled={disabled} subtle compact />}</View>
      {account ? <View style={styles.accountRow}><View style={styles.flex}><Text style={styles.accountName}>{account.user.username}</Text><Text style={styles.origin} selectable>{account.serverUrl}</Text></View><Text style={styles.layoutHint}>{landscape ? '横屏' : '竖屏'}</Text><Action id="logout" label="退出登录" text="退出" onPress={logout} subtle compact /></View> : <View style={styles.authIntro}>
        <Text style={styles.title}>连接你的远程设备</Text><Text style={styles.intro}>登录管理服务，设备与连接授权尽在掌握。</Text></View>}
      {error ? <View style={styles.errorBox}><Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.errorText}>{error}</Text></View> : null}
      {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
      {busy ? <View style={styles.busyRow}><ActivityIndicator color="#246be8" size="small" /><Text style={styles.meta}>{busy}…</Text></View> : null}
      {!account ? <View style={styles.authCard}>
        <Text style={styles.sectionTitle}>{mode === 'login' ? '登录管理服务' : '创建账号'}</Text>
        <Field label="服务地址" value={serverUrl} onChangeText={setServerUrl} disabled={disabled} url />
        <Field label="用户名" value={username} onChangeText={setUsername} disabled={disabled} />
        <Field label="密码" value={secret} onChangeText={setSecret} disabled={disabled} secret />
        {mode === 'register' && <Field label="注册邀请码" value={inviteCode} onChangeText={setInviteCode} disabled={disabled} />}
        <Action id="authenticate" label={mode === 'login' ? '登录' : '创建账号'} onPress={authenticate} disabled={disabled || !serverUrl.trim() || !username.trim() || !secret || mode === 'register' && !inviteCode.trim()} />
        <Action id="auth-mode" label={mode === 'login' ? '切换到注册' : '返回登录'} onPress={() => { setMode(mode === 'login' ? 'register' : 'login'); setInviteCode(''); setError(''); }} disabled={disabled} subtle />
        {error && <><Action id="restore" label="重试恢复登录" onPress={restore} disabled={disabled} subtle /><Action id="clear-login" label="清除本机登录" onPress={logout} disabled={disabled} subtle /></>}
        <Text style={styles.footnote}>登录凭据仅保存在系统安全存储。{Platform.OS === 'android' ? '已内置串流播放器。' : '串流需要 Open Remote Player 或 Moonlight。'}</Text>
      </View> : <>
        <View style={styles.tabs}>{(['devices', 'sessions', 'settings'] as const).map(value => <Pressable key={value} testID={`tab-${value}`} accessibilityRole="tab" accessibilityState={{ selected: tab === value, disabled }} accessibilityLabel={value === 'devices' ? '设备' : value === 'sessions' ? '会话' : '连接设置'} disabled={disabled} onPress={() => { setShare(null); setTab(value); }} style={[styles.tab, tab === value && styles.activeTab]}>
          <Text style={[styles.tabText, tab === value && styles.activeTabText]}>{value === 'devices' ? '设备' : value === 'sessions' ? '会话' : '连接设置'} {value !== 'settings' && <Text style={styles.count}>{value === 'devices' ? devices.length : sessions.length}</Text>}</Text>
        </Pressable>)}</View>
        {tab === 'devices' ? <>
          <View style={styles.sectionHeading}><Text style={styles.sectionNumber}>我的设备</Text><Text style={styles.meta}>{devices.length} 台已授权</Text></View>
          {!devices.length && <View style={styles.empty}><Text style={styles.emptyTitle}>还没有设备</Text><Text style={styles.meta}>在桌面端添加主机，或输入所有者给你的分享码。</Text></View>}
          <View style={wide ? styles.cardsGrid : undefined}>{devices.map(device => {
            const own = sessions.find(s => s.deviceId === device.id && s.requesterId === account.user.id && (s.status === 'approved' || s.status === 'pending'));
            return <View key={device.id} style={[styles.card, wide && styles.gridCard]}>
            <View style={styles.cardHeading}><View accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.deviceIcon, device.online !== true && styles.deviceIconOffline]}><View style={[styles.monitorScreen, device.online !== true && styles.monitorScreenOffline]} /><View style={[styles.monitorStand, device.online !== true && styles.monitorStandOffline]} /></View><View style={styles.flex}><Text style={styles.cardTitle}>{device.name}</Text><Text style={styles.meta}>{device.platform || '平台未知'} · {device.ownerId === account.user.id ? '我的设备' : '已授权'}</Text></View>
              <View style={[styles.status, device.online === true && styles.online]}><View style={[styles.statusDot, device.online === true && styles.onlineDot]} /><Text style={[styles.statusText, device.online === true && styles.onlineText]}>{device.online === true ? '在线' : device.online === false ? '离线' : '状态未知'}</Text></View></View>
            <View style={styles.addressBox}><Text style={styles.dataLabel}>当前地址 · {networkName(device.network)}</Text><Text style={styles.address} selectable>{device.address || '地址未知'}</Text></View>
            <View style={styles.actions}><View style={styles.flex}>{own
              ? <Action id={`view-${device.id}`} label={`查看会话 ${device.name}`} text="查看会话" disabled={disabled} onPress={() => { setShare(null); setTab('sessions'); }} />
              : <Action id={`request-${device.id}`} label={`申请连接 ${device.name}`} text="申请连接" onPress={() => run('申请连接', async (client, generation) => {
              if (device.online !== true) return;
              const value = await client.request(device.id); if (current(generation)) { updateSession(value); setShare(null); setTab('sessions'); setNotice('连接申请已提交。'); }
            })} disabled={disabled || device.online !== true} />}</View>
              {device.ownerId === account.user.id && <View style={styles.flex}><Action id={`share-${device.id}`} label={`分享设备 ${device.name}`} text="分享设备" onPress={() => run('生成分享码', async (client, generation) => {
                const value = await client.share(device.id); if (current(generation)) setShare({ deviceId: device.id, ...value });
              })} disabled={disabled} subtle /></View>}</View>
            {share?.deviceId === device.id && <View style={styles.shareBox}><Text style={styles.dataLabel}>短期分享码</Text><Text style={styles.shareCode} selectable>{share.code}</Text><Text style={styles.meta}>有效至 {new Date(share.expiresAt).toLocaleString('zh-CN')}</Text></View>}
          </View>; })}</View>
          <View style={styles.claimCard}><Text style={styles.sectionTitle}>接入一台共享设备</Text><Text style={styles.meta}>请向设备所有者索取有效的分享码。</Text><Field label="设备分享码" value={claimCode} onChangeText={setClaimCode} disabled={disabled} />
            <Action id="claim" label="认领设备" disabled={disabled || !claimCode.trim()} onPress={() => run('认领设备', async (client, generation) => {
              await client.claim(claimCode.trim()); if (!current(generation)) return; await load(generation, client); if (current(generation)) { setClaimCode(''); setNotice('设备已认领。'); }
            })} /></View>
        </> : tab === 'sessions' ? <>
          <View style={styles.sectionHeading}><Text style={styles.sectionNumber}>连接会话</Text><Text style={styles.meta}>授权状态与绑定地址</Text></View>
          {!sessions.length && <View style={styles.empty}><Text style={styles.emptyTitle}>暂时没有会话</Text><Text style={styles.meta}>从设备页申请连接，或等待其他用户发来申请。</Text></View>}
          {sessions.map(session => {
            const owned = devices.some(device => device.id === session.deviceId && device.ownerId === account.user.id);
            const active = session.status === 'pending' || session.status === 'approved';
            const copyable = canConnect(session, account.user.id, devices);
            return <View key={session.id} style={styles.card}><View style={styles.cardHeading}><Text style={[styles.cardTitle, styles.flex]}>{session.deviceName}</Text><View style={[styles.status, session.status === 'approved' && styles.online, session.status === 'pending' && styles.pending]}><Text style={[styles.statusText, session.status === 'approved' && styles.onlineText, session.status === 'pending' && styles.pendingText]}>{statuses[session.status]}</Text></View></View>
              <Text style={styles.meta}>申请人 · {session.requesterName}</Text><View style={styles.addressBox}><Text style={styles.dataLabel}>会话绑定地址 · {networkName(session.network)}</Text><Text style={styles.address} selectable>{validAddress(session.address) ? session.address : '地址未知'}</Text></View>
              {owned && session.status === 'pending' && <View style={styles.actions}><View style={styles.flex}><Action id={`approve-${session.id}`} label={`批准 ${session.requesterName} 的申请`} text="批准" disabled={disabled} onPress={() => run('批准申请', async (client, generation) => {
                const value = await client.decide(session.id, true); if (current(generation)) updateSession(value);
              })} /></View><View style={styles.flex}><Action id={`reject-${session.id}`} label={`拒绝 ${session.requesterName} 的申请`} text="拒绝" disabled={disabled} subtle onPress={() => run('拒绝申请', async (client, generation) => {
                const value = await client.decide(session.id, false); if (current(generation)) updateSession(value);
              })} /></View></View>}
              {copyable && <>
                <Text style={styles.profileSummary}>{profile.app} · {profileSummary(profile)}</Text>
                {Platform.OS === 'android' && <Field label="Moonlight 已配对主机名（选填）" disabled={disabled}
                  value={pairedHost.sessionId === session.id ? pairedHost.name : ''}
                  onChangeText={name => setPairedHost({ sessionId: session.id, name })} />}
                {pairedHost.sessionId === session.id && pairedHost.name.trim() !== '' &&
                  <Text style={styles.meta}>将按名称在「{pairedHost.name}」启动「{profile.app}」。请确认它对应 {session.address}，重名时请留空并手选主机。</Text>}
                <Action id={`player-${session.id}`} label={`打开 Open Remote Player ${session.deviceName}`}
                  text={Platform.OS === 'android' ? '使用内置播放器连接' : '按保存画质启动播放器'}
                  disabled={disabled} onPress={() => connect(session, 'player')} />
                <Text style={styles.meta}>{Platform.OS === 'android'
                  ? '内置播放器只连接本次获批地址。首次连接仍需在主机输入 PIN，返回可停止播放。下方是外部 Moonlight 的可选入口。'
                  : '在 Open Remote Player 确认本次画质，手动选择对应的主机和应用。'}</Text>
                <View style={styles.sessionActions}>
                  <Action id={`copy-${session.id}`} label={`复制地址 ${session.deviceName}`} text="复制地址" disabled={disabled} subtle onPress={() => connect(session, 'copy')} />
                  <Action id={`stream-${session.id}`} label={`打开 Moonlight ${session.deviceName}`} text="打开 Moonlight" disabled={disabled} onPress={() => connect(session, 'stream')} />
                </View>
                <Action id={`send-profile-${session.id}`} label={`发送设置到 Windows 控制端 ${session.deviceName}`} text="发送设置到 Windows 控制端" disabled={disabled} subtle onPress={() => connect(session, 'send')} />
              </>}
              {session.status === 'approved' && session.requesterId === account.user.id && !copyable &&
                <Text style={styles.meta}>主机离线或会话地址已变化，请刷新后核对。</Text>}
              {active && (owned || session.requesterId === account.user.id) && <Action id={`end-${session.id}`} label={`结束会话 ${session.deviceName}`} text="结束会话" disabled={disabled} subtle onPress={() => run('结束会话', async (client, generation) => {
                const value = await client.end(session.id); if (current(generation)) updateSession(value);
              })} />}
            </View>;
          })}
          <View style={styles.guide}><Text style={styles.sectionTitle}>可选的外部 Moonlight 连接</Text><Text style={styles.guideText}>1. 首次连接请在 Moonlight 添加已批准的地址。{Platform.OS === 'android' ? '已配对时请核对主机名，填写后会尝试启动所选应用。' : ''}</Text><Text style={styles.guideText}>2. 按 Moonlight 提示在主机端完成 PIN 配对，再选择应用开始串流。</Text><Text style={styles.guideText}>3. 使用 EasyTier、Tailscale 或其他 VPN 地址时，手机须先具备可达该地址的 VPN 路由。</Text><Text style={styles.footnote}>官方 Moonlight 需手动设置画质。结束授权后请同时停止外部播放器。</Text></View>
        </> : <View style={styles.settingsCard}>
          <Text style={styles.sectionTitle}>移动端连接设置</Text>
          <Text style={styles.meta}>设置保存在本机。要在 Windows 控制端使用，请在已批准的会话中发送设置。</Text>
          <Field label="主机应用名称" value={profileDraft.app} onChangeText={value => changeProfile('app', value)} disabled={disabled} />
          <Text style={styles.label}>高帧率预设 · 144 FPS</Text>
          <View style={styles.optionGroup}>{highFrameRatePresets.map(preset => {
            const selected = profileDraft.resolution === preset.resolution && profileDraft.fps === 144 && draftBitrate === preset.bitrate;
            const label = preset.label + (preset.id === (tablet ? 'tablet' : 'phone') ? ' · 推荐' : '');
            return <Pressable key={preset.id} testID={`preset-${preset.id}`} accessibilityRole="button" accessibilityLabel={label}
              accessibilityState={{ selected, disabled }} disabled={disabled} onPress={() => {
                editedProfile.current = true;
                setProfileDraft(previous => ({ ...previous, resolution: preset.resolution, fps: 144 }));
                setBitrate(String(preset.bitrate));
              }} style={[styles.option, selected && styles.selectedOption]}>
              <Text style={[styles.optionText, selected && styles.selectedOptionText]}>{label}</Text>
            </Pressable>;
          })}</View>
          <Text style={styles.meta}>144 FPS 是串流目标。{Platform.OS === 'ios' ? 'iPhone 和 iPad 受屏幕上限和系统调度限制。' : '显示 144 Hz 需要屏幕和系统支持。'}实际收帧及显示数据见配套播放器。</Text>
          <Text style={styles.label}>分辨率</Text>
          <View style={styles.optionGroup}>{(['1280x720', '1920x1080', '2560x1440', '3840x2160'] as const).map(value => <Pressable key={value} testID={`resolution-${value}`} accessibilityRole="radio" accessibilityState={{ selected: profileDraft.resolution === value, disabled }} disabled={disabled} onPress={() => changeProfile('resolution', value)} style={[styles.option, profileDraft.resolution === value && styles.selectedOption]}><Text style={[styles.optionText, profileDraft.resolution === value && styles.selectedOptionText]}>{value.replace('x', ' × ')}</Text></Pressable>)}</View>
          <Text style={styles.label}>帧率</Text>
          <View style={styles.optionGroup}>{([30, 60, 90, 120, 144] as const).map(value => <Pressable key={value} testID={`fps-${value}`} accessibilityRole="radio" accessibilityState={{ selected: profileDraft.fps === value, disabled }} disabled={disabled} onPress={() => changeProfile('fps', value)} style={[styles.option, profileDraft.fps === value && styles.selectedOption]}><Text style={[styles.optionText, profileDraft.fps === value && styles.selectedOptionText]}>{value} FPS</Text></Pressable>)}</View>
          <Field label="视频码率 · Mbps" numeric value={bitrate} onChangeText={value => { editedProfile.current = true; setBitrate(value); }} disabled={disabled} />
          <Text style={styles.label}>视频编码</Text>
          <View style={styles.optionGroup}>{(['auto', 'h264', 'hevc', 'av1'] as const).map(value => <Pressable key={value} testID={`codec-${value}`} accessibilityRole="radio" accessibilityState={{ selected: profileDraft.codec === value, disabled }} disabled={disabled} onPress={() => changeProfile('codec', value)} style={[styles.option, profileDraft.codec === value && styles.selectedOption]}><Text style={[styles.optionText, profileDraft.codec === value && styles.selectedOptionText]}>{value === 'auto' ? '自动' : value === 'h264' ? 'H.264' : value === 'hevc' ? 'HEVC' : 'AV1'}</Text></Pressable>)}</View>
          <View style={styles.switchRow}><Text style={styles.label}>全屏启动</Text><Switch accessibilityLabel="全屏启动" value={profileDraft.fullscreen} onValueChange={value => changeProfile('fullscreen', value)} disabled={disabled} trackColor={{ false: '#d6deea', true: '#a9c8ff' }} thumbColor={profileDraft.fullscreen ? '#246be8' : '#ffffff'} /></View>
          <Text style={styles.profileSummary}>{Number.isInteger(draftBitrate) && draftBitrate >= 1 && draftBitrate <= 150 ? profileSummary({ ...profileDraft, bitrate: draftBitrate }) : '码率应为 1–150 Mbps 的整数。'}</Text>
          <Action id="save-stream-profile" label="保存串流设置" text="保存串流设置" onPress={() => run('保存串流设置', saveStreamProfile)} disabled={disabled} />
          <Text style={styles.footnote}>Open Remote Player 在下次启动时应用画质。官方 Moonlight 需手动设置。全屏开关仅适用于 Windows。</Text>
        </View>}
      </>}
      <Text style={styles.footer}>OPEN REMOTE · 设备在远方，控制在手边</Text>
    </ScrollView>
  </KeyboardAvoidingView></SafeAreaView></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f4f6f9' }, fill: { flex: 1 }, flex: { flex: 1, minWidth: 0 },
  page: { width: '100%', maxWidth: 680, alignSelf: 'center', padding: 16, paddingTop: 20, paddingBottom: 28 }, tabletPage: { maxWidth: 960, paddingHorizontal: 24 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandMark: { width: 38, height: 38, borderRadius: 11, backgroundColor: '#246be8', alignItems: 'center', justifyContent: 'center' },
  brandLetter: { fontSize: 25, fontWeight: '800', color: '#ffffff' }, brand: { color: '#202632', fontWeight: '700', fontSize: 18 },
  eyebrow: { color: '#626f82', fontSize: 11, lineHeight: 16, marginTop: 2 },
  accountRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 }, accountName: { color: '#202632', fontSize: 14, fontWeight: '600', lineHeight: 22 }, layoutHint: { color: '#626f82', fontSize: 11 },
  origin: { color: '#626f82', fontSize: 11, lineHeight: 18 }, authIntro: { marginTop: 32, marginBottom: 24 },
  title: { fontSize: 26, lineHeight: 36, fontWeight: '700', color: '#202632' },
  intro: { color: '#626f82', fontSize: 13, lineHeight: 22, marginTop: 8 },
  authCard: { backgroundColor: '#ffffff', borderRadius: 18, padding: 20, borderWidth: 1, borderColor: '#e4e9f0' },
  sectionNumber: { color: '#202632', fontSize: 16, fontWeight: '600', lineHeight: 24 },
  sectionTitle: { color: '#202632', fontSize: 18, fontWeight: '600', lineHeight: 26, marginBottom: 4 },
  field: { marginTop: 18, marginBottom: 4 }, label: { color: '#4c586b', fontSize: 13, fontWeight: '500', marginBottom: 8 },
  input: { minHeight: 48, paddingHorizontal: 13, paddingVertical: 12, borderWidth: 1, borderColor: '#e4e9f0', borderRadius: 9, backgroundColor: '#f8fafc', color: '#202632', fontSize: 15 },
  button: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 11, backgroundColor: '#246be8', borderRadius: 9, justifyContent: 'center', alignItems: 'center', marginTop: 10 },
  buttonText: { color: '#ffffff', fontSize: 14, fontWeight: '600', textAlign: 'center', lineHeight: 20 },
  subtleButton: { backgroundColor: '#f4f7fc', borderWidth: 1, borderColor: '#e4e9f0' }, subtleButtonText: { color: '#4d607b' },
  compactButton: { minHeight: 44, marginTop: 0, paddingHorizontal: 12, paddingVertical: 8 }, disabled: { opacity: 0.42 }, pressed: { opacity: 0.75 },
  footnote: { fontSize: 11, lineHeight: 19, color: '#626f82', marginTop: 16 },
  tabs: { flexDirection: 'row', backgroundColor: '#e8edf4', padding: 4, borderRadius: 11, marginBottom: 22 },
  tab: { minHeight: 40, flex: 1, borderRadius: 8, alignItems: 'center', justifyContent: 'center' }, activeTab: { backgroundColor: '#ffffff' },
  tabText: { color: '#626f82', fontSize: 14, fontWeight: '600' }, activeTabText: { color: '#246be8' }, count: { fontSize: 11, fontWeight: '500' },
  sectionHeading: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' },
  card: { padding: 16, borderWidth: 1, borderColor: '#e4e9f0', backgroundColor: '#ffffff', borderRadius: 15, marginBottom: 12 },
  cardsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 }, gridCard: { width: '48%', marginBottom: 0 },
  cardHeading: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 4 }, cardTitle: { color: '#202632', fontSize: 16, lineHeight: 23, fontWeight: '600', marginBottom: 3 },
  deviceIcon: { width: 42, height: 42, borderRadius: 11, backgroundColor: '#edf4ff', alignItems: 'center', justifyContent: 'center' }, deviceIconOffline: { backgroundColor: '#f0f2f6' },
  monitorScreen: { width: 25, height: 17, borderWidth: 2, borderColor: '#337dff', borderRadius: 3 }, monitorStand: { width: 14, height: 3, backgroundColor: '#337dff', borderRadius: 2, marginTop: 3 },
  monitorScreenOffline: { borderColor: '#a8b2c1' }, monitorStandOffline: { backgroundColor: '#a8b2c1' },
  meta: { color: '#626f82', fontSize: 12, lineHeight: 19 }, addressBox: { backgroundColor: '#f7f9fc', borderRadius: 9, paddingHorizontal: 12, paddingVertical: 10, marginTop: 12, marginBottom: 2 },
  dataLabel: { color: '#626f82', fontSize: 11, lineHeight: 18, marginBottom: 3 }, address: { color: '#35435a', fontSize: 16, fontWeight: '500', lineHeight: 23 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: '#f0f2f6', borderRadius: 6, paddingVertical: 4, paddingHorizontal: 7 }, statusText: { color: '#626f82', fontSize: 10, fontWeight: '500', lineHeight: 16 },
  statusDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#98a3b3' }, online: { backgroundColor: '#eaf7f0' }, onlineText: { color: '#238255' }, onlineDot: { backgroundColor: '#2fa66c' },
  pending: { backgroundColor: '#fff5df' }, pendingText: { color: '#996a14' }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 }, sessionActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  shareBox: { marginTop: 16, borderTopWidth: 1, borderColor: '#e4e9f0', paddingTop: 12 }, shareCode: { color: '#246be8', fontSize: 25, fontWeight: '700', letterSpacing: 2, marginBottom: 8 },
  claimCard: { marginTop: 8, padding: 18, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e4e9f0', borderRadius: 15 },
  empty: { padding: 24, backgroundColor: '#ffffff', borderWidth: 1, borderStyle: 'dashed', borderColor: '#d6deea', borderRadius: 14, marginBottom: 12 }, emptyTitle: { color: '#35435a', fontSize: 17, fontWeight: '600', marginBottom: 8 },
  guide: { marginTop: 8, padding: 18, backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e4e9f0', borderRadius: 15 }, guideText: { color: '#617087', fontSize: 12, lineHeight: 22, marginTop: 10 },
  settingsCard: { backgroundColor: '#ffffff', borderRadius: 15, padding: 18, borderWidth: 1, borderColor: '#e4e9f0' }, optionGroup: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4, marginBottom: 14 }, option: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: '#d9e1ed', borderRadius: 8, paddingVertical: 9, paddingHorizontal: 12, backgroundColor: '#f8fafc' }, selectedOption: { borderColor: '#246be8', backgroundColor: '#edf4ff' }, optionText: { color: '#52627a', fontSize: 12, fontWeight: '600' }, selectedOptionText: { color: '#246be8' }, switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 }, profileSummary: { color: '#23649b', backgroundColor: '#e8f2ff', padding: 12, borderRadius: 8, fontSize: 12, lineHeight: 20, marginTop: 12 },
  errorBox: { backgroundColor: '#fff0ef', borderLeftWidth: 3, borderColor: '#d9574d', borderRadius: 8, padding: 12, marginBottom: 14 }, errorText: { color: '#a13a33', fontSize: 13, lineHeight: 21 },
  notice: { color: '#23649b', backgroundColor: '#e8f2ff', padding: 12, borderRadius: 8, fontSize: 13, lineHeight: 21, marginBottom: 14 },
  busyRow: { flexDirection: 'row', gap: 9, alignItems: 'center', marginBottom: 14 }, footer: { textAlign: 'center', color: '#626f82', fontSize: 10, marginTop: 28, lineHeight: 18 },
});
