// Round 3 screens and pieces: status wheel (S19), chips (S20), rich notes (S21), snooze (S22),
// rollover sheet (S23), waits-for (S24), habits (S25), horizon bar (S26), matrix, done today, reset.
import { DragDropContext, Draggable, Droppable } from '@hello-pangea/dnd';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { platform } from '../adapters/platform';
import { cardStore } from '../app/cards';
import { showSnackbar } from '../app/events';
import { downloadExport, eraseEverything, resetDevice, resetSettings } from '../app/reset';
import { settings } from '../app/settings';
import {
  completionTime,
  habitId,
  heatmap,
  horizon,
  isJournalPath,
  isSafeChip,
  parseJournal,
  parsePrep,
  quadrantOf,
  quadrantPatch,
  snoozePicks,
  statusHue,
  streak,
  suggestChips,
  todayStr,
  upcomingSteps,
  type Chip,
  type DayLog,
  type Habit,
  type Milestone,
  type Quadrant,
  type Task,
} from '../core';
import { useApp } from './ctx';
import { ICON, Plus, X } from './icons';
import { Empty, SectionTitle, Sheet, Toggle, btn, chip, ghost, input, note, section } from './kit';
import { pushBack } from './backStack';

const h3 = 'text-[17px] font-semibold leading-tight text-ink';

// ---------- S19 status wheel ----------

export function StatusBadge({ status }: { status: string | null | undefined }) {
  if (!status) return null;
  const hue = statusHue(status);
  return (
    <span className="shrink-0 rounded-full px-1.5 text-[11px] font-medium leading-5" style={{ background: `hsl(${hue} 70% 88%)`, color: `hsl(${hue} 60% 22%)` }} data-testid="status-badge">
      {status}
    </span>
  );
}

export function useStatuses(): string[] {
  const { rt, files } = useApp();
  const [list, setList] = useState<string[]>([]);
  useEffect(() => void rt.service.statuses().then(setList), [rt, files]);
  return list;
}

/** Radial menu around the checkbox: hold (touch) or right-click (desktop). */
export function StatusWheel({ task, x, y, onClose }: { task: Task; x: number; y: number; onClose: () => void }) {
  const { rt } = useApp();
  const list = useStatuses().slice(0, 6);
  const [other, setOther] = useState<string | null>(null);
  useEffect(() => pushBack(onClose), [onClose]);
  const r = 84;
  const set = (s: string | null) => void rt.service.setCustomStatus(task.path, s).then(onClose);
  const items: { label: string; run: () => void }[] = [...list.map((s) => ({ label: s, run: () => set(s) })), { label: 'Other…', run: () => setOther('') }, { label: 'Clear', run: () => set(null) }];
  const cx = Math.min(Math.max(x, r + 60), window.innerWidth - r - 60);
  const cy = Math.min(Math.max(y, r + 30), window.innerHeight - r - 30);
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-label="Set a status" data-testid="status-wheel">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/20" onClick={onClose} />
      {other === null ? (
        items.map((it, i) => {
          const a = (i / items.length) * Math.PI * 2 - Math.PI / 2;
          return (
            <button key={it.label} type="button" className={`absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border border-rule bg-card px-3 py-2 text-[13px] shadow-lg ${it.label === 'Clear' ? 'text-pen-red' : 'text-ink'}`} style={{ left: cx + Math.cos(a) * r, top: cy + Math.sin(a) * r }} onClick={it.run}>
              {it.label}
            </button>
          );
        })
      ) : (
        <form
          className="absolute left-1/2 top-1/3 flex w-80 -translate-x-1/2 gap-2 rounded-xl bg-card p-3 shadow-2xl"
          onSubmit={(e) => {
            e.preventDefault();
            if (!other.trim()) return;
            void rt.service.statuses().then((l) => rt.service.saveStatuses([other, ...l]));
            set(other);
          }}
        >
          <input autoFocus className={input} value={other} onChange={(e) => setOther(e.target.value)} placeholder="Waiting on Dave" aria-label="Status" />
          <button type="submit" className={btn}>
            Set
          </button>
        </form>
      )}
    </div>
  );
}

// ---------- S20 chips ----------

const CHIP_ICON: Record<Chip['type'], string> = { contact: '☎', meeting: '🎥', file: '📄', url: '🔗', place: '📍' };

