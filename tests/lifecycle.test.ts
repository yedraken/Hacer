import { describe, expect, it } from 'vitest';
import { noteAutosave } from '../src/ui/noteAutosave';
import { nextOccurrence } from '../src/core';
import { isDestructive, planRestore } from '../src/storage/restore';

describe('Repeat dates', () => {
  it('advances past the due date when finished early', () => {
    const today = new Date(2026, 11, 8);
    expect(nextOccurrence('daily', '2026-12-10', today)).toBe('2026-12-11');
    expect(nextOccurrence('weekly:mon', '2026-12-14', today)).toBe('2026-12-21');
    expect(nextOccurrence('weekly', '2026-12-14', today)).toBe('2026-12-21');
    expect(nextOccurrence('every:2w', '2026-12-14', today)).toBe('2026-12-28');
  });

  it('keeps valid intervals longer than 800 days', () => {
    expect(nextOccurrence('every:36mo', '2026-12-14', new Date(2026, 11, 14))).toBe('2029-12-14');
  });
});

describe('Replace preview', () => {
  it('includes different local content under a second capitalisation in the confirmation', () => {
    const first = { path: '/Inbox/Note.md', content: '# Note', rev: '7', mtime: 1, dirty: false, deleted: false };
    const twin = { ...first, path: '/inbox/note.md', content: '# Keep me', rev: null, dirty: true };
    const plan = planRestore([first], [first, twin], 'replace');
    expect(isDestructive(plan)).toBe(true);
    expect(plan.removes).toEqual([twin.path]);
    expect(plan.stats.removed).toBe(1);
    expect(plan.fingerprint).not.toBe(planRestore([first], [first, { ...twin, content: '# Edited' }], 'replace').fingerprint);
  });
});

describe('Note autosave', () => {
  it('flushes the last keystroke immediately on close and never writes an untouched note', async () => {
    const saves: string[] = [];
    const draft = noteAutosave(async (value) => { saves.push(value); }, () => {});
    await draft.flush();
    draft.edit('one');
    draft.edit('one more');
    expect(await draft.flush()).toBe(true);
    await draft.flush();
    expect(saves).toEqual(['one more']);
  });

  it('retains the draft for retry after a failed save', async () => {
    let attempts = 0;
    const saved: string[] = [];
    const draft = noteAutosave(async (value) => {
      if (!attempts++) throw new Error('offline');
      saved.push(value);
    }, () => {});
    draft.edit('keep this');
    expect(await draft.flush()).toBe(false);
    expect(await draft.flush()).toBe(true);
    expect(saved).toEqual(['keep this']);
  });
});
