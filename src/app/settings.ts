// Non-secret, per-device settings (never contain keys; taxonomy synced separately via /_config/taxonomy.json).
import { DEFAULT_AI_SETTINGS, type AiSettings } from '../ai/providers';
import { CATEGORIES, cleanLayout, DEFAULT_ACCESS, DEFAULT_DAY_TIMES, DEFAULT_LAYOUT, DEFAULT_ENERGY_HOURS, setDayTimes, type AssistantAccess, type Context, type DayPart, type EnergyHours, type Layout, type SavedView } from '../core';
import { localDb } from '../storage/db';

export type Theme = 'auto' | 'light' | 'night';
export type PaperStyle = 'ruled' | 'dotted' | 'plain';

export interface WakeSettings {
  enabled: boolean;
  phrase: string; // e.g. "hey notebook"
  background: boolean; // keep listening when the app is hidden (native only)
}

export type SortingMode = 'offline-only' | 'offline-first' | 'ai-first';

export interface Digest {
  id: string;
  name: string;
  time: string; // "08:00"
  days: number[]; // 0 = Sunday
  type: 'morning' | 'midday' | 'evening' | 'weekly';
  enabled: boolean;
}

export const DEFAULT_DIGESTS: Digest[] = [
  { id: 'morning', name: 'Morning planning', time: '08:00', days: [1, 2, 3, 4, 5], type: 'morning', enabled: true },
  { id: 'midday', name: 'Mid-day check-in', time: '13:00', days: [1, 2, 3, 4, 5], type: 'midday', enabled: false },
  { id: 'evening', name: 'Evening wrap-up', time: '17:30', days: [1, 2, 3, 4, 5], type: 'evening', enabled: true },
  { id: 'weekly', name: 'Weekly review', time: '16:00', days: [5], type: 'weekly', enabled: true },
];