export async function openChip(c: Chip): Promise<void> {
  if (!isSafeChip(c)) return;
  let uri = c.uri.trim();
  if (uri.startsWith('dropbox:')) uri = `https://www.dropbox.com/home${encodeURI(uri.slice(8))}`;
  if (uri.startsWith('gdrive:')) uri = `https://drive.google.com/file/d/${encodeURIComponent(uri.slice(7))}/view`;
  if (uri.startsWith('geo:') && platform !== 'capacitor') {
    const [ll] = uri.slice(4).split('?');
    uri = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ll)}`;
  }
  if (platform === 'tauri') return (await import('@tauri-apps/plugin-opener')).openUrl(uri);
  if (/^https?:/i.test(uri)) window.open(uri, '_blank', 'noopener');
  else location.href = uri;
}

export function ChipRow({ chips, small }: { chips: Chip[]; small?: boolean }) {
  if (!chips.length) return null;
  return (
    <span className={`flex min-w-0 gap-1 ${small ? '' : 'overflow-x-auto pb-1'}`} data-testid="chips">
      {(small ? chips.slice(0, 2) : chips).map((c, i) => (
        <button
          key={i}
          type="button"
          title={c.uri}
          className={`flex shrink-0 items-center gap-1 rounded-full border border-rule bg-card ${small ? 'h-6 px-1.5 text-[11px]' : 'min-h-10 px-3 text-[14px]'} text-ink hover:border-ink`}
          onClick={(e) => (e.stopPropagation(), void openChip(c))}
        >
          <span aria-hidden>{CHIP_ICON[c.type]}</span>
          {!small && c.name}
        </button>
      ))}
    </span>
  );
}

export function ChipEditor({ task }: { task: Task }) {
  const { rt } = useApp();
  const chips = task.chips ?? [];
  const sugg = useMemo(() => suggestChips(`${task.title}\n${task.notes}`, chips), [task.title, task.notes, chips]);
  const [adding, setAdding] = useState<Chip | null>(null);
  const save = (next: Chip[]) => void rt.service.setChips(task.path, next);
  return (
    <div className="flex flex-col gap-2" data-testid="chip-editor">
      <div className="flex flex-wrap items-center gap-1">
        {chips.map((c, i) => (
          <span key={i} className="flex items-center rounded-full border border-rule bg-card pl-3 text-[14px]">
            <button type="button" onClick={() => void openChip(c)}>
              {CHIP_ICON[c.type]} {c.name}
            </button>
            <button type="button" aria-label={`Remove ${c.name}`} className="grid size-9 place-items-center text-pencil" onClick={() => save(chips.filter((_, j) => j !== i))}>
              <X {...ICON} size={14} />
            </button>
          </span>
        ))}
        {sugg.map((c) => (
          <button key={c.uri} type="button" className="min-h-10 rounded-full border border-dashed border-pencil px-3 text-[13px] text-ink-soft" onClick={() => save([...chips, c])}>
            + {c.name}
          </button>
        ))}
        <button type="button" className="grid size-10 place-items-center rounded-full border border-rule" aria-label="Add a chip" onClick={() => setAdding({ type: 'url', name: '', uri: '' })}>
          <Plus {...ICON} size={16} />
        </button>
      </div>
      {adding && (
        <form
          className="flex flex-wrap gap-2 rounded-lg border border-rule p-2"
          onSubmit={(e) => {
            e.preventDefault();
            let uri = adding.uri.trim();
            if (adding.type === 'contact' && /^\+?[\d ()-]{6,}$/.test(uri)) uri = `tel:${uri.replace(/[^\d+]/g, '')}`;
            if (adding.type === 'contact' && /@/.test(uri) && !uri.startsWith('mailto:')) uri = `mailto:${uri}`;
            if ((adding.type === 'url' || adding.type === 'meeting') && !/^https?:/.test(uri)) uri = `https://${uri}`;
            const c = { ...adding, uri, name: adding.name.trim() || uri.replace(/^(tel:|mailto:|https?:\/\/)/, '') };
            if (!isSafeChip(c)) return;
            save([...chips, c]);
            setAdding(null);
          }}
        >
          <select className={`${input} w-auto`} value={adding.type} onChange={(e) => setAdding({ ...adding, type: e.target.value as Chip['type'] })} aria-label="Chip type">
            <option value="contact">Contact</option>
            <option value="meeting">Meeting link</option>
            <option value="url">Web link</option>
            <option value="file">Cloud file</option>
            <option value="place">Place</option>
          </select>
          <input className={`${input} min-w-40 flex-1`} placeholder="Name" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} />
          <input className={`${input} min-w-48 flex-1`} placeholder={{ contact: 'Phone or email', meeting: 'https://zoom.us/j/…', url: 'https://…', file: 'dropbox:/Reports/Q3.pdf', place: 'geo:51.5,-0.12' }[adding.type]} value={adding.uri} onChange={(e) => setAdding({ ...adding, uri: e.target.value })} required />
          <button type="submit" className={btn}>
            Add
          </button>
        </form>
      )}
    </div>
  );
}

// ---------- S21 rich notes (no HTML is ever run) ----------

