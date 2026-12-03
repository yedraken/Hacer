import { describe, expect, it } from 'vitest';
import {
  boardColumns,
  buildTask,
  classifyHold,
  extractTags,
  fileStem,
  joinBody,
  listView,
  normalizeTitle,
  parseTaskFile,
  serializeTask,
  splitBody,
  stage1,
  topQuickWins,
  uniquePath,
  type Task,
} from '../src/core';

const SPEC_EXAMPLE = `---
id: 1a2b3c
title: "Call Dave regarding the invoice"
status: "todo"
estimated_minutes: 5
urgency_score: 5
category: "Admin"
tags: ["@dave", "finance"]
due_date: "2026-12-05"
assignee: "self"
---
Any additional task notes go here.

- [x] Find the invoice number
- [ ] Ring Dave
`;

const fid = () => 'gen123';

describe('frontmatter (spec §2)', () => {
  it('parses the spec example file', () => {
    const t = parseTaskFile('/Inbox/Call Dave.md', SPEC_EXAMPLE, fid);
    expect(t.id).toBe('1a2b3c');
    expect(t.title).toBe('Call Dave regarding the invoice');
    expect(t.status).toBe('todo');
    expect(t.estimated_minutes).toBe(5);
    expect(t.urgency_score).toBe(5);
    expect(t.category).toBe('Admin');
    expect(t.tags).toEqual(['@dave', 'finance']);
    expect(t.due_date).toBe('2026-12-05');
    expect(t.assignee).toBe('self');
    expect(t.project).toBe('Inbox');
    expect(t.notes).toBe('Any additional task notes go here.');
    expect(t.subtasks).toEqual([
      { text: 'Find the invoice number', done: true },
      { text: 'Ring Dave', done: false },
    ]);
  });
  it('round-trips through serialize', () => {
    const t = parseTaskFile('/Work/Clients/x.md', SPEC_EXAMPLE, fid);
    const again = parseTaskFile('/Work/Clients/x.md', serializeTask(t), fid);
    expect(again).toEqual(t);
    expect(again.project).toBe('Work/Clients');
  });
  it('is lenient with hand-written files (block lists, bare strings, odd values)', () => {
    const t = parseTaskFile(
      '/Home/Fix tap.md',
      `---\ntitle: Fix the tap\nstatus: Doing\nestimated_minutes: 40\nurgency_score: 9\ncategory: home\ntags:\n  - plumbing\n  - "@sam"\ndue_date: tomorrow\n---\n`,
      fid,
    );
    expect(t.id).toBe('gen123');
    expect(t.status).toBe('doing');
    expect(t.estimated_minutes).toBe(30);
    expect(t.urgency_score).toBe(5);
    expect(t.category).toBe('Home');
    expect(t.tags).toEqual(['plumbing', '@sam']);
    expect(t.due_date).toBeNull();
  });
  it('a file with no frontmatter becomes a task named after the file', () => {
    const t = parseTaskFile('/Inbox/Buy milk.md', 'semi-skimmed', fid);
    expect(t.title).toBe('Buy milk');
    expect(t.notes).toBe('semi-skimmed');
  });
  it('quotes titles safely', () => {
    const t = { ...parseTaskFile('/Inbox/a.md', SPEC_EXAMPLE, fid), title: 'Say "hi": now # really' };
    expect(parseTaskFile('/Inbox/a.md', serializeTask(t), fid).title).toBe('Say "hi": now # really');
  });
});

describe('sub-tasks', () => {
  it('splits and joins body', () => {
    const b = splitBody('Notes line\n- [ ] one\n* [X] two\nmore notes');
    expect(b.notes).toBe('Notes line\nmore notes');
    expect(b.subtasks).toEqual([
      { text: 'one', done: false },
      { text: 'two', done: true },
    ]);
    expect(joinBody('N', [{ text: 'a', done: true }])).toBe('N\n\n- [x] a');
  });
});

describe('stage 1 (spec §3, exact lists)', () => {
  it('Admin words → 5 min', () => {
    expect(stage1('Call Dave about the invoice')?.estimated_minutes).toBe(5);
    expect(stage1('Forward the PDF to Sam')?.category).toBe('Admin');
  });
  it('Home words → 15 min', () => {
    expect(stage1('do the dishes')).toEqual({ category: 'Home', estimated_minutes: 15, urgency_score: 3, tags: [] });
  });
  it('whole words only; words outside the lists go to stage 2', () => {
    expect(stage1('Recall faulty units')).toBeNull();
    expect(stage1('Book dentist')).toBeNull();
    expect(stage1('sweep the yard')).toBeNull();
  });
  it('urgency words and tags', () => {
    expect(stage1('Email @Dave the invoice today #finance')).toEqual({ category: 'Admin', estimated_minutes: 5, urgency_score: 4, tags: ['@dave', 'finance'] });
    expect(extractTags('no tags here')).toEqual([]);
  });
});

