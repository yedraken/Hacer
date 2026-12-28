// Timers: starting by themselves, several at once, pausing, more time, and laying out a day.
import { describe, expect, it } from 'vitest';
import {
  addTime, at, countdown, diffTask, eventSpan, gapAt, lanes, lengthOf, NO_TIMERS, describeMutation, parseAssistantReply, parseQuickAdd, parseTaskFile, parseTimerRef, pauseTimer, resumeTimer, serializeTask, spentOf, startTimer, stopTimer, timerRef, timersOf, type Task,
} from '../src/core';

const DAY = '2026-12-28';
const T = (hm: string, s = 0) => at(DAY, hm).getTime() + s * 1000;
const task = (id: string, o: Partial<Task> = {}): Task => ({ ...parseTaskFile(`/Inbox/${id}.md`, '', () => id), title: id, due_date: DAY, due_time: '14:00', estimated_minutes: 30, timer: true, ...o });
const phases = (ts: Task[], state = NO_TIMERS, now = T('14:10')) => timersOf(ts, state, now).map((r) => `${r.id} ${r.phase}`);

describe('starts by itself', () => {
  const t = task('Bake');
  it('waits, runs, goes off, then lets go after an hour', () => {
    expect(phases([t], NO_TIMERS, T('13:59'))).toEqual(['Bake waiting']);
    expect(phases([t], NO_TIMERS, T('14:00'))).toEqual(['Bake running']);
    expect(phases([t], NO_TIMERS, T('14:30'))).toEqual(['Bake over']);
    expect(phases([t], NO_TIMERS, T('15:30'))).toEqual([]);
  });
  it('only with a day, a time and the timer on; never once done', () => {
    for (const o of [{ timer: false }, { due_time: null }, { due_date: null }, { status: 'done' as const }]) expect(phases([task('X', o)])).toEqual([]);
  });
  it('moving or stretching the task moves its timer', () => {
    expect(timersOf([{ ...t, due_time: '14:05', duration: 45 }], NO_TIMERS, T('14:10'))[0]).toMatchObject({ start: T('14:05'), end: T('14:50') });
  });
  it('several at once, soonest to end first', () => {
    const all = [task('Roast', { estimated_minutes: 60 }), task('Rice', { due_time: '14:05', estimated_minutes: 15 }), task('Later', { due_time: '16:00' })];
    expect(phases(all)).toEqual(['Rice running', 'Roast running', 'Later waiting']);
  });
});

describe('while it runs', () => {
  const t = task('Bake');
  const now = T('14:10');
  const one = (state = NO_TIMERS, when = now) => timersOf([t], state, when)[0];
  it('pause holds the time left, however long the pause', () => {
    const s = pauseTimer(NO_TIMERS, one(), now);
    expect(one(s, T('18:00'))).toMatchObject({ phase: 'paused', left: 20 * 60_000 });
    const back = resumeTimer(s, one(s), T('15:00'));
    expect(one(back, T('15:00'))).toMatchObject({ phase: 'running', end: T('15:20') });
    expect(spentOf(one(back, T('15:05')), T('15:05'))).toBe(15); // the pause isn't time spent
    expect(timersOf([t], back, T('15:01'))).toHaveLength(1); // still the same timer, not a second one
  });
  it('more time: added to the end while running, from now once it has gone off', () => {
    expect(one(addTime(NO_TIMERS, one(), 5, now)).end).toBe(T('14:35'));
    const over = one(NO_TIMERS, T('14:40'));
    const s = addTime(NO_TIMERS, over, 10, T('14:40'));
    expect(one(s, T('14:41'))).toMatchObject({ phase: 'running', end: T('14:50') });
  });
  it('stopped stays stopped, but another day’s starts', () => {
    const s = stopTimer(NO_TIMERS, one().key);
    expect(timersOf([t], s, now)).toEqual([]);
    expect(timersOf([{ ...t, due_time: '14:09' }], s, now)).toHaveLength(1);
  });
  it('started by hand, with no time on the task; starting again replaces it', () => {
    const bare = task('Tidy', { due_date: null, due_time: null, timer: undefined });
    const s = startTimer(startTimer(NO_TIMERS, 'Tidy', 25, now), 'Tidy', 15, now + 1000);
    expect(timersOf([bare], s, now + 2000)).toHaveLength(1);
    expect(timersOf([bare], s, now + 2000)[0]).toMatchObject({ phase: 'running', byHand: true, end: now + 1000 + 15 * 60_000 });
  });
  it('old ones are forgotten', () => {
    const s = startTimer(NO_TIMERS, 'Bake', 5, now);
    expect(startTimer(s, 'Other', 5, now + 3 * 3_600_000).runs.map((r) => r.id)).toEqual(['Other']);
  });
  it('a notification’s button finds its timer', () => {
    expect(parseTimerRef(timerRef(one().key))).toEqual({ key: one().key, id: 'Bake' });
    expect(parseTimerRef('/Inbox/Bake.md')).toBe(null);
  });
  it('reads like a clock', () => expect([0, 900, 65_000, 3_725_000].map(countdown)).toEqual(['0:00', '0:01', '1:05', '1:02:05']));
});

