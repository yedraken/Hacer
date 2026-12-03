// Non-secret, per-device settings (never synced, never contain keys).
import { DEFAULT_AI_SETTINGS, type AiSettings } from '../ai/providers';
import { localDb } from '../storage/db';

export type Theme = 'auto' | 'light' | 'night';
export type PaperStyle = 'ruled' | 'dotted' | 'plain';

export interface WakeSettings {
  enabled: boolean;
  phrase: string; // e.g. "hey notebook"
  background: boolean; // keep listening when the app is hidden (native only)
}

export interface AppSettings {
  ai: AiSettings;
  theme: Theme;
  wake: WakeSettings;
  hotkeys: { quickAdd: string; voice: string };
  rememberKeys: boolean;
  paper: PaperStyle;
  /** GTD "Today's focus limit" (spec §8). */
  focusLimit: 1 | 3 | 5 | 10;
  pomodoro: boolean;
  /** Android: persistent quick-capture notification (spec §9). */
  quickCaptureNotification: boolean;
  syncProvider: 'dropbox' | 'gdrive';
  showCreatedAgo: boolean;
  /** When a capture looks like a meeting or appointment. */
  calendarMode: 'ask' | 'auto' | 'off';
  /** Live .ics feed in the cloud folder for Google / Samsung calendar to subscribe to. */
  calendarFeed: { enabled: boolean; scope: 'events' | 'dated'; url: string | null; allowWhenEncrypted: boolean };
}

export const DEFAULT_SETTINGS: AppSettings = {
  ai: DEFAULT_AI_SETTINGS,
  theme: 'auto',
  wake: { enabled: false, phrase: 'hey notebook', background: true },
  hotkeys: { quickAdd: 'Ctrl+Shift+Space', voice: 'Ctrl+Shift+V' },
  rememberKeys: true,
  paper: 'ruled',
  focusLimit: 3,
  pomodoro: false,
  quickCaptureNotification: false,
  syncProvider: 'dropbox',
  showCreatedAgo: true,
  calendarMode: 'ask',
  calendarFeed: { enabled: false, scope: 'events', url: null, allowWhenEncrypted: false },
};

let current: AppSettings = DEFAULT_SETTINGS;
const listeners = new Set<(s: AppSettings) => void>();

export const settings = {
  get: () => current,
  async load(): Promise<AppSettings> {
    const saved = await localDb.kv.get<Partial<AppSettings>>('settings');
    current = {
      ...DEFAULT_SETTINGS,
      ...saved,
      ai: { ...DEFAULT_AI_SETTINGS, ...saved?.ai, custom: { ...DEFAULT_AI_SETTINGS.custom, ...saved?.ai?.custom } },
      wake: { ...DEFAULT_SETTINGS.wake, ...saved?.wake },
      hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...saved?.hotkeys },
      calendarFeed: { ...DEFAULT_SETTINGS.calendarFeed, ...saved?.calendarFeed },
    };
    listeners.forEach((l) => l(current));
    return current;
  },
  async update(patch: Partial<AppSettings>): Promise<void> {
    current = { ...current, ...patch };
    await localDb.kv.set('settings', current);
    listeners.forEach((l) => l(current));
  },
  subscribe(l: (s: AppSettings) => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

/** Normalise a wake phrase: lowercase words only, 2–4 words (short phrases false-trigger). */
export function cleanPhrase(p: string): string {
  return p
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function phraseProblem(p: string): string | null {
  const words = cleanPhrase(p).split(' ').filter(Boolean);
  if (words.length < 2) return 'Use at least two words, so normal speech does not trigger it.';
  if (words.length > 4) return 'Keep it to four words or fewer.';
  return null;
}

