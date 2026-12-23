// Forming habits: fair streaks, how settled one is, the suggestion for today, reminders and pauses.
import { describe, expect, it } from 'vitest';
import {
  addDays, dayState, habitAdvice, habitRates, habitRef, habitReminders, isForToday, isPaused, mergeJournals, newHabit, parseHabitRef, parseHabits, parseJournal, REST, serializeHabits, settledToday, SMALL, stageOf, streak, strength,
  habitLetter, habitTitle, heatmap, iconFrom, rememberGoal, timesDone, togglePause, weekCount, ymd, type DayLog, type Habit,
} from '../src/core';

const NOW = new Date('2026-12-23T12:00'); // a Wednesday
const read = (o: Partial<Habit> = {}) => newHabit({ id: 'read', name: 'Read', started: '2026-01-01', ...o });
/** "110s" = the last days, newest (today) last. 1 done, 0 missed, s small, r rest, or a number per char 2-9. */
const logs = (days: string, now = NOW) => {
  const m = new Map<string, DayLog>();
  [...days].forEach((c, i) => {
    const date = ymd(addDays(now, i - days.length + 1));
    if (c !== '0') m.set(date, { date, habits: { read: c === '1' ? true : c === 's' ? SMALL : c === 'r' ? REST : Number(c) }, note: '' });
  });
  return m;
};
const from = (days: string) => ymd(addDays(NOW, 1 - days.length));
const run = (days: string, forgiving = true, o: Partial<Habit> = {}) => streak(read({ started: from(days), ...o }), logs(days), NOW, forgiving);

