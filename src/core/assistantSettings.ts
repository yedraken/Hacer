import { DAY_PARTS, PART_LABEL } from './dayparts';
// S33 assistant: the app settings it may read and change, with the values each one accepts.
// Pure data and checks; app/assistant.ts applies them (and undoes them) through settings.update.
// Keys are paths into AppSettings ("reminders.defaultBefore"); tests check they all exist.
// Never here: AI keys (secrets), the device id, sign-in tokens, encryption passphrases, and what the assistant
// itself is allowed to see (NOT_FOR_ASSISTANT says why for each setting that's left out).

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

type Check = (v: unknown) => unknown;
/** A check returns the cleaned value, or NOPE when the value isn't allowed. */
export const NOPE = Symbol('nope');

const bool: Check = (v) => (typeof v === 'boolean' ? v : v === 'on' ? true : v === 'off' ? false : NOPE);
const oneOf =
  (...xs: (string | number)[]): Check =>
  (v) => {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : v;
    const hit = xs.find((x) => x === s || (typeof x === 'number' && typeof s === 'string' && s !== '' && Number(s) === x));
    return hit === undefined ? NOPE : hit;
  };
const time: Check = (v) => (typeof v === 'string' && TIME.test(v.trim()) ? v.trim() : NOPE);
const int =
  (lo: number, hi: number, nullable = false): Check =>
  (v) => {
    if (v === null || v === 'off') return nullable ? null : NOPE;
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
    return Number.isInteger(n) && n >= lo && n <= hi ? n : NOPE;
  };
const text =
  (max: number, nullable = false): Check =>
  (v) => (v === null ? (nullable ? null : NOPE) : typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim().replace(/\s+/g, ' ') : NOPE);
const days: Check = (v) => {
  if (!Array.isArray(v) || !v.length) return NOPE;
  const out = [...new Set(v.map((d) => (typeof d === 'number' ? d : ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(String(d).slice(0, 3).toLowerCase()))))];
  return out.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) ? out.sort() : NOPE;
};

export const AI_PROVIDERS: Record<string, string> = { groq: 'Groq', deepseek: 'DeepSeek', openai: 'OpenAI', openrouter: 'OpenRouter', mistral: 'Mistral', anthropic: 'Anthropic', custom: 'Custom provider' };
const provider: Check = (v) => (v === null ? null : typeof v === 'string' && v.trim().toLowerCase() in AI_PROVIDERS ? v.trim().toLowerCase() : NOPE);
const model: Check = (v) => (typeof v === 'string' && /^[\w.:/@-]{1,100}$/.test(v.trim()) ? v.trim() : NOPE);
const hotkey: Check = (v) => (typeof v === 'string' && /^((ctrl|control|alt|shift|super|cmd|command|cmdorctrl)\+)+[a-z0-9]+$/i.test(v.trim().replace(/\s+/g, '')) ? v.trim().replace(/\s+/g, '') : NOPE);

export type SettingPlatform = 'windows' | 'android';
export interface SettingSpec {
  label: string;
  /** Allowed values, as shown to the model. */
  values: string;
  check: Check;
  /** Only does something on this platform. */
  only?: SettingPlatform;
}

const S = (label: string, values: string, check: Check, only?: SettingPlatform): SettingSpec => ({ label, values, check, ...(only ? { only } : {}) });

export const DIGEST_IDS = ['morning', 'midday', 'evening', 'weekly'];

