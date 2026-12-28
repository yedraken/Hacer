// Settings (§6.3): a short list of groups, each its own page; a search box; ← back and ✕ always visible.
// On desktop the groups are a sidebar with the page beside it.
import { useState } from 'react';
import { platform } from '../adapters/platform';
import { showSnackbar } from '../app/events';
import type { Runtime } from '../app/runtime';
import { settings, type Digest, type SortingMode } from '../app/settings';
import { CATEGORIES, DAY_PARTS, PART_LABEL, contextKey, contextsInUse } from '../core';
import { useApp } from './ctx';
import { ChevronRight, ICON, Search, X } from './icons';
import { Segmented, Sheet, Toggle, btn, chip, ghost, input, note, section } from './kit';
import { useMediaQuery, useSettings } from './hooks';
import { HabitsSettings } from './Habits';
import { ResetSection, Round3Settings } from './round3';
import { AssistantSettings } from './Assistant';
import { CustomiseSection, setLayout } from './Customise';
import { HelpSection } from './Help';
import { SpreadsheetSection } from './Spreadsheet';
import { UndoHistoryList } from './UndoHistory';
import { AppearanceSection, CalendarSection, FocusSection, KeysSection, PlatformSection, SyncSection, VoiceSection } from './SettingsPanel';

const h3 = 'text-[17px] font-semibold leading-tight text-ink';
const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function SortingSection() {
  const s = useSettings();
  return (
    <div className={section}>
      <h3 className={h3}>Sorting</h3>
      <p className={note}>How new tasks get their minutes, category and urgency.</p>
      <Segmented<SortingMode>
        label="Sorting mode"
        value={s.sorting}
        onChange={(v) => void settings.update({ sorting: v })}
        options={[
          ['offline-first', 'Offline first, AI refines'],
          ['offline-only', 'Offline only'],
          ['ai-first', 'AI first'],
        ]}
      />
      <p className={note}>
        {s.sorting === 'offline-only'
          ? 'Nothing you type is ever sent anywhere. Hacer guesses on the device and learns from your corrections.'
          : s.sorting === 'ai-first'
            ? 'New tasks wait for your AI provider before they become files (the original behaviour).'
            : 'Every capture becomes a task within a second. If you have an AI key, it refines the guess later, unless you’ve already changed it.'}
      </p>
    </div>
  );
}