describe('streaks', () => {
  it('forgiving: one missed day is let go, two in a row are not', () => {
    expect(run('111011').current).toBe(5);
    expect(run('1110011').current).toBe(2);
    expect(run('1110011').best).toBe(3);
    expect(run('111011', false).current).toBe(2);
  });
  it('today not done yet never counts against you', () => {
    expect(run('1110').current).toBe(3);
    expect(run('11100').current).toBe(3);
    expect(run('111000').current).toBe(0);
    expect(run('11100', false).current).toBe(0);
  });
  it('the small version counts, a rest day is skipped over', () => {
    expect(run('1s1s').current).toBe(4);
    expect(run('11rr1').current).toBe(3);
    expect(run('1rrrr1', false).current).toBe(2);
  });
  it('part of an amount keeps a forgiving streak only', () => {
    const o = { kind: 'count' as const, target: 8 };
    expect(run('8898', true, o).current).toBe(4);
    expect(run('8833', true, o).current).toBe(4);
    expect(run('8338', false, o).current).toBe(1);
  });
  it('3 times a week counts weeks, on any days', () => {
    const h = read({ perWeek: 3, started: '2026-12-07' });
    // Two full weeks with 3 each, and 1 so far in this one.
    const m = new Map([...['2026-12-07', '2026-12-09', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-20', '2026-12-21']].map((d) => [d, { date: d, habits: { read: true }, note: '' }]));
    expect(weekCount(h, m, NOW)).toBe(1);
    expect(streak(h, m, NOW)).toEqual({ current: 2, best: 2, unit: 'week' });
    expect(settledToday(h, m, NOW)).toBe(false);
    for (const d of ['2026-12-22', '2026-12-23']) m.set(d, { date: d, habits: { read: true }, note: '' });
    expect(streak(h, m, NOW).current).toBe(3);
    expect(settledToday(h, m, NOW)).toBe(true);
  });
});

describe('how settled it is', () => {
  const s = (days: string, o: Partial<Habit> = {}) => strength(read({ started: from(days), ...o }), logs(days), NOW);
  it('climbs over about two months, and a missed day barely dents it', () => {
    expect(stageOf(s('1'))).toBe('Starting');
    expect(stageOf(s('1'.repeat(14)))).toBe('Growing');
    expect(stageOf(s('1'.repeat(30)))).toBe('Taking hold');
    expect(stageOf(s('1'.repeat(66)))).toBe('Second nature');
    expect(s(`${'1'.repeat(59)}0${'1'.repeat(6)}`)).toBeGreaterThan(0.9);
  });
  it('today not done yet and rest days change nothing', () => {
    expect(s(`${'1'.repeat(20)}0`)).toBeCloseTo(s('1'.repeat(20)), 5);
    expect(s(`${'1'.repeat(20)}rrr`)).toBeCloseTo(s('1'.repeat(20)), 5);
  });
  it('a weekly goal settles too, and an unfinished week never lowers it', () => {
    const h = read({ perWeek: 2, started: '2026-09-28' });
    const m = new Map<string, DayLog>();
    for (let i = 0; i < 12; i++) for (const d of [0, 3]) { const date = ymd(addDays(new Date('2026-09-28T12:00'), i * 7 + d)); m.set(date, { date, habits: { read: true }, note: '' }); }
    const full = strength(h, m, new Date('2026-12-20T12:00'));
    expect(full).toBeGreaterThan(0.6);
    expect(strength(h, m, new Date('2026-12-21T12:00'))).toBeCloseTo(full, 5);
  });
});

describe('a word at the right time', () => {
  const say = (days: string, o: Partial<Habit> = {}) => habitAdvice(read({ started: from(days), ...o }), logs(days), NOW);
  it('missed yesterday: don’t miss twice', () => {
    expect(say('11100', { small: 'one page' })).toMatchObject({ kind: 'comeback', text: expect.stringContaining('one page') });
    expect(say('11101')).toBe(null);
    expect(say('1111')).toBe(null);
  });
  it('slipping: make it smaller, then fewer days', () => {
    expect(say('0100010000100')?.kind).toBe('smaller');
    expect(say('0100010000100', { small: 'one page' })).toMatchObject({ kind: 'fewer', perWeek: 3 });
  });
  it('one weekday that never works', () => {
    // 42 days ending on a Wednesday; every Friday missed.
    const days = Array.from({ length: 42 }, (_, i) => (addDays(NOW, i - 41).getDay() === 5 ? '0' : '1')).join('');
    expect(say(days)).toMatchObject({ kind: 'dayoff', days: [0, 1, 2, 3, 4, 6], text: expect.stringContaining('Fridays') });
  });
  it('steady for three weeks: a little more', () => expect(say('8'.repeat(25), { kind: 'count', target: 8, unit: 'glasses' })).toMatchObject({ kind: 'more', target: 9 }));
  it('milestones, and quiet while paused', () => {
    expect(say('1111111')).toMatchObject({ kind: 'milestone', text: expect.stringContaining('7 times') });
    expect(say('1111111', { breaks: '2026-12-22/' })).toBe(null);
  });
});

describe('changing a habit', () => {
  const change = (h: Habit, o: Partial<Habit>, at = NOW) => rememberGoal(h, { ...h, ...o }, at);
  it('raising the goal never undoes the days before', () => {
    const h = read({ kind: 'count', target: 8, started: from('8'.repeat(30)) });
    const m = logs('8'.repeat(30));
    const up = change(h, { target: 9 });
    expect(up.was).toBe('2026-12-22=8|0|0123456');
    expect(strength(up, m, NOW)).toBeGreaterThan(strength(h, m, NOW) - 0.02);
    expect(streak(up, m, NOW, true).current).toBe(30);
    expect(dayState(up, '2026-12-23', 8)).toBe('small'); // today asks for 9
    expect(habitAdvice(h, m, NOW)?.kind).toBe('more');
    expect(habitAdvice(up, m, NOW)).toBe(null); // and doesn't ask for more again straight away
    expect(change(up, { target: 10 }).was).toBe(up.was);
    expect(parseHabits(serializeHabits([up]))).toEqual([up]);
  });
  it('adding a day, or going from 3 a week to every day, doesn’t invent missed days', () => {
    const h = read({ days: [0, 1, 2, 3, 4, 6], started: '2026-12-01' });
    expect(dayState(change(h, { days: [0, 1, 2, 3, 4, 5, 6] }), '2026-12-18', undefined)).toBe('off');
    expect(dayState(change(h, { days: [1] }), '2026-12-17', undefined)).toBe('off');
    expect(dayState(change(read({ perWeek: 3 }), { perWeek: 0 }), '2026-12-18', undefined)).toBe('off');
    expect(dayState(change(read({ perWeek: 3 }), { perWeek: 0 }), '2026-12-23', undefined)).toBe('missed');
  });
  it('a higher weekly goal leaves earlier weeks alone', () => {
    const h = read({ perWeek: 2, started: '2026-12-07' });
    const m = new Map(['2026-12-07', '2026-12-09', '2026-12-14', '2026-12-16'].map((d) => [d, { date: d, habits: { read: true }, note: '' }]));
    expect(streak(change(h, { perWeek: 4 }), m, NOW).current).toBe(2);
  });
  it('yes/no to an amount and back keeps what was done', () => {
    expect(dayState(read({ kind: 'count', target: 8 }), '2026-12-20', true)).toBe('done');
    expect(dayState(read(), '2026-12-20', 3)).toBe('done');
  });
  it('a new habit doesn’t dim the year before it', () => {
    const m = logs('1111');
    expect(heatmap([read({ started: from('1111') }), read({ id: 'new', started: '2026-12-23' })], m, NOW).slice(-4).map((d) => d.value)).toEqual([1, 1, 1, 0.5]);
  });
});

describe('icons', () => {
  const odd = ['👨‍👩‍👧‍👦', '🧘🏽‍♀️', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '🇬🇧', '❤️‍🔥', '1️⃣', '✍️', 'é', '禅', '★'];
  it('an unusual emoji stays whole, in the box and in the file', () => {
    for (const e of odd) {
      expect(iconFrom(e)).toBe(e);
      expect(parseHabits(serializeHabits([read({ icon: e })]))[0].icon).toBe(e);
    }
  });
  it('one at a time: a new one replaces the old one', () => {
    for (const e of odd) {
      expect(iconFrom(`📖${e}`, '📖')).toBe(e);
      expect(iconFrom(`${e}📖`, '📖')).toBe(e);
    }
    expect(iconFrom('📖📖', '📖')).toBe('📖');
    expect(iconFrom('  ')).toBe('');
  });
  it('no icon is fine: the name’s first letter stands in', () => {
    const h = read({ name: 'floss', icon: '' });
    expect(habitLetter(h)).toBe('F');
    expect(habitTitle(h)).toBe('floss');
    expect(habitLetter({ name: '👨‍👩‍👧‍👦 dinner' })).toBe('👨‍👩‍👧‍👦');
    expect(parseHabits(serializeHabits([h]))[0].icon).toBe('');
    expect(habitReminders([{ ...h, remind: '21:00' }], new Map(), NOW)[0].title).toBe('floss');
  });
});

describe('pausing', () => {
  it('days off never count, also after carrying on', () => {
    const h = togglePause(read({ started: '2026-12-10' }), new Date('2026-12-16T09:00'));
    expect(isPaused(h)).toBe(true);
    expect(isForToday(h, NOW)).toBe(false);
    const back = togglePause(h, new Date('2026-12-22T09:00'));
    expect(back.breaks).toBe('2026-12-16/2026-12-21');
    expect(dayState(back, '2026-12-18', undefined)).toBe('rest');
    expect(dayState(back, '2026-12-22', undefined)).toBe('missed');
    const m = new Map(['10', '11', '12', '13', '14', '15', '22', '23'].map((d) => [`2026-12-${d}`, { date: `2026-12-${d}`, habits: { read: true }, note: '' }]));
    expect(streak(back, m, NOW).current).toBe(8);
    expect(togglePause(togglePause(read(), NOW), NOW).breaks).toBe('');
  });
});

describe('reminders', () => {
  it('only on its days, only until it’s done, and “Done” knows which day', () => {
    const h = read({ remind: '21:00', cue: 'In bed', small: 'one page', days: [3, 4] });
    const items = habitReminders([h], new Map(), NOW);
    expect(items.map((r) => r.path)).toEqual(['habit:read@2026-12-23', 'habit:read@2026-12-24']);
    expect(items[0]).toMatchObject({ body: 'In bed · or just: one page', at: new Date('2026-12-23T21:00').getTime() });
    expect(habitReminders([h], logs('1'), NOW)).toHaveLength(1);
    expect(habitReminders([{ ...h, remind: 'before_bed', days: [3] }], new Map(), NOW)[0].at).toBe(new Date('2026-12-23T22:00').getTime());
    expect(habitReminders([{ ...h, remind: null }], new Map(), NOW)).toEqual([]);
    expect(parseHabitRef(habitRef('read', '2026-12-23'))).toEqual({ id: 'read', date: '2026-12-23' });
    expect(parseHabitRef('/Inbox/Read.md')).toBe(null);
  });
});

describe('the files', () => {
  it('everything survives, and habits from before still load', () => {
    const h = read({ cue: 'After "tea": 5pm #1', small: 'one page', why: "it's calm", remind: 'before_bed', perWeek: 3, breaks: '2026-12-01/2026-12-05' });
    expect(parseHabits(serializeHabits([h]))).toEqual([h]);
    expect(parseHabits('habits:\n  - id: "walk"\n    name: "Walk"\n    icon: "🚶"\n    kind: "bool"\n    target: 1\n    unit: ""\n    step: 1\n    days: "1,2,3"\n')[0]).toMatchObject({ id: 'walk', perWeek: 0, cue: '', remind: null, started: null, breaks: '' });
  });
  it('two devices: done beats small, small beats not done, more beats less', () => {
    const day = (v: string) => `---\ndate: "2026-12-23"\ntype: "daily_log"\nhabits:\n  read: ${v}\n---\n`;
    const both = (a: string, b: string) => [mergeJournals(day(a), day(b)), mergeJournals(day(b), day(a))].map((x) => parseJournal('/Journals/2026-12-23.md', x).habits.read);
    expect(both('true', '"small"')).toEqual([true, true]);
    expect(both('false', '"small"')).toEqual([SMALL, SMALL]);
    expect(both('3', '5')).toEqual([5, 5]);
    expect(both('true', 'false')).toEqual([true, true]);
  });
  it('an old habit with no start date isn’t blamed for the days before it', () => {
    const h = read({ started: null });
    expect(habitRates([h], logs('1111'), 30, NOW)[0]).toMatchObject({ hit: 4, scheduled: 4, rate: 1 });
    expect(timesDone(h, logs('11s0'))).toBe(3);
  });
});
