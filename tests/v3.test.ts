import { describe, expect, it } from 'vitest';
import {
  classifyOffline,
  compareRank,
  decayStage,
  describeRec,
  importShared,
  instantiateTemplate,
  isTaskContent,
  keyBetween,
  mergeLogs,
  nextOccurrence,
  parseLinks,
  parseQuickAdd,
  parseTaskFile,
  patternFromHistory,
  plannedGroups,
  rankAll,
  reminderAt,
  routeByEnergy,
  serializeTask,
  shareMarkdown,
  suggestRec,
  uniquePath,
  zenShouldBeOn,
  type Task,
} from '../src/core';

// Thursday 3 Dec 2026, 10:00
const NOW = new Date(2026, 11, 3, 10, 0);
const p = (s: string) => parseQuickAdd(s, NOW);

describe('dates (§3.3)', () => {
  it('meeting tmmr at 16:45', () => {
    const r = p('meeting tmmr at 16:45');
    expect(r.title).toBe('meeting');
    expect(r.due_date).toBe('2026-12-04');
    expect(r.time).toBe('16:45');
    expect(r.guesses[0].from).toBe('tmmr');
  });
  it('fuzzy day and month names', () => {
    expect(p('dentist wendesday').due_date).toBe('2026-12-09');
    expect(p('pay rent 1 febuary').due_date).toBe('2027-02-01');
    expect(p('football match 12').due_date).toBe(null);
  });
  it('ranges, durations, relative, parts of day', () => {
    const r = p('review 4-5pm tomorrow');
    expect(r.time).toBe('16:00');
    expect(r.duration).toBe(60);
    expect(p('call mum in 2 hours').time).toBe('12:00');
    const m = p('gym tomorrow morning');
    expect(m.time).toBe('09:00');
    expect(m.approxTime).toBe(true);
    expect(m.title).toBe('gym');
    expect(p('Morning run tomorrow').title).toBe('Morning run');
    expect(p('write report for 2 hours').minutes).toBe(120);
  });
  it('repeats, reminders, star, energy, someday', () => {
    const r = p('Standup every weekday 9:30 remind me');
    expect(r.recurrence).toBe('weekdays');
    expect(r.time).toBe('09:30');
    expect(r.reminder).toBe('0');
    expect(r.title).toBe('Standup');
    expect(p('Gym every Monday and Thursday').recurrence).toBe('weekly:mon,thu');
    expect(p('pay rent on the 1st of each month').recurrence).toBe('monthly:1');
    expect(p('Email everyone the notes').recurrence).toBe(null);
    expect(p('weekly report draft').recurrence).toBe(null);
    expect(p('meeting at 3pm remind me 30m before').reminder).toBe('-30m');
    expect(p('Pay rent tomorrow *').starred).toBe(true);
    expect(p('Sort the garage !low').energy).toBe('low');
    expect(p('Learn piano +someday').someday).toBe(true);
  });
});

describe('dates that belong to the subject of a message', () => {
  it('message about driving lessons on Monday is a task for today, not Monday', () => {
    const r = p('message about driving lessons that are happening on monday');
    expect(r.due_date).toBe('2026-12-03');
    expect(r.subjectDate).toBe('2026-12-07');
    expect(r.title).toBe('message about driving lessons that are happening on monday');
    const t = p('text the instructor about the driving lesson monday at 3pm');
    expect(t.time).toBe(null);
    expect(t.title.includes('monday at 3pm')).toBe(true);
    expect(p('email Sam tomorrow about the meeting on Friday').due_date).toBe('2026-12-04');
    expect(p('driving lesson monday 3pm').due_date).toBe('2026-12-07');
    expect(p('call mum about dinner').due_date).toBe(null);
  });
});

describe('offline classifier (§3.2)', () => {
  it('guesses', () => {
    expect(classifyOffline('meeting with Sam').event).toBe(true);
    expect(classifyOffline('buy milk').category).toBe('Errands');
    expect(classifyOffline('send invoice').estimated_minutes).toBe(5);
    expect(classifyOffline('write quarterly report').estimated_minutes).toBe(120);
    expect(classifyOffline('negotiate salary').energy_level).toBe('high');
  });
});

