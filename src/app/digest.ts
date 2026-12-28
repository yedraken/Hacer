// Daily digests (A11). The notification text is built locally so it always arrives on time;
// the AI briefing (Stage 3, exact prompt) is written when you open Focus Mode, then cached for the day (D12).
import { DIGEST_EXTRAS, DIGEST_PROMPT, DECAY_PROMPT, chatText } from '../ai/llm';
import { goalFacts, goalsFromFiles, habitFacts, isForToday, settledToday, lengthOf, completionTime, decayStage, isDeepWork, isQuickWin, lastTouched, planToday, todayStr, whenLabel, type CalendarBusy, type HistoryEvent, type Task } from '../core';
import { localDb } from '../storage/db';
import { settings, type Digest } from './settings';
import { habitsFromFiles, metasFromFiles } from './taskService';

export interface DigestContent {
  title: string;
  body: string;
}

const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export function composeDigest(type: Digest['type'], tasks: Task[], logs: Map<string, HistoryEvent[]>, busy: CalendarBusy[], now = new Date(), locked = new Set<string>()): DigestContent {
  const today = todayStr(now);
  const plan = planToday({ tasks, locked, limit: settings.get().focusLimit, now, busy });
  const list = [...plan.due, ...plan.loose, ...plan.suggested];
  const quick = list.filter(isQuickWin);
  const deep = list.filter(isDeepWork);
  const events = plan.fixed.length + busy.filter((b) => todayStr(b.start) === today).length;
  const decayed = tasks.filter((t) => decayStage(t, lastTouched(logs.get(t.id) ?? []), now) >= 7).length;
  const doneToday = tasks.filter((t) => t.status === 'done' && completionTime(t, logs.get(t.id))?.toDateString() === now.toDateString());
  const left = tasks.filter((t) => t.status !== 'done' && t.due_date === today);
  switch (type) {
    case 'morning': {
      const first = plan.fixed[0] ?? quick[0] ?? list[0];
      // Only the counts that aren't zero; an empty day says so plainly.
      const parts = [quick.length ? `${quick.length} Quick Win${quick.length === 1 ? '' : 's'}` : '', deep.length ? `${deep.length} deep task${deep.length === 1 ? '' : 's'}` : '', events ? `${events} meeting${events === 1 ? '' : 's'}` : ''].filter(Boolean);
      const lead = parts.length ? `${parts.join(', ')}.` : 'Nothing planned yet: pick up to three things from your Inbox.';
      return { title: 'Good morning', body: `${lead}${first ? ` First up: ${first.title}.` : ''}${decayed ? ` ${decayed} waiting a week+.` : ''}` };
    }
    case 'midday': {
      const next = busy.filter((b) => b.start > now).sort((a, b) => a.start.getTime() - b.start.getTime())[0];
      return { title: 'Mid-day check-in', body: `${doneToday.length} done so far.${quick[0] ? ` Next Quick Win: ${quick[0].title}.` : ''}${next ? ` Next meeting at ${hm(next.start)}.` : ''}` };
    }
    case 'evening':
      return { title: 'Evening wrap-up', body: `Finished ${doneToday.length} today.${left.length ? ` ${left.length} still open: ${left.slice(0, 2).map((t) => t.title).join(', ')}${left.length > 2 ? '…' : ''}` : ' Nothing left for today.'}` };
    case 'weekly':
      return { title: 'Weekly review', body: 'About 5 minutes: empty the Inbox, check overdue tasks and look at your projects.' };
  }
}

export interface Briefing {
  text: string;
  fromAi: boolean;
}

/**
 * Today's habits and your goals in a line each, in the same words the assistant gets, and only if it may see
 * them (Settings › Assistant).
 */
async function briefingExtras(now = new Date()): Promise<string[]> {
  const { assistantAccess: access, forgivingStreaks } = settings.get();
  const files = await localDb.files.all();
  const out: string[] = [];
  if (access.habits) {
    const { habits, logs } = habitsFromFiles(files);
    const due = habits.filter((h) => isForToday(h, now) && !settledToday(h, logs, now)).slice(0, 5);
    if (due.length) out.push('Habits for today:', ...due.map((h) => habitFacts(h, logs, now, forgivingStreaks)).map((h) => `- ${h.name} · ${h.goal} · ${h.streak} in a row${h.small ? ` · small version: ${h.small}` : ''}`));
  }
  if (access.goals) {
    const metas = metasFromFiles(files);
    const goals = Object.entries(goalsFromFiles(files)).slice(0, 3);
    if (goals.length) out.push('Goals:', ...goals.map(([name, g]) => goalFacts(name, g, metas[name]?.goal_date, () => undefined, now)).map((g) => `- ${g.goal} · ${g.pace ?? g.progress}`));
  }
  return out;
}

