// Settings → Make it yours: pick a way of working, then choose what shows and in what order. Nothing is
// ever removed (see core/layout.ts), and it's per device, so a phone can be simpler than a computer.
import { useState } from 'react';
import { platform } from '../adapters/platform';
import { settings } from '../app/settings';
import { cleanLayout, moved, ROW_BITS, TASK_FIELDS, TODAY_LIST_LABELS, TODAY_PARTS, TOOLS, WORKFLOWS, workflowOf, type Layout, type Screen } from '../core';
import { useSettings } from './hooks';
import { ArrowDown, ArrowUp, ICON } from './icons';
import { Toggle, btn, ghost, h3, input, note, section } from './kit';

export const SCREEN_LABEL: Record<Screen, string> = { today: 'Today', inbox: 'Inbox', calendar: 'Calendar', habits: 'Habits', projects: 'Projects', review: 'Review' };

export const setLayout = (patch: Partial<Layout>) => settings.update({ layout: cleanLayout({ ...settings.get().layout, ...patch }) });
const flip = <T,>(list: T[], x: T, show: boolean) => (show ? list.filter((y) => y !== x) : [...list, x]);

function Order<T extends string>({ items, label, onMove, show, onShow, locked }: { items: T[]; label: (x: T) => string; onMove: (x: T, by: -1 | 1) => void; show: (x: T) => boolean; onShow: (x: T, v: boolean) => void; locked?: T }) {
  const arrow = 'grid size-11 place-items-center rounded-full text-pencil hover:bg-paper-2 hover:text-ink disabled:opacity-20';
  return (
    <ul className="divide-y divide-rule rounded-lg border border-rule bg-card">
      {items.map((x, i) => (
        <li key={x} className="flex min-h-12 items-center gap-1 pl-3 pr-2">
          <span className={`flex-1 text-[16px] ${show(x) ? 'text-ink' : 'text-pencil'}`}>{label(x)}</span>
          <button type="button" aria-label={`Move ${label(x)} up`} className={arrow} disabled={i === 0} onClick={() => onMove(x, -1)}>
            <ArrowUp {...ICON} size={17} />
          </button>
          <button type="button" aria-label={`Move ${label(x)} down`} className={arrow} disabled={i === items.length - 1} onClick={() => onMove(x, 1)}>
            <ArrowDown {...ICON} size={17} />
          </button>
          <span className="grid w-10 place-items-center">
            {x !== locked && <input type="checkbox" role="switch" aria-label={`Show ${label(x)}`} className="size-6 accent-[var(--ink)]" checked={show(x)} onChange={(e) => onShow(x, e.target.checked)} />}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Switches<K extends string>({ items, hidden, onChange }: { items: Record<K, { label: string; hint?: string }>; hidden: K[]; onChange: (h: K[]) => void }) {
  return (
    <div className="grid gap-x-8 md:grid-cols-2">
      {(Object.keys(items) as K[]).map((k) => (
        <Toggle key={k} label={items[k].label} hint={items[k].hint} on={!hidden.includes(k)} onChange={(v) => onChange(flip(hidden, k, v))} />
      ))}
    </div>
  );
}

export function CustomiseSection() {
  const { layout: l } = useSettings();
  const [undo, setUndo] = useState<{ id: string; prev: Layout } | null>(null);
  const current = workflowOf(l);
  const { fixed: _f, loose: _l, week: _w, ...parts } = TODAY_PARTS;
  void [_f, _l, _w];
  const partsHidden = l.hiddenToday.filter((x): x is keyof typeof parts => x in parts);
  const listsHidden = l.hiddenToday.filter((x) => !(x in parts));
  return (
    <div className="flex flex-col gap-6" data-testid="customise">
      <div className="flex flex-col gap-2">
        <h3 className={h3}>How do you like to work?</h3>
        <p className={note}>Each one only changes what shows on this {platform === 'capacitor' ? 'phone' : 'device'}. Every feature keeps working, and what’s hidden stays under “More”.</p>
        {WORKFLOWS.map((w) => (
          <div key={w.id} className={`flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 ${current === w.id ? 'border-ink' : 'border-rule'}`}>
            <div className="min-w-0 flex-1 basis-56">
              <p className="text-[16px] font-medium text-ink">{w.title}</p>
              <p className={note}>{w.who}</p>
            </div>
            {current === w.id ? (
              <span className="flex items-center gap-2 text-[14px] text-ink">
                ✓ In use
                {undo?.id === w.id && (
                  <button type="button" className={`${ghost} underline`} onClick={() => void setLayout(undo.prev).then(() => setUndo(null))}>
                    Undo
                  </button>
                )}
              </span>
            ) : (
              <button
                type="button"
                className={btn}
                aria-label={`Use ${w.title}`}
                onClick={() => {
                  setUndo({ id: w.id, prev: l });
                  void settings.update({ layout: cleanLayout(w.layout) });
                }}
              >
                Use this
              </button>
            )}
          </div>
        ))}
        {!current && <p className={note}>You’re using your own mix.</p>}
      </div>

      <div className={section}>
        <h3 className={h3}>Screens</h3>
        <Order items={l.screens} label={(x) => SCREEN_LABEL[x]} locked="today" onMove={(x, by) => void setLayout({ screens: moved(l.screens, x, by) })} show={(x) => !l.hiddenScreens.includes(x)} onShow={(x, v) => void setLayout({ hiddenScreens: flip(l.hiddenScreens, x, v) })} />
        <label className={note}>
          Open Hacer on
          <select className={`${input} mt-1 w-auto`} value={l.start} onChange={(e) => void setLayout({ start: e.target.value as Screen })}>
            {l.screens
              .filter((x) => !l.hiddenScreens.includes(x))
              .map((x) => (
                <option key={x} value={x}>
                  {SCREEN_LABEL[x]}
                </option>
              ))}
          </select>
        </label>
      </div>

      <div className={section}>
        <h3 className={h3}>Today</h3>
        <p className={note}>The lists, top to bottom. If a hidden list has tasks in it, Today still says so.</p>
        <Order items={l.todayOrder} label={(x) => TODAY_LIST_LABELS[x]} locked="list" onMove={(x, by) => void setLayout({ todayOrder: moved(l.todayOrder, x, by) })} show={(x) => x === 'list' || !l.hiddenToday.includes(x)} onShow={(x, v) => x !== 'list' && void setLayout({ hiddenToday: flip(l.hiddenToday, x, v) })} />
        <Switches items={parts} hidden={partsHidden} onChange={(h) => void setLayout({ hiddenToday: [...listsHidden, ...h] })} />
      </div>

      <div className={section}>
        <h3 className={h3}>Task details</h3>
        <p className={note}>Date, time and title are always there. A hidden field still shows on tasks that use it, and “More options” brings them all back.</p>
        <Switches items={TASK_FIELDS} hidden={l.hiddenFields} onChange={(h) => void setLayout({ hiddenFields: h })} />
      </div>

      <div className={section}>
        <h3 className={h3}>In the lists</h3>
        <Switches items={ROW_BITS} hidden={l.hiddenRow} onChange={(h) => void setLayout({ hiddenRow: h })} />
      </div>

      <div className={section}>
        <h3 className={h3}>Buttons</h3>
        <Switches items={TOOLS} hidden={l.hiddenTools} onChange={(h) => void setLayout({ hiddenTools: h })} />
      </div>
      <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => void settings.update({ layout: cleanLayout(null) })}>
          Show everything again
        </button>
    </div>
  );
}