function inline(
  text: string,
  key: string,
  onLink: (t: string) => void,
  images: (ref: string) => string | null,
  allowWeb: boolean,
  onPreview: (item: { src: string; name: string; isPdf: boolean }) => void,
): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(!\[([^\]]*)\]\(([^)\s]+)\))|(\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\])|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*]+)\*\*)|(\*([^*]+)\*|_([^_]+)_)|(`([^`]+)`)|(https?:\/\/[^\s)]+)/g;
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const k = `${key}-${i++}`;
    if (m[1]) {
      const src = m[3].startsWith('attachment:') ? images(m[3]) : /^https:/.test(m[3]) && allowWeb ? m[3] : null;
      const isPdf = !!src && src.startsWith('data:application/pdf');
      if (src && isPdf) {
        out.push(
          <button
            key={k}
            type="button"
            data-testid="pdf-attachment"
            className="my-1.5 inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-rule bg-card px-3 text-[14px] font-medium text-ink hover:border-ink"
            onClick={(e) => {
              e.stopPropagation();
              onPreview({ src, name: m[2] || 'document.pdf', isPdf: true });
            }}
          >
            📄 {m[2] || 'PDF attachment'} · Preview
          </button>,
        );
      } else if (src) {
        out.push(
          <button
            key={k}
            type="button"
            className="my-2 block max-w-full overflow-hidden rounded-lg border border-rule text-left focus:outline-none focus:ring-2 focus:ring-ink"
            aria-label={`Preview ${m[2] || 'image'}`}
            onClick={(e) => {
              e.stopPropagation();
              onPreview({ src, name: m[2] || 'image', isPdf: false });
            }}
          >
            <img src={src} alt={m[2]} className="max-h-80 max-w-full object-contain" />
          </button>,
        );
      } else {
        out.push(
          <span key={k} className="text-pencil">
            [attachment: {m[2] || m[3]}]
          </span>,
        );
      }
    } else if (m[4]) out.push(<button key={k} type="button" className="font-medium underline decoration-dotted underline-offset-2" onClick={() => onLink(m[5].trim())}>{m[6] ?? m[5]}</button>);
    else if (m[7]) out.push(/^(https?:|mailto:|tel:)/.test(m[9]) ? <a key={k} href={m[9]} target="_blank" rel="noreferrer noopener" className="underline">{m[8]}</a> : <span key={k}>{m[8]}</span>);
    else if (m[10]) out.push(<b key={k}>{m[11]}</b>);
    else if (m[12]) out.push(<i key={k}>{m[13] ?? m[14]}</i>);
    else if (m[15]) out.push(<code key={k} className="rounded bg-paper-2 px-1 text-[0.9em]">{m[16]}</code>);
    else if (m[17]) out.push(<a key={k} href={m[17]} target="_blank" rel="noreferrer noopener" className="break-all underline">{m[17]}</a>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text, onLink }: { text: string; onLink: (target: string) => void }) {
  const { rt, s, files } = useApp();
  const [imgs, setImgs] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ src: string; name: string; isPdf: boolean } | null>(null);
  useEffect(() => {
    const refs = [...text.matchAll(/!\[[^\]]*\]\((attachment:[^)\s]+)\)/g)].map((m) => m[1]);
    if (!refs.length) return;
    let live = true;
    void Promise.all(refs.map(async (r) => [r, await rt.service.attachmentUrl(r)] as const)).then(
      (pairs) => live && setImgs(Object.fromEntries(pairs.filter(([, u]) => u)) as Record<string, string>),
    );
    return () => {
      live = false;
    };
  }, [text, rt, files]);
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let list: ReactNode[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul key={`l${blocks.length}`} className="my-1 list-disc pl-5">{list}</ul>);
    list = [];
  };
  lines.forEach((l, i) => {
    const k = `b${i}`;
    const h = /^(#{1,3})\s+(.*)$/.exec(l);
    const li = /^\s*[-*]\s+(.*)$/.exec(l);
    const q = /^>\s?(.*)$/.exec(l);
    const parts = (t: string) => inline(t, k, onLink, (r) => imgs[r] ?? null, s.loadWebImages, setPreview);
    if (li) return void list.push(<li key={k}>{parts(li[1])}</li>);
    flush();
    if (h) blocks.push(<p key={k} className={h[1].length === 1 ? 'mt-2 text-[19px] font-semibold' : 'mt-2 text-[17px] font-semibold'}>{parts(h[2])}</p>);
    else if (q) blocks.push(<blockquote key={k} className="border-l-2 border-rule pl-3 text-ink-soft">{parts(q[1])}</blockquote>);
    else if (l.trim()) blocks.push(<p key={k}>{parts(l)}</p>);
    else blocks.push(<div key={k} className="h-2" />);
  });
  flush();
  return (
    <>
      <div className="flex flex-col gap-0.5 text-[15px] leading-relaxed text-ink" data-testid="markdown">
        {blocks}
      </div>
      {preview && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/80 p-3 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={preview.name}
          data-testid="attachment-preview"
          onClick={() => setPreview(null)}
        >
          <div className="mb-2 flex items-center justify-between gap-2 text-white" onClick={(e) => e.stopPropagation()}>
            <span className="truncate text-[15px] font-medium">{preview.name}</span>
            <span className="flex shrink-0 items-center gap-2">
              <a
                href={preview.src}
                download={preview.name}
                className="min-h-10 rounded-full bg-white/15 px-3 py-2 text-[14px] text-white hover:bg-white/25"
              >
                Download
              </a>
              <button
                type="button"
                aria-label="Close preview"
                className="min-h-10 rounded-full bg-white/15 px-3 text-[14px] text-white hover:bg-white/25"
                onClick={() => setPreview(null)}
              >
                Close
              </button>
            </span>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center" onClick={(e) => e.stopPropagation()}>
            {preview.isPdf ? (
              <iframe title={preview.name} src={preview.src} className="h-full w-full max-w-4xl rounded-lg bg-white" />
            ) : (
              <img src={preview.src} alt={preview.name} className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
            )}
          </div>
        </div>
      )}
    </>
  );
}

// ---------- S22 snooze ----------

export function SnoozeMenu({ task, onDone }: { task: Task; onDone?: () => void }) {
  const { rt } = useApp();
  const [custom, setCustom] = useState('');
  return (
    <div className="flex flex-wrap gap-1" data-testid="snooze-menu">
      {snoozePicks().map((p) => (
        <button key={p.label} type="button" className={chip(false)} onClick={() => void rt.service.snoozeTask(task.path, p.at).then(onDone)}>
          {p.label}
        </button>
      ))}
      <input type="datetime-local" aria-label="Snooze until" className="min-h-10 rounded-full border border-rule bg-card px-3 text-[14px]" value={custom} onChange={(e) => (setCustom(e.target.value), e.target.value && void rt.service.snoozeTask(task.path, new Date(e.target.value)).then(onDone))} />
      {task.snoozed_until && (
        <button type="button" className={chip(false)} onClick={() => void rt.service.snoozeTask(task.path, null).then(onDone)}>
          Wake now
        </button>
      )}
    </div>
  );
}

// ---------- S24 waits for ----------

export function WaitsFor({ task }: { task: Task }) {
  const { rt, tasks } = useApp();
  const [q, setQ] = useState<string | null>(null);
  const ids = task.blocked_by ?? [];
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  return (
    <div className="flex flex-col gap-1" data-testid="waits-for">
      <div className="flex flex-wrap gap-1">
        {ids.map((id) => (
          <span key={id} className="flex items-center rounded-full border border-rule bg-card pl-3 text-[14px]">
            🔒 {byId.get(id)?.title ?? 'a finished task'}
            <button type="button" aria-label="Remove" className="grid size-9 place-items-center text-pencil" onClick={() => void rt.service.setBlockedBy(task.path, ids.filter((x) => x !== id))}>
              <X {...ICON} size={14} />
            </button>
          </span>
        ))}
        <button type="button" className={chip(false)} onClick={() => setQ('')}>
          Waits for…
        </button>
      </div>
      {q !== null && (
        <div className="rounded-lg border border-rule p-2">
          <input autoFocus className={input} placeholder="Find the task it waits for" value={q} onChange={(e) => setQ(e.target.value)} />
          {tasks
            .filter((x) => x.id !== task.id && x.status !== 'done' && !ids.includes(x.id) && x.title.toLowerCase().includes(q.toLowerCase()))
            .slice(0, 6)
            .map((x) => (
              <button key={x.path} type="button" className="flex min-h-11 w-full items-center px-2 text-left text-[15px] hover:bg-paper-2" onClick={() => void rt.service.setBlockedBy(task.path, [...ids, x.id]).then((ok) => ok && setQ(null))}>
                {x.title} <span className="ml-1 text-pencil">· {x.project}</span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

// ---------- S23 morning check ----------

export function RolloverSheet({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const { rt, tasks } = useApp();
  const list = tasks.filter((t) => paths.includes(t.path) && t.status !== 'done' && !t.due_date);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const left = list.filter((t) => !gone.has(t.path));
  const act = async (t: Task, what: 'today' | 'later' | 'delete') => {
    if (what === 'today') await rt.service.update(t.path, { due_date: todayStr() }, { skipTodayCheck: true });
    if (what === 'delete') await rt.service.remove(t.path, false);
    setGone(new Set([...gone, t.path]));
  };
  useEffect(() => {
    if (!left.length) onClose();
  }, [left.length, onClose]);
  return (
    <Sheet title="These didn’t happen yesterday" onClose={onClose} testId="rollover-sheet">
      <p className={`${note} mb-2`}>Move each to Today, push it to Later, or delete it.</p>
      <button type="button" className={`${btn} mb-3`} onClick={() => void Promise.all(left.map((t) => act(t, 'today')))}>
        All to Today
      </button>
      {left.map((t) => (
        <div key={t.path} className="flex min-h-14 items-center gap-1 border-b border-rule">
          <span className="min-w-0 flex-1 truncate text-[16px]">{t.title}</span>
          <button type="button" className="min-h-11 rounded-md bg-ink px-3 text-[14px] text-paper" onClick={() => void act(t, 'today')}>
            Today
          </button>
          <button type="button" className="min-h-11 px-2 text-[14px]" onClick={() => void act(t, 'later')}>
            Later
          </button>
          <button type="button" className="min-h-11 px-2 text-[14px] text-pen-red" onClick={() => void act(t, 'delete')}>
            Delete
          </button>
        </div>
      ))}
    </Sheet>
  );
}

// ---------- S25 habits ----------

export function useHabits(): { habits: Habit[]; logs: Map<string, DayLog> } {
  const { rt, files } = useApp();
  const [habits, setHabits] = useState<Habit[]>([]);
  useEffect(() => void rt.service.habits().then(setHabits), [rt, files]);
  const logs = useMemo(() => {
    const m = new Map<string, DayLog>();
    for (const f of files) if (!f.deleted && isJournalPath(f.path)) {
      const l = parseJournal(f.path, f.content);
      m.set(l.date, l);
    }
    return m;
  }, [files]);
  return { habits, logs };
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** One habit in full: name, today's progress, streaks, the last 7 days and the year. */
export function HabitDetail({ habit: h, onClose }: { habit: Habit; onClose: () => void }) {
  const { rt } = useApp();
  const { logs } = useHabits();
  const v = logs.get(todayStr())?.habits[h.id];
  const st = streak(h, logs);
  const done = h.kind === 'bool' ? v === true : Number(v ?? 0) >= h.target;
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    const key = todayStr(d);
    const val = logs.get(key)?.habits[h.id];
    const scheduled = h.days.includes(d.getDay());
    const hit = h.kind === 'bool' ? val === true : Number(val ?? 0) >= h.target;
    return { key, label: DAY_NAMES[d.getDay()], scheduled, hit, val };
  });
  return (
    <Sheet title={`${h.icon} ${h.name}`} onClose={onClose} testId="habit-detail">
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-4 rounded-xl border border-rule bg-card p-4">
          <span className="grid size-16 shrink-0 place-items-center rounded-full text-[30px]" style={{ background: done ? 'var(--hl)' : 'var(--paper-2)' }}>
            {h.icon}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[17px] font-semibold leading-snug text-ink">{h.name}</p>
            <p className="text-[14px] text-ink-soft">
              Today: {h.kind === 'bool' ? (done ? 'done ✓' : 'not yet') : `${Number(v ?? 0)} of ${h.target}${h.unit ? ` ${h.unit}` : ''}`}
            </p>
            <p className="text-[13px] text-pencil">
              {h.days.length === 7 ? 'Every day' : h.days.map((d) => DAY_NAMES[d]).join(', ')} · streak {st.current} · best {st.best}
            </p>
          </div>
        </div>
        {h.kind === 'bool' ? (
          <button type="button" className={btn} onClick={() => void rt.service.logHabit(h, { value: !done })}>
            {done ? 'Undo today' : 'Mark done for today'}
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <button type="button" aria-label="Less" className={`${ghost} w-14 border border-rule text-[20px]`} onClick={() => void rt.service.logHabit(h, { value: Math.max(0, Number(v ?? 0) - h.step) })}>
              −
            </button>
            <input
              className={`${input} w-24 text-center`}
              inputMode="decimal"
              aria-label={`${h.name} today`}
              value={String(v ?? 0)}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (!Number.isNaN(n)) void rt.service.logHabit(h, { value: Math.max(0, n) });
              }}
            />
            <button type="button" aria-label="More" className={`${btn} w-14 text-[20px]`} onClick={() => void rt.service.logHabit(h)}>
              +
            </button>
            <span className="text-[14px] text-pencil">
              {h.unit || 'times'} (goal {h.target})
            </span>
          </div>
        )}
        <div>
          <p className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-pencil">Last 7 days</p>
          <div className="grid grid-cols-7 gap-1">
            {week.map((d) => (
              <button
                key={d.key}
                type="button"
                title={d.key}
                className={`flex flex-col items-center gap-1 rounded-lg py-2 text-[12px] ${d.hit ? 'bg-[var(--hl)] text-ink' : d.scheduled ? 'border border-rule text-ink-soft' : 'text-pencil opacity-60'}`}
                onClick={() => void rt.service.logHabit(h, { date: d.key, value: h.kind === 'bool' ? !d.hit : d.hit ? 0 : h.target })}
              >
                <span>{d.label}</span>
                <span className="text-[14px]">{d.hit ? '✓' : d.scheduled ? '·' : '–'}</span>
              </button>
            ))}
          </div>
          <p className="mt-1 text-[12px] text-pencil">Tap a day to fix it if you forgot to log.</p>
        </div>
        <Heatmap habit={h} />
      </div>
    </Sheet>
  );
}

export function HabitRow({ pinned }: { pinned?: boolean }) {
  const { rt } = useApp();
  const { habits, logs } = useHabits();
  const today = logs.get(todayStr());
  const dow = new Date().getDay();
  const list = habits.filter((h) => h.days.includes(dow));
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const [open, setOpen] = useState<Habit | null>(null);
  if (!list.length) return null;
  return (
    <>
      <div className={`flex gap-2 overflow-x-auto px-2 py-2 ${pinned ? 'border-t border-rule bg-paper/95' : ''}`} data-testid="habit-row" aria-label="Habits">
        {list.map((h) => {
          const v = today?.habits[h.id];
          const ratio = h.kind === 'bool' ? (v === true ? 1 : 0) : Math.min(1, Number(v ?? 0) / h.target);
          const s = streak(h, logs).current;
          const progress = h.kind === 'bool' ? (ratio >= 1 ? 'Done ✓' : 'Tap when done') : `${Number(v ?? 0)}/${h.target}${h.unit ? ` ${h.unit}` : ''}`;
          return (
            <button
              key={h.id}
              type="button"
              aria-pressed={ratio >= 1}
              aria-label={`${h.name}: ${progress}. Hold for details.`}
              className={`flex min-w-[9.5rem] max-w-[13rem] shrink-0 items-center gap-2 rounded-2xl border py-1.5 pl-1.5 pr-3 text-left ${ratio >= 1 ? 'border-transparent bg-[var(--hl)]/40' : 'border-rule bg-card'}`}
              onClick={() => {
                if (held.current) return void (held.current = false);
                void rt.service.logHabit(h);
              }}
              onContextMenu={(e) => (e.preventDefault(), setOpen(h))}
              onPointerDown={() => {
                held.current = false;
                hold.current = setTimeout(() => {
                  held.current = true;
                  setOpen(h);
                }, 500);
              }}
              onPointerUp={() => hold.current && clearTimeout(hold.current)}
              onPointerLeave={() => hold.current && clearTimeout(hold.current)}
            >
              <span className="relative grid size-10 shrink-0 place-items-center rounded-full text-[18px]" style={{ background: ratio >= 1 ? 'var(--hl)' : `conic-gradient(var(--hl) ${ratio * 360}deg, var(--paper-2) 0)` }}>
                <span className={`grid size-8 place-items-center rounded-full ${ratio >= 1 ? '' : 'bg-card'}`}>{h.icon}</span>
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="line-clamp-2 text-[13px] font-medium leading-tight text-ink">{h.name}</span>
                <span className="text-[11px] text-ink-soft">
                  {progress}
                  {s > 1 ? ` · ${s}🔥` : ''}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {open && <HabitDetail habit={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function Heatmap({ habit }: { habit?: Habit }) {
  const { habits, logs } = useHabits();
  const data = heatmap(habits, logs, new Date(), habit?.id);
  const weeks: { date: string; value: number }[][] = [];
  data.forEach((d, i) => {
    if (i % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1].push(d);
  });
  const st = habit ? streak(habit, logs) : null;
  return (
    <div>
      {habit && (
        <p className="mb-1 text-[14px] text-ink">
          {habit.icon} {habit.name} <span className="text-pencil">· streak {st!.current} · best {st!.best}</span>
        </p>
      )}
      <svg viewBox={`0 0 ${weeks.length * 12} 84`} className="w-full" role="img" aria-label={`${habit?.name ?? 'All habits'}: last 365 days`}>
        {weeks.map((w, x) =>
          w.map((d, y) => (
            <rect key={d.date} x={x * 12} y={y * 12} width={10} height={10} rx={2} fill={d.value === 0 ? 'var(--paper-2)' : 'var(--hl)'} opacity={d.value === 0 ? 1 : 0.35 + d.value * 0.65}>
              <title>{`${d.date}: ${Math.round(d.value * 100)}%`}</title>
            </rect>
          )),
        )}
      </svg>
    </div>
  );
}

export function HabitsOverview() {
  const { habits } = useHabits();
  const [open, setOpen] = useState<Habit | null>(null);
  if (!habits.length) return null;
  return (
    <div data-testid="habits-overview">
      <SectionTitle>Habits · last 365 days</SectionTitle>
      <div className="flex flex-col gap-4">
        {habits.map((h) => (
          <button key={h.id} type="button" className="rounded-lg text-left hover:bg-paper-2" onClick={() => setOpen(h)} aria-label={`${h.name}: details`}>
            <Heatmap habit={h} />
          </button>
        ))}
      </div>
      {open && <HabitDetail habit={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function HabitsSettings() {
  const { rt } = useApp();
  const { habits } = useHabits();
  const [draft, setDraft] = useState<Habit | null>(null);
  const blank: Habit = { id: '', name: '', icon: '💧', kind: 'bool', target: 1, unit: '', step: 1, days: [0, 1, 2, 3, 4, 5, 6] };
  const save = async (h: Habit) => {
    const id = h.id || habitId(h.name);
    await rt.service.saveHabits([...habits.filter((x) => x.id !== id), { ...h, id }]);
    setDraft(null);
  };
  return (
    <div className={section} data-testid="habits-settings">
      <h3 className={h3}>Habits</h3>
      <p className={note}>Logged once a day in /Journals and shown on Today: tap to log, hold to see the habit in full. Days you don’t schedule never break a streak.</p>
      {habits.map((h) => (
        <div key={h.id} className="flex min-h-12 items-center gap-2 border-b border-rule">
          <span className="text-[20px]">{h.icon}</span>
          <span className="flex-1 text-[15px]">
            {h.name}
            {h.kind === 'count' && <span className="text-pencil"> · {h.target} {h.unit}</span>}
          </span>
          <button type="button" className="min-h-10 px-2 text-[14px]" onClick={() => setDraft(h)}>
            Edit
          </button>
          <button type="button" className="min-h-10 px-2 text-[14px] text-pen-red" onClick={() => void rt.service.saveHabits(habits.filter((x) => x.id !== h.id))}>
            Remove
          </button>
        </div>
      ))}
      {draft ? (
        <form className="flex flex-col gap-2 rounded-lg border border-rule p-3" onSubmit={(e) => (e.preventDefault(), draft.name.trim() && void save(draft))}>
          <div className="flex gap-2">
            <input className={`${input} w-16 text-center`} aria-label="Icon" value={draft.icon} onChange={(e) => setDraft({ ...draft, icon: e.target.value.slice(0, 4) })} />
            <input className={input} placeholder="Drink water" aria-label="Name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoFocus />
          </div>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={chip(draft.kind === 'bool')} onClick={() => setDraft({ ...draft, kind: 'bool', target: 1 })}>
              Yes / no
            </button>
            <button type="button" className={chip(draft.kind === 'count')} onClick={() => setDraft({ ...draft, kind: 'count' })}>
              Amount
            </button>
          </div>
          {draft.kind === 'count' && (
            <div className="flex flex-wrap gap-2">
              <label className={note}>
                Target <input type="number" className={`${input} w-24`} value={draft.target} onChange={(e) => setDraft({ ...draft, target: Number(e.target.value) || 1 })} />
              </label>
              <label className={note}>
                Unit <input className={`${input} w-24`} value={draft.unit} placeholder="oz" onChange={(e) => setDraft({ ...draft, unit: e.target.value })} />
              </label>
              <label className={note}>
                Each tap adds <input type="number" className={`${input} w-24`} value={draft.step} onChange={(e) => setDraft({ ...draft, step: Number(e.target.value) || 1 })} />
              </label>
            </div>
          )}
          <div className="flex gap-0.5">
            {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => (
              <button key={i} type="button" aria-pressed={draft.days.includes(i)} className={`grid size-10 place-items-center rounded-full text-[13px] ${draft.days.includes(i) ? 'bg-ink text-paper' : 'text-ink-soft'}`} onClick={() => setDraft({ ...draft, days: draft.days.includes(i) ? draft.days.filter((x) => x !== i) : [...draft.days, i].sort() })}>
                {d}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <button type="submit" className={btn}>
              Save
            </button>
            <button type="button" className={ghost} onClick={() => setDraft(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => setDraft(blank)}>
          Add a habit
        </button>
      )}
    </div>
  );
}

// ---------- S26 horizon bar ----------

export function useMilestones(): Milestone[] {
  const { rt, files } = useApp();
  return useMemo(() => rt.service.milestonesFrom(files), [rt, files]);
}

export function HorizonBar() {
  const list = useMilestones();
  const [open, setOpen] = useState<Milestone | null>(null);
  const [adding, setAdding] = useState(false);
  const pills = horizon(list);
  return (
    <div className="mb-2 flex items-center gap-2 overflow-x-auto pb-1" data-testid="horizon">
      {pills.map(({ m, label, intensity }) => (
        <button
          key={m.path}
          type="button"
          className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] ${intensity === 'now' ? 'border-2 border-pen-red font-bold text-pen-red' : intensity === 'near' ? 'hl text-hl-ink' : 'border border-rule bg-paper-2 text-ink-soft'}`}
          onClick={() => setOpen(m)}
        >
          <span aria-hidden>{m.icon}</span> {m.title} · {label}
        </button>
      ))}
      <button type="button" className="shrink-0 rounded-full border border-dashed border-pencil px-3 py-1.5 text-[13px] text-ink-soft" onClick={() => setAdding(true)}>
        + Countdown
      </button>
      {open && <MilestoneSheet m={open} onClose={() => setOpen(null)} />}
      {adding && <NewMilestone onClose={() => setAdding(false)} />}
    </div>
  );
}