describe('schema v3', () => {
  it('round-trips new keys, keeps unknown keys, migrates Time: line', () => {
    const src = `---\nid: abc\ntitle: "X"\nstatus: "todo"\nestimated_minutes: 30\nurgency_score: 3\ncategory: "Work"\ntags: []\ndue_date: "2026-12-04"\nassignee: "self"\nzap_id: 42\ncustom:\n  - a\n---\nTime: 16:45\n\nnotes here\n`;
    const t = parseTaskFile('/Projects/Work/X.md', src, () => 'x');
    expect(t.due_time).toBe('16:45');
    expect(t.project).toBe('Work');
    expect(t.notes).toBe('notes here');
    const out = serializeTask({ ...t, energy_level: 'low', rank: 'V' });
    expect(out.includes('due_time: "16:45"')).toBe(true);
    expect(out.includes('zap_id: 42')).toBe(true);
    expect(out.includes('  - a')).toBe(true);
    expect(out.includes('Time:')).toBe(false);
    expect(isTaskContent(out)).toBe(true);
    expect(isTaskContent('# Q3 strategy\n\ntext')).toBe(false);
  });
  it('projects live under /Projects', () => {
    expect(uniquePath('Work', 'Deck', new Set())).toBe('/Projects/Work/Deck.md');
    expect(uniquePath('Inbox', 'Deck', new Set())).toBe('/Inbox/Deck.md');
  });
});

describe('recurrence', () => {
  it('next copy after today, not a backlog', () => {
    expect(nextOccurrence('daily', '2026-11-30', NOW)).toBe('2026-12-04');
    expect(nextOccurrence('weekly:mon', '2026-11-23', NOW)).toBe('2026-12-07');
    expect(nextOccurrence('monthly:15', '2026-11-15', NOW)).toBe('2026-12-15');
    expect(nextOccurrence('weekdays', null, new Date(2026, 11, 4))).toBe('2026-12-07');
    expect(describeRec('weekly:mon,thu')).toBe('Repeats weekly on Mon, Thu');
  });
  it('detects repeats', () => {
    expect(suggestRec('Pay rent')).toBe('monthly');
    expect(suggestRec('Take the bins out')).toBe('weekly');
    // A title that starts with its rhythm: offered as a repeat (quick add keeps it as the name).
    expect(suggestRec('Daily please ensure you put work towards the systematic review')).toBe('daily');
    expect(suggestRec('Weekly report to Sam')).toBe('weekly');
    expect(suggestRec('Daily standup notes')).toBe('weekdays');
    expect(suggestRec('Review the daily log')).toBeNull();
    const fridays = [new Date(2026, 10, 13), new Date(2026, 10, 20), new Date(2026, 10, 27)];
    expect(patternFromHistory(fridays)).toBe('weekly:fri');
  });
});

describe('rank', () => {
  it('keys sort between neighbours', () => {
    const keys = rankAll(5);
    const mid = keyBetween(keys[1], keys[2]);
    expect(mid > keys[1] && mid < keys[2]).toBe(true);
    const top = keyBetween(null, keys[0]);
    expect(top < keys[0]).toBe(true);
    const a = { rank: null, id: 'mh0000000aaaaaa', path: '/a' };
    const b = { rank: 'V', id: 'zzz', path: '/b' };
    expect(compareRank(a, b) > 0).toBe(true);
  });
});

const task = (o: Partial<Task>): Task => ({ id: 'mic4x2k1q3f9a1c', title: 'T', status: 'todo', estimated_minutes: 30, urgency_score: 3, category: 'Admin', tags: [], due_date: null, assignee: 'self', path: '/Inbox/T.md', project: 'Inbox', notes: '', subtasks: [], ...o });

