// Long-term goals: a project with a reason, milestones, a dated log and, if you like, a number to reach.
// One Markdown file per goal, /Projects/<name>/_goal.md, so it syncs, encrypts and backs up like a task.
// Every entry is its own line and the total is their sum, so logging on two devices at once adds up.
import { addDays, daysBetween, parseYmd, ymd } from './dates';
import { isTaskContent } from './frontmatter';
import { areaOf, folderFor, projectOf } from './paths';

export const GOAL_FILE = '_goal.md';
export const goalPath = (project: string) => `${folderFor(project)}/${GOAL_FILE}`;
export const isGoalPath = (path: string) => path.toLowerCase().endsWith(`/${GOAL_FILE}`);

export interface GoalMilestone {
  text: string;
  done: boolean;
}
export interface GoalEntry {
  /** Local "2026-12-24 21:33:05" (a date alone if written by hand). */
  at: string;
  amount: number | null;
  note: string;
  /** Set when this line records a milestone being reached. */
  milestone?: string;
}
export interface Goal {
  why: string;
  /** Null = nothing to count, like a hobby. */
  target: number | null;
  /** "books", "£" */
  unit: string;
  /** Id of a habit shown with it. */
  habit: string | null;
  started: string | null;
  milestones: GoalMilestone[];
  /** Oldest first. */
  log: GoalEntry[];
  /** Anything else written in the file by hand. */
  extra: string[];
}

export const newGoal = (o: Partial<Goal> = {}): Goal => ({ why: '', target: null, unit: '', habit: null, started: null, milestones: [], log: [], extra: [], ...o });

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
const FM = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const MILESTONE = /^\s*[-*] \[([ xX])\] (.+)$/;
const ENTRY = /^\s*[-*] (\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}(?::\d{2})?)?)(?: ([+-]\d+(?:\.\d+)?)(?=\s|$))?(?: ([·✓])(?= |$))?(?: (.*))?$/;

