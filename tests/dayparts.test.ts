// Loose times: "before I sleep", "by the end of the day", "after lunch". The words, the file, and what
// Today, reminders, the roll-over and the calendar do with them.
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_DAY_TIMES, isPastDue, looksLikeEvent, missedTasks, newId, nextOneThing, normalizeSpoken, parseAssistantReply, parseQuickAdd, parseTaskFile, planToday, plannedGroups,
  reminderAt, rolloverCandidates, rowsToDrafts, serializeTask, setDayTimes, tasksToRows, todayHasRoom, type Task,
} from '../src/core';

const DAY = '2026-12-22'; // a Tuesday
const p = (s: string, at = `${DAY}T10:00`) => parseQuickAdd(s, new Date(at));
const idAt = (iso: string) => newId(new Date(iso).getTime());
const task = (o: Partial<Task>): Task => ({ ...parseTaskFile('/Inbox/T.md', '', () => 'x'), title: 'T', path: `/Inbox/${o.title ?? 'T'}.md`, ...o });

describe('the words', () => {
  it.each([
    ['take the bins out before I sleep', 'take the bins out', 'before_bed'],
    ['take the bins out before i go to bed', 'take the bins out', 'before_bed'],
    ["lock up before I'm asleep", 'lock up', 'before_bed'],
    ['lock up b4 bed', 'lock up', 'before_bed'],
    ['before bed, take tablets', 'take tablets', 'before_bed'],
    ['call mum before the end of the day', 'call mum', 'end_of_day'],
    ['call mum by end of today', 'call mum', 'end_of_day'],
    ['call mum before the day is over', 'call mum', 'end_of_day'],
    ['book flights before tomorrow', 'book flights', 'end_of_day'],
    ['send invoice EOD', 'send invoice', 'end_of_work'],
    ['send invoice by close of business', 'send invoice', 'end_of_work'],
    ['wash up tonight', 'wash up', 'tonight'],
    // The words say more than the part of the day does, so they stay in the title.
    ['take tablets after lunch', 'take tablets after lunch', 'afternoon'],
    ['reply to Jo when I get home', 'reply to Jo when I get home', 'evening'],
  ])('%s', (text, title, part) => expect(p(text)).toMatchObject({ title, part, due_date: DAY }));

  it('any time today is by the end of the day', () => {
    for (const s of ['text Dave at some point today', 'text Dave sometime today', 'text Dave later today', 'text Dave later on', 'text Dave during the day']) expect(p(s)).toMatchObject({ title: 'text Dave', due_date: DAY, part: 'end_of_day' });
    expect(p('text Dave at some point on Friday')).toMatchObject({ title: 'text Dave', due_date: '2026-12-25', part: 'end_of_day' });
    expect(p('text Dave today')).toMatchObject({ due_date: DAY, time: null, part: null });
    expect(p('text Dave asap')).toMatchObject({ title: 'text Dave', due_date: DAY, urgency: 4 });
  });

  it('another day still wins', () => {
    expect(p('pack bag tomorrow before bed')).toMatchObject({ title: 'pack bag', due_date: '2026-12-23', part: 'before_bed' });
    expect(p('send invoice eod tomorrow')).toMatchObject({ title: 'send invoice', due_date: '2026-12-23' });
    expect(p('send invoice by the end of Friday')).toMatchObject({ title: 'send invoice', due_date: '2026-12-25', part: 'end_of_day' });
    expect(p('take tablets every night before bed')).toMatchObject({ title: 'take tablets', recurrence: 'daily', part: 'before_bed', due_date: null });
  });

  it('typed late: still today, never tomorrow', () => {
    expect(p('take bins out before I sleep', `${DAY}T22:42`).due_date).toBe(DAY);
    expect(p('finish by the end of the day', `${DAY}T22:42`).due_date).toBe(DAY);
    // Past midnight and still up: it's still last night.
    expect(p('take bins out before I sleep', '2026-12-23T00:30').due_date).toBe(DAY);
    // "In the morning", said at night, is tomorrow.
    expect(p('do it in the morning', `${DAY}T22:42`).due_date).toBe('2026-12-23');
  });

  it('names and other meanings are left alone', () => {
    for (const s of ['read end of day report', 'eod report', 'write bedtime story', 'put lamp by bed', 'buy a bed', 'plan before bed routine', 'raise prices by 5', 'read later', 'email Ana 2 days later', 'buy Christmas cards', 'buy dinner'])
      expect(p(s), s).toMatchObject({ title: s, due_date: null, part: null });
  });

  it('what a message is about, and when to send it', () => {
    expect(p('call Dave about the invoice before I sleep')).toMatchObject({ title: 'call Dave about the invoice', part: 'before_bed' });
    expect(p("tell Sam that I'll be home before bed").title).toBe("tell Sam that I'll be home before bed");
  });

  it('other vague dates and times', () => {
    expect(p('fix it in a few days').due_date).toBe('2026-12-25');
    expect(p('post card before the weekend').due_date).toBe('2026-12-25');
    expect(p('post card after the weekend').due_date).toBe('2026-12-28');
    expect(p('post card late next week').due_date).toBe('2027-01-01');
    expect(p('post card before Christmas').due_date).toBe('2026-12-24');
    expect(p('do it before 5pm')).toMatchObject({ title: 'do it', time: '17:00', part: null });
    expect(p('do it around 4ish')).toMatchObject({ title: 'do it', time: '16:00', approxTime: true });
    expect(p('do it between 2 and 4pm')).toMatchObject({ title: 'do it', time: '14:00', duration: null });
    expect(p('do it within the hour')).toMatchObject({ title: 'do it', time: '11:00', fromNow: true });
    expect(p(normalizeSpoken('do it before five'))).toMatchObject({ title: 'do it', time: '17:00' });
  });
});

