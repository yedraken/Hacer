// Spreadsheets: export tasks as CSV (generic, or Todoist's import format) and import CSV from other
// to-do apps (Todoist, TickTick, Microsoft To Do via exports, Asana, Trello, plain spreadsheets).
import { describeRec } from './recurrence';
import { asDayPart, whenLabel, type DayPart } from './dayparts';
import { parseQuickAdd } from './nlp';
import { IMPORTANT_TAG, MINUTES, type Minutes, type Task } from './types';

// ---------- CSV text ----------

/** RFC 4180: quotes, doubled quotes, newlines in cells. Delimiter is guessed (, ; or tab). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => first.split(ch).length - 1;
  const delim = count('\t') > count(',') && count('\t') >= count(';') ? '\t' : count(';') > count(',') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delim) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

// A cell Excel would run as a formula ("=…", or "+…(" / "@SUM(…") gets a leading apostrophe.
const risky = (v: string) => /^=/.test(v) || /^[+\-@].*[(!]/.test(v);
const esc = (v: string) => {
  const x = risky(v) ? `'${v}` : v;
  return /[",\n\r;]/.test(x) || x !== v ? `"${x.replace(/"/g, '""')}"` : x;
};

/** CSV with a BOM, so Excel opens accents and emoji correctly. Cells that look like formulas are defused. */
export function toCsv(rows: string[][]): string {
  return '\uFEFF' + rows.map((r) => r.map((c) => esc(c ?? '')).join(',')).join('\r\n') + '\r\n';
}

/** Tab-separated, for pasting straight into Google Sheets or Excel. */
export function toTsv(rows: string[][]): string {
  return rows.map((r) => r.map((c) => (c ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
}

// ---------- export ----------

export type CsvFormat = 'spreadsheet' | 'todoist';

const tagList = (t: Task) => t.tags.filter((g) => g !== IMPORTANT_TAG).map((g) => (g.startsWith('@') ? g : `#${g}`)).join(' ');

export function tasksToRows(tasks: Task[], format: CsvFormat = 'spreadsheet'): string[][] {
  if (format === 'todoist') {
    // Todoist's template: TYPE, CONTENT, DESCRIPTION, PRIORITY (4 = highest), INDENT, …, DATE.
    const head = ['TYPE', 'CONTENT', 'DESCRIPTION', 'PRIORITY', 'INDENT', 'AUTHOR', 'RESPONSIBLE', 'DATE', 'DATE_LANG', 'TIMEZONE', 'DURATION', 'DURATION_UNIT'];
    const out: string[][] = [head];
    const byProject = new Map<string, Task[]>();
    for (const t of tasks) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);
    for (const [project, list] of byProject) {
      if (byProject.size > 1) out.push(['section', project, '', '', '', '', '', '', '', '', '', '']);
      for (const t of list) {
        const prio = t.urgency_score >= 5 || t.tags.includes(IMPORTANT_TAG) ? 4 : t.urgency_score === 4 ? 3 : t.urgency_score === 3 ? 2 : 1;
        const when = t.recurrence ? describeRec(t.recurrence).toLowerCase() + (t.due_time ? ` at ${t.due_time}` : '') : t.due_date ? `${t.due_date}${t.due_time ? ` ${t.due_time}` : ''}` : '';
        const content = `${t.title}${t.tags.filter((g) => g !== IMPORTANT_TAG && !g.startsWith('@')).map((g) => ` @${g}`).join('')}`;
        out.push(['task', content, t.notes, String(prio), '1', '', '', when, 'en', '', String(t.estimated_minutes), 'minute']);
        for (const s of t.subtasks) out.push(['task', s.text, '', '1', '2', '', '', '', 'en', '', '', '']);
      }
    }
    return out;
  }
  const head = ['Title', 'Status', 'Project', 'Due date', 'Due time', 'Repeats', 'Tags', 'Important', 'Urgency (1-5)', 'Estimate (min)', 'Energy', 'Steps', 'Notes', 'Completed', 'Waiting on'];
  return [
    head,
    ...tasks.map((t) => [
      t.title,
      t.status === 'done' ? 'Done' : t.custom_status || (t.status === 'doing' ? 'In progress' : 'To do'),
      t.project,
      t.due_date ?? '',
      whenLabel(t),
      t.recurrence ? describeRec(t.recurrence) : '',
      tagList(t),
      t.tags.includes(IMPORTANT_TAG) ? 'Yes' : '',
      String(t.urgency_score),
      String(t.estimated_minutes),
      t.energy_level ?? '',
      t.subtasks.map((s) => `${s.done ? '[x]' : '[ ]'} ${s.text}`).join('\n'),
      t.notes,
      t.completed_at ? t.completed_at.slice(0, 16).replace('T', ' ') : '',
      t.assignee && t.assignee !== 'self' ? t.assignee : '',
    ]),
  ];
}

// ---------- import ----------

export type Field = 'title' | 'notes' | 'project' | 'due' | 'time' | 'repeat' | 'tags' | 'priority' | 'minutes' | 'status' | 'steps' | 'type' | 'indent' | 'ignore';

export const FIELD_LABELS: Record<Field, string> = {
  title: 'Task title',
  notes: 'Notes',
  project: 'Project / list',
  due: 'Due date',
  time: 'Time',
  repeat: 'Repeats',
  tags: 'Tags',
  priority: 'Priority',
  minutes: 'Estimate',
  status: 'Done?',
  steps: 'Steps',
  type: 'Row type',
  indent: 'Indent (sub-task)',
  ignore: 'Skip this column',
};

const SYNONYMS: [Field, RegExp][] = [
  ['type', /^type$/],
  ['indent', /^indent$/],
  ['title', /^(title|task|tasks|task name|name|content|subject|summary|to ?do|item)$/],
  ['notes', /^(notes?|description|desc|details|body|comments?)$/],
  ['project', /^(project|list|list name|folder|section|board|category|area)$/],
  ['due', /^(due|due date|date|deadline|due on|start date|end date|reminder date)$/],
  ['time', /^(time|due time|start time)$/],
  ['repeat', /^(repeat|repeats|recurrence|recurring|repeat rule)$/],
  ['tags', /^(tags?|labels?|context)$/],
  ['priority', /^(priority|prio|importance|urgency.*|important)$/],
  ['minutes', /^(estimate.*|duration|minutes|time estimate)$/],
  ['status', /^(status|done|completed|complete|is completed|state|completed date|completion date)$/],
  ['steps', /^(steps|subtasks|sub-tasks|checklist|checklist items?)$/],
];

export function guessMapping(header: string[]): Field[] {
  const used = new Set<Field>();
  return header.map((h) => {
    const k = h.trim().toLowerCase();
    const f = SYNONYMS.find(([field, re]) => !used.has(field) && re.test(k))?.[0] ?? 'ignore';
    if (f !== 'ignore') used.add(f);
    return f;
  });
}

/** No header row: guess from the values (dates → due, times → time, first text column → title). */
export function guessMappingFromData(rows: string[][]): Field[] {
  const width = Math.max(...rows.slice(0, 20).map((r) => r.length));
  const sample = rows.slice(0, 20);
  const share = (i: number, re: RegExp) => sample.filter((r) => re.test((r[i] ?? '').trim())).length / Math.max(1, sample.filter((r) => (r[i] ?? '').trim()).length);
  const out: Field[] = [];
  for (let i = 0; i < width; i++) {
    if (share(i, /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})/) > 0.6 && !out.includes('due')) out.push('due');
    else if (share(i, /^\d{1,2}:\d{2}(\s*[ap]m)?$/i) > 0.6 && !out.includes('time')) out.push('time');
    else if (!out.includes('title') && share(i, /\p{L}/u) > 0.6) out.push('title');
    else out.push('ignore');
  }
  return out;
}