export function NewMilestone({ onClose, title = '', date = '' }: { onClose: () => void; title?: string; date?: string }) {
  const { rt } = useApp();
  const [t, setT] = useState(title);
  const [d, setD] = useState(date);
  const [yearly, setYearly] = useState(/birthday|anniversary/i.test(title));
  return (
    <Sheet title="New countdown" onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => (e.preventDefault(), t.trim() && d && void rt.service.createMilestone(t.trim(), d, yearly).then(() => rt.service.spawnEventTasks()).then(onClose))}>
        <label className={note}>
          What
          <input className={`${input} mt-1`} value={t} onChange={(e) => setT(e.target.value)} placeholder="Mom’s 60th birthday" autoFocus />
        </label>
        <label className={note}>
          When
          <input type="date" className={`${input} mt-1`} value={d} onChange={(e) => setD(e.target.value)} required />
        </label>
        <Toggle on={yearly} onChange={setYearly} label="Every year" />
        <p className={note}>Birthdays, weddings, trips and launches get prep tasks automatically, a few days before.</p>
        <button type="submit" className={btn}>
          Add countdown
        </button>
      </form>
    </Sheet>
  );
}

function MilestoneSheet({ m, onClose }: { m: Milestone; onClose: () => void }) {
  const { rt } = useApp();
  const [steps, setSteps] = useState<{ text: string; day: string }[]>([]);
  useEffect(() => void rt.service.prepFor(m).then((src) => setSteps(upcomingSteps(m, parsePrep(src, m.title)))), [rt, m]);
  return (
    <Sheet title={`${m.icon} ${m.title}`} onClose={onClose}>
      <p className="text-[16px]">
        {new Date(`${m.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        {m.yearly && <span className="text-pencil"> · every year</span>}
      </p>
      <SectionTitle>Prep tasks{m.template ? ` (${m.template})` : ''}</SectionTitle>
      {steps.length ? (
        steps.map((s) => (
          <p key={s.text} className="flex min-h-10 items-center justify-between border-b border-rule text-[15px]">
            {s.text}
            <span className="text-pencil">{s.day <= todayStr() ? 'added' : `appears ${new Date(`${s.day}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}`}</span>
          </p>
        ))
      ) : (
        <p className={note}>No prep template. Add one at /Templates/Events/&lt;Name&gt;.md with lines like “- [ ] Buy a gift @-7d”.</p>
      )}
      <button type="button" className={`${ghost} mt-4 text-pen-red`} onClick={() => void rt.service.remove(m.path, true, 'Countdown removed').then(onClose)}>
        Remove countdown
      </button>
    </Sheet>
  );
}

