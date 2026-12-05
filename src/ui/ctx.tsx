// App-wide context: runtime, files-derived data and the few actions every screen needs.
import { createContext, useContext } from 'react';
import type { Runtime } from '../app/runtime';
import type { AppSettings } from '../app/settings';
import type { HistoryEvent, ProjectMeta, Task } from '../core';
import type { LocalFile } from '../storage/repo';

export interface AppCtx {
  rt: Runtime;
  s: AppSettings;
  files: LocalFile[];
  tasks: Task[];
  metas: Record<string, ProjectMeta>;
  logs: Map<string, HistoryEvent[]>;
  locked: Set<string>;
  /** Including snoozed tasks. */
  allTasks: Task[];
  hasAi: boolean;
  openTask: (t: Task | string) => void;
  delegate: (t: Task, step?: number) => void;
  share: (t: Task) => void;
  openProject: (p: string) => void;
  openNote: (path: string) => void;
  openSettings: (group?: string) => void;
}

export const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('outside app');
  return c;
}
