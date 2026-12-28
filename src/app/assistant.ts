// S33 AIManagerService: hydrates context, calls the model, runs the returned mutations with undo.
// Also sorts voice notes (transcript → summary + proposed actions the user can apply).
//
// Private notes are never part of the context. Chats and voice notes stay on this device (local kv),
// they are not synced.
import { AiAuthError, AiNotConfiguredError, AiRateLimitError, chatJson, type ChatMessage } from '../ai/llm';
import { keyVault } from '../ai/keyVault';
import { PROVIDERS, detectProvider, isSafeBaseUrl, keyLooksValid, type ProviderId } from '../ai/providers';
import { platform } from '../adapters/platform';
import { localDb } from '../storage/db';
import type { LocalFile } from '../storage/repo';
import {
  CATEGORIES,
  SETTING_SPECS,
  addDays,
  assistantSystemPrompt,
  buildWorld,
  contextKey,
  contextsInUse,
  describeMutation,
  goalsFromFiles,
  honestReply,
  isAnswer,
  isLongDictation,
  MAX_SORT_CHARS,
  minimizeTasks,
  mutationSummary,
  needsTap,
  parseAssistantReply,
  projectsOf,
  settingsPatch,
  taskTemplates,
  timersOf,
  voiceSystemPrompt,
  type Chip,
  type MiniTask,
  type Mutation,
  type MutationOf,
  type PromptOptions,
  type Task,
  type World,
} from '../core';
import { ActionError, dayPlan, isFeatureAction, learnedFacts, runFeature, undoFeature, type Done, type Undo } from './assistantActions';
import { externalBusy, readBusy } from './calendarSync';
import { getRuntime, remoteFolders, switchCloud } from './runtime';
import { cleanPhrase, phraseProblem, settings, type AppSettings } from './settings';
import { showSnackbar } from './events';
import { habitsFromFiles, logsFromFiles, metasFromFiles, tasksFromFiles, type TaskService } from './taskService';
import { timers } from './timers';

export type ActionState = 'proposed' | 'applied' | 'undone' | 'failed' | 'skipped';
export interface Action {
  m: Mutation;
  label: string;
  state: ActionState;
  /** Absent once applied: this change can't be undone (a key removed, Sync now). */
  undo?: Undo;
  /** Why it couldn't be done, in plain words. */
  note?: string;
  /** What the app worked out: progress, time left, the day's plan. */
  answer?: string;
}

const here: PromptOptions['platform'] = platform === 'tauri' ? 'windows' : platform === 'capacitor' ? 'android' : 'web';

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** What was sent, when the bubble shows something shorter (quick actions). */
  prompt?: string;
  /** Raw JSON the model sent (kept so the next request shows it its own format). */
  raw?: string;
  actions?: Action[];
  dropped?: number;
  /** Said by the app under the reply when not everything went through. */
  note?: string;
  error?: boolean;
}

export interface VoiceNote {
  id: string;
  at: number;
  /** Dictated, or pasted by hand (a meeting transcript, notes, an email). */
  source?: 'voice' | 'paste';
  transcript: string;
  status: 'sorting' | 'ready' | 'failed';
  summary?: string;
  actions: Action[];
  /** What it wanted to do but can't, and why. */
  refused?: string[];
  error?: string;
}

const CHAT_KEY = 'assistantChat';
const VOICE_KEY = 'voiceNotes';
const MAX_TURNS = 40;
const SEND_TURNS = 12;

type L = () => void;
const ls = new Set<L>();
const emit = () => ls.forEach((l) => l());
let chat: ChatTurn[] = [];
let voice: VoiceNote[] = [];
let busy = false;
let loaded: Promise<void> | null = null;
let svc: TaskService | null = null;
let openVoice: ((id: string) => void) | null = null;

const uid = () => Math.random().toString(36).slice(2, 10);

function load() {
  if (!loaded)
    loaded = (async () => {
      chat = (await localDb.kv.get<ChatTurn[]>(CHAT_KEY)) ?? [];
      voice = (await localDb.kv.get<VoiceNote[]>(VOICE_KEY)) ?? [];
      emit();
    })();
  return loaded;
}
const saveChat = () => localDb.kv.set(CHAT_KEY, chat.slice(-MAX_TURNS));
const saveVoice = () => localDb.kv.set(VOICE_KEY, voice.slice(0, 30));

