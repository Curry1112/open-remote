export type Network = 'easytier' | 'tailscale' | 'manual';
export interface User { id: string; username: string }
export interface Device {
  id: string; name: string; platform: string; address: string; network: Network;
  ownerId: string; online: boolean; lastSeen: string | null; createdAt: string;
  networkGeneration: number | null; networkSequence: number;
  sharedWith?: User[];
}
export interface Session {
  id: string; deviceId: string; deviceName: string; address: string; network: Network;
  requesterId: string; requesterName: string; streamProfile?: StreamProfile;
  status: 'pending' | 'approved' | 'rejected' | 'ended';
  createdAt: string; updatedAt: string;
}
export interface StreamProfile {
  app: string;
  resolution: '1280x720' | '1920x1080' | '2560x1440' | '3840x2160';
  fps: 30 | 60 | 90 | 120 | 144; bitrate: number; // Mbps; converted to Kbps only at the Moonlight CLI boundary.
  codec: 'auto' | 'h264' | 'hevc' | 'av1'; fullscreen: boolean;
}
export interface LocalConfig {
  serverUrl: string; deviceName: string; address: string; network: Network; networkMode: 'external' | 'owned';
  moonlightPath: string; sunshinePath: string; easytierPath: string; tailscalePath: string;
  profile: StreamProfile; startAtLogin: boolean;
}
export interface ComponentStatus {
  id: 'moonlight' | 'sunshine' | 'easytier' | 'tailscale';
  name: string; installed: boolean; path: string; running?: boolean;
  source?: 'bundled' | 'external';
}
export interface HostStatus {
  installed: boolean; path: string; installerPath: string; source: 'bundled'; running?: boolean;
  service?: 'running' | 'stopped' | 'missing' | 'conflict' | 'unknown';
  blockedReason?: string;
}
export interface Peer {
  name: string; address: string; path: 'direct' | 'relay' | 'unknown';
  latencyMs: number | null; lossPercent: number | null; online: boolean;
}
export interface Diagnostics {
  components: ComponentStatus[]; peers: Peer[]; warnings: string[]; host?: HostStatus;
}
export interface ClipboardMessage {
  id: string; sessionId: string; from: 'host' | 'requester'; senderName: string;
  byteLength: number; createdAt: string; expiresAt: string;
}
export interface FileTransfer {
  id: string; sessionId: string; from: 'host' | 'requester'; senderName: string;
  name: string; size: number; sha256: string; direction: 'send' | 'receive';
  status: 'offered' | 'transferring' | 'completed' | 'declined' | 'cancelled' | 'failed';
  createdAt: string; expiresAt: string;
}
export interface FileTask {
  id: string; sessionId: string; name: string; direction: 'send' | 'receive';
  phase: 'preparing' | 'running' | 'verifying';
}
export interface NetworkState {
  status: 'idle' | 'joining' | 'waiting' | 'ready' | 'leaving' | 'stopped' | 'failed';
  address: string | null; generation: number | null; sequence: number; error: string | null;
}
export interface LocalState {
  config: LocalConfig; user: User | null; deviceId: string | null;
  devices: Device[]; sessions: Session[]; incoming: Session[]; clipboard: ClipboardMessage[];
  filesAvailable: boolean; files: FileTransfer[]; fileTask: FileTask | null;
  diagnostics: Diagnostics; operation: {kind: 'pair' | 'stream'; deviceId: string; pin?: string} | null;
  networkState: NetworkState;
  lastError: string | null; connected: boolean;
}
export interface AuditEvent {
  id: string | number; action: string; createdAt: string; [key: string]: unknown;
}
export interface DesktopApi {
  state(): Promise<LocalState>;
  saveConfig(config: LocalConfig): Promise<LocalState>;
  authenticate(input: {mode: 'login' | 'register'; username: string; password: string; inviteCode?: string}): Promise<LocalState>;
  logout(): Promise<LocalState>;
  enroll(): Promise<LocalState>;
  joinNetwork(): Promise<LocalState>;
  leaveNetwork(): Promise<LocalState>;
  installHost(): Promise<LocalState>;
  uninstallHost(): Promise<LocalState>;
  share(deviceId: string): Promise<{code: string; expiresAt: string}>;
  claim(code: string): Promise<LocalState>;
  revoke(deviceId: string): Promise<LocalState>;
  revokeUser(deviceId: string, userId: string): Promise<LocalState>;
  remove(deviceId: string): Promise<LocalState>;
  request(deviceId: string): Promise<LocalState>;
  decide(sessionId: string, approve: boolean): Promise<LocalState>;
  end(sessionId: string): Promise<LocalState>;
  pair(deviceId: string): Promise<LocalState>;
  listApps(deviceId: string): Promise<string[]>;
  stream(deviceId: string, mobile?: { sessionId: string; profile: StreamProfile }): Promise<LocalState>;
  stop(): Promise<LocalState>;
  sendClipboard(sessionId: string): Promise<LocalState>;
  receiveClipboard(messageId: string): Promise<LocalState>;
  dismissClipboard(messageId: string): Promise<LocalState>;
  sendFile(sessionId: string): Promise<LocalState>;
  receiveFile(transferId: string): Promise<LocalState>;
  declineFile(transferId: string): Promise<LocalState>;
  cancelFile(transferId: string): Promise<LocalState>;
  diagnose(): Promise<LocalState>;
  chooseComponent(component: ComponentStatus['id']): Promise<LocalState>;
  openHostSettings(): Promise<void>;
  openProject(): Promise<void>;
  audit(): Promise<AuditEvent[]>;
}