export function parseGoal(content: string): Goal | null {
  if (isTaskContent(content)) return null;
  const m = FM.exec(content);
  const field = (k: string): string => {
    const raw = new RegExp(`^${k}:[ \\t]*(.*)$`, 'm').exec(m?.[1] ?? '')?.[1].trim() ?? '';
    if (/^".*"$/.test(raw)) {
      try {
        return String(JSON.parse(raw));
      } catch {
        /* as written */
      }
    }
    return raw === 'null' ? '' : raw.replace(/^(["'])(.*)\1$/, '$2');
  };
  const g = newGoal({ why: field('why'), unit: field('unit'), habit: field('habit') || null, started: /^\d{4}-\d{2}-\d{2}$/.test(field('started')) ? field('started') : null });
  const target = Number(field('target'));
  if (field('target') && Number.isFinite(target) && target > 0) g.target = target;
  for (const line of (m?.[2] ?? content).split(/\r?\n/)) {
    const ms = MILESTONE.exec(line);
    const e = ms ? null : ENTRY.exec(line);
    if (ms) {
      const text = tidy(ms[2]);
      const have = g.milestones.find((x) => same(x.text, text));
      if (have) have.done ||= ms[1] !== ' ';
      else if (text) g.milestones.push({ text, done: ms[1] !== ' ' });
    } else if (e) {
      const note = (e[4] ?? '').trim();
      g.log.push(e[3] === '✓' ? { at: e[1], amount: null, note: '', milestone: note } : { at: e[1], amount: e[2] ? Number(e[2]) : null, note });
    } else if (line.trim() && !/^## (Milestones|Log)\s*$/.test(line)) g.extra.push(line);
  }
  g.log.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  // A milestone is reached once: the first time, and only while it's ticked (two devices may both have ticked it).
  const reached = new Set<string>();
  g.log = g.log.filter((x) => {
    if (x.milestone === undefined) return true;
    const k = x.milestone.toLowerCase();
    if (reached.has(k) || !g.milestones.some((y) => y.done && same(y.text, x.milestone!))) return false;
    return !!reached.add(k);
  });
  return g;
}

const entryLine = (e: GoalEntry) => [`- ${e.at}`, e.amount === null ? '' : `${e.amount < 0 ? '-' : '+'}${plain(Math.abs(e.amount))}`, e.milestone !== undefined ? `✓ ${e.milestone}` : e.note ? `· ${e.note}` : ''].filter(Boolean).join(' ');

/** The id is the same for every goal: two devices that both start one for a project then merge, not duplicate. */
export function serializeGoal(g: Goal): string {
  // Only what's set, so an empty field on one device never wins over a filled one on the other.
  const text = (k: string, v: string | null) => (v ? [`${k}: ${JSON.stringify(v)}`] : []);
  const fm = ['id: goal', ...text('why', g.why), ...(g.target === null ? [] : [`target: ${plain(g.target)}`]), ...text('unit', g.unit), ...text('habit', g.habit), ...text('started', g.started)];
  return `---\n${fm.join('\n')}\n---\n${g.extra.length ? `${g.extra.join('\n')}\n\n` : ''}## Milestones\n${g.milestones.map((x) => `- [${x.done ? 'x' : ' '}] ${x.text}\n`).join('')}\n## Log\n${g.log.map((e) => `${entryLine(e)}\n`).join('')}`;
}

export function goalsFromFiles(files: { path: string; content: string; deleted?: boolean }[]): Record<string, Goal> {
  const out: Record<string, Goal> = {};
  for (const f of files) {
    if (f.deleted || !isGoalPath(f.path) || !['project', 'legacy'].includes(areaOf(f.path))) continue;
    const g = parseGoal(f.content);
    if (g) out[projectOf(f.path)] = g;
  }
  return out;
}

// ---------- changes (each returns a new goal) ----------

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) => `${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** Lines are told apart by their time, so each gets its own second. */
function freeStamp(g: Goal, now: Date): string {
  let d = now;
  while (g.log.some((e) => e.at === stamp(d))) d = new Date(d.getTime() + 1000);
  return stamp(d);
}

export function addEntry(g: Goal, e: { amount?: number | null; note?: string }, now = new Date()): Goal {
  const amount = e.amount ? round(e.amount) : null;
  const note = tidy(e.note ?? '');
  if (!amount && !note) return g;
  return { ...g, log: [...g.log, { at: freeStamp(g, now), amount: amount || null, note }] };
}

export const sameEntry = (a: GoalEntry, b: GoalEntry) => entryLine(a) === entryLine(b);
export function removeEntry(g: Goal, e: GoalEntry): Goal {
  const i = g.log.findIndex((x) => sameEntry(x, e));
  return i < 0 ? g : { ...g, log: g.log.filter((_, j) => j !== i) };
}

export function addMilestone(g: Goal, text: string): Goal {
  const t = tidy(text);
  return !t || g.milestones.some((x) => same(x.text, t)) ? g : { ...g, milestones: [...g.milestones, { text: t, done: false }] };
}

export function setMilestone(g: Goal, text: string, done: boolean, now = new Date()): Goal {
  const hit = g.milestones.find((x) => same(x.text, text));
  if (!hit || hit.done === done) return g;
  const log = g.log.filter((e) => e.milestone === undefined || !same(e.milestone, text));
  return { ...g, milestones: g.milestones.map((x) => (x === hit ? { ...x, done } : x)), log: done ? [...log, { at: freeStamp(g, now), amount: null, note: '', milestone: hit.text }] : log };
}

/** The whole list as edited in the form. Reworded ones keep their tick and date. */
export function editMilestones(g: Goal, texts: string[]): Goal {
  const want = texts.map(tidy).filter((t, i, all) => t && all.findIndex((x) => same(tidy(x), t)) === i);
  const lost = g.milestones.filter((m) => !want.some((t) => same(t, m.text)));
  const fresh = want.filter((t) => !g.milestones.some((m) => same(m.text, t)));
  // As many gone as new: they were reworded, in order.
  const was = new Map(lost.length === fresh.length ? fresh.map((t, i) => [t, lost[i]] as const) : []);
  const from = (t: string) => g.milestones.find((m) => same(m.text, t)) ?? was.get(t);
  const milestones = want.map((text) => ({ text, done: from(text)?.done ?? false }));
  const log = g.log.flatMap((e) => {
    if (e.milestone === undefined) return [e];
    const now = want.find((t) => same(from(t)?.text ?? '', e.milestone!));
    return now ? [{ ...e, milestone: now }] : [];
  });
  return { ...g, milestones, log };
}

// ---------- numbers ----------

const round = (n: number) => Math.round(n * 100) / 100;
/** For the file: never "1e+21", never a comma. */
const plain = (n: number) => round(n).toFixed(2).replace(/\.?0+$/, '');
const MAX_AMOUNT = 1e9;

/** "3", "£1,250.50", "-20", "2,5". Null if it isn't a number (or is absurdly big). */
export function parseAmount(text: string): number | null {
  let s = text.replace(/[\s£$€¥₹]/g, '').replace(/^[−–]/, '-');
  s = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s.replace(/^([+-]?\d*),(\d+)$/, '$1.$2');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = round(Number(s));
  return Math.abs(n) <= MAX_AMOUNT ? n : null;
}

export const isMoney = (unit: string) => /^[£$€¥₹]$/.test(unit.trim());
/** "£1,250.50", "7 books". */
export function withUnit(n: number, unit: string): string {
  const u = unit.trim();
  const abs = Math.abs(round(n));
  const num = abs.toLocaleString('en-GB', isMoney(u) && !Number.isInteger(abs) ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 });
  return `${n < 0 && abs ? '−' : ''}${isMoney(u) ? u : ''}${num}${u && !isMoney(u) ? ` ${u}` : ''}`;
}

export const goalTotal = (g: Goal): number => round(g.log.reduce((s, e) => s + (e.amount ?? 0), 0));

/** 0–1 for the ring: the number if there is one, else milestones; null when there's nothing to measure. */
export function goalProgress(g: Goal): number | null {
  if (g.target) return Math.min(1, Math.max(0, goalTotal(g) / g.target));
  return g.milestones.length ? g.milestones.filter((m) => m.done).length / g.milestones.length : null;
}

/** "7 of 20 books", "2 of 5 milestones", or when you last wrote something. */
export function goalSummary(g: Goal, now = new Date()): string {
  if (g.target) return isMoney(g.unit) ? `${withUnit(goalTotal(g), g.unit)} of ${withUnit(g.target, g.unit)}` : `${withUnit(goalTotal(g), '')} of ${withUnit(g.target, g.unit)}`;
  if (g.milestones.length) return `${g.milestones.filter((m) => m.done).length} of ${g.milestones.length} milestone${g.milestones.length === 1 ? '' : 's'}`;
  const last = g.log.at(-1);
  if (!last) return 'Just started';
  const d = daysBetween(parseYmd(last.at.slice(0, 10)), now);
  return `Logged ${d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`}`;
}

/** What's left and, with a date, the pace it takes. Plain facts: no "behind". */
export function goalPace(g: Goal, by: string | null | undefined, now = new Date()): string | null {
  if (!g.target) return null;
  const left = round(g.target - goalTotal(g));
  if (left <= 0) return 'You made it 🎉';
  const togo = `${withUnit(left, g.unit)} to go`;
  if (!by) return togo;
  const days = daysBetween(now, parseYmd(by));
  if (days < 0) return `${togo} · your date has passed, pick a new one if you like`;
  const when = parseYmd(by).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(by.slice(0, 4) === String(now.getFullYear()) ? {} : { year: 'numeric' }) });
  if (days <= 7) return `${togo} by ${when}`;
  const per = (span: number) => (left / days) * span;
  const [n, word] = per(7) >= 1 ? [per(7), 'week'] : [per(30.4), 'month'];
  if (n < 1) return `${togo} by ${when}`;
  return `${togo} · about ${withUnit(n < 10 ? Math.round(n * 10) / 10 : Math.round(n), isMoney(g.unit) ? g.unit : '')} a ${word} to make it by ${when}`;
}

/** For the weekly review: how much was logged in the last seven days. */
export const loggedThisWeek = (g: Goal, now = new Date()): number => {
  const from = ymd(addDays(now, -6));
  return g.log.filter((e) => e.at.slice(0, 10) >= from).length;
};