function TodaySection() {
  const s = useSettings();
  const setDigest = (id: string, patch: Partial<Digest>) => void settings.update({ digests: s.digests.map((d) => (d.id === id ? { ...d, ...patch } : d)) });
  return (
    <>
      <FocusSection />
      <div className={section}>
        <h3 className={h3}>Digests</h3>
        <p className={note}>{platform === 'web' ? 'In a browser, digests only arrive while a tab is open.' : platform === 'tauri' ? 'Delivered while Hacer runs in the tray.' : 'Delivered even when Hacer is closed.'}</p>
        {s.digests.filter((d) => d.id !== 'plan').map((d) => (
          <div key={d.id} className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3">
            <Toggle on={d.enabled} onChange={(v) => setDigest(d.id, { enabled: v })} label={d.name} />
            {d.enabled && (
              <div className="flex flex-wrap items-center gap-2">
                <input type="time" aria-label={`${d.name} time`} className={`${input} w-auto`} value={d.time} onChange={(e) => setDigest(d.id, { time: e.target.value })} />
                <span className="flex gap-0.5">
                  {DAYS.map((label, i) => (
                    <button key={i} type="button" aria-pressed={d.days.includes(i)} aria-label={['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i]} className={`grid size-10 place-items-center rounded-full text-[13px] ${d.days.includes(i) ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`} onClick={() => setDigest(d.id, { days: d.days.includes(i) ? d.days.filter((x) => x !== i) : [...d.days, i].sort() })}>
                      {label}
                    </button>
                  ))}
                </span>
              </div>
            )}
          </div>
        ))}
        <div data-testid="day-times">
          <h3 className={h3}>Your day</h3>
          <p className={note}>For tasks with a loose time, like “before I sleep” or “after lunch”. Roughly when is each one for you? Reminders follow these.</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {DAY_PARTS.map((p) => (
              <label key={p} className={note}>
                {PART_LABEL[p][0].toUpperCase() + PART_LABEL[p].slice(1)}
                <input type="time" className={`${input} mt-1`} value={s.dayTimes[p]} onChange={(e) => e.target.value && void settings.update({ dayTimes: { ...s.dayTimes, [p]: e.target.value } })} />
              </label>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-2" data-testid="evening-settings">
          <h3 className={h3}>Evening plan</h3>
          <Toggle on={s.eveningPlan.on} onChange={(on) => void settings.update({ eveningPlan: { ...s.eveningPlan, on } })} label="Help me plan the evening" hint="A card on Today: what’s left, what fits before bed, what can wait. Replaces the roll-over card." />
          {s.eveningPlan.on && (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <label className={note}>
                From
                <input type="time" aria-label="Evening plan time" className={`${input} mt-1 w-auto`} value={s.eveningPlan.time} onChange={(e) => e.target.value && (void settings.update({ eveningPlan: { ...s.eveningPlan, time: e.target.value }, digests: s.digests.map((d) => (d.id === 'plan' ? { ...d, time: e.target.value } : d)) }))} />
              </label>
              <Toggle
                on={s.digests.some((d) => d.id === 'plan' && d.enabled)}
                onChange={(on) => void settings.update({ digests: [...s.digests.filter((d) => d.id !== 'plan'), ...(on ? [{ id: 'plan', name: 'Evening plan', time: s.eveningPlan.time, days: [0, 1, 2, 3, 4, 5, 6], type: 'evening' as const, enabled: true }] : [])] })}
                label="Notify me too"
              />
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2" data-testid="learning-settings">
          <h3 className={h3}>Learning from you</h3>
          <Toggle on={s.learnTimes} onChange={(v) => void settings.update({ learnTimes: v })} label="Learn how long tasks really take me" hint="From the focus timer, “doing” to done, and your answers. Worked out on this device. Only the assistant can send it to your AI provider, and only if you allow “How you work” in Settings › Assistant." />
          {s.learnTimes && (
            <label className={note}>
              Ask “how long did it take?”
              <select className={`${input} mt-1 w-auto`} value={s.askTook} onChange={(e) => void settings.update({ askTook: e.target.value as typeof s.askTook })}>
                <option value="sometimes">When it would help (up to 3 a day)</option>
                <option value="always">Every time</option>
                <option value="off">Never</option>
              </select>
            </label>
          )}
          <label className={note}>
            Speak up when I’ve put something off
            <select className={`${input} mt-1 w-auto`} value={s.putOffAfter} onChange={(e) => void settings.update({ putOffAfter: Number(e.target.value) as typeof s.putOffAfter })}>
              <option value={2}>2 times</option>
              <option value={3}>3 times</option>
              <option value={5}>5 times</option>
              <option value={0}>Never</option>
            </select>
          </label>
        </div>
        <label className={note}>
          Evening roll-over{s.eveningPlan.on ? ' (used when the evening plan is off)' : ''}
          <input type="time" className={`${input} mt-1 w-auto`} value={s.rolloverTime} onChange={(e) => void settings.update({ rolloverTime: e.target.value })} />
        </label>
        <Toggle on={s.keepMyOrder} onChange={(v) => void settings.update({ keepMyOrder: v })} label="Keep my Today order the next day" />
        <label className={note}>
          Someday picks (3 ideas from the Incubator)
          <span className="mt-1 flex gap-2">
            <select className={`${input} w-auto`} value={s.incubatorDay} onChange={(e) => void settings.update({ incubatorDay: Number(e.target.value) })}>
              {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
            <input type="time" className={`${input} w-auto`} value={s.incubatorTime} onChange={(e) => void settings.update({ incubatorTime: e.target.value })} />
          </span>
        </label>
        <Toggle on={s.importantIncludesUrgent} onChange={(v) => void settings.update({ importantIncludesUrgent: v })} label="Important also shows urgency 4–5" />
      </div>
    </>
  );
}

function RemindersSection() {
  const s = useSettings();
  const r = s.reminders;
  const set = (patch: Partial<typeof r>) => void settings.update({ reminders: { ...r, ...patch } });
  return (
    <div className={section}>
      <h3 className={h3}>Reminders</h3>
      <label className={note}>
        For tasks with a time
        <select className={`${input} mt-1 w-auto`} value={r.defaultBefore ?? 'off'} onChange={(e) => set({ defaultBefore: e.target.value === 'off' ? null : Number(e.target.value) })}>
          <option value="off">Off</option>
          <option value="0">At the time</option>
          <option value="5">5 min before</option>
          <option value="10">10 min before</option>
          <option value="30">30 min before</option>
        </select>
      </label>
      <label className={note}>
        Reminders on this device
        <select className={`${input} mt-1 w-auto`} value={r.scope} onChange={(e) => set({ scope: e.target.value as typeof r.scope })}>
          <option value="all">All</option>
          <option value="mine">Only ones set on this device</option>
          <option value="off">Off</option>
        </select>
      </label>
      {platform === 'capacitor' && <Toggle on={r.insistent} onChange={(v) => set({ insistent: v })} label="Keep buzzing until I respond" />}
      {platform === 'tauri' && <Toggle on={r.loopingSound} onChange={(v) => set({ loopingSound: v })} label="Looping alarm sound" />}
      <Toggle on={s.timerRing} onChange={(v) => void settings.update({ timerRing: v })} label="Timers ring until I answer" hint="Off: they ring once." />
      <Toggle on={r.hideOnLockScreen} onChange={(v) => set({ hideOnLockScreen: v })} label="Hide task names on the lock screen" />
      {platform === 'capacitor' && (
        <button type="button" className={`${ghost} self-start border border-rule`} onClick={async () => (await import('../adapters/nativePlugin')).TriageNative.openExactAlarmSettings()}>
          “Alarms & reminders” permission (rings on time)
        </button>
      )}
      {platform === 'capacitor' && (
        <button type="button" className={`${ghost} self-start border border-rule`} onClick={async () => (await import('../adapters/nativePlugin')).TriageNative.openFullScreenSettings()}>
          Full-screen alarms for “must not miss” tasks
        </button>
      )}
      <p className={note}>Do Not Disturb is respected.</p>
    </div>
  );
}

function ContextsSection() {
  const { rt, tasks } = useApp();
  const s = useSettings();
  const [ssid, setSsid] = useState<string | null>(null);
  const [newCtx, setNewCtx] = useState('');
  const [newCat, setNewCat] = useState('');
  const categories = s.categories?.length ? s.categories : [...CATEGORIES];
  const savedKeys = new Set(s.contexts.map((c) => contextKey(c.name)));
  const adHoc = contextsInUse(tasks).filter((u) => !savedKeys.has(u.name));

  const removeContext = async (name: string) => {
    const cur = settings.get();
    const key = contextKey(name);
    const prev = { contexts: cur.contexts, activeContext: cur.activeContext, contextUntil: cur.contextUntil, wifiContexts: cur.wifiContexts };
    const nextContexts = cur.contexts.filter((c) => contextKey(c.name) !== key);
    const clearActive = cur.activeContext !== null && contextKey(cur.activeContext) === key;
    const nextWifi = Object.fromEntries(Object.entries(cur.wifiContexts).filter(([, v]) => contextKey(v) !== key));
    await settings.update({
      contexts: nextContexts,
      ...(clearActive ? { activeContext: null, contextUntil: null } : {}),
      wifiContexts: nextWifi,
    });
    const stripped = await rt.service.stripContextTag(name);
    showSnackbar({
      key: `rm-ctx-${key}`,
      message: stripped.count ? `Removed @${key} from ${stripped.count} task${stripped.count === 1 ? '' : 's'}` : `Removed @${key}`,
      action: {
        label: 'Undo',
        run: async () => {
          await settings.update(prev);
          for (const r of stripped.restore) await rt.service.writeRaw(r.path, r.content);
        },
      },
    });
  };

  const addContext = () => {
    const n = newCtx.trim().replace(/^@+/, '').replace(/\s+/g, ' ').slice(0, 40);
    if (!n || !contextKey(n)) return;
    if (!s.contexts.some((c) => contextKey(c.name) === contextKey(n))) {
      void settings.update({ contexts: [...s.contexts, { name: n, kind: 'list', mutedProjects: [], mutedTags: [] }] });
    }
    setNewCtx('');
  };

  const addCategory = () => {
    const n = newCat.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!n) return;
    if (!categories.some((c) => c.toLowerCase() === n.toLowerCase())) {
      void settings.update({ categories: [...categories, n] });
    }
    setNewCat('');
  };

  const removeCategory = async (name: string) => {
    if (categories.length <= 1) return;
    const prev = categories;
    const next = categories.filter((c) => c.toLowerCase() !== name.toLowerCase());
    const fallback = next.find((c) => c === 'Admin') ?? next[0];
    await settings.update({ categories: next });
    const reassigned = await rt.service.reassignCategory(name, fallback);
    showSnackbar({
      key: `rm-cat-${name.toLowerCase()}`,
      message: reassigned.count ? `Removed “${name}” (${reassigned.count} task${reassigned.count === 1 ? '' : 's'} moved to ${fallback})` : `Removed “${name}”`,
      action: {
        label: 'Undo',
        run: async () => {
          await settings.update({ categories: prev });
          for (const r of reassigned.restore) await rt.service.writeRaw(r.path, r.content);
        },
      },
    });
  };

  return (
    <div className={section}>
      <h3 className={h3}>Contexts (@lists)</h3>
      <p className={note}>Tap one on Today to see only what fits. Tag tasks by writing “@name” (at the end of a task, it makes a new list). Removing a context also clears its @tag from open tasks (with Undo).</p>
      {s.contexts.map((c, i) => (
        <div key={i} className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3">
          <div className="flex gap-2">
            <input className={input} aria-label="Context name" value={c.name} onChange={(e) => void settings.update({ contexts: s.contexts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
            <button type="button" aria-label={`Remove ${c.name}`} className={`${ghost} shrink-0 text-pen-red`} onClick={() => void removeContext(c.name)}>
              Remove
            </button>
          </div>
          <Segmented<'place' | 'list'>
            label={`${c.name} is a`}
            value={c.kind ?? 'place'}
            options={[
              ['place', 'Place (+ anywhere tasks)'],
              ['list', 'List (only its own)'],
            ]}
            onChange={(v) => void settings.update({ contexts: s.contexts.map((x, j) => (j === i ? { ...x, kind: v } : x)) })}
          />
          <label className={note}>
            Hide projects (comma-separated)
            <input className={`${input} mt-1`} value={c.mutedProjects.join(', ')} onChange={(e) => void settings.update({ contexts: s.contexts.map((x, j) => (j === i ? { ...x, mutedProjects: e.target.value.split(',').map((v) => v.trim()).filter(Boolean) } : x)) })} />
          </label>
          <label className={note}>
            Hide tags
            <input className={`${input} mt-1`} value={c.mutedTags.join(', ')} onChange={(e) => void settings.update({ contexts: s.contexts.map((x, j) => (j === i ? { ...x, mutedTags: e.target.value.split(',').map((v) => v.trim().replace(/^#/, '')).filter(Boolean) } : x)) })} />
          </label>
        </div>
      ))}
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          addContext();
        }}
      >
        <input className={`${input} min-w-40 flex-1`} aria-label="New context name" placeholder="New @list or place (e.g. Shopping)" value={newCtx} onChange={(e) => setNewCtx(e.target.value)} />
        <button type="submit" className={btn} disabled={!newCtx.trim()}>
          Add context
        </button>
      </form>
      {adHoc.length > 0 && (
        <div className="flex flex-col gap-2 rounded-lg border border-dashed border-rule bg-card/60 p-3" data-testid="adhoc-contexts">
          <p className="text-[13px] font-semibold uppercase tracking-wide text-pencil">Other @lists on open tasks</p>
          {adHoc.map((u) => (
            <div key={u.tag} className="flex min-h-11 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-[15px] text-ink">
                {u.tag} <span className="text-[13px] text-pencil">· {u.count} open</span>
              </span>
              <button
                type="button"
                className={chip(false)}
                onClick={() => void settings.update({ contexts: [...s.contexts, { name: u.name[0].toUpperCase() + u.name.slice(1), kind: 'list', mutedProjects: [], mutedTags: [] }] })}
              >
                Save
              </button>
              <button type="button" aria-label={`Remove ${u.tag}`} className={`${ghost} min-h-10 shrink-0 text-[14px] text-pen-red`} onClick={() => void removeContext(u.name)}>
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
      <h3 className={`${h3} mt-2`}>Categories</h3>
      <p className={note}>Used to group tasks in task details and boards. The AI assistant can add or remove these too.</p>
      <div className="flex flex-wrap gap-1.5" data-testid="category-list">
        {categories.map((cat) => (
          <span key={cat} className="inline-flex min-h-10 items-center gap-1 rounded-full border border-rule bg-card pl-3 pr-1 text-[14px] text-ink">
            <span>{cat}</span>
            {categories.length > 1 && (
              <button type="button" aria-label={`Remove category ${cat}`} className="grid size-8 place-items-center rounded-full text-pen-red hover:bg-paper-2" onClick={() => void removeCategory(cat)}>
                <X {...ICON} size={14} />
              </button>
            )}
          </span>
        ))}
      </div>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          addCategory();
        }}
      >
        <input className={`${input} min-w-40 flex-1`} aria-label="New category name" placeholder="New category (e.g. Shopping, Health)" value={newCat} onChange={(e) => setNewCat(e.target.value)} />
        <button type="submit" className={btn} disabled={!newCat.trim()}>
          Add category
        </button>
      </form>
      {platform === 'capacitor' && (
        <>
          <p className={note}>Switch automatically on a Wi-Fi network (needs location permission while the app is open).</p>
          <button
            type="button"
            className={`${ghost} self-start border border-rule`}
            onClick={async () => {
              const { TriageNative } = await import('../adapters/nativePlugin');
              setSsid((await TriageNative.wifiName().catch(() => ({ ssid: null }))).ssid);
            }}
          >
            Use the current Wi-Fi
          </button>
          {ssid && (
            <select className={`${input} w-auto`} aria-label={`Context for ${ssid}`} value={s.wifiContexts[ssid] ?? ''} onChange={(e) => void settings.update({ wifiContexts: { ...s.wifiContexts, [ssid]: e.target.value } })}>
              <option value="">{ssid}: no context</option>
              {s.contexts.map((c) => (
                <option key={c.name} value={c.name}>
                  {ssid} → {c.name}
                </option>
              ))}
            </select>
          )}
        </>
      )}
      <h3 className={`${h3} mt-2`}>Energy</h3>
      <p className={note}>In your slump hours, low-energy and quick tasks come first and hard ones wait for the morning.</p>
      {(['peak', 'slump'] as const).map((k) => (
        <div key={k} className="flex flex-wrap items-center gap-2">
          <span className="w-16 text-[15px] capitalize">{k}</span>
          <input type="time" aria-label={`${k} from`} className={`${input} w-auto min-w-0`} value={s.energyHours[k][0]} onChange={(e) => void settings.update({ energyHours: { ...s.energyHours, [k]: [e.target.value, s.energyHours[k][1]] } })} />
          –
          <input type="time" aria-label={`${k} until`} className={`${input} w-auto min-w-0`} value={s.energyHours[k][1]} onChange={(e) => void settings.update({ energyHours: { ...s.energyHours, [k]: [s.energyHours[k][0], e.target.value] } })} />
        </div>
      ))}
      <h3 className={`${h3} mt-2`}>Zen mode</h3>
      <Segmented
        label="Zen mode"
        value={s.zen.mode}
        onChange={(v) => void settings.update({ zen: { ...s.zen, mode: v } })}
        options={[
          ['auto', 'Automatic'],
          ['ask', 'Ask first'],
          ['off', 'Off'],
        ]}
      />
      <label className={note}>
        Turns on above this many overdue + unsorted tasks
        <input type="number" min={5} max={200} className={`${input} mt-1 w-24`} value={s.zen.threshold} onChange={(e) => void settings.update({ zen: { ...s.zen, threshold: Number(e.target.value) || 30 } })} />
      </label>
    </div>
  );
}

function DataSection() {
  const s = useSettings();
  const { rt } = useApp();
  return (
    <div className={section}>
      <h3 className={h3}>Data</h3>
      <label className={note}>
        Keep deleted tasks for
        <select className={`${input} mt-1 w-auto`} value={s.trashDays} onChange={(e) => void settings.update({ trashDays: Number(e.target.value) as 7 | 30 | 90 | 0 })}>
          <option value={7}>7 days</option>
          <option value={30}>30 days</option>
          <option value={90}>90 days</option>
          <option value={0}>Forever</option>
        </select>
      </label>
      <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => void settings.update({ tourDone: false }).then(() => window.dispatchEvent(new CustomEvent('start-tour')))}>
        Show the tour again
      </button>
      <button
        type="button"
        className={`${ghost} self-start border border-rule`}
        onClick={async () => {
          const n = await rt.service.capture('Example: Move house +Example_Move_house #example', 'typed', { snackbar: false });
          await n?.done;
          for (const t of ['Book a removal van', 'Change address with the bank', 'Pack the kitchen', 'Give notice to the landlord']) await (await rt.service.capture(`${t} +Example_Move_house #example`, 'typed', { snackbar: false }))?.done;
        }}
      >
        Add an example project
      </button>
      <button type="button" className={`${ghost} self-start border border-rule`} onClick={async () => (await rt.service.allTasks()).filter((t) => t.tags.includes('example')).forEach((t) => void rt.service.remove(t.path, false))}>
        Remove examples
      </button>
    </div>
  );
}


type Group = { id: string; title: string; words: string; render: (rt: Runtime) => React.ReactNode };
const GROUPS: Group[] = [
  { id: 'customise', title: 'Make it yours', words: 'customise customize layout workflow simple hide show screens tabs order fields options buttons more less gtd', render: () => <CustomiseSection /> },
  { id: 'help', title: 'Help & setups', words: 'help how to guide tips setups presets recommended combinations troubleshooting about privacy tour shortcuts gestures', render: () => <HelpSection /> },
  { id: 'appearance', title: 'Appearance', words: 'theme dark night light paper lines dotted plain created ago', render: () => <AppearanceSection /> },
  { id: 'ai', title: 'Sorting & AI', words: 'ai key keys provider groq openai anthropic offline sorting triage', render: () => (<><SortingSection /><KeysSection /></>) },
  { id: 'calendar', title: 'Calendar', words: 'calendar google samsung events ics feed export alert busy', render: (rt) => <CalendarSection rt={rt} /> },
  { id: 'today', title: 'Today & digest', words: 'evening plan how long took learn time estimate put off postpone procrastinate your day before bed bedtime sleep end of day lunch tonight today focus limit digest morning evening weekly review rollover someday incubator important done finished completed crossed out strike keep visible clear', render: () => <TodaySection /> },
  { id: 'habits', title: 'Habits', words: 'habit streak journal water workout meditate', render: () => <HabitsSettings /> },
  { id: 'flow', title: 'Rollover, statuses & privacy', words: 'rollover overdue snowball clean slate morning archive status wheel privacy strict images 2-minute sizes xs', render: () => <Round3Settings /> },
  { id: 'assistant', title: 'Assistant & private notes', words: 'assistant access permission see allow habits goals calendar history chat ai deepseek voice notes transcript sort private notes scratchpad password fingerprint hello', render: () => <AssistantSettings /> },
  { id: 'reminders', title: 'Reminders', words: 'reminder buzz alarm notification vibrate lock screen', render: () => <RemindersSection /> },
  { id: 'contexts', title: 'Categories, contexts & Zen', words: 'context @ list lists place category categories home work wifi energy peak slump zen mute', render: () => <ContextsSection /> },
  { id: 'voice', title: 'Voice', words: 'voice mic catchphrase wake speech', render: () => <VoiceSection /> },
  { id: 'sync', title: 'Sync & encryption', words: 'sync dropbox google drive github backup file folder log logger encryption passphrase cloud', render: (rt) => <SyncSection rt={rt} /> },
  { id: 'device', title: platform === 'capacitor' ? 'Android extras' : platform === 'tauri' ? 'Windows' : 'Apps', words: 'android widget notification windows hotkey tray autostart', render: () => <PlatformSection /> },
  { id: 'history', title: 'Undo history', words: 'undo history recent changes revert restore later mistake', render: () => <UndoHistoryList /> },
  { id: 'data', title: 'Import, export & reset', words: 'bin trash deleted tour example reset erase export import csv spreadsheet excel google sheets todoist ticktick asana trello move backup clear', render: () => (<><SpreadsheetSection /><DataSection /><ResetSection /></>) },
];

export function SettingsPage({ rt, onClose, initialGroup }: { rt: Runtime; onClose: () => void; initialGroup?: string }) {
  const wide = useMediaQuery('(min-width: 768px)');
  const [group, setGroup] = useState<string | null>(initialGroup ?? (wide ? 'appearance' : null));
  const [q, setQ] = useState('');
  const shown = GROUPS.filter((g) => !q || `${g.title} ${g.words}`.toLowerCase().includes(q.toLowerCase()));
  const current = GROUPS.find((g) => g.id === group);
  // Your own short list on top, the rest folded; searching looks through everything.
  const { settingsFirst } = useSettings().layout;
  const [rest, setRest] = useState(false);
  const [picking, setPicking] = useState(false);
  const folded = !q && settingsFirst.length > 0 && !picking;
  const first = folded ? settingsFirst.flatMap((id) => GROUPS.filter((g) => g.id === id)) : shown;
  const others = folded ? GROUPS.filter((g) => !settingsFirst.includes(g.id)) : [];
  const list = (
    <nav aria-label="Settings groups">
      <label className="relative mb-2 block">
        <Search {...ICON} size={16} className="absolute left-3 top-4 text-pencil" />
        <input className={`${input} pl-9`} placeholder="Search settings" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search settings" data-testid="settings-search" />
      </label>
      <ul>
        {[...first, ...(rest || others.some((g) => g.id === group && wide) ? others : [])].map((g) => (
          <li key={g.id} className="flex items-center">
            {picking && (
              <input type="checkbox" className="ml-2 size-5 shrink-0 accent-[var(--ink)]" aria-label={`Keep ${g.title} on top`} checked={settingsFirst.includes(g.id)} onChange={(e) => void setLayout({ settingsFirst: e.target.checked ? [...settingsFirst, g.id] : settingsFirst.filter((x) => x !== g.id) })} />
            )}
            <button type="button" className={`flex min-h-12 w-full items-center justify-between rounded-md px-2 text-left text-[16px] ${group === g.id && wide ? 'bg-paper-2 font-medium' : ''}`} onClick={() => setGroup(g.id)}>
              {g.title}
              {!wide && <ChevronRight {...ICON} size={18} className="text-pencil" />}
            </button>
          </li>
        ))}
      </ul>
      {others.length > 0 && (
        <button type="button" className="min-h-12 w-full rounded-md px-2 text-left text-[15px] text-pencil hover:bg-paper-2" aria-expanded={rest} onClick={() => setRest(!rest)} data-testid="more-settings">
          {rest ? 'Fewer settings' : `More settings (${others.length})`}
        </button>
      )}
      {!q && (
        <button type="button" className="min-h-11 px-2 text-left text-[13px] text-pencil underline" onClick={() => setPicking(!picking)} data-testid="pick-settings">
          {picking ? 'Done' : 'Choose what’s on top'}
        </button>
      )}
    </nav>
  );
  if (wide)
    return (
      <Sheet title="Settings" onClose={onClose} testId="settings-panel" wide>
        <div className="grid grid-cols-[14rem_1fr] gap-6">
          <div className="sticky top-0 self-start">{list}</div>
          <div className="flex flex-col gap-5">{current?.render(rt)}</div>
        </div>
      </Sheet>
    );
  return (
    <Sheet title={current ? current.title : 'Settings'} onClose={onClose} onBack={current ? () => setGroup(null) : undefined} testId="settings-panel">
      {current ? <div className="flex flex-col gap-5">{current.render(rt)}</div> : list}
      {void btn}
    </Sheet>
  );
}