describe('planner', () => {
  it('planned groups and energy slump', () => {
    const g = plannedGroups([task({ due_date: '2026-12-01', path: '/a' }), task({ due_date: '2026-12-04', path: '/b' }), task({ due_date: '2027-01-10', path: '/c' })], NOW);
    expect(g.map((x) => x.group)).toEqual(['Overdue', 'Tomorrow', 'Later']);
    const slump = new Date(2026, 11, 3, 14, 30);
    const r = routeByEnergy([task({ energy_level: 'high', path: '/h' }), task({ energy_level: 'low', path: '/l' }), task({ energy_level: 'high', urgency_score: 5, path: '/u' })], slump);
    expect(r.saved.map((t) => t.path)).toEqual(['/h']);
  });
  it('reminders, decay, zen', () => {
    const r = reminderAt(task({ due_date: '2026-12-04', due_time: '16:45' }), 10)!;
    expect(r.getHours() * 60 + r.getMinutes()).toBe(16 * 60 + 35);
    expect(reminderAt(task({ due_date: '2026-12-04', due_time: '16:45', reminder: '-30m' }), 10)!.getMinutes()).toBe(15);
    expect(decayStage(task({}), new Date(2026, 10, 25), NOW)).toBe(7);
    expect(decayStage(task({ recurrence: 'daily' }), new Date(2026, 10, 1), NOW)).toBe(0);
    expect(zenShouldBeOn(31, false)).toBe(true);
    expect(zenShouldBeOn(27, true)).toBe(true);
    expect(zenShouldBeOn(24, true)).toBe(false);
  });
});

describe('notes, history, share, templates', () => {
  it('wiki links', () => {
    const l = parseLinks('See [[Q3 Strategy#Budget|the plan]] and [[Notes]]');
    expect(l[0].target).toBe('Q3 Strategy');
    expect(l[0].heading).toBe('Budget');
    expect(l[0].alias).toBe('the plan');
    expect(l[1].target).toBe('Notes');
  });
  it('history merge is a union', () => {
    const a = '{"t":1,"type":"created"}\n{"t":3,"type":"edited"}\n';
    const b = '{"t":1,"type":"created"}\n{"t":2,"type":"today"}\n';
    expect(mergeLogs(a, b)).toBe('{"t":1,"type":"created"}\n{"t":2,"type":"today"}\n{"t":3,"type":"edited"}\n');
  });
  it('share strips private keys; import gets a fresh id', () => {
    const md = shareMarkdown(task({ reminder: '0', rank: 'V', assignee: 'sam' }));
    expect(md.includes('reminder')).toBe(false);
    expect(md.includes('rank')).toBe(false);
    expect(importShared(md, 'T.md').id === 'mic4x2k1q3f9a1c').toBe(false);
  });
  it('templates resolve relative dates', () => {
    const f = serializeTask({ ...task({ title: 'Book venue' }), notes: 'Due: +3d' });
    const { tasks } = instantiateTemplate([{ path: '/Templates/Event/Book venue.md', content: f }], '2026-12-10');
    expect(tasks[0].due_date).toBe('2026-12-13');
    expect(tasks[0].notes).toBe('');
  });
});

import { looksLikeEvent, normalizeSpoken } from '../src/core';