/** Stage 3: top 5 tasks as one line each, plus habits and goals if allowed; nothing else leaves the device. Cached per day. */
export async function morningBriefing(tasks: Task[], force = false): Promise<Briefing> {
  const key = `briefing-${todayStr()}`;
  const cached = await localDb.kv.get<Briefing>(key);
  if (cached && !force) return cached;
  const plan = planToday({ tasks, locked: new Set(), limit: Math.max(5, settings.get().focusLimit) });
  const top = [...plan.fixed, ...plan.due, ...plan.loose, ...plan.suggested].slice(0, 5);
  const lines = top.map((t) => `- ${t.title} · ${lengthOf(t)} min · energy ${t.energy_level ?? 'medium'}${t.due_date ? ` · due ${t.due_date}${whenLabel(t) ? ` ${whenLabel(t)}` : ''}` : ''} · ${t.project}`).join('\n');
  const extras = top.length ? await briefingExtras().catch(() => []) : [];
  const ai = top.length ? await chatText(DIGEST_PROMPT + (extras.length ? DIGEST_EXTRAS : ''), [lines, ...extras].join('\n'), settings.get().ai) : null;
  const out: Briefing = ai ? { text: ai, fromAi: true } : { text: localBriefing(top), fromAi: false };
  await localDb.kv.set(key, out);
  return out;
}

function localBriefing(top: Task[]): string {
  if (!top.length) return 'A clear day. Capture anything that comes up, or pull something from the Inbox.';
  const quick = top.filter(isQuickWin);
  const deep = top.find(isDeepWork) ?? top.find((t) => t.estimated_minutes >= 30);
  const light = top.reduce((s, t) => s + lengthOf(t), 0) <= 120;
  const first = quick[0] ?? top[0];
  return [
    `${light ? 'A light day' : 'A full day'}: ${quick.length} quick win${quick.length === 1 ? '' : 's'} and ${deep ? 1 : 0} deep task. Start with ‘${first.title}’.`,
    '',
    deep ? `**Deep Work:** ${deep.title}` : '',
    quick.length ? `**Quick Wins:** ${quick.slice(0, 3).map((t) => t.title).join(' · ')}` : '',
  ]
    .filter((l, i) => l || i === 1)
    .join('\n');
}

/** A15: "You've been ignoring ‘Cancel subscription’ for 8 days." AI wording when available. */
export async function decayLine(t: Task, days: number): Promise<string> {
  const key = `decay-${t.id}-${todayStr()}`;
  const cached = await localDb.kv.get<string>(key);
  if (cached) return cached;
  const ai = await chatText(DECAY_PROMPT, `Task: ${t.title}\nDays ignored: ${days}`, settings.get().ai);
  const line = ai ?? `You’ve been ignoring ‘${t.title}’ for ${days} days.`;
  await localDb.kv.set(key, line);
  return line;
}

/** S25: one-sentence habit nudge, using the addendum's instruction with your numbers filled in. */
export async function habitNudge(habits: import('../core').Habit[], logs: Map<string, import('../core').DayLog>): Promise<string> {
  if (!habits.length) return '';
  const { streak, missedRun, localNudge } = await import('../core');
  const key = `nudge-${todayStr()}`;
  const cached = await localDb.kv.get<string>(key);
  if (cached) return cached;
  const best = habits.map((h) => ({ h, s: streak(h, logs).current })).sort((a, b) => b.s - a.s)[0];
  const worst = habits.map((h) => ({ h, m: missedRun(h, logs) })).sort((a, b) => b.m - a.m)[0];
  const parts = [best?.s ? `The user is on a ${best.s}-day streak for ${best.h.name.toLowerCase()}` : '', worst?.m ? `${best?.s ? 'but' : 'The user'} missed ${worst.h.name.toLowerCase()} for ${worst.m} days` : ''].filter(Boolean);
  // The easiest way back in is the small version, if there is one.
  const small = worst?.m && worst.h.small ? ` Its easy version is “${worst.h.small}”, which counts.` : '';
  const ai = parts.length && settings.get().assistantAccess.habits ? await chatText(`${parts.join(', ')}.${small} Write a one-sentence encouraging nudge.`, 'Write it now.', settings.get().ai) : null;
  const line = ai ?? localNudge(habits, logs);
  await localDb.kv.set(key, line);
  return line;
}
