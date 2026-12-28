// Stage 2 triage and speech-to-text over any configured provider (spec §3).
import { z } from 'zod';
import { CATEGORIES, MINUTES, extractTags, parseBreakdown, type Minutes, type TriageResult } from '../core';
import { keyVault } from './keyVault';
import { resolveProvider, type AiSettings, type ProviderId } from './providers';

/** Build the Stage-2 triage prompt with the user's current categories (defaults to CATEGORIES). */
export function triagePrompt(categories: readonly string[] = CATEGORIES): string {
  const list = (categories.length ? categories : [...CATEGORIES]).map((c) => `'${c.replace(/'/g, '')}'`).join(', ');
  return `You are a task triage engine. Analyze the user's task and return ONLY a valid JSON object. Do not use markdown blocks. Keys required:
estimated_minutes: (Integer: round to 5, 15, 30, 60, or 120).
category: (String: ${list}).
urgency_score: (Integer: 1 to 5).
tags: (Array of strings).
energy_level: (String: 'low', 'medium', 'high' — the mental effort the task needs, not its length).
recurrence: (String or null: 'daily', 'weekdays', 'weekly', 'monthly' — only if the task text implies it repeats).`;
}

/** The spec's exact system prompt, plus the two lines signed off in D10 (energy_level, recurrence). */
export const SYSTEM_PROMPT = triagePrompt(CATEGORIES);

/** Stage 3, exact from addendum 11. */
export const DIGEST_PROMPT =
  "You are a productivity coach. Summarize this task list into a friendly, 2-sentence morning briefing. Then list the single most important 'Deep Work' task, followed by 3 'Quick Wins'.";

/** Added to the above when there's more to go on than tasks. */
export const DIGEST_EXTRAS = " If habits, goals or free time are listed too, work the one that matters most today into those 2 sentences. Use the numbers as given; don't invent any.";

/** Exact from addendum 16. */
export const DELEGATE_PROMPT = 'Draft a polite, concise email delegating this task to a colleague. Leave a placeholder for their name.';

/** A15: one line that nudges about an ignored task. */
export const DECAY_PROMPT = 'Write one short, friendly sentence (under 20 words) nudging the user about a task they have ignored. Mention the task and how many days. No preamble.';

/** Exact system prompt from spec §7. */
export const BREAKDOWN_PROMPT =
  'You are a productivity assistant. Break the following task down into 3 to 5 highly actionable, sequential sub-tasks. Return ONLY a JSON array of strings. Do not include markdown formatting or explanations.';

const TIMEOUT_MS = 10_000;
const STT_TIMEOUT_MS = 20_000;

export class AiUnavailableError extends Error {}
export class AiRateLimitError extends Error {
  constructor(public retryAfterMs: number) {
    super('rate limited');
  }
}
export class AiAuthError extends Error {}
export class AiNotConfiguredError extends Error {}

const Response = z.object({
  estimated_minutes: z.number(),
  category: z.string(),
  urgency_score: z.number(),
  tags: z.array(z.string()).optional().default([]),
  energy_level: z.string().nullish(),
  recurrence: z.string().nullish(),
});

function roundMinutes(n: number): Minutes {
  return MINUTES.reduce((best, m) => (Math.abs(m - n) <= Math.abs(best - n) ? m : best), MINUTES[0]);
}

/** Pull the JSON object out of a reply, tolerating stray ``` fences. */
export function parseTriageReply(text: string, raw: string, allowedCategories: readonly string[] = CATEGORIES): TriageResult | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const p = Response.safeParse(obj);
  if (!p.success) return null;
  const allowed = allowedCategories.length ? allowedCategories : CATEGORIES;
  const cat = allowed.find((c) => c.toLowerCase() === p.data.category.trim().toLowerCase());
  if (!cat || !Number.isFinite(p.data.estimated_minutes) || p.data.estimated_minutes <= 0) return null;
  const urg = Math.round(p.data.urgency_score);
  if (urg < 1 || urg > 5) return null;
  const tags = [...new Set([...extractTags(raw), ...p.data.tags.map((t) => t.trim()).filter(Boolean)])].slice(0, 10);
  const energy = (['low', 'medium', 'high'] as const).find((e) => e === p.data.energy_level?.trim().toLowerCase()) ?? null;
  const rec = (['daily', 'weekdays', 'weekly', 'monthly'] as const).find((r) => r === p.data.recurrence?.trim().toLowerCase()) ?? null;
  return { estimated_minutes: roundMinutes(p.data.estimated_minutes), category: cat, urgency_score: urg, tags, energy_level: energy, recurrence: rec };
}