describe('files', () => {
  it('makes safe, unique file names', () => {
    expect(fileStem('What? Now: <fast>/slow.')).toBe('What Now fast slow');
    const taken = new Set(['/inbox/call dave.md']);
    expect(uniquePath('Inbox', 'Call Dave', taken)).toBe('/Inbox/Call Dave (2).md');
  });
  it('builds a todo task in Inbox', () => {
    const r = buildTask('remind me to call Dave', { estimated_minutes: 5, category: 'Admin', urgency_score: 3, tags: [] }, { taken: new Set(), source: 'typed' })!;
    expect(r.task.path).toBe('/Inbox/Call Dave.md');
    expect(r.task.status).toBe('todo');
    expect(r.content.startsWith('---\nid: ')).toBe(true);
  });
  it('normalises lead-ins', () => {
    expect(normalizeTitle("Don't forget to pay rent")).toBe('Pay rent');
  });
});

describe('views (spec §4)', () => {
  const mk = (title: string, mins: 5 | 15 | 30 | 60 | 120, urg: number, status: Task['status'] = 'todo'): Task => ({
    ...parseTaskFile(`/Inbox/${title}.md`, '', () => title),
    title,
    estimated_minutes: mins,
    urgency_score: urg,
    status,
  });
  const tasks = [mk('a', 30, 5), mk('b', 5, 2), mk('c', 15, 5), mk('d', 5, 4), mk('e', 120, 5), mk('f', 5, 4, 'done'), mk('g', 30, 3, 'doing')];
  it('pins quick wins; sorts urgency desc then minutes asc; hides done', () => {
    const v = listView(tasks);
    expect(v.quick.map((t) => t.title)).toEqual(['d', 'b']);
    expect(v.rest.map((t) => t.title)).toEqual(['c', 'a', 'e', 'g']);
  });
  it('board columns by status', () => {
    const c = boardColumns(tasks);
    expect(c.done.map((t) => t.title)).toEqual(['f']);
    expect(c.doing.map((t) => t.title)).toEqual(['g']);
    expect(c.todo).toHaveLength(5);
  });
  it('tray top 3', () => {
    expect(topQuickWins(tasks).map((t) => t.title)).toEqual(['d', 'b']);
  });
});

describe('hold-to-talk', () => {
  it('classifies', () => {
    expect(classifyHold(200, false)).toBe('tap');
    expect(classifyHold(900, false)).toBe('record');
    expect(classifyHold(900, true)).toBe('cancel');
  });
});

import { parseQuickAdd } from '../src/core';

describe('quick-add grammar', () => {
  const now = new Date(2026, 11, 3, 16, 0); // Thu 3 Dec 2026
  const p = (s: string) => parseQuickAdd(s, now);
  it('the example: "Create a budget due tomorrow #finance"', () => {
    expect(pick(p('Create a budget due tomorrow #finance'))).toEqual({ title: 'Create a budget', due_date: '2026-12-04', time: null, tags: ['finance'], project: null, urgency: null, minutes: null });
  });
  it('weekdays, next weekday, relative days', () => {
    expect(p('Pay rent by Friday').due_date).toBe('2026-12-04');
    expect(p('Pay rent next Friday').due_date).toBe('2026-12-11');
    expect(p('Dentist on Monday').due_date).toBe('2026-12-07');
    expect(p('Renew passport in 3 days').due_date).toBe('2026-12-06');
    expect(p('Plan trip next week').due_date).toBe('2026-12-07');
    expect(p('Send report end of month').due_date).toBe('2026-12-31');
  });
  it('dates with months and slashes (UK day first), past dates roll to next year', () => {
    expect(p('Book flights 12 Dec').due_date).toBe('2026-12-12');
    expect(p('Book flights Jan 5th').due_date).toBe('2027-01-05');
    expect(p('Tax return 31/01').due_date).toBe('2027-01-31');
    expect(p('Thing 2026-12-25').due_date).toBe('2026-12-25');
    expect(parseQuickAdd('Thing 01/31', now, 'en-US').due_date).toBe('2027-01-31');
  });
  it('people, projects, priority, time', () => {
    const r = p('Call @dave about the invoice today +Work/Clients !5 ~45m');
    expect(r.title).toBe('Call Dave about the invoice');
    expect(r.tags).toEqual(['@dave']);
    expect(r.project).toBe('Work/Clients');
    expect(r.urgency).toBe(5);
    expect(r.minutes).toBe(60);
    expect(r.due_date).toBe('2026-12-03');
  });
  it('leaves ordinary text alone', () => {
    expect(pick(p('Read chapter 4 of the novel'))).toEqual({ title: 'Read chapter 4 of the novel', due_date: null, time: null, tags: [], project: null, urgency: null, minutes: null });
    expect(p('Fix the monitor stand').due_date).toBeNull();
  });
});

