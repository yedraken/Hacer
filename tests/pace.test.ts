// Learning how long things take, what's put off, the plan for the rest of today, and what shows where.
import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanLayout, clockOf, DEFAULT_DAY_TIMES, DEFAULT_LAYOUT, minutesLeft, moved, paceSamples, parseLog, parseTaskFile, planRest, putOff, reminderAt, setDayTimes, spell, timesPutOff, timeSpent,
  toSize, typicalDay, usualTime, WORKFLOWS, workflowOf, type HistoryEvent, type Task,
} from '../src/core';

const at = (s: string) => new Date(s).getTime();
const NOW = new Date('2026-12-23T20:00');
const task = (o: Partial<Task>): Task => ({ ...parseTaskFile(`/Inbox/${o.title ?? 'T'}.md`, '', () => o.title ?? 'T'), id: o.title ?? 'T', ...o }) as Task;
const done = (title: string, est: number, minutes: number, day = '2026-12-20', o: Partial<Task> = {}) =>
  [task({ title, id: `${title}-${day}`, status: 'done', estimated_minutes: est as 5, completed_at: `${day}T12:00:00.000Z`, ...o }), [{ t: at(`${day}T12:00`), type: 'took', minutes }] as HistoryEvent[]] as const;
const world = (...xs: (readonly [Task, HistoryEvent[]])[]) => ({ tasks: xs.map((x) => x[0]), logs: new Map(xs.map(([t, l]) => [t.id, l])) });

describe('how long it took', () => {
  it('your answer, then the timer, then doing → done', () => {
    const doing: HistoryEvent[] = [{ t: at('2026-12-20T10:00'), type: 'status', from: 'todo', to: 'doing' }, { t: at('2026-12-20T10:40'), type: 'completed' }];
    expect(timeSpent(doing)).toBe(40);
    expect(timeSpent([...doing, { t: 1, type: 'focus', minutes: 25 }, { t: 2, type: 'focus', minutes: 10 }])).toBe(35);
    expect(timeSpent([...doing, { t: 1, type: 'focus', minutes: 25 }, { t: 3, type: 'took', minutes: 60 }])).toBe(60);
  });
  it('ignores a task left on "doing" all day, or put back to "to do"', () => {
    expect(timeSpent([{ t: at('2026-12-20T09:00'), type: 'status', to: 'doing' }, { t: at('2026-12-20T18:00'), type: 'completed' }])).toBe(null);
    expect(timeSpent([{ t: at('2026-12-20T09:00'), type: 'status', to: 'doing' }, { t: at('2026-12-20T09:30'), type: 'status', to: 'todo' }, { t: at('2026-12-20T09:50'), type: 'completed' }])).toBe(null);
    expect(timeSpent([{ t: 1, type: 'completed' }])).toBe(null);
  });
  it('same task, similar tasks, then the category', () => {
    const w = world(done('Weekly shop', 30, 70), done('Weekly shop', 30, 60, '2026-12-13'), done('Weekly shop', 30, 50, '2026-12-06'), done('Clean the kitchen', 15, 40), done('Clean kitchen floor', 15, 30));
    const s = paceSamples(w.tasks, w.logs);
    expect(usualTime(task({ title: 'weekly shop!' }), s)).toEqual({ minutes: 60, basis: 'same', n: 3 });
    expect(usualTime(task({ title: 'Clean kitchen again' }), s)).toMatchObject({ basis: 'similar', minutes: 35 });
    expect(usualTime(task({ title: 'Email Sam' }), s)).toBe(null);
    const admin = world(...['a1', 'b2', 'c3', 'd4', 'e5'].map((x) => done(`${x}x thing${x}`, 15, 30, '2026-12-20', { category: 'Admin' })));
    expect(usualTime(task({ title: 'File taxes', category: 'Admin', estimated_minutes: 30 }), paceSamples(admin.tasks, admin.logs))).toMatchObject({ basis: 'category', minutes: 60 });
  });
  it('sizes and words', () => {
    expect([4, 20, 24, 45, 80, 100, 400].map(toSize)).toEqual([5, 15, 30, 60, 60, 120, 120]);
    expect([5, 60, 80, 120, 0].map(spell)).toEqual(['5 min', '1 h', '1 h 20', '2 h', '0 min']);
  });
  it('a typical day needs five days to go on', () => {
    const days = ['18', '19', '20', '21', '22'].map((d, i) => done(`t${d}`, 30, 60 + i * 30, `2026-12-${d}`));
    expect(typicalDay(world(...days.slice(1)).tasks, world(...days).logs, NOW)).toBe(null);
    expect(typicalDay(world(...days).tasks, world(...days).logs, NOW)).toBe(120);
  });
});