async function send(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    // credentials: 'omit' + no-referrer: nothing but what we put in the request leaves the device.
    res = await fetch(url, { ...init, signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
  } catch {
    throw new AiUnavailableError('network');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 429) {
    const s = Number(res.headers.get('retry-after'));
    throw new AiRateLimitError(Number.isFinite(s) && s > 0 ? s * 1000 : 10_000);
  }
  if (res.status === 401 || res.status === 403) throw new AiAuthError(String(res.status));
  if (res.status >= 500 || res.status === 404) throw new AiUnavailableError(String(res.status));
  return res;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

function chatOnce(id: ProviderId, s: AiSettings, user: string, system = SYSTEM_PROMPT, json = true): Promise<string | null> {
  return chatMessages(id, s, system, [{ role: 'user', content: user }], json);
}

async function chatMessages(id: ProviderId, s: AiSettings, system: string, messages: ChatMessage[], json: boolean, maxTokens = 400, timeoutMs = TIMEOUT_MS): Promise<string | null> {
  const p = resolveProvider(id, s);
  const key = keyVault.reveal(id);
  if (!p || !key) throw new AiNotConfiguredError(id);

  if (p.info.kind === 'anthropic') {
    const res = await send(
      `${p.baseUrl}/messages`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({ model: p.model, max_tokens: maxTokens, temperature: 0, system, messages }),
      },
      timeoutMs,
    );
    if (!res.ok) return null;
    const j = await res.json().catch(() => null);
    return j?.content?.[0]?.text ?? null;
  }

  const res = await send(
    `${p.baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: p.model,
        temperature: 0,
        max_tokens: maxTokens,
        // json_object mode only allows objects, so it is off for the breakdown (a JSON array).
        ...(p.info.jsonMode && json ? { response_format: { type: 'json_object' } } : {}),
        messages: [{ role: 'system', content: system }, ...messages], // user text never goes into the system prompt
      }),
    },
    timeoutMs,
  );
  if (!res.ok) return null;
  const j = await res.json().catch(() => null);
  return j?.choices?.[0]?.message?.content ?? null;
}

/** Two attempts; null if the model never returned valid JSON. */
export async function triageWithLlm(raw: string, s: AiSettings, categories: readonly string[] = CATEGORIES): Promise<TriageResult | null> {
  const id = s.triageProvider;
  if (!id || !keyVault.has(id)) throw new AiNotConfiguredError('no provider');
  const prompt = triagePrompt(categories);
  for (let i = 0; i < 2; i++) {
    const text = await chatOnce(id, s, raw, prompt);
    const r = text ? parseTriageReply(text, raw, categories) : null;
    if (r) return r;
  }
  return null;
}

/** Settings "Test" button: one real triage call. */
export async function testProvider(id: ProviderId, s: AiSettings): Promise<'ok' | 'bad-key' | 'bad-reply' | 'offline'> {
  try {
    const text = await chatOnce(id, s, 'Email Sam the report');
    return text && parseTriageReply(text, '') ? 'ok' : 'bad-reply';
  } catch (e) {
    if (e instanceof AiAuthError) return 'bad-key';
    if (e instanceof AiRateLimitError) return 'ok';
    return 'offline';
  }
}

export function sttAvailable(s: AiSettings): ProviderId | null {
  const id = s.sttProvider;
  if (!id || !keyVault.has(id)) return null;
  return resolveProvider(id, s)?.sttModel ? id : null;
}

export async function transcribe(audio: Blob, filename: string, s: AiSettings): Promise<string> {
  const id = sttAvailable(s);
  const p = id ? resolveProvider(id, s) : null;
  const key = id ? keyVault.reveal(id) : null;
  if (!id || !p?.sttModel || !key) throw new AiNotConfiguredError('stt');
  const form = new FormData();
  form.append('file', audio, filename);
  form.append('model', p.sttModel);
  form.append('language', (navigator.language || 'en').split('-')[0]);
  form.append('response_format', 'text');
  const res = await send(`${p.baseUrl}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form }, STT_TIMEOUT_MS);
  if (!res.ok) throw new AiUnavailableError(String(res.status));
  return (await res.text()).trim();
}

/** Spec §7: title + description in, 3–5 step strings out. Two attempts. */
export async function breakdownWithLlm(title: string, description: string, s: AiSettings): Promise<string[]> {
  const id = s.triageProvider;
  if (!id || !keyVault.has(id)) throw new AiNotConfiguredError('no provider');
  const user = description.trim() ? `Task: ${title}\nDescription: ${description.trim()}` : `Task: ${title}`;
  for (let i = 0; i < 2; i++) {
    const text = await chatOnce(id, s, user, BREAKDOWN_PROMPT, false);
    const steps = text ? parseBreakdown(text) : null;
    if (steps) return steps;
  }
  throw new AiUnavailableError('no usable breakdown');
}

/** Free-text reply (Stage 3 digest, delegation email, decay nudge). Null when no AI is set up or it fails. */
export async function chatText(system: string, user: string, s: AiSettings): Promise<string | null> {
  const { settings } = await import('../app/settings');
  if (settings.get().strictPrivacy) return null; // strict privacy: nothing leaves the device
  const id = s.triageProvider;
  if (!id || !keyVault.has(id)) return null;
  try {
    const text = await chatOnce(id, s, user, system, false);
    return text?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * S33 assistant and voice sorting: a conversation that must come back as JSON.
 * Throws the usual Ai* errors so the panel can say what went wrong; strict privacy blocks it.
 */
export async function chatJson(system: string, messages: ChatMessage[], s: AiSettings, maxTokens = 2400): Promise<string> {
  const { settings } = await import('../app/settings');
  if (settings.get().strictPrivacy) throw new AiNotConfiguredError('strict privacy');
  const id = s.triageProvider;
  if (!id || !keyVault.has(id)) throw new AiNotConfiguredError('no provider');
  const text = await chatMessages(id, s, system, messages, true, maxTokens, 90_000);
  if (!text) throw new AiUnavailableError('empty reply');
  return text;
}
