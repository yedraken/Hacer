// Inbox tab: smart lists (A19 Planned / Important, A16 Waiting for, A18 Someday) as chips with counts,
// anything still waiting for AI, then your Inbox with Quick Wins first.
import { TaskViews } from './TaskViews';
import { useMemo, useState } from 'react';
import { CATEGORIES, MINUTES, deferredTasks, derivePipeline, importantTasks, isDeferred, isQuickWin, isSnoozed, listText, parseQuickAdd, plannedGroups, type Task } from '../core';
import type { Capture } from '../storage/repo';
import { showSnackbar } from '../app/events';
import { Cards } from './Cards';
import { useApp } from './ctx';
import { DoneTail } from './DoneTail';
import { Empty, SectionTitle, Sheet, chip } from './kit';
import { SortMenu, TaskList } from './TaskList';
import { useCaptures } from './hooks';
import { incubatorFromFiles } from '../app/taskService';
import { MatrixView, SnoozeMenu } from './round3';
import { TemplatesSheet } from './Templates';

type Smart = 'planned' | 'important' | 'waiting' | 'someday' | 'blocked' | 'later' | 'snoozed' | 'deferred' | null;

const copyList = async (text: string) => {
  const ok = await navigator.clipboard?.writeText(text).then(() => true, () => false);
  showSnackbar({ key: 'copy-list', message: ok ? 'Copied' : 'Couldn’t copy on this device' });
};

export function InboxView() {
  const app = useApp();
  const { tasks, s, files, allTasks, locked } = app;
  const [matrix, setMatrix] = useState(false);
  const [templates, setTemplates] = useState(false);
  const openIds = useMemo(() => new Set(allTasks.filter((t) => t.status !== 'done').map((t) => t.id)), [allTasks]);
  const blocked = tasks.filter((t) => t.status !== 'done' && (locked.has(t.path) || derivePipeline(t, openIds) === 'blocked'));
  const later = tasks.filter((t) => t.status !== 'done' && derivePipeline(t, openIds) === 'later');
  const snoozed = allTasks.filter((t) => t.status !== 'done' && isSnoozed(t));
  const deferred = useMemo(() => deferredTasks(tasks), [tasks]);
  const captures = useCaptures();
  const [smart, setSmart] = useState<Smart>(null);
  const [selectInbox, setSelectInbox] = useState(false);
  const open = tasks.filter((t) => t.status !== 'done');
  const inboxTasks = tasks.filter((t) => t.project === 'Inbox' && !t.due_date && !t.due_week && !isDeferred(t));
  const inbox = inboxTasks.filter((t) => t.status !== 'done');
  const planned = useMemo(() => plannedGroups(tasks), [tasks]);
  const important = useMemo(() => importantTasks(tasks, s.importantIncludesUrgent), [tasks, s.importantIncludesUrgent]);
  const waiting = open.filter((t) => t.tags.includes('waiting') || t.subtasks.some((x) => !x.done && /⏳$/.test(x.text)));
  const someday = useMemo(() => incubatorFromFiles(files).filter((t) => t.status !== 'done'), [files]);
  const plannedCount = planned.reduce((n, g) => n + g.tasks.length, 0);

  return (
    <div data-testid="inbox">
      <div className="mb-3 flex flex-wrap gap-1">
        <button type="button" className={chip(false)} data-testid="chip-planned" onClick={() => setSmart('planned')}>
          Planned {plannedCount}
        </button>
        <button type="button" className={chip(false)} data-testid="chip-important" onClick={() => setSmart('important')}>
          ★ Important {important.length}
        </button>
        <button type="button" className={chip(false)} data-testid="chip-waiting" onClick={() => setSmart('waiting')}>
          Waiting for {waiting.length}
        </button>
        <button type="button" className={chip(false)} data-testid="chip-someday" onClick={() => setSmart('someday')}>
          Someday {someday.length}
        </button>
        <button type="button" className={chip(false)} data-testid="chip-blocked" onClick={() => setSmart('blocked')}>
          Blocked {blocked.length}
        </button>
        <button type="button" className={chip(false)} data-testid="chip-later" onClick={() => setSmart('later')}>
          Later {later.length}
        </button>
        {deferred.length > 0 && (
          <button type="button" className={chip(false)} data-testid="chip-deferred" onClick={() => setSmart('deferred')}>
            Deferred {deferred.length}
          </button>
        )}
        {snoozed.length > 0 && (
          <button type="button" className={chip(false)} data-testid="chip-snoozed" onClick={() => setSmart('snoozed')}>
            Snoozed {snoozed.length}
          </button>
        )}
        <button type="button" className={chip(false)} data-testid="chip-matrix" onClick={() => setMatrix(true)}>
          Matrix
        </button>
        <button type="button" className={chip(false)} data-testid="chip-templates" onClick={() => setTemplates(true)}>
          Templates
        </button>
      </div>
      <Cards />
      {captures.length > 0 && <Waiting captures={captures} />}
      <TaskViews scope="inbox" tasks={inboxTasks}>
        <SectionTitle
          right={
            <span className="flex items-center gap-1.5">
              {inbox.length > 0 && (
                <button
                  type="button"
                  data-testid="inbox-select-toggle"
                  className="min-h-10 rounded-full px-2.5 text-[13px] font-medium text-pencil hover:bg-paper-2 hover:text-ink"
                  onClick={() => setSelectInbox((v) => !v)}
                >
                  {selectInbox ? 'Done' : 'Select'}
                </button>
              )}
              <SortMenu listKey="inbox" />
            </span>
          }
        >
          Inbox · {inbox.length}
        </SectionTitle>
        {inbox.length ? (
          <TaskList tasks={[...inbox.filter(isQuickWin), ...inbox.filter((t) => !isQuickWin(t))]} listKey="inbox" testId="inbox-list" selectMode={selectInbox} onSelectModeChange={setSelectInbox} />
        ) : (
          <Empty>Inbox zero. Nice.</Empty>
        )}
        <DoneTail belongs={(t) => t.project === 'Inbox' && !t.due_date && !t.due_week && !isDeferred(t)} />
      </TaskViews>
      {smart && <SmartList kind={smart} planned={planned} important={important} waiting={smart === 'blocked' ? blocked : smart === 'later' ? later : smart === 'snoozed' ? snoozed : smart === 'deferred' ? deferred : waiting} someday={someday} onClose={() => setSmart(null)} />}
      {matrix && <MatrixView onClose={() => setMatrix(false)} />}
      {templates && <TemplatesSheet onClose={() => setTemplates(false)} />}
    </div>
  );
}

