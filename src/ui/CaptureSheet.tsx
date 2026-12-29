// Capture (§6.2): the round + button opens this sheet; it follows the keyboard so nothing is hidden.
// The live preview shows what was understood, including guesses ("tomorrow (from ‘tmmr’)").
import { useEffect, useMemo, useRef, useState } from 'react';
import { platform } from '../adapters/platform';
import { PART_LABEL, at, dayAndWhen, dayLabel, hhmm, describeRec, guessLabel, normalizeSpoken, parseQuickAdd, weekLabel } from '../core';
import { useApp } from './ctx';
import { Hourglass, Mic, Plus, ICON } from './icons';
import { chip } from './kit';
import { MicButton, formatElapsed } from './MicButton';
import { dueLabel } from './TaskRow';
import { useVoice } from './useVoice';
import { pushBack } from './backStack';
import { showSnackbar } from '../app/events';
import { assistant, shouldSortVoice } from '../app/assistant';
import { contextKey, contextsInUse, isLongDictation, parseCsv, matchProject, projectToken, projectsOf } from '../core';
import { settings } from '../app/settings';
import { askToRing } from '../app/timers';
import type { Slot } from '../storage/repo';
import { looksTabular, openImport } from './Spreadsheet';

export function Preview({ text, pick, onPick }: { text: string; pick?: string | null; onPick?: (due: string) => void }) {
  const { tasks, metas } = useApp();
  const p = useMemo(() => (text.trim() ? parseQuickAdd(text) : null), [text]);
  if (!p) return null;
  const when = p.ambiguous && onPick ? (
    <span className="flex w-full flex-wrap items-center gap-1 pt-1" data-testid="when-chips">
      <span className="text-[13px] text-pencil">When?</span>
      {p.ambiguous.map((o, i) => (
        <button key={o.due} type="button" className={chip(pick ? pick === o.due : i === 0)} onClick={() => onPick(o.due)}>
          {o.label}
        </button>
      ))}
    </span>
  ) : null;
  const bits: string[] = [];
  if (p.due_date) bits.push(p.part ? dayAndWhen(dueLabel(p.due_date, p.part)?.text ?? '', { due_date: p.due_date, due_time: null, due_part: p.part }) : `${dueLabel(p.due_date)?.text}${p.time ? ` ${p.approxTime ? 'about ' : ''}${p.time}` : ''}`);
  else if (p.due_week) bits.push(weekLabel(p.due_week)?.text ?? p.due_week);
  else if (p.part) bits.push(PART_LABEL[p.part]);
  else if (p.time) bits.push(`today ${p.time}`);
  if (p.duration) bits.push(`${p.duration} min`);
  else if (p.minutes) bits.push(`${p.minutes}m`);
  if (p.recurrence) bits.push(describeRec(p.recurrence).toLowerCase());
  if (p.reminder) bits.push(p.reminder === '0' ? 'remind at the time' : `remind ${p.reminder.slice(1)} before`);
  if (p.project) bits.push(`in ${matchProject(p.project, projectsOf(tasks, Object.keys(metas)))}`);
  if (p.timer) bits.push('starts by itself');
  if (p.someday) bits.push('someday');
  if (p.starred) bits.push('★ important');
  if (p.energy) bits.push(`${p.energy} energy`);
  if (p.urgency) bits.push(`urgency ${p.urgency}`);
  bits.push(...p.tags.map((t) => (t.startsWith('@') ? t : `#${t}`)));
  if (!bits.length && !p.guesses.length && !when) return null;
  return (
    <p data-testid="parse-preview" className="flex flex-wrap gap-x-3 gap-y-1 px-1 pt-2 text-[14px] text-ink-soft">
      <span className="font-medium text-ink">“{p.title}”</span>
      {bits.map((b) => (
        <span key={b}>{b}</span>
      ))}
      {p.guesses.map((g) => (
        <span key={g.from} className="hl px-1">
          {guessLabel(g)}
        </span>
      ))}
      {when}
    </p>
  );
}

