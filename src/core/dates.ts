// Small date helpers shared by the parser, planner and recurrence engine (local time, YYYY-MM-DD).
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export function parseYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
/** Days from a to b (calendar days, b − a). */
export const daysBetween = (a: Date, b: Date) => Math.round((day0(b).getTime() - day0(a).getTime()) / 86_400_000);
/** Local Date for a due date plus "HH:MM" (or start of day). */
export function at(dateYmd: string, time?: string | null): Date {
  const d = parseYmd(dateYmd);
  if (time) {
    const [h, m] = time.split(':').map(Number);
    d.setHours(h, m, 0, 0);
  }
  return d;
}
export const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// ---------- ISO weeks ("YYYY-Www", Monday–Sunday, local dates) ----------

const WEEK_RE = /^(\d{4})-W(\d{2})$/;

/** ISO 8601 week key for a local date, e.g. "2026-W51" (Monday–Sunday). */
export function isoWeek(d: Date): string {
  const local = day0(d);
  // Thursday of the same Mon–Sun week determines the ISO week-numbering year.
  const monOffset = (local.getDay() + 6) % 7;
  const thu = addDays(local, 3 - monOffset);
  const year = thu.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const week1Mon = addDays(jan4, -((jan4.getDay() + 6) % 7));
  const week = Math.floor(daysBetween(week1Mon, thu) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export const currentWeek = (now = new Date()) => isoWeek(now);

/** Monday (local midnight) of an ISO week string, or null if invalid (e.g. "2025-W53"). */
export function weekStart(w: string | null | undefined): Date | null {
  if (!w) return null;
  const m = WEEK_RE.exec(w.trim());
  if (!m) return null;
  const year = +m[1];
  const week = +m[2];
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(year, 0, 4);
  const week1Mon = addDays(jan4, -((jan4.getDay() + 6) % 7));
  const mon = addDays(week1Mon, (week - 1) * 7);
  return isoWeek(mon) === w.trim() ? mon : null;
}

export const isValidWeek = (w: string | null | undefined): w is string => !!weekStart(w);

/** Sunday (local midnight) of an ISO week string. */
export function weekEnd(w: string | null | undefined): Date | null {
  const s = weekStart(w);
  return s ? addDays(s, 6) : null;
}

/** Shift an ISO week by n weeks (handles 52- and 53-week year boundaries accurately). */
export function addWeeks(w: string, n: number): string | null {
  const s = weekStart(w);
  return s ? isoWeek(addDays(s, n * 7)) : null;
}

/** Human-friendly label for a flexible due_week ("this week", "next week", "last week", "week of 4 Jan"). */
export function weekLabel(w: string | null | undefined, now = new Date()): { text: string; overdue: boolean } | null {
  const mon = weekStart(w);
  if (!mon) return null;
  const cur = isoWeek(now);
  const curMon = weekStart(cur)!;
  const diff = Math.round(daysBetween(curMon, mon) / 7);
  if (diff === 0) return { text: 'this week', overdue: false };
  if (diff === 1) return { text: 'next week', overdue: false };
  if (diff === -1) return { text: 'last week', overdue: true };
  if (diff < -1) return { text: `${-diff} weeks ago`, overdue: true };
  return { text: `week of ${mon.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`, overdue: false };
}

