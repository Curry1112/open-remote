import type { Device, Session, StreamProfile } from './types.ts';

export const defaultStreamProfile: StreamProfile = {
  app: 'Desktop', resolution: '1920x1080', fps: 60, bitrate: 20, codec: 'auto', fullscreen: true,
};

export function matchesEndpoint(session: Session, device: Pick<Partial<Device>, 'id' | 'online' | 'address' | 'network'>): boolean {
  return device.online === true && session.deviceId === device.id && session.address === device.address && session.network === device.network;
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
