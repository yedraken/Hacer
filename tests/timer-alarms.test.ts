// Release review: timers more than a day away have to go off on the web and Windows with nobody touching the app.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalFile } from '../src/storage/repo';

const files = vi.hoisted(() => new Map<string, unknown>());
vi.mock('../src/storage/db', () => ({ localDb: { files: { all: async () => [...files.values()], subscribe: (cb: (f: unknown[]) => void) => (cb([]), () => {}) }, kv: { get: async () => undefined, set: async () => {}, del: async () => {} } } }));

import { startTimerAlarms, type Announce } from '../src/app/timerAlarms';
import { parseTaskFile, serializeTask } from '../src/core';

describe('timers days away', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-28T10:00') });
    vi.stubGlobal('window', { addEventListener: () => {}, dispatchEvent: () => true });
    vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible' });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); files.clear(); });

  it.each([2, 25, 48, 100])('one %i hours away starts once and ends once', async (hours) => {
    const at = new Date(Date.now() + hours * 3_600_000);
    const p = (x: number) => String(x).padStart(2, '0');
    const t = { ...parseTaskFile('/Inbox/Bake.md', '', () => 'bake'), title: 'Bake', due_date: `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`, due_time: `${p(at.getHours())}:00`, estimated_minutes: 30 as const, timer: true };
    files.set(t.path, { path: t.path, content: serializeTask(t), rev: null, dirty: false, deleted: false, mtime: 0 } satisfies LocalFile);
    const said: string[] = [];
    const announce: Announce = async (o) => void said.push(`${o.kind} ${Math.round((Date.now() - at.getTime()) / 60_000)}`);
    startTimerAlarms(announce);
    await vi.advanceTimersByTimeAsync((hours + 24) * 3_600_000);
    expect(said).toEqual(['timerStart 0', 'timer 30']);
  });
});
