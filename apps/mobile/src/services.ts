import { fetch as expoFetch } from 'expo/fetch';
import * as Clipboard from 'expo-clipboard';
import * as SecureStore from 'expo-secure-store';
import { requireOptionalNativeModule } from 'expo';
import { Linking, Platform } from 'react-native';
import { createManagementClient, type ManagementClient } from '@open-remote/core/management';
import { createCredentialStore, createStreamProfileStore, type CredentialStore, type StreamProfileStore } from './credentials';

export type PlayerSession = {
  serverUrl: string; token: string; userId: string; sessionId: string;
  deviceId: string; address: string; network: string;
};

export interface MobileServices {
  credentials: CredentialStore;
  streamProfile: StreamProfileStore;
  createClient(options: { serverUrl: string; token?: string }): ManagementClient;
  copyAddress(address: string): Promise<void>;
  openPlayer(app: string, url: string, session: PlayerSession): Promise<boolean>;
  openMoonlight(name: string, app: string): Promise<boolean>;
  allowLocalHttp?: boolean;
}

const allowLocalHttp = process.env.EXPO_PUBLIC_ALLOW_LOCAL_HTTP === '1';
export const defaultServices: MobileServices = {
  credentials: createCredentialStore(SecureStore, { allowLocalHttp }),
  streamProfile: createStreamProfileStore(SecureStore),
  createClient: options => createManagementClient({ ...options, allowLocalHttp, fetch: expoFetch }),
  copyAddress: async address => { await Clipboard.setStringAsync(address); },
  openPlayer: async (app, url, session) => {
    try {
      if (Platform.OS === 'android') {
        const launcher = requireOptionalNativeModule<{ openPlayer(app: string, url: string, session: PlayerSession): Promise<boolean> }>('MoonlightLauncher');
        return launcher ? await launcher.openPlayer(app, url, session) : false;
      }
      await Linking.openURL(url);
      return true;
    } catch { return false; }
  },
  openMoonlight: async (name, app) => {
    try {
      if (Platform.OS === 'android') {
        const launcher = requireOptionalNativeModule<{ open(name: string, app: string): Promise<boolean> }>('MoonlightLauncher');
        return launcher ? await launcher.open(name, app) : false;
      }
      await Linking.openURL('moonlight://');
      return true;
    }
    catch { return false; }
  },
  allowLocalHttp,
};
