// Real calendar writes (§4.1): Android → CalendarContract (any calendar on the phone, e.g. Samsung or Google);
// Windows/web → Google Calendar API (D5); otherwise a prefilled new-event page.
// The event reference lives in the task's calendar_event key (D14).
import { platform } from '../adapters/platform';
import { buildIcs, eventSpan, googleCalendarUrl, rrule, type CalendarBusy, type Task } from '../core';
import { googleAuth, googleConfigured } from '../sync/googleAuth';
import { settings, type CalendarTarget } from './settings';
import type { CalendarPort } from './taskService';

const GCAL = 'https://www.googleapis.com/calendar/v3';

async function gfetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await googleAuth.accessToken();
  const res = await fetch(`${GCAL}${path}`, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
  if (res.status === 401) {
    googleAuth.expire();
    throw new Error('Google sign-in expired');
  }
  return res;
}

const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`;
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function body(t: Task) {
  const span = eventSpan(t)!;
  const alert = settings.get().calendarAlertMin;
  const rule = t.recurrence && t.due_date ? rrule(t.recurrence, t.due_date) : null;
  return {
    summary: t.title,
    description: [t.notes, t.subtasks.map((s) => `${s.done ? '☑' : '☐'} ${s.text}`).join('\n')].filter(Boolean).join('\n\n'),
    start: span.allDay ? { date: day(span.start) } : { dateTime: local(span.start), timeZone: tz() },
    end: span.allDay ? { date: day(span.end) } : { dateTime: local(span.end), timeZone: tz() },
    reminders: alert === null ? { useDefault: false, overrides: [] } : { useDefault: false, overrides: [{ method: 'popup', minutes: alert }] },
    ...(rule ? { recurrence: [`RRULE:${rule}`] } : {}),
  };
}

export async function listCalendars(): Promise<CalendarTarget[]> {
  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    const { calendars } = await TriageNative.listCalendars();
    return calendars.map((c) => ({ provider: 'android', calendarId: String(c.id), name: `${c.account}: ${c.name}` }));
  }
  if (!googleConfigured()) return [];
  const res = await gfetch('/users/me/calendarList?minAccessRole=writer');
  if (!res.ok) throw new Error(`Google Calendar ${res.status}`);
  const j = (await res.json()) as { items: { id: string; summary: string; primary?: boolean }[] };
  return j.items.map((c) => ({ provider: 'google', calendarId: c.id, name: `Google: ${c.summary}${c.primary ? ' (main)' : ''}` }));
}

async function openLink(t: Task): Promise<void> {
  const url = googleCalendarUrl(t);
  if (!url) return;
  if (platform === 'tauri') {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } else window.open(url, '_blank', 'noopener');
}

/** Windows / web without Google: hand one event to the computer's calendar app as an .ics file. */
async function openIcs(t: Task): Promise<void> {
  const ics = buildIcs([t], { scope: 'dated' });
  const name = `${t.title.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 40).trim() || 'event'}.ics`;
  if (platform === 'tauri') {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_ics', { name, content: ics });
    return;
  }
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

export const ICS_TARGET: CalendarTarget = { provider: 'ics', calendarId: 'ics', name: 'Calendar app on this computer' };

export const calendarPort: CalendarPort = {
  label() {
    const t = settings.get().calendarTarget;
    return t ? t.name.replace(/^Google: /, 'Google Calendar: ') : 'your calendar';
  },
  async upsert(t: Task): Promise<string | null> {
    const span = eventSpan(t);
    if (!span) return null;
    const target = settings.get().calendarTarget;
    if (platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      if (!target || target.provider !== 'android') {
        // No calendar chosen yet: open the phone's calendar app prefilled (old behaviour).
        await TriageNative.addToCalendar({ title: t.title, description: t.notes, begin: span.start.getTime(), end: span.end.getTime(), allDay: span.allDay });
        return null;
      }
      const existing = t.calendar_event?.startsWith('android/') ? t.calendar_event.split('/')[2] : null;
      const r = await TriageNative.calendarUpsert({
        calendarId: Number(target.calendarId),
        eventId: existing ? Number(existing) : null,
        title: t.title,
        description: t.notes,
        begin: span.start.getTime(),
        end: span.end.getTime(),
        allDay: span.allDay,
        rrule: t.recurrence && t.due_date ? rrule(t.recurrence, t.due_date) : null,
        alertMin: settings.get().calendarAlertMin,
        timeZone: tz(),
      });
      return `android/${target.calendarId}/${r.eventId}`;
    }
    if (target?.provider === 'ics') {
      await openIcs(t);
      return null;
    }
    if (!target || target.provider !== 'google' || !(await googleAuth.connected())) {
      await openLink(t);
      return null;
    }
    const [, calId, eventId] = t.calendar_event?.startsWith('google/') ? t.calendar_event.split('/') : [];
    if (eventId && calId) {
      const res = await gfetch(`/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`, { method: 'PATCH', body: JSON.stringify(body(t)) });
      if (res.ok) return t.calendar_event!;
    }
    const res = await gfetch(`/calendars/${encodeURIComponent(target.calendarId)}/events`, { method: 'POST', body: JSON.stringify(body(t)) });
    if (!res.ok) throw new Error(`Google Calendar ${res.status}`);
    const j = (await res.json()) as { id: string };
    return `google/${target.calendarId}/${j.id}`;
  },
  async remove(ref: string): Promise<void> {
    const [provider, calId, eventId] = ref.split('/');
    if (provider === 'android' && platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      await TriageNative.calendarDelete({ eventId: Number(eventId) });
    } else if (provider === 'google' && (await googleAuth.connected())) {
      await gfetch(`/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
    }
  },
};

