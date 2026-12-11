import { describe, expect, it } from 'vitest';
import {
  areaOf,
  createVault,
  exportPrivate,
  importPrivate,
  isLongDictation,
  isPrivateNotePath,
  minimizeTasks,
  mutationSummary,
  newNotePath,
  openNote,
  parseAssistantReply,
  parseQuickAdd,
  merge3,
  originalOfConflict,
  parseCsv,
  toCsv,
  guessMapping,
  guessMappingFromData,
  rowsToDrafts,
  tasksToRows,
  buildIndex,
  quickFind,
  doneByDay,
  byProject,
  rhythm,
  addedVsDone,
  parseTaskFile,
  rewrapVault,
  sealNote,
  unlockVault,
  WrongPasswordError,
} from '../src/core';

describe('private notes (S32)', () => {
  it('seals with the public key and opens only with the password', async () => {
    const { vault, key } = await createVault('correct horse battery', 1000);
    const text = await sealNote(vault, { body: '# Idea\nsecret thought', created: 1, updated: 2 });
    expect(text.startsWith('HACER-NOTE v1\n')).toBe(true);
    expect(text).not.toContain('secret');
    const n = await openNote(key, '/Private_Notes/a.md.enc', text);
    expect(n.body).toBe('# Idea\nsecret thought');
    const again = await unlockVault(vault, 'correct horse battery');
    expect((await openNote(again, 'x', text)).updated).toBe(2);
    let err: unknown = null;
    await unlockVault(vault, 'wrong one').catch((e) => (err = e));
    expect(err instanceof WrongPasswordError).toBe(true);
  });

  it('changing the password keeps old notes readable; keystore export round-trips', async () => {
    const { vault, key } = await createVault('first password', 1000);
    const text = await sealNote(vault, { body: 'x', created: 1, updated: 1 });
    const v2 = await rewrapVault(vault, key, 'second password');
    const k2 = await unlockVault(v2, 'second password');
    expect((await openNote(k2, 'p', text)).body).toBe('x');
    const k3 = await importPrivate(await exportPrivate(k2));
    expect((await openNote(k3, 'p', text)).body).toBe('x');
  });

  it('lives outside the task areas', () => {
    const p = newNotePath('abc');
    expect(isPrivateNotePath(p)).toBe(true);
    expect(areaOf(p)).toBe('private');
  });
});

describe('assistant (S33)', () => {
  const t = parseTaskFile('/Inbox/Report.md', '---\nid: t1\ntitle: Write report\nstatus: todo\nestimated_minutes: 60\nurgency_score: 3\ncategory: Work\ntags: []\ndue_date: "2026-12-03"\nassignee: ""\n---\nLong private body text\n- [ ] outline\n', () => 'x');

  it('minimizes tasks without note bodies', () => {
    const m = minimizeTasks([t], new Date('2026-12-03T10:00'));
    expect(m[0]).toMatchObject({ id: 't1', title: 'Write report', state: 'today', min: 60, steps: ['outline'] });
    expect(JSON.stringify(m)).not.toContain('Long private body');
  });

  it('validates mutations and drops unknown targets', () => {
    const r = parseAssistantReply(
      '```json\n{"chat_reply":"Done.","mutations":[{"action":"CREATE_TASK","payload":{"title":"Prep for marketing meeting","estimated_minutes":15,"pipeline_state":"today"}},{"action":"APPEND_SUBTASKS","target_id":"t1","payload":["Review metrics","Draft slides"]},{"action":"COMPLETE_TASK","target_id":"nope"},{"action":"DELETE_TASK","target_id":"nope"},{"action":"FORMAT_DISK"}]}\n```',
      new Set(['t1']),
    )!;
    expect(r.chat_reply).toBe('Done.');
    expect(r.mutations).toHaveLength(2);
    expect(r.mutations[0]).toMatchObject({ action: 'CREATE_TASK', payload: { title: 'Prep for marketing meeting', estimated_minutes: 15, pipeline_state: 'today' } });
    expect(r.dropped).toBe(3);
    expect(mutationSummary(r.mutations)).toBe('Created 1 task, changed 1');
  });

  it('rejects bad dates and paths', () => {
    const r = parseAssistantReply('{"chat_reply":"ok","mutations":[{"action":"UPDATE_TASK","target_id":"t1","payload":{"due_date":"tomorrow","project":"../etc","urgency_score":9}}]}', new Set(['t1']))!;
    expect(r.mutations).toHaveLength(0);
    expect(r.dropped).toBe(1);
  });

  it('long dictation goes to AI sorting, short commands do not', () => {
    expect(isLongDictation('call Ana tomorrow at 3')).toBe(false);
    expect(isLongDictation('ok so tomorrow I need to call the plumber about the boiler and also book the car in for its MOT and remind me to pay the council tax')).toBe(true);
  });
});

