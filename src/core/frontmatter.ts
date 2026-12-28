// Read and write task files: YAML frontmatter + Markdown body (spec §2).
// The YAML subset is small on purpose: scalars, quoted strings, flow or block lists.
// Files written by people or Zapier are parsed leniently; files we write are canonical.
import { asDayPart } from './dayparts';
import { isValidWeek } from './dates';
import { projectOf } from './paths';
import { blockOf, dumpListOfMaps, parseListOfMaps } from './yamlBlocks';
import { CATEGORIES, ENERGY, MINUTES, PIPELINE, STATUSES, type Category, type Chip, type Energy, type Minutes, type PipelineState, type Status, type SubTask, type Task, type TaskMeta } from './types';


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
  const s = asString(v).trim();
  if (!s) return 'Admin';
  return CATEGORIES.find((c) => c.toLowerCase() === s.toLowerCase()) ?? s.replace(/\s+/g, ' ').slice(0, 40);
};
const asStatus = (v: unknown): Status => {
  const s = asString(v).toLowerCase();
  return (STATUSES as readonly string[]).includes(s) ? (s as Status) : 'todo';
};
const asDate = (v: unknown): string | null => {
  const s = asString(v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const asWeek = (v: unknown): string | null => {
  const s = asString(v).trim().toUpperCase();
  return isValidWeek(s) ? s : null;
};
const asTags = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? v.split(',').map((t) => t.trim()).filter(Boolean) : []);

// ---------- files ----------

const SPEC_KEYS = ['id', 'title', 'status', 'estimated_minutes', 'urgency_score', 'category', 'tags', 'due_date', 'assignee'];
const V3_KEYS = ['start_date', 'due_week', 'energy_level', 'recurrence', 'due_time', 'duration', 'due_part', 'reminder', 'rank', 'calendar_event', 'completed_at', 'pipeline_state', 'custom_status', 'snoozed_until', 'optimal_time'] as const;
const KNOWN = new Set<string>([...SPEC_KEYS, ...V3_KEYS, 'timer', 'blocked_by', 'failed_execution', 'chips']);
const CHIP_TYPES = ['contact', 'meeting', 'file', 'url', 'place'];

const FRONT_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
// Body lines older versions used before due_time / calendar_event existed (D14 migrates them).
const TIME_LINE = /^Time:\s*(\d{1,2}):(\d{2})\s*$/im;
const CAL_LINE = /^Calendar:\s*(\S+)\s*$/im;

/** A file is a task only if its frontmatter has a `status` key (A14). Anything else is a note. */
export function isTaskContent(content: string): boolean {
  const m = FRONT_RE.exec(content);
  return !!m && /^status\s*:/m.test(m[1]);
}

/** Raw lines of top-level keys we don't know, with their indented / list continuation lines. */
function extraLines(yamlSrc: string): string[] {
  const out: string[] = [];
  let keep = false;
  for (const line of yamlSrc.split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*)\s*:/.exec(line);
    if (kv) keep = !KNOWN.has(kv[1]);
    else if (!/^(\s|-)/.test(line)) keep = false;
    if (keep && line.trim()) out.push(line);
  }
  return out;
}

const asEnergy = (v: unknown): Energy | null => {
  const s = asString(v).toLowerCase();
  return (ENERGY as readonly string[]).includes(s) ? (s as Energy) : null;
};
const asTime = (v: unknown): string | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(asString(v).trim());
  return m && +m[1] < 24 && +m[2] < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};
const asLength = (v: unknown): number | null => {
  const n = Math.round(Number(asString(v)));
  return n >= 1 && n <= 24 * 60 ? n : null;
};
const asOpt = (v: unknown): string | null => {
  const s = asString(v).trim();
  return s ? s : null;
};