describe('more edge cases', () => {
  // NOW = Thu 3 Dec 2026, 10:00
  it('booking and arranging: the date is what it is for', () => {
    const r = p('book a table for Friday 7pm');
    expect(r.due_date).toBe('2026-12-03');
    expect(r.subjectDate).toBe('2026-12-04');
    expect(r.title).toBe('book a table for Friday 7pm');
  });
  it('possessive dates describe the subject', () => {
    const r = p("prepare for tomorrow's meeting");
    expect(r.due_date).toBe('2026-12-03');
    expect(r.title).toBe("prepare for tomorrow's meeting");
  });
  it('prep for an event is a deadline, not the event', () => {
    const r = p('prepare slides for the meeting friday 10am');
    expect(looksLikeEvent('prepare slides for the meeting friday 10am', r)).toBe(false);
    expect(r.due_date).toBe('2026-12-04');
  });
  it('the Nth, weekend, fortnight, next month', () => {
    expect(p('pay rent on the 1st').due_date).toBe('2027-01-01');
    expect(p('invoice by the 15th').due_date).toBe('2026-12-15');
    expect(p('clean the car this weekend').due_date).toBe('2026-12-05');
    expect(p('clean the car next weekend').due_date).toBe('2026-12-12');
    expect(p('dentist checkup in a fortnight').due_date).toBe('2026-12-17');
    expect(p('review budget next month').due_date).toBe('2027-01-01');
  });
  it('times: 1700, half past, lunchtime, end of day, past times move to tomorrow', () => {
    expect(p('call bank at 1700').time).toBe('17:00');
    expect(p('pick up kids at half past 3').time).toBe('15:30');
    expect(p('standup quarter to 10 tomorrow').time).toBe('09:45');
    const l = p('ring Ana at lunchtime');
    expect(l.time).toBe('12:30');
    expect(l.approxTime).toBe(true);
    expect(p('send the report end of day').due_date).toBe('2026-12-03');
    expect(p('send the report eod').time).toBe('17:00');
    expect(p('call Sam at 9am').due_date).toBe('2026-12-04'); // 09:00 already passed at 10:00
    expect(p('Lunch with Ana Friday').title).toBe('Lunch with Ana');
    expect(p('call Sam at 11am').due_date).toBe('2026-12-03');
  });
  it('repeats: every other Tuesday, Mondays, weekends', () => {
    const r = p('bins every other tuesday');
    expect(r.recurrence).toBe('every:2w');
    expect(r.due_date).toBe('2026-12-08');
    expect(p('gym on mondays and thursdays').recurrence).toBe('weekly:mon,thu');
    expect(p('long run every weekend').recurrence).toBe('weekly:sat,sun');
  });
  it('spoken numbers from the offline voice engine', () => {
    expect(normalizeSpoken('meeting tomorrow at four thirty p m')).toBe('meeting tomorrow at 4:30pm');
    expect(p(normalizeSpoken('meeting tomorrow at four thirty p m')).time).toBe('16:30');
    expect(p(normalizeSpoken('call mum at seven')).time).toBe('19:00');
    expect(p(normalizeSpoken('meeting at four thirty')).time).toBe('16:30');
    expect(p(normalizeSpoken('dentist december third at ten am')).due_date).toBe('2026-12-03');
    expect(p(normalizeSpoken('pay rent on the first of january')).due_date).toBe('2027-01-01');
    expect(normalizeSpoken('buy two apples')).toBe('buy two apples');
  });
});

describe('ambiguous dates get a quick check', () => {
  it('plan food for tomorrow → today, with tomorrow offered', () => {
    const r = p('plan food for tomorrow');
    expect(r.due_date).toBe('2026-12-03');
    expect(r.title).toBe('plan food for tomorrow');
    expect(r.ambiguous!.map((o) => o.due)).toEqual(['2026-12-03', '2026-12-04']);
  });
  it('report for Friday → Friday, with today offered', () => {
    const r = p('report for Friday');
    expect(r.due_date).toBe('2026-12-04');
    expect(r.ambiguous!.map((o) => o.label)).toEqual(['Tomorrow', 'Today']);
  });
  it('clear dates are not ambiguous', () => {
    expect(p('dentist friday 10am').ambiguous).toBe(null);
    expect(p('buy milk tomorrow').ambiguous).toBe(null);
  });
  it('a time that already passed offers today too', () => {
    expect(p('call Sam at 9am').ambiguous!.map((o) => o.label)).toEqual(['Tomorrow', 'Today']);
  });
});

import { blockedPaths, derivePipeline, habitSummary, horizon, isSnoozed, mergeJournals, parseHabits, parseJournal, parseMilestone, dueSpawns, parsePrep, EVENT_TEMPLATES, serializeHabits, streak, suggestChips, zip } from '../src/core';