describe('the app', () => {
  afterEach(() => setDayTimes(undefined));
  const bed = (o: Partial<Task> = {}) => task({ title: 'bins', due_date: DAY, due_part: 'before_bed', ...o });

  it('is kept in the file; an exact time replaces it', () => {
    const src = serializeTask(bed());
    expect(src).toContain('due_part: "before_bed"');
    expect(parseTaskFile('/Inbox/bins.md', src, () => 'x')).toMatchObject({ due_part: 'before_bed', due_time: null });
    expect(parseTaskFile('/Inbox/bins.md', src.replace('due_part', 'due_time: "21:00"\ndue_part'), () => 'x')).toMatchObject({ due_part: null, due_time: '21:00' });
    expect(serializeTask(task({}))).not.toContain('due_part');
  });

  it('has its own place on Today, in order, outside the focus limit', () => {
    const tasks = [bed(), task({ title: 'invoice', due_date: DAY, due_part: 'end_of_work' }), task({ title: 'plain', due_date: DAY }), task({ title: 'dentist', due_date: DAY, due_time: '11:00' })];
    const plan = planToday({ tasks, locked: new Set(), limit: 1, now: new Date(`${DAY}T09:00`) });
    expect(plan.loose.map((t) => t.title)).toEqual(['invoice', 'bins']);
    expect(plan.due.map((t) => t.title)).toEqual(['plain']);
    expect(plan.fixed.map((t) => t.title)).toEqual(['dentist']);
    expect(todayHasRoom([bed()], 1, new Date(`${DAY}T09:00`))).toBe(true);
  });

  it('comes up as the one thing when it is nearly time', () => {
    const tasks = [bed(), task({ title: 'plain', due_date: DAY })];
    const one = (at: string) => nextOneThing({ tasks, locked: new Set(), limit: 3, now: new Date(at) })?.title;
    expect(one(`${DAY}T10:00`)).toBe('plain');
    expect(one(`${DAY}T21:30`)).toBe('bins');
  });

  it("isn't late at midnight if you're still up, and is by morning", () => {
    expect(isPastDue(bed(), new Date('2026-12-23T00:30'))).toBe(false);
    expect(planToday({ tasks: [bed()], locked: new Set(), limit: 3, now: new Date('2026-12-23T00:30') }).loose).toHaveLength(1);
    expect(plannedGroups([bed()], new Date('2026-12-23T00:30'))[0].group).toBe('Today');
    expect(missedTasks([bed()], new Date('2026-12-23T00:30'))).toHaveLength(0);
    expect(missedTasks([bed()], new Date('2026-12-23T08:00'))).toHaveLength(1);
    expect(isPastDue(task({ due_date: DAY, due_part: 'afternoon' }), new Date('2026-12-23T00:30'))).toBe(true);
  });

  it("the 21:00 roll-over doesn't ask about it", () => {
    expect(rolloverCandidates([bed(), task({ title: 'plain', due_date: DAY })], new Date(`${DAY}T21:00`)).map((t) => t.title)).toEqual(['plain']);
  });

  it('reminds around then, at your own bedtime', () => {
    const at = (t: Task) => reminderAt(t, 10)?.toString();
    expect(at(bed())).toBe(new Date(`${DAY}T21:50`).toString());
    setDayTimes({ ...DEFAULT_DAY_TIMES, before_bed: '23:30' });
    expect(at(bed())).toBe(new Date(`${DAY}T23:20`).toString());
    expect(reminderAt(bed({ reminder: 'off' }), 10)).toBe(null);
    expect(reminderAt(bed(), null)).toBe(null);
  });

  it('added after that time: an hour later, not silently missed', () => {
    const late = (made: string, o: Partial<Task> = {}) => reminderAt(bed({ id: idAt(made), ...o }), 10)?.toString().slice(0, 21);
    expect(late(`${DAY}T22:42`)).toBe(new Date(`${DAY}T23:42`).toString().slice(0, 21));
    expect(late('2026-12-23T00:30')).toBe(new Date('2026-12-23T01:30').toString().slice(0, 21));
    expect(late(`${DAY}T23:30`, { due_part: 'end_of_day' })).toBe(new Date(`${DAY}T23:59`).toString().slice(0, 21));
  });

  it('is a job, not a calendar event, unless it really is one', () => {
    const ev = (s: string) => looksLikeEvent(s, p(s));
    for (const s of ['take bins out before I sleep', 'clean the kitchen tonight', 'call mum after dinner', 'send invoice EOD', 'reply to Jo when I get home', 'fix it within the hour']) expect(ev(s), s).toBe(false);
    for (const s of ['drinks with Sam tonight', 'team meeting tomorrow morning', 'dentist tomorrow at 3pm']) expect(ev(s), s).toBe(true);
  });

  it('the assistant can set it, and nonsense is dropped', () => {
    const r = parseAssistantReply(JSON.stringify({ chat_reply: 'ok', mutations: [{ action: 'CREATE_TASK', payload: { title: 'bins', due_part: 'before_bed' } }, { action: 'CREATE_TASK', payload: { title: 'x', due_part: 'whenever' } }] }), new Set())!;
    expect((r.mutations[0] as { payload: object }).payload).toMatchObject({ due_part: 'before_bed' });
    expect((r.mutations[1] as { payload: object }).payload).not.toHaveProperty('due_part');
  });

  it('survives a spreadsheet round trip', () => {
    const rows = tasksToRows([bed()]);
    expect(rows[1]).toContain('before bed');
    const map = rows[0].map((h) => ({ Title: 'title', 'Due date': 'due', 'Due time': 'time' })[h] ?? 'skip') as never;
    expect(rowsToDrafts(rows.slice(1), map)[0]).toMatchObject({ due_date: DAY, due_time: null, due_part: 'before_bed' });
  });
});
