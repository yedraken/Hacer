// Settings → Help: how to use Hacer, ready-made setups (one tap applies a combination of settings),
// and fixes for common problems. Replaces the old About page.
import { useState, type ReactNode } from 'react';
import { settings, type AppSettings } from '../app/settings';
import { platform } from '../adapters/platform';
import { useSettings } from './hooks';
import { btn, ghost, note } from './kit';

const h3 = 'text-[17px] font-semibold leading-tight text-ink';

function Fold({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="group rounded-lg border border-rule bg-card" open={open}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-3 text-[15px] font-medium text-ink">
        {title}
        <span className="text-pencil transition-transform group-open:rotate-90">›</span>
      </summary>
      <div className="flex flex-col gap-2 px-3 pb-3 text-[14px] leading-relaxed text-ink-soft">{children}</div>
    </details>
  );
}

const K = ({ children }: { children: ReactNode }) => <kbd className="rounded border border-rule bg-paper-2 px-1.5 py-0.5 font-mono text-[12px] text-ink">{children}</kbd>;

type Preset = { id: string; title: string; who: string; changes: string[]; patch: (s: AppSettings) => Partial<AppSettings> };

const PRESETS: Preset[] = [
  {
    id: 'calm',
    title: 'Calm and simple',
    who: 'You want a short list and as few prompts as possible.',
    changes: ['Today shows 3 things', 'Unfinished tasks: you decide each morning', 'Calendar asks before adding', 'No size labels, no 2-minute prompts', 'Voice notes stay quick adds'],
    patch: () => ({ focusLimit: 3, rolloverMode: 'morning', calendarMode: 'ask', tshirtSizes: false, quickDo: false, voiceSort: 'off', zen: { mode: 'auto', threshold: 30 } }),
  },
  {
    id: 'focus',
    title: 'Focus first (great for ADHD)',
    who: 'Starting is the hard part, and a long list freezes you.',
    changes: ['Today shows 3 things', 'Yesterday’s leftovers move to Later (clean slate)', '2-minute rule: quick things offered to do now', 'Zen mode hides the pile when it builds up', 'Reminders keep buzzing until you act', 'Long voice notes are sorted into tasks'],
    patch: (s) => ({ focusLimit: 3, rolloverMode: 'clean', quickDo: true, zen: { mode: 'auto', threshold: 20 }, reminders: { ...s.reminders, insistent: true }, voiceSort: 'long', tshirtSizes: true }),
  },
  {
    id: 'power',
    title: 'Power user with AI',
    who: 'You have an AI key and want it doing the sorting.',
    changes: ['AI sorts every new task first', 'Every voice note is sorted into tasks', 'Assistant changes apply straight away (with Undo)', 'Events go into your calendar automatically', 'Up to 5 things on Today', 'Size labels on'],
    patch: () => ({ sorting: 'ai-first', voiceSort: 'always', assistantAutoApply: true, calendarMode: 'auto', focusLimit: 5, tshirtSizes: true, quickDo: true, strictPrivacy: false }),
  },
  {
    id: 'private',
    title: 'Maximum privacy',
    who: 'Nothing should leave your devices except your own synced files.',
    changes: ['Strict privacy: no AI calls at all', 'Offline sorting only', 'On-device voice only', 'Web images in notes stay off', 'Assistant only suggests'],
    patch: () => ({ strictPrivacy: true, sorting: 'offline-only', loadWebImages: false, assistantAutoApply: false, voiceSort: 'off' }),
  },
];

function Presets() {
  const s = useSettings();
  const [undo, setUndo] = useState<{ title: string; prev: Partial<AppSettings> } | null>(null);
  const apply = async (p: Preset) => {
    const patch = p.patch(s);
    const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, s[k as keyof AppSettings]])) as Partial<AppSettings>;
    await settings.update(patch);
    setUndo({ title: p.title, prev });
  };
  return (
    <div className="flex flex-col gap-2" data-testid="presets">
      {PRESETS.map((p) => (
        <div key={p.id} className="flex flex-col gap-1 rounded-lg border border-rule bg-card p-3">
          <p className="text-[15px] font-medium text-ink">{p.title}</p>
          <p className={note}>{p.who}</p>
          <ul className="list-disc pl-5 text-[13px] text-ink-soft">
            {p.changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          {undo?.title === p.title ? (
            <p className="mt-1 flex items-center gap-2 rounded-lg bg-[var(--hl)]/40 px-3 py-2 text-[14px] text-ink">
              <span className="flex-1">✓ This setup is on.</span>
              <button type="button" className="font-medium underline" onClick={() => void settings.update(undo.prev).then(() => setUndo(null))}>
                Undo
              </button>
            </p>
          ) : (
            <button type="button" className={`${btn} mt-1 self-start`} onClick={() => void apply(p)}>
              Use this setup
            </button>
          )}
        </div>
      ))}
      <p className={note}>A setup only changes the settings listed. Everything else stays as you had it, and you can fine-tune afterwards.</p>
    </div>
  );
}

