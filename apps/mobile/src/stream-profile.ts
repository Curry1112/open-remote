import type { StreamProfile } from '@open-remote/core/management';
export { defaultStreamProfile, validateProfile as validateStreamProfile, type StreamProfile } from '@open-remote/core/management';

export function profileSummary(profile: StreamProfile): string {
  return `${profile.resolution.replace('x', ' × ')} · ${profile.fps} FPS · ${profile.bitrate} Mbps · ${profile.codec === 'auto' ? '自动编码' : profile.codec.toUpperCase()}`;
}
