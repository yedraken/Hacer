// Notes (A14): Markdown with [[links]], an autocomplete after "[[", backlinks, "Make task" on
// checkbox lines, and "Make this a task" for the whole note. Autosaves.
import { useEffect, useMemo, useRef, useState } from 'react';
import { backlinkIndex, bodyOf, isGoalPath, isNoteFile, linkSuggestions, noteTitle, parseLinks, resolveLink, toNote, type Linkable } from '../core';
import { noteAutosave } from './noteAutosave';
import { showSnackbar } from '../app/events';
import { useApp } from './ctx';
import { Markdown } from './round3';
import { Sheet, ghost, input, note } from './kit';

export function useLinkables(): Linkable[] {
  const { files, tasks } = useApp();
  return useMemo(() => {
    const notes = files.filter((f) => !f.deleted && isNoteFile(f.path, f.content)).map((f) => toNote(f.path, f.content));
    return [...notes.map((n) => ({ path: n.path, title: n.title, project: n.project })), ...tasks.map((t) => ({ path: t.path, title: t.title, project: t.project }))];
  }, [files, tasks]);
}

/** Renders text with [[links]] as buttons. */
export function LinkedText({ text, project }: { text: string; project: string }) {
  const app = useApp();
  const items = useLinkables();
  const [pick, setPick] = useState<Linkable[] | null>(null);
  const parts: (string | ReturnType<typeof parseLinks>[number])[] = [];
  let last = 0;
  for (const l of parseLinks(text)) {
    parts.push(text.slice(last, l.index), l);
    last = l.index + l.raw.length;
  }
  parts.push(text.slice(last));
  const open = async (target: string) => {
    const hits = resolveLink(target, items, project);
    if (hits.length === 1) {
      const t = app.tasks.find((x) => x.path === hits[0].path);
      if (t) app.openTask(t);
      else app.openNote(hits[0].path);
    } else if (hits.length > 1) setPick(hits);
    else app.openNote(await app.rt.service.createNote(project, target));
  };
  return (
    <span className="whitespace-pre-wrap">
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <span key={i}>{p}</span>
        ) : (
          <button key={i} type="button" className="font-medium text-ink underline decoration-dotted underline-offset-2" onClick={() => void open(p.target)}>
            {p.alias ?? p.target}
          </button>
        ),
      )}
      {pick && (
        <span className="mt-2 flex flex-col rounded-md border border-rule bg-card">
          {pick.map((h) => (
            <button key={h.path} type="button" className="min-h-11 px-3 text-left text-[14px]" onClick={() => (setPick(null), app.openNote(h.path))}>
              {h.title} · {h.project}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

export function Backlinks({ title }: { title: string }) {
  const app = useApp();
  const idx = useMemo(() => backlinkIndex(app.files.filter((f) => !f.deleted && f.path.endsWith('.md') && !isGoalPath(f.path)).map((f) => ({ path: f.path, text: f.content }))), [app.files]);
  const from = idx.get(title.toLowerCase()) ?? [];
  if (!from.length) return null;
  return (
    <div className="mt-4 border-t border-rule pt-3">
      <p className={note}>Linked from ({from.length})</p>
      {from.map((p) => {
        const t = app.tasks.find((x) => x.path === p);
        const f = app.files.find((x) => x.path === p);
        return (
          <button key={p} type="button" className="flex min-h-11 w-full items-center text-left text-[15px] text-ink underline decoration-dotted" onClick={() => (t ? app.openTask(t) : app.openNote(p))}>
            {t?.title ?? (f ? noteTitle(p, f.content) : p)}
          </button>
        );
      })}
    </div>
  );
}

export function NoteEditor({ path, onClose }: { path: string; onClose: () => void }) {
  const app = useApp();
  const file = app.files.find((f) => f.path === path);
  const [text, setText] = useState(file?.content ?? '');
  const [preview, setPreview] = useState(false);
  const [caret, setCaret] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const items = useLinkables();
  const title = noteTitle(path, text);
  const project = toNote(path, text).project;
  const latest = useRef(text);
  latest.current = text;
  const service = app.rt.service;
  const autosave = useMemo(() => noteAutosave(
    (value) => service.saveNote(path, value),
    () => showSnackbar({ message: 'Couldn’t save the note. Please try again.' }),
  ), [service, path]);
  const edit = (value: string) => {
    latest.current = value;
    setText(value);
    autosave.edit(value);
  };
  useEffect(() => {
    if (file && !file.deleted && !autosave.pending()) setText(file.content);
  }, [file, autosave]);
  useEffect(() => {
    const onHide = () => { if (document.hidden) void autosave.flush(); };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      void autosave.flush();
    };
  }, [autosave]);
  const close = async (action?: () => Promise<void>) => {
    if (!(await autosave.flush())) return;
    if (action) await action();
    onClose();
  };
  const before = text.slice(0, caret);
  const open = /\[\[([^\]\n]*)$/.exec(before);
  const sugg = open ? linkSuggestions(open[1], items) : [];
  const insert = (target: string) => {
    const start = caret - (open?.[1].length ?? 0);
    const next = `${text.slice(0, start)}${target}]]${text.slice(caret)}`;
    edit(next);
    requestAnimationFrame(() => {
      const pos = start + target.length + 2;
      ref.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };
  const checkLines = bodyOf(text).split('\n').filter((l) => /^\s*[-*] \[ \] /.test(l));

  return (
    <Sheet
      title={title}
      onClose={() => void close()}
      testId="note-editor"
      actions={
        <button type="button" className="min-h-12 px-2 text-[14px] text-ink" onClick={() => setPreview(!preview)}>
          {preview ? 'Edit' : 'Preview'}
        </button>
      }
    >
      {preview ? (
        <NotePreview text={bodyOf(text)} project={project} />
      ) : (
        <>
          <textarea
            ref={ref}
            aria-label="Note"
            className={`${input} min-h-[50dvh] py-2 font-mono text-[15px]`}
            value={text}
            onChange={(e) => (edit(e.target.value), setCaret(e.target.selectionStart))}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          />
          {sugg.length > 0 && (
            <div className="mt-1 flex flex-col rounded-md border border-rule bg-card" data-testid="link-suggestions">
              {sugg.map((s) => (
                <button key={s.path} type="button" className="min-h-11 px-3 text-left text-[14px] text-ink hover:bg-paper-2" onClick={() => insert(s.title)}>
                  {s.title} <span className="text-pencil">· {s.project}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {checkLines.length > 0 && (
        <div className="mt-3">
          <p className={note}>Checkbox lines</p>
          {checkLines.map((l) => {
            const t = l.replace(/^\s*[-*] \[ \] /, '');
            return (
              <div key={l} className="flex min-h-11 items-center justify-between gap-2 text-[15px]">
                <span className="truncate">{t}</span>
                <button
                  type="button"
                  className="min-h-10 px-2 text-[13px] text-ink underline"
                  onClick={async () => {
                    const r = await app.rt.service.capture(`${t} +${project}`, 'typed');
                    const created = await r?.done;
                    if (created && latest.current.includes(l)) edit(latest.current.replace(l, l.replace(t, `[[${created.title}]]`)));
                  }}
                >
                  Make task
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className={ghost} onClick={() => void close(() => service.noteToTask(path))}>
          Make this a task
        </button>
        <button type="button" className={`${ghost} text-pen-red`} onClick={() => void close(() => service.remove(path))}>
          Delete note
        </button>
      </div>
      <Backlinks title={title} />
    </Sheet>
  );
}

function NotePreview({ text, project }: { text: string; project: string }) {
  const app = useApp();
  const items = useLinkables();
  return (
    <Markdown
      text={text}
      onLink={async (target) => {
        const hit = resolveLink(target, items, project)[0];
        if (hit) {
          const t = app.tasks.find((x) => x.path === hit.path);
          if (t) app.openTask(t);
          else app.openNote(hit.path);
        } else app.openNote(await app.rt.service.createNote(project, target));
      }}
    />
  );
}
