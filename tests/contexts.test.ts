import { describe, expect, it } from 'vitest';
import { contextsInUse, inContext, isMuted, parseQuickAdd, registerContexts, type Task } from '../src/core';

const mk = (id: string, tags: string[], status: Task['status'] = 'todo') => ({ id, title: id, tags, status, project: 'Inbox' }) as unknown as Task;

describe('@lists', () => {
  it('a trailing @word is a list, kept out of the title', () => {
    const r = parseQuickAdd('Plant the tulips @garden');
    expect(r.title).toBe('Plant the tulips');
    expect(r.tags).toContain('@garden');
    expect(r.contexts).toEqual(['garden']);
  });
  it('a known place mid-sentence is a list too', () => {
    const r = parseQuickAdd('Buy milk @errands tomorrow');
    expect(r.title).toBe('Buy milk');
    expect(r.tags).toContain('@errands');
  });
  it('a person mid-sentence stays in the title', () => {
    const r = parseQuickAdd('Call @kate about the trip');
    expect(r.title).toBe('Call Kate about the trip');
    expect(r.tags).toContain('@kate');
    expect(r.contexts).toEqual([]);
  });
  it('a context added in settings is recognised anywhere', () => {
    registerContexts(['Studio']);
    expect(parseQuickAdd('Fix the @studio lights').title).toBe('Fix the lights');
    registerContexts([]);
  });
  it('places show their own tasks and tasks that can be done anywhere', () => {
    const home = mk('a', ['@home']), work = mk('b', ['@work']), free = mk('c', []), kate = mk('d', ['@kate']);
    expect([home, work, free, kate].filter((t) => inContext(t, 'Home')).map((t) => t.id)).toEqual(['a', 'c', 'd']);
    expect([home, work, free, kate].filter((t) => inContext(t, 'Work')).map((t) => t.id)).toEqual(['b', 'c', 'd']);
    // Out hides home and work tasks
    expect(isMuted(home, { name: 'Out', mutedProjects: [], mutedTags: [] })).toBe(true);
    expect(isMuted(free, { name: 'Out', mutedProjects: [], mutedTags: [] })).toBe(false);
  });
  it('a person or list shows only its own tasks', () => {
    const ts = [mk('a', ['@kate']), mk('b', []), mk('c', ['@home'])];
    expect(ts.filter((t) => inContext(t, 'kate')).map((t) => t.id)).toEqual(['a']);
  });
  it('counts lists in use, open tasks only', () => {
    expect(contextsInUse([mk('a', ['@home']), mk('b', ['@home', '@kate']), mk('c', ['@kate'], 'done')])).toEqual([
      { tag: '@home', name: 'home', count: 2 },
      { tag: '@kate', name: 'kate', count: 1 },
    ]);
  });
});

describe('@list kinds', () => {
  it('a list shows only its own tasks and does not hide others under a place', () => {
    registerContexts([{ name: 'Groceries', kind: 'list' }, 'Home']);
    const g = mk('g', ['@groceries']), h = mk('h', ['@home']), free = mk('f', []);
    expect([g, h, free].filter((t) => inContext(t, 'Groceries')).map((t) => t.id)).toEqual(['g']);
    expect([g, h, free].filter((t) => inContext(t, 'Home')).map((t) => t.id)).toEqual(['g', 'h', 'f']);
    expect(parseQuickAdd('Get @groceries eggs').title).toBe('Get eggs');
    registerContexts([]);
  });
});

describe('wider places', () => {
  it('@out covers errands, @home covers the garden', () => {
    expect(inContext(mk('a', ['@errands']), 'Out')).toBe(true);
    expect(inContext(mk('b', ['@garden']), 'Home')).toBe(true);
    expect(inContext(mk('c', ['@garden']), 'Work')).toBe(false);
  });
});
