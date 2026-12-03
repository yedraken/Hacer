// "Add to calendar" per platform:
//   Android → the phone's calendar app (Samsung Calendar, Google Calendar…) opens with the event filled in.
//   Web / Windows → Google Calendar's new-event page opens prefilled.
// The task is also tagged "event", so it appears in the .ics export and the calendar feed.
import { platform } from '../adapters/platform';
import { EVENT_TAG, eventSpan, googleCalendarUrl, todayStr } from '../core';
import { showSnackbar } from './events';
import type { TaskService } from './taskService';

export async function addToCalendar(service: TaskService, path: string): Promise<boolean> {
  let t = await service.get(path);
  if (!t) return false;
  const patch = { tags: [...new Set([...t.tags, EVENT_TAG])], ...(t.due_date ? {} : { due_date: todayStr() }) };
  t = (await service.update(path, patch, { skipTodayCheck: true })) ?? t;
  const span = eventSpan(t);
  if (!span) return false;

  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    await TriageNative.addToCalendar({
      title: t.title,
      description: t.notes.replace(/^Time:.*$/m, '').trim(),
      begin: span.start.getTime(),
      end: span.end.getTime(),
      allDay: span.allDay,
    });
    return true;
  }
  const url = googleCalendarUrl(t)!;
  if (platform === 'tauri') {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } else if (!window.open(url, '_blank', 'noopener')) {
    showSnackbar({ key: 'cal', message: 'Pop-up blocked. Use “Export .ics” in Settings instead.' });
    return false;
  }
  return true;
}
