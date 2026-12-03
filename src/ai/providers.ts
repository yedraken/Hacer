// AI providers. Keys are never part of this config; they live only in the KeyVault.
export type ProviderId = 'groq' | 'deepseek' | 'openai' | 'openrouter' | 'mistral' | 'anthropic' | 'custom';

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  kind: 'openai' | 'anthropic'; // request format
  baseUrl: string; // https only
  defaultModel: string;
  /** Speech-to-text model if the provider offers Whisper-style transcription. */
  sttModel?: string;
  jsonMode: boolean;
  /** Recognises the provider's key format. Used for auto-detection and a format check. */
  keyPattern: RegExp;
  keyHint: string;
  keysUrl: string;
}

// Model ids change over time: each can be overridden in Settings.
export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  groq: {
    id: 'groq',
    label: 'Groq',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    sttModel: 'whisper-large-v3-turbo',
    jsonMode: true,
    keyPattern: /^gsk_[A-Za-z0-9]{20,}$/,
    keyHint: 'gsk_…',
    keysUrl: 'https://console.groq.com/keys',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
    jsonMode: true,
    keyPattern: /^sk-[A-Za-z0-9]{20,}$/,
    keyHint: 'sk-…',
    keysUrl: 'https://platform.deepseek.com/api_keys',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    sttModel: 'whisper-1',
    jsonMode: true,
    keyPattern: /^sk-(proj-|svcacct-)?[A-Za-z0-9_-]{20,}$/,
    keyHint: 'sk-proj-…',
    keysUrl: 'https://platform.openai.com/api-keys',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat',
    jsonMode: true,
    keyPattern: /^sk-or-(v1-)?[A-Za-z0-9]{20,}$/,
    keyHint: 'sk-or-v1-…',
    keysUrl: 'https://openrouter.ai/keys',
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    kind: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    jsonMode: true,
    keyPattern: /^[A-Za-z0-9]{32}$/,
    keyHint: '32 letters and digits',
    keysUrl: 'https://console.mistral.ai/api-keys',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-haiku-5-5',
    jsonMode: false,
    keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,}$/,
    keyHint: 'sk-ant-…',
    keysUrl: 'https://console.anthropic.com/settings/keys',
  },
  custom: {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    kind: 'openai',
    baseUrl: '',
    defaultModel: '',
    jsonMode: false,
    keyPattern: /^\S{8,}$/,
    keyHint: 'your provider’s key',
    keysUrl: '',
  },
};

export const PROVIDER_ORDER: ProviderId[] = ['groq', 'deepseek', 'openai', 'openrouter', 'mistral', 'anthropic', 'custom'];

/** Guess the provider from a pasted key. Plain "sk-…" is ambiguous (OpenAI or DeepSeek) → null. */
export function detectProvider(key: string): ProviderId | null {
  const k = key.trim();
  if (k.startsWith('sk-ant-')) return 'anthropic';
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('sk-proj-') || k.startsWith('sk-svcacct-')) return 'openai';
  if (/^[A-Za-z0-9]{32}$/.test(k)) return 'mistral';
  return null;
}

export function keyLooksValid(id: ProviderId, key: string): boolean {
  return PROVIDERS[id].keyPattern.test(key.trim());
}

/** Non-secret settings, safe to store locally (never synced). */
export interface AiSettings {
  triageProvider: ProviderId | null;
  sttProvider: ProviderId | null;
  models: Partial<Record<ProviderId, string>>;
  custom: { baseUrl: string; model: string; sttModel: string };
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  triageProvider: null,
  sttProvider: null,
  models: {},
  custom: { baseUrl: '', model: '', sttModel: '' },
};

export function isSafeBaseUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash;
  } catch {
    return false;
  }
}

export function resolveProvider(id: ProviderId, s: AiSettings): { info: ProviderInfo; baseUrl: string; model: string; sttModel?: string } | null {
  const info = PROVIDERS[id];
  if (id === 'custom') {
    if (!isSafeBaseUrl(s.custom.baseUrl) || !s.custom.model) return null;
    return { info, baseUrl: s.custom.baseUrl.replace(/\/+$/, ''), model: s.custom.model, sttModel: s.custom.sttModel || undefined };
  }
  return { info, baseUrl: info.baseUrl, model: s.models[id] || info.defaultModel, sttModel: info.sttModel };
}