describe('quick-add fixes (round 4)', () => {
  const now = new Date('2026-12-03T23:10');
  it('repeat phrases', () => {
    expect(parseQuickAdd('bins every thursday evening', now)).toMatchObject({ title: 'bins', recurrence: 'weekly:thu', time: '18:00' });
    expect(parseQuickAdd('standup weekdays 9:30', now)).toMatchObject({ title: 'standup', recurrence: 'weekdays', time: '09:30' });
    expect(parseQuickAdd('pay rent monthly:1', now)).toMatchObject({ title: 'pay rent', recurrence: 'monthly:1' });
  });
  it('evening plans are pm', () => {
    expect(parseQuickAdd('dinner at 8', now).time).toBe('20:00');
    expect(parseQuickAdd('run at 8', now).time).toBe('08:00');
  });
});

describe('insights', () => {
  const now = new Date('2026-12-04T12:00');
  const mk = (id: string, done: string | null, project = 'Inbox', min = 30) => ({ ...parseTaskFile(`/Inbox/${id}.md`, '', () => id), id, title: id, project, estimated_minutes: min as 30, status: done ? ('done' as const) : ('todo' as const), completed_at: done, notes: '', subtasks: [] });
  const tasks = [mk('a', '2026-12-04T10:15:00'), mk('b', '2026-12-03T10:40:00', 'Work', 60), mk('c', null), mk('d', '2026-11-01T09:00:00')];
  const logs = new Map([['c', [{ t: new Date('2026-12-02T09:00').getTime(), type: 'created' as const }]]]);
  it('counts per day, project and hour', () => {
    const d = doneByDay(tasks, logs, 7, now);
    expect(d.map((x) => x.done)).toEqual([0, 0, 0, 0, 0, 1, 1]);
    expect(byProject(tasks, logs, 7, now)[0]).toMatchObject({ name: 'Work', minutes: 60 });
    expect(rhythm(tasks, logs, 7, now).hours[10]).toBe(2);
    const w = addedVsDone(tasks, logs, 2, now);
    expect(w[1]).toMatchObject({ added: 1, done: 2 });
  });
});

describe('quick find', () => {
  const mk = (id: string, title: string, tags: string[], extra: Partial<Record<string, unknown>> = {}) => ({ ...parseTaskFile(`/Inbox/${id}.md`, '', () => id), id, title, tags, notes: '', subtasks: [], ...extra }) as ReturnType<typeof parseTaskFile>;
  const ix = buildIndex([mk('1', 'Buy milk', ['errands']), mk('2', 'Call Kate about the café', ['@kate']), mk('3', 'Plan trip', [], { subtasks: [{ text: 'book the café table', done: false }] }), mk('4', 'Old errand', ['errands'], { status: 'done' })]);
  it('finds by word prefix, accents and steps', () => {
    expect(quickFind(ix, 'cafe').open.map((h) => h.task.id)).toEqual(['2', '3']);
    expect(quickFind(ix, 'cafe').open[1].snippet).toContain('Step');
    expect(quickFind(ix, 'bu mi').open[0].task.id).toBe('1');
  });
  it('detects tags and filters app-wide', () => {
    expect(quickFind(ix, '#err').tags[0]).toMatchObject({ tag: 'errands', count: 1 });
    expect(quickFind(ix, '@ka').tags[0].tag).toBe('@kate');
    const r = quickFind(ix, '', { tag: 'errands' });
    expect(r.open.map((h) => h.task.id)).toEqual(['1']);
    expect(r.done.map((h) => h.task.id)).toEqual(['4']);
  });
});

