// API key vault.
//
// Guarantees:
//  - Keys are held in a private in-memory map. Nothing here can serialise them (no toJSON, no getters
//    that enumerate values); the UI only ever learns *whether* a key exists.
//  - Keys are never written to the local database, the synced task files, URLs or logs.
//  - Web: memory only. Keys are gone when the tab closes, by design, because browser storage can be
//    read by anything that runs on the page.
//  - Windows / Android: if "Remember on this device" is on, the key is stored in the OS keystore
//    (Windows Credential Manager / Android Keystore), which is encrypted and never synced or backed up by us.
//  - Keys leave the device only in the Authorization header of a request to that key's own provider.
import { platform } from '../adapters/platform';
import { secrets } from '../adapters/secrets';
import { PROVIDER_ORDER, type ProviderId } from './providers';

const slot = (id: ProviderId) => `ai_key_${id}` as const;
const mem = new Map<ProviderId, string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export const canRememberKeys = platform !== 'web';

export const keyVault = {
  /** Load remembered keys from the OS keystore (native only). */
  async load(): Promise<void> {
    if (!canRememberKeys) return;
    await Promise.all(
      PROVIDER_ORDER.map(async (id) => {
        const v = await secrets.get(slot(id)).catch(() => null);
        if (v) mem.set(id, v);
      }),
    );
    changed();
  },

  has(id: ProviderId): boolean {
    return mem.has(id);
  },

  configured(): ProviderId[] {
    return PROVIDER_ORDER.filter((id) => mem.has(id));
  },

  async set(id: ProviderId, key: string, remember: boolean): Promise<void> {
    mem.set(id, key.trim());
    if (canRememberKeys && remember) await secrets.set(slot(id), key.trim());
    else if (canRememberKeys) await secrets.remove(slot(id)).catch(() => {});
    changed();
  },

  async remove(id: ProviderId): Promise<void> {
    mem.delete(id);
    if (canRememberKeys) await secrets.remove(slot(id)).catch(() => {});
    changed();
  },

  async clearAll(): Promise<void> {
    await Promise.all(PROVIDER_ORDER.map((id) => this.remove(id)));
  },

  /** Only the AI client calls this, to build an Authorization header. */
  reveal(id: ProviderId): string | null {
    return mem.get(id) ?? null;
  },

  /** Replace any stored key that appears in a string (for error messages and logs). */
  redact(text: string): string {
    let out = text;
    for (const v of mem.values()) if (v.length >= 8) out = out.split(v).join('•••');
    return out;
  },

  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