export function HelpSection() {
  const desk = platform === 'tauri' || (typeof window !== 'undefined' && window.matchMedia?.('(min-width: 900px)').matches);
  return (
    <div className="flex flex-col gap-5" data-testid="help">
      <div className="flex flex-col gap-2">
        <h3 className={h3}>How to use Hacer</h3>
        <Fold title="The daily loop" open>
          <p>
            <b className="text-ink">1. Capture</b> anything the moment you think of it: tap +, type “dentist tomorrow at 3pm” or “weekly shop this week every week”, done. Dates, flexible weeks, times, #tags, +Project, “every Monday”, “remind me” and loose times like “before I sleep” or “by the end of the day” are understood as you type.
          </p>
          <p>
            <b className="text-ink">@lists &amp; categories</b> sort tasks by where or who: end a task with “@shopping” (or use a place like @home, @errands, @calls anywhere) and it lands in that list, with a chip on Today. Tap Edit on the chip bar (or Settings → Contexts) to remove any @list and untag open tasks cleanly (with Undo). You can also add or remove custom categories — or ask the AI assistant to do it.
          </p>
          <p>
            <b className="text-ink">2. Today &amp; This week</b> holds what you’ll do today (3 by default) plus a flexible “This week” list underneath for tasks that need to happen sometime in the week without a fixed date.
          </p>
          <p>
            <b className="text-ink">3. Inbox</b> is everything else. Glance at it daily: give things a date, a project, or send them to Someday.
          </p>
          <p>
            <b className="text-ink">Templates</b> (in Inbox) are lists you reuse, like packing for a trip. Add one to your Inbox and you get a fresh task with every step unticked; the template stays as it is.
          </p>
          <p>
            <b className="text-ink">4. Review</b> once a week: what got done, what’s stuck, your habits.
          </p>
          <p>
            <b className="text-ink">In the evening</b> a card on Today shows what’s left, what fits before bed and what can wait. Accept it in one tap, or change it first.
          </p>
        </Fold>
        <Fold title="Timers and planning a day">
          <p>In Calendar → Day, tap a gap to add something. Drag a block to move it (press and hold on a phone) and drag its bottom edge to change how long it takes. Things that overlap sit side by side.</p>
          <p>“Starts by itself” on a task counts down from its time and goes off when time’s up. “Let this day run itself” does that for every task that day. Several can run at once.</p>
          <p>On Android the countdown is on your lock screen and rings with Hacer closed. On Windows Hacer needs to be in the tray; in a browser, a tab has to be open.</p>
        </Fold>
        <Fold title="Building a habit">
          <p>Open Habits and start one. Tie it to something you already do (“After I brush my teeth”), and give it a small version for bad days (“one page”): doing that still counts.</p>
          <p>The bar shows how settled a habit is. It climbs each time and barely dips when you miss a day. One missed day doesn’t end a streak, two in a row do. Ill or away? Rest a day or pause it, and nothing counts against you.</p>
          <p>If a habit isn’t working, Hacer suggests a change: smaller, fewer days, or a day off. If it’s going well, a little more.</p>
        </Fold>
        <Fold title="Long-term goals">
          <p>Projects → New goal is for things that take months: a hobby, 20 books, £1,000 saved. Say why, add a few milestones, and log a line when something happens. Give it a number and each entry adds to the total.</p>
          <p>Link a habit to see it on the same page. The weekly review asks if there’s anything to log, so you don’t have to remember.</p>
        </Fold>
        <Fold title="Make it yours">
          <p>Settings → Make it yours picks a way of working (simple list, plan by time, Getting Things Done, one thing at a time) and lets you hide or reorder screens, the lists on Today, task fields and buttons. Hidden screens stay under “More”, and nothing you’ve hidden stops working.</p>
          <p>Hacer also learns how long things take you, says when today is too full, and asks what would help with a task you keep putting off. Tune or turn off each one in Settings → Today &amp; digest.</p>
        </Fold>
        <Fold title="Talking to it">
          <p>Hold the + button and talk. A short command (“call Ana tomorrow”) becomes a task straight away.</p>
          <p>Talk for longer, or paste a meeting transcript, and the AI turns it into a list of tasks with a summary. You review and apply them (needs an AI key).</p>
          <p>The Assistant (✨, or {desk ? <K>Ctrl</K> : null}{desk ? ' + ' : null}{desk ? <K>/</K> : 'the sparkle button'}) answers questions and makes changes: tasks, habits (“I’ve had five glasses of water”), goals (“I’ve saved another £200”), templates, timers, the rest of your day and what shows on screen. Every change has Undo, and if something couldn’t be done it says so.</p>
          <p>You choose what it can see in Settings → Assistant &amp; private notes. Private notes are never included.</p>
        </Fold>
        <Fold title="Gestures and shortcuts">
          <ul className="list-disc pl-5">
            <li>Swipe a task right: done. Swipe left: Today, Tomorrow, Snooze, Someday or Delete. A long swipe left: delegate it.</li>
            <li>Hold (or right-click) a task’s box: status wheel, e.g. “Left voicemail”.</li>
            <li>Hold +: start talking. Hold a habit: see it in full.</li>
            <li>Pen button (or <K>Alt</K> + <K>N</K>): a private, encrypted note that never becomes a task.</li>
            <li>Undo history (Settings → Undo history{' '}or <K>Ctrl</K> + <K>Z</K>): every change on this device, any of them can be undone later.</li>
            <li>Search (🔍, or <K>Ctrl</K> + <K>K</K>): finds tasks, steps, notes and projects as you type. Start with # or @ to filter everything by a tag or a person. On a computer, just start typing anywhere.</li>
            {desk && (
              <li>
                <K>N</K> new task · <K>Ctrl</K> + <K>/</K> assistant · <K>Ctrl</K> + <K>Shift</K> + <K>Space</K> quick add from anywhere in Windows.
              </li>
            )}
          </ul>
        </Fold>
        <Fold title="Projects, steps and waiting">
          <p>Put tasks in a project with +Name. A project can be “in order”: only the next step shows up.</p>
          <p>Break a big task into steps (AI can suggest them). “Waits for” another task keeps it out of the way until that one is done.</p>
          <p>Delegated something? Mark it “Waiting for Sam” and it shows on the Waiting list until they reply.</p>
        </Fold>
        <Fold title="Spreadsheets and other apps">
          <p>Settings → Import, export & reset: export any list as a CSV for Excel or Google Sheets, or in Todoist’s format, or copy it as a table to paste. A project page has the same “Export to spreadsheet” button.</p>
          <p>Coming from another app? Export a CSV there and choose “Import from a CSV file”. Hacer guesses the columns, shows a preview, and the import can be undone.</p>
        </Fold>
        <Fold title="Habits, countdowns and the widget">
          <p>Habits sit along the bottom of Today: tap to log, hold for the full view and the last 7 days.</p>
          <p>+ Countdown for birthdays, trips or launches: prep tasks appear a few days before by themselves.</p>
          <p>Android widget: tick to finish, “Tmrw” to push to tomorrow, tap a title to open it. Changes made from the widget are applied the next time the app opens, and the widget hides them straight away.</p>
        </Fold>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className={h3}>Ready-made setups</h3>
        <p className={note}>Hacer has a lot of switches. These setups turn on a set that works well together.</p>
        <Presets />
      </div>

      <div className="flex flex-col gap-2">
        <h3 className={h3}>Combinations that work well</h3>
        <Fold title="Never lose a thought">
          <p>Voice notes sorted by AI + the quick-capture notification (Android) or the hotkey (Windows) + a morning digest. Dump everything, sort it later in one go.</p>
        </Fold>
        <Fold title="Beat overwhelm">
          <p>Today limit 3 + Clean slate rollover + Zen mode. The list never grows past what you can do, and yesterday doesn’t guilt you.</p>
        </Fold>
        <Fold title="Appointments you won’t miss">
          <p>Calendar “Add automatically” + a default reminder + “Must not miss” on the important ones (full-screen alarm).</p>
        </Fold>
        <Fold title="Shared with a team, private where it matters">
          <p>Sync on, encryption on, private notes for personal thoughts, and the Assistant set to “suggest only”.</p>
        </Fold>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className={h3}>If something isn’t working</h3>
        <Fold title="Sync does nothing">
          <p>
            Settings → Sync shows when it last synced, how many changes are waiting, a <b>Test read &amp; write</b> check, and a live <b>Sync log</b> with exact errors and fixes.
            For zero-account sync, pick <b>Backup / File</b> to link a <code>.hacer.json</code> file or local folder (e.g. inside OneDrive or Syncthing), or download backups and bring them in by hand. Replacing from a backup shows what would change first.
            GitHub, Dropbox (tick all four read/write permissions and click Submit), and Google Drive all work too.
          </p>
        </Fold>
        <Fold title="Voice says it needs the internet">
          <p>On Windows, the installer includes offline voice. On Android, download your language under Google › Settings › Voice › Offline speech recognition.</p>
        </Fold>
        <Fold title="The AI key isn’t accepted">
          <p>Pick the provider yourself in the list (some keys look alike, e.g. DeepSeek and OpenAI both start with “sk-”), then press Test.</p>
        </Fold>
        <Fold title="The widget looks out of date">
          <p>Open the app once: it refreshes the widget and applies anything you ticked on it.</p>
        </Fold>
      </div>

      <div className="flex flex-col gap-2 border-t border-rule pt-4">
        <h3 className={h3}>Privacy</h3>
        <p className={note}>Your tasks are Markdown files in your own Dropbox or Google Drive. There’s no Hacer server: nothing you write passes through us. API keys stay on this device and go only to the provider they belong to. Private notes are encrypted before they leave the device.</p>
        <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => void settings.update({ tourDone: false }).then(() => window.dispatchEvent(new CustomEvent('start-tour')))}>
          Show the tour again
        </button>
      </div>
    </div>
  );
}
