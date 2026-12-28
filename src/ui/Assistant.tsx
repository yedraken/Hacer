// S33 Assistant panel (Ctrl+/) and voice notes sorted by AI.
import { useEffect, useReducer, useRef, useState } from 'react';
import { ACCESS, QUICK_ACTIONS, accessWords, isAnswer, mutationSummary, type AccessKey } from '../core';
import { assistant, type Action, type VoiceNote } from '../app/assistant';
import { useApp } from './ctx';
import { ICON, Check, FileText, Loader2, Mic, Send, Sparkles, Trash2, Undo2 } from './icons';
import { Segmented, Sheet, Toggle, btn, chip, ghost, input, note } from './kit';
import { settings } from '../app/settings';
import { useSettings } from './hooks';

function useAssistant() {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => assistant.subscribe(bump), []);
  return { chat: assistant.chat(), voice: assistant.voice(), busy: assistant.busy() };
}

const stateText: Record<Action['state'], string> = { proposed: '', applied: 'Done', undone: 'Undone', failed: 'Couldn’t do this', skipped: 'Skipped' };

/** One change: what it does, plus Apply / Undo / Skip. */
function ActionRow({ a, owner, i, canSkip }: { a: Action; owner: string; i: number; canSkip?: boolean }) {
  return (
    <li className="flex items-start gap-2 border-t border-rule py-2 first:border-t-0">
      <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full ${a.state === 'applied' ? 'bg-ink text-paper' : 'border border-rule'}`}>{a.state === 'applied' && <Check {...ICON} size={12} />}</span>
      <span className={`min-w-0 flex-1 text-[14px] leading-snug ${a.state === 'undone' || a.state === 'skipped' ? 'text-pencil line-through' : 'text-ink'}`}>
        {a.label}
        {a.state === 'failed' && <span className="block text-[13px] text-pen-red">{a.note ?? stateText.failed}</span>}
      </span>
      {a.state === 'applied' ? (
        a.undo ? (
          <button type="button" className="min-h-9 shrink-0 rounded-lg px-2 text-[13px] text-ink-soft hover:bg-paper-2" onClick={() => void assistant.undo(owner, i)}>
            Undo
          </button>
        ) : (
          <span className="min-h-9 shrink-0 px-2 text-[13px] leading-9 text-pencil">{stateText.applied}</span>
        )
      ) : a.state !== 'skipped' ? (
        <span className="flex shrink-0 gap-1">
          <button type="button" className="min-h-9 rounded-lg bg-ink px-2.5 text-[13px] text-paper" onClick={() => void assistant.apply(owner, i)}>
            {a.state === 'undone' || a.state === 'failed' ? 'Redo' : 'Apply'}
          </button>
          {canSkip && a.state === 'proposed' && (
            <button type="button" className="min-h-9 rounded-lg px-2 text-[13px] text-ink-soft hover:bg-paper-2" onClick={() => void assistant.skip(owner, i)}>
              Skip
            </button>
          )}
        </span>
      ) : null}
    </li>
  );
}

/** Progress, time left, the day's plan: worked out by the app, shown straight away. */
function Answers({ actions }: { actions: Action[] }) {
  const said = actions.filter((a) => a.answer && a.state === 'applied');
  if (!said.length) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-2 rounded-lg border border-rule bg-card px-3.5 py-2.5" data-testid="assistant-answer">
      {said.map((a, i) => (
        <p key={i} className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-ink">
          {a.answer}
        </p>
      ))}
    </div>
  );
}

/** "✨ Created 1 task, changed 2 · Undo" with the changes listed underneath on demand. */
function ActionPill({ owner, actions: all, dropped }: { owner: string; actions: Action[]; dropped?: number }) {
  const [open, setOpen] = useState(false);
  // Lookups change nothing: there's nothing to undo or apply.
  const shown = all.map((a, i) => ({ a, i })).filter(({ a }) => !isAnswer(a.m) || a.state === 'failed');
  const actions = shown.map((x) => x.a);
  if (!actions.length && !dropped) return null;
  const applied = actions.filter((a) => a.state === 'applied');
  const pending = actions.filter((a) => a.state === 'proposed' || a.state === 'undone' || a.state === 'failed');
  const label = applied.length ? mutationSummary(applied.map((a) => a.m)) : pending.length ? `${pending.length} suggested change${pending.length === 1 ? '' : 's'}` : 'Changes undone';
  return (
    <div className="mt-1.5 flex flex-col gap-1" data-testid="action-pill">
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className="flex min-h-9 items-center gap-1.5 rounded-full border border-rule bg-paper-2 px-3 text-[13px] text-ink" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Sparkles {...ICON} size={14} /> {label}
        </button>
        {applied.some((a) => a.undo) && (
          <button type="button" className="flex min-h-9 items-center gap-1 rounded-full px-2 text-[13px] text-ink-soft hover:bg-paper-2" onClick={() => void assistant.undo(owner, 'all')}>
            <Undo2 {...ICON} size={14} /> Undo
          </button>
        )}
        {pending.length > 0 && (
          <button type="button" className="min-h-9 rounded-full bg-ink px-3 text-[13px] text-paper" onClick={() => void assistant.apply(owner, 'all')}>
            Apply {pending.length > 1 ? 'all' : ''}
          </button>
        )}
      </div>
      {open && (
        <ul className="rounded-lg border border-rule bg-card px-3 py-1">
          {shown.map(({ a, i }) => (
            <ActionRow key={i} a={a} owner={owner} i={i} />
          ))}
          {!!dropped && <li className="py-2 text-[13px] text-pencil">{dropped} change{dropped === 1 ? '' : 's'} ignored (unknown task or bad format).</li>}
        </ul>
      )}
    </div>
  );
}

const EXAMPLES = ['I’ve had three glasses of water today', 'Create a goal to save £5,000 by December', 'Use my packing checklist for tomorrow', 'I’m exhausted. Leave me an hour to relax tonight', 'Start my study timer', 'Make Hacer as simple as possible'];

/** One line on what it can see, and where to change that. */
function Sees({ onChange }: { onChange: () => void }) {
  const { assistantAccess } = useSettings();
  const { sees, hidden } = accessWords(assistantAccess);
  return (
    <p className="text-[13px] leading-snug text-pencil" data-testid="assistant-sees">
      Sees your open tasks, settings{sees ? `, ${sees}` : ''}. Doesn’t see {hidden ? `${hidden}, ` : ''}private notes.{' '}
      <button type="button" className="-my-3 inline-block py-3 underline underline-offset-2 hover:text-ink" onClick={onChange}>
        Change
      </button>
    </p>
  );
}

function Chat() {
  const { rt, openSettings } = useApp();
  const s = useSettings();
  const { chat, busy } = useAssistant();
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // All the way down: the box to type in covers the last bit of the list.
    const box = end.current?.closest('.overflow-y-auto');
    box?.scrollTo({ top: box.scrollHeight });
  }, [chat.length, busy]);
  const ready = rt.service.hasAi();
  const send = (t: string, label?: string) => {
    if (!t.trim() || busy) return;
    if (!label) setText('');
    void assistant.send(t, label);
  };
  return (
    <div className="flex min-h-full flex-col gap-3" data-testid="assistant-chat">
      {!ready && (
        <div className="flex flex-col gap-2 rounded-lg border border-rule bg-card p-3" data-testid="assistant-no-key">
          <p className="text-[14px] leading-relaxed text-ink-soft">
            {s.strictPrivacy
              ? 'Strict privacy is on, so the AI assistant is off. Nothing is sent to an AI.'
              : 'The AI assistant uses your own API key (Groq, DeepSeek, OpenAI, Anthropic and others). Add one in Settings to start chatting and sorting tasks.'}
          </p>
          <button
            type="button"
            className={`${btn} self-start`}
            data-testid="assistant-open-settings"
            onClick={() => openSettings(s.strictPrivacy ? 'flow' : 'ai')}
          >
            {s.strictPrivacy ? 'Open Privacy settings' : 'Add an API key in Settings'}
          </button>
        </div>
      )}
      {!chat.length && ready && (
        <div className="flex flex-col gap-2" data-testid="assistant-examples">
          <p className={note}>Ask about your day, or tell it what to change. Every change has Undo. Tap one to try it:</p>
          <div className="flex flex-col items-start gap-1">
            {EXAMPLES.map((x) => (
              <button key={x} type="button" className="min-h-11 rounded-2xl border border-rule bg-card px-3.5 py-2 text-left text-[15px] text-ink hover:border-ink" onClick={() => setText(x)}>
                {x}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-3">
        {chat.map((t) =>
          t.role === 'user' ? (
            <p key={t.id} className="ml-10 self-end whitespace-pre-wrap rounded-2xl rounded-br-md bg-ink px-3.5 py-2 text-[15px] text-paper">
              {t.text}
            </p>
          ) : (
            <div key={t.id} className="mr-6 self-start">
              <p className={`whitespace-pre-wrap rounded-2xl rounded-bl-md border px-3.5 py-2 text-[15px] leading-relaxed ${t.error ? 'border-pen-red/40 text-pen-red' : 'border-rule bg-card text-ink'}`}>{t.text}</p>
              {t.note && (
                <p role="status" className="mt-1 px-1 text-[14px] text-pen-red" data-testid="assistant-note">
                  {t.note}
                </p>
              )}
              {t.actions && <Answers actions={t.actions} />}
              {t.actions && <ActionPill owner={t.id} actions={t.actions} dropped={t.note ? 0 : t.dropped} />}
            </div>
          ),
        )}
        {busy && (
          <p className="flex items-center gap-2 self-start text-[14px] text-pencil">
            <Loader2 {...ICON} size={16} className="animate-spin" /> Thinking…
          </p>
        )}
        <div ref={end} />
      </div>
      <div className="sticky -bottom-10 -mb-10 mt-auto flex flex-col gap-2 bg-paper pb-4 pt-2">
        <div className="flex gap-1 overflow-x-auto">
          {QUICK_ACTIONS.map((q) => (
            <button key={q.label} type="button" className={`${chip(false)} shrink-0`} disabled={!ready || busy} onClick={() => send(q.prompt, q.label)}>
              {q.label}
            </button>
          ))}
        </div>
        <form
          className="flex items-end gap-1 rounded-xl border-2 border-ink/80 bg-card pl-3 pr-0.5"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <textarea
            rows={1}
            aria-label="Message the assistant"
            data-testid="assistant-input"
            className="max-h-40 min-h-12 flex-1 resize-none bg-transparent py-3 text-[16px] text-ink placeholder:text-pencil focus:outline-none [field-sizing:content]"
            placeholder={ready ? 'Ask or tell it what to change…' : 'Add an AI key first'}
            value={text}
            disabled={!ready}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send(text);
              }
            }}
            autoFocus
          />
          <button type="submit" aria-label="Send" className="mb-0.5 grid size-11 place-items-center rounded-lg bg-ink text-paper disabled:opacity-40" disabled={!text.trim() || busy || !ready}>
            <Send {...ICON} size={18} />
          </button>
        </form>
        {ready && <Sees onChange={() => openSettings('assistant')} />}
        {chat.length > 0 && (
          <button type="button" className="self-start text-[13px] text-pencil underline-offset-2 hover:underline" onClick={() => void assistant.clearChat()}>
            Clear conversation
          </button>
        )}
      </div>
    </div>
  );
}

/** Paste a meeting transcript, notes or an email and sort it into tasks. */
export function PasteTranscript({ onSorted, initial = '' }: { onSorted: (id: string) => void; initial?: string }) {
  const { rt, openSettings } = useApp();
  const s = useSettings();
  const [text, setText] = useState(initial);
  const ready = rt.service.hasAi();
  return (
    <form
      className="flex flex-col gap-2"
      data-testid="paste-transcript"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim()) return;
        const id = await assistant.addVoice(text, false, 'paste');
        setText('');
        onSorted(id);
      }}
    >
      <textarea
        className={`${input} min-h-36 py-2`}
        aria-label="Transcript or notes"
        placeholder="Paste a meeting or call transcript, notes or an email. The AI picks out what you need to do."
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={btn} disabled={!text.trim() || !ready}>
          Sort into tasks
        </button>
        {ready ? (
          <span className="text-[13px] text-pencil">You review every task before it’s added.</span>
        ) : (
          <button type="button" className={`${ghost} border border-rule text-[13px]`} onClick={() => openSettings(s.strictPrivacy ? 'flow' : 'ai')}>
            {s.strictPrivacy ? 'Turn off Strict privacy in Settings' : 'Add an API key in Settings'}
          </button>
        )}
      </div>
    </form>
  );
}

function VoiceList({ onOpen }: { onOpen: (id: string) => void }) {
  const { voice } = useAssistant();
  const [paste, setPaste] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      {paste ? (
        <PasteTranscript onSorted={(id) => (setPaste(false), onOpen(id))} />
      ) : (
        <button type="button" className={`${ghost} self-start border border-rule`} data-testid="open-paste" onClick={() => setPaste(true)}>
          Paste a transcript…
        </button>
      )}
      {!voice.length ? (
        <p className={`${note} py-6 text-center`}>Hold the + button and talk for a while, or paste a transcript. Longer notes are sorted by AI and kept here with what was said.</p>
      ) : (
    <ul className="flex flex-col" data-testid="voice-list">
      {voice.map((v) => (
        <li key={v.id}>
          <button type="button" className="flex w-full items-start gap-3 border-b border-rule px-1 py-3 text-left hover:bg-paper-2" onClick={() => onOpen(v.id)}>
            {v.source === 'paste' ? <FileText {...ICON} size={18} className="mt-0.5 shrink-0 text-pencil" /> : <Mic {...ICON} size={18} className="mt-0.5 shrink-0 text-pencil" />}
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 text-[15px] text-ink">{v.summary ?? v.transcript}</span>
              <span className="text-[13px] text-pencil">
                {new Date(v.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · {v.status === 'sorting' ? 'sorting…' : v.status === 'failed' ? 'not sorted' : `${v.actions.filter((a) => a.state === 'applied').length}/${v.actions.length} done`}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
      )}
    </div>
  );
}

export function AssistantPanel({ onClose, tab: initialTab = 'chat', onVoice }: { onClose: () => void; tab?: 'chat' | 'voice'; onVoice: (id: string) => void }) {
  const [tab, setTab] = useState(initialTab);
  return (
    <Sheet
      side
      title={
        <span className="flex items-center gap-2">
          <Sparkles {...ICON} /> Assistant
        </span>
      }
      onClose={onClose}
      testId="assistant"
    >
      <div className="flex min-h-full flex-col gap-3">
        <div className="flex gap-1" role="tablist">
          {(
            [
              ['chat', 'Chat'],
              ['voice', 'Voice & transcripts'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={chip(tab === id)} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
          <span className="ml-auto hidden items-center text-[12px] text-pencil md:flex">Ctrl + /</span>
        </div>
        {tab === 'chat' ? <Chat /> : <VoiceList onOpen={onVoice} />}
      </div>
    </Sheet>
  );
}

/** Review a voice note: transcript, summary, and the actions to take. */
export function VoiceNoteSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { voice } = useAssistant();
  const v: VoiceNote | undefined = voice.find((x) => x.id === id);
  const [edit, setEdit] = useState<string | null>(null);
  if (!v) return null;
  const pending = v.actions.filter((a) => a.state === 'proposed' || a.state === 'undone' || a.state === 'failed');
  const applied = v.actions.filter((a) => a.state === 'applied');
  return (
    <Sheet title={v.source === 'paste' ? 'Pasted text' : 'Voice note'} onClose={onClose} testId="voice-note">
      <div className="flex flex-col gap-4">
        <section className="flex flex-col gap-1">
          <p className="text-[13px] font-semibold uppercase tracking-wide text-pencil">{v.source === 'paste' ? 'What you pasted' : 'What you said'}</p>
          {edit !== null ? (
            <>
              <textarea className={`${input} min-h-32 py-2`} value={edit} onChange={(e) => setEdit(e.target.value)} aria-label="Transcript" />
              <div className="flex gap-1">
                <button type="button" className={btn} onClick={() => (void assistant.sortVoice(v.id, edit), setEdit(null))}>
                  Sort again
                </button>
                <button type="button" className={ghost} onClick={() => setEdit(null)}>
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <button type="button" className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg border border-rule bg-card p-3 text-left text-[15px] leading-relaxed text-ink" onClick={() => setEdit(v.transcript)} title="Tap to fix the text">
              {v.source === 'paste' ? v.transcript : `“${v.transcript}”`}
            </button>
          )}
        </section>
        {v.status === 'sorting' ? (
          <p className="flex items-center gap-2 text-[15px] text-pencil" data-testid="voice-sorting">
            <Loader2 {...ICON} size={18} className="animate-spin" /> Sorting it into tasks…
          </p>
        ) : v.status === 'failed' ? (
          <div className="flex flex-col gap-2">
            <p className="text-[15px] text-pen-red">{v.error}</p>
            <div className="flex flex-wrap gap-1">
              <button type="button" className={btn} onClick={() => void assistant.sortVoice(v.id)}>
                Try again
              </button>
              <button type="button" className={ghost} onClick={() => void assistant.addAsTask(v.id).then(onClose)}>
                Add as one task
              </button>
            </div>
          </div>
        ) : (
          <>
            {v.summary && (
              <section className="flex flex-col gap-1">
                <p className="text-[13px] font-semibold uppercase tracking-wide text-pencil">Summary</p>
                <p className="text-[15px] leading-relaxed text-ink">{v.summary}</p>
              </section>
            )}
            <section className="flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <p className="flex-1 text-[13px] font-semibold uppercase tracking-wide text-pencil">Actions</p>
                {applied.some((a) => a.undo) && (
                  <button type="button" className="flex min-h-9 items-center gap-1 rounded-lg px-2 text-[13px] text-ink-soft hover:bg-paper-2" onClick={() => void assistant.undo(v.id, 'all')}>
                    <Undo2 {...ICON} size={14} /> Undo all
                  </button>
                )}
              </div>
              {v.actions.length ? (
                <ul className="rounded-lg border border-rule bg-card px-3 py-1" data-testid="voice-actions">
                  {v.actions.map((a, i) => (
                    <ActionRow key={i} a={a} owner={v.id} i={i} canSkip />
                  ))}
                </ul>
              ) : (
                <p className={note}>Nothing to do here. It’s kept as a note.</p>
              )}
              {!!v.refused?.length && (
                <div className="text-[14px] text-pencil" data-testid="voice-refused">
                  <p>Left out:</p>
                  <ul className="list-disc pl-5">
                    {[...new Set(v.refused)].map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                </div>
              )}
              {pending.length > 0 && (
                <button type="button" className={`${btn} mt-1`} data-testid="voice-apply-all" onClick={() => void assistant.apply(v.id, 'all')}>
                  Do {pending.length > 1 ? `all ${pending.length}` : 'it'}
                </button>
              )}
            </section>
          </>
        )}
        <button
          type="button"
          className="flex items-center gap-1.5 self-start text-[13px] text-pencil hover:text-ink"
          onClick={async () => {
            await assistant.removeVoice(v.id);
            onClose();
          }}
        >
          <Trash2 {...ICON} size={14} /> Delete {v.source === 'paste' ? 'this' : 'voice note'}
        </button>
      </div>
    </Sheet>
  );
}

export function AssistantSettings() {
  const s = useSettings();
  return (
    <div className="flex flex-col gap-4">
      <Toggle on={s.assistantAutoApply} onChange={(v) => void settings.update({ assistantAutoApply: v })} label="Let the assistant make changes" hint="On: it makes changes straight away, and each one has Undo. Off: it suggests changes and you tap Apply." />
      <div className="flex flex-col gap-1" data-testid="assistant-access">
        <p className="text-[15px] font-medium text-ink">What the assistant can see</p>
        <p className={note}>Your open tasks, always (titles, dates, lengths and open steps, not notes). The rest is up to you. What it sees goes to your own AI provider when you use the assistant, a voice note or the morning briefing.</p>
        {(Object.keys(ACCESS) as AccessKey[]).map((k) => (
          <Toggle key={k} on={s.assistantAccess[k]} onChange={(v) => void settings.update({ assistantAccess: { ...s.assistantAccess, [k]: v } })} label={ACCESS[k].label} hint={ACCESS[k].hint} />
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-[15px] text-ink">Sort voice notes with AI</p>
        <Segmented
          label="Sort voice notes"
          value={s.voiceSort}
          options={[
            ['long', 'Long ones'],
            ['always', 'Always'],
            ['off', 'Never'],
          ]}
          onChange={(v) => void settings.update({ voiceSort: v })}
        />
        <p className={note}>A sorted voice note keeps the transcript and a summary, and lists the tasks to add or change so you can apply them. Short commands like “call Ana tomorrow” are still added straight away.</p>
      </div>
      <div className="flex flex-wrap gap-1">
        <button type="button" className={ghost} onClick={() => window.dispatchEvent(new Event('open-assistant'))}>
          Open the assistant
        </button>
        <button type="button" className={ghost} onClick={() => window.dispatchEvent(new Event('quick-note'))}>
          New private note
        </button>
      </div>
      <p className={note}>Private notes, task notes, goal log notes, passwords and AI keys are never sent. Chats and voice notes stay on this device.</p>
    </div>
  );
}