export function parseTaskFile(path: string, content: string, fallbackId: () => string): Task {
  const m = FRONT_RE.exec(content);
  const yaml = m ? parseYaml(m[1]) : {};
  let body = m ? m[2] : content;
  const fileTitle = path.split('/').pop()!.replace(/\.md$/i, '');
  // Legacy body lines → keys.
  let legacyTime: string | null = null;
  let legacyCal: string | null = null;
  const tm = TIME_LINE.exec(body);
  if (tm) {
    legacyTime = asTime(`${tm[1]}:${tm[2]}`);
    body = body.replace(TIME_LINE, '');
  }
  const cm = CAL_LINE.exec(body);
  if (cm) {
    legacyCal = cm[1];
    body = body.replace(CAL_LINE, '');
  }
  const { notes, subtasks } = splitBody(body);
  const dueDate = asDate(yaml.due_date);
  const task: Task = {
    id: asString(yaml.id) || fallbackId(),
    title: asString(yaml.title) || fileTitle,
    status: asStatus(yaml.status),
    estimated_minutes: asMinutes(yaml.estimated_minutes),
    urgency_score: asUrgency(yaml.urgency_score),
    category: asCategory(yaml.category),
    tags: asTags(yaml.tags),
    due_date: dueDate,
    start_date: asDate(yaml.start_date),
    due_week: dueDate ? null : asWeek(yaml.due_week),
    assignee: asString(yaml.assignee) || 'self',
    energy_level: asEnergy(yaml.energy_level),
    recurrence: asOpt(yaml.recurrence),
    due_time: asTime(yaml.due_time) ?? legacyTime,
    duration: asLength(yaml.duration),
    timer: asString(yaml.timer) === 'true' || undefined,
    due_part: dueDate && !asTime(yaml.due_time) && !legacyTime ? asDayPart(yaml.due_part) : null,
    reminder: asOpt(yaml.reminder),
    rank: asOpt(yaml.rank),
    calendar_event: asOpt(yaml.calendar_event) ?? legacyCal,
    completed_at: asOpt(yaml.completed_at),
    pipeline_state: (PIPELINE as readonly string[]).includes(asString(yaml.pipeline_state)) ? (asString(yaml.pipeline_state) as PipelineState) : null,
    custom_status: asOpt(yaml.custom_status),
    snoozed_until: asOpt(yaml.snoozed_until),
    optimal_time: (['morning', 'afternoon', 'evening'] as const).find((x) => x === asString(yaml.optimal_time)) ?? null,
    blocked_by: asTags(yaml.blocked_by),
    failed_execution: asString(yaml.failed_execution) === 'true',
    chips: m
      ? parseListOfMaps(blockOf(m[1], 'chips'))
          .filter((c) => CHIP_TYPES.includes(String(c.type)) && typeof c.uri === 'string')
          .map((c) => ({ type: c.type as Chip['type'], name: String(c.name ?? c.uri), uri: String(c.uri) }))
      : [],
    path,
    project: projectOf(path),
    notes,
    subtasks,
  };
  if (m) {
    const extra = extraLines(m[1]);
    if (extra.length) task.extra = extra;
  }
  return task;
}

export function serializeTask(t: TaskMeta & { notes: string; subtasks: SubTask[]; extra?: string[] }): string {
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
  ];
  for (const k of V3_KEYS) {
    const v = t[k];
    if (v != null && v !== '') lines.push(`${k}: ${quote(String(v))}`);
  }
  if (t.timer) lines.push('timer: true');
  if (t.blocked_by?.length) lines.push(`blocked_by: [${t.blocked_by.map(quote).join(', ')}]`);
  if (t.failed_execution) lines.push('failed_execution: true');
  if (t.chips?.length) lines.push(...dumpListOfMaps('chips', t.chips.map((c) => ({ type: c.type, name: c.name, uri: c.uri }))));
  if (t.extra?.length) lines.push(...t.extra);
  lines.push('---');
  const body = joinBody(t.notes, t.subtasks);
  return lines.join('\n') + '\n' + (body ? body + '\n' : '');
}

/** Body text of any Markdown file (frontmatter removed). */
export function bodyOf(content: string): string {
  const m = FRONT_RE.exec(content);
  return m ? m[2] : content;
}
