# Triage

A notebook-style task app. You type or say *"Create a budget due tomorrow #finance"* and it becomes a task: one Markdown file with YAML frontmatter. Anything under 5 minutes is pinned to the top as a Quick Win.

It runs from one React codebase as a web PWA, a Windows app (Tauri) and an Android app (Capacitor). Data stays local-first and syncs through **your own Dropbox or Google Drive**, optionally **end-to-end encrypted**. There is no backend.

## Features

| Area | What you get |
| --- | --- |
| **Capture** | One input line that understands dates ("due tomorrow", "by Friday", "next week", "12 Dec", "31/01"), loose times ("before I sleep", "by the end of the day", "after lunch", "at some point today"), `#tags`, `@people`, `+Project`, `!1`–`!5` urgency and `~30m` estimates, with a live preview. You can also capture by voice: hold the mic, hold Space on the web, hold Ctrl+Shift+V on Windows, or use the Android tile. A **catchphrase** ("hey notebook, …") works too; it listens on-device on Windows and Android. |
| **Triage** | Stage 1 uses the spec's word lists; Stage 2 uses your AI provider with the spec's exact prompt. Every input is saved straight away; the `.md` file is written once triage is done. Offline or keyless captures wait in a list where you can also pick a time yourself. |
| **Files** | `/Inbox/Call Dave.md` with the spec's YAML keys. Folders are projects. The body holds notes, and `- [ ]` lines are steps. |
| **AI breakdown (§7)** | A "Break it down" button in task details, shown prominently for tasks of 60 minutes or more. It sends the title and notes with the spec's exact prompt, and the 3–5 steps it gets back are added as `- [ ]` lines in the same file, then synced. |
| **GTD (§8)** | A **Today** view with a focus limit (1/3/5/10); tasks past the limit go to the backlog with a gentle note. An optional **25-minute Pomodoro** panel. **Parallel / sequential projects**: sequential ones show numbered steps with only the next one unlocked, and you can reorder them. **Sandbox mode** gives you made-up data in a separate local database that never syncs. |
| **Templates** | Lists you reuse, like packing for a trip (Inbox → Templates). Adding one puts a fresh task in the Inbox with its steps; the template never changes. Each is a checklist in `/Templates/Workflows/`, so it syncs, encrypts and backs up like your tasks. |
| **Views** | **Today**. **List**: Quick Wins pinned, then urgency high to low, then time short to long. **Board**: `@hello-pangea/dnd`; dropping a card rewrites `status`. **Calendar**: a phone-friendly month view with dots and a day list; `react-big-calendar` on wider screens. |
| **Loose times** | A task can sit in a part of the day instead of at a time (`due_part: "before_bed"` in the file). It shows under "Through the day" on Today, outside the focus limit, reminds you around then and stays out of the calendar. Set when each part is for you in Settings → Today → Your day. "Before bed" isn't overdue until 04:00. |
| **Evening plan** | From 20:00 (you choose) a card on Today says what's left, what fits before bed and what can wait. Change it or accept it in one tap, with one Undo. It replaces the roll-over card. Earlier in the day, Today says when more is planned than fits. |
| **Learns from you** | How long tasks really take (focus timer, "doing" to done, or a quick question when you tick one off) sets the size of new ones and what fits in a day. A task put off three times gets a card: make it smaller, pick a day, Someday, drop it or keep it. All worked out on the device. |
| **Timers** | A task with a time can start by itself, count down and go off, and several can run at once. On Android the countdown is on the lock screen and rings with the app closed; on Windows Hacer rings from the tray; in a browser a tab has to be open. Pause, add time, tick off or stop from the strip in the app or the notification. Set it on a task, for a whole day (Calendar → Day), or type “with a timer”. |
| **Planning a day** | In Calendar, overlapping tasks sit side by side. Drag a block to move it, drag its bottom edge to change how long it takes (any length), tap a gap to fill it. |
| **Habits** | Tie a habit to something you already do, give it a small version for bad days, and choose every day, certain days or a number of times a week. A bar shows how settled it is; one missed day doesn't end a streak, and you can rest or pause. Hacer suggests making it smaller, fewer days or a little more. Kept in `/_config/habits.yaml` and one file a day in `/Journals`. |
| **Goals** | For things that take months, like a hobby or "read 20 books" (Projects → New goal): why, milestones, a dated log, an optional number and date, and a linked habit. The weekly review asks if there's anything to log. Kept in `/Projects/<name>/_goal.md`, one line per entry, so logging on two devices adds up. |
| **Assistant** | Chat or a voice note, with your own AI key: tasks, habits ("I've had five glasses of water"), goals ("I've saved another £200"), templates, timers, the rest of your day ("leave me an hour to relax") and the layout. Each change has Undo. The model's reply is checked against what really happened, so it can't say "Done" about something that wasn't. You choose what it can see (Settings → Assistant): habits and goals are on, how you work and your calendar are off, private notes never. |
| **Make it yours** | Settings → Make it yours: pick a way of working, or hide and reorder screens, the lists on Today, task fields, row details and buttons. Nothing is removed: hidden screens are under "More". Kept per device. |
| **Look** | Paper style: lined notebook, dotted, or **plain with no lines**. Day / Night / Automatic. A highlighter for Quick Wins, hand-drawn checkboxes, and pencil grey for long tasks. Optional "added 3 days ago" labels. Every control is at least 48px. |
| **Android (§9)** | A **persistent quick-capture notification** with an inline "Add task" text box (no app window opens). A **home-screen widget (Jetpack Compose Glance)**: on phones, the top 3 tasks capped by the focus limit, plus a "+" that opens a quick-add box; on tablets, projects on the left and next actions on the right. |
| **Calendar** | Times are understood ("dentist tomorrow at 3pm", "standup 9:30am Monday") and kept as a `Time: 15:00` line in the body, because the schema has no time field. Things that look like meetings or appointments are spotted automatically; in Settings choose **Ask me** (a snackbar offers "Add to calendar"), **Add automatically**, or **Never**. **Add to calendar** opens Samsung Calendar or Google Calendar on Android, or Google Calendar on the web and Windows, with the event filled in. **Export .ics** works with any calendar. A **live calendar feed** puts `calendar.ics` in your Dropbox or Drive with a link that Google Calendar can subscribe to; Samsung Calendar shows it through your Google account. |
| **Zapier / Make** | `.txt` files dropped into `Inbox_Drops/` become tasks in `/Inbox/` on boot or focus. Only one device claims each drop. |