export interface Draft {
  title: string;
  notes: string;
  project: string | null;
  due_date: string | null;
  due_time: string | null;
  /** "before bed", when the time column says that instead of a time. */
  due_part?: DayPart | null;
  recurrence: string | null;
  tags: string[];
  urgency: number | null;
  important: boolean;
  minutes: Minutes | null;
  done: boolean;
  steps: string[];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** ISO, 2026-12-04 10:00, 04/12/2026 (day first unless that's impossible), "Dec 4 2026", or words like "tomorrow". */
export function parseDateCell(v: string, dayFirst = true, now = new Date()): { date: string | null; time: string | null; recurrence: string | null; part?: DayPart | null } {
  const s = v.trim();
  if (!s) return { date: null, time: null, recurrence: null };
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/.exec(s);
  if (m) return { date: `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`, time: m[4] && !(m[4] === '00' && m[5] === '00') ? `${pad(+m[4])}:${m[5]}` : null, recurrence: null };
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:,?\s+(\d{1,2}):(\d{2})\s*(am|pm)?)?/i.exec(s);
  if (m) {
    let [a, b] = [+m[1], +m[2]];
    const first = dayFirst ? (a > 12 || b <= 12) : a > 12;
    const [d, mo] = first ? [a, b] : [b, a];
    a = d;
    b = mo;
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    let h = m[4] ? +m[4] : null;
    if (h !== null && m[6]) h = (h % 12) + (m[6].toLowerCase() === 'pm' ? 12 : 0);
    return { date: `${y}-${pad(b)}-${pad(a)}`, time: h !== null ? `${pad(h)}:${m[5]}` : null, recurrence: null };
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t) && /\d{4}/.test(s)) {
    const d = new Date(t);
    const hasTime = /\d:\d\d/.test(s);
    return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: hasTime ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : null, recurrence: null };
  }
  // Words ("tomorrow", "every monday at 9"): the quick-add parser.
  const p = parseQuickAdd(`x ${s}`, now);
  return { date: p.due_date, time: p.part ? null : p.time, recurrence: p.recurrence, part: p.part };
}