export interface CalendarTarget {
  /** ics: open a one-event .ics in the computer's calendar app (Outlook, Windows Calendar). */
  provider: 'android' | 'google' | 'link' | 'ics';
  calendarId: string;
  name: string;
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
  syncProvider: 'dropbox' | 'gdrive' | 'github' | 'file';
  /** How often to look for changes from other devices: 0 = as fast as the drive allows, seconds, or -1 = only on "Sync now". */
  syncEvery: 0 | 60 | 300 | 900 | 3600 | -1;
  /** When to send your changes: seconds after you stop editing, or -1 = only when you leave the app (or tap Sync now). */
  syncSendAfter: 3 | 30 | 300 | -1;
  /** Android: don't sync on mobile data. */
  syncWifiOnly: boolean;
  /** Done tasks: hidden at once, kept (crossed out) until tomorrow, or kept until you clear them. */
  doneStay: 'hide' | 'day' | 'keep';
  /** 'keep': done tasks finished before this moment are cleared from the lists. */
  doneClearedAt: number;
  showCreatedAgo: boolean;
  /** When a capture looks like a meeting or appointment. */
  calendarMode: 'ask' | 'auto' | 'off';
  /** Live .ics feed in the cloud folder for Google / Samsung calendar to subscribe to. */
  calendarFeed: { enabled: boolean; scope: 'events' | 'dated'; url: string | null; allowWhenEncrypted: boolean };
  // ---- this round ----
  /** §3.1 / D1 */
  sorting: SortingMode;
  /** §4.1: where events are written. null = not chosen yet (prefilled link). */
  calendarTarget: CalendarTarget | null;
  calendarAlertMin: number | null;
  /** Show your real calendar's events (read-only) in Calendar and the planner. */
  calendarShowBusy: boolean;
  /** A20 */
  reminders: { defaultBefore: number | null; insistent: boolean; scope: 'all' | 'mine' | 'off'; hideOnLockScreen: boolean; loopingSound: boolean };
  /** A11 */
  digests: Digest[];
  /** A13 */
  energyHours: EnergyHours;
  /** A12.1 */
  contexts: Context[];
  /** Customizable task categories (defaults to CATEGORIES). */
  categories: string[];
  /** Pinned smart views / saved search queries (synced via /_config/taxonomy.json). */
  savedViews: SavedView[];
  activeContext: string | null;
  contextUntil: number | null;
  wifiContexts: Record<string, string>;
  /** A17 */
  zen: { mode: 'auto' | 'ask' | 'off'; threshold: number };
  /** §5.1 */
  rolloverTime: string;
  /** "Your day": roughly when each part of the day is, for reminders (see core/dayparts.ts). */
  dayTimes: Record<DayPart, string>;
  keepMyOrder: boolean;
  /** A18 */
  incubatorDay: number;
  incubatorTime: string;
  /** §7.1 */
  trashDays: 7 | 30 | 90 | 0;
  /** A19 */
  importantIncludesUrgent: boolean;
  /** A23: per-list sort mode */
  sortModes: Record<string, 'smart' | 'mine'>;
  /** §9.2 */
  tourDone: boolean;
  /** Stable random id for this device (history lines, reminder scope). */
  deviceId: string;
  /** Windows: start with Windows into the tray (A11). */
  autostart: boolean;
  // ---- round 3 ----
  rolloverMode: 'snowball' | 'morning' | 'clean';
  /** Done tasks move to /_Archive after this many days (0 = never). */
  archiveDoneDays: 0 | 7 | 30 | 90;
  /** D21 */
  loadWebImages: boolean;
  /** One switch: offline sorting, on-device voice only, no AI briefing. */
  strictPrivacy: boolean;
  /** Windows: speech engine. auto = Handy if it's installed, else the built-in model. */
  winSpeech: 'auto' | 'handy' | 'builtin';
  /** Windows: where handy.exe is, if it isn't found on its own. */
  handyPath: string;
  /** 2-minute rule prompt for the quickest captures. */
  quickDo: boolean;
  /** Show XS/S/M/L/XL beside minutes (D27). */
  tshirtSizes: boolean;
  /** S33: assistant changes apply straight away (each with Undo). Off = it proposes, you tap Apply. */
  assistantAutoApply: boolean;
  /** What the assistant may see besides your tasks. Private notes never. */
  assistantAccess: AssistantAccess;
  /** Voice: long dictation is sorted by AI into actions (long), every recording is (always), or never (off). */
  voiceSort: 'long' | 'always' | 'off';
  /** Settings → Make it yours: which screens, parts and fields show here. Per device: a phone and a PC differ. */
  layout: Layout;
  /** Use how long tasks really took you for new estimates and for what fits. */
  learnTimes: boolean;
  /** Ask "how long did it take?" when you tick something off: when it would teach something, always, or never. */
  askTook: 'sometimes' | 'always' | 'off';
  /** Speak up about a task put off this many times (0 = never). */
  putOffAfter: 0 | 2 | 3 | 5;
  /** A timer that goes off keeps ringing until you answer it. */
  timerRing: boolean;
  /** New blocks made in the calendar start their timer by themselves (remembers your last choice). */
  blockTimer: boolean;
  /** Habit streaks let one missed day go; two in a row end them. Off = every day counts. */
  forgivingStreaks: boolean;
  /** In the evening: what's left, what fits before bed, what can wait. Takes the place of the roll-over card. */
  eveningPlan: { on: boolean; time: string };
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
  syncWifiOnly: false,
  syncEvery: 0,
  syncSendAfter: 3,
  doneStay: 'hide',
  doneClearedAt: 0,
  showCreatedAgo: true,
  calendarMode: 'auto',
  calendarFeed: { enabled: false, scope: 'events', url: null, allowWhenEncrypted: false },
  sorting: 'offline-first',
  calendarTarget: null,
  calendarAlertMin: 10,
  calendarShowBusy: true,
  reminders: { defaultBefore: 10, insistent: false, scope: 'all', hideOnLockScreen: false, loopingSound: false },
  digests: DEFAULT_DIGESTS,
  energyHours: DEFAULT_ENERGY_HOURS,
  contexts: [
    { name: 'Home', mutedProjects: ['Work'], mutedTags: ['work'] },
    { name: 'Work', mutedProjects: [], mutedTags: [] },
    { name: 'Out', mutedProjects: [], mutedTags: [] },
  ],
  categories: [...CATEGORIES],
  savedViews: [],
  activeContext: null,
  contextUntil: null,
  wifiContexts: {},
  zen: { mode: 'auto', threshold: 30 },
  rolloverTime: '21:00',
  dayTimes: DEFAULT_DAY_TIMES,
  keepMyOrder: false,
  incubatorDay: 0,
  incubatorTime: '10:00',
  trashDays: 30,
  importantIncludesUrgent: false,
  sortModes: {},
  tourDone: false,
  deviceId: '',
  autostart: true,
  rolloverMode: 'snowball',
  archiveDoneDays: 30,
  loadWebImages: false,
  strictPrivacy: false,
  winSpeech: 'auto',
  handyPath: '',
  quickDo: false,
  tshirtSizes: true,
  assistantAutoApply: true,
  assistantAccess: DEFAULT_ACCESS,
  voiceSort: 'long',
  layout: DEFAULT_LAYOUT,
  learnTimes: true,
  askTook: 'sometimes',
  putOffAfter: 3,
  timerRing: false,
  blockTimer: false,
  forgivingStreaks: true,
  eveningPlan: { on: true, time: '20:00' },
};