import { afterWakePhrase, normalizeSpoken } from '../src/core';

describe('voice helpers', () => {
  it('turns spoken hashtags into tags', () => {
    expect(normalizeSpoken('create a budget due tomorrow hashtag finance')).toBe('create a budget due tomorrow #finance');
    expect(parseQuickAdd(normalizeSpoken('create a budget due tomorrow hash tag Finance'), new Date(2026, 11, 3)).tags).toEqual(['finance']);
  });
  it('finds text after the wake phrase', () => {
    expect(afterWakePhrase('Hey notebook, buy milk tomorrow', 'hey notebook')).toBe('buy milk tomorrow');
    expect(afterWakePhrase('um hey notebook call Sam', 'Hey Notebook')).toBe('call Sam');
    expect(afterWakePhrase('hey notebook', 'hey notebook')).toBe('');
    expect(afterWakePhrase('just chatting', 'hey notebook')).toBeNull();
  });
});

import { lockedTasks, moveInOrder, parseBreakdown, parseProjectMeta, serializeProjectMeta, todayHasRoom, todayTasks, widgetSnapshot } from '../src/core';

describe('GTD (spec §8)', () => {
  const now = new Date(2026, 11, 3, 10);
  const mk = (title: string, extra: Partial<Task> = {}): Task => ({ ...parseTaskFile(`/${extra.project ?? 'Inbox'}/${title}.md`, '', () => title), title, ...extra });
  it('Today = due today or overdue, not done; limit check', () => {
    const ts = [mk('a', { due_date: '2026-12-03' }), mk('b', { due_date: '2026-12-01' }), mk('c', { due_date: '2026-12-04' }), mk('d', { due_date: '2026-12-03', status: 'done' })];
    expect(todayTasks(ts, now).map((t) => t.title)).toEqual(['a', 'b']);
    expect(todayHasRoom(ts, 3, now)).toBe(true);
    expect(todayHasRoom(ts, 2, now)).toBe(false);
    expect(todayHasRoom(ts, 2, now, '/Inbox/a.md')).toBe(true);
  });
  it('project meta round-trips (flow + order)', () => {
    const m = parseProjectMeta(serializeProjectMeta({ flow: 'sequential', order: ['x1', 'y2'] }));
    expect(m).toEqual({ flow: 'sequential', order: ['x1', 'y2'], goal_date: null, color: null });
    expect(parseProjectMeta('flow: sequential\norder:\n  - a\n  - "b"\n')).toEqual({ flow: 'sequential', order: ['a', 'b'], goal_date: null, color: null });
    expect(parseProjectMeta('')).toEqual({ flow: 'parallel', order: [], goal_date: null, color: null });
  });
  it('sequential projects lock all but the first unfinished task', () => {
    const ts = [mk('one', { project: 'Move', id: 'i1', status: 'done' }), mk('two', { project: 'Move', id: 'i2' }), mk('three', { project: 'Move', id: 'i3' }), mk('free', { project: 'Inbox', id: 'i4' })];
    const locked = lockedTasks(ts, { Move: { flow: 'sequential', order: ['i1', 'i2', 'i3'] } });
    expect([...locked]).toEqual(['/Move/three.md']);
    expect(lockedTasks(ts, { Move: { flow: 'parallel', order: [] } }).size).toBe(0);
    expect(moveInOrder({ flow: 'sequential', order: ['i1', 'i2', 'i3'] }, ['i1', 'i2', 'i3'], 'i3', -1).order).toEqual(['i1', 'i3', 'i2']);
  });
});

describe('AI breakdown parsing (spec §7)', () => {
  it('takes a JSON array, strips list markers, max 5', () => {
    expect(parseBreakdown('["Gather receipts","Open the spreadsheet","Fill in income"]')).toEqual(['Gather receipts', 'Open the spreadsheet', 'Fill in income']);
    expect(parseBreakdown('```json\n["- [ ] a", "1. b", "c", "d", "e", "f"]\n```')).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(parseBreakdown('Sure! Here you go')).toBeNull();
  });
});