describe('the rest of today', () => {
  const plan = (tasks: Task[], o = {}) => planRest({ tasks, locked: new Set(), now: NOW, until: new Date('2026-12-23T22:00'), busy: [], minutesOf: (t) => t.estimated_minutes, limit: 3, ...o });
  const today = (title: string, m: number, o: Partial<Task> = {}) => task({ title, estimated_minutes: m as 5, due_date: '2026-12-23', ...o });

  it('counts free time once when events overlap', () => {
    const e = (a: string, b: string) => ({ start: new Date(`2026-12-23T${a}`), end: new Date(`2026-12-23T${b}`) });
    expect(minutesLeft(NOW, new Date('2026-12-23T22:00'), [e('19:30', '20:30'), e('20:15', '20:45'), e('21:50', '23:00')])).toBe(65);
    expect(minutesLeft(new Date('2026-12-23T23:00'), new Date('2026-12-23T22:00'), [])).toBe(0);
  });
  it('deadlines stay, urgent next, the rest can wait', () => {
    const p = plan([today('bins', 5, { due_part: 'before_bed' }), today('report', 60, { urgency_score: 4 }), today('tidy', 60, { urgency_score: 2 }), today('email', 15, { urgency_score: 3 })]);
    expect(p.keep.map((t) => t.title)).toEqual(['bins', 'report', 'email']);
    expect(p.wait).toEqual([{ task: expect.objectContaining({ title: 'tidy' }), to: '2026-12-24' }]);
  });
  it('skips days that are already full, and never moves a repeating task', () => {
    const full = [1, 2, 3].map((i) => task({ title: `x${i}`, due_date: '2026-12-24' }));
    const p = plan([...full, today('long', 120), today('watering', 120, { recurrence: 'daily' })]);
    expect(p.wait.map((w) => [w.task.title, w.to])).toEqual(expect.arrayContaining([['long', '2026-12-25'], ['watering', null]]));
  });
  it('leaves out done, snoozed, locked and calendar events; includes overdue', () => {
    const p = plan([today('a', 5, { status: 'done' }), today('b', 5, { snoozed_until: '2026-12-24T09:00' }), today('c', 5), today('dinner', 60, { due_time: '20:30', tags: ['event'] }), task({ title: 'old', due_date: '2026-12-20', estimated_minutes: 5 })], { locked: new Set(['/Inbox/c.md']) });
    expect([...p.keep, ...p.wait.map((w) => w.task)].map((t) => t.title)).toEqual(['old']);
  });
  it('past bedtime nothing fits, but deadlines are still yours to decide', () => {
    const p = plan([today('bins', 5, { due_part: 'before_bed' }), today('tidy', 15)], { now: new Date('2026-12-23T22:30') });
    expect(p.left).toBe(0);
    expect(p.keep.map((t) => t.title)).toEqual(['bins']);
  });
});