## Security

**AI keys** (Groq, DeepSeek, OpenAI, OpenRouter, Mistral, Anthropic, custom https):
- They are never synced, never written into task files, never shown again, and never logged.
- A key is sent only to its own provider.
- On the web they're kept in memory only. On Windows and Android they can be kept in the OS keystore if you choose.

**Sync encryption** (optional, per cloud folder):
- AES-256-GCM, with the key derived from your passphrase using PBKDF2-SHA256 (600,000 iterations). The passphrase is never uploaded and can't be recovered.
- While it's on, file names are task IDs, so titles don't show in the cloud folder. Project folder names do still show.
- The cloud also holds a small public `/.triage-crypto.json` with the salt and a check value.
- Other devices ask for the passphrase once; on Windows and Android they can remember it in the OS keystore.
- Drop files from Zapier stay plain text, because Zapier can't encrypt.

## Backups

- **Download** (.hacer.json or .zip) fetches attachments that are still only placeholders first. If one can't be fetched, the file is marked "(incomplete)", you're told which, and "Erase everything" stays off.
- **Restoring** reads and checks the whole file before writing anything: an empty, damaged, cut-off or unrelated file is refused. Everything is saved in one transaction.
- **Replace** shows what would be deleted and overwritten, here and through sync, and waits for your yes.
- **Smart merge** uses a record in the backup of the version each file was edited from, so an older backup never reopens a finished task. Backups made before this version don't have that record: where it can't tell which copy is newer, yours stays and the other is offered.
- **The shared sync file** numbers every save. If OneDrive or Syncthing puts an older copy back, the newer versions are written over it again. To go back on purpose, use Replace.

## Adding a feature? Tell the assistant about it

`src/core/capabilities.ts` is the one list of what the AI can see and do. Each action says there how the model asks for it, how the request is checked, whether it needs a tap and how it's shown; the prompts for chat and voice notes are made from it. The code that carries it out goes in `src/app/assistantActions.ts` (it won't compile without), what the model is told goes in `src/core/assistantWorld.ts`, and `tests/assistant-features.test.ts` fails until the new action has a case with Undo. A new app setting has to be added to `SETTING_SPECS` or, with a reason, to `NOT_FOR_ASSISTANT`.

## "Added … ago" without changing the schema

