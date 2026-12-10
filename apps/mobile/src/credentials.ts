import { normalizeServiceUrl } from '@open-remote/core/management';

export interface Credentials { serverUrl: string; token: string }
export interface CredentialStore {
  read(): Promise<Credentials | null>;
  write(credentials: Credentials): Promise<void>;
  clear(): Promise<void>;
}
export interface SecureStorage {
  isAvailableAsync(): Promise<boolean>;
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

const key = 'open-remote.credentials.v1';

export function createCredentialStore(native: SecureStorage, options: { allowLocalHttp?: boolean } = {}): CredentialStore {
  async function available() {
    if (!await native.isAvailableAsync()) throw new Error('系统安全存储不可用，无法保存或恢复登录。');
  }

  function validate(value: unknown): Credentials {
    if (!value || typeof value !== 'object') throw new Error('登录凭据格式无效。');
    const { serverUrl, token } = value as Partial<Credentials>;
    if (typeof serverUrl !== 'string' || typeof token !== 'string' || token.length > 512 || !/^[a-z0-9._~-]+$/i.test(token)) {
      throw new Error('登录凭据格式无效。');
    }
    return { serverUrl: normalizeServiceUrl(serverUrl, options.allowLocalHttp), token };
  }

  return {
    async read() {
      await available();
      const record = await native.getItemAsync(key);
      if (record === null) return null;
      try {
        return validate(JSON.parse(record));
      } catch {
        await native.deleteItemAsync(key);
        return null;
      }
    },
    async write(credentials) {
      await available();
      await native.setItemAsync(key, JSON.stringify(validate(credentials)));
    },
    async clear() {
      await available();
      await native.deleteItemAsync(key);
    },
  };
}
