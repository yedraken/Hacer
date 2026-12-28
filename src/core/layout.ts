// What shows where (Settings → Make it yours). Hiding never removes anything: screens stay under "More",
// tasks in a hidden part of Today are one tap away, and a hidden field shows again when a task uses it.
// Hidden things are stored, not shown ones, so anything new in an update appears.

export const SCREENS = ['today', 'inbox', 'calendar', 'habits', 'projects', 'review'] as const;
export type Screen = (typeof SCREENS)[number];

/** The lists on Today, which can be put in any order. */
export const TODAY_LISTS = ['fixed', 'loose', 'list', 'week'] as const;
export type TodayList = (typeof TODAY_LISTS)[number];

type Items = Record<string, { label: string; hint?: string }>;

export const TODAY_LIST_LABELS: Record<TodayList, string> = { fixed: 'Fixed times', loose: 'Through the day', list: 'Today’s list', week: 'This week' };

export const TODAY_PARTS = {
  fixed: { label: 'Fixed times' },
  loose: { label: 'Through the day', hint: '“before bed”, “after lunch”' },
  week: { label: 'This week' },
  contexts: { label: '@list chips' },
  views: { label: 'Saved views' },
  modes: { label: 'List / Kanban / Timeline switch' },
  suggestions: { label: 'Suggested tasks', hint: 'Fills Today up to your focus limit' },
  briefing: { label: 'Morning briefing' },
  habits: { label: 'Habits' },
  countdowns: { label: 'Countdowns' },
  load: { label: 'Too much planned', hint: 'Says when today won’t fit' },
  stuck: { label: 'Tasks you keep putting off' },
  done: { label: 'Done today' },
  side: { label: 'Schedule and coming up', hint: 'Wide screens' },
} satisfies Items;

export const TOOLS = {
  search: { label: 'Search' },
  assistant: { label: 'Assistant' },
  notes: { label: 'Private notes' },
  history: { label: 'Undo history', hint: 'Computer sidebar' },
  projects: { label: 'Project list', hint: 'Computer sidebar' },
} satisfies Items;

export const TASK_FIELDS = {
  parts: { label: 'Time in the day', hint: 'Before bed, after lunch…' },
  start: { label: 'Start / defer until' },
  timer: { label: 'Timer', hint: 'Counts down and goes off' },
  reminder: { label: 'Reminder' },
  status: { label: 'Custom status' },
  links: { label: 'Links, contacts, files' },
  snooze: { label: 'Snooze' },
  waits: { label: 'Waits for' },
  lists: { label: 'Where / lists (@)' },
  alarm: { label: 'Must not miss, remind me here' },
  repeat: { label: 'Repeat' },
  steps: { label: 'Steps' },
  notes: { label: 'Notes' },
  minutes: { label: 'Minutes' },
  energy: { label: 'Energy' },
  urgency: { label: 'Urgency' },
  category: { label: 'Category' },
  project: { label: 'Project' },
} satisfies Items;

export const ROW_BITS = {
  minutes: { label: 'Minutes' },
  project: { label: 'Project' },
  reminder: { label: 'Reminder' },
  best: { label: 'Best time of day', hint: '☀ morning, ◐ afternoon' },
  links: { label: 'Links and contacts' },
} satisfies Items;

export type TodayPart = keyof typeof TODAY_PARTS;
export type Tool = keyof typeof TOOLS;
export type TaskField = keyof typeof TASK_FIELDS;
export type RowBit = keyof typeof ROW_BITS;

export interface Layout {
  /** All screens in your order; the hidden ones are under "More". */
  screens: Screen[];
  hiddenScreens: Screen[];
  /** The screen Hacer opens on. */
  start: Screen;
  todayOrder: TodayList[];
  hiddenToday: TodayPart[];
  hiddenTools: Tool[];
  hiddenFields: TaskField[];
  hiddenRow: RowBit[];
  /** Settings sections kept at the top of the list; the rest are under "More settings". Empty = one list. */
  settingsFirst: string[];
}

export const DEFAULT_LAYOUT: Layout = {
  screens: [...SCREENS],
  hiddenScreens: [],
  start: 'today',
  todayOrder: [...TODAY_LISTS],
  hiddenToday: [],
  hiddenTools: [],
  hiddenFields: [],
  hiddenRow: [],
  settingsFirst: [],
};

const only = <T extends string>(v: unknown, all: readonly T[]): T[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is T => all.includes(x as T)))] : []);
const ordered = <T extends string>(v: unknown, all: readonly T[]): T[] => {
  const mine = only(v, all);
  return [...mine, ...all.filter((x) => !mine.includes(x))];
};