export function CaptureSheet({ onClose, project, today, startVoice, slot: tapped }: { onClose: () => void; project?: string; today?: boolean; startVoice?: boolean; /** A gap tapped in the calendar. */ slot?: Slot }) {
  const { rt } = useApp();
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [pick, setPick] = useState<string | null>(null);
  const [slot, setSlot] = useState(tapped);
  const [lines, setLines] = useState<string[] | null>(null);
  const [bottom, setBottom] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const voice = useVoice((t) => {
    if (shouldSortVoice(rt.service, t)) void assistant.addVoice(t);
    else void rt.service.capture(normalizeSpoken(t), 'voice', { project, today, slot });
    onClose();
  });
  useEffect(() => pushBack(onClose), [onClose]);
  useEffect(() => {
    // preventDefault, or a sheet underneath would close as well.
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.isComposing && (e.preventDefault(), onClose());
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => setBottom(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    vv.addEventListener('resize', on);
    vv.addEventListener('scroll', on);
    on();
    return () => {
      vv.removeEventListener('resize', on);
      vv.removeEventListener('scroll', on);
    };
  }, []);
  useEffect(() => {
    if (startVoice) voice.press();
    else ref.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const add = (token: string) => {
    setText((t) => `${t.trim()} ${token}`.trim() + ' ');
    ref.current?.focus();
  };
  const submit = async () => {
    if (!text.trim() || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    try {
      const amb = parseQuickAdd(text).ambiguous;
      const saved = await rt.service.capture(text, 'typed', { project, today, slot, ...(amb && !slot ? { due: pick ?? amb[0].due } : {}) });
      if (!saved) throw new Error('Empty task');
      void saved.done.catch(() => showSnackbar({ message: 'Saved. Check your Inbox for pending tasks.' }));
    } catch {
      submitting.current = false;
      setSaving(false);
      showSnackbar({ message: 'Couldn’t save the task. Try again.' });
      return;
    }
    if (slot && slot.timer !== settings.get().blockTimer) void settings.update({ blockTimer: slot.timer });
    if (slot?.timer) void askToRing();
    setText('');
    onClose();
  };
  const busy = voice.state !== 'idle';

  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label="New task">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="absolute inset-x-0 rounded-t-2xl border-t border-rule bg-paper p-3 shadow-2xl md:inset-x-auto md:left-1/2 md:w-[36rem] md:-translate-x-1/2" style={{ bottom, paddingBottom: bottom ? 12 : 'max(12px, env(safe-area-inset-bottom))' }}>
        <form
          className="flex min-h-12 items-center gap-1 rounded-xl border-2 border-ink/80 bg-card pl-3 pr-0.5"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <input
            ref={ref}
            disabled={saving}
            data-testid="new-task"
            aria-label="New task"
            autoComplete="off"
            enterKeyHint="done"
            className="min-h-12 min-w-0 flex-1 bg-transparent text-[16px] text-ink placeholder:text-pencil focus:outline-none"
            placeholder={voice.state === 'transcribing' ? 'Writing it down…' : voice.state === 'listening' ? voice.interim || `Listening… ${formatElapsed(voice.elapsed)}` : slot ? 'What will you do?' : today ? 'Add to Today…' : 'Meeting tomorrow at 4pm #work'}
            value={busy ? '' : text}
            onChange={(e) => (setText(e.target.value), setPick(null))}
            onPaste={(e) => {
              const raw = e.clipboardData.getData('text');
              if (!/\n/.test(raw.trim())) return;
              e.preventDefault();
              // Rows copied from a spreadsheet: the import preview. A plain list: one task per line.
              if (looksTabular(raw)) {
                onClose();
                openImport('Pasted rows', parseCsv(raw));
              } else setLines(raw.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ xX]?\])\s*/, '').trim()).filter(Boolean));
            }}
          />
          {text.trim() ? (
            <button type="submit" disabled={saving} aria-label="Add" className="grid size-11 place-items-center rounded-lg bg-ink text-paper">
              <Plus {...ICON} />
            </button>
          ) : (
            <MicButton state={voice.state} elapsed={voice.elapsed} onPress={voice.press} onRelease={(s) => void voice.release(s)} />
          )}
        </form>
        {!busy && <TokenSuggest text={text} onPick={(t) => (setText(t), ref.current?.focus())} />}
        {lines && (
          <div className="mt-2 flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="paste-lines">
            <p className="text-[14px] text-ink">
              {lines.length} lines pasted: {lines.slice(0, 3).join(' · ')}
              {lines.length > 3 ? ' …' : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="min-h-10 rounded-lg bg-ink px-3 text-[14px] text-paper"
                onClick={() => {
                  const list = lines;
                  onClose();
                  void (async () => {
                    for (const l of list) await (await rt.service.capture(l, 'typed', { project, today, snackbar: false }))?.done;
                    showSnackbar({ key: 'paste', message: `Added ${list.length} tasks` });
                  })();
                }}
              >
                Add {lines.length} tasks
              </button>
              {rt.service.hasAi() && (
                <button
                  type="button"
                  className="min-h-10 rounded-lg border border-ink/60 px-3 text-[14px] text-ink"
                  onClick={() => {
                    void assistant.addVoice(lines.join('\n'), true, 'paste');
                    onClose();
                  }}
                >
                  ✨ Sort with AI
                </button>
              )}
              <button type="button" className="min-h-10 rounded-lg px-3 text-[14px] text-ink-soft" onClick={() => (setText(lines.join(' ')), setLines(null))}>
                One task
              </button>
            </div>
          </div>
        )}
        {slot && <SlotPicker slot={slot} onChange={setSlot} />}
        <Preview text={text} pick={pick} onPick={setPick} />
        {rt.service.hasAi() && (text.length > 160 || isLongDictation(text)) && (
          <button
            type="button"
            data-testid="sort-long-text"
            className="mt-2 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-ink/60 text-[14px] text-ink hover:bg-paper-2"
            onClick={() => {
              void assistant.addVoice(text, true, 'paste');
              setText('');
              onClose();
            }}
          >
            ✨ That’s a lot. Sort it into tasks with AI
          </button>
        )}
        <div className={`mt-2 flex-wrap gap-1 ${slot ? 'hidden' : 'flex'}`}>
          {!today && (
            <button type="button" className={chip(false)} onClick={() => add('today')}>
              Today
            </button>
          )}
          <button type="button" className={chip(false)} onClick={() => add('tomorrow')}>
            Tomorrow
          </button>
          <button type="button" className={chip(false)} onClick={() => add('by the end of the day')}>
            End of day
          </button>
          <button type="button" className={chip(false)} onClick={() => add('before bed')}>
            Before bed
          </button>
          <button type="button" className={chip(false)} onClick={() => add('this week')}>
            This week
          </button>
          <button type="button" className={chip(false)} onClick={() => add('remind me')}>
            Remind me
          </button>
          <button type="button" className={chip(false)} onClick={() => add('*')}>
            ★
          </button>
          <button type="button" className={chip(false)} onClick={() => add('+someday')}>
            Someday
          </button>
          {platform !== 'web' && !text && (
            <span className="ml-auto flex items-center gap-1 text-[12px] text-pencil">
              <Mic {...ICON} size={13} /> hold to talk
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/** The slot you tapped: how long, and whether it starts by itself. */
function SlotPicker({ slot, onChange }: { slot: Slot; onChange: (s: Slot) => void }) {
  const lengths = [...new Set([5, 15, 30, 45, 60, 90, slot.minutes])].sort((a, b) => a - b);
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="slot">
      <p className="px-1 text-[14px] font-medium text-ink">
        {dayLabel(slot.date)} {slot.time} – {hhmm(new Date(at(slot.date, slot.time).getTime() + slot.minutes * 60_000))}
      </p>
      <div className="flex flex-wrap gap-1">
        {lengths.map((m) => (
          <button key={m} type="button" aria-pressed={slot.minutes === m} className={chip(slot.minutes === m)} onClick={() => onChange({ ...slot, minutes: m })}>
            {m} min
          </button>
        ))}
      </div>
      <button type="button" aria-pressed={slot.timer} className={`${chip(slot.timer)} flex items-center gap-1 self-start`} onClick={() => onChange({ ...slot, timer: !slot.timer })}>
        <Hourglass {...ICON} size={15} /> Starts by itself
      </button>
    </div>
  );
}

/** Typing "@ga" or "#wo" at the end: suggest lists, tags and projects already in use. */
function TokenSuggest({ text, onPick }: { text: string; onPick: (text: string) => void }) {
  const { tasks, metas } = useApp();
  const m = /(^|\s)([@#+])([\p{L}\p{N}_.-]*)$/u.exec(text);
  const options = useMemo(() => {
    if (!m) return [];
    const [, , sigil, part] = m;
    const q = part.toLowerCase();
    let pool: string[];
    if (sigil === '@') pool = [...new Set([...settings.get().contexts.map((c) => contextKey(c.name)), ...contextsInUse(tasks).map((u) => u.name)])];
    else if (sigil === '#') {
      const n = new Map<string, number>();
      for (const t of tasks) if (t.status !== 'done') for (const g of t.tags) if (!g.startsWith('@')) n.set(g, (n.get(g) ?? 0) + 1);
      pool = [...n.entries()].sort((a, b) => b[1] - a[1]).map(([g]) => g);
    } else pool = projectsOf(tasks, Object.keys(metas)).map(projectToken).filter((x): x is string => !!x);
    return pool.filter((x) => x.toLowerCase().startsWith(q) && x.toLowerCase() !== q).slice(0, 6);
  }, [m?.[0], tasks]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!m || !options.length) return null;
  const sigil = m[2];
  return (
    <div className="mt-2 flex flex-wrap gap-1" data-testid="token-suggest" aria-label="Suggestions">
      {options.map((o) => (
        <button key={o} type="button" className={chip(false)} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(text.slice(0, text.length - m[3].length) + o + ' ')}>
          {sigil}
          {o}
        </button>
      ))}
      {sigil === '@' && <span className="self-center px-1 text-[12px] text-pencil">@ at the end makes a list</span>}
    </div>
  );
}
