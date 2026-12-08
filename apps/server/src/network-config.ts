import { validateNetworkBootstrap } from '../../../packages/core/src/network-bootstrap.ts';

export function networkBootstrapFromEnvironment(environment: NodeJS.ProcessEnv) {
  const networkName = environment.EASYTIER_NETWORK_NAME ?? '';
  const networkSecret = environment.EASYTIER_NETWORK_SECRET ?? '';
  const peers = environment.EASYTIER_BOOTSTRAP_PEERS ?? '';
  if (!networkName && !networkSecret && !peers) return undefined;

  try {
    return validateNetworkBootstrap({ networkName, networkSecret, bootstrapPeers: peers.split(',') });
  } catch {
    throw new Error('EASYTIER network bootstrap configuration is invalid');
  }
}