export const SETTING_SPECS: Record<string, SettingSpec> = {
  theme: S('Theme', 'auto|light|night', oneOf('auto', 'light', 'night')),
  paper: S('Paper', 'ruled|dotted|plain', oneOf('ruled', 'dotted', 'plain')),
  showCreatedAgo: S('Show how long ago tasks were added', 'true|false', bool),
  tshirtSizes: S('XS–XL sizes beside minutes', 'true|false', bool),
  focusLimit: S('Today’s focus limit', '1|3|5|10', oneOf(1, 3, 5, 10)),
  doneStay: S('Done tasks', 'hide|day|keep (hide at once, keep until tomorrow, keep until cleared)', oneOf('hide', 'day', 'keep')),
  keepMyOrder: S('Keep my Today order the next day', 'true|false', bool),
  importantIncludesUrgent: S('Important also shows urgency 4–5', 'true|false', bool),
  ...Object.fromEntries(DAY_PARTS.map((p) => [`dayTimes.${p}`, S(`Your day: ${PART_LABEL[p]}`, 'HH:MM', time)])),
  'eveningPlan.on': S('Evening plan card on Today', 'true|false', bool),
  'eveningPlan.time': S('Evening plan time', 'HH:MM', time),
  learnTimes: S('Learn how long tasks take', 'true|false', bool),
  askTook: S('Ask how long a finished task took', 'sometimes|always|off', oneOf('sometimes', 'always', 'off')),
  putOffAfter: S('Speak up about tasks put off this many times (0 = never)', '0|2|3|5', oneOf(0, 2, 3, 5)),
  timerRing: S('A timer that goes off keeps ringing until I answer', 'true|false', bool),
  blockTimer: S('New calendar blocks start their timer by themselves', 'true|false', bool),
  forgivingStreaks: S('Habit streaks let one missed day go', 'true|false', bool),
  rolloverTime: S('Evening roll-over time', 'HH:MM', time),
  rolloverMode: S('Unfinished tasks', 'snowball|morning|clean', oneOf('snowball', 'morning', 'clean')),
  incubatorDay: S('Someday ideas day', '0-6 (0 = Sunday)', int(0, 6)),
  incubatorTime: S('Someday ideas time', 'HH:MM', time),
  archiveDoneDays: S('Archive done tasks after', '0|7|30|90 days (0 = never)', oneOf(0, 7, 30, 90)),
  trashDays: S('Empty the bin after', '7|30|90|0 days (0 = never)', oneOf(7, 30, 90, 0)),
  quickDo: S('2-minute rule prompt', 'true|false', bool),
  pomodoro: S('Pomodoro timer', 'true|false', bool),
  'zen.mode': S('Zen mode', 'auto|ask|off', oneOf('auto', 'ask', 'off')),
  'zen.threshold': S('Zen mode after this many tasks', '5-200', int(5, 200)),
  activeContext: S('Current context', 'a context name, or null', text(40, true)),
  'reminders.defaultBefore': S('Default reminder (minutes before a timed task)', '0-1440, or null for none', int(0, 1440, true)),
  'reminders.insistent': S('Reminders keep buzzing until I act', 'true|false', bool),
  'reminders.scope': S('Which tasks remind on this device', 'all|mine|off', oneOf('all', 'mine', 'off')),
  'reminders.hideOnLockScreen': S('Hide reminder text on the lock screen', 'true|false', bool),
  'reminders.loopingSound': S('Reminder sound repeats', 'true|false', bool),
  calendarMode: S('When a capture looks like an event', 'ask|auto|off', oneOf('ask', 'auto', 'off')),
  calendarAlertMin: S('Calendar event alert (minutes before)', '0-1440, or null for none', int(0, 1440, true)),
  calendarShowBusy: S('Show my calendar’s events', 'true|false', bool),
  sorting: S('Sorting', 'offline-only|offline-first|ai-first', oneOf('offline-only', 'offline-first', 'ai-first')),
  strictPrivacy: S('Strict privacy (nothing goes to an AI, including this assistant)', 'true|false', bool),
  loadWebImages: S('Load web images in notes', 'true|false', bool),
  assistantAutoApply: S('Assistant changes apply straight away', 'true|false', bool),
  voiceSort: S('Sort voice notes with AI', 'long|always|off', oneOf('long', 'always', 'off')),
  'ai.triageProvider': S('AI provider', `${Object.keys(AI_PROVIDERS).join('|')} (needs a key on this device), or null`, provider),
  'ai.sttProvider': S('Speech-to-text provider', `${Object.keys(AI_PROVIDERS).join('|')} (needs a key), or null`, provider),
  ...Object.fromEntries(Object.entries(AI_PROVIDERS).filter(([id]) => id !== 'custom').map(([id, label]) => [`ai.models.${id}`, S(`${label} model`, 'a model id', model)])),
  syncProvider: S('Sync with', 'dropbox|gdrive|github|file', oneOf('dropbox', 'gdrive', 'github', 'file')),
  syncEvery: S('Check for changes', '0|60|300|900|3600|-1 seconds (0 = as fast as possible, -1 = only on Sync now)', oneOf(0, 60, 300, 900, 3600, -1)),
  syncSendAfter: S('Send my changes', '3|30|300 seconds after I stop editing, or -1 = only when I leave the app', oneOf(3, 30, 300, -1)),
  syncWifiOnly: S('Sync on Wi-Fi only', 'true|false', bool, 'android'),
  ...Object.fromEntries(
    DIGEST_IDS.flatMap((id) => [
      [`digests.${id}.enabled`, S(`${id[0].toUpperCase()}${id.slice(1)} digest`, 'true|false', bool)],
      [`digests.${id}.time`, S(`${id[0].toUpperCase()}${id.slice(1)} digest time`, 'HH:MM', time)],
      [`digests.${id}.days`, S(`${id[0].toUpperCase()}${id.slice(1)} digest days`, '[0-6] (0 = Sunday)', days)],
    ]),
  ),
  'wake.enabled': S('Catchphrase', 'true|false', bool),
  'wake.phrase': S('Catchphrase words', '2-4 words', text(40)),
  'wake.background': S('Listen for the catchphrase in the background', 'true|false', bool),
  quickCaptureNotification: S('Quick-capture notification', 'true|false', bool, 'android'),
  autostart: S('Start with Windows (in the tray)', 'true|false', bool, 'windows'),
  winSpeech: S('Speech engine', 'auto|handy|builtin', oneOf('auto', 'handy', 'builtin'), 'windows'),
  'hotkeys.quickAdd': S('Quick add hotkey', 'like Ctrl+Shift+Space', hotkey, 'windows'),
  'hotkeys.voice': S('Voice hotkey', 'like Ctrl+Shift+V', hotkey, 'windows'),
};

