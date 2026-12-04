// Spreadsheets: export to CSV (Excel, Google Sheets, Todoist…), copy as a table, and import CSV from
// other to-do apps with a column check and a preview.
import { useMemo, useRef, useState } from 'react';
import { FIELD_LABELS, areaOf, guessDayFirst, guessMapping, guessMappingFromData, parseCsv, projectsOf, rowsToDrafts, type CsvFormat, type Draft, type Field, type Task } from '../core';
import { copyAsTable, exportCsv } from '../app/spreadsheet';
import { showSnackbar } from '../app/events';
import { tasksFromFiles } from '../app/taskService';
import { dueLabel } from './TaskRow';
import { useApp } from './ctx';
import { Sheet, Toggle, btn, ghost, input, note, section } from './kit';

const h3 = 'text-[17px] font-semibold leading-tight text-ink';

/** One button for any list: "Export…" → spreadsheet or Todoist, or copy as a table. */
export function ExportCsvButton({ tasks, name }: { tasks: Task[]; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative">
      <button type="button" className={ghost} onClick={() => setOpen(!open)} aria-expanded={open} data-testid="export-csv">
        Export to spreadsheet
      </button>
      {open && (
        <span className="absolute bottom-full left-0 z-20 mb-1 flex w-60 flex-col rounded-xl border border-rule bg-card p-1 shadow-lg">
          <button type="button" className="min-h-11 rounded-lg px-3 text-left text-[14px] hover:bg-paper-2" onClick={() => (setOpen(false), void exportCsv(tasks, name))}>
            CSV for Excel / Google Sheets
          </button>
          <button type="button" className="min-h-11 rounded-lg px-3 text-left text-[14px] hover:bg-paper-2" onClick={() => (setOpen(false), void exportCsv(tasks, name, 'todoist'))}>
            CSV for Todoist
          </button>
          <button
            type="button"
            className="min-h-11 rounded-lg px-3 text-left text-[14px] hover:bg-paper-2"
            onClick={async () => {
              setOpen(false);
              showSnackbar({ key: 'csv', message: (await copyAsTable(tasks)) ? `Copied ${tasks.length} tasks. Paste into a spreadsheet.` : 'Couldn’t copy' });
            }}
          >
            Copy as a table
          </button>
        </span>
      )}
    </span>
  );
}

/** Settings → Data: export everything or part of it, and import from another app. */
export function SpreadsheetSection() {
  const { files } = useApp();
  const [scope, setScope] = useState<'open' | 'all' | string>('open');
  const [format, setFormat] = useState<CsvFormat>('spreadsheet');
  const picker = useRef<HTMLInputElement>(null);
  // Everything, archived and someday included.
  const every = useMemo(() => tasksFromFiles(files, (p) => p.toLowerCase().endsWith('.md') && ['inbox', 'project', 'legacy', 'archive', 'incubator'].includes(areaOf(p))), [files]);
  const projects = useMemo(() => projectsOf(every.filter((t) => t.status !== 'done')), [every]);
  const chosen = scope === 'open' ? every.filter((t) => t.status !== 'done') : scope === 'all' ? every : every.filter((t) => t.project === scope);
  const name = scope === 'open' ? 'Hacer open tasks' : scope === 'all' ? 'Hacer all tasks' : scope;

  return (
    <div className={section} data-testid="spreadsheet">
      <h3 className={h3}>Spreadsheets</h3>
      <p className={note}>Move your tasks to another app, share a list, or bring tasks in from Todoist, TickTick, Asana, Trello or any spreadsheet.</p>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Which tasks" className={`${input} w-auto`} value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="open">Open tasks</option>
          <option value="all">Everything (with done and archived)</option>
          {projects.map((p) => (
            <option key={p} value={p}>
              Project: {p}
            </option>
          ))}
        </select>
        <select aria-label="Format" className={`${input} w-auto`} value={format} onChange={(e) => setFormat(e.target.value as CsvFormat)}>
          <option value="spreadsheet">Excel / Google Sheets</option>
          <option value="todoist">Todoist import</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={!chosen.length} onClick={() => void exportCsv(chosen, name, format)} data-testid="download-csv">
          Export {chosen.length} task{chosen.length === 1 ? '' : 's'} (.csv)
        </button>
        <button type="button" className={`${ghost} border border-rule`} disabled={!chosen.length} onClick={async () => showSnackbar({ key: 'csv', message: (await copyAsTable(chosen)) ? `Copied ${chosen.length} tasks. Paste into a spreadsheet.` : 'Couldn’t copy' })}>
          Copy as a table
        </button>
      </div>
      <div className="flex flex-col gap-1 border-t border-rule pt-3">
        <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => picker.current?.click()} data-testid="import-csv">
          Import from a CSV file…
        </button>
        <p className={note}>In Todoist: project ⋯ → Export as a template. In most other apps: Settings → Export → CSV. You can also drag a CSV file onto Hacer, or paste rows copied from a spreadsheet into New task. You’ll see a preview before anything is added.</p>
        <input
          ref={picker}
          type="file"
          accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) await importFile(f);
          }}
        />
      </div>
    </div>
  );
}

