// Stage 1 heuristic engine, exactly as specified (spec §3). Words match whole words,
// so "recall" does not trigger "call".
import { tokenize } from './normalize';
import type { Category, Minutes } from './types';

export const STAGE1_RULES: { triggers: string[]; category: Category; minutes: Minutes }[] = [
  { triggers: ['email', 'text', 'call', 'reply', 'cc', 'forward'], category: 'Admin', minutes: 5 },
  { triggers: ['wash', 'clean', 'trash', 'dishes', 'laundry'], category: 'Home', minutes: 15 },
];

const URGENT_4 = ['today', 'tonight', 'asap', 'urgent', 'now'];

export function heuristicUrgency(tokens: string[]): number {
  if (tokens.includes('overdue')) return 5;
  if (tokens.some((t) => URGENT_4.includes(t))) return 4;
  return 3;
}

/** "@dave", "#finance" in the text become tags ("@dave", "finance"). */
export function extractTags(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(^|\s)@([\p{L}\p{N}_.-]+)/gu)) out.add(`@${m[2].toLowerCase()}`);
  for (const m of text.matchAll(/(^|\s)#([\p{L}\p{N}_-]+)/gu)) out.add(m[2].toLowerCase());
  return [...out];
}

export function stage1(text: string): { category: Category; estimated_minutes: Minutes; urgency_score: number; tags: string[] } | null {
  const tokens = tokenize(text);
  for (const rule of STAGE1_RULES) {
    if (tokens.some((t) => rule.triggers.includes(t))) {
      return { category: rule.category, estimated_minutes: rule.minutes, urgency_score: heuristicUrgency(tokens), tags: extractTags(text) };
    }
  }
  return null;
}
