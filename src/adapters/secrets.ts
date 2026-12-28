// OS keystore access for native builds. The web build has no secret store at all:
// keys there live in memory only (see ai/keyVault.ts).
//   Tauri   → Windows Credential Manager via Rust `keyring`
//   Android → Android Keystore via @aparajita/capacitor-secure-storage
import { platform } from './platform';

export const SECRET_DROPBOX = 'dropbox_tokens';
export const SECRET_GOOGLE = 'google_tokens';
export const SECRET_GITHUB = 'github_token';
export const SECRET_PASSPHRASE = 'sync_passphrase';
export const SECRET_NOTES = 'private_notes_key';
/** Everything kept besides AI keys (keyVault clears those). "Clear this device" goes through this list. */
export const DEVICE_SECRETS = [SECRET_DROPBOX, SECRET_GOOGLE, SECRET_GITHUB, SECRET_PASSPHRASE, SECRET_NOTES] as const;
/** Only these can be stored, so a new sign-in can't be left out of the list above. */
export type SecretName = (typeof DEVICE_SECRETS)[number] | `ai_key_${string}`;

export interface SecretStore {
  get(name: SecretName): Promise<string | null>;
  set(name: SecretName, value: string): Promise<void>;
  remove(name: SecretName): Promise<void>;
}

const none: SecretStore = {
  get: async () => null,
  set: async () => {
    throw new Error('No secure storage on the web');
  },
  remove: async () => {},
};

const tauriStore: SecretStore = {
  get: async (name) => {
    const { invoke } = await import('@tauri-apps/api/core');
    return (await invoke<string | null>('secret_get', { name })) ?? null;
  },
  set: async (name, value) => {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('secret_set', { name, value });
  },
  remove: async (name) => {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('secret_delete', { name });
  },
};

const capacitorStore: SecretStore = {
  get: async (name) => {
    const { SecureStorage } = await import('@aparajita/capacitor-secure-storage');
    const v = await SecureStorage.get(name);
    return typeof v === 'string' ? v : null;
  },
  set: async (name, value) => {
    const { SecureStorage } = await import('@aparajita/capacitor-secure-storage');
    await SecureStorage.set(name, value, false, false); // no date conversion; never sync to cloud keychain
  },
  remove: async (name) => {
    const { SecureStorage } = await import('@aparajita/capacitor-secure-storage');
    await SecureStorage.remove(name);
  },
};

export const secrets: SecretStore = platform === 'tauri' ? tauriStore : platform === 'capacitor' ? capacitorStore : none;