describe('any length', () => {
  it('45 minutes is kept in the file, with the nearest size beside it', () => {
    const t = task('Swim', { estimated_minutes: 60, duration: 45 });
    const text = serializeTask(t);
    expect(text).toContain('timer: true');
    expect(parseTaskFile(t.path, text, () => 'x')).toMatchObject({ estimated_minutes: 60, duration: 45, timer: true });
    expect(lengthOf(t)).toBe(45);
    expect(eventSpan(t)!.end.getTime()).toBe(T('14:45'));
    expect(serializeTask({ ...t, duration: null, timer: false })).not.toMatch(/duration|timer/);
  });
  it('nonsense in the file is ignored, and turning a timer off is one change', () => {
    for (const v of ['0', '-5', '"abc"', '99999']) expect(parseTaskFile('/a.md', `---\nid: a\nstatus: todo\nduration: ${v}\n---\n`, () => 'x').duration).toBe(null);
    const t = task('A');
    expect(diffTask(t, { ...t, timer: false })).toEqual({ timer: [true, false] });
    expect(diffTask({ ...t, timer: undefined }, { ...t, timer: false })).toEqual({});
  });
});

describe('words', () => {
  const now = new Date('2026-12-28T09:00');
  it('“with a timer” turns it on and leaves the title alone', () => {
    expect(parseQuickAdd('Pasta at 6pm for 12 min with a timer', now)).toMatchObject({ title: 'Pasta', time: '18:00', duration: 12, timer: true });
    expect(parseQuickAdd('Revise with a timer tomorrow 10am', now)).toMatchObject({ title: 'Revise', timer: true, time: '10:00' });
  });
  it('but not when the timer is the task', () => {
    for (const s of ['Buy a timer', 'Set a timer for the eggs', 'Film myself with a timer app', 'Fix the oven timer']) expect(parseQuickAdd(s, now)).toMatchObject({ timer: false, title: s });
  });
});

describe('laying out a day', () => {
  const m = (h: number, min = 0) => h * 60 + min;
  it('overlapping things go side by side; the rest keep the full width', () => {
    const items = [{ start: m(9), end: m(11) }, { start: m(9, 30), end: m(10) }, { start: m(10), end: m(10, 30) }, { start: m(11), end: m(12) }];
    expect(lanes(items)).toEqual([{ lane: 0, of: 2 }, { lane: 1, of: 2 }, { lane: 1, of: 2 }, { lane: 0, of: 1 }]);
    expect(lanes([])).toEqual([]);
  });
  it('never puts two in the same place (random days)', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let k = 0; k < 400; k++) {
      const items = Array.from({ length: 1 + rnd(12) }, () => { const start = rnd(1300); return { start, end: start + 5 + rnd(200) }; });
      const got = lanes(items);
      items.forEach((a, i) => items.forEach((b, j) => {
        if (i >= j || a.end <= b.start || b.end <= a.start) return;
        expect(got[i].of).toBe(got[j].of);
        expect(got[i].lane).not.toBe(got[j].lane);
      }));
      got.forEach((g) => expect(g.lane).toBeLessThan(g.of));
    }
  });
  it('a tap fills a short gap, or takes half an hour of a long one', () => {
    const day = [{ start: m(9), end: m(10) }, { start: m(10, 40), end: m(12) }];
    expect(gapAt(day, m(10, 20))).toEqual({ start: m(10), length: 40 });
    expect(gapAt(day, m(14, 20))).toEqual({ start: m(14, 15), length: 30 });
    expect(gapAt(day, m(8, 50))).toEqual({ start: m(8, 45), length: 15 });
    expect(gapAt([], m(23, 58))).toEqual({ start: m(23, 45), length: 15 });
  });
});

describe('the assistant', () => {
  it('can turn a timer on and give an exact length', () => {
    const m = parseAssistantReply(JSON.stringify({ chat_reply: 'ok', mutations: [{ action: 'CREATE_TASK', payload: { title: 'Bake', due_date: DAY, due_time: '14:00', estimated_minutes: 45, timer: true } }] }), new Set())!.mutations[0];
    expect(m).toMatchObject({ payload: { duration: 45, timer: true } });
    expect(describeMutation(m, (x) => x)).toMatch(/timer/);
  });
});
