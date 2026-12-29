import type { StreamProfile } from '@open-remote/core/management';
export { defaultStreamProfile, validateProfile as validateStreamProfile, type StreamProfile } from '@open-remote/core/management';

export function profileSummary(profile: StreamProfile): string {
  return `${profile.resolution.replace('x', ' × ')} · ${profile.fps} FPS · ${profile.bitrate} Mbps · ${profile.codec === 'auto' ? '自动编码' : profile.codec.toUpperCase()}`;
}

export const highFrameRatePresets = [
  { id: 'phone', label: '手机 · 1440p', resolution: '2560x1440', bitrate: 60 },
  { id: 'tablet', label: '平板 · 1080p', resolution: '1920x1080', bitrate: 40 },
] as const;

// Only quality settings may travel through a public URL scheme.
export function playerUrl({ resolution, fps, bitrate, codec }: StreamProfile): string {
  return `openremote-player://v1/${resolution}/${fps}/${bitrate}/${codec}`;
}