describe('putting things off', () => {
  const edit = (day: string, from: string | null, to: string | null, extra = {}): HistoryEvent => ({ t: at(`${day}T21:00`), type: 'edited', fields: { due_date: [from, to], ...extra } });
  it('counts days it was moved later or dropped, not earlier or first dates', () => {
    expect(timesPutOff([edit('2026-12-18', null, '2026-12-19'), edit('2026-12-19', '2026-12-19', '2026-12-20'), edit('2026-12-20', '2026-12-20', '2026-12-21'), edit('2026-12-20', '2026-12-21', '2026-12-22'), edit('2026-12-21', '2026-12-22', '2026-12-21')])).toBe(2);
    expect(timesPutOff([edit('2026-12-20', '2026-12-20', null), { t: at('2026-12-21T09:00'), type: 'edited', note: 'Didn’t happen: moved to Later' }, { t: at('2026-12-22T09:00'), type: 'snoozed', to: '2026-12-23T09:00' }])).toBe(3);
    expect(timesPutOff([edit('2026-12-20', '2026-12-20', null, { due_week: [null, '2026-W52'] }), { t: at('2026-12-22T09:00'), type: 'snoozed', to: '2026-12-22T10:00' }])).toBe(0);
  });
  it('undoing a plan takes it back', () => expect(timesPutOff([edit('2026-12-20', '2026-12-20', '2026-12-21'), { t: at('2026-12-20T21:01'), type: 'edited', note: 'Plan undone' }])).toBe(0));
  it('starts again once you decide, and leaves planned, repeating and waiting tasks alone', () => {
    const three = [edit('2026-12-18', '2026-12-18', '2026-12-19'), edit('2026-12-19', '2026-12-19', '2026-12-20'), edit('2026-12-20', '2026-12-20', '2026-12-23')];
    const find = (o: Partial<Task>, log = three) => putOff([task({ title: 'x', due_date: '2026-12-23', ...o })], new Map([['x', log]]), 3, NOW).length;
    expect(find({})).toBe(1);
    expect(find({}, [...three, { t: at('2026-12-23T10:00'), type: 'kept' }])).toBe(0);
    expect(find({ due_date: '2026-12-28' })).toBe(0);
    expect(find({ recurrence: 'daily' })).toBe(0);
    expect(find({ tags: ['waiting'] })).toBe(0);
    expect(putOff([task({ title: 'x', due_date: '2026-12-23' })], new Map([['x', three]]), 0, NOW)).toEqual([]);
  });
  it('the new history lines read back', () => expect(parseLog('{"t":1,"type":"took","minutes":30}\n{"t":2,"type":"kept","note":"x"}\n')).toHaveLength(2));
});

describe('a bedtime after midnight', () => {
  afterEach(() => setDayTimes(undefined));
  it('belongs to the evening before it', () => {
    setDayTimes({ ...DEFAULT_DAY_TIMES, before_bed: '00:30' });
    const t = task({ title: 'bins', due_date: '2026-12-23', due_part: 'before_bed' });
    expect(reminderAt(t, 10)).toEqual(new Date('2026-12-24T00:20'));
    expect(clockOf(t)! > '23:59').toBe(true);
  });
});

describe('make it yours', () => {
  it('anything saved is made safe, and Today is never lost', () => {
    expect(cleanLayout(undefined)).toEqual(DEFAULT_LAYOUT);
    const l = cleanLayout({ screens: ['review', 'nope' as never], hiddenScreens: ['today', 'inbox'], start: 'inbox', hiddenToday: ['habits', 'gone' as never] });
    expect(l).toMatchObject({ screens: ['review', 'today', 'inbox', 'calendar', 'habits', 'projects'], hiddenScreens: ['inbox'], start: 'today', hiddenToday: ['habits'] });
  });
  it('every workflow is valid, different and recognised', () => {
    for (const w of WORKFLOWS) expect(workflowOf(cleanLayout(w.layout)), w.id).toBe(w.id);
    expect(workflowOf(DEFAULT_LAYOUT)).toBe('everything');
    expect(workflowOf(cleanLayout({ hiddenToday: ['habits'] }))).toBe(null);
  });
  it('moves within the list only', () => {
    expect(moved(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b']);
    expect(moved(['a', 'b'], 'a', -1)).toEqual(['a', 'b']);
  });
});