describe('round 3', () => {
  it('chips round-trip in YAML', () => {
    const t = { ...task({}), chips: [{ type: 'contact' as const, name: 'Sarah', uri: 'tel:+123456789' }, { type: 'meeting' as const, name: 'Sync', uri: 'https://zoom.us/j/123' }] };
    const back = parseTaskFile('/Inbox/T.md', serializeTask(t), () => 'x');
    expect(back.chips).toEqual(t.chips);
  });
  it('pipeline mirror and dependencies', () => {
    expect(derivePipeline(task({ due_date: '2026-12-03' }), new Set(), NOW)).toBe('today');
    expect(derivePipeline(task({}), new Set(), NOW)).toBe('inbox');
    const a = task({ id: 'a', path: '/a' });
    const b = task({ id: 'b', path: '/b', blocked_by: ['a'] });
    expect([...blockedPaths([a, b])]).toEqual(['/b']);
    expect(blockedPaths([{ ...a, status: 'done' }, b]).size).toBe(0);
  });
  it('snooze', () => {
    expect(isSnoozed({ snoozed_until: '2026-12-04T09:00:00+00:00' }, NOW)).toBe(true);
    expect(isSnoozed({ snoozed_until: '2026-12-02T09:00:00+00:00' }, NOW)).toBe(false);
  });
  it('nth weekday recurrence', () => {
    expect(p('book club every 3rd tuesday').recurrence).toBe('monthly:3tue');
    expect(p('pay card the last friday of the month').recurrence).toBe('monthly:-1fri');
    expect(nextOccurrence('monthly:3tue', '2026-11-17', NOW)).toBe('2026-12-15');
    expect(nextOccurrence('monthly:-1fri', null, NOW)).toBe('2026-12-25');
    expect(nextOccurrence('every:3mo', '2026-11-10', NOW)).toBe('2027-02-10');
    expect(nextOccurrence('yearly:02-15', null, NOW)).toBe('2027-02-15');
  });
  it('habits: streaks, merge, summary', () => {
    const habits = parseHabits(serializeHabits([{ id: 'workout', name: 'Workout', icon: '💪', kind: 'bool', target: 1, unit: '', step: 1, days: [0, 1, 2, 3, 4, 5, 6] }]));
    expect(habits[0].id).toBe('workout');
    const logs = new Map<string, ReturnType<typeof parseJournal>>();
    for (const d of ['2026-11-30', '2026-12-01', '2026-12-02']) logs.set(d, { date: d, habits: { workout: true }, note: '' });
    expect(streak(habits[0], logs, NOW).current).toBe(3);
    expect(habitSummary(habits, logs, NOW)).toBe('Workout: 3-day streak');
    const merged = parseJournal('/Journals/2026-12-03.md', mergeJournals('---\ndate: "2026-12-03"\nhabits:\n  water: 32\n  workout: false\n---\n', '---\ndate: "2026-12-03"\nhabits:\n  water: 64\n  workout: true\n---\n'));
    expect(merged.habits).toEqual({ water: 64, workout: true });
  });
  it('milestones: horizon and T-minus spawns', () => {
    const m = parseMilestone('/Events/Moms_60th_Birthday.md', '---\ntype: "milestone"\nevent_date: "2026-12-12"\nrecurrence: "yearly"\nauto_trigger_tasks: true\nicon: "🎂"\n---\n', NOW)!;
    expect(m.template).toBe('Birthday');
    expect(horizon([m], NOW)[0].label).toBe('9 days');
    const steps = parsePrep(EVENT_TEMPLATES.Birthday, m.title);
    expect(dueSpawns(m, steps, NOW).length).toBe(0);
    expect(dueSpawns(m, steps, new Date(2026, 11, 5)).map((x) => x.id)).toEqual(['ev-moms-60th-birthday-2026-0']);
  });
  it('chip suggestions and zip', () => {
    const c = suggestChips('join https://zoom.us/j/123 or call +44 7700 900123');
    expect(c.map((x) => x.type)).toEqual(['meeting', 'contact']);
    const z = zip([{ name: 'a.md', content: 'hi' }]);
    expect(z[0]).toBe(0x50);
  });
});
