import test from 'node:test';
import assert from 'node:assert/strict';
import { moonlightArgs, parseEasyTier, parseTailscale, validateAddress, validateConfig, defaultConfig } from '../src/index.ts';

test('Moonlight uses verified CLI options, converts Mbps to Kbps and preserves app as one argument', () => {
  const profile = {...defaultConfig().profile, app: 'Steam Big Picture', bitrate: 25, fps: 120 as const, codec: 'hevc' as const};
  assert.deepEqual(moonlightArgs('stream', '100.64.0.2', profile), [
    'stream', '100.64.0.2', 'Steam Big Picture', '--resolution', '1920x1080', '--fps', '120',
    '--bitrate', '25000', '--video-codec', 'HEVC', '--video-decoder', 'hardware',
    '--display-mode', 'fullscreen', '--audio-config', 'stereo',
  ]);
});

test('command targets cannot be switches, shell commands, URLs, paths or control characters', () => {
  for (const host of ['--help', 'pc & calc', 'https://pc/', 'pc\n--quit', 'pc/thing', 'pc:47989', '', '.']) {
    assert.throws(() => validateAddress(host), /地址/);
  }
  for (const host of ['100.64.0.2', 'game-pc.local', 'fd7a:115c:a1e0::2']) assert.equal(validateAddress(host), host);
});

test('stream profile and remote service URL are trust boundaries', () => {
  const config = defaultConfig();
  assert.doesNotThrow(() => validateConfig(config));
  assert.equal(config.networkMode, 'external');
  const {networkMode: _networkMode, ...legacyConfig} = config;
  assert.equal(validateConfig(legacyConfig).networkMode, 'external');
  assert.equal(validateConfig({...config, networkMode: 'owned'}).networkMode, 'owned');
  assert.throws(() => validateConfig({...config, networkMode: 'owned', address: '10.42.0.2'}), /运行状态/);
  for (const network of ['manual', 'tailscale'] as const) {
    assert.throws(() => validateConfig({...config, networkMode: 'owned', network}), /EasyTier/);
  }
  assert.throws(() => validateConfig({...config, networkMode: 'invalid' as any}), /网络模式/);
  assert.throws(() => validateConfig({...config, serverUrl: 'http://cloud.example.com'}), /HTTPS/);
  assert.throws(() => validateConfig({...config, serverUrl: 'https://user:secret@cloud.example.com'}), /地址/);
  assert.throws(() => validateConfig({...config, profile: {...config.profile, bitrate: 501}}), /码率/);
  assert.throws(() => validateConfig({...config, profile: {...config.profile, fps: 999}}), /帧率/);
  assert.throws(() => validateConfig({...config, profile: {...config.profile, app: '--quit'}}), /应用/);
});

test('EasyTier v2.6.4 flat peer table does not invent online, latency or packet loss', () => {
  const peers = parseEasyTier(JSON.stringify([
    {hostname: 'G15', ipv4: '10.42.0.2', cost: 'p2p', lat_ms: '1.96', loss_rate: '0.0%', tunnel_proto: 'udp,tcp'},
    {hostname: 'Relay peer', ipv4: '10.42.0.3', cost: 'relay(2)', lat_ms: '60', loss_rate: '2.0%'},
    {hostname: 'No address', ipv4: null, cost: '-', lat_ms: null, loss_rate: null},
  ]));
  assert.equal(peers[0].path, 'direct');
  assert.equal(peers[0].latencyMs, 1.96);
  assert.equal(peers[1].path, 'relay');
  assert.equal(peers[1].lossPercent, 2);
  assert.equal(peers[2].latencyMs, null);
  assert.equal(peers[2].lossPercent, null);
  assert.throws(() => parseEasyTier('{}'), /格式/);
});

test('Tailscale Relay region alone does not prove a live relay path', () => {
  const peers = parseTailscale(JSON.stringify({BackendState: 'Running', Peer: {
    a: {HostName: 'offline', TailscaleIPs: ['100.64.0.2'], Online: false, Active: false, Relay: 'hkg', CurAddr: ''},
    b: {HostName: 'direct', TailscaleIPs: ['100.64.0.3'], Online: true, Active: true, Relay: 'hkg', CurAddr: '192.0.2.2:41641'},
    c: {HostName: 'relay', TailscaleIPs: ['100.64.0.4'], Online: true, Active: true, Relay: 'hkg', CurAddr: ''},
  }}));
  assert.equal(peers[0].path, 'unknown');
  assert.equal(peers[0].online, false);
  assert.equal(peers[1].path, 'direct');
  assert.equal(peers[2].path, 'relay');
  assert.equal(peers[1].latencyMs, null);
});