const FIELDS = Object.keys(FIELD_LABELS) as Field[];

export function ImportSheet({ name, rows, onClose }: { name: string; rows: string[][]; onClose: () => void }) {
  const { rt } = useApp();
  // Pasted rows often have no header: then every row is a task and the first column is the title.
  const [hasHeader, setHasHeader] = useState(() => guessMapping(rows[0]).some((f) => f !== 'ignore'));
  const header = hasHeader ? rows[0] : rows[0].map((_, i) => `Column ${i + 1}`);
  const body = useMemo(() => (hasHeader ? rows.slice(1) : rows), [rows, hasHeader]);
  const initial = (h: boolean): Field[] => (h ? guessMapping(rows[0]) : guessMappingFromData(rows));
  const [mapping, setMapping] = useState<Field[]>(() => initial(hasHeader));
  const [dayFirst, setDayFirst] = useState(() => guessDayFirst(body, mapping.indexOf('due'), !/^en-US/i.test(navigator.language)));
  const [includeDone, setIncludeDone] = useState(false);
  const [into, setInto] = useState<'file' | 'inbox' | 'new'>('file');
  const [newName, setNewName] = useState(name.replace(/\.(csv|tsv|txt)$/i, '').slice(0, 40));
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const drafts: Draft[] = useMemo(() => rowsToDrafts(body, mapping, { dayFirst }), [body, mapping, dayFirst]);
  const todoist = mapping.includes('type');
  const hasTitle = mapping.includes('title');
  const count = drafts.filter((d) => includeDone || !d.done).length;
  const doneCount = drafts.filter((d) => d.done).length;
  const target = into === 'inbox' ? 'Inbox' : into === 'new' ? newName.trim() || 'Imported' : null;

  return (
    <Sheet title="Import tasks" onClose={onClose} testId="csv-import" wide>
      {done ? (
        <div className="flex flex-col gap-3">
          <p className="text-[17px] text-ink">✓ Imported {done.length} task{done.length === 1 ? '' : 's'}.</p>
          <div className="flex gap-2">
            <button type="button" className={btn} onClick={onClose}>
              Done
            </button>
            <button
              type="button"
              className={`${ghost} border border-rule`}
              onClick={async () => {
                for (const p of done) await rt.service.writeRaw(p, null);
                showSnackbar({ key: 'csv', message: `Removed the ${done.length} imported tasks` });
                onClose();
              }}
            >
              Undo the import
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <p className={note}>
            {name} · {body.length} rows{todoist ? ' · looks like a Todoist file' : ''}. Check the columns, then import.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="text-pencil">
                  <th className="py-1 pr-2 font-medium">Column in the file</th>
                  <th className="py-1 pr-2 font-medium">Example</th>
                  <th className="py-1 font-medium">Becomes</th>
                </tr>
              </thead>
              <tbody>
                {header.map((h, i) => (
                  <tr key={i} className="border-t border-rule">
                    <td className="py-1 pr-2 text-ink">{h || `Column ${i + 1}`}</td>
                    <td className="max-w-[12rem] truncate py-1 pr-2 text-ink-soft">{body.find((r) => r[i]?.trim())?.[i] ?? ''}</td>
                    <td className="py-1">
                      <select
                        aria-label={`Column ${h}`}
                        className="min-h-10 rounded-lg border border-rule bg-card px-2 text-[14px]"
                        value={mapping[i]}
                        onChange={(e) => setMapping(mapping.map((m, j) => (j === i ? (e.target.value as Field) : m === e.target.value && e.target.value !== 'ignore' ? 'ignore' : m)))}
                      >
                        {FIELDS.map((f) => (
                          <option key={f} value={f}>
                            {FIELD_LABELS[f]}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Toggle
            on={hasHeader}
            onChange={(v) => {
              setHasHeader(v);
              setMapping(initial(v));
            }}
            label="The first row is column names"
          />
          {!hasTitle && <p className="text-[14px] text-pen-red">Pick which column is the task title.</p>}

          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-1">
              <p className="text-[14px] font-medium text-ink">Put them in</p>
              {(
                [
                  ['file', 'The project or list from the file'],
                  ['inbox', 'My Inbox'],
                  ['new', 'A new project'],
                ] as const
              ).map(([v, l]) => (
                <label key={v} className="flex min-h-10 items-center gap-2 text-[14px] text-ink">
                  <input type="radio" name="into" checked={into === v} onChange={() => setInto(v)} /> {l}
                </label>
              ))}
              {into === 'new' && <input className={input} aria-label="New project name" value={newName} onChange={(e) => setNewName(e.target.value)} />}
            </div>
            <div className="flex flex-col gap-2">
              {mapping.includes('due') && (
                <label className="flex flex-col text-[14px] text-ink">
                  Dates like 04/12/2026 mean
                  <select className={`${input} mt-1`} value={dayFirst ? 'd' : 'm'} onChange={(e) => setDayFirst(e.target.value === 'd')}>
                    <option value="d">4 December (day first)</option>
                    <option value="m">April 12 (month first, US)</option>
                  </select>
                </label>
              )}
              {doneCount > 0 && <Toggle on={includeDone} onChange={setIncludeDone} label={`Also import ${doneCount} finished task${doneCount === 1 ? '' : 's'}`} />}
            </div>
          </div>

          <div>
            <p className="mb-1 text-[13px] font-semibold uppercase tracking-wide text-pencil">Preview</p>
            <ul className="rounded-lg border border-rule bg-card">
              {drafts
                .filter((d) => includeDone || !d.done)
                .slice(0, 8)
                .map((d, i) => (
                  <li key={i} className="border-b border-rule px-3 py-2 last:border-0">
                    <p className={`text-[15px] ${d.done ? 'text-pencil line-through' : 'text-ink'}`}>
                      {d.important ? '★ ' : ''}
                      {d.title}
                    </p>
                    <p className="text-[12px] text-pencil">
                      {[target ?? d.project ?? 'Inbox', d.due_date ? `${dueLabel(d.due_date)?.text}${d.due_time ? ` ${d.due_time}` : ''}` : null, d.recurrence ? 'repeats' : null, d.minutes ? `${d.minutes} min` : null, ...d.tags.map((t) => (t.startsWith('@') ? t : `#${t}`)), d.steps.length ? `${d.steps.length} steps` : null].filter(Boolean).join(' · ')}
                    </p>
                  </li>
                ))}
              {count > 8 && <li className="px-3 py-2 text-[13px] text-pencil">…and {count - 8} more</li>}
              {count === 0 && <li className="px-3 py-3 text-[14px] text-pencil">Nothing to import with these settings.</li>}
            </ul>
          </div>

          <button
            type="button"
            className={`${btn} self-start`}
            disabled={!hasTitle || !count || !!busy}
            data-testid="run-import"
            onClick={async () => {
              setBusy('Importing…');
              try {
                const paths = await rt.service.importDrafts(drafts, { into: target, includeDone, onProgress: (n, total) => setBusy(`Importing ${n} of ${total}…`) });
                setDone(paths);
              } finally {
                setBusy(null);
              }
            }}
          >
            {busy ?? `Import ${count} task${count === 1 ? '' : 's'}`}
          </button>
        </div>
      )}
    </Sheet>
  );
}

/** Open the import preview from anywhere (drag and drop, paste, a button). */
export function openImport(name: string, rows: string[][]): void {
  window.dispatchEvent(new CustomEvent('import-rows', { detail: { name, rows } }));
}

/** A file picked or dropped: parse and open the preview. */
export async function importFile(f: File): Promise<void> {
  const rows = parseCsv(await f.text());
  if (rows.length < 2) return showSnackbar({ key: 'csv', message: 'That file has no rows to import.' });
  openImport(f.name, rows);
}

/** Text that looks like a table (a header row and tab- or comma-separated columns). */
export function looksTabular(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return false;
  const tabs = lines.slice(0, 5).every((l) => l.includes('\t'));
  const commas = lines.slice(0, 5).map((l) => (l.match(/,/g) ?? []).length);
  return tabs || (commas[0] >= 1 && commas.every((c) => c === commas[0]));
}

export function ImportButton({ className }: { className?: string }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className ?? `${ghost} border border-rule`} onClick={() => picker.current?.click()} data-testid="import-button">
        Import from spreadsheet
      </button>
      <input
        ref={picker}
        type="file"
        accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importFile(f);
        }}
      />
    </>
  );
}