async function context(): Promise<{ files: LocalFile[]; tasks: Task[]; byId: Map<string, Task>; projects: string[] }> {
  const files = await localDb.files.all();
  const tasks = tasksFromFiles(files);
  return { files, tasks, byId: new Map(tasks.map((t) => [t.id, t])), projects: projectsOf(tasks, [...remoteFolders.get(), ...Object.keys(metasFromFiles(files))]) };
}

/** Place chips already on tasks ("Home", "Office"), by lower-case name. */
function savedPlaces(tasks: Task[]): Map<string, Chip> {
  const m = new Map<string, Chip>();
  for (const t of tasks) for (const c of t.chips ?? []) if (c.type === 'place' && c.name.trim() && !m.has(c.name.trim().toLowerCase())) m.set(c.name.trim().toLowerCase(), c);
  return m;
}

const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T) => Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** What the model may know about this device: default reminder, places, and (chat only) settings. Never keys. */
async function promptOptions(tasks: Task[], withApp: boolean): Promise<PromptOptions> {
  const s = settings.get();
  const categories = s.categories?.length ? s.categories : [...CATEGORIES];
  const o: PromptOptions = { defaultReminder: s.reminders.defaultBefore, platform: here, places: [...savedPlaces(tasks).values()].map((c) => c.name).slice(0, 30), categories };
  if (!withApp) return o;
  const rt = await withTimeout(getRuntime(), 2000, null);
  const connected = rt ? await withTimeout(rt.cloud.isConnected(), 2000, false) : false;
  const contextNames = [...s.contexts.map((c) => c.name)];
  for (const u of contextsInUse(tasks)) if (!contextNames.some((n) => contextKey(n) === u.name)) contextNames.push(u.name);
  return { ...o, settings: s, aiKeys: keyVault.configured(), contexts: contextNames, categories, sync: { provider: s.syncProvider, connected } };
}

/**
 * Everything the model gets for one request. Habits, goals, how you work and your calendar only go in when
 * Settings › Assistant allows it; private notes, task notes and keys never do.
 */
async function hydrate(c: Awaited<ReturnType<typeof context>>, chatting: boolean): Promise<{ options: PromptOptions; world: World; minis: MiniTask[]; habitOf: (ref: string) => string }> {
  const s = settings.get();
  const access = s.assistantAccess;
  const now = new Date();
  const { habits, logs } = habitsFromFiles(c.files);
  await timers.load().catch(() => {});
  const learned = access.history ? learnedFacts(c.files, c.tasks) : null;
  const [options, plan, busy] = await Promise.all([
    promptOptions(c.tasks, chatting),
    chatting ? withTimeout(dayPlan(c.files, { seen: access }).then((x) => x.plan), 4000, null) : null,
    chatting && access.calendar ? withTimeout(readBusy(now, addDays(now, 7)).then((b) => externalBusy(b, c.tasks)), 4000, []) : [],
  ]);
  const { lines, world } = buildWorld({ access, now, habits, logs, forgiving: s.forgivingStreaks, goals: goalsFromFiles(c.files), metas: metasFromFiles(c.files), projects: c.projects, templates: taskTemplates(c.files), timers: timersOf(c.tasks, timers.get()), plan, tasks: c.tasks, history: logsFromFiles(c.files), typical: learned?.typical, busy, ...(chatting ? { layout: s.layout } : {}) });
  return { options: { ...options, access, world: lines }, world, minis: minimizeTasks(c.tasks, now, learned ?? {}), habitOf: (ref) => habits.find((h) => h.id === ref)?.name ?? ref };
}

const openSettings = (section: string) => window.dispatchEvent(new CustomEvent('open-settings', { detail: section }));

/** Saves a key on this device and, like Settings › AI, uses it if nothing else is set up. */
async function saveKey(id: ProviderId, key: string): Promise<void> {
  await keyVault.set(id, key, settings.get().rememberKeys);
  const ai = settings.get().ai;
  const patch: Partial<typeof ai> = {};
  if (!ai.triageProvider || !keyVault.has(ai.triageProvider)) patch.triageProvider = id;
  if ((!ai.sttProvider || !keyVault.has(ai.sttProvider)) && PROVIDERS[id].sttModel) patch.sttProvider = id;
  if (Object.keys(patch).length) await settings.update({ ai: { ...ai, ...patch } });
}

