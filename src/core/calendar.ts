// Calendar support: spotting events, task times (due_time), iCalendar (.ics) output and Google Calendar links.
import { lengthOf } from './timers';
import { tokenize } from './normalize';
import { rrule } from './recurrence';
import { isDeadlinePart } from './dayparts';
import { isArranging, type Parsed } from './nlp';
import type { Task } from './types';

export const EVENT_TAG = 'event';

const EVENT_WORDS = [
  'meeting', 'meet', 'appointment', 'appt', 'interview', 'call', 'dentist', 'doctor', 'doctors', 'gp', 'hospital', 'vet',
  'lunch', 'dinner', 'breakfast', 'drinks', 'coffee', 'party', 'wedding', 'birthday', 'funeral', 'flight', 'train', 'concert',
  'gig', 'match', 'game', 'class', 'lesson', 'session', 'webinar', 'standup', 'stand-up', 'sync', '1:1', 'one-to-one', 'haircut',
  'checkup', 'check-up', 'viewing', 'demo', 'presentation', 'conference', 'event',
];
const WITH_SOCIAL = /\b(lunch|dinner|coffee|drinks|catch ?up|meeting|call|chat)\s+with\b/i;

/**
 * Does this capture look like something that happens at a time (a meeting, an appointment)
 * rather than a to-do? A time of day plus a date is a strong signal; event words help.
 */
export function looksLikeEvent(raw: string, parsed: Pick<Parsed, 'time' | 'due_date'> & { subjectDate?: string | null; part?: Parsed['part']; fromNow?: boolean }): boolean {
  if (parsed.subjectDate !== undefined && parsed.subjectDate !== null) return false; // a message about an event isn't the event
  // "Prepare slides for the meeting on Friday", "buy a present for Ana's birthday": a deadline, not the event.
  if (/^\s*(?:prepare|prep|buy|get|pack|print|write|finish|draft|plan|bring|collect|pick up|make|wrap|practise|practice|revise for|study for|read up)\b/i.test(raw) && /\bfor\b/i.test(raw)) return false;
  const words = new Set(tokenize(raw));
  const eventWord = EVENT_WORDS.some((w) => words.has(w)) || WITH_SOCIAL.test(raw);
  // "Bins out before bed", "clean the kitchen tonight": a job for that part of the day, not an appointment.
  // "Drinks with Sam tonight" still is one.
  if (parsed.part || parsed.fromNow) {
    if (parsed.fromNow || isDeadlinePart(parsed.part) || isArranging(raw)) return false;
    const rest = new Set(tokenize(raw.replace(/\b(?:before|by|after|at|over|on|during)\s+(?:my\s+|the\s+)?(?:lunch|dinner|breakfast)(?:\s?time)?\b/gi, ' ')));
    return EVENT_WORDS.some((w) => rest.has(w));
  }
  if (parsed.time && (parsed.due_date || eventWord)) return true;
  return eventWord && !!parsed.due_date && /\b(meeting|appointment|appt|interview|dentist|doctor|wedding|flight|party|birthday|concert|webinar|conference)\b/i.test(raw);
}

export function timeOf(t: Pick<Task, 'due_time'>): string | null {
  return t.due_time ?? null;
}

export const isEvent = (t: Pick<Task, 'tags'>) => t.tags.includes(EVENT_TAG);

/** Start/end as Date (local) for a dated task; all-day when it has no time. */
export function eventSpan(t: Task): { start: Date; end: Date; allDay: boolean } | null {
  if (!t.due_date) return null;
  const [y, m, d] = t.due_date.split('-').map(Number);
  const time = timeOf(t);
  if (!time) return { start: new Date(y, m - 1, d), end: new Date(y, m - 1, d + 1), allDay: true };
  const [hh, mm] = time.split(':').map(Number);
  const start = new Date(y, m - 1, d, hh, mm);
  return { start, end: new Date(start.getTime() + Math.max(15, lengthOf(t)) * 60_000), allDay: false };
}

// ---------- iCalendar ----------

const pad = (n: number) => String(n).padStart(2, '0');
const utc = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const dateOnly = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;

function esc(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** RFC 5545 line folding: max 75 octets per line, continuation lines start with a space. */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let len = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      len = 0;
    }
    cur += ch;
    len += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function description(t: Task): string {
  const notes = t.notes;
  const steps = t.subtasks.map((s) => `${s.done ? '☑' : '☐'} ${s.text}`).join('\n');
  return [notes, steps, `${lengthOf(t)} min · ${t.category} · ${t.project}`].filter(Boolean).join('\n\n');
}

export interface IcsOptions {
  /** Which tasks become calendar entries. */
  scope: 'events' | 'dated';
  calendarName?: string;
  now?: Date;
}

export function buildIcs(tasks: Task[], opts: IcsOptions): string {
  const now = opts.now ?? new Date();
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Hacer//Tasks//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(opts.calendarName ?? 'Hacer')}`,
    'X-PUBLISHED-TTL:PT1H',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
  ];
  for (const t of tasks) {
    if (opts.scope === 'events' && !isEvent(t)) continue;
    const span = eventSpan(t);
    if (!span) continue;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${t.id.replace(/-\d{8}$/, '')}@hacer`,
      `DTSTAMP:${utc(now)}`,
      span.allDay ? `DTSTART;VALUE=DATE:${dateOnly(span.start)}` : `DTSTART:${utc(span.start)}`,
      span.allDay ? `DTEND;VALUE=DATE:${dateOnly(span.end)}` : `DTEND:${utc(span.end)}`,
      `SUMMARY:${esc((t.status === 'done' ? '✓ ' : '') + t.title)}`,
      `DESCRIPTION:${esc(description(t))}`,
      `CATEGORIES:${esc([t.category, ...t.tags.filter((x) => x !== EVENT_TAG)].join(','))}`,
      `STATUS:${t.status === 'done' ? 'CANCELLED' : 'CONFIRMED'}`,
      t.status === 'done' ? 'TRANSP:TRANSPARENT' : 'TRANSP:OPAQUE',
    );
    const rule = t.recurrence && t.due_date ? rrule(t.recurrence, t.due_date) : null;
    if (rule) lines.push(`RRULE:${rule}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** Prefilled "new event" page in Google Calendar (web and Windows). */
export function googleCalendarUrl(t: Task): string | null {
  const span = eventSpan(t);
  if (!span) return null;
  const dates = span.allDay ? `${dateOnly(span.start)}/${dateOnly(span.end)}` : `${utc(span.start)}/${utc(span.end)}`;
  return 'https://calendar.google.com/calendar/render?' + new URLSearchParams({ action: 'TEMPLATE', text: t.title, dates, details: description(t) });
}