function SmartList({ kind, planned, important, waiting, someday, onClose }: { kind: Exclude<Smart, null>; planned: ReturnType<typeof plannedGroups>; important: Task[]; waiting: Task[]; someday: Task[]; onClose: () => void }) {
  const app = useApp();
  const title = { planned: 'Planned', important: 'Important', waiting: 'Waiting for', someday: 'Someday', blocked: 'Blocked', later: 'Later', snoozed: 'Snoozed', deferred: 'Deferred' }[kind];
  const all = kind === 'planned' ? planned.flatMap((g) => g.tasks) : kind === 'important' ? important : kind === 'someday' ? someday : waiting;
  return (
    <Sheet
      title={title}
      onClose={onClose}
      testId={`smart-${kind}`}
      actions={
        <button type="button" className="min-h-12 px-2 text-[14px] text-ink" onClick={() => void copyList(listText(title, all))}>
          Copy
        </button>
      }
    >
      {kind === 'planned' ? (
        <TaskViews scope="planned" tasks={all}>
          {planned.length ? (
            planned.map((g) => (
              <div key={g.group}>
                <SectionTitle>{g.group}</SectionTitle>
                <TaskList tasks={g.tasks} listKey={null} />
              </div>
            ))
          ) : (
            <Empty>Nothing with a date yet.</Empty>
          )}
        </TaskViews>
      ) : kind === 'someday' ? (
        someday.length ? (
          <ul>
            {someday.map((t) => (
              <li key={t.path} className="flex min-h-14 items-center gap-2 border-b border-rule">
                <button type="button" className="min-w-0 flex-1 truncate text-left text-[16px] text-ink" onClick={() => app.openTask(t)}>
                  {t.title}
                </button>
                <button type="button" className="min-h-11 rounded-md bg-ink px-3 text-[14px] text-paper" onClick={() => void app.rt.service.activate(t.path)}>
                  Activate
                </button>
                <button type="button" className="min-h-11 rounded-md px-3 text-[14px] text-pen-red" onClick={() => void app.rt.service.remove(t.path, true, 'Let go')}>
                  Let go
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>Someday ideas land here: add +someday when you capture.</Empty>
        )
      ) : kind === 'snoozed' ? (
        all.map((t) => (
          <div key={t.path} className="border-b border-rule py-2">
            <button type="button" className="text-left text-[16px] text-ink" onClick={() => app.openTask(t)}>
              {t.title}
            </button>
            <p className="text-[13px] text-pencil">until {new Date(t.snoozed_until!).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
            <SnoozeMenu task={t} />
          </div>
        ))
      ) : all.length ? (
        <TaskList tasks={all} listKey={kind} />
      ) : (
        <Empty>{kind === 'important' ? 'Star a task (★ or end it with *) to see it here.' : kind === 'blocked' ? 'Nothing is waiting on anything.' : kind === 'later' ? 'Nothing parked for later.' : 'Nothing delegated right now.'}</Empty>
      )}
    </Sheet>
  );
}

/** Only in "AI first" mode: captures wait for AI. Sort one by hand with the chips. */
function Waiting({ captures }: { captures: Capture[] }) {
  const { rt, s } = useApp();
  const [mins, setMins] = useState<Record<string, number>>({});
  const categories = s.categories?.length ? s.categories : [...CATEGORIES];
  return (
    <div className="mb-2" data-testid="waiting">
      <SectionTitle>Waiting to be sorted · {captures.length}</SectionTitle>
      {captures.map((c) => (
        <div key={c.id} className="flex flex-col gap-1 border-b border-rule py-2">
          <span className="text-[16px] text-ink">{parseQuickAdd(c.raw).title}</span>
          <div className="flex flex-wrap gap-1">
            {MINUTES.map((m) => (
              <button key={m} type="button" className={chip(mins[c.id] === m)} onClick={() => setMins({ ...mins, [c.id]: m })}>
                {m}m
              </button>
            ))}
            {mins[c.id] &&
              categories.map((cat) => (
                <button key={cat} type="button" className={chip(false)} onClick={() => void rt.service.triageManually(c, mins[c.id] as (typeof MINUTES)[number], cat)}>
                  {cat}
                </button>
              ))}
            <button type="button" className="min-h-10 px-2 text-[14px] text-pen-red" onClick={() => void rt.service.discardCapture(c.id)}>
              Discard
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
