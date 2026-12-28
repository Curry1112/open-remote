import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import Fastify, { type FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { validateProfile } from '../../../packages/core/src/stream-profile.ts';
import type { StreamProfile } from '../../../packages/core/src/types.ts';
import { openDatabase } from './database.js';
import { validateNetworkBootstrap, type NetworkBootstrap } from '../../../packages/core/src/network-bootstrap.ts';

type Network = 'easytier' | 'tailscale' | 'manual';
type UserRow = { id: string; username: string; password_hash: string; password_salt: string };
type DeviceRow = {
  id: string; name: string; platform: string; address: string; network: Network;
  owner_id: string; token_hash: string; last_seen: number | null; created_at: number; deleted_at: number | null;
  network_generation: number | null; network_sequence: number; network_closed: number;
};
type SessionRow = {
  id: string; device_id: string; requester_id: string; requester_name: string; owner_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'ended'; created_at: number; updated_at: number;
  device_name: string; address: string; network: Network;
};
type Actor = { type: 'user' | 'device' | 'system'; id: string };
type ClipboardEntry = {
  id: string; sessionId: string; from: 'host' | 'requester'; senderName: string; byteLength: number;
  createdAt: number; expiresAt: number; recipient: Actor; text: string;
};
type FileStatus = 'offered' | 'transferring' | 'completed' | 'declined' | 'cancelled' | 'failed';
type FileEntry = {
  id: string; sessionId: string; from: 'host' | 'requester'; senderName: string; name: string; size: number; sha256: string;
  status: FileStatus; createdAt: number; expiresAt: number; sender: Actor; recipient: Actor; secret?: string; started: boolean;
};
type FileRelay = { address: string; password: string };
type Params = { id: string };
type DeviceInput = { name: string; platform: string; address: string; network: Network; networkMode?: 'external' | 'owned' };
type DbValue = string | number | null;

const deriveKey = promisify(scrypt);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const iso = (value: number) => new Date(value).toISOString();
const userView = (user: UserRow) => ({ id: user.id, username: user.username });
const userActor = (id: string): Actor => ({ type: 'user', id });
const LOGIN_TTL = 7 * 24 * 60 * 60 * 1000;
const HEARTBEAT_TTL = 45_000;
const PENDING_TTL = 120_000;
const CLIPBOARD_TTL = 120_000;
const CLIPBOARD_BYTES = 16 * 1024;
const CLIPBOARD_CAPACITY = 512;
const FILE_OFFER_TTL = 10 * 60_000;
const FILE_TRANSFER_TTL = 60 * 60_000;
const FILE_TERMINAL_TTL = 5 * 60_000;
const FILE_CAPACITY = 128;

class ApiError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

const idParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 64 } } };
const usernameSchema = { type: 'string', minLength: 3, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };
const passwordSchema = { type: 'string', minLength: 12, maxLength: 128 };
const deviceProperties = {
  name: { type: 'string', minLength: 1, maxLength: 100 },
  platform: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9._-]+$' },
  address: { type: 'string', minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9\\[\\]:][A-Za-z0-9.\\[\\]:_-]*$' },
  network: { type: 'string', enum: ['easytier', 'tailscale', 'manual'] },
  networkMode: { type: 'string', enum: ['external', 'owned'] },
};
const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', additionalProperties: false, properties, required });
const sessionSelect = `SELECT s.*, u.username AS requester_name, d.owner_id FROM sessions s
  JOIN users u ON u.id = s.requester_id JOIN devices d ON d.id = s.device_id`;

function checkedTrustProxy(value: string | string[] | undefined) {
  if (value === undefined) return false;
  const entries = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(entries) || !entries.length || entries.some(entry => {
    if (typeof entry !== 'string') return true;
    const [address, prefix, ...rest] = entry.split('/');
    const version = isIP(address);
    if (!version || rest.length) return true;
    return prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) < 1 || Number(prefix) > (version === 4 ? 32 : 128));
  })) throw new Error('TRUST_PROXY must contain explicit IP addresses or nonzero CIDR ranges');
  return entries;
}

function checkedFileRelay(value: FileRelay | undefined) {
  if (value === undefined) return undefined;
  const parts = typeof value?.address === 'string' ? value.address.split(':') : [];
  const firstOctet = Number(parts[0]?.split('.')[0]);
  if (parts.length !== 2 || isIP(parts[0]) !== 4 || !/^\d+$/.test(parts[1]) || Number(parts[1]) < 1 || Number(parts[1]) > 65534
    || parts[0] === '0.0.0.0' || parts[0] === '255.255.255.255' || (firstOctet >= 224 && firstOctet <= 239)
    || typeof value.password !== 'string' || !value.password || Buffer.byteLength(value.password, 'utf8') > 256
    || /^\p{White_Space}|\p{White_Space}$|[\0\r\n]/u.test(value.password)) {
    throw new Error('FILE_RELAY_ADDRESS must be IPv4:port (1..65534); FILE_RELAY_PASSWORD must contain 1..256 UTF-8 bytes without surrounding whitespace, NUL, CR or LF');
  }
  return { address: value.address, password: value.password };
}

