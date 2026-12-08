import {isIP} from 'node:net';
import {hostname} from 'node:os';
import type {LocalConfig, Peer, StreamProfile} from './types.ts';
export * from './types.ts';

export function defaultConfig(): LocalConfig {
  return {serverUrl: 'http://127.0.0.1:8787', deviceName: hostname(), address: '', network: 'easytier', networkMode: 'external',
    moonlightPath: '', sunshinePath: '', easytierPath: '', tailscalePath: '', startAtLogin: false,
    profile: {app: 'Desktop', resolution: '1920x1080', fps: 60, bitrate: 20, codec: 'auto', fullscreen: true}};
}

export function validateAddress(value: unknown): string {
  if (typeof value !== 'string' || value.length > 253 || value.length === 0) throw new Error('设备地址无效');
  if (isIP(value)) return value;
  if (!value.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) throw new Error('设备地址无效');
  return value;
}

export function validateServerUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('服务地址无效');
  let url: URL;
  try {url = new URL(value);} catch {throw new Error('服务地址无效');}
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('服务地址不能含账户、路径或查询参数');
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('远程服务必须使用 HTTPS');
  return url.origin;
}

export function validateProfile(value: unknown): StreamProfile {
  const p = value as StreamProfile;
  if (!p || typeof p !== 'object') throw new Error('画质设置无效');
  if (typeof p.app !== 'string' || !p.app.trim() || p.app.length > 128 || p.app.startsWith('-') || /[\x00-\x1f]/.test(p.app)) throw new Error('应用名称无效');
  if (!['1280x720','1920x1080','2560x1440','3840x2160'].includes(p.resolution)) throw new Error('分辨率无效');
  if (![30,60,90,120,144].includes(p.fps)) throw new Error('帧率无效');
  if (!Number.isInteger(p.bitrate) || p.bitrate < 1 || p.bitrate > 150) throw new Error('码率应为 1–150 Mbps');
  if (!['auto','h264','hevc','av1'].includes(p.codec) || typeof p.fullscreen !== 'boolean') throw new Error('编码设置无效');
  return {app:p.app, resolution:p.resolution, fps:p.fps, bitrate:p.bitrate, codec:p.codec, fullscreen:p.fullscreen};
}

export function validateConfig(value: unknown): LocalConfig {
  const c = value as LocalConfig;
  if (!c || typeof c !== 'object') throw new Error('配置无效');
  const serverUrl = validateServerUrl(c.serverUrl);
  if (typeof c.deviceName !== 'string' || !c.deviceName.trim() || c.deviceName.length > 80 || /[\x00-\x1f]/.test(c.deviceName)) throw new Error('设备名称应为 1–80 字');
  if (c.address !== '') validateAddress(c.address);
  if (!['easytier','tailscale','manual'].includes(c.network)) throw new Error('网络类型无效');
  const networkMode = c.networkMode ?? 'external';
  if (!['external','owned'].includes(networkMode)) throw new Error('网络模式无效');
  if (networkMode === 'owned' && c.network !== 'easytier') throw new Error('应用管理的网络仅支持 EasyTier');
  if (networkMode === 'owned' && c.address !== '') throw new Error('应用管理的网络地址由运行状态提供');
  for (const key of ['moonlightPath','sunshinePath','easytierPath','tailscalePath'] as const) {
    if (typeof c[key] !== 'string' || c[key].length > 1024 || /[\x00-\x1f]/.test(c[key])) throw new Error('组件路径无效');
  }
  if (typeof c.startAtLogin !== 'boolean') throw new Error('启动设置无效');
  return {serverUrl, deviceName:c.deviceName.trim(), address:c.address, network:c.network, networkMode,
    moonlightPath:c.moonlightPath, sunshinePath:c.sunshinePath, easytierPath:c.easytierPath, tailscalePath:c.tailscalePath,
    startAtLogin:c.startAtLogin, profile:validateProfile(c.profile)};
}

export function moonlightArgs(action: 'pair' | 'list' | 'stream' | 'quit', host: string, profile?: StreamProfile): string[] {
  validateAddress(host);
  if (action !== 'stream') return [action, host];
  const p = validateProfile(profile);
  const codecs = {auto:'auto', h264:'H.264', hevc:'HEVC', av1:'AV1'};
  return ['stream',host,p.app,'--resolution',p.resolution,'--fps',String(p.fps),'--bitrate',String(p.bitrate * 1000),
    '--video-codec',codecs[p.codec],'--video-decoder','hardware','--display-mode',p.fullscreen ? 'fullscreen' : 'windowed','--audio-config','stereo'];
}

function nonnegative(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || value === '-') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function parseEasyTier(output: string): Peer[] {
  const rows: unknown = JSON.parse(output);
  if (!Array.isArray(rows)) throw new Error('EasyTier 状态格式无效');
  return rows.filter(row => row && typeof row === 'object' && String(row.cost).toLowerCase() !== 'local').map(row => {
    const cost = String(row.cost ?? '');
    const path = cost.toLowerCase() === 'p2p' ? 'direct' : /relay|^\d+$/.test(cost.toLowerCase()) ? 'relay' : 'unknown';
    const loss = typeof row.loss_rate === 'string' && row.loss_rate.endsWith('%') ? nonnegative(row.loss_rate.slice(0,-1)) : null;
    return {name:String(row.hostname ?? '未命名设备'), address:typeof row.ipv4 === 'string' ? row.ipv4 : '', path,
      latencyMs:nonnegative(row.lat_ms), lossPercent:loss, online:path !== 'unknown'};
  });
}

export function parseTailscale(output: string): Peer[] {
  const status = JSON.parse(output);
  if (!status || typeof status !== 'object' || !('BackendState' in status)) throw new Error('Tailscale 状态格式无效');
  return Object.values(status.Peer ?? {}).map((peer: any) => ({
    name:String(peer.HostName ?? '未命名设备'), address:Array.isArray(peer.TailscaleIPs) ? String(peer.TailscaleIPs[0] ?? '') : '',
    path:peer.Online && peer.Active ? peer.CurAddr ? 'direct' : peer.Relay ? 'relay' : 'unknown' : 'unknown',
    latencyMs:null, lossPercent:null, online:peer.Online === true,
  }));
}