The spec's YAML has no created date, so new task IDs start with their creation time (e.g. `mic4x2k1q3f9a1c`). Tasks created elsewhere with other IDs simply don't show the label. Sequential projects use the same timestamp to keep tasks in the order they were added.

## What was verified here

| Part | Status |
| --- | --- |
| Core logic (YAML, steps, rules, quick-add grammar and times, GTD, breakdown parsing, widget snapshot, IDs, event spotting, iCalendar output) | 35 unit tests pass |
| Sync engine against an in-memory cloud (two devices converge, deletes, conflicts, drops claimed once, **encrypted round trip**) | 3 integration tests pass |
| Encryption (round trip, random IVs, wrong passphrase, tamper detection, nothing secret in config) | passes |
| Non-UI TypeScript | strict `tsc` passes against API stubs |
| Web UI in Chromium | **50 end-to-end checks pass** (now including times, event prompts, Add to calendar and .ics export). Beyond the earlier ones, they cover: the breakdown prompt and appended steps, focus limit and backlog, Today count, Pomodoro countdown, sequential locks and order, plain background, phone calendar, Sandbox in and out, and created-ago labels |
| Android patch script | tested on a stock Capacitor project; safe to run more than once |
| **Not compiled here:** Rust (`src-tauri`), Java + Kotlin (`native/android`) | No crates.io or Maven access in the sandbox. The Java has no syntax errors. Expect small API fixes on the first build, especially Glance and Vosk versions |
| **Not exercised here:** the real Dropbox and Google Drive APIs | Written against their documented REST APIs; the sync logic above is tested with a fake cloud |

## Setup

```bash
npm ci
cp .env.example .env
npm test
npm run dev
```

**Dropbox:**
1. Create an App-folder app and enable `files.content.read`, `files.content.write` and `files.metadata.read`. Also enable `sharing.write` and `sharing.read` for the calendar feed link.
2. Add these redirect URIs:
   - `http://localhost:5173/auth/dropbox`
   - `https://<origin>/auth/dropbox`
   - `http://127.0.0.1:53682/auth/dropbox`

**Google Drive:**
1. Enable the Drive API.
2. Create a **Web** OAuth client with your origin as an authorised JavaScript origin, and a **Desktop** client for Windows (it uses the loopback port 53683).
3. For Android, add an Android OAuth client with your package name and SHA-1. Sign-in uses Google Play services' AuthorizationClient (built into the app's own plugin).
4. The default scope is `drive.file`: the app only sees its own "Triage" folder. Zapier drops need the broader `drive` scope.

**Offline speech model** (catchphrase on Windows and Android): download `vosk-model-small-en-us-0.15` and unzip it:
- to `src-tauri/resources/vosk-model/` for Windows (also put `libvosk.dll` next to the exe);
- to `android/app/src/main/assets/model-en-us/` for Android.

**Windows:**

```bash
npx tauri icon public/icon.svg
npm run win:dev
```

**Android:**

```bash
npx cap add android
npm run android:sync   # adds Kotlin + Compose + Glance, the services, widget, tile and share target
npm run android:open
```

The patch sets `kotlinOptions.jvmTarget = '21'`; use `'17'` if you're on Capacitor 6.

## Notes and trade-offs

- **The calendar feed is one-way and public-by-link.** Calendar apps can only read a feed, not write back, and they refresh it every few hours (Google: up to about 12). Anyone with the link can read the dated tasks it includes. With sync encryption on, the feed stays off unless you explicitly allow it, because it has to be plain text. Two-way sync with Google Calendar would need its API and a sign-in; it isn't included.

- **"Today" uses the spec's own `due_date`:** a task is on Today when it's due today or overdue. Pushing it to the backlog clears the date. There's no new YAML key.
- **Sequential projects** store their order in a synced `/<Project>/_project.yaml`. That isn't a task file, so the task schema is unchanged.
- **The widget reads a snapshot** that the app writes to SharedPreferences on every change. The spec asks it to read the IndexedDB cache directly, but Android native code can't open a WebView's IndexedDB. The snapshot gives the same instant load with no cloud polling.
- **Ctrl+Shift+V** tries the Web Speech API, as the spec says, and falls back to Rust recording plus your speech-to-text key, because WebView2 often lacks Web Speech.
- **Stage 1 uses exactly the spec's word lists.** The Momentum panel was removed earlier because the schema has no completion date.