/** The key is typed into a box on this device: it never passes through the model. */
async function askForKey(provider: string): Promise<void> {
  const id = provider as ProviderId;
  const info = PROVIDERS[id];
  if (!info) throw new ActionError('Unknown AI provider.');
  const ai = settings.get().ai;
  if (id === 'custom' && (!isSafeBaseUrl(ai.custom.baseUrl) || !ai.custom.model)) throw new ActionError('Set up the custom provider in Settings › Sorting & AI first.');
  const key = window.prompt(`Paste your ${info.label} key (${info.keyHint}).\nIt stays on this device and is never sent to the assistant.`)?.trim();
  if (!key) throw new ActionError('No key was entered.');
  if (!keyLooksValid(id, key)) throw new ActionError(`That doesn’t look like a ${info.label} key (${info.keyHint}).`);
  await saveKey(id, key);
}

/** Keys typed into the chat are saved on this device and replaced before anything is sent. */
async function keepKeysOut(text: string): Promise<string> {
  let out = text;
  for (const k of text.match(/\b(?:sk-ant-[\w-]{20,}|sk-or-(?:v1-)?[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,}|sk-[\w-]{20,})/g) ?? []) {
    const id = detectProvider(k) ?? (/deepseek/i.test(text) ? 'deepseek' : /open\s?ai|chat\s?gpt|\bgpt/i.test(text) ? 'openai' : null);
    if (id && keyLooksValid(id, k) && (await saveKey(id, k).then(() => true, () => false))) {
      out = out.replace(k, `[${PROVIDERS[id].label} key, saved on this device and hidden from you]`);
    } else {
      out = out.replace(k, '[an AI key, not sent]');
      showSnackbar({ key: 'key-in-chat', message: 'That looked like an AI key, so it wasn’t sent. Say which provider it’s for, or add it in Settings › Sorting & AI.' });
    }
  }
  return out;
}

