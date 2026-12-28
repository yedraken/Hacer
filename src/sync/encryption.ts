// Encryption state for the cloud mirror: off, locked (encrypted remotely, no passphrase yet), unlocked.
import { platform } from '../adapters/platform';
import { SECRET_PASSPHRASE, secrets } from '../adapters/secrets';
import type { StorageAdapter } from '../storage/storageAdapter';
import { NotFoundError } from '../storage/storageAdapter';
import { CONFIG_PATH, LockedError, decryptText, encryptText, isEncrypted, newConfig, unlockConfig, type CryptoConfig } from './crypto';

export type EncryptionState = 'unknown' | 'off' | 'locked' | 'unlocked';

const listeners = new Set<(s: EncryptionState) => void>();

let state: EncryptionState = 'unknown';
let config: CryptoConfig | null = null;
let key: CryptoKey | null = null; // non-extractable; lives only in memory
let checkedAt = 0;
const RECHECK_MS = 5 * 60_000;

function set(s: EncryptionState) {
  state = s;
  listeners.forEach((l) => l(s));
}

export const encryption = {
  get state() {
    return state;
  },
  subscribe(l: (s: EncryptionState) => void) {
    listeners.add(l);
    l(state);
    return () => void listeners.delete(l);
  },

  /** Reads the public config from the cloud. Called by the mirror before each sync. Returns true if sync may proceed. */
  async prepare(adapter: StorageAdapter): Promise<boolean> {
    // Re-check now and then, in case another device turned encryption on or off.
    if ((state === 'unlocked' || state === 'off') && Date.now() - checkedAt < RECHECK_MS) return true;
    checkedAt = Date.now();
    try {
      config = JSON.parse((await adapter.download(CONFIG_PATH)).content) as CryptoConfig;
    } catch (e) {
      if (e instanceof NotFoundError) {
        config = null;
        key = null;
        set('off');
        return true;
      }
      throw e;
    }
    if (state === 'unlocked' && key) return true; // still on, still unlocked
    // Native: try a remembered passphrase from the OS keystore.
    if (platform !== 'web') {
      const saved = await secrets.get(SECRET_PASSPHRASE).catch(() => null);
      if (saved) {
        try {
          key = await unlockConfig(config, saved);
          set('unlocked');
          return true;
        } catch {
          /* changed elsewhere; ask */
        }
      }
    }
    set('locked');
    return false;
  },

  async unlock(passphrase: string, remember: boolean): Promise<void> {
    if (!config) throw new Error('Encryption is not set up');
    key = await unlockConfig(config, passphrase); // throws WrongPassphraseError
    if (remember && platform !== 'web') await secrets.set(SECRET_PASSPHRASE, passphrase);
    set('unlocked');
  },

  /** Turn encryption on for this cloud folder. The caller then re-uploads everything. */
  async enable(adapter: StorageAdapter, passphrase: string, remember: boolean): Promise<void> {
    const made = await newConfig(passphrase);
    await adapter.upload(CONFIG_PATH, JSON.stringify(made.config, null, 2), null);
    config = made.config;
    key = made.key;
    if (remember && platform !== 'web') await secrets.set(SECRET_PASSPHRASE, passphrase);
    set('unlocked');
  },

  /** Turn encryption off: the caller re-uploads everything in plain Markdown, then this removes the config. */
  async disable(adapter: StorageAdapter): Promise<void> {
    await adapter.remove(CONFIG_PATH).catch(() => {});
    config = null;
    key = null;
    await secrets.remove(SECRET_PASSPHRASE).catch(() => {});
    set('off');
  },

  /** Forget the key on this device (e.g. sign-out). */
  async lock(): Promise<void> {
    key = null;
    await secrets.remove(SECRET_PASSPHRASE).catch(() => {});
    set(config ? 'locked' : 'unknown');
  },

  reset() {
    config = null;
    key = null;
    set('unknown');
  },

  // ---------- codec used by the mirror ----------
  async encode(plain: string): Promise<string> {
    if (state === 'off') return plain;
    if (!key) throw new LockedError('locked');
    return encryptText(key, plain);
  },
  async decode(remote: string): Promise<string> {
    if (!isEncrypted(remote)) return remote; // plain files (drops, or before encryption was on)
    if (!key) {
      // Encrypted elsewhere since we last looked: re-read the config next cycle.
      if (state === 'off') set('unknown');
      throw new LockedError('locked');
    }
    return decryptText(key, remote);
  },
};