/** Your real calendar's events between two times (read-only; never stored in Hacer files). */
export async function readBusy(from: Date, to: Date): Promise<CalendarBusy[]> {
  if (!settings.get().calendarShowBusy) return [];
  try {
    if (platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      const { events } = await TriageNative.calendarInstances({ begin: from.getTime(), end: to.getTime() });
      return events.filter((e) => !e.allDay).map((e) => ({ start: new Date(e.begin), end: new Date(e.end), title: e.title, id: String(e.id) }));
    }
    const target = settings.get().calendarTarget;
    if (target?.provider !== 'google' || !(await googleAuth.connected())) return [];
    const q = new URLSearchParams({ timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '100' });
    const res = await gfetch(`/calendars/${encodeURIComponent(target.calendarId)}/events?${q}`);
    if (!res.ok) return [];
    const j = (await res.json()) as { items: { id: string; summary?: string; start: { dateTime?: string }; end: { dateTime?: string } }[] };
    return j.items.filter((e) => e.start.dateTime && e.end.dateTime).map((e) => ({ start: new Date(e.start.dateTime!), end: new Date(e.end.dateTime!), title: e.summary, id: e.id }));
  } catch {
    return [];
  }
}

/** Busy blocks that aren't Hacer tasks already (their event ids are in calendar_event). */
export function externalBusy(busy: CalendarBusy[], tasks: Task[]): CalendarBusy[] {
  const mine = new Set(tasks.map((t) => t.calendar_event?.split('/')[2]).filter(Boolean) as string[]);
  return busy.filter((b) => !b.id || !mine.has(b.id));
}

export interface CalendarPullResult {
  checked: number;
  updated: number;
  unlinked: number;
}

/**
 * Two-way calendar sync: inspects open tasks that have a linked `calendar_event`
 * (`google/<calId>/<eventId>` or `android/<calId>/<eventId>`), pulls their current start
 * date/time from Google Calendar or Android CalendarContract, and writes changes back into the task.
 */
export async function pullCalendarChanges(
  tasks: Task[],
  apply: (path: string, patch: Partial<Task>, note: string) => Promise<void>,
): Promise<CalendarPullResult> {
  const linked = tasks.filter((t) => t.status !== 'done' && !!t.calendar_event).slice(0, 40);
  const res: CalendarPullResult = { checked: 0, updated: 0, unlinked: 0 };
  if (!linked.length) return res;
  const gConnected = platform !== 'capacitor' ? await googleAuth.connected().catch(() => false) : false;

  for (const t of linked) {
    const [provider, calId, eventId] = (t.calendar_event ?? '').split('/');
    if (!provider || !calId || !eventId) continue;

    if (provider === 'android' && platform === 'capacitor') {
      res.checked++;
      try {
        const { TriageNative } = await import('../adapters/nativePlugin');
        const ev = await TriageNative.calendarGet({ eventId: Number(eventId) });
        if (ev.permitted === false) continue;
        if (!ev.exists) {
          await apply(t.path, { calendar_event: null }, 'Removed from calendar externally');
          res.unlinked++;
          continue;
        }
        if (typeof ev.begin === 'number' && ev.begin > 0) {
          const dt = new Date(ev.begin);
          const nextDate = ev.allDay
            ? `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
            : day(dt);
          const nextTime = ev.allDay ? null : `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
          if (nextDate !== t.due_date || nextTime !== (t.due_time ?? null)) {
            await apply(t.path, { due_date: nextDate, due_time: nextTime, due_week: null }, 'Rescheduled in calendar');
            res.updated++;
          }
        }
      } catch {
        /* non-fatal */
      }
    } else if (provider === 'google' && gConnected) {
      res.checked++;
      try {
        const r = await gfetch(`/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`);
        if (r.status === 404 || r.status === 410) {
          await apply(t.path, { calendar_event: null }, 'Removed from Google Calendar');
          res.unlinked++;
          continue;
        }
        if (!r.ok) continue;
        const j = (await r.json()) as { status?: string; start?: { date?: string; dateTime?: string } };
        if (j.status === 'cancelled') {
          await apply(t.path, { calendar_event: null }, 'Cancelled in Google Calendar');
          res.unlinked++;
          continue;
        }
        let nextDate: string | null = null;
        let nextTime: string | null = null;
        if (j.start?.date) {
          nextDate = j.start.date.slice(0, 10);
          nextTime = null;
        } else if (j.start?.dateTime) {
          const dt = new Date(j.start.dateTime);
          if (!Number.isNaN(dt.getTime())) {
            nextDate = day(dt);
            nextTime = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
          }
        }
        if (nextDate && (nextDate !== t.due_date || nextTime !== (t.due_time ?? null))) {
          await apply(t.path, { due_date: nextDate, due_time: nextTime, due_week: null }, 'Rescheduled in Google Calendar');
          res.updated++;
        }
      } catch {
        /* non-fatal */
      }
    }
  }
  return res;
}

