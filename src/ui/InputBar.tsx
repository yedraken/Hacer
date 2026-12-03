// One line to capture anything: type or hold the mic. The quick-add grammar is previewed as you type.
import { useMemo, useRef, useState } from 'react';
import { platform } from '../adapters/platform';
import type { TaskService } from '../app/taskService';
import { normalizeSpoken, parseQuickAdd } from '../core';
import { MicButton, formatElapsed } from './MicButton';
import { dueLabel } from './TaskRow';
import { useVoice } from './useVoice';

export function InputBar({ service, project, autoFocus }: { service: TaskService | null; project: string; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const spaceHeld = useRef(false);
  const voice = useVoice((t) => void service?.capture(normalizeSpoken(t), 'voice', { project }));
  const preview = useMemo(() => (text.trim() ? parseQuickAdd(text) : null), [text]);

  const submit = () => {
    if (!text.trim() || !service) return;
    void service.capture(text, 'typed', { project });
    setText('');
  };
  const busy = voice.state !== 'idle';

  return (
    <div>
      <form
        className="flex min-h-12 items-center gap-1 rounded-xl border-2 border-ink/80 bg-card pl-4 pr-0.5 focus-within:border-ink"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor="new-task" className="sr-only">
          New task
        </label>
        <input
          id="new-task"
          data-testid="new-task"
          autoFocus={autoFocus}
          autoComplete="off"
          enterKeyHint="done"
          className="min-h-12 min-w-0 flex-1 bg-transparent text-[16px] text-ink placeholder:text-pencil focus:outline-none"
          placeholder={
            voice.state === 'transcribing' ? 'Writing it down…' : voice.state === 'listening' ? voice.interim || `Listening… ${formatElapsed(voice.elapsed)}` : 'Create a budget due tomorrow #finance'
          }
          value={busy ? '' : text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (platform === 'web' && e.key === ' ' && text === '' && !e.repeat) {
              e.preventDefault();
              spaceHeld.current = true;
              voice.press();
            } else if (e.key === ' ' && spaceHeld.current) e.preventDefault();
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' && spaceHeld.current) {
              e.preventDefault();
              spaceHeld.current = false;
              void voice.release(false);
            }
          }}
        />
        {voice.state === 'listening' && <span className="text-[13px] tabular-nums text-pen-red">{formatElapsed(voice.elapsed)}</span>}
        <MicButton state={voice.state} elapsed={voice.elapsed} onPress={voice.press} onRelease={(s) => void voice.release(s)} />
      </form>
      {preview && (preview.due_date || preview.tags.length || preview.project || preview.urgency || preview.minutes) ? (
        <p data-testid="parse-preview" className="flex flex-wrap gap-x-3 px-2 pt-1 font-hand text-[19px] leading-6 text-ink-soft">
          <span className="text-ink">“{preview.title}”</span>
          {preview.due_date && <span>due {dueLabel(preview.due_date)?.text}</span>}
          {preview.tags.map((t) => (
            <span key={t}>{t.startsWith('@') ? t : `#${t}`}</span>
          ))}
          {preview.project && <span>in {preview.project}</span>}
          {preview.minutes && <span>{preview.minutes}m</span>}
          {preview.urgency && <span className="text-pen-red">urgency {preview.urgency}</span>}
        </p>
      ) : null}
    </div>
  );
}
