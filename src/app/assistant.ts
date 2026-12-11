// S33 AIManagerService: hydrates context, calls the model, runs the returned mutations with undo.
// Also sorts voice notes (transcript → summary + proposed actions the user can apply).
//
// Private notes are never part of the context. Chats and voice notes stay on this device (local kv),
// they are not synced.
import { AiAuthError, AiNotConfiguredError, AiRateLimitError, chatJson, type ChatMessage } from '../ai/llm';
import { localDb } from '../storage/db';
import {
  assistantSystemPrompt,
  describeMutation,
  isLongDictation,
  MAX_SORT_CHARS,
  minimizeTasks,
  mutationSummary,
  parseAssistantReply,
  projectsOf,
  voiceSystemPrompt,
  type Mutation,
  type PromptOptions,
  type Task,
} from '../core';
import { remoteFolders } from './runtime';
import { settings } from './settings';
import { showSnackbar } from './events';
import { tasksFromFiles, type TaskService } from './taskService';

export interface Undo {
  restore: { path: string; content: string | null }[];
}

export type ActionState = 'proposed' | 'applied' | 'undone' | 'failed' | 'skipped';
export interface Action {
  m: Mutation;
  label: string;
  state: ActionState;
  undo?: Undo;
}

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

async function context(): Promise<{ tasks: Task[]; byId: Map<string, Task>; projects: string[] }> {
  const tasks = tasksFromFiles(await localDb.files.all());
  return { tasks, byId: new Map(tasks.map((t) => [t.id, t])), projects: projectsOf(tasks, remoteFolders.get()) };
}

/** What the model needs to know about this device's settings to set reminders sensibly. */
const promptOptions = (): PromptOptions => ({ defaultReminder: settings.get().reminders.defaultBefore });

export function errorText(e: unknown): string {
  if (e instanceof AiNotConfiguredError) return settings.get().strictPrivacy ? 'Strict privacy is on, so nothing is sent to an AI.' : 'Add an AI key in Settings → AI first.';
  if (e instanceof AiAuthError) return 'The AI provider rejected the key. Check it in Settings → AI.';
  if (e instanceof AiRateLimitError) return 'The AI provider is busy. Try again in a moment.';
  return 'Couldn’t reach the AI. Check your connection and try again.';
}

/** Runs one change and records how to put things back exactly as they were. */
async function applyOne(s: TaskService, m: Mutation, byId: Map<string, Task>): Promise<Undo | null> {
  const before = await s.livePaths();
  const target = m.action === 'CREATE_TASK' ? null : byId.get(m.target_id);
  if (m.action !== 'CREATE_TASK' && !target) return null;
  const fresh = target ? await s.byId(target.id) : null;
  if (target && !fresh) return null;
  const old = fresh ? { path: fresh.path, content: await s.readRaw(fresh.path) } : null;
  let ok: unknown;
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
  const after = await s.livePaths();
  const restore: Undo['restore'] = [];
  // New files (the created task, a repeating task's next copy, a moved file's new name) go away…
  for (const p of after) if (!before.has(p) && !/^\/_history\//i.test(p)) restore.push({ path: p, content: null });
  // …and the original comes back as it was.
  if (old) restore.push({ path: old.path, content: old.content });
  return { restore };
}

export async function undoAction(a: Action): Promise<boolean> {
  if (!svc || !a.undo) return false;
  for (const r of a.undo.restore) await svc.writeRaw(r.path, r.content);
  return true;
}

async function runActions(actions: Action[]): Promise<void> {
  if (!svc) return;
  const { byId } = await context();
  for (const a of actions) {
    if (a.state === 'applied') continue;
    const undo = await applyOne(svc, a.m, byId).catch(() => null);
    a.state = undo ? 'applied' : 'failed';
    if (undo) a.undo = undo;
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
    const user: ChatTurn = { id: uid(), role: 'user', text: label ?? text.trim(), ...(label ? { prompt: text.trim() } : {}) };
    chat = [...chat, user];
    busy = true;
    emit();
    try {
      const { tasks, byId, projects } = await context();
      const history: ChatMessage[] = chat.slice(-SEND_TURNS).filter((t) => !t.error).map((t) => ({ role: t.role, content: t.role === 'assistant' ? (t.raw ?? JSON.stringify({ chat_reply: t.text, mutations: [] })) : (t.prompt ?? t.text) }));
      while (history[0]?.role === 'assistant') history.shift();
      let reply = null;
      let raw = '';
      for (let i = 0; i < 2 && !reply; i++) {
        raw = await chatJson(assistantSystemPrompt(minimizeTasks(tasks), projects, new Date(), promptOptions()), history, settings.get().ai);
        reply = parseAssistantReply(raw, new Set(byId.keys()));
      }
      if (!reply) throw new Error('unreadable reply');
      const titleOf = (id: string) => `“${byId.get(id)?.title ?? 'a task'}”`;
      const actions: Action[] = reply.mutations.map((m) => ({ m, label: describeMutation(m, titleOf), state: 'proposed' }));
      const turn: ChatTurn = { id: uid(), role: 'assistant', text: reply.chat_reply || mutationSummary(reply.mutations), raw: JSON.stringify({ chat_reply: reply.chat_reply, mutations: reply.mutations }), actions, dropped: reply.dropped };
      if (settings.get().assistantAutoApply) await runActions(actions);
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
    const list = (index === 'all' ? actions : [actions[index]]).filter((a) => a.state === 'applied').reverse();
    for (const a of list) if (await undoAction(a)) a.state = 'undone';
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
    if (!note) return;
    if (transcript !== undefined) note.transcript = transcript.trim();
    note.status = 'sorting';
    note.error = undefined;
    note.actions = note.actions.filter((a) => a.state === 'applied');
    emit();
    try {
      const { tasks, byId, projects } = await context();
      let reply = null;
      for (let i = 0; i < 2 && !reply; i++) {
        const text = note.transcript.length > MAX_SORT_CHARS ? `${note.transcript.slice(0, MAX_SORT_CHARS)}\n[…cut: the text was too long]` : note.transcript;
        const raw = await chatJson(voiceSystemPrompt(minimizeTasks(tasks), projects, new Date(), note.source ?? 'voice', promptOptions()), [{ role: 'user', content: text }], settings.get().ai, 3000);
        reply = parseAssistantReply(raw, new Set(byId.keys()));
      }
      if (!reply) throw new Error('unreadable reply');
      const titleOf = (tid: string) => `“${byId.get(tid)?.title ?? 'a task'}”`;
      note.summary = reply.summary ?? reply.chat_reply;
      note.actions = [...note.actions, ...reply.mutations.map((m) => ({ m, label: describeMutation(m, titleOf), state: 'proposed' as const }))];
      note.status = 'ready';
    } catch (e) {
      note.status = 'failed';
      note.error = e instanceof Error && e.message === 'unreadable reply' ? 'The AI sent something I couldn’t read.' : errorText(e);
    }
    await saveVoice();
    emit();
    if (note.status === 'ready' && !openVoice) showSnackbar({ key: `vn-${id}`, message: `Voice note sorted: ${mutationSummary(note.actions.map((a) => a.m)).toLowerCase()}` });
  },

  /** Fallback: the whole transcript as one quick-add task. */
  async addAsTask(id: string): Promise<void> {
    const note = voice.find((v) => v.id === id);
    if (!note || !svc) return;
    await svc.capture(note.transcript.replace(/\s+/g, ' ').slice(0, 300), note.source === 'paste' ? 'share' : 'voice');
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
