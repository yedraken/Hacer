// Sticky-note cards at the top of the list (§4.2, A21, A16, §5.1). They stay until answered.
import { useEffect, useState } from 'react';
import { cardStore, type Card } from '../app/cards';
import { describeRec } from '../core';
import { useApp } from './ctx';
import { input } from './kit';

export function useCards(): Card[] {
  const [c, setC] = useState<Card[]>([]);
  useEffect(() => cardStore.subscribe(setC), []);
  return c;
}

const wrap = 'mb-2 flex flex-col gap-2 rounded-lg border border-rule bg-[color-mix(in_srgb,var(--hl)_18%,var(--card))] p-3 shadow-sm';
const act = 'min-h-11 rounded-md px-3 text-[14px] font-medium';

function when(s: string): string {
  const [d, t] = s.split(' ');
  const date = new Date(`${d}T00:00:00`);
  return `${date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}${t ? `, ${t}` : ''}`;
}

export function Cards({ only }: { only?: Card['kind'][] }) {
  const all = useCards().filter((c) => !only || only.includes(c.kind));
  // One repeat question at a time, so the list doesn't fill up with them.
  const lastRepeat = [...all].reverse().find((c) => c.kind === 'repeat');
  // Countdown and quick-do cards are drawn by Round3Cards.
  const cards = all.filter((c) => c.kind !== 'countdown' && c.kind !== 'quickdo' && (c.kind !== 'repeat' || c === lastRepeat));
  const { rt } = useApp();
  const svc = rt.service;
  const [who, setWho] = useState('');
  if (!cards.length) return null;
  return (
    <div data-testid="cards" aria-live="polite">
      {cards.map((c) => {
        if (c.kind === 'event')
          return c.auto ? (
            <div key={c.id} className={wrap} data-testid="event-card">
              <p className="text-[15px] text-ink">
                Added to {c.added}: <b>{c.title}</b> · {when(c.when)}
              </p>
              <div className="flex gap-1">
                <button type="button" className={`${act} text-ink hover:bg-paper-2`} onClick={() => void svc.removeFromCalendar(c.path).then(() => cardStore.remove(c.id))}>
                  Undo
                </button>
                <button type="button" className={`${act} text-ink-soft hover:bg-paper-2`} onClick={() => void cardStore.remove(c.id)}>
                  OK
                </button>
              </div>
            </div>
          ) : (
            <div key={c.id} className={wrap} data-testid="event-card">
              <p className="text-[15px] text-ink">
                <b>{c.title}</b> · {when(c.when)}
              </p>
              <div className="flex gap-1">
                <button type="button" className={`${act} bg-ink text-paper`} onClick={() => void svc.addToCalendar(c.path)}>
                  Add to calendar
                </button>
                <button type="button" className={`${act} text-ink hover:bg-paper-2`} onClick={() => void svc.removeFromCalendar(c.path).then(() => cardStore.remove(c.id))}>
                  Not an event
                </button>
              </div>
            </div>
          );
        if (c.kind === 'repeat')
          return (
            <div key={c.id} className={wrap} data-testid="repeat-card">
              <p className="text-[15px] text-ink">
                {c.reason === 'history' ? (
                  <>
                    You do <b>{c.title}</b> regularly. {describeRec(c.rec)}?
                  </>
                ) : (
                  <>
                    <b>{c.title}</b>: {describeRec(c.rec).replace('Repeats', 'repeat')}?
                  </>
                )}
              </p>
              <div className="flex gap-1">
                <button type="button" className={`${act} bg-ink text-paper`} onClick={() => void svc.answerRepeat(c.path, c.rec, c.title).then(() => cardStore.remove(c.id))}>
                  ✓ Make it repeat
                </button>
                <button type="button" className={`${act} text-ink hover:bg-paper-2`} onClick={() => void svc.answerRepeat(c.path, null, c.title).then(() => cardStore.remove(c.id))}>
                  ✕ No
                </button>
              </div>
            </div>
          );
        if (c.kind === 'when')
          return (
            <div key={c.id} className={wrap} data-testid="when-card">
              <p className="text-[15px] text-ink">
                When will you do <b>{c.title}</b>?
              </p>
              <div className="flex flex-wrap gap-1">
                {c.options.map((o, i) => (
                  <button
                    key={o.due}
                    type="button"
                    className={`${act} ${i === 0 ? 'bg-ink text-paper' : 'text-ink hover:bg-paper-2'}`}
                    onClick={() => void (i === 0 ? cardStore.remove(c.id) : svc.update(c.path, { due_date: o.due }, { skipTodayCheck: true }).then(() => cardStore.remove(c.id)))}
                  >
                    {i === 0 ? `✓ ${o.label}` : o.label}
                  </button>
                ))}
              </div>
            </div>
          );
        if (c.kind === 'delegated')
          return (
            <form
              key={c.id}
              className={wrap}
              onSubmit={(e) => {
                e.preventDefault();
                void svc.markDelegated(c.path, who || null).then(() => cardStore.remove(c.id));
                setWho('');
              }}
            >
              <label className="text-[15px] text-ink">
                Who did you delegate <b>{c.title}</b> to? (optional)
                <input className={`${input} mt-1`} value={who} onChange={(e) => setWho(e.target.value)} placeholder="Name" />
              </label>
              <div className="flex gap-1">
                <button type="submit" className={`${act} bg-ink text-paper`}>
                  Save · Waiting for
                </button>
                <button type="button" className={`${act} text-ink hover:bg-paper-2`} onClick={() => void cardStore.remove(c.id)}>
                  Didn’t send
                </button>
              </div>
            </form>
          );
        if (c.kind !== 'rollover') return null;
        return (
          <div key={c.id} className={wrap} data-testid="rollover-card">
            <p className="text-[15px] text-ink">
              {c.paths.length} task{c.paths.length === 1 ? '' : 's'} left on Today.
            </p>
            <div className="flex flex-wrap gap-1">
              <button type="button" className={`${act} bg-ink text-paper`} onClick={() => void svc.rollover(c.paths, 'tomorrow').then(() => cardStore.remove(c.id))}>
                Move to tomorrow
              </button>
              <button type="button" className={`${act} text-ink hover:bg-paper-2`} onClick={() => void svc.rollover(c.paths, 'backlog').then(() => cardStore.remove(c.id))}>
                Back to backlog
              </button>
              <button type="button" className={`${act} text-ink-soft hover:bg-paper-2`} onClick={() => void cardStore.remove(c.id)}>
                Keep on today
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