/** Settings it can't change, and why. A new setting has to go here or in SETTING_SPECS (a test checks). */
export const NOT_FOR_ASSISTANT: Record<string, string> = {
  assistantAccess: 'only you decide what it can see',
  deviceId: 'not a choice',
  rememberKeys: 'about your AI keys',
  'ai.custom': 'a web address your key is sent to',
  layout: 'has its own actions (UPDATE_LAYOUT)',
  categories: 'has its own actions (CREATE_CATEGORY)',
  contexts: 'has its own actions (CREATE_CONTEXT)',
  savedViews: 'made in search',
  calendarFeed: 'makes a public link',
  calendarTarget: 'picked from your calendars',
  energyHours: 'set on a chart',
  wifiContexts: 'needs the Wi-Fi you’re on',
  handyPath: 'a file on this computer',
  contextUntil: 'kept by the app',
  doneClearedAt: 'kept by the app',
  sortModes: 'kept by the app',
  tourDone: 'kept by the app',
};

export const SETTINGS_SECTIONS: Record<string, string> = {
  customise: 'Make it yours',
  appearance: 'Appearance',
  ai: 'Sorting & AI',
  calendar: 'Calendar',
  today: 'Today & digest',
  habits: 'Habits',
  flow: 'Rollover, statuses & privacy',
  assistant: 'Assistant & private notes',
  reminders: 'Reminders',
  contexts: 'Categories, contexts & Zen',
  voice: 'Voice',
  sync: 'Sync & encryption',
  device: 'This device',
  history: 'Undo history',
  data: 'Import, export & reset',
  help: 'Help & setups',
};

/** Keeps the allowed, valid changes. */
export function checkSettings(p: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p).slice(0, 30)) {
    const spec = SETTING_SPECS[k];
    if (!spec) continue;
    const val = spec.check(v);
    if (val !== NOPE) out[k] = val;
  }
  return out;
}

/** Reads "reminders.defaultBefore" or "digests.morning.time" (arrays are found by id). */
export function readSetting(o: unknown, key: string): unknown {
  let cur: unknown = o;
  for (const part of key.split('.')) {
    if (Array.isArray(cur)) cur = cur.find((x) => (x as { id?: string })?.id === part);
    else cur = cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[part] : undefined;
  }
  return cur;
}

/**
 * The top-level settings to save for these changes, each a copy with the change made
 * (nested objects and digest-by-id arrays are copied, never mutated).
 */
export function settingsPatch(current: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changes)) {
    const parts = key.split('.');
    const top = parts[0];
    if (parts.length === 1) {
      patch[top] = value;
      continue;
    }
    const set = (node: unknown, rest: string[]): unknown => {
      if (!rest.length) return value;
      const [head, ...tail] = rest;
      if (Array.isArray(node)) return node.map((x) => ((x as { id?: string })?.id === head ? set(x, tail) : x));
      const obj = node && typeof node === 'object' ? (node as Record<string, unknown>) : {};
      return { ...obj, [head]: set(obj[head], tail) };
    };
    patch[top] = set(top in patch ? patch[top] : current[top], parts.slice(1));
  }
  return patch;
}

const show = (v: unknown): string => (v === true ? 'on' : v === false ? 'off' : v === null ? 'none' : Array.isArray(v) ? v.join(', ') : String(v));

/** "Theme: night, Default reminder (minutes before a timed task): 15" */
export function describeSettings(changes: Record<string, unknown>): string {
  return Object.entries(changes)
    .map(([k, v]) => `${SETTING_SPECS[k]?.label.replace(/\s*\(.*\)$/, '') ?? k}: ${show(v)}`)
    .join(', ');
}

/** One line per setting for the prompt: "theme = auto (auto|light|night)". */
export function settingsForPrompt(current: unknown, here: SettingPlatform | 'web'): string {
  return Object.entries(SETTING_SPECS)
    .filter(([, s]) => !s.only || s.only === here)
    .map(([k, s]) => `${k} = ${JSON.stringify(readSetting(current, k) ?? null)} (${s.values})`)
    .join('\n');
}
