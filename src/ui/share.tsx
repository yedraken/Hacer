// Sharing a copy (A22) and delegating by email (A16).
import { useEffect, useState } from 'react';
import { DELEGATE_PROMPT, chatText } from '../ai/llm';
import { platform } from '../adapters/platform';
import { cardStore } from '../app/cards';
import { showSnackbar } from '../app/events';
import { settings } from '../app/settings';
import { shareFileName, shareIcs, shareMarkdown, shareText, type Task } from '../core';
import { useApp } from './ctx';
import { Sheet, btn, ghost, input, note } from './kit';

export async function shareContent(o: { title: string; text: string; file?: { name: string; mime: string; content: string } }): Promise<void> {
  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    if (o.file) await TriageNative.shareFile(o.file);
    else await TriageNative.shareText({ text: o.text, title: o.title });
    return;
  }
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (platform === 'web' && nav.share) {
    const files = o.file ? [new File([o.file.content], o.file.name, { type: o.file.mime })] : undefined;
    const data: ShareData = files && nav.canShare?.({ files }) ? { title: o.title, files } : { title: o.title, text: o.text };
    try {
      return await nav.share(data);
    } catch {
      /* cancelled or unsupported: fall through to copy / download */
    }
  }
  if (o.file) {
    const url = URL.createObjectURL(new Blob([o.file.content], { type: o.file.mime }));
    const a = Object.assign(document.createElement('a'), { href: url, download: o.file.name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showSnackbar({ key: 'share', message: `Saved ${o.file.name} to Downloads` });
  } else {
    await navigator.clipboard?.writeText(o.text);
    showSnackbar({ key: 'share', message: 'Copied. Paste it anywhere.' });
  }
}

export function ShareDialog({ task, onClose }: { task: Task; onClose: () => void }) {
  const ics = shareIcs(task);
  const run = async (kind: 'text' | 'md' | 'ics') => {
    if (kind === 'text') await shareContent({ title: task.title, text: shareText(task) });
    if (kind === 'md') await shareContent({ title: task.title, text: shareText(task), file: { name: shareFileName(task, 'md'), mime: 'text/markdown', content: shareMarkdown(task) } });
    if (kind === 'ics' && ics) await shareContent({ title: task.title, text: shareText(task), file: { name: shareFileName(task, 'ics'), mime: 'text/calendar', content: ics } });
    onClose();
  };
  return (
    <Sheet title={`Share “${task.title}”`} onClose={onClose} testId="share-dialog">
      <div className="flex flex-col gap-2">
        <button type="button" className={`${btn} text-left`} onClick={() => void run('text')}>
          Text · title, due date, steps, notes
        </button>
        <button type="button" className={`${ghost} border border-rule text-left`} onClick={() => void run('md')}>
          Task file (.md) · for Hacer or Obsidian
        </button>
        {ics && (
          <button type="button" className={`${ghost} border border-rule text-left`} onClick={() => void run('ics')}>
            Calendar invite (.ics)
          </button>
        )}
        <p className={note}>A copy is sent. Your reminder, order and calendar link stay private.</p>
      </div>
    </Sheet>
  );
}

function template(t: Task, step?: string): { subject: string; body: string } {
  const what = step ?? t.title;
  const due = t.due_date ? ` by ${new Date(`${t.due_date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}` : '';
  const steps = !step && t.subtasks.length ? `\n\nWhat it involves:\n${t.subtasks.map((s) => `- ${s.text}`).join('\n')}` : '';
  return { subject: what, body: `Hi [Name],\n\nCould you take on “${what}”${step ? ` (part of ${t.title})` : ''}${due}?${t.notes ? `\n\n${t.notes}` : ''}${steps}\n\nThanks!` };
}

export function DelegateDialog({ task, step, onClose }: { task: Task; step?: number; onClose: () => void }) {
  const { rt } = useApp();
  const stepText = step !== undefined ? task.subtasks[step]?.text : undefined;
  const [draft, setDraft] = useState(template(task, stepText));
  const [loading, setLoading] = useState(true);
  const [who, setWho] = useState('');
  useEffect(() => {
    const ctx = [`Task: ${stepText ?? task.title}`, stepText ? `Part of: ${task.title}` : '', task.notes ? `Notes: ${task.notes}` : '', task.subtasks.length && !stepText ? `Steps: ${task.subtasks.map((s) => s.text).join('; ')}` : '', task.due_date ? `Due: ${task.due_date}` : ''].filter(Boolean).join('\n');
    void chatText(DELEGATE_PROMPT, ctx, settings.get().ai).then((ai) => {
      if (ai) {
        const m = /^subject:\s*(.+)$/im.exec(ai);
        setDraft({ subject: m?.[1]?.trim() ?? draft.subject, body: ai.replace(/^subject:.*$/im, '').trim() });
      }
      setLoading(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = async () => {
    const body = draft.body.length > 1800 ? `${draft.body.slice(0, 1790)}…` : draft.body;
    if (platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      await TriageNative.sendEmail({ subject: draft.subject, body: draft.body });
    } else {
      const url = `mailto:?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(body)}`;
      if (platform === 'tauri') (await import('@tauri-apps/plugin-opener')).openUrl(url);
      else location.href = url;
    }
    if (step !== undefined) {
      if (who.trim()) await rt.service.delegateStep(task.path, step, who);
    } else if (who.trim()) await rt.service.markDelegated(task.path, who);
    else await cardStore.add({ kind: 'delegated', id: `dl-${task.id}`, path: task.path, taskId: task.id, title: task.title });
    onClose();
  };

  return (
    <Sheet title="Delegate" onClose={onClose} testId="delegate-dialog">
      <div className="flex flex-col gap-3">
        {loading && <p className={note}>Drafting the email…</p>}
        <label className={note}>
          Subject
          <input className={`${input} mt-1`} value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
        </label>
        <label className={note}>
          Email
          <textarea className={`${input} mt-1 min-h-48 py-2`} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
        </label>
        <label className={note}>
          To whom? (optional, for your Waiting for list)
          <input className={`${input} mt-1`} value={who} onChange={(e) => setWho(e.target.value)} placeholder="Name" />
        </label>
        <button type="button" className={btn} onClick={() => void send()}>
          Open in my mail app
        </button>
      </div>
    </Sheet>
  );
}
