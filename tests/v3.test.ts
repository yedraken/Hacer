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