// ---------- Eisenhower matrix ----------

const QUADS: [Quadrant, string, string][] = [
  ['do', 'Do now', 'Important · urgent'],
  ['plan', 'Plan', 'Important · not urgent'],
  ['delegate', 'Delegate', 'Urgent · not important'],
  ['drop', 'Drop', 'Neither'],
];

export function MatrixView({ onClose }: { onClose: () => void }) {
  const { rt, tasks, openTask } = useApp();
  const open = tasks.filter((t) => t.status !== 'done');
  const move = (task: Task, to: Quadrant) => {
    if (quadrantOf(task) === to) return;
    void rt.service.update(task.path, quadrantPatch(task, to), { skipTodayCheck: true }).catch(() =>
      showSnackbar({ key: 'matrix-move', message: 'Couldn’t move this task. Try again.' }),
    );
  };
  return (
    <Sheet title="Eisenhower matrix" onClose={onClose} wide testId="matrix">
      <p className={`${note} mb-3`}>Drag or hold a task to move it. Moving changes its star and urgency. Drop keeps the task.</p>
      <DragDropContext onDragEnd={({ draggableId, destination }) => {
        const task = open.find((t) => t.path === draggableId);
        if (task && destination) move(task, destination.droppableId as Quadrant);
      }}>
        <div className="grid grid-cols-2 gap-2">
          {QUADS.map(([q, title, sub]) => {
            const items = open.filter((t) => quadrantOf(t) === q);
            return (
              <Droppable key={q} droppableId={q}>
                {(drop, state) => (
                  <section ref={drop.innerRef} {...drop.droppableProps} aria-label={title}
                    className={`min-h-40 rounded-xl border p-2 ${state.isDraggingOver ? 'border-ink bg-paper-2' : 'border-rule bg-paper'}`}>
                    <h3 className="text-[15px] font-semibold">{title} · {items.length}</h3>
                    <p className="mb-2 text-xs text-pencil">{sub}</p>
                    {items.map((task, index) => (
                      <Draggable key={task.path} draggableId={task.path} index={index}>
                        {(drag, snapshot) => (
                          <article ref={drag.innerRef} {...drag.draggableProps}
                            className={`mb-2 rounded-lg border border-rule bg-card p-2 ${snapshot.isDragging ? 'shadow-lg' : ''}`}>
                            <div {...drag.dragHandleProps} className="flex cursor-grab items-center gap-1 text-sm">
                              <span aria-hidden="true" className="text-pencil">⠿</span>
                              <span className="flex-1 break-words [overflow-wrap:anywhere]" onClick={() => openTask(task)}>{task.title}</span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center justify-between text-xs text-pencil">
                              <button type="button" className="min-h-8 underline" aria-label={`Open ${task.title}`} onClick={() => openTask(task)}>Open</button>
                              <select aria-label={`Move ${task.title}`} className="h-8 max-w-full rounded bg-card" value={q} onChange={(e) => move(task, e.target.value as Quadrant)}>
                                {QUADS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                              </select>
                            </div>
                          </article>
                        )}
                      </Draggable>
                    ))}
                    {drop.placeholder}
                  </section>
                )}
              </Droppable>
            );
          })}
        </div>
      </DragDropContext>
    </Sheet>
  );
}

// ---------- Done today ----------

export function DoneToday() {
  const { tasks, logs } = useApp();
  const today = new Date().toDateString();
  const done = tasks.filter((t) => t.status === 'done' && completionTime(t, logs.get(t.id))?.toDateString() === today);
  if (!done.length) return null;
  const mins = done.reduce((s, t) => s + t.estimated_minutes, 0);
  return (
    <div className="mt-6 flex items-center gap-3 rounded-xl bg-[color-mix(in_srgb,var(--hl)_25%,var(--card))] p-3" data-testid="done-today">
      <span className="text-[26px] font-bold text-ink">{done.length}</span>
      <span className="text-[14px] text-ink">
        done today · <b>{mins >= 60 ? `${Math.round(mins / 6) / 10} h` : `${mins} min`}</b> reclaimed
      </span>
    </div>
  );
}

// ---------- extra cards ----------

export function Round3Cards() {
  const { rt, tasks } = useApp();
  const [cards, setCards] = useState<import('../app/cards').Card[]>([]);
  const [countdown, setCountdown] = useState<{ title: string; date: string; id: string } | null>(null);
  useEffect(() => cardStore.subscribe(setCards), []);
  const mine = cards.filter((c) => c.kind === 'countdown' || c.kind === 'quickdo');
  return (
    <>
      {mine.map((c) =>
        c.kind === 'countdown' ? (
          <div key={c.id} className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-rule bg-card p-3" data-testid="countdown-card">
            <p className="flex-1 text-[15px]">
              Make <b>{c.title}</b> a countdown with prep tasks?
            </p>
            <button type="button" className="min-h-11 rounded-md bg-ink px-3 text-[14px] text-paper" onClick={() => setCountdown({ title: c.title, date: c.date, id: c.id })}>
              Make countdown
            </button>
            <button type="button" className="min-h-11 px-3 text-[14px]" onClick={() => void cardStore.remove(c.id)}>
              No
            </button>
          </div>
        ) : c.kind === 'quickdo' ? (
          <QuickDo key={c.id} id={c.id} title={c.title} onDone={() => void rt.service.setStatus(c.path, 'done', false).then(() => cardStore.remove(c.id))} />
        ) : null,
      )}
      {countdown && (
        <NewMilestone
          title={countdown.title}
          date={countdown.date}
          onClose={() => {
            const t = tasks.find((x) => `cd-${x.id}` === countdown.id);
            void cardStore.remove(countdown.id);
            if (t) void rt.service.remove(t.path, false, 'Now a countdown');
            setCountdown(null);
          }}
        />
      )}
    </>
  );
}

/** 2-minute rule: do it now, with a bar that runs for two minutes. */
function QuickDo({ id, title, onDone }: { id: string; title: string; onDone: () => void }) {
  const [start] = useState(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, 120 - (now - start) / 1000);
  return (
    <div className="mb-2 rounded-lg border-2 border-ink bg-card p-3" data-testid="quickdo-card">
      <p className="text-[15px]">
        <b>{title}</b> takes a moment. Do it now?
      </p>
      <div className="my-2 h-1.5 overflow-hidden rounded-full bg-paper-2">
        <div className="h-full bg-ink" style={{ width: `${(left / 120) * 100}%`, transition: 'width 0.5s linear' }} />
      </div>
      <div className="flex gap-2">
        <button type="button" className="min-h-11 rounded-md bg-ink px-3 text-[14px] text-paper" onClick={onDone}>
          Done
        </button>
        <button type="button" className="min-h-11 px-3 text-[14px]" onClick={() => void cardStore.remove(id)}>
          Later
        </button>
      </div>
    </div>
  );
}

// ---------- settings ----------

export function Round3Settings() {
  const { s, rt, files } = useApp();
  const statuses = useStatuses();
  const [newStatus, setNewStatus] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveQ, setArchiveQ] = useState('');
  const [archiveShown, setArchiveShown] = useState(60);
  const [archiving, setArchiving] = useState(false);
  const archived = useMemo(() => {
    const raw = files.filter((f) => !f.deleted && f.path.toLowerCase().startsWith('/_archive/') && f.path.toLowerCase().endsWith('.md'));
    return raw.sort((a, b) => b.mtime - a.mtime);
  }, [files]);

  const filteredArchive = useMemo(() => {
    const q = archiveQ.trim().toLowerCase();
    if (!q) return archived;
    return archived.filter((f) => f.path.toLowerCase().includes(q) || f.content.toLowerCase().includes(q));
  }, [archived, archiveQ]);

  const runArchiveNow = async () => {
    if (archiving) return;
    setArchiving(true);
    try {
      const days = s.archiveDoneDays || 30;
      const moved = await rt.service.autoArchive(days);
      showSnackbar({
        key: 'archive-now',
        message: moved ? `Archived ${moved} completed task${moved === 1 ? '' : 's'}` : `No completed tasks older than ${days} days`,
      });
    } finally {
      setArchiving(false);
    }
  };

  return (
    <>
      <div className={section}>
        <h3 className={h3}>When Today’s tasks don’t get done</h3>
        <div className="flex flex-col gap-1" role="radiogroup" aria-label="Rollover">
          {(
            [
              ['snowball', 'Snowball', 'They stay on Today with a red Overdue flag.'],
              ['morning', 'Morning check', 'Next morning you decide for each: Today, Later or delete.'],
              ['clean', 'Clean slate', 'They move to Later, marked as didn’t happen. Today starts empty.'],
            ] as const
          ).map(([v, l, d]) => (
            <button key={v} type="button" role="radio" aria-checked={s.rolloverMode === v} className={`flex flex-col items-start rounded-lg border p-3 text-left ${s.rolloverMode === v ? 'border-ink bg-card' : 'border-rule'}`} onClick={() => void settings.update({ rolloverMode: v })}>
              <span className="text-[15px] font-medium">{l}</span>
              <span className={note}>{d}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className={note}>
            Move done tasks to the archive after
            <select className={`${input} mt-1 w-auto`} value={s.archiveDoneDays} onChange={(e) => void settings.update({ archiveDoneDays: Number(e.target.value) as 0 | 7 | 30 | 90 })}>
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
              <option value={0}>Never</option>
            </select>
          </label>
          <button type="button" disabled={archiving} className={ghost} onClick={() => void runArchiveNow()}>
            {archiving ? 'Archiving…' : 'Archive now'}
          </button>
          <button type="button" data-testid="browse-archive" className={ghost} onClick={() => setArchiveOpen(true)}>
            Browse archive ({archived.length})
          </button>
        </div>
        <Toggle on={s.quickDo} onChange={(v) => void settings.update({ quickDo: v })} label="2-minute rule" hint="For the quickest things you type (send, reply, pay…), offer to do it right now." />
        <Toggle on={s.tshirtSizes} onChange={(v) => void settings.update({ tshirtSizes: v })} label="Show sizes (XS–XL) next to minutes" />
      </div>
      {archiveOpen && (
        <Sheet title={`Archive · ${archived.length}`} onClose={() => setArchiveOpen(false)} testId="archive-sheet">
          <div className="flex flex-col gap-3">
            <input
              type="search"
              className={input}
              placeholder="Search archived tasks…"
              value={archiveQ}
              onChange={(e) => {
                setArchiveQ(e.target.value);
                setArchiveShown(60);
              }}
              aria-label="Search archive"
            />
            {filteredArchive.length === 0 ? (
              <p className={note}>{archived.length ? 'Nothing matches your search.' : 'No archived tasks yet.'}</p>
            ) : (
              <ul className="flex flex-col divide-y divide-rule">
                {filteredArchive.slice(0, archiveShown).map((f) => {
                  const title = /^title:\s*"?([^"\n]+)"?/m.exec(f.content)?.[1] ?? f.path.split('/').pop()!.replace(/\.md$/i, '');
                  const rel = f.path.replace(/^\/_Archive\//i, '').replace(/\/[^/]+$/, '');
                  return (
                    <li key={f.path} className="flex min-h-12 items-center justify-between gap-2 py-1.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] text-ink">{title}</p>
                        <p className="truncate text-[12px] text-pencil">{rel}</p>
                      </div>
                      <button
                        type="button"
                        className="min-h-10 shrink-0 rounded-full border border-rule px-3 text-[13px] font-medium text-ink hover:border-ink"
                        onClick={async () => {
                          const dest = await rt.service.restoreArchived(f.path);
                          if (dest) showSnackbar({ key: `unarch-${f.path}`, message: `Restored “${title}”` });
                        }}
                      >
                        Restore
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {filteredArchive.length > archiveShown && (
              <button type="button" className={ghost} onClick={() => setArchiveShown((n) => n + 60)}>
                Show more ({filteredArchive.length - archiveShown} remaining)
              </button>
            )}
          </div>
        </Sheet>
      )}
      <div className={section}>
        <h3 className={h3}>Statuses</h3>
        <p className={note}>Hold a task’s checkbox (or right-click it) to pick one. Synced to your other devices.</p>
        <div className="flex flex-wrap gap-1">
          {statuses.map((x) => (
            <span key={x} className="flex items-center rounded-full border border-rule bg-card pl-3 text-[14px]">
              {x}
              <button type="button" aria-label={`Remove ${x}`} className="grid size-9 place-items-center text-pencil" onClick={() => void rt.service.saveStatuses(statuses.filter((y) => y !== x))}>
                <X {...ICON} size={14} />
              </button>
            </span>
          ))}
        </div>
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), newStatus.trim() && void rt.service.saveStatuses([...statuses, newStatus]).then(() => setNewStatus('')))}>
          <input className={input} value={newStatus} onChange={(e) => setNewStatus(e.target.value)} placeholder="Waiting on Dave" aria-label="New status" />
          <button type="submit" className={btn}>
            Add
          </button>
        </form>
      </div>
      <div className={section}>
        <h3 className={h3}>Privacy</h3>
        <Toggle on={s.strictPrivacy} onChange={(v) => void settings.update({ strictPrivacy: v })} label="Strict privacy" hint="Nothing you write leaves this device: offline sorting, on-device voice only, no AI briefing." />
        <Toggle on={s.loadWebImages} onChange={(v) => void settings.update({ loadWebImages: v })} label="Load web images in notes" hint="Off by default: loading an image tells that website your IP address and when you read the note." />
      </div>
    </>
  );
}

export function ResetSection() {
  const { rt } = useApp();
  const [level, setLevel] = useState<0 | 2 | 3>(0);
  const [typed, setTyped] = useState('');
  const [exported, setExported] = useState(0);
  const [count, setCount] = useState(10);
  const [progress, setProgress] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const holdT = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!armed) return;
    if (count === 0) {
      void eraseEverything(rt, (d, t) => setProgress(`Deleting ${d} of ${t}…`)).then(({ failed }) => failed && setProgress(`${failed} files couldn’t be deleted. Try again when you’re online.`));
      return;
    }
    const t = setTimeout(() => setCount(count - 1), 1000);
    return () => clearTimeout(t);
  }, [armed, count, rt]);
  return (
    <div className={section} data-testid="reset">
      <h3 className={h3}>Reset</h3>
      <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => confirm('Reset all settings on this device? Tasks and sign-ins stay.') && void resetSettings()}>
        1 · Reset settings
      </button>
      <p className={note}>Theme, digests, contexts and sort orders go back to the defaults. Tasks, sync and keys stay.</p>
      <button
        type="button"
        className={`${ghost} self-start border border-pen-red text-pen-red`}
        onPointerDown={() => (holdT.current = setTimeout(() => void resetDevice(rt), 2000))}
        onPointerUp={() => holdT.current && clearTimeout(holdT.current)}
        onPointerLeave={() => holdT.current && clearTimeout(holdT.current)}
        onClick={() => setLevel(level === 2 ? 0 : 2)}
      >
        2 · Clear this device (hold 2 s)
      </button>
      {level === 2 && <p className={note}>Removes everything stored here: tasks cache, settings, AI keys, sign-ins, reminders, widget data. Your Dropbox or Drive folder isn’t touched: sign in again and your tasks come back.</p>}
      <button type="button" className={`${ghost} self-start border border-pen-red text-pen-red`} onClick={() => setLevel(level === 3 ? 0 : 3)}>
        3 · Erase everything
      </button>
      {level === 3 && (
        <div className="flex flex-col gap-2 rounded-lg border border-pen-red p-3">
          <p className="text-[14px] text-ink">
            Deletes every file in Hacer’s cloud folder (tasks, notes, history, journals, countdowns, templates, the bin, encryption settings) and then clears this device. Dropbox keeps deleted files for 30 days and Drive puts them in its bin, but with encryption on you’d need the old passphrase, which is erased too. Make sure your other devices are synced or offline.
          </p>
          <button type="button" className={btn} onClick={() => void downloadExport().then(setExported)}>
            {exported ? `Downloaded ${exported} files` : 'Download everything (.zip) first'}
          </button>
          <input className={input} placeholder="Type ERASE" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type ERASE to confirm" />
          {!armed ? (
            <button type="button" disabled={typed !== 'ERASE' || !exported || !navigator.onLine} className={`${btn} bg-pen-red`} onClick={() => (setCount(10), setArmed(true))}>
              Erase everything
            </button>
          ) : (
            <button type="button" className={btn} onClick={() => (setArmed(false), setProgress(null))} disabled={count === 0}>
              {count > 0 ? `Erasing in ${count}… Cancel` : (progress ?? 'Erasing…')}
            </button>
          )}
          {!navigator.onLine && <p className="text-[13px] text-pen-red">You need to be online.</p>}
        </div>
      )}
    </div>
  );
}

// ---------- focus lock helpers ----------

/** Speak the briefing with the device's own voice. */
export function speak(text: string): void {
  if (typeof speechSynthesis === 'undefined') return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/\*\*/g, ''));
  u.lang = navigator.language || 'en-GB';
  speechSynthesis.speak(u);
}

export function useEmptyRef() {
  return useRef(null);
}

export { Empty };
