import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { AuditEvent, Device, LocalConfig, LocalState, Network, StreamProfile } from '@open-remote/core';

type Page = 'devices' | 'settings' | 'diagnostics' | 'audit';
const pages: { id: Page; name: string; description: string; path: string }[] = [
  { id: 'devices', name: '设备', description: '选择你的电脑，连接熟悉的桌面。', path: 'M3 4h18v12H3zM8 21h8M12 16v5' },
  { id: 'settings', name: '设置', description: '配置控制服务、本机地址与默认串流参数。', path: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2' },
  { id: 'diagnostics', name: '组件诊断', description: '核对本机组件与网络路径，先确认事实，再开始连接。', path: 'M3 12h4l3-8 4 16 3-8h4' },
  { id: 'audit', name: '审计', description: '查看控制服务返回的访问与设备操作记录。', path: 'M6 3h12v18H6zM9 8h6M9 12h6M9 16h4' },
];
const networkNames: Record<Network, string> = { easytier: 'EasyTier', tailscale: 'Tailscale', manual: '手动地址' };
const codecNames: Record<StreamProfile['codec'], string> = { auto: '自动选择', h264: 'H.264', hevc: 'HEVC / H.265', av1: 'AV1' };
const sessionNames = { pending: '等待主机批准', approved: '主机已批准', rejected: '主机已拒绝', ended: '连接已结束' };
const fileNames = { offered: '等待接收', transferring: '传输与校验中', completed: '已保存', declined: '已拒收', cancelled: '已取消', failed: '未完成' };
const filePhases = { preparing: '正在准备文件', running: '等待对方或正在传输', verifying: '正在验证并保存' };
const actionNames: Record<string, string> = {
  login: '登录', register: '注册', logout: '退出登录', enroll: '登记设备', share: '创建设备共享',
  claim: '领取设备共享', revoke: '撤销设备共享', remove: '移除设备', request: '申请连接',
  approve: '批准连接', reject: '拒绝连接', pair: '配对主机', stream: '启动串流', stop: '结束连接',
  'device.enroll': '登记设备', 'device.share': '创建设备共享', 'device.claim': '领取设备共享',
  'session.request': '申请连接', 'session.approve': '批准连接', 'session.reject': '拒绝连接',
  'clipboard.sent': '发送剪贴板文本', 'clipboard.received': '接收剪贴板文本', 'clipboard.dismissed': '丢弃剪贴板文本',
  'file.offered': '发送文件邀请', 'file.accepted': '接受文件', 'file.completed': '文件已保存',
  'file.declined': '拒收文件', 'file.cancelled': '取消文件传输', 'file.failed': '文件传输未完成',
};

function Icon({ path, size = 20 }: { path: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

function formatDate(value: string | null) {
  if (!value) return '尚无记录';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function validateConfig(config: LocalConfig): string | null {
  try {
    const url = new URL(config.serverUrl);
    if (url.username || url.password || url.search || url.hash) return '控制服务地址不能包含登录凭据、查询参数或片段。';
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return '远程控制服务必须使用 HTTPS；HTTP 仅允许本机回环地址。';
  } catch { return '请输入完整的控制服务地址，例如 https://remote.example.com。'; }
  if (!config.deviceName.trim()) return '请输入本机设备名称。';
  if (!config.profile.app.trim()) return '请输入主机应用名称，也可以在连接批准后读取应用列表。';
  if (!Number.isInteger(config.profile.bitrate) || config.profile.bitrate < 1 || config.profile.bitrate > 150) return '码率需要为 1–150 Mbps 的整数。';
  return null;
}

export function NetworkSettings({ state, draft, blocked, configChanged, onModeChange, onNetworkChange, onAddressChange, onJoin, onLeave }: {
  state: LocalState; draft: LocalConfig; blocked: boolean; configChanged: boolean;
  onModeChange(mode: LocalConfig['networkMode']): void; onNetworkChange(network: Network): void;
  onAddressChange(address: string): void; onJoin(): void; onLeave(): void;
}) {
  const owned = draft.networkMode === 'owned';
  const runtime = state.networkState;
  const active = ['joining', 'waiting', 'ready', 'leaving'].includes(runtime.status);
  const statusNames = { idle: '尚未加入', joining: '正在加入，等待 Windows 授权', waiting: '等待网络分配地址', ready: '实际地址就绪', leaving: '正在退出并清理', stopped: '已退出', failed: '加入未完成' };
  return <>
    <div className="field full"><label htmlFor="network-mode">本机组网方式</label><select id="network-mode" value={draft.networkMode} disabled={blocked || Boolean(state.deviceId) || active} onChange={event => onModeChange(event.target.value as LocalConfig['networkMode'])}><option value="external">使用现有网络</option><option value="owned">由本应用加入专用网络</option></select><small>{state.deviceId ? '切换组网方式需要先移除本机后重新登记；现有共享与连接授权将失效。' : '保留现有网络，或主动加入管理服务配置的专用 EasyTier 网络。'}</small></div>
    <div className="field"><label htmlFor="network">连接网络</label><select id="network" value={draft.network} disabled={blocked || owned} onChange={event => onNetworkChange(event.target.value as Network)}>{Object.entries(networkNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></div>
    <div className="field full"><label htmlFor="address">{owned ? '实际组网地址' : '本机连接地址'}</label><input id="address" value={owned ? state.config.networkMode === 'owned' ? runtime.address ?? '' : '' : draft.address} readOnly={owned} onChange={owned ? undefined : event => onAddressChange(event.target.value)} placeholder={owned ? '加入后自动获取实际 IPv4 地址' : '填写另一台设备可到达的组网 IP 或主机名'} /><small>{owned ? '地址由网络组件实际观察，退出后失效；地址就绪不代表对端可达或串流成功。' : '填写被控端的可达地址；登记不会自动创建组网连接。'}</small></div>
    {owned && <div className="field full"><p className="section-copy" role="status" aria-live="polite">{statusNames[runtime.status]}</p>{runtime.error && <p className="banner error" role="alert">{runtime.error}</p>}<div className="inline-actions">{active ? <button className="button" type="button" disabled={runtime.status === 'leaving'} onClick={onLeave}>{runtime.status === 'joining' || runtime.status === 'waiting' ? '取消加入' : runtime.status === 'leaving' ? '正在退出' : '退出专用网络'}</button> : <button className="button" type="button" disabled={blocked || configChanged || !state.user || !state.connected || state.config.networkMode !== 'owned'} onClick={onJoin}>加入专用网络</button>}</div><small>{configChanged ? '先保存组网方式与控制服务设置，再加入。' : '取得实际地址后自动登记本机；退出仅停止本程序拥有的网络实例。'}</small></div>}
  </>;
}

export default function App() {
  const [page, setPage] = useState<Page>('devices');
  const [state, setState] = useState<LocalState | null>(null);
  const [draft, setDraft] = useState<LocalConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [claimCode, setClaimCode] = useState('');
  const [clipboardTarget, setClipboardTarget] = useState('');
  const [fileTarget, setFileTarget] = useState('');
  const [share, setShare] = useState<{ deviceId: string; code: string; expiresAt: string } | null>(null);
  const [appLists, setAppLists] = useState<Record<string, { sessionId: string; apps: string[] } | undefined>>({});
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [auditLoaded, setAuditLoaded] = useState(false);
  const refreshing = useRef(false);
  const cancellingNetwork = useRef(false);
  const active = useRef(true);
  const api = window.openRemote;

  const receive = useCallback((next: LocalState) => {
    setState(next);
    setDraft(previous => previous ?? next.config);
  }, []);

  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    if (!window.openRemote) {
      setError('桌面桥接未加载。请从 Open Remote 桌面应用启动此页面。');
      setLoading(false);
      return;
    }
    refreshing.current = true;
    try {
      const next = await window.openRemote.state();
      if (active.current) receive(next);
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : '无法读取桌面状态。');
    } finally {
      refreshing.current = false;
      if (active.current) setLoading(false);
    }
  }, [receive]);

  useEffect(() => {
    active.current = true;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => { active.current = false; window.clearInterval(timer); };
  }, [refresh]);

  async function execute(label: string, operation: () => Promise<void>) {
    if (busy || !api) return;
    setBusy(label);
    setError(null);
    setNotice(null);
    try { await operation(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作未完成，请重试。'); }
    finally { setBusy(null); }
  }

  function mutate(label: string, operation: () => Promise<LocalState>, success?: string) {
    return execute(label, async () => {
      receive(await operation());
      if (success) setNotice(success);
    });
  }

  async function loadAudit() {
    await execute('读取审计', async () => { setEvents(await api.audit()); setAuditLoaded(true); });
  }

  function navigate(next: Page) {
    window.scrollTo({ top: 0 });
    setPage(next);
    setError(null);
    setNotice(null);
    if (next === 'audit' && state?.user) void loadAudit();
  }

  function changeConfig<K extends keyof LocalConfig>(key: K, value: LocalConfig[K]) {
    setDraft(previous => previous ? { ...previous, [key]: value } : previous);
  }

  function changeNetworkMode(networkMode: LocalConfig['networkMode']) {
    setDraft(previous => previous ? { ...previous, networkMode, ...(networkMode === 'owned' ? { network: 'easytier', address: '' } as const : {}) } : previous);
  }

  async function leaveNetwork() {
    if (cancellingNetwork.current || !api) return;
    cancellingNetwork.current = true;
    setError(null);
    try { receive(await api.leaveNetwork()); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '网络退出状态尚未确认。'); }
    finally { cancellingNetwork.current = false; }
  }

  function changeProfile<K extends keyof StreamProfile>(key: K, value: StreamProfile[K]) {
    setDraft(previous => previous ? { ...previous, profile: { ...previous.profile, [key]: value } } : previous);
  }

  function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const validation = validateConfig(draft);
    if (validation) { setError(validation); return; }
    void execute('保存设置', async () => {
      const next = await api.saveConfig(draft);
      receive(next);
      setDraft(next.config);
      setNotice('设置已保存。后续连接将使用这些参数。');
    });
  }

  function authenticate(event: FormEvent) {
    event.preventDefault();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) { setError('用户名需为 3–32 位小写字母、数字、点、下划线或短横线。'); return; }
    if (password.length < 12 || password.length > 128) { setError('密码长度需为 12–128 位。'); return; }
    if (authMode === 'register' && !inviteCode.trim()) { setError('注册需要邀请码。'); return; }
    void execute(authMode === 'login' ? '登录' : '注册', async () => {
      receive(await api.authenticate({ mode: authMode, username, password, ...(authMode === 'register' ? { inviteCode: inviteCode.trim() } : {}) }));
      setPassword('');
      setInviteCode('');
    });
  }

  const blocked = Boolean(busy) || !api;
  const serverReady = Boolean(state?.user && state.connected);
  const currentPage = pages.find(item => item.id === page)!;
  const pending = state?.sessions.filter(session => session.deviceId === state.deviceId && session.status === 'pending') ?? [];
  const inbound = state?.sessions.filter(session => session.deviceId === state.deviceId && session.status === 'approved') ?? [];
  const configChanged = Boolean(draft && state && JSON.stringify(draft) !== JSON.stringify(state.config));
  const currentDevice = state?.devices.find(device => device.id === state.deviceId);
  const missingMoonlight = state?.diagnostics.components.find(component => component.id === 'moonlight')?.installed === false;
  const clipboardTargets = state?.sessions.filter(session => session.status === 'approved' && (session.deviceId === state.deviceId || session.requesterId === state.user?.id) && state.devices.some(device => device.id === session.deviceId && device.online)) ?? [];
  const clipboardSession = clipboardTargets.some(session => session.id === clipboardTarget) ? clipboardTarget : clipboardTargets[0]?.id ?? '';
  const fileSession = clipboardTargets.some(session => session.id === fileTarget) ? fileTarget : clipboardTargets[0]?.id ?? '';

  function removeOwnedDevice(device: Device) {
    const local = device.id === state?.deviceId;
    if (!window.confirm(`确定从账户移除「${device.name}」？现有共享和连接授权将失效，该设备需要重新登记后才能接受远程请求。`)) return;
    void execute('移除设备', async () => {
      receive(await api.remove(device.id));
      if (share?.deviceId === device.id) setShare(null);
      setNotice(local ? '本机已移除。现在可以重新登记、更换服务或切换账户。' : '设备已从账户移除。');
    });
  }

  function endSession(id: string, cancelling = false) {
    void mutate(cancelling ? '取消申请' : '结束会话', () => api.end(id), cancelling ? '连接申请已取消。' : '会话已结束，设备共享保持不变。');
  }

  function renderDevice(device: Device) {
    if (!state) return null;
    const mine = device.ownerId === state.user?.id;
    const here = device.id === state.deviceId;
    const session = state.sessions.filter(item => item.deviceId === device.id && item.requesterId === state.user?.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    const approved = session?.status === 'approved';
    const waiting = session?.status === 'pending';
    const streaming = state.operation?.deviceId === device.id && state.operation.kind === 'stream';
    const pairing = state.operation?.deviceId === device.id && state.operation.kind === 'pair';
    const list = appLists[device.id];
    const apps = list && list.sessionId === session?.id ? list.apps : undefined;
    return <article className={`device-card${device.online ? '' : ' is-offline'}`} key={device.id}>
      <div className="device-top"><span className="device-symbol"><Icon path="M3 4h18v12H3zM8 21h8M12 16v5" size={25} /></span><span className={`badge ${device.online ? 'good' : 'muted'}`}><i />{device.online ? '在线' : '离线'}</span></div>
      <div className="eyebrow">{here ? '当前设备' : mine ? '我的设备' : '已共享给我'} · {device.platform}</div>
      <h3>{device.name}</h3>
      <div className="device-address mono">{device.address || '未设置连接地址'}</div>
      <dl className="device-details"><div><dt>网络</dt><dd>{networkNames[device.network]}</dd></div><div><dt>最近在线</dt><dd>{formatDate(device.lastSeen)}</dd></div></dl>
      {session && !here && <div className={`session-state ${approved ? 'approved' : ''}`}>
        <span className="status-dot" />{sessionNames[session.status]}{pairing ? ' · 正在配对' : streaming ? ' · 串流中' : ''}
        {approved && !streaming && !pairing && <button className="text-button danger" disabled={blocked || !serverReady} onClick={() => endSession(session.id)}>结束会话</button>}
      </div>}
      <div className="device-actions">
        {streaming || pairing ? <button className="button primary" disabled={blocked} onClick={() => void mutate(pairing ? '取消配对' : '断开串流', () => api.stop(), pairing ? '配对进程已停止。' : '串流进程已停止。')}>{pairing ? '取消配对' : '断开串流'}</button>
          : approved && !here ? <><button className="button" disabled={blocked || !serverReady || !device.online || missingMoonlight || Boolean(state.operation)} onClick={() => void mutate('配对主机', () => api.pair(device.id))}>配对主机</button><button className="button primary" disabled={blocked || !serverReady || !device.online || missingMoonlight || Boolean(state.operation) || configChanged} onClick={() => void mutate('开始串流', () => api.stream(device.id))}>开始串流</button></>
            : waiting && !here ? <button className="button" disabled={blocked || !serverReady} onClick={() => endSession(session.id, true)}>取消申请</button>
            : !here ? <button className="button primary" disabled={blocked || !serverReady || !device.online} onClick={() => void mutate('申请连接', () => api.request(device.id))}>申请连接</button> : <span className="local-device-note">本机提供远程访问</span>}
      </div>
      {approved && !here && <div className="app-picker">
        <button className="text-button" disabled={blocked || missingMoonlight} onClick={() => void execute('读取应用列表', async () => {
          setAppLists(previous => ({ ...previous, [device.id]: undefined }));
          const result = await api.listApps(device.id);
          setAppLists(previous => ({ ...previous, [device.id]: { sessionId: session.id, apps: result } }));
        })}>读取主机应用列表</button>
        {apps && <>
          {apps.length > 0 && <><label htmlFor={`app-${device.id}`}>主机应用</label><select id={`app-${device.id}`} value={draft?.profile.app ?? ''} disabled={blocked} onChange={event => changeProfile('app', event.target.value)}><option value="">选择应用</option>{apps.map(app => <option key={app} value={app}>{app}</option>)}</select><button className="text-button" disabled={blocked || !configChanged} onClick={() => draft && void execute('保存应用', async () => { const validation = validateConfig(draft); if (validation) { setError(validation); return; } const next = await api.saveConfig(draft); receive(next); setDraft(next.config); setNotice('应用选择已保存。'); })}>保存应用选择</button></>}
          <p className="section-copy" role="status">{apps.length === 0 ? '主机未返回应用。请确认已完成 Moonlight 配对，并在主机上检查应用配置。'
            : apps.includes('Virtual Display') ? '本次列表包含 Virtual Display。选择该应用、保存后可开始虚拟显示串流；虚拟显示不保证物理屏熄灭。'
              : '本次列表未包含 Virtual Display。需要虚拟显示时，请在被控端检查 Apollo 与现有驱动后重新读取。'}</p>
        </>}
      </div>}
      <div className="card-footer">{mine ? <><button className="text-button" disabled={blocked || !serverReady} onClick={() => void execute('生成分享码', async () => { setShare({ deviceId: device.id, ...await api.share(device.id) }); })}>分享设备</button><button className="text-button danger" disabled={blocked || !serverReady} onClick={() => void mutate('撤销共享', () => api.revoke(device.id), '该设备的共享授权已撤销。')}>撤销共享</button><button className="text-button danger" disabled={blocked || !serverReady} onClick={() => removeOwnedDevice(device)}>移除设备</button></> : <button className="text-button danger" disabled={blocked || !serverReady} onClick={() => void mutate('移除设备', () => api.remove(device.id))}>移除设备</button>}</div>
    </article>;
  }

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark"><span /><span /></span><div>Open Remote<small>开源远程控制</small></div></div>
      <div className="nav-caption">我的工作台</div>
      <nav aria-label="主导航">{pages.map(item => <button key={item.id} className={`nav-item ${page === item.id ? 'selected' : ''}`} aria-current={page === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}><Icon path={item.path} /><span>{item.name}</span>{item.id === 'devices' && pending.length > 0 && <span className="nav-count">{pending.length}</span>}</button>)}</nav>
      <div className="sidebar-bottom"><div className="sidebar-service"><span className={`status-dot ${state?.connected ? 'online' : ''}`} /><span>{state?.connected ? '控制服务已连接' : '控制服务未连接'}</span></div><p>原生串流 · 自托管控制</p><button className="sidebar-project" disabled={blocked} onClick={() => void execute('打开项目', () => api.openProject())}>项目与开源许可 <span aria-hidden="true">↗</span></button></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><div className="breadcrumb">Open Remote <span>/</span> <strong>{currentPage.name}</strong></div><div className="account">{state?.user ? <><span className="avatar" aria-hidden="true">{state.user.username.slice(0, 1).toUpperCase()}</span><span>{state.user.username}</span><button className="text-button" disabled={blocked} onClick={() => void execute('退出登录', async () => { receive(await api.logout()); setEvents([]); setAuditLoaded(false); setShare(null); })}>退出</button></> : <span className="muted-text">尚未登录</span>}</div></header>
      <main id="main-content">
        <div className="page-heading"><div><h1>{currentPage.name === '设备' ? '我的设备' : currentPage.name}</h1><p>{currentPage.description}</p></div><button className="button quiet" disabled={blocked || loading} onClick={() => void refresh()}><Icon path="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1" size={16} />刷新状态</button></div>
        {error && <div className="banner error" role="alert"><span>{error}</span><button aria-label="关闭错误提示" onClick={() => setError(null)}>×</button></div>}
        {state?.lastError && state.lastError !== error && <div className="banner error" role="alert">{state.lastError}</div>}
        {notice && <div className="banner success" role="status">{notice}</div>}
        {busy && <div className="operation-note" role="status"><span className="spinner" />{busy}中…</div>}
        {state?.operation?.kind === 'pair' && state.operation.pin && <section className="panel pairing-panel" role="status" aria-live="polite"><div><span className="eyebrow">主机配对进行中</span><h2>在被控端输入配对 PIN</h2><p>请在被控设备上打开 Apollo / Sunshine 的本机管理界面，在配对页面输入右侧四位 PIN。完成后，控制台会更新配对状态。</p></div><code aria-label={`配对 PIN ${state.operation.pin}`}>{state.operation.pin}</code><button className="button" disabled={blocked} onClick={() => void mutate('取消配对', () => api.stop())}>取消配对</button></section>}
        {loading && <div className="empty-state"><span className="spinner" /><h2>正在读取桌面状态</h2><p>检查本机配置与控制服务连接。</p></div>}
        {!loading && !state && <div className="empty-state"><Icon path="M12 9v4m0 4h.01M12 3 2 21h20z" size={36} /><h2>暂时无法打开控制台</h2><p>确认桌面主进程已启动，然后重新读取状态。</p><button className="button" onClick={() => void refresh()}>重新读取</button></div>}
        {state && !loading && <>
          {!state.connected && <div className="banner warning"><span>控制服务离线。设备、共享与审批状态可能尚未更新；请检查服务地址与网络。</span><button className="text-button" onClick={() => navigate('settings')}>检查设置</button></div>}
          {page === 'devices' && <>
            {!state.user && <section className="panel auth-panel"><div className="auth-intro"><span className="eyebrow">加入你的工作空间</span><h2>{authMode === 'login' ? '登录控制服务' : '创建访问账号'}</h2><p>账号用于管理设备和连接批准。<br />串流由本机原生组件运行。</p><button className="text-button" onClick={() => navigate('settings')}>配置控制服务地址 →</button></div><form className="auth-form" onSubmit={authenticate}><div className="segmented" aria-label="账号操作"><button type="button" className={authMode === 'login' ? 'active' : ''} onClick={() => setAuthMode('login')}>登录</button><button type="button" className={authMode === 'register' ? 'active' : ''} onClick={() => setAuthMode('register')}>注册</button></div><label htmlFor="username">用户名</label><input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required minLength={3} maxLength={32} pattern="[a-z0-9._-]{3,32}" value={username} onChange={event => setUsername(event.target.value)} placeholder="3–32 位小写字母、数字或 . _ -" /><label htmlFor="password">密码</label><input id="password" type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} required minLength={12} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} placeholder="12–128 位" />{authMode === 'register' && <><label htmlFor="invite-code">邀请码</label><input id="invite-code" required value={inviteCode} onChange={event => setInviteCode(event.target.value)} autoComplete="off" /></>}<button className="button primary" disabled={blocked} type="submit">{authMode === 'login' ? '登录账号' : '使用邀请码注册'}</button></form></section>}
            {pending.length > 0 && <section className="panel approvals"><div className="section-heading"><h2>入站连接申请 <span className="count">{pending.length}</span></h2><span className="eyebrow">需要你的批准</span></div>{pending.map(session => <div className="approval-row" key={session.id}><span className="approval-symbol"><Icon path="m9 5 7 7-7 7M3 12h13M19 4h3v16h-3" /></span><div className="grow"><strong>{session.requesterName}</strong><p>申请访问 {session.deviceName} · {formatDate(session.createdAt)}</p></div><button className="button" disabled={blocked || !serverReady} onClick={() => void mutate('拒绝连接', () => api.decide(session.id, false))}>拒绝</button><button className="button primary" disabled={blocked || !serverReady} onClick={() => void mutate('批准连接', () => api.decide(session.id, true))}>批准</button></div>)}</section>}
            <div className="utility-grid"><section className="panel"><h2>{currentDevice ? '本机已登记' : '将本机作为远程主机'}</h2><p>{currentDevice ? `${currentDevice.name} · ${networkNames[currentDevice.network]}` : state.config.networkMode === 'owned' ? state.networkState.status === 'ready' ? '实际地址已就绪，正在完成本机登记。' : '先在设置中加入专用网络，取得实际地址后自动登记本机。' : '先在设置里填写本机的组网地址，再登记到控制服务。'}</p><div className="inline-actions">{state.config.networkMode === 'owned' ? <button className="button" disabled={blocked} onClick={() => navigate('settings')}>管理专用网络</button> : <button className="button" disabled={blocked || !serverReady || Boolean(state.deviceId)} onClick={() => void mutate('登记本机', () => api.enroll(), '本机已登记。')}>{state.deviceId ? '本机已登记' : '登记本机'}</button>}<button className="text-button" disabled={blocked} onClick={() => void execute('打开主机设置', () => api.openHostSettings())}>打开主机设置 ↗</button></div></section><section className="panel"><h2>通过分享码添加设备</h2><p>分享码只建立设备授权，每次连接仍按审批状态进行。</p><form className="claim-form" onSubmit={event => { event.preventDefault(); if (claimCode.trim()) void execute('添加共享设备', async () => { receive(await api.claim(claimCode.trim())); setClaimCode(''); }); }}><label className="sr-only" htmlFor="claim-code">设备分享码</label><input id="claim-code" value={claimCode} onChange={event => setClaimCode(event.target.value)} placeholder="输入设备分享码" autoComplete="off" required /><button className="button" disabled={blocked || !serverReady || !claimCode.trim()}>添加设备</button></form></section></div>
            {inbound.length > 0 && <section className="panel approvals" aria-label="本机已批准的会话">
              <div className="section-heading"><h2>本机已批准的会话 <span className="count">{inbound.length}</span></h2></div>
              {inbound.map(session => <div className="approval-row" key={session.id}>
                <div className="grow"><strong>{session.requesterName}</strong><p>{session.deviceName} · 批准于 {formatDate(session.updatedAt)}</p></div>
                <button className="button" aria-label={`结束会话 · ${session.requesterName}`} disabled={blocked || !serverReady} onClick={() => endSession(session.id)}>结束会话</button>
              </div>)}
            </section>}
            <div className="section-heading device-section-heading"><div><h2>设备列表 <span className="count">{state.devices.length}</span></h2><p>只有主机批准后，才能配对并开始串流。</p></div><span className="small-label">每 3 秒自动更新</span></div>
            {configChanged && <div className="banner warning"><span>有尚未保存的连接设置，请保存后再开始串流。</span><button className="text-button" onClick={() => navigate('settings')}>查看设置</button></div>}
            {missingMoonlight && <div className="banner warning"><span>未找到 Moonlight 客户端，暂时无法配对或启动串流。</span><button className="text-button" onClick={() => navigate('diagnostics')}>选择组件</button></div>}
            {state.devices.length ? <div className="device-grid">{state.devices.map(renderDevice)}</div> : <div className="empty-state device-empty"><span className="empty-icon"><Icon path="M3 4h18v12H3zM8 21h8M12 16v5" size={34} /></span><h2>还没有可访问的设备</h2><p>{state.user ? '登记这台主机，或通过分享码添加另一台设备。' : '登录后登记主机，或领取设备分享。'}</p></div>}
            {share && <section className="panel share-result" role="status"><div><span className="eyebrow">一次性设备分享</span><h2>将分享码发给接收者</h2><p>到期时间 {formatDate(share.expiresAt)}。接收者领取后，连接仍需由主机批准。</p></div><code>{share.code}</code><button className="text-button" onClick={() => setShare(null)}>收起</button></section>}
            {state.user && <section className="panel clipboard-panel" aria-labelledby="clipboard-heading">
              <div className="section-heading"><div><h2 id="clipboard-heading">剪贴板文本 <span className="count">{state.clipboard.length}</span></h2><p>手动确认后收发，最多 16 KiB，2 分钟内有效。文本经控制服务转发，服务运营者有能力读取内容。</p></div></div>
              {clipboardTargets.length ? <div className="clipboard-send"><div className="field grow"><label htmlFor="clipboard-target">剪贴板接收方</label><select id="clipboard-target" value={clipboardSession} disabled={blocked || !serverReady} onChange={event => setClipboardTarget(event.target.value)}>{clipboardTargets.map(session => <option key={session.id} value={session.id}>{session.deviceId === state.deviceId ? session.requesterName : session.deviceName}</option>)}</select></div><button className="button" disabled={blocked || !serverReady} onClick={() => void mutate('发送剪贴板文本', () => api.sendClipboard(clipboardSession))}>发送当前文本</button></div> : <p className="clipboard-empty">暂无可交换文本的在线会话。先申请连接并由主机批准。</p>}
              {state.clipboard.map(message => <div className="clipboard-row" key={message.id}><div className="grow"><strong>{message.senderName}</strong><p>{message.byteLength} 字节 · 有效至 {formatDate(message.expiresAt)}</p></div><button className="button" disabled={blocked || !serverReady} onClick={() => void mutate('接收剪贴板文本', () => api.receiveClipboard(message.id))}>接收文本</button><button className="text-button danger" disabled={blocked || !serverReady} onClick={() => void mutate('丢弃剪贴板文本', () => api.dismissClipboard(message.id))}>丢弃文本</button></div>)}
            </section>}
            {state.user && <section className="panel clipboard-panel file-panel" aria-labelledby="file-heading">
              <div className="section-heading"><div><h2 id="file-heading">文件传输 <span className="count">{state.files.length}</span></h2><p>每次发送一个文件，最多 2 GiB。接收方确认后保存，校验 SHA-256，不覆盖同名文件。传输经私有中继加密；管理服务可获得传输代码。</p></div></div>
              {!state.filesAvailable ? <p className="clipboard-empty">文件服务未启用。部署者需配置可达的 IPv4 文件中继；详情见项目部署文档。</p> : clipboardTargets.length ? <div className="clipboard-send"><div className="field grow"><label htmlFor="file-target">文件接收方</label><select id="file-target" value={fileSession} disabled={blocked || !serverReady || Boolean(state.fileTask)} onChange={event => setFileTarget(event.target.value)}>{clipboardTargets.map(session => <option key={session.id} value={session.id}>{session.deviceId === state.deviceId ? session.requesterName : session.deviceName}</option>)}</select></div><button className="button" disabled={blocked || !serverReady || Boolean(state.fileTask)} onClick={() => void mutate('选择发送文件', () => api.sendFile(fileSession))}>选择并发送文件</button></div> : <p className="clipboard-empty">暂无可传输文件的在线会话。先申请连接并由主机批准。</p>}
              {state.fileTask && <div className="file-task" role="status"><span className="spinner" /><div className="grow"><strong>{state.fileTask.name}</strong><p>{filePhases[state.fileTask.phase]} · 可以取消</p></div><button className="button" disabled={blocked} onClick={() => void mutate('取消本机文件传输', () => api.cancelFile(state.fileTask!.id))}>取消当前传输</button></div>}
              {state.files.map(transfer => <div className="clipboard-row" key={`${transfer.id}-${transfer.direction}`}><div className="grow"><strong>{transfer.name}</strong><p>{transfer.direction === 'send' ? '发出' : `来自 ${transfer.senderName}`} · {transfer.size.toLocaleString()} 字节 · {fileNames[transfer.status]}</p></div>{transfer.status === 'offered' && transfer.direction === 'receive' && <><button className="button" disabled={blocked || !serverReady || Boolean(state.fileTask)} onClick={() => void mutate('接收文件', () => api.receiveFile(transfer.id))}>接收文件</button><button className="text-button danger" disabled={blocked || !serverReady} onClick={() => void mutate('拒收文件', () => api.declineFile(transfer.id))}>拒收</button></>}{['offered', 'transferring'].includes(transfer.status) && state.fileTask?.id !== transfer.id && <button className="text-button danger" disabled={blocked || !serverReady} onClick={() => void mutate('取消文件任务', () => api.cancelFile(transfer.id))}>取消任务</button>}</div>)}
            </section>}
          </>}
          {page === 'settings' && draft && <form onSubmit={saveSettings} className="settings-form"><section className="panel"><div className="section-heading"><div><span className="panel-number">01 / 控制与发现</span><h2>服务与本机信息</h2></div></div><div className="form-grid"><div className="field full"><label htmlFor="server-url">控制服务地址</label><input id="server-url" type="url" required value={draft.serverUrl} onChange={event => changeConfig('serverUrl', event.target.value)} placeholder="https://remote.example.com" /><small>远程地址必须使用 HTTPS；本机回环地址允许 HTTP。</small></div><div className="field"><label htmlFor="device-name">本机设备名称</label><input id="device-name" required value={draft.deviceName} onChange={event => changeConfig('deviceName', event.target.value)} /></div><NetworkSettings state={state} draft={draft} blocked={blocked} configChanged={configChanged} onModeChange={changeNetworkMode} onNetworkChange={network => changeConfig('network', network)} onAddressChange={address => changeConfig('address', address)} onJoin={() => void mutate('加入专用网络', () => api.joinNetwork())} onLeave={() => void leaveNetwork()} /></div></section><section className="panel"><span className="panel-number">02 / 串流参数</span><h2>默认连接画质</h2><p className="section-copy">分辨率与帧率是请求值，实际结果取决于主机、客户端和网络。</p><div className="form-grid three"><div className="field full"><label htmlFor="stream-app">主机应用名称</label><input id="stream-app" value={draft.profile.app} onChange={event => changeProfile('app', event.target.value)} required placeholder="例如 Desktop；需与主机应用列表一致" /></div><div className="field"><label htmlFor="resolution">分辨率</label><select id="resolution" value={draft.profile.resolution} onChange={event => changeProfile('resolution', event.target.value as StreamProfile['resolution'])}>{['1280x720', '1920x1080', '2560x1440', '3840x2160'].map(value => <option key={value} value={value}>{value.replace('x', ' × ')}</option>)}</select></div><div className="field"><label htmlFor="fps">请求帧率</label><select id="fps" value={draft.profile.fps} onChange={event => changeProfile('fps', Number(event.target.value) as StreamProfile['fps'])}>{[30, 60, 90, 120, 144].map(value => <option key={value} value={value}>{value} FPS</option>)}</select></div><div className="field"><label htmlFor="bitrate">视频码率 · Mbps</label><input id="bitrate" type="number" min={1} max={150} step={1} required value={draft.profile.bitrate} onChange={event => changeProfile('bitrate', Number(event.target.value))} /></div><div className="field"><label htmlFor="codec">视频编码</label><select id="codec" value={draft.profile.codec} onChange={event => changeProfile('codec', event.target.value as StreamProfile['codec'])}>{Object.entries(codecNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div></div><div className="checkbox-row"><label><input type="checkbox" checked={draft.profile.fullscreen} onChange={event => changeProfile('fullscreen', event.target.checked)} /><span>以全屏启动串流</span></label><label><input type="checkbox" checked={draft.startAtLogin} onChange={event => changeConfig('startAtLogin', event.target.checked)} /><span>登录系统时启动控制台</span></label></div></section><div className="save-bar"><span>{configChanged ? '有尚未保存的更改' : '当前设置已保存'}</span><button className="button primary" type="submit" disabled={blocked}>保存设置</button></div></form>}
          {page === 'diagnostics' && <><div className="section-heading"><div><h2>本机组件</h2><p>使用原生文件选择器指定已安装的可执行文件。</p></div><button className="button" disabled={blocked} onClick={() => void mutate('检查组件与网络', () => api.diagnose())}>重新诊断</button></div><section className="panel component-list">{state.diagnostics.components.length ? state.diagnostics.components.map(component => <div className="component-row" key={component.id}><span className={`component-symbol ${component.installed ? 'found' : ''}`}><Icon path="M8 3v4m8-4v4M5 7h14v5a7 7 0 0 1-14 0zM12 19v3" /></span><div className="grow"><h3>{component.name}</h3><p className="mono component-path">{component.path || '尚未指定路径'}</p></div><div className="component-status"><span className={`badge ${component.installed ? 'good' : 'warn'}`}>{component.installed ? '已找到' : '未找到'}</span>{component.id === 'moonlight' && <small>{component.source === 'bundled' ? '随包客户端' : component.source === 'external' ? '外部客户端' : '来源未知'}</small>}<small>{component.running === undefined ? '运行状态未知' : component.running ? '正在运行' : '未运行'}</small></div><button className="button" disabled={blocked} onClick={() => void execute('选择组件', async () => { const next = await api.chooseComponent(component.id); receive(next); setDraft(next.config); })}>选择文件</button></div>) : <div className="empty-inline">暂无组件检测结果，请运行诊断。</div>}</section>{state.diagnostics.warnings.map((warning, index) => <div className="banner warning" key={`${index}-${warning}`}>{warning}</div>)}<div className="section-heading network-heading"><div><h2>对等连接路径</h2><p>这里只显示组网组件实际返回的结果；在线不等于直连。</p></div><span className="small-label">网络质量以实测为准</span></div><section className="panel peer-panel">{state.diagnostics.peers.length ? <div className="table-scroll"><table><thead><tr><th>对端</th><th>地址</th><th>状态</th><th>路径</th><th>时延</th><th>丢包</th></tr></thead><tbody>{state.diagnostics.peers.map((peer, index) => <tr key={`${peer.address}-${index}`}><td>{peer.name || '未命名对端'}</td><td className="mono">{peer.address}</td><td>{peer.online ? '在线' : '离线'}</td><td><span className={`badge ${peer.path === 'direct' ? 'good' : peer.path === 'relay' ? 'warn' : 'muted'}`}>{peer.path === 'direct' ? '直连' : peer.path === 'relay' ? '中继' : '未知'}</span></td><td>{peer.latencyMs === null ? '—' : `${peer.latencyMs} ms`}</td><td>{peer.lossPercent === null ? '—' : `${peer.lossPercent}%`}</td></tr>)}</tbody></table></div> : <div className="empty-state compact"><Icon path="M5 5h4v4H5zM15 15h4v4h-4zM7 9v8h8M15 5h4v4h-4zM9 7h6" size={28} /><h3>暂无对等路径数据</h3><p>确认组网组件已登录并连接对端，再运行诊断。不会将未知路径标为直连。</p></div>}</section><div className="technical-note"><strong>组件各司其职</strong><p>Moonlight 负责接收串流；Apollo / Sunshine 负责主机采集与输入；EasyTier / Tailscale 提供网络。此处不自动安装、启动或更新它们。</p><button className="text-button" disabled={blocked} onClick={() => void execute('打开主机设置', () => api.openHostSettings())}>打开本机 Apollo / Sunshine 设置 ↗</button></div></>}
          {page === 'audit' && <><div className="section-heading"><div><h2>操作记录</h2><p>记录来自当前控制服务。</p></div><button className="button" disabled={blocked || !state.user || !state.connected} onClick={() => void loadAudit()}>刷新记录</button></div><section className="panel audit-panel">{events.length ? <div className="table-scroll"><table><thead><tr><th>操作</th><th>时间</th><th>事件编号</th></tr></thead><tbody>{events.map(event => <tr key={event.id}><td><span className="audit-dot" />{actionNames[event.action] ?? event.action}</td><td className="mono">{formatDate(event.createdAt)}</td><td className="mono event-id">{String(event.id)}</td></tr>)}</tbody></table></div> : <div className="empty-state compact"><Icon path="M6 3h12v18H6zM9 8h6M9 12h6M9 16h4" size={30} /><h3>{state.user ? auditLoaded ? '暂无审计记录' : '尚未读取审计记录' : '登录后查看审计记录'}</h3><p>{state.user ? '连接审批和设备操作记录会在控制服务返回后显示。' : '请先在设备页登录控制服务。'}</p></div>}</section></>}
        </>}
        <footer className="workspace-footer"><span>Open Remote <span className="footer-separator">/</span> 自己的设备，清晰的访问边界</span><span>{state?.operation ? state.operation.kind === 'stream' ? '原生串流运行中' : '主机配对进行中' : '等待连接'}</span></footer>
      </main>
    </div>
  </div>;
}