function safeFileName(name: string) {
  const folded = name.toUpperCase().toLowerCase().replace(/^(.+)~[0-9]+$/, '.$1');
  return name.length > 0 && Buffer.byteLength(name, 'utf8') <= 255 && name.normalize('NFC') === name
    && !/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/u.test(name) && !/[<>:"/\\|?*]/.test(name)
    && !/[. ]$/.test(name) && folded !== '.ssh' && folded !== '.gnupg'
    && !/^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/i.test(name.split('.')[0].trimEnd());
}

export async function createApp(options: { databasePath: string; inviteCode: string; now?: () => number; trustProxy?: string | string[]; fileRelay?: FileRelay; networkBootstrap?: NetworkBootstrap }) {
  if (!options.inviteCode) throw new Error('A registration invite code is required');
  const networkBootstrap = options.networkBootstrap === undefined ? undefined : validateNetworkBootstrap(options.networkBootstrap);
  const trustProxy = checkedTrustProxy(options.trustProxy);
  const fileRelay = checkedFileRelay(options.fileRelay);
  const now = options.now ?? Date.now;
  const db = openDatabase(options.databasePath);

  const get = <T>(sql: string, ...values: DbValue[]) => db.prepare(sql).get(...values) as T | undefined;
  const all = <T>(sql: string, ...values: DbValue[]) => db.prepare(sql).all(...values) as T[];
  const run = (sql: string, ...values: DbValue[]) => { db.prepare(sql).run(...values); };
  const streamProfiles = new Map<string, StreamProfile>();
  const mediaSessions = new Set<string>();
  const clipboard = new Map<string, ClipboardEntry>();
  const files = new Map<string, FileEntry>();
  function transaction<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function audit(action: string, actor: Actor, recipients: string[], deviceId: string | null = null, sessionId: string | null = null) {
    for (const userId of new Set(recipients)) {
      run('INSERT INTO audit_events VALUES (?, ?, ?, ?, ?, ?, ?, ?)', randomUUID(), userId, action, actor.type, actor.id, deviceId, sessionId, now());
    }
  }
  function deviceView(d: DeviceRow) {
    return { id: d.id, name: d.name, platform: d.platform, address: d.address, network: d.network,
      ownerId: d.owner_id, online: d.last_seen !== null && now() - d.last_seen < HEARTBEAT_TTL,
      lastSeen: d.last_seen === null ? null : iso(d.last_seen), createdAt: iso(d.created_at),
      networkGeneration: d.network_generation, networkSequence: d.network_sequence };
  }
  function sessionView(s: SessionRow, viewer?: string) {
    const streamProfile = s.requester_id === viewer && s.status === 'approved' ? streamProfiles.get(s.id) : undefined;
    return { id: s.id, deviceId: s.device_id, requesterId: s.requester_id, requesterName: s.requester_name,
      status: s.status, createdAt: iso(s.created_at), updatedAt: iso(s.updated_at),
      deviceName: s.device_name, address: s.address, network: s.network, ...(streamProfile && { streamProfile }) };
  }
  function bearer(request: FastifyRequest) {
    const match = /^Bearer ((?:usr|dev)_[A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '');
    if (!match) throw new ApiError(401, 'Authentication required');
    return match[1];
  }
  function findUser(token: string) {
    return get<UserRow>('SELECT u.* FROM auth_tokens a JOIN users u ON u.id = a.user_id WHERE a.token_hash = ? AND a.expires_at > ?', hash(token), now());
  }
  function requireUser(request: FastifyRequest) {
    const user = findUser(bearer(request));
    if (!user) throw new ApiError(401, 'Authentication required');
    return user;
  }
  function findDeviceToken(token: string) {
    return get<DeviceRow>('SELECT * FROM devices WHERE token_hash = ? AND deleted_at IS NULL', hash(token));
  }
  function requireDevice(request: FastifyRequest, id: string) {
    const device = findDeviceToken(bearer(request));
    if (!device || device.id !== id) throw new ApiError(401, 'Device authentication required');
    return device;
  }
  function ownerDevice(request: FastifyRequest, id: string) {
    const user = requireUser(request);
    const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND owner_id = ? AND deleted_at IS NULL', id, user.id);
    if (!device) throw new ApiError(404, 'Device not found');
    return { user, device };
  }
  function issueToken(userId: string) {
    const token = `usr_${randomBytes(32).toString('base64url')}`;
    run('DELETE FROM auth_tokens WHERE expires_at <= ?', now());
    run('INSERT INTO auth_tokens VALUES (?, ?, ?, ?)', hash(token), userId, now() + LOGIN_TTL, now());
    return token;
  }
  function sessionById(id: string) {
    const session = get<SessionRow>(`${sessionSelect} WHERE s.id = ?`, id);
    if (!session) throw new ApiError(404, 'Session not found');
    return session;
  }
  function setSessionStatus(s: SessionRow, status: SessionRow['status'], actor: Actor, action: string) {
    run('UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?', status, now(), s.id);
    if (status !== 'approved') {
      mediaSessions.delete(s.id);
      streamProfiles.delete(s.id);
      for (const message of clipboard.values()) if (message.sessionId === s.id) clipboard.delete(message.id);
      for (const transfer of files.values()) if (transfer.sessionId === s.id && activeFile(transfer)) setFileStatus(transfer, 'cancelled', actor, s);
    }
    audit(action, actor, [s.owner_id, s.requester_id], s.device_id, s.id);
  }
  function expirePending() {
    const expired = all<SessionRow>(`${sessionSelect} WHERE s.status = 'pending' AND s.created_at <= ?`, now() - PENDING_TTL);
    if (expired.length) transaction(() => {
      for (const session of expired) setSessionStatus(session, 'ended', { type: 'system', id: 'server' }, 'session.expired');
    });
  }
  function sessionActor(request: FastifyRequest, session: SessionRow, allowRequester: boolean): Actor {
    const token = bearer(request);
    const user = findUser(token);
    if (user) {
      if (user.id === session.owner_id || (allowRequester && user.id === session.requester_id)) return userActor(user.id);
      throw new ApiError(404, 'Session not found');
    }
    const device = findDeviceToken(token);
    if (!device) throw new ApiError(401, 'Authentication required');
    if (device.id !== session.device_id) throw new ApiError(404, 'Session not found');
    return { type: 'device', id: device.id };
  }
  function endDeviceSessions(deviceId: string, actor: Actor, sharedOnly: boolean, requesterId?: string) {
    const rows = all<SessionRow>(`${sessionSelect} WHERE s.device_id = ? AND s.status IN ('pending','approved')${sharedOnly ? ' AND s.requester_id <> d.owner_id' : ''}`, deviceId);
    for (const session of rows) {
      if (requesterId === undefined || session.requester_id === requesterId) setSessionStatus(session, 'ended', actor, 'session.ended');
    }
  }
  function owned(device: DeviceRow) { return device.network_generation !== null; }
  function expireDeviceLease(deviceId: string) {
    const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND deleted_at IS NULL', deviceId);
    if (!device || device.last_seen === null || now() - device.last_seen < HEARTBEAT_TTL) return;
    transaction(() => {
      const current = get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND deleted_at IS NULL', deviceId);
      if (!current || current.last_seen === null || now() - current.last_seen < HEARTBEAT_TTL) return;
      const actor = { type: 'system', id: 'server' } as const;
      if (owned(current)) endDeviceSessions(deviceId, actor, false);
      else {
        // External clipboard-only sessions retain their existing offline grace period.
        const approved = all<SessionRow>(`${sessionSelect} WHERE s.device_id = ? AND s.status = 'approved'`, deviceId);
        for (const s of approved) if (mediaSessions.has(s.id)) setSessionStatus(s, 'ended', actor, 'session.ended');
      }
      run('UPDATE devices SET last_seen = NULL WHERE id = ?', deviceId);
    });
  }
  function clipboardIdentity(request: FastifyRequest): Actor {
    let token: string;
    try { token = bearer(request); } catch { throw new ApiError(404, 'Clipboard not found'); }
    const user = findUser(token);
    if (user) return userActor(user.id);
    const device = findDeviceToken(token);
    if (!device) throw new ApiError(404, 'Clipboard not found');
    return { type: 'device', id: device.id };
  }
  function clipboardSession(actor: Actor, id: string) {
    let session = sessionById(id);
    const from: ClipboardEntry['from'] | null = actor.type === 'user' && actor.id === session.requester_id ? 'requester'
      : actor.type === 'device' && actor.id === session.device_id ? 'host' : null;
    if (!from) throw new ApiError(404, 'Clipboard not found');
    expireDeviceLease(session.device_id);
    session = sessionById(id);
    const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', session.device_id)!;
    if (session.status !== 'approved' || device.deleted_at !== null || !deviceView(device).online) throw new ApiError(409, 'Session is unavailable');
    return { actor, session, device, from };
  }
  function expireClipboard() {
    for (const message of clipboard.values()) if (message.expiresAt <= now()) clipboard.delete(message.id);
  }
  function clipboardRecipient(request: FastifyRequest, id: string) {
    const actor = clipboardIdentity(request); expireClipboard();
    let message = clipboard.get(id);
    if (!message || message.recipient.type !== actor.type || message.recipient.id !== actor.id) throw new ApiError(404, 'Clipboard not found');
    const session = get<SessionRow>(`${sessionSelect} WHERE s.id = ?`, message.sessionId);
    if (session) expireDeviceLease(session.device_id);
    message = clipboard.get(id);
    if (!message || message.recipient.type !== actor.type || message.recipient.id !== actor.id) throw new ApiError(404, 'Clipboard not found');
    return { actor, message };
  }
  function expireClipboardLeases() {
    const sessionIds = new Set([...clipboard.values()].map(message => message.sessionId));
    for (const id of sessionIds) {
      const session = get<SessionRow>(`${sessionSelect} WHERE s.id = ?`, id);
      if (session) expireDeviceLease(session.device_id);
    }
  }
  function clipboardView(message: ClipboardEntry) {
    return { id: message.id, sessionId: message.sessionId, from: message.from, senderName: message.senderName,
      byteLength: message.byteLength, createdAt: iso(message.createdAt), expiresAt: iso(message.expiresAt) };
  }
  function clipboardKey(request: FastifyRequest) {
    const actor = clipboardIdentity(request);
    return `${actor.type}:${actor.id}`;
  }
  function fileIdentity(request: FastifyRequest): Actor {
    let token: string;
    try { token = bearer(request); } catch { throw new ApiError(404, 'File transfer not found'); }
    const user = findUser(token);
    if (user) return userActor(user.id);
    const device = findDeviceToken(token);
    if (!device) throw new ApiError(404, 'File transfer not found');
    return { type: 'device', id: device.id };
  }
  function sameActor(left: Actor, right: Actor) { return left.type === right.type && left.id === right.id; }
  function activeFile(transfer: FileEntry) { return transfer.status === 'offered' || transfer.status === 'transferring'; }
  function setFileStatus(transfer: FileEntry, status: FileStatus, actor: Actor, session: SessionRow) {
    audit(`file.${status}`, actor, [session.owner_id, session.requester_id], session.device_id, session.id);
    transfer.status = status;
    if (!activeFile(transfer)) { delete transfer.secret; transfer.expiresAt = now() + FILE_TERMINAL_TTL; }
  }
  function expireFiles() {
    for (const transfer of files.values()) {
      if (!activeFile(transfer)) continue;
      const session = get<SessionRow>(`${sessionSelect} WHERE s.id = ?`, transfer.sessionId);
      if (session) expireDeviceLease(session.device_id);
    }
    for (const transfer of files.values()) {
      if (transfer.expiresAt <= now()) { delete transfer.secret; files.delete(transfer.id); continue; }
      if (!activeFile(transfer)) continue;
      const session = get<SessionRow>(`${sessionSelect} WHERE s.id = ?`, transfer.sessionId);
      const device = session && get<DeviceRow>('SELECT * FROM devices WHERE id = ?', session.device_id);
      if (!session || !device) { delete transfer.secret; files.delete(transfer.id); }
      else if (session.status !== 'approved' || device.deleted_at !== null || !deviceView(device).online) {
        setFileStatus(transfer, 'cancelled', { type: 'system', id: 'server' }, session);
      }
    }
  }
  function fileSession(actor: Actor, id: string) {
    let session = get<SessionRow>(`${sessionSelect} WHERE s.id = ?`, id);
    if (!session) throw new ApiError(404, 'File transfer not found');
    const from: FileEntry['from'] | null = actor.type === 'user' && actor.id === session.requester_id ? 'requester'
      : actor.type === 'device' && actor.id === session.device_id ? 'host' : null;
    if (!from) throw new ApiError(404, 'File transfer not found');
    expireDeviceLease(session.device_id);
    session = get<SessionRow>(`${sessionSelect} WHERE s.id = ?`, id)!;
    const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', session.device_id)!;
    if (session.status !== 'approved' || device.deleted_at !== null || !deviceView(device).online) throw new ApiError(409, 'Session is unavailable');
    if (!fileRelay) throw new ApiError(503, 'File transfers are not configured');
    return { actor, session, device, from };
  }
  function fileAccess(request: FastifyRequest, id: string, role?: 'sender' | 'recipient') {
    const actor = fileIdentity(request); expireFiles();
    const transfer = files.get(id);
    if (!transfer || (role ? !sameActor(actor, transfer[role]) : !sameActor(actor, transfer.sender) && !sameActor(actor, transfer.recipient))) {
      throw new ApiError(404, 'File transfer not found');
    }
    const { session } = fileSession(actor, transfer.sessionId);
    return { actor, transfer, session };
  }
  function fileView(transfer: FileEntry, actor: Actor) {
    return { id: transfer.id, sessionId: transfer.sessionId, from: transfer.from, senderName: transfer.senderName,
      name: transfer.name, size: transfer.size, sha256: transfer.sha256, status: transfer.status,
      createdAt: iso(transfer.createdAt), expiresAt: iso(transfer.expiresAt), direction: sameActor(actor, transfer.sender) ? 'send' : 'receive' };
  }
  function fileKey(request: FastifyRequest) {
    const actor = fileIdentity(request);
    return `${actor.type}:${actor.id}`;
  }
  const fakeSalt = randomBytes(16).toString('hex');
  const fakeHash = randomBytes(64).toString('hex');
  async function passwordMatches(password: string, user: UserRow | undefined) {
    const derived = await deriveKey(password, user?.password_salt ?? fakeSalt, 64) as Buffer;
    const expected = Buffer.from(user?.password_hash ?? fakeHash, 'hex');
    return expected.length === derived.length && timingSafeEqual(expected, derived);
  }

  const app = Fastify({ trustProxy, bodyLimit: 16 * 1024, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  // A server restart loses live media checks. Never resume those approvals or a stale endpoint.
  app.addHook('onReady', async () => transaction(() => {
    const stale = all<SessionRow>(`${sessionSelect} WHERE s.status IN ('pending','approved')
      AND (s.address <> d.address OR s.network <> d.network OR
        s.id IN (SELECT session_id FROM audit_events WHERE action = 'media.authorized'))`);
    for (const session of stale) setSessionStatus(session, 'ended', { type: 'system', id: 'server' }, 'session.ended');
  }));
  const clipboardCleanup = setInterval(() => { expireClipboard(); expireFiles(); }, 10_000);
  clipboardCleanup.unref();
  app.addHook('onClose', async () => { clearInterval(clipboardCleanup); clipboard.clear(); files.clear(); db.close(); });
  app.setErrorHandler((error, _request, reply) => {
    const known = error instanceof ApiError;
    const status = error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
    const code = (status >= 400 && status < 500) || (known && status === 503) ? status : 500;
    const message = known ? error.message : code === 400 ? 'Invalid request' : code === 413 ? 'Request body too large' : code === 429 ? 'Too many requests' : code < 500 ? 'Request rejected' : 'Internal server error';
    reply.code(code).send({ message });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ message: 'Not found' }));
  await app.register(rateLimit, { global: false });
  const authLimit = { rateLimit: { max: 10, timeWindow: '1 minute', groupId: 'authentication' } };
  const clipboardWriteLimit = { rateLimit: { max: 60, timeWindow: '1 minute', groupId: 'clipboard-write', keyGenerator: clipboardKey } };
  const fileWriteRate = app.rateLimit({ max: 30, timeWindow: '1 minute', keyGenerator: fileKey });
  app.get('/health', async () => ({ ok: true }));
  app.get('/v1/network/bootstrap', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    requireUser(request);
    if (!networkBootstrap) throw new ApiError(503, 'Network joining is not configured');
    return { bootstrap: networkBootstrap };
  });

  app.post<{ Body: { username: string; password: string; inviteCode: string } }>('/v1/auth/register', {
    config: authLimit, schema: { body: objectSchema({ username: usernameSchema, password: passwordSchema, inviteCode: { type: 'string', minLength: 1, maxLength: 256 } }, ['username', 'password', 'inviteCode']) },
  }, async (request, reply) => {
    if (!timingSafeEqual(Buffer.from(hash(request.body.inviteCode), 'hex'), Buffer.from(hash(options.inviteCode), 'hex'))) throw new ApiError(403, 'Invalid registration code');
    const username = request.body.username.toLowerCase();
    const salt = randomBytes(16).toString('hex');
    const derived = await deriveKey(request.body.password, salt, 64) as Buffer;
    const result = transaction(() => {
      if (get('SELECT id FROM users WHERE username = ?', username)) throw new ApiError(409, 'Username already exists');
      const id = randomUUID();
      run('INSERT INTO users VALUES (?, ?, ?, ?, ?)', id, username, derived.toString('hex'), salt, now());
      const token = issueToken(id);
      audit('auth.registered', userActor(id), [id]);
      return { token, user: { id, username } };
    });
    return reply.code(201).send(result);
  });
  app.post<{ Body: { username: string; password: string } }>('/v1/auth/login', {
    config: authLimit, schema: { body: objectSchema({ username: usernameSchema, password: { ...passwordSchema, minLength: 1 } }, ['username', 'password']) },
  }, async request => {
    const user = get<UserRow>('SELECT * FROM users WHERE username = ?', request.body.username.toLowerCase());
    const matches = await passwordMatches(request.body.password, user);
    if (!user || !matches) throw new ApiError(401, 'Invalid username or password');
    return transaction(() => {
      const token = issueToken(user.id); audit('auth.logged_in', userActor(user.id), [user.id]);
      return { token, user: userView(user) };
    });
  });
  app.post('/v1/auth/logout', async request => {
    const user = requireUser(request);
    transaction(() => { run('DELETE FROM auth_tokens WHERE token_hash = ?', hash(bearer(request))); audit('auth.logged_out', userActor(user.id), [user.id]); });
    return { ok: true };
  });
  app.get('/v1/me', async request => ({ user: userView(requireUser(request)) }));

  app.get('/v1/devices', async (request, reply) => {
    const user = requireUser(request);
    reply.header('Cache-Control', 'no-store');
    const devices = all<DeviceRow>(`SELECT d.* FROM devices d WHERE d.deleted_at IS NULL AND
      (d.owner_id = ? OR EXISTS(SELECT 1 FROM device_access a WHERE a.device_id = d.id AND a.user_id = ?)) ORDER BY d.created_at, d.rowid`, user.id, user.id);
    for (const device of devices) expireDeviceLease(device.id);
    const current = all<DeviceRow>(`SELECT d.* FROM devices d WHERE d.deleted_at IS NULL AND
      (d.owner_id = ? OR EXISTS(SELECT 1 FROM device_access a WHERE a.device_id = d.id AND a.user_id = ?)) ORDER BY d.created_at, d.rowid`, user.id, user.id);
    const grants = all<{ device_id: string; id: string; username: string }>(`SELECT a.device_id, u.id, u.username FROM device_access a
      JOIN devices d ON d.id = a.device_id JOIN users u ON u.id = a.user_id
      WHERE d.owner_id = ? AND d.deleted_at IS NULL ORDER BY u.username`, user.id);
    const byDevice = Map.groupBy(grants, grant => grant.device_id);
    return { devices: current.map(device => {
      const sharedWith = byDevice.get(device.id)?.map(({ id, username }) => ({ id, username }));
      return { ...deviceView(device), ...(sharedWith && { sharedWith }) };
    }) };
  });
  app.post<{ Body: DeviceInput }>('/v1/devices', { schema: { body: objectSchema(deviceProperties, ['name', 'platform', 'address', 'network']) } }, async (request, reply) => {
    const user = requireUser(request); const input = request.body;
    const name = input.name.trim(); if (!name) throw new ApiError(400, 'Device name is required');
    const mode = input.networkMode ?? 'external';
    if (mode === 'owned' && (!networkBootstrap || input.network !== 'easytier' || isIP(input.address) !== 4)) throw new ApiError(400, 'Owned network settings are invalid');
    const id = randomUUID(); const deviceToken = `dev_${randomBytes(32).toString('base64url')}`;
    transaction(() => {
      run('INSERT INTO devices (id, name, platform, address, network, owner_id, token_hash, last_seen, created_at, deleted_at, network_generation, network_sequence) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, 0)', id, name, input.platform, input.address, input.network, user.id, hash(deviceToken), now(), mode === 'owned' ? 1 : null);
      audit('device.created', userActor(user.id), [user.id], id);
    });
    return reply.code(201).send({ device: deviceView(get<DeviceRow>('SELECT * FROM devices WHERE id = ?', id)!), deviceToken });
  });
  app.patch<{ Params: Params; Body: Partial<Omit<DeviceInput, 'platform'>> }>('/v1/devices/:id', {
    schema: { params: idParams, body: { ...objectSchema({ name: deviceProperties.name, address: deviceProperties.address, network: deviceProperties.network }), minProperties: 1 } },
  }, async request => {
    const { user, device } = ownerDevice(request, request.params.id); const input = request.body;
    const name = input.name === undefined ? device.name : input.name.trim();
    if (!name) throw new ApiError(400, 'Device name is required');
    if (owned(device) && (input.address !== undefined || input.network !== undefined)) throw new ApiError(409, 'Owned network settings are managed by the running join');
    transaction(() => {
      const address = input.address ?? device.address, network = input.network ?? device.network;
      if (address !== device.address || network !== device.network) endDeviceSessions(device.id, userActor(user.id), false);
      run('UPDATE devices SET name = ?, address = ?, network = ? WHERE id = ?', name, address, network, device.id);
      audit('device.updated', userActor(user.id), [user.id], device.id);
    });
    return { device: deviceView(get<DeviceRow>('SELECT * FROM devices WHERE id = ?', device.id)!) };
  });
  app.delete<{ Params: Params }>('/v1/devices/:id', { schema: { params: idParams } }, async request => {
    const { user, device } = ownerDevice(request, request.params.id);
    transaction(() => {
      const recipients = all<{ user_id: string }>('SELECT user_id FROM device_access WHERE device_id = ?', device.id).map(r => r.user_id);
      endDeviceSessions(device.id, userActor(user.id), false);
      run('UPDATE devices SET deleted_at = ? WHERE id = ?', now(), device.id);
      run('DELETE FROM device_access WHERE device_id = ?', device.id); run('DELETE FROM share_codes WHERE device_id = ?', device.id);
      audit('device.deleted', userActor(user.id), [user.id, ...recipients], device.id);
    });
    return { ok: true };
  });
  app.post<{ Params: Params }>('/v1/devices/:id/heartbeat', { schema: { params: idParams } }, async request => {
    const device = requireDevice(request, request.params.id); expirePending(); expireFiles();
    expireDeviceLease(device.id);
    const current = get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND deleted_at IS NULL', device.id)!;
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (owned(current)) {
      if (Object.keys(body).length === 0) throw new ApiError(409, 'Owned network heartbeat is stale');
      if (Object.keys(body).sort().join(',') !== 'address,generation,sequence' ||
        !Number.isSafeInteger(body.generation) || !Number.isSafeInteger(body.sequence) ||
        (body.address !== null && (typeof body.address !== 'string' || isIP(body.address) !== 4))) throw new ApiError(400, 'Owned network heartbeat is invalid');
      if ((body.generation as number) !== current.network_generation || (body.sequence as number) <= current.network_sequence) throw new ApiError(409, 'Owned network heartbeat is stale');
      transaction(() => {
        const latest = get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND deleted_at IS NULL', device.id)!;
        if (!owned(latest) || latest.network_generation !== body.generation || latest.network_closed || (body.sequence as number) <= latest.network_sequence) throw new ApiError(409, 'Owned network heartbeat is stale');
        const address = body.address as string | null;
        const changed = address !== null && address !== latest.address;
        if (address === null || changed || latest.last_seen === null && address === null) endDeviceSessions(device.id, { type: 'system', id: 'server' }, false);
        run('UPDATE devices SET address = ?, network_sequence = ?, last_seen = ?, network_closed = ? WHERE id = ?', address === null ? latest.address : address, body.sequence as number, address === null ? null : now(), address === null ? 1 : latest.network_closed, device.id);
      });
    } else {
      run('UPDATE devices SET last_seen = ? WHERE id = ?', now(), device.id);
    }
    return { device: deviceView(get<DeviceRow>('SELECT * FROM devices WHERE id = ?', device.id)!),
      requests: all<SessionRow>(`${sessionSelect} WHERE s.device_id = ? AND s.status = 'pending' ORDER BY s.created_at`, device.id).map(s => sessionView(s)) };
  });
  app.post<{ Params: Params; Body: { expectedGeneration: number } }>('/v1/devices/:id/network/begin', {
    schema: { params: idParams, body: objectSchema({ expectedGeneration: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } }, ['expectedGeneration']) },
  }, async request => {
    const device = requireDevice(request, request.params.id);
    if (!owned(device) || !Number.isSafeInteger(request.body.expectedGeneration)) throw new ApiError(409, 'Owned network is unavailable');
    let next: DeviceRow | undefined;
    transaction(() => {
      const latest = get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND deleted_at IS NULL', device.id);
      if (!latest || !owned(latest) || latest.network_generation !== request.body.expectedGeneration || latest.network_generation >= Number.MAX_SAFE_INTEGER) throw new ApiError(409, 'Owned network generation is stale');
      endDeviceSessions(device.id, { type: 'device', id: device.id }, false);
      run('UPDATE devices SET network_generation = ?, network_sequence = 0, network_closed = 0, last_seen = NULL WHERE id = ?', latest.network_generation + 1, device.id);
      next = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', device.id);
      audit('device.network.begin', { type: 'device', id: device.id }, [latest.owner_id], device.id);
    });
    return { device: deviceView(next!) };
  });
  app.post<{ Params: Params; Body: { expiresInMinutes?: number } }>('/v1/devices/:id/share', {
    preValidation: async request => { if (request.body === undefined) request.body = {}; },
    schema: { params: idParams, body: objectSchema({ expiresInMinutes: { type: 'integer', minimum: 1, maximum: 60 } }) },
  }, async request => {
    const { user, device } = ownerDevice(request, request.params.id);
    const code = randomBytes(12).toString('hex'); const expiresAt = now() + (request.body.expiresInMinutes ?? 10) * 60_000;
    transaction(() => {
      run('DELETE FROM share_codes WHERE expires_at <= ?', now());
      run('INSERT INTO share_codes VALUES (?, ?, ?)', hash(code), device.id, expiresAt);
      audit('device.shared', userActor(user.id), [user.id], device.id);
    });
    return { code, expiresAt: iso(expiresAt) };
  });
  app.post<{ Body: { code: string } }>('/v1/devices/claim', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: objectSchema({ code: { type: 'string', pattern: '^[a-fA-F0-9]{24}$' } }, ['code']) },
  }, async request => {
    const user = requireUser(request);
    return transaction(() => {
      const codeHash = hash(request.body.code.toLowerCase());
      const device = get<DeviceRow>(`SELECT d.* FROM share_codes c JOIN devices d ON d.id = c.device_id
        WHERE c.code_hash = ? AND c.expires_at > ? AND d.deleted_at IS NULL`, codeHash, now());
      if (!device) throw new ApiError(404, 'Share code is invalid or expired');
      if (device.owner_id === user.id) throw new ApiError(400, 'You already own this device');
      run('DELETE FROM share_codes WHERE code_hash = ?', codeHash);
      run('INSERT OR IGNORE INTO device_access VALUES (?, ?)', device.id, user.id);
      audit('device.claimed', userActor(user.id), [user.id, device.owner_id], device.id);
      return { device: deviceView(device) };
    });
  });
  app.delete<{ Params: Params & { userId: string } }>('/v1/devices/:id/access/:userId', {
    schema: { params: objectSchema({ id: idParams.properties.id, userId: idParams.properties.id }, ['id', 'userId']) },
  }, async request => {
    const { user, device } = ownerDevice(request, request.params.id);
    const { userId } = request.params;
    transaction(() => {
      const removed = get('DELETE FROM device_access WHERE device_id = ? AND user_id = ? RETURNING user_id', device.id, userId);
      if (!removed) throw new ApiError(404, 'Device access not found');
      endDeviceSessions(device.id, userActor(user.id), true, userId);
      // Outstanding codes have no recipient and could restore the revoked access.
      run('DELETE FROM share_codes WHERE device_id = ?', device.id);
      audit('device.user_revoked', userActor(user.id), [user.id, userId], device.id);
    });
    return { ok: true };
  });
  app.delete<{ Params: Params }>('/v1/devices/:id/access', { schema: { params: idParams } }, async request => {
    const { user, device } = ownerDevice(request, request.params.id);
    transaction(() => {
      const recipients = all<{ user_id: string }>('SELECT user_id FROM device_access WHERE device_id = ?', device.id).map(r => r.user_id);
      endDeviceSessions(device.id, userActor(user.id), true);
      run('DELETE FROM device_access WHERE device_id = ?', device.id); run('DELETE FROM share_codes WHERE device_id = ?', device.id);
      audit('device.access_revoked', userActor(user.id), [user.id, ...recipients], device.id);
    });
    return { ok: true };
  });

  app.get('/v1/sessions', async request => {
    const user = requireUser(request); expirePending();
    const visibleIds = all<{ id: string }>(`SELECT DISTINCT d.id FROM devices d LEFT JOIN sessions s ON s.device_id = d.id
      WHERE d.deleted_at IS NULL AND (d.owner_id = ? OR s.requester_id = ?)`, user.id, user.id);
    for (const device of visibleIds) expireDeviceLease(device.id);
    return { sessions: all<SessionRow>(`${sessionSelect} WHERE s.requester_id = ? OR d.owner_id = ? ORDER BY s.created_at DESC, s.rowid DESC`, user.id, user.id).map(s => sessionView(s, user.id)) };
  });
  app.post<{ Body: { deviceId: string } }>('/v1/sessions', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: request => requireUser(request).id } },
    schema: { body: objectSchema({ deviceId: { type: 'string', minLength: 1, maxLength: 64 } }, ['deviceId']) },
  }, async (request, reply) => {
    const user = requireUser(request); expirePending();
    let device = get<DeviceRow>(`SELECT d.* FROM devices d WHERE d.id = ? AND d.deleted_at IS NULL AND
      (d.owner_id = ? OR EXISTS(SELECT 1 FROM device_access a WHERE a.device_id = d.id AND a.user_id = ?))`, request.body.deviceId, user.id, user.id);
    if (!device) throw new ApiError(404, 'Device not found');
    expireDeviceLease(device.id);
    device = get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND deleted_at IS NULL', device.id)!;
    if (!deviceView(device).online) throw new ApiError(409, 'Device is offline');
    const id = randomUUID();
    transaction(() => {
      if (get("SELECT id FROM sessions WHERE device_id = ? AND requester_id = ? AND status IN ('pending','approved')", device.id, user.id)) throw new ApiError(409, 'An active session already exists');
      run("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)", id, device.id, user.id, device.name, device.address, device.network, now(), now());
      audit('session.requested', userActor(user.id), [user.id, device.owner_id], device.id, id);
    });
    return reply.code(201).send({ session: sessionView(sessionById(id)) });
  });
  app.post<{ Params: Params; Body: { approve: boolean } }>('/v1/sessions/:id/decision', {
    schema: { params: idParams, body: objectSchema({ approve: { type: 'boolean' } }, ['approve']) },
  }, async request => {
    expirePending(); let session = sessionById(request.params.id); const target = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', session.device_id);
    if (target) expireDeviceLease(target.id);
    session = sessionById(request.params.id); const actor = sessionActor(request, session, false);
    if (session.status !== 'pending') throw new ApiError(409, 'Session is no longer pending');
    if (request.body.approve && target) {
      const current = get<DeviceRow>('SELECT * FROM devices WHERE id = ?', target.id)!;
      if (!deviceView(current).online || current.address !== session.address || current.network !== session.network) throw new ApiError(409, 'Session address is no longer available');
    }
    const status = request.body.approve ? 'approved' : 'rejected';
    transaction(() => setSessionStatus(session, status, actor, `session.${status}`));
    return { session: sessionView(sessionById(session.id)) };
  });
  function mediaSession(request: FastifyRequest<{ Params: Params }>) {
    const user = requireUser(request);
    const initial = sessionById(request.params.id);
    if (user.id !== initial.requester_id) throw new ApiError(404, 'Session not found');
    expireDeviceLease(initial.device_id);
    const session = sessionById(initial.id);
    const device = get<DeviceRow>('SELECT * FROM devices WHERE id = ? AND deleted_at IS NULL', session.device_id);
    if (session.status !== 'approved' || !device || !deviceView(device).online || session.address !== device.address || session.network !== device.network) {
      throw new ApiError(409, 'Session is unavailable');
    }
    return { user, session };
  }
  app.get<{ Params: Params }>('/v1/sessions/:id/media', { schema: { params: idParams } }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { user, session } = mediaSession(request);
    if (!mediaSessions.has(session.id)) {
      transaction(() => audit('media.authorized', userActor(user.id), [user.id, session.owner_id], session.device_id, session.id));
      mediaSessions.add(session.id);
    }
    return { deviceId: session.device_id, address: session.address, network: session.network };
  });
  app.post<{ Params: Params; Body: { profile: unknown } }>('/v1/sessions/:id/stream-profile', {
    bodyLimit: 2048, schema: { params: idParams, body: objectSchema({ profile: { type: 'object' } }, ['profile']) },
  }, async request => {
    const { user, session } = mediaSession(request);
    let profile: StreamProfile;
    try { profile = validateProfile(request.body.profile); }
    catch { throw new ApiError(400, 'Invalid stream profile'); }
    if (!streamProfiles.has(session.id) && streamProfiles.size >= 512) throw new ApiError(429, 'Too many stream profiles');
    streamProfiles.set(session.id, profile);
    return { session: sessionView(session, user.id) };
  });
  app.post<{ Params: Params }>('/v1/sessions/:id/end', { schema: { params: idParams } }, async request => {
    expirePending(); const session = sessionById(request.params.id); const actor = sessionActor(request, session, true);
    if (session.status === 'pending' || session.status === 'approved') transaction(() => setSessionStatus(session, 'ended', actor, 'session.ended'));
    return { session: sessionView(sessionById(session.id)) };
  });
  app.post<{ Params: Params; Body: { text: string } }>('/v1/sessions/:id/clipboard', {
    config: clipboardWriteLimit, bodyLimit: CLIPBOARD_BYTES * 6 + 1024,
    onRequest: async request => { clipboardSession(clipboardIdentity(request), request.params.id); },
    schema: { params: idParams, body: objectSchema({ text: { type: 'string' } }, ['text']) },
  }, async (request, reply) => {
    const { actor, session, device, from } = clipboardSession(clipboardIdentity(request), request.params.id);
    const text = request.body.text;
    if (!text.length || text.includes('\u0000')) throw new ApiError(400, 'Clipboard text is invalid');
    const byteLength = Buffer.byteLength(text, 'utf8');
    if (byteLength > CLIPBOARD_BYTES) throw new ApiError(413, 'Clipboard text is too large');
    expireClipboard();
    const previous = [...clipboard.values()].find(message => message.sessionId === session.id && message.from === from);
    if (!previous && clipboard.size >= CLIPBOARD_CAPACITY) throw new ApiError(429, 'Clipboard queue is full');
    const createdAt = now();
    const message: ClipboardEntry = { id: randomUUID(), sessionId: session.id, from,
      senderName: from === 'requester' ? session.requester_name : device.name, byteLength, createdAt, expiresAt: createdAt + CLIPBOARD_TTL,
      recipient: from === 'requester' ? { type: 'device', id: session.device_id } : userActor(session.requester_id), text };
    transaction(() => audit('clipboard.sent', actor, [session.owner_id, session.requester_id], session.device_id, session.id));
    if (previous) clipboard.delete(previous.id);
    clipboard.set(message.id, message);
    return reply.code(201).send({ message: clipboardView(message) });
  });
  app.get('/v1/clipboard', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'clipboard-poll', keyGenerator: clipboardKey } },
    onRequest: async request => { clipboardIdentity(request); },
  }, async request => {
    const actor = clipboardIdentity(request); expireClipboardLeases(); expireClipboard();
    return { messages: [...clipboard.values()].filter(message => message.recipient.type === actor.type && message.recipient.id === actor.id).map(clipboardView) };
  });
  app.post<{ Params: Params }>('/v1/clipboard/:id/take', {
    config: clipboardWriteLimit, schema: { params: idParams },
    onRequest: async request => { const { actor, message } = clipboardRecipient(request, request.params.id); clipboardSession(actor, message.sessionId); },
  }, async request => {
    const { actor, message } = clipboardRecipient(request, request.params.id);
    const { session } = clipboardSession(actor, message.sessionId);
    transaction(() => audit('clipboard.received', actor, [session.owner_id, session.requester_id], session.device_id, session.id));
    clipboard.delete(message.id);
    return { text: message.text };
  });
  app.delete<{ Params: Params }>('/v1/clipboard/:id', {
    config: clipboardWriteLimit, schema: { params: idParams },
    onRequest: async request => { clipboardRecipient(request, request.params.id); },
  }, async request => {
    const { actor, message } = clipboardRecipient(request, request.params.id);
    const session = sessionById(message.sessionId);
    transaction(() => audit('clipboard.dismissed', actor, [session.owner_id, session.requester_id], session.device_id, session.id));
    clipboard.delete(message.id);
    return { ok: true };
  });
  app.post<{ Params: Params; Body: { name: string; size: number; sha256: string } }>('/v1/sessions/:id/files', {
    onRequest: [async request => { expireFiles(); fileSession(fileIdentity(request), request.params.id); }, fileWriteRate],
    schema: { params: idParams, body: objectSchema({ name: { type: 'string', minLength: 1, maxLength: 255 },
      size: { type: 'integer', minimum: 0, maximum: 2_147_483_648 }, sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' } }, ['name', 'size', 'sha256']) },
  }, async (request, reply) => {
    expireFiles();
    const { actor, session, device, from } = fileSession(fileIdentity(request), request.params.id);
    const { name, size, sha256 } = request.body;
    if (!safeFileName(name)) throw new ApiError(400, 'File name is invalid');
    if ([...files.values()].some(transfer => transfer.sessionId === session.id && transfer.from === from && activeFile(transfer))) {
      throw new ApiError(409, 'An active file transfer already exists');
    }
    if (files.size >= FILE_CAPACITY) throw new ApiError(429, 'File transfer queue is full');
    const createdAt = now();
    const transfer: FileEntry = { id: randomUUID(), sessionId: session.id, from,
      senderName: from === 'requester' ? session.requester_name : device.name, name, size, sha256,
      status: 'offered', createdAt, expiresAt: createdAt + FILE_OFFER_TTL, sender: actor,
      recipient: from === 'requester' ? { type: 'device', id: session.device_id } : userActor(session.requester_id),
      secret: `${randomBytes(2).toString('hex')}-${randomBytes(24).toString('hex')}`, started: false };
    audit('file.offered', actor, [session.owner_id, session.requester_id], session.device_id, session.id);
    files.set(transfer.id, transfer);
    return reply.code(201).send({ transfer: fileView(transfer, actor) });
  });
  app.get('/v1/files', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute', groupId: 'file-poll', keyGenerator: fileKey } },
    onRequest: async request => { fileIdentity(request); },
  }, async request => {
    const actor = fileIdentity(request); expireFiles();
    return { available: !!fileRelay, transfers: [...files.values()].filter(transfer => sameActor(actor, transfer.sender) || sameActor(actor, transfer.recipient)).map(transfer => fileView(transfer, actor)) };
  });
  app.post<{ Params: Params }>('/v1/files/:id/start', {
    schema: { params: idParams },
    onRequest: [async request => { fileAccess(request, request.params.id, 'sender'); }, fileWriteRate],
  }, async request => {
    const { actor, transfer, session } = fileAccess(request, request.params.id, 'sender');
    if (!activeFile(transfer) || transfer.started) throw new ApiError(409, 'File transfer has already started or ended');
    audit('file.started', actor, [session.owner_id, session.requester_id], session.device_id, session.id);
    transfer.started = true;
    return { secret: transfer.secret!, relay: fileRelay! };
  });
  app.post<{ Params: Params }>('/v1/files/:id/accept', {
    schema: { params: idParams },
    onRequest: [async request => { fileAccess(request, request.params.id, 'recipient'); }, fileWriteRate],
  }, async request => {
    const { actor, transfer, session } = fileAccess(request, request.params.id, 'recipient');
    if (transfer.status !== 'offered') throw new ApiError(409, 'File transfer is no longer offered');
    audit('file.accepted', actor, [session.owner_id, session.requester_id], session.device_id, session.id);
    transfer.status = 'transferring'; transfer.expiresAt = now() + FILE_TRANSFER_TTL;
    return { secret: transfer.secret!, relay: fileRelay! };
  });
  for (const [action, status, role] of [
    ['finish', 'completed', 'recipient'], ['decline', 'declined', 'recipient'], ['cancel', 'cancelled', undefined], ['fail', 'failed', undefined],
  ] as const) {
    app.post<{ Params: Params }>(`/v1/files/:id/${action}`, {
      schema: { params: idParams },
      onRequest: [async request => { fileAccess(request, request.params.id, role); }, fileWriteRate],
    }, async request => {
      const { actor, transfer, session } = fileAccess(request, request.params.id, role);
      if (action === 'finish' ? transfer.status !== 'transferring' : action === 'decline' ? transfer.status !== 'offered' : !activeFile(transfer)) {
        throw new ApiError(409, 'File transfer state does not permit this action');
      }
      setFileStatus(transfer, status, actor, session);
      return { transfer: fileView(transfer, actor) };
    });
  }
  app.get('/v1/audit', async request => {
    const user = requireUser(request);
    const events = all<{ id: string; action: string; actor_type: string; actor_id: string; device_id: string | null; session_id: string | null; created_at: number }>(
      'SELECT * FROM audit_events WHERE user_id = ? ORDER BY created_at DESC, rowid DESC', user.id);
    return { events: events.map(e => ({ id: e.id, action: e.action, actorType: e.actor_type, actorId: e.actor_id, deviceId: e.device_id, sessionId: e.session_id, createdAt: iso(e.created_at) })) };
  });
  return app;
}