/** "Reset settings" says sync stays, so these do: which drive, how often, and Wi-Fi only. */
const KEPT_ON_RESET = ['deviceId', 'syncProvider', 'syncEvery', 'syncSendAfter', 'syncWifiOnly'] as const satisfies readonly (keyof AppSettings)[];
export function keptOnReset(saved: Partial<AppSettings> | undefined): Partial<AppSettings> {
  return Object.fromEntries(KEPT_ON_RESET.flatMap((k) => (saved?.[k] === undefined ? [] : [[k, saved[k]]])));
}

let current: AppSettings = DEFAULT_SETTINGS;
const listeners = new Set<(s: AppSettings) => void>();

export const settings = {
  get: () => current,
  async load(): Promise<AppSettings> {
    const saved = await localDb.kv.get<Partial<AppSettings>>('settings');
    current = {
      ...DEFAULT_SETTINGS,
      ...saved,
      categories: Array.isArray(saved?.categories) && saved.categories.length ? saved.categories : [...CATEGORIES],
      savedViews: Array.isArray(saved?.savedViews) ? saved.savedViews : [],
      ai: { ...DEFAULT_AI_SETTINGS, ...saved?.ai, custom: { ...DEFAULT_AI_SETTINGS.custom, ...saved?.ai?.custom } },
      wake: { ...DEFAULT_SETTINGS.wake, ...saved?.wake },
      hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...saved?.hotkeys },
      calendarFeed: { ...DEFAULT_SETTINGS.calendarFeed, ...saved?.calendarFeed },
      reminders: { ...DEFAULT_SETTINGS.reminders, ...saved?.reminders },
      zen: { ...DEFAULT_SETTINGS.zen, ...saved?.zen },
      energyHours: { ...DEFAULT_SETTINGS.energyHours, ...saved?.energyHours },
      dayTimes: { ...DEFAULT_DAY_TIMES, ...saved?.dayTimes },
      layout: cleanLayout(saved?.layout),
      assistantAccess: { ...DEFAULT_ACCESS, ...saved?.assistantAccess },
      eveningPlan: { ...DEFAULT_SETTINGS.eveningPlan, ...saved?.eveningPlan },
    };
    if (!current.deviceId) {
      current.deviceId = Math.random().toString(36).slice(2, 10);
      await localDb.kv.set('settings', current);
    }
    setDayTimes(current.dayTimes);
    listeners.forEach((l) => l(current));
    return current;
  },
  async update(patch: Partial<AppSettings>): Promise<void> {
    current = { ...current, ...patch };
    setDayTimes(current.dayTimes);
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