describe('widget snapshot (spec §9)', () => {
  it('top tasks respect the focus limit and sequence locks', () => {
    const now = new Date(2026, 11, 3, 10);
    const mk = (title: string, extra: Partial<Task> = {}): Task => ({ ...parseTaskFile(`/${extra.project ?? 'Inbox'}/${title}.md`, '', () => title), title, ...extra });
    const ts = [mk('later', { urgency_score: 5 }), mk('today', { urgency_score: 2, due_date: '2026-12-03' }), mk('locked', { project: 'P', id: 'b', urgency_score: 5 }), mk('first', { project: 'P', id: 'a', urgency_score: 1 })];
    const s = widgetSnapshot(ts, { P: { flow: 'sequential', order: ['a', 'b'] } }, 1, now);
    expect(s.top.map((t) => t.title)).toEqual(['today']);
    expect(widgetSnapshot(ts, { P: { flow: 'sequential', order: ['a', 'b'] } }, 5, now).top.map((t) => t.title)).toEqual(['today', 'later', 'first']);
    expect(s.projects).toEqual([{ name: 'Inbox', open: 2, flow: 'parallel' }, { name: 'P', open: 1, flow: 'sequential' }]);
  });
});

import { agoLabel, createdAt, newId } from '../src/core';

describe('created-ago from id', () => {
  it('ids carry their creation time', () => {
    const t = Date.UTC(2026, 11, 3, 12);
    const id = newId(t);
    expect(id.length).toBe(15);
    expect(createdAt(id)?.getTime()).toBe(t);
    expect(createdAt('1a2b3c')).toBeNull();
    expect(createdAt('a1b2c3d4e5f6')).toBeNull();
  });
  it('labels', () => {
    const now = new Date(2026, 11, 3, 12);
    expect(agoLabel(new Date(2026, 11, 3, 11, 50), now)).toBe('10 min ago');
    expect(agoLabel(new Date(2026, 11, 2, 12), now)).toBe('yesterday');
    expect(agoLabel(new Date(2026, 10, 26, 12), now)).toBe('7 days ago');
    expect(agoLabel(new Date(2026, 9, 3, 12), now)).toBe('2 months ago');
  });
});

import { buildIcs, eventSpan, googleCalendarUrl, looksLikeEvent, timeOf } from '../src/core';

const pick = (r: ReturnType<typeof parseQuickAdd>) => ({ title: r.title, due_date: r.due_date, time: r.time, tags: r.tags, project: r.project, urgency: r.urgency, minutes: r.minutes });

describe('calendar', () => {
  const now = new Date(2026, 11, 3, 10);
  const p = (s: string) => parseQuickAdd(s, now);
  it('parses times of day', () => {
    expect(pick(p('Dentist tomorrow at 3pm'))).toEqual({ title: 'Dentist', due_date: '2026-12-04', time: '15:00', tags: [], project: null, urgency: null, minutes: null });
    expect(p('Standup 9:30am Monday').time).toBe('09:30');
    expect(p('Call Sam at 15:45').time).toBe('15:45');
    expect(p('Lunch with Ana Friday noon').time).toBe('12:00');
    expect(p('Pick up kids at 3').time).toBe('15:00');
    expect(p('Read chapter 4').time).toBeNull();
    expect(p('Book flights 12 Dec').time).toBeNull();
  });
  it('judges events', () => {
    const j = (s: string) => looksLikeEvent(s, p(s));
    expect(j('Dentist tomorrow at 3pm')).toBe(true);
    expect(j('Meeting with Sam Friday 10:00')).toBe(true);
    expect(j('Lunch with Ana Friday')).toBe(false);
    expect(j('Doctor appointment 12 Dec')).toBe(true);
    expect(j('Buy milk tomorrow')).toBe(false);
    expect(j('Email the report by Friday')).toBe(false);
  });
  it('reads an old Time: line into due_time', () => {
    expect(timeOf(parseTaskFile('/Inbox/x.md', '---\nstatus: todo\n---\nTime: 9:05\n\nx', () => 'i'))).toBe('09:05');
  });
  const mk = (title: string, extra: Partial<Task>): Task => ({ ...parseTaskFile(`/Inbox/${title}.md`, '', () => 'id' + title.length), title, ...extra });
  it('builds valid iCalendar', () => {
    const ev = mk('Dentist, check-up', { due_date: '2026-12-04', due_time: '15:00', estimated_minutes: 30, tags: ['event'] });
    const todo = mk('Pay rent', { due_date: '2026-12-05' });
    const ics = buildIcs([ev, todo], { scope: 'dated', now: new Date(Date.UTC(2026, 11, 3)) });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics).toContain('SUMMARY:Dentist\\, check-up');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261205');
    expect(ics).toContain('DTEND;VALUE=DATE:20261206');
    expect(ics.split('BEGIN:VEVENT').length - 1).toBe(2);
    expect(buildIcs([ev, todo], { scope: 'events' }).split('BEGIN:VEVENT').length - 1).toBe(1);
    expect(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    const span = eventSpan(ev)!;
    expect(span.end.getTime() - span.start.getTime()).toBe(30 * 60_000);
    expect(googleCalendarUrl(ev)!.startsWith('https://calendar.google.com/calendar/render?action=TEMPLATE')).toBe(true);
  });
});