describe('csv', () => {
  it('round-trips quotes, commas and newlines; defuses formulas', () => {
    const csv = toCsv([['a', 'b,c', 'say "hi"\nthere', '=SUM(A1)']]);
    expect(parseCsv(csv)).toEqual([['a', 'b,c', 'say "hi"\nthere', "'=SUM(A1)"]]);
    expect(toCsv([['@ana', '-5 min']])).toBe('\uFEFF@ana,-5 min\r\n');
  });
  it('imports a plain spreadsheet with guessed columns', () => {
    const rows = parseCsv('Task;Due date;List;Priority;Done\nPay rent;04/12/2026;Home;High;\nOld thing;2026-11-01;Work;low;x\n');
    const map = guessMapping(rows[0]);
    expect(map).toEqual(['title', 'due', 'project', 'priority', 'status']);
    const d = rowsToDrafts(rows.slice(1), map);
    expect(d[0]).toMatchObject({ title: 'Pay rent', due_date: '2026-12-04', project: 'Home', urgency: 5, done: false });
    expect(d[1]).toMatchObject({ done: true, project: 'Work' });
  });
  it('imports Todoist files: sections, sub-tasks, labels, priority', () => {
    const rows = parseCsv('TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE\nsection,Errands,,,,,,,,\ntask,Buy milk @shop,,4,1,,,every monday,en,\ntask,Semi-skimmed,,1,2,,,,en,\n');
    const d = rowsToDrafts(rows.slice(1), guessMapping(rows[0]), { now: new Date('2026-12-04T10:00') });
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ title: 'Buy milk', project: 'Errands', tags: ['shop'], urgency: 5, important: true, recurrence: 'weekly:mon', steps: ['Semi-skimmed'] });
  });
  it('exports both formats', () => {
    const t = { ...parseTaskFile('/Inbox/x.md', '', () => 'x'), title: 'Call, Ana', notes: '', subtasks: [{ text: 'dial', done: false }], tags: ['work'], due_date: '2026-12-05' };
    expect(tasksToRows([t])[1].slice(0, 4)).toEqual(['Call, Ana', 'To do', 'Inbox', '2026-12-05']);
    const td = tasksToRows([t], 'todoist');
    expect(td[1][1]).toBe('Call, Ana @work');
    expect(td[2].slice(0, 2)).toEqual(['task', 'dial']);
  });
});

describe('csv without a header', () => {
  it('guesses title and date columns from the values', () => {
    const rows = parseCsv('Pay rent\t01/01/2027\tHome\nWater plants\t05/12/2026\tHome\n');
    expect(guessMappingFromData(rows)).toEqual(['title', 'due', 'ignore']);
  });
});

describe('merge3', () => {
  const doc = (fields: string, body: string) => `---\n${fields}\n---\n${body}`;
  const base = doc('id: a\ntitle: Report\ndue_date: "2026-12-04"\nupdated: "2026-12-04T09:00:00Z"', '- [ ] outline\n- [ ] draft');
  it('keeps both sides when they changed different fields', () => {
    const ours = doc('id: a\ntitle: Report\ndue_date: "2026-12-05"\nupdated: "2026-12-04T10:00:00Z"', '- [ ] outline\n- [ ] draft');
    const theirs = doc('id: a\ntitle: Report\ndue_date: "2026-12-04"\nupdated: "2026-12-04T11:00:00Z"', '- [x] outline\n- [ ] draft');
    const m = merge3(base, ours, theirs);
    expect(m).toContain('due_date: "2026-12-05"');
    expect(m).toContain('- [x] outline');
    expect(m).not.toContain('- [ ] outline');
    expect(m).toContain('updated: "2026-12-04T11:00:00Z"');
  });
  it('recognises conflicted copies', () => {
    expect(originalOfConflict("/Inbox/Call Ana (Ana's conflicted copy 2026-12-04).md")).toBe('/Inbox/Call Ana.md');
    expect(originalOfConflict('/Inbox/Call Ana.md')).toBe(null);
  });
});