/** Writes settings the way the Settings screen does (hotkeys and the sync drive need more than a save). */
async function writeSettings(patch: Record<string, unknown>): Promise<void> {
  const { syncProvider, ...rest } = patch;
  if ('hotkeys' in rest && platform === 'tauri') {
    const { invoke } = await import('@tauri-apps/api/core');
    try {
      await invoke('set_hotkeys', rest.hotkeys as Record<string, unknown>);
    } catch (e) {
      throw new ActionError(`Couldn’t register the hotkey: ${String(e)}`);
    }
  }
  if (Object.keys(rest).length) await settings.update(rest as Partial<AppSettings>);
  if (syncProvider !== undefined && syncProvider !== settings.get().syncProvider) {
    try {
      const rt = await getRuntime();
      await switchCloud(rt, syncProvider as AppSettings['syncProvider']);
      if (!(await rt.cloud.isConnected().catch(() => false))) showSnackbar({ key: 'sync-switch', message: `Now syncing with ${rt.cloud.name}. Sign in to start.`, action: { label: 'Sign in', run: () => openSettings('sync') } });
    } catch (e) {
      throw new ActionError(`Couldn’t switch sync: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

async function applySettings(asked: Record<string, unknown>, tasks: Task[] = []): Promise<Undo> {
  const s = settings.get();
  const changes = { ...asked };
  for (const [k, v] of Object.entries(changes)) {
    const spec = SETTING_SPECS[k];
    if (spec?.only && spec.only !== here) throw new ActionError(`“${spec.label}” is a ${spec.only === 'windows' ? 'Windows' : 'Android'} setting.`);
    if ((k === 'ai.triageProvider' || k === 'ai.sttProvider') && v !== null) {
      const id = v as ProviderId;
      if (!keyVault.has(id)) throw new ActionError(`There’s no ${PROVIDERS[id].label} key on this device yet.`);
      if (k === 'ai.sttProvider' && !(id === 'custom' ? s.ai.custom.sttModel : PROVIDERS[id].sttModel)) throw new ActionError(`${PROVIDERS[id].label} can’t turn speech into text.`);
    }
    if (k === 'activeContext' && v !== null) {
      const key = contextKey(String(v));
      const c = s.contexts.find((x) => contextKey(x.name) === key);
      const u = contextsInUse(tasks).find((x) => x.name === key);
      if (!c && !u) throw new ActionError(`There’s no context called “${String(v)}”.`);
      changes[k] = c ? c.name : u!.name;
    }
    if (k === 'wake.phrase') {
      const problem = phraseProblem(String(v));
      if (problem) throw new ActionError(problem);
      changes[k] = cleanPhrase(String(v));
    }
  }
  const cur = s as unknown as Record<string, unknown>;
  const patch = settingsPatch(cur, changes);
  if (changes.doneStay === 'keep' && s.doneStay !== 'keep') patch.doneClearedAt = Date.now();
  const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, cur[k]]));
  await writeSettings(patch);
  return { restore: [], settings: prev };
}

/** "here" = this device's location now; otherwise a place already saved on a task. */
async function resolvePlace(name: string | null, tasks: Task[]): Promise<Chip | null> {
  if (name === null) return null;
  if (name.trim().toLowerCase() !== 'here') {
    const hit = savedPlaces(tasks).get(name.trim().toLowerCase());
    if (!hit) throw new ActionError(`There’s no saved place called “${name}”. Open a task while you’re there and tap “Remind me when I’m here” once.`);
    return hit;
  }
  let pos: { lat: number; lng: number } | null = null;
  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    pos = await TriageNative.currentLocation().catch(() => null);
  } else if (typeof navigator !== 'undefined' && navigator.geolocation) {
    pos = await new Promise((res) => navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(null), { timeout: 15_000, maximumAge: 300_000 }));
  }
  if (!pos) throw new ActionError('Couldn’t get this device’s location. Check that location is on for Hacer.');
  return { type: 'place', name: 'Here', uri: `geo:${pos.lat.toFixed(5)},${pos.lng.toFixed(5)}?q=Here&r=150` };
}

/** Android needs "Allow all the time" to remind on arrival; say so once, like the task sheet does. */
async function checkBackgroundLocation(): Promise<void> {
  if (platform !== 'capacitor') return;
  const { TriageNative } = await import('../adapters/nativePlugin');
  const { granted } = await TriageNative.backgroundLocationStatus().catch(() => ({ granted: true }));
  if (!granted) showSnackbar({ key: 'bg-location', message: 'To remind you when you arrive, Android needs location “Allow all the time” for Hacer.', action: { label: 'Open settings', run: () => void TriageNative.openAppSettings() } });
}

export function errorText(e: unknown): string {
  if (e instanceof AiNotConfiguredError) return settings.get().strictPrivacy ? 'Strict privacy is on, so nothing is sent to an AI.' : 'Add an AI key in Settings → AI first.';
  if (e instanceof AiAuthError) return 'The AI provider rejected the key. Check it in Settings → AI.';
  if (e instanceof AiRateLimitError) return 'The AI provider is busy. Try again in a moment.';
  return 'Couldn’t reach the AI. Check your connection and try again.';
}

/** App changes: settings, contexts, categories, keys, sync. 'done' = made, but nothing to undo. */
async function applyApp(m: Mutation, s: TaskService, tasks: Task[]): Promise<Undo | 'done'> {
  switch (m.action) {
    case 'CREATE_CONTEXT': {
      const cur = settings.get();
      const key = contextKey(m.name);
      const prev = { contexts: cur.contexts };
      const existing = cur.contexts.find((c) => contextKey(c.name) === key);
      const next = existing
        ? cur.contexts.map((c) =>
            contextKey(c.name) === key
              ? {
                  ...c,
                  ...(m.kind ? { kind: m.kind } : {}),
                  ...(m.muted_projects ? { mutedProjects: m.muted_projects } : {}),
                  ...(m.muted_tags ? { mutedTags: m.muted_tags } : {}),
                }
              : c,
          )
        : [
            ...cur.contexts,
            {
              name: m.name,
              ...(m.kind ? { kind: m.kind } : { kind: 'list' as const }),
              mutedProjects: m.muted_projects ?? [],
              mutedTags: m.muted_tags ?? [],
            },
          ];
      await settings.update({ contexts: next });
      return { restore: [], settings: prev };
    }
    case 'REMOVE_CONTEXT': {
      const cur = settings.get();
      const key = contextKey(m.name);
      const hasSaved = cur.contexts.some((c) => contextKey(c.name) === key);
      const hasUsed = contextsInUse(tasks).some((u) => u.name === key);
      if (!hasSaved && !hasUsed) throw new ActionError(`There’s no @${key} context or list.`);
      const prev: Record<string, unknown> = { contexts: cur.contexts, activeContext: cur.activeContext, contextUntil: cur.contextUntil, wifiContexts: cur.wifiContexts };
      const nextContexts = cur.contexts.filter((c) => contextKey(c.name) !== key);
      const clearActive = cur.activeContext !== null && contextKey(cur.activeContext) === key;
      const nextWifi = Object.fromEntries(Object.entries(cur.wifiContexts).filter(([, v]) => contextKey(v) !== key));
      await settings.update({
        contexts: nextContexts,
        ...(clearActive ? { activeContext: null, contextUntil: null } : {}),
        wifiContexts: nextWifi,
      });
      const stripped = m.remove_from_tasks === false ? { restore: [], count: 0 } : await s.stripContextTag(m.name);
      return { restore: stripped.restore, settings: prev };
    }
    case 'CREATE_CATEGORY': {
      const cur = settings.get();
      const list = cur.categories?.length ? cur.categories : [...CATEGORIES];
      if (list.some((c) => c.toLowerCase() === m.name.toLowerCase())) return { restore: [], settings: { categories: list } };
      await settings.update({ categories: [...list, m.name] });
      return { restore: [], settings: { categories: list } };
    }
    case 'REMOVE_CATEGORY': {
      const cur = settings.get();
      const list = cur.categories?.length ? cur.categories : [...CATEGORIES];
      const hit = list.find((c) => c.toLowerCase() === m.name.toLowerCase());
      if (!hit) throw new ActionError(`There’s no category called “${m.name}”.`);
      if (list.length <= 1) throw new ActionError('You need at least one category.');
      const next = list.filter((c) => c.toLowerCase() !== m.name.toLowerCase());
      const fallback = next.find((c) => c === 'Admin') ?? next[0];
      await settings.update({ categories: next });
      const reassigned = await s.reassignCategory(hit, fallback);
      return { restore: reassigned.restore, settings: { categories: list } };
    }
    case 'UPDATE_SETTINGS':
      return applySettings(m.payload, tasks);
    case 'SET_AI_KEY':
      await askForKey(m.provider);
      return 'done';
    case 'REMOVE_AI_KEY': {
      const id = m.provider as ProviderId;
      if (!keyVault.has(id)) throw new ActionError(`There’s no ${PROVIDERS[id]?.label ?? m.provider} key on this device.`);
      await keyVault.remove(id);
      return 'done';
    }
    case 'SYNC_NOW': {
      try {
        const rt = await getRuntime();
        if (!(await rt.cloud.isConnected().catch(() => false))) throw new ActionError('Sync isn’t connected yet. Sign in from Settings › Sync & encryption.');
        await rt.mirror.sync();
      } catch (e) {
        throw e instanceof ActionError ? e : new ActionError(`Couldn’t sync: ${e instanceof Error ? e.message : String(e)}`);
      }
      return 'done';
    }
    case 'OPEN_SETTINGS':
      openSettings(m.section);
      return 'done';
    default:
      throw new ActionError('Not an app change.');
  }
}

/** Runs one change and records how to put things back exactly as they were. */
async function applyOne(s: TaskService, m: Mutation, byId: Map<string, Task>, tasks: Task[]): Promise<Done | null> {
  if (isFeatureAction(m)) return runFeature(s, m);
  switch (m.action) {
    case 'CREATE_TASK':
    case 'UPDATE_TASK':
    case 'APPEND_SUBTASKS':
    case 'COMPLETE_TASK':
    case 'DELETE_TASK': {
      const undo = await applyTask(s, m, byId, tasks);
      return undo && { undo };
    }
    default: {
      const undo = await applyApp(m, s, tasks);
      return undo === 'done' ? {} : { undo };
    }
  }
}

async function applyTask(s: TaskService, m: MutationOf<'CREATE_TASK' | 'UPDATE_TASK' | 'APPEND_SUBTASKS' | 'COMPLETE_TASK' | 'DELETE_TASK'>, byId: Map<string, Task>, tasks: Task[]): Promise<Undo | null> {
  const before = await s.livePaths();
  const target = m.action === 'CREATE_TASK' ? null : byId.get(m.target_id);
  if (m.action !== 'CREATE_TASK' && !target) return null;
  const fresh = target ? await s.byId(target.id) : null;
  if (target && !fresh) return null;
  if (m.action === 'DELETE_TASK') {
    const bin = await s.removeToBin(fresh!.path, false, `Moved to the bin: ${fresh!.title}`);
    return bin ? { restore: [], bin } : null;
  }
  // A place is looked up before anything is written, so a failure changes nothing.
  const placeAsked = m.action === 'CREATE_TASK' || m.action === 'UPDATE_TASK' ? m.payload.remind_at_place : undefined;
  const place = placeAsked !== undefined ? await resolvePlace(placeAsked, tasks) : undefined;
  const old = fresh ? { path: fresh.path, content: await s.readRaw(fresh.path) } : null;
  let ok: Task | null = null;
  switch (m.action) {
    case 'CREATE_TASK':
      ok = await s.createStructured(m.payload, 'assistant');
      break;
    case 'UPDATE_TASK':
      ok = await s.patchFromFields(fresh!.path, m.payload);
      break;
    case 'APPEND_SUBTASKS':
      ok = await s.appendSteps(fresh!.path, m.payload);
      break;
    case 'COMPLETE_TASK': {
      // A task that waits for another one can't be completed: report it as not done.
      const r = await s.setStatus(fresh!.path, 'done', false);
      ok = r?.status === 'done' ? r : null;
      break;
    }
  }
  if (!ok) return null;
  const extra: Pick<Undo, 'calendarAdded' | 'calendarRemoved'> = {};
  if (m.action === 'CREATE_TASK' || m.action === 'UPDATE_TASK') {
    if (place !== undefined) {
      ok = (await s.setPlace(ok.path, place)) ?? ok;
      if (place) void checkBackgroundLocation();
    }
    if (m.payload.in_calendar === true && !ok.calendar_event) {
      await s.addToCalendar(ok.path);
      const now = await s.byId(ok.id);
      if (now?.calendar_event) extra.calendarAdded = now.path;
    } else if (m.payload.in_calendar === false && (ok.calendar_event || ok.tags.includes('event'))) {
      if (ok.calendar_event) extra.calendarRemoved = ok.path;
      await s.removeFromCalendar(ok.path);
    }
  }
  const after = await s.livePaths();
  const restore: Undo['restore'] = [];
  // New files (the created task, a repeating task's next copy, a moved file's new name) go away…
  for (const p of after) if (!before.has(p) && !/^\/_history\//i.test(p)) restore.push({ path: p, content: null });
  // …and the original comes back as it was.
  if (old) restore.push({ path: old.path, content: old.content });
  return { restore, ...extra };
}

export async function undoAction(a: Action): Promise<boolean> {
  if (!svc || !a.undo) return false;
  const u = a.undo;
  if (u.bin) {
    if ((await svc.readRaw(u.bin)) !== null) await svc.restore(u.bin);
    return true;
  }
  if (u.settings) await writeSettings(u.settings);
  await undoFeature(svc, u);
  // An event this change added comes out of the calendar while the task still points at it.
  if (u.calendarAdded) await svc.dropCalendarEvent(u.calendarAdded);
  for (const r of u.restore) await svc.writeRaw(r.path, r.content);
  if (u.calendarRemoved) {
    await svc.update(u.calendarRemoved, { calendar_event: null }, { skipTodayCheck: true, history: false });
    await svc.addToCalendar(u.calendarRemoved);
  }
  return true;
}

/** Actions being applied or undone right now: a double tap on Apply must not make the change twice. */
const running = new WeakSet<Action>();
/** Voice notes being sorted, or added as one task, right now. */
const sorting = new Set<string>();
const addingAsTask = new Set<string>();

/** Claims the actions that nothing else is applying or undoing (synchronously, before any await). */
function claim(actions: Action[]): Action[] {
  const mine = actions.filter((a) => a && !running.has(a));
  mine.forEach((a) => running.add(a));
  return mine;
}

async function runActions(actions: Action[]): Promise<void> {
  if (!svc) return;
  const mine = claim(actions.filter((a) => a?.state !== 'applied'));
  try {
    const { byId, tasks } = await context();
    for (const a of mine) {
      if (a.state === 'applied') continue;
      a.note = undefined;
      delete a.answer;
      const r = await applyOne(svc, a.m, byId, tasks).catch((e) => {
        if (e instanceof ActionError) a.note = e.message;
        else console.error('assistant action', a.m.action, e);
        return null;
      });
      a.state = r ? 'applied' : 'failed';
      if (r?.undo) a.undo = r.undo;
      else delete a.undo;
      if (r?.answer) a.answer = r.answer;
    }
  } finally {
    mine.forEach((a) => running.delete(a));
  }
}

export const assistant = {
  attach(service: TaskService, onVoiceReady: (id: string) => void) {
    svc = service;
    openVoice = onVoiceReady;
    void load();
  },
  subscribe(l: L): () => void {
    void load();
    ls.add(l);
    return () => void ls.delete(l);
  },
  chat: () => chat,
  voice: () => voice,
  busy: () => busy,

  async send(text: string, label?: string): Promise<void> {
    await load();
    if (busy || !text.trim()) return;
    busy = true;
    // A key typed into the chat is saved here and never sent to the model or kept in the chat.
    const said = label ? text.trim() : await keepKeysOut(text.trim());
    const user: ChatTurn = { id: uid(), role: 'user', text: label ?? said, ...(label ? { prompt: said } : {}) };
    chat = [...chat, user];
    emit();
    try {
      const c = await context();
      const { byId, projects } = c;
      const history: ChatMessage[] = chat.slice(-SEND_TURNS).filter((t) => !t.error).map((t) => ({ role: t.role, content: t.role === 'assistant' ? (t.raw ?? JSON.stringify({ chat_reply: t.text, mutations: [] })) : (t.prompt ?? t.text) }));
      while (history[0]?.role === 'assistant') history.shift();
      const { options, world, minis, habitOf } = await hydrate(c, true);
      let reply = null;
      let raw = '';
      for (let i = 0; i < 2 && !reply; i++) {
        raw = await chatJson(assistantSystemPrompt(minis, projects, new Date(), options), history, settings.get().ai);
        reply = parseAssistantReply(raw, new Set(byId.keys()), options.categories, new Date(), world);
      }
      if (!reply) throw new Error('unreadable reply');
      const titleOf = (id: string) => `“${byId.get(id)?.title ?? 'a task'}”`;
      const actions: Action[] = reply.mutations.map((m) => ({ m, label: describeMutation(m, titleOf, habitOf), state: 'proposed' }));
      // Auto-apply skips what can't be undone (removing a key): that waits for a tap. Looking something up never does.
      const auto = settings.get().assistantAutoApply;
      await runActions(actions.filter((a) => isAnswer(a.m) || (auto && !needsTap(a.m))));
      // The model wrote its reply before any of this ran, so what the user reads is checked against what happened.
      const count = (state: ActionState) => actions.filter((a) => a.state === state).length;
      const shown = honestReply(reply.chat_reply || mutationSummary(reply.mutations), { ok: count('applied'), waiting: count('proposed'), failed: actions.filter((a) => a.state === 'failed').map((a) => a.note ?? `Couldn’t do this: ${a.label}.`), refused: reply.refused });
      // Next time it also sees which of its changes went through.
      const results = actions.map((a) => (a.state === 'failed' ? `failed: ${a.note ?? 'unknown'}` : a.state === 'proposed' ? 'waiting for the user to tap Apply' : 'done'));
      const turn: ChatTurn = { id: uid(), role: 'assistant', text: shown.text, ...(shown.note ? { note: shown.note } : {}), raw: JSON.stringify({ chat_reply: reply.chat_reply, mutations: reply.mutations, ...(results.length ? { results } : {}), ...(reply.refused.length ? { refused: reply.refused } : {}) }), actions, dropped: reply.dropped };
      chat = [...chat, turn];
    } catch (e) {
      chat = [...chat, { id: uid(), role: 'assistant', text: e instanceof Error && e.message === 'unreadable reply' ? 'The AI sent something I couldn’t read. Try asking again.' : errorText(e), error: true }];
    } finally {
      busy = false;
      await saveChat();
      emit();
    }
  },

  async apply(turnOrNote: string, index: number | 'all'): Promise<void> {
    const actions = chat.find((t) => t.id === turnOrNote)?.actions ?? voice.find((v) => v.id === turnOrNote)?.actions;
    if (!actions) return;
    await runActions(index === 'all' ? actions.filter((a) => a.state === 'proposed' || a.state === 'undone' || a.state === 'failed') : [actions[index]]);
    await Promise.all([saveChat(), saveVoice()]);
    emit();
  },

  async undo(turnOrNote: string, index: number | 'all'): Promise<void> {
    const actions = chat.find((t) => t.id === turnOrNote)?.actions ?? voice.find((v) => v.id === turnOrNote)?.actions;
    if (!actions) return;
    // Newest first, so a later change to the same task is undone before an earlier one.
    const list = claim((index === 'all' ? actions : [actions[index]]).filter((a) => a?.state === 'applied').reverse());
    try {
      for (const a of list) if (a.state === 'applied' && (await undoAction(a).catch(() => false))) a.state = 'undone';
    } finally {
      list.forEach((a) => running.delete(a));
    }
    await Promise.all([saveChat(), saveVoice()]);
    emit();
  },

  async skip(noteId: string, index: number): Promise<void> {
    const a = voice.find((v) => v.id === noteId)?.actions[index];
    if (a && a.state === 'proposed') a.state = 'skipped';
    await saveVoice();
    emit();
  },

  async clearChat(): Promise<void> {
    chat = [];
    await saveChat();
    emit();
  },

  // ---------- voice notes ----------

  /** Keeps the transcript and asks the AI to sort it. The note opens for review when it's ready. */
  async addVoice(transcript: string, open = true, source: 'voice' | 'paste' = 'voice'): Promise<string> {
    await load();
    const note: VoiceNote = { id: uid(), at: Date.now(), source, transcript: transcript.trim(), status: 'sorting', actions: [] };
    voice = [note, ...voice];
    await saveVoice();
    emit();
    if (open) openVoice?.(note.id);
    void this.sortVoice(note.id);
    return note.id;
  },

  async sortVoice(id: string, transcript?: string): Promise<void> {
    const note = voice.find((v) => v.id === id);
    // One sort per note at a time: two replies would both add their changes.
    if (!note || sorting.has(id)) return;
    sorting.add(id);
    try {
      if (transcript !== undefined) note.transcript = transcript.trim();
      note.status = 'sorting';
      note.error = undefined;
      note.actions = note.actions.filter((a) => a.state === 'applied');
      emit();
      try {
        const c = await context();
        const { byId, projects } = c;
        const { options: voiceOpts, world, minis, habitOf } = await hydrate(c, false);
        let reply = null;
        for (let i = 0; i < 2 && !reply; i++) {
          const text = note.transcript.length > MAX_SORT_CHARS ? `${note.transcript.slice(0, MAX_SORT_CHARS)}\n[…cut: the text was too long]` : note.transcript;
          const raw = await chatJson(voiceSystemPrompt(minis, projects, new Date(), note.source ?? 'voice', voiceOpts), [{ role: 'user', content: text }], settings.get().ai, 3000);
          reply = parseAssistantReply(raw, new Set(byId.keys()), voiceOpts.categories, new Date(), world);
        }
        if (!reply) throw new Error('unreadable reply');
        const titleOf = (tid: string) => `“${byId.get(tid)?.title ?? 'a task'}”`;
        note.summary = reply.summary ?? reply.chat_reply;
        note.refused = reply.refused;
        note.actions = [...note.actions, ...reply.mutations.map((m) => ({ m, label: describeMutation(m, titleOf, habitOf), state: 'proposed' as const }))];
        note.status = 'ready';
      } catch (e) {
        note.status = 'failed';
        note.error = e instanceof Error && e.message === 'unreadable reply' ? 'The AI sent something I couldn’t read.' : errorText(e);
      }
      await saveVoice();
      emit();
      if (note.status === 'ready' && !openVoice) showSnackbar({ key: `vn-${note.id}`, message: `Voice note sorted: ${mutationSummary(note.actions.map((a) => a.m)).toLowerCase()}` });
    } finally {
      sorting.delete(id);
    }
  },

  /** Fallback: the whole transcript as one quick-add task (once, however often it's tapped). */
  async addAsTask(id: string): Promise<void> {
    const note = voice.find((v) => v.id === id);
    if (!note || !svc || addingAsTask.has(id)) return;
    addingAsTask.add(id);
    try {
      await svc.capture(note.transcript.replace(/\s+/g, ' ').slice(0, 300), note.source === 'paste' ? 'share' : 'voice');
    } finally {
      addingAsTask.delete(id);
    }
  },

  async removeVoice(id: string): Promise<void> {
    voice = voice.filter((v) => v.id !== id);
    await saveVoice();
    emit();
  },

  /** Reset this device. */
  async forget(): Promise<void> {
    chat = [];
    voice = [];
    await Promise.all([localDb.kv.set(CHAT_KEY, []), localDb.kv.set(VOICE_KEY, [])]);
    emit();
  },
};

/** Voice: long dictation (or every recording, by setting) goes to AI sorting instead of one quick add. */
export function shouldSortVoice(svc: TaskService, text: string): boolean {
  const mode = settings.get().voiceSort;
  return mode !== 'off' && svc.hasAi() && (mode === 'always' || isLongDictation(text));
}
