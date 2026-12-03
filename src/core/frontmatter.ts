// Read and write task files: YAML frontmatter + Markdown body (spec §2).
// The YAML subset is small on purpose: scalars, quoted strings, flow or block lists.
// Files written by people or Zapier are parsed leniently; files we write are canonical.
import { CATEGORIES, MINUTES, STATUSES, type Category, type Minutes, type Status, type SubTask, type Task, type TaskMeta } from './types';

const CHECK_RE = /^\s*[-*] \[( |x|X)\] (.*)$/;

// ---------- body: notes + sub-tasks ----------

export function splitBody(body: string): { notes: string; subtasks: SubTask[] } {
  const notes: string[] = [];
  const subtasks: SubTask[] = [];
  for (const line of body.split(/\r?\n/)) {
    const m = CHECK_RE.exec(line);
    if (m) subtasks.push({ done: m[1] !== ' ', text: m[2].trim() });
    else notes.push(line);
  }
  return { notes: notes.join('\n').trim(), subtasks };
}

export function joinBody(notes: string, subtasks: SubTask[]): string {
  const parts: string[] = [];
  if (notes.trim()) parts.push(notes.trim());
  if (subtasks.length) parts.push(subtasks.map((s) => `- [${s.done ? 'x' : ' '}] ${s.text.replace(/\r?\n/g, ' ')}`).join('\n'));
  return parts.join('\n\n');
}

// ---------- YAML scalars ----------

function quote(s: string): string {
  return JSON.stringify(s); // valid YAML double-quoted string
}

function unquote(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

function parseFlowList(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (const ch of inner) {
    if (q) {
      cur += ch;
      if (ch === q) q = null;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === ',') {
      out.push(unquote(cur));
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(unquote(cur));
  return out.filter((s) => s.length > 0);
}

function parseYaml(src: string): Record<string, string | string[] | null> {
  const out: Record<string, string | string[] | null> = {};
  let listKey: string | null = null;
  for (const line of src.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = /^\s+-\s+(.*)$/.exec(line) ?? (listKey ? /^-\s+(.*)$/.exec(line) : null);
    if (item && listKey) {
      (out[listKey] as string[]).push(unquote(item[1]));
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv;
    listKey = null;
    const v = value.trim();
    if (v === '') {
      out[key] = [];
      listKey = key; // block list may follow; empty stays []
    } else if (v.startsWith('[')) out[key] = parseFlowList(v);
    else if (v === 'null' || v === '~') out[key] = null;
    else if (v.startsWith('"') || v.startsWith("'")) {
      // Quoted: take up to the matching close quote, ignore anything after (e.g. a comment).
      const q = v[0];
      let end = 1;
      while (end < v.length) {
        if (v[end] === '\\' && q === '"') end += 2;
        else if (v[end] === q && q === "'" && v[end + 1] === "'") end += 2;
        else if (v[end] === q) break;
        else end += 1;
      }
      out[key] = unquote(v.slice(0, end + 1));
    } else out[key] = unquote(v.replace(/\s+#.*$/, ''));
  }
  return out;
}

// ---------- coercion with safe defaults ----------

const asString = (v: unknown, d = ''): string => (typeof v === 'string' ? v : Array.isArray(v) ? d : v == null ? d : String(v));

function asMinutes(v: unknown): Minutes {
  const n = Number(asString(v));
  if ((MINUTES as readonly number[]).includes(n)) return n as Minutes;
  if (!Number.isFinite(n) || n <= 0) return 30;
  return MINUTES.reduce((best, m) => (Math.abs(m - n) <= Math.abs(best - n) ? m : best), MINUTES[0]);
}

function asUrgency(v: unknown): number {
  const n = Math.round(Number(asString(v)));
  return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 3;
}

const asCategory = (v: unknown): Category => {
  const s = asString(v);
  return (CATEGORIES.find((c) => c.toLowerCase() === s.toLowerCase()) ?? 'Admin') as Category;
};
const asStatus = (v: unknown): Status => {
  const s = asString(v).toLowerCase();
  return (STATUSES as readonly string[]).includes(s) ? (s as Status) : 'todo';
};
const asDate = (v: unknown): string | null => {
  const s = asString(v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const asTags = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? v.split(',').map((t) => t.trim()).filter(Boolean) : []);

// ---------- files ----------

export function projectOf(path: string): string {
  const parts = path.replace(/^\/+/, '').split('/');
  parts.pop();
  return parts.join('/') || 'Inbox';
}

export function parseTaskFile(path: string, content: string, fallbackId: () => string): Task {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  const yaml = m ? parseYaml(m[1]) : {};
  const body = m ? m[2] : content;
  const fileTitle = path.split('/').pop()!.replace(/\.md$/i, '');
  const { notes, subtasks } = splitBody(body);
  return {
    id: asString(yaml.id) || fallbackId(),
    title: asString(yaml.title) || fileTitle,
    status: asStatus(yaml.status),
    estimated_minutes: asMinutes(yaml.estimated_minutes),
    urgency_score: asUrgency(yaml.urgency_score),
    category: asCategory(yaml.category),
    tags: asTags(yaml.tags),
    due_date: asDate(yaml.due_date),
    assignee: asString(yaml.assignee) || 'self',
    path,
    project: projectOf(path),
    notes,
    subtasks,
  };
}

export function serializeTask(t: TaskMeta & { notes: string; subtasks: SubTask[] }): string {
  const lines = [
    '---',
    `id: ${t.id}`,
    `title: ${quote(t.title)}`,
    `status: ${quote(t.status)}`,
    `estimated_minutes: ${t.estimated_minutes}`,
    `urgency_score: ${t.urgency_score}`,
    `category: ${quote(t.category)}`,
    `tags: [${t.tags.map(quote).join(', ')}]`,
    `due_date: ${t.due_date ? quote(t.due_date) : 'null'}`,
    `assignee: ${quote(t.assignee)}`,
    '---',
  ];
  const body = joinBody(t.notes, t.subtasks);
  return lines.join('\n') + '\n' + (body ? body + '\n' : '');
}
