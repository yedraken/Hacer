// Spec v2 §4.1.
import { MAX_TITLE } from './types';

const LEAD_INS = [
  'remind me to',
  'i need to',
  'i have to',
  'i should',
  "don't forget to",
  'dont forget to',
  'todo:',
  'task:',
];

export function normalizeTitle(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  const lower = s.toLowerCase().replace(/[‘’]/g, "'");
  for (const lead of LEAD_INS) {
    if (lower.startsWith(lead + ' ') || (lead.endsWith(':') && lower.startsWith(lead))) {
      s = s.slice(lead.length).trim();
      break;
    }
  }
  if (s.length > 0) s = s[0].toUpperCase() + s.slice(1);
  return s.slice(0, MAX_TITLE);
}

export function tokenize(title: string): string[] {
  return title
    .toLowerCase()
    .split(/[^\p{L}\p{N}']+/u)
    .map((t) => t.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}
