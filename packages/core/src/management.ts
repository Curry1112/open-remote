import { validateProfile } from './stream-profile.ts';
export { defaultStreamProfile, matchesEndpoint, validateProfile } from './stream-profile.ts';
export type { StreamProfile } from './types.ts';
import type { Device, Session, StreamProfile, User } from './types.ts';

export type { Device, Session, User } from './types.ts';
export type ManagementDevice = Omit<Device, 'online' | 'address'> & { online?: boolean; address?: string };
type AuthInput = { username: string; password: string };
type AuthResult = { token: string; user: User };
type ShareCode = { code: string; expiresAt: string };

export class ManagementError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'ManagementError'; }
}

export function normalizeServiceUrl(value: string, allowLocalHttp = false): string {
  const invalid = () => new ManagementError(0, 'Use an HTTPS service origin without credentials, a path, query or fragment.');
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\/[^\s/?#\\@]+\/?$/i.test(value)) throw invalid();
  let url: URL;
  try { url = new URL(value); } catch { throw invalid(); }
  if (!url.hostname || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw invalid();
  const localHost = /^http:\/\/(\[[^\]]+\]|[^:/]+)(?::\d+)?\/?$/i.exec(value)?.[1].toLowerCase();
  if (url.protocol !== 'https:' && !(allowLocalHttp && url.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]', '10.0.2.2'].includes(localHost ?? ''))) throw invalid();
  return url.origin;
}

function invalidResponse(): never { throw new ManagementError(0, 'The service returned an invalid response.'); }
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalidResponse();
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) return invalidResponse();
  return value;
}
function timestamp(value: unknown): string {
  const result = text(value, 32);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(result) || !Number.isFinite(Date.parse(result))
    || new Date(result).toISOString().slice(0, 19) !== result.slice(0, 19)) return invalidResponse();
  return result;
}
function network(value: unknown): Device['network'] {
  if (value !== 'easytier' && value !== 'tailscale' && value !== 'manual') return invalidResponse();
  return value;
}
function address(value: unknown): string {
  const result = text(value, 253);
  if (result.includes(':')) {
    if (!/^(?:\[[a-f0-9:.]+\]|[a-f0-9:.]+)$/i.test(result)) return invalidResponse();
    try {
      const parsed = new URL(`http://${result.startsWith('[') ? result : `[${result}]`}`);
      if (!parsed.hostname.startsWith('[') || parsed.port || parsed.pathname !== '/') return invalidResponse();
    } catch { return invalidResponse(); }
  } else {
    const hostname = result.endsWith('.') ? result.slice(0, -1) : result;
    if (!hostname || !hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/i.test(label))) return invalidResponse();
    if (/^[\d.]+$/.test(result) && (result.split('.').length !== 4
      || result.split('.').some(part => !/^(?:0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255))) return invalidResponse();
  }
  return result;
}
function integer(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) return invalidResponse();
  return value;
}
function user(value: unknown): User {
  const data = object(value);
  const username = text(data.username, 32);
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/i.test(username)) return invalidResponse();
  return { id: text(data.id, 64), username };
}
function device(value: unknown): ManagementDevice {
  const data = object(value);
  if (data.online != null && typeof data.online !== 'boolean') return invalidResponse();
  const platform = text(data.platform, 32);
  if (!/^[a-z0-9._-]+$/i.test(platform)) return invalidResponse();
  return {
    id: text(data.id, 64), name: text(data.name, 100), platform, ownerId: text(data.ownerId, 64), network: network(data.network),
    ...(data.address == null ? {} : { address: address(data.address) }),
    ...(data.online == null ? {} : { online: data.online as boolean }),
    lastSeen: data.lastSeen === null ? null : timestamp(data.lastSeen), createdAt: timestamp(data.createdAt),
    networkGeneration: data.networkGeneration === null ? null : integer(data.networkGeneration, 1),
    networkSequence: integer(data.networkSequence, 0),
  };
}
function session(value: unknown): Session {
  const data = object(value);
  const status = data.status;
  if (status !== 'pending' && status !== 'approved' && status !== 'rejected' && status !== 'ended') return invalidResponse();
  return {
    id: text(data.id, 64), deviceId: text(data.deviceId, 64), deviceName: text(data.deviceName, 100),
    address: address(data.address), network: network(data.network), requesterId: text(data.requesterId, 64),
    ...(data.streamProfile === undefined ? {} : { streamProfile: validateProfile(data.streamProfile) }),
    requesterName: text(data.requesterName, 32), status, createdAt: timestamp(data.createdAt), updatedAt: timestamp(data.updatedAt),
  };
}
function list<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) return invalidResponse();
  return value.map(parse);
}
function safeToken(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && /^[a-z0-9._~-]+$/i.test(value);
}
function authResult(value: unknown): AuthResult {
  const data = object(value);
  if (!safeToken(data.token)) return invalidResponse();
  return { token: data.token, user: user(data.user) };
}
function inputText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.length || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new ManagementError(0, 'Check the request details and try again.');
  }
  return value;
}
function identifier(value: string): string {
  const result = inputText(value, 64);
  if (result === '.' || result === '..') throw new ManagementError(0, 'The device or session identifier is invalid.');
  return result;
}
function authInput(value: AuthInput): AuthInput {
  return { username: inputText(value.username, 32), password: inputText(value.password, 128) };
}
function httpError(status: number): ManagementError {
  const messages: Record<number, string> = {
    400: 'Check the request details and try again.', 401: 'Your login has expired. Sign in again.',
    403: 'Access was denied. Sign in again or check the registration invite.',
    404: 'The requested device, session or share code is unavailable.',
    409: 'The session or device has changed. Refresh and request a new session.',
    410: 'The session has expired. Refresh and request a new session.',
    429: 'Too many requests. Wait a moment and try again.',
  };
  return new ManagementError(status, messages[status] ?? (status >= 500 ? 'The service is unavailable. Please retry.' : `The request failed (HTTP ${status}).`));
}

