import { fetch as expoFetch } from 'expo/fetch';
import * as Clipboard from 'expo-clipboard';
import * as SecureStore from 'expo-secure-store';
import { createManagementClient, type ManagementClient } from '@open-remote/core/management';
import { createCredentialStore, type CredentialStore } from './credentials';

export interface MobileServices {
  credentials: CredentialStore;
  createClient(options: { serverUrl: string; token?: string }): ManagementClient;
  copyAddress(address: string): Promise<void>;
  allowLocalHttp?: boolean;
}

const allowLocalHttp = process.env.EXPO_PUBLIC_ALLOW_LOCAL_HTTP === '1';
export const defaultServices: MobileServices = {
  credentials: createCredentialStore(SecureStore, { allowLocalHttp }),
  createClient: options => createManagementClient({ ...options, allowLocalHttp, fetch: expoFetch }),
  copyAddress: async address => { await Clipboard.setStringAsync(address); },
  allowLocalHttp,
};