/** Whatever was saved (or came from an older or newer version), made safe. Today always stays in reach. */
export function cleanLayout(v: Partial<Layout> | null | undefined): Layout {
  const hiddenScreens: Screen[] = only(v?.hiddenScreens, SCREENS).filter((x) => x !== 'today');
  const start = only([v?.start], SCREENS)[0] ?? 'today';
  return {
    screens: ordered(v?.screens, SCREENS),
    hiddenScreens,
    start: hiddenScreens.includes(start) ? 'today' : start,
    todayOrder: ordered(v?.todayOrder, TODAY_LISTS),
    hiddenToday: only(v?.hiddenToday, Object.keys(TODAY_PARTS) as TodayPart[]),
    hiddenTools: only(v?.hiddenTools, Object.keys(TOOLS) as Tool[]),
    hiddenFields: only(v?.hiddenFields, Object.keys(TASK_FIELDS) as TaskField[]),
    hiddenRow: only(v?.hiddenRow, Object.keys(ROW_BITS) as RowBit[]),
    settingsFirst: Array.isArray(v?.settingsFirst) ? v.settingsFirst.filter((x) => typeof x === 'string') : [],
  };
}

/** Move an item one place up (-1) or down (1). */
export function moved<T>(list: T[], item: T, by: -1 | 1): T[] {
  const i = list.indexOf(item);
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

export interface Workflow {
  id: string;
  title: string;
  who: string;
  layout: Partial<Layout>;
}

const hideAllBut = <T extends string>(all: Record<T, unknown>, ...keep: T[]) => (Object.keys(all) as T[]).filter((x) => !keep.includes(x));

/** Starting points: what shows, never what's switched on. */
export const WORKFLOWS: Workflow[] = [
  { id: 'everything', title: 'Everything', who: 'All of it in view, as Hacer comes.', layout: {} },
  {
    id: 'simple',
    title: 'Simple list',
    who: 'You write things down and tick them off.',
    layout: {
      hiddenScreens: ['calendar', 'habits', 'projects', 'review'],
      hiddenToday: ['contexts', 'views', 'modes', 'suggestions', 'briefing', 'habits', 'countdowns', 'load', 'side'],
      hiddenTools: ['history', 'projects'],
      hiddenFields: hideAllBut(TASK_FIELDS, 'parts', 'reminder', 'repeat', 'steps', 'notes'),
      hiddenRow: ['minutes', 'best', 'links'],
      settingsFirst: ['customise', 'today', 'reminders', 'sync', 'appearance'],
    },
  },
  {
    id: 'time',
    title: 'Plan by time',
    who: 'You think in hours and fit tasks around your calendar.',
    layout: {
      screens: ['today', 'calendar', 'inbox', 'projects', 'habits', 'review'],
      hiddenScreens: ['habits', 'review'],
      todayOrder: ['fixed', 'loose', 'list', 'week'],
      hiddenToday: ['contexts', 'countdowns', 'suggestions'],
      hiddenFields: ['status', 'waits', 'energy', 'links'],
      settingsFirst: ['customise', 'today', 'calendar', 'reminders', 'sync'],
    },
  },
  {
    id: 'gtd',
    title: 'Getting Things Done',
    who: 'You empty an inbox, sort by project and place, and review every week.',
    layout: {
      screens: ['inbox', 'today', 'projects', 'review', 'calendar', 'habits'],
      hiddenScreens: ['habits'],
      start: 'inbox',
      todayOrder: ['fixed', 'list', 'week', 'loose'],
      hiddenToday: ['suggestions', 'briefing', 'habits'],
      hiddenFields: ['energy', 'alarm'],
      hiddenRow: ['best'],
      settingsFirst: ['customise', 'contexts', 'today', 'calendar', 'sync'],
    },
  },
  {
    id: 'calm',
    title: 'One thing at a time',
    who: 'A long list freezes you. You want the next thing and little else.',
    layout: {
      hiddenScreens: ['calendar', 'projects', 'review'],
      todayOrder: ['loose', 'list', 'fixed', 'week'],
      hiddenToday: ['contexts', 'views', 'modes', 'countdowns', 'week', 'side'],
      hiddenTools: ['history', 'projects'],
      hiddenFields: hideAllBut(TASK_FIELDS, 'parts', 'reminder', 'steps', 'notes', 'minutes'),
      hiddenRow: ['project', 'reminder', 'best', 'links'],
      settingsFirst: ['customise', 'today', 'reminders', 'habits', 'sync'],
    },
  },
];

/** The workflow a layout matches exactly, if any. */
export const workflowOf = (l: Layout): string | null => WORKFLOWS.find((w) => JSON.stringify(cleanLayout(w.layout)) === JSON.stringify(l))?.id ?? null;