/** 04/12/2026: day first or month first? The data decides when it can (a 13+ in either place). */
export function guessDayFirst(rows: string[][], col: number, fallback: boolean): boolean {
  if (col < 0) return fallback;
  for (const r of rows) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec((r[col] ?? '').trim());
    if (!m) continue;
    if (+m[1] > 12) return true;
    if (+m[2] > 12) return false;
  }
  return fallback;
}

const truthy = (v: string) => /^(x|yes|y|true|1|done|completed?|closed|finished|✓|✔)$/i.test(v.trim()) || /^\d{4}-\d{2}-\d{2}/.test(v.trim());

function priorityOf(v: string, todoist: boolean): { urgency: number | null; important: boolean } {
  const s = v.trim().toLowerCase();
  if (!s) return { urgency: null, important: false };
  const n = Number(s.replace(/^p/, ''));
  if (Number.isFinite(n) && s !== '') {
    // Todoist file: 4 = highest. Written "p1": 1 = highest. Plain 1–5: our urgency scale.
    if (todoist) return { urgency: [2, 2, 3, 4, 5][Math.max(0, Math.min(4, n))] ?? null, important: n >= 4 };
    if (s.startsWith('p')) return { urgency: [5, 5, 4, 3, 2][Math.max(0, Math.min(4, n))] ?? null, important: n === 1 };
    if (n >= 1 && n <= 5) return { urgency: Math.round(n), important: n >= 5 };
  }
  if (/high|urgent|important|yes|true|!!!/.test(s)) return { urgency: 5, important: true };
  if (/med/.test(s)) return { urgency: 3, important: false };
  if (/low/.test(s)) return { urgency: 2, important: false };
  return { urgency: null, important: false };
}

const minutesOf = (v: string): Minutes | null => {
  const s = v.trim().toLowerCase();
  if (!s) return null;
  let n = parseFloat(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (/h/.test(s) && !/min/.test(s)) n *= 60;
  return MINUTES.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
};

/** Turn rows into task drafts. Todoist files (TYPE/INDENT columns) keep sections as projects and sub-tasks as steps. */
export function rowsToDrafts(rows: string[][], mapping: Field[], opts: { dayFirst?: boolean; now?: Date } = {}): Draft[] {
  const col = (f: Field) => mapping.indexOf(f);
  const get = (r: string[], f: Field) => (col(f) >= 0 ? (r[col(f)] ?? '').trim() : '');
  const todoist = col('type') >= 0;
  const out: Draft[] = [];
  let section: string | null = null;
  for (const r of rows) {
    const type = get(r, 'type').toLowerCase();
    if (todoist && type === 'section') {
      section = get(r, 'title') || null;
      continue;
    }
    if (todoist && type && type !== 'task') continue; // notes, meta
    let title = get(r, 'title');
    if (!title) continue;
    const indent = Number(get(r, 'indent') || '1');
    if (todoist && indent > 1 && out.length) {
      out[out.length - 1].steps.push(title);
      continue;
    }
    // Inline Todoist labels "@errands" and hashtags become tags.
    const tags = new Set<string>();
    title = title.replace(/(^|\s)[@#]([\p{L}\p{N}_-]+)/gu, (_, sp: string, t: string) => (tags.add(t.toLowerCase()), sp)).replace(/\s+/g, ' ').trim() || title;
    for (const t of get(r, 'tags').split(/[,;|]|\s+(?=[#@])/)) {
      const x = t.trim().replace(/^#/, '').toLowerCase();
      if (x) tags.add(x.startsWith('@') ? x : x.replace(/\s+/g, '-'));
    }
    const when = parseDateCell(get(r, 'due'), opts.dayFirst ?? true, opts.now);
    const time = get(r, 'time') ? parseDateCell(`2000-01-01 ${get(r, 'time')}`).time ?? (/^\d{1,2}:\d{2}$/.test(get(r, 'time')) ? get(r, 'time').padStart(5, '0') : null) : when.time;
    const part = when.date ? (asDayPart(get(r, 'time')) ?? (time ? null : (when.part ?? null))) : null;
    const rep = get(r, 'repeat') ? parseQuickAdd(`x ${/^(every|each|daily|weekly|monthly|yearly|weekdays)/i.test(get(r, 'repeat')) ? get(r, 'repeat') : `every ${get(r, 'repeat')}`}`, opts.now).recurrence : null;
    const pr = priorityOf(get(r, 'priority'), todoist);
    const status = get(r, 'status');
    const steps = get(r, 'steps')
      .split(/\n|;\s*|\s*\|\s*/)
      .map((x) => x.replace(/^\s*(?:[-*•]|\[[ xX]?\])\s*/, '').trim())
      .filter(Boolean);
    out.push({
      title: title.slice(0, 200),
      notes: get(r, 'notes'),
      project: get(r, 'project') || section,
      due_date: when.date,
      due_time: part ? null : time,
      due_part: part,
      recurrence: rep ?? when.recurrence,
      tags: [...tags],
      urgency: pr.urgency,
      important: pr.important,
      minutes: minutesOf(get(r, 'minutes')),
      done: !!status && truthy(status) && !/^(to ?do|open|not started|incomplete|no|false|0)$/i.test(status),
      steps,
    });
  }
  return out;
}