export function createManagementClient(options: { serverUrl: string; token?: string; fetch?: typeof globalThis.fetch; allowLocalHttp?: boolean }) {
  const origin = normalizeServiceUrl(options.serverUrl, options.allowLocalHttp);
  const transport = options.fetch ?? globalThis.fetch;
  if (typeof transport !== 'function') throw new ManagementError(0, 'This platform cannot connect to the service.');
  if (options.token !== undefined && !safeToken(options.token)) throw new ManagementError(0, 'The saved login is invalid. Sign in again.');
  const token = options.token;

  async function send<T>(path: string, method: 'GET' | 'POST', body: unknown, parse: (value: unknown) => T, authenticated = true): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new ManagementError(0, 'The request timed out. Please retry.')); }, 15_000);
    });
    async function perform(): Promise<T> {
      const headers: Record<string, string> = { accept: 'application/json', 'cache-control': 'no-store' };
      if (authenticated && token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const url = `${origin}/v1${path}`;
      const response = await transport(url, {
        method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
      });
      if (response.redirected || response.url && response.url !== url || response.status >= 300 && response.status < 400) {
        throw new ManagementError(0, 'The service attempted a redirect. Check the service origin.');
      }
      if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599) return invalidResponse();
      if (!response.ok) throw httpError(response.status);
      let data: unknown;
      try { data = await response.json(); } catch { return invalidResponse(); }
      return parse(data);
    }
    try { return await Promise.race([perform(), deadline]); }
    catch (error) {
      if (error instanceof ManagementError) throw error;
      throw new ManagementError(0, 'Unable to reach the service. Check your connection and retry.');
    } finally { clearTimeout(timer); }
  }

  return {
    async login(input: AuthInput): Promise<AuthResult> { return send('/auth/login', 'POST', authInput(input), authResult, false); },
    async register(input: AuthInput & { inviteCode: string }): Promise<AuthResult> {
      return send('/auth/register', 'POST', { ...authInput(input), inviteCode: inputText(input.inviteCode, 256) }, authResult, false);
    },
    async me(): Promise<User> { return send('/me', 'GET', undefined, value => user(object(value).user)); },
    async devices(): Promise<ManagementDevice[]> { return send('/devices', 'GET', undefined, value => list(object(value).devices, device)); },
    async sessions(): Promise<Session[]> { return send('/sessions', 'GET', undefined, value => list(object(value).sessions, session)); },
    async share(deviceId: string): Promise<ShareCode> {
      return send(`/devices/${encodeURIComponent(identifier(deviceId))}/share`, 'POST', {}, value => {
        const data = object(value);
        if (typeof data.code !== 'string' || !/^[a-f0-9]{24}$/i.test(data.code)) return invalidResponse();
        return { code: data.code, expiresAt: timestamp(data.expiresAt) };
      });
    },
    async claim(code: string): Promise<ManagementDevice> {
      if (typeof code !== 'string' || !/^[a-f0-9]{24}$/i.test(code)) throw new ManagementError(0, 'Enter a valid share code.');
      return send('/devices/claim', 'POST', { code }, value => device(object(value).device));
    },
    async request(deviceId: string): Promise<Session> { return send('/sessions', 'POST', { deviceId: identifier(deviceId) }, value => session(object(value).session)); },
    async decide(sessionId: string, approve: boolean): Promise<Session> {
      if (typeof approve !== 'boolean') throw new ManagementError(0, 'Choose whether to approve the session.');
      return send(`/sessions/${encodeURIComponent(identifier(sessionId))}/decision`, 'POST', { approve }, value => session(object(value).session));
    },
    async sendProfile(sessionId: string, profile: StreamProfile): Promise<Session> {
      return send(`/sessions/${encodeURIComponent(identifier(sessionId))}/stream-profile`, 'POST', { profile: validateProfile(profile) }, value => {
        const result = session(object(value).session);
        if (result.id !== sessionId || result.status !== 'approved' || !result.streamProfile) return invalidResponse();
        return result;
      });
    },
    async end(sessionId: string): Promise<Session> { return send(`/sessions/${encodeURIComponent(identifier(sessionId))}/end`, 'POST', {}, value => session(object(value).session)); },
    async logout(): Promise<void> { return send('/auth/logout', 'POST', {}, value => { if (object(value).ok !== true) return invalidResponse(); }); },
  };
}

export type ManagementClient = ReturnType<typeof createManagementClient>;
