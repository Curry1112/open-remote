import { isIP } from 'node:net';

export type NetworkBootstrap = { networkName: string; networkSecret: string; bootstrapPeers: string[] };

function validPeer(value: unknown): value is string {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 512 || /[\s\x00-\x1f\x7f]/u.test(value)) return false;
  const match = /^(?:tcp|udp):\/\/(\[[^\]]+\]|[^:[\]\/\\@?#]+):([0-9]+)$/i.exec(value);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return false;
  const host = match[1];
  if (host.startsWith('[')) return isIP(host.slice(1, -1)) === 6;
  if (isIP(host) === 4) return true;
  return host.length <= 253 && host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function validateNetworkBootstrap(value: unknown): NetworkBootstrap {
  const invalid = () => { throw new Error('网络加入材料无效'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const fields = ['networkName', 'networkSecret', 'bootstrapPeers'];
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || !fields.every(key => Object.hasOwn(value, key)) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return invalid();
  const input = value as NetworkBootstrap;
  if (typeof input.networkName !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(input.networkName) ||
    input.networkName.toLowerCase() === 'default') return invalid();
  if (typeof input.networkSecret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.networkSecret)) return invalid();
  const secret = Buffer.from(input.networkSecret, 'base64url');
  if (secret.length !== 32 || secret.toString('base64url') !== input.networkSecret) return invalid();
  if (!Array.isArray(input.bootstrapPeers) || input.bootstrapPeers.length < 1 || input.bootstrapPeers.length > 2 ||
    !input.bootstrapPeers.every((peer, index) => Object.hasOwn(input.bootstrapPeers, index) && validPeer(peer))) return invalid();
  return {networkName: input.networkName, networkSecret: input.networkSecret, bootstrapPeers: [...input.bootstrapPeers]};
}
