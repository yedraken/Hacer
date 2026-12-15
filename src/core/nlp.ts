// Low-friction quick-add grammar, parsed locally:
//   "Create a budget due tomorrow #finance"   → title "Create a budget", due tomorrow, tag finance
//   "Call @dave about the invoice by Friday !5" → tag "@dave", due Friday, urgency 5
//   "Draft slides +Work/Clients ~45m"          → project Work/Clients, 60 min
// Anything not recognised stays in the title.
//   "meeting tmmr at 16:45"                     → "Meeting", tomorrow 16:45 (alias), event
//   "Standup every weekday 9:30 remind me"      → recurrence weekdays, reminder at the time
// Anything not recognised stays in the title.
import { addWeeks, isoWeek, ymd } from './dates';
import { parseRec } from './recurrence';
import { isKnownContext } from './contexts';
import { ENERGY, MINUTES, type Energy, type Minutes } from './types';

export { ymd };

export interface Guess {
  from: string;
  to: string;
}

export interface Parsed {
  title: string;
  due_date: string | null;
  /** Optional defer/start date ("starts Monday", "defer until 2026-12-20"). */
  start_date: string | null;
  /** Flexible week without a specific day ("YYYY-Www", e.g. "this week", "sometime next week"). */
  due_week: string | null;
  /** "15:00" when a time was given ("at 3pm", "15:30", "noon"). */
  time: string | null;
  tags: string[];
  project: string | null;
  urgency: number | null;
  minutes: Minutes | null;
  /** Exact length from a time range or "for 1h" (minutes is the nearest allowed estimate). */
  duration: number | null;
  /** The time came from "morning", "tonight"… and is shown as "about". */
  approxTime: boolean;
  recurrence: string | null;
  /** "0" (at the time), "-30m", or null. */
  reminder: string | null;
  starred: boolean;
  energy: Energy | null;
  someday: boolean;
  /** @lists written as categories ("@garden" at the end, or a known place): new ones get a chip. */
  contexts: string[];
  /** Words guessed fuzzily or from shorthand ("tmmr" → "tomorrow"), shown in the live preview. */
  guesses: Guess[];
  /**
   * "Message Sam about driving lessons on Monday": the date belongs to what the message is about,
   * not to the task. It stays in the title, the task is due today, and it isn't an event.
   */
  subjectDate: string | null;
  /** When it could reasonably mean another day, the choices (first = what was picked). */
  ambiguous: { label: string; due: string }[] | null;
}

// Verbs whose "about …" part is the subject of a message, not when to do it.
const TALK = /^\s*(?:remind me to\s+|i need to\s+|need to\s+)?(?:message|msg|text|txt|email|e-mail|mail|call|ring|phone|ping|dm|whatsapp|tell|ask|remind|reply to|respond to|write to|contact|chase|follow up with|check with|speak to|talk to|let)\b/i;
const SUBJECT = /\s(?:about|regarding|re:?|concerning|that|to say|saying)\s/i;
// "Plan food for tomorrow": doing it today, for tomorrow. Prep verbs default to today; others
// ("report for Friday") to the date. Either way the user is asked to confirm.
const FOR_DATE = /\sfor\s+(?:the\s+)?((?:this\s+|next\s+)?(?:today|tonight|tomorrow|weekend|week|(?:mon|tues|wednes|thurs|fri|satur|sun)day(?:\s+night)?|mon|tue|wed|thu|fri|sat|sun))\b(?!['’])/i;
const PREP = /^\s*(?:remind me to\s+|need to\s+)?(?:plan|prep|prepare|pack|make|cook|bake|buy|get|pick up|order|iron|wash|lay out|charge|print|sort|organi[sz]e|tidy|clean|set up|write up|practise|practice|revise|study|shop)\b/i;
// "Book a table for Friday 7pm": the booking is today; Friday is when the booking is for.
const ARRANGE = /^\s*(?:remind me to\s+|need to\s+)?(?:book|reserve|order|buy tickets?|get tickets?|rsvp|confirm|cancel|reschedule|rearrange|arrange|organi[sz]e|schedule|sort out)\b/i;
const FOR = /\s(?:for|about|regarding)\s/i;

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_RE = '(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const LEAD = '(?:\\b(?:due|by|on|for|before|until)\\s+)?';

const addDays = (d: Date, n: number) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
};
const dayIndex = (s: string) => DAYS.findIndex((d) => d.startsWith(s.slice(0, 3).toLowerCase()));
const monthIndex = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase());

function dateFrom(y: number | null, m: number, d: number, now: Date): Date | null {
  const year = y ?? now.getFullYear();
  const dt = new Date(year, m, d);
  if (dt.getMonth() !== m || dt.getDate() !== d) return null;
  // No year given and already past → next year.
  if (y === null && dt < new Date(now.getFullYear(), now.getMonth(), now.getDate())) dt.setFullYear(year + 1);
  return dt;
}

type Rule = { re: RegExp; date: (m: RegExpExecArray, now: Date) => Date | null };

function rules(dayFirst: boolean): Rule[] {
  return [
    { re: new RegExp(`${LEAD}\\b(\\d{4})-(\\d{2})-(\\d{2})\\b`, 'i'), date: (m, n) => dateFrom(+m[1], +m[2] - 1, +m[3], n) },
    { re: new RegExp(`${LEAD}\\bthe day after tomorrow\\b`, 'i'), date: (_, n) => addDays(n, 2) },
    { re: new RegExp(`${LEAD}\\b(today|tonight|this evening)\\b`, 'i'), date: (_, n) => addDays(n, 0) },
    { re: new RegExp(`${LEAD}\\b(tomorrow|tmrw|tmr)\\b`, 'i'), date: (_, n) => addDays(n, 1) },
    { re: new RegExp(`${LEAD}\\bin (\\d{1,3}|a|an|one|two|three) (day|days|week|weeks)\\b`, 'i'), date: (m, n) => {
        const words: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3 };
        const k = words[m[1].toLowerCase()] ?? +m[1];
        return addDays(n, /week/i.test(m[2]) ? k * 7 : k);
      } },
    { re: new RegExp(`${LEAD}\\bin a fortnight\\b`, 'i'), date: (_, n) => addDays(n, 14) },
    { re: new RegExp(`${LEAD}\\b(?:the )?end of next week\\b`, 'i'), date: (_, n) => addDays(n, ((8 - n.getDay()) % 7 || 7) + 4) },
    { re: new RegExp(`${LEAD}\\bnext week\\b`, 'i'), date: (_, n) => addDays(n, ((8 - n.getDay()) % 7) || 7) },
    { re: new RegExp(`${LEAD}\\bnext month\\b`, 'i'), date: (_, n) => new Date(n.getFullYear(), n.getMonth() + 1, 1) },
    { re: new RegExp(`${LEAD}\\b(this |next |at the )?weekend\\b`, 'i'), date: (m, n) => {
        const toSat = (6 - n.getDay() + 7) % 7; // Saturday; on Sunday "this weekend" is today
        const base = n.getDay() === 0 ? 0 : toSat;
        return addDays(n, base + (m[1]?.trim().toLowerCase() === 'next' ? 7 : 0));
      } },
    { re: new RegExp(`${LEAD}\\b(?:the )?end of (?:the |this )?week\\b`, 'i'), date: (_, n) => addDays(n, (5 - n.getDay() + 7) % 7) },
    { re: new RegExp(`${LEAD}\\b(?:the )?end of (?:the |this )?month\\b`, 'i'), date: (_, n) => new Date(n.getFullYear(), n.getMonth() + 1, 0) },
    { re: new RegExp(`${LEAD}\\b(next|this)?\\s?${DAY_RE}\\b`, 'i'), date: (m, n) => {
        const target = dayIndex(m[2]);
        let diff = (target - n.getDay() + 7) % 7 || 7; // the coming one, never today
        if (m[1]?.toLowerCase() === 'next') {
          // "next Friday" = Friday of next week (weeks start Monday).
          const daysToNextMonday = ((8 - n.getDay()) % 7) || 7;
          if (diff < daysToNextMonday) diff += 7;
        }
        return addDays(n, diff);
      } },
    { re: new RegExp(`${LEAD}\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ${MONTH_RE}(?:,? (\\d{4}))?\\b`, 'i'), date: (m, n) => dateFrom(m[3] ? +m[3] : null, monthIndex(m[2]), +m[1], n) },
    { re: new RegExp(`${LEAD}\\b${MONTH_RE} (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?\\b`, 'i'), date: (m, n) => dateFrom(m[3] ? +m[3] : null, monthIndex(m[1]), +m[2], n) },
    { re: new RegExp(`${LEAD}\\b(\\d{1,2})/(\\d{1,2})(?:/(\\d{2,4}))?\\b`, 'i'), date: (m, n) => {
        const [a, b] = [+m[1], +m[2]];
        const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : null;
        return dayFirst ? dateFrom(y, b - 1, a, n) : dateFrom(y, a - 1, b, n);
      } },
    // "on the 1st", "by the 15th": the next time that day of the month comes round.
    { re: new RegExp(`${LEAD}\\b(?:on )?the (\\d{1,2})(?:st|nd|rd|th)\\b`, 'i'), date: (m, n) => {
        const d = +m[1];
        if (d < 1 || d > 31) return null;
        for (let k = 0; k < 13; k++) {
          const x = new Date(n.getFullYear(), n.getMonth() + k, d);
          if (x.getDate() === d && x >= new Date(n.getFullYear(), n.getMonth(), n.getDate())) return x;
        }
        return null;
      } },
  ];
}

function roundMinutes(n: number): Minutes {
  return MINUTES.reduce((best, m) => (Math.abs(m - n) <= Math.abs(best - n) ? m : best), MINUTES[0]);
}

// ---------- shorthand and fuzzy date words (§3.3) ----------

const ALIASES: Record<string, string> = {
  tmr: 'tomorrow', tmrw: 'tomorrow', tmmr: 'tomorrow', tmoz: 'tomorrow', tomoz: 'tomorrow', '2moro': 'tomorrow', '2mrw': 'tomorrow',
  '2morrow': 'tomorrow', tomrw: 'tomorrow', tommorow: 'tomorrow', tommorrow: 'tomorrow', tomorow: 'tomorrow', tmorrow: 'tomorrow', tomoro: 'tomorrow',
  tdy: 'today', '2day': 'today', tonite: 'tonight', '2nite': 'tonight', eod: 'end of day', cob: 'end of day', eow: 'end of week',
};
const FUZZY_TARGETS = ['today', 'tomorrow', 'tonight', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const FUZZY_MONTHS = ['january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
// Real words one letter away from a date word: never "corrected".
const STOP = new Set(['match', 'marsh', 'sundae', 'toady', 'toddy', 'tonga', 'mondo', 'toward', 'towards', 'today', 'tomorrow', 'tonight', 'julie', 'junk', 'tuesdays', 'sundays', 'mondays', 'fridays', 'saturdays', 'thursdays', 'wednesdays', 'march', 'april', 'august', 'june', 'july']);

/** Levenshtein distance ≤ 1 (substitute, insert, delete or swap two neighbours). */
function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

function fixDateWords(s: string, guesses: Guess[]): string {
  s = s.replace(/\bnxt\s+wk\b/gi, (w) => (guesses.push({ from: w, to: 'next week' }), 'next week'));
  s = s.replace(/\bnext\s+wk\b/gi, (w) => (guesses.push({ from: w, to: 'next week' }), 'next week'));
  const tokens = s.split(/(\s+)/);
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    if (!raw.trim() || /^[#@+!~*]/.test(raw)) continue;
    const m = /^([\p{L}\p{N}']+)([,.;:!?]*)$/u.exec(raw);
    if (!m) continue;
    const w = m[1].toLowerCase();
    let to = ALIASES[w];
    if (!to && w.length >= 4 && !STOP.has(w)) {
      to = FUZZY_TARGETS.find((t) => w !== t && near(w, t)) as string;
      if (!to) {
        const neighbours = [tokens[i - 2], tokens[i + 2]].map((x) => (x ?? '').replace(/(st|nd|rd|th)?[,.]?$/i, ''));
        if (neighbours.some((x) => /^\d{1,2}$/.test(x))) to = FUZZY_MONTHS.find((t) => w !== t && near(w, t)) as string;
      }
    }
    if (to) {
      guesses.push({ from: m[1], to });
      tokens[i] = to + m[2];
    }
  }
  return tokens.join('');
}

// ---------- repeats (A12.2, A21 layer 1) ----------

const DAY_WORD = '(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|nesday|sday|rsday|urday)?s?';

function parseRepeat(s: string): { s: string; rec: string | null; timeHint: string | null; firstDay: number | null } {
  const other = new RegExp(`\\s(?:every|each)\\s+other\\s+(${DAY_WORD})\\b`, 'i').exec(s);
  if (other) {
    const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(other[1].slice(0, 3).toLowerCase());
    return { s: s.slice(0, other.index) + ' ' + s.slice(other.index + other[0].length), rec: 'every:2w', timeHint: null, firstDay: day };
  }
  const ORDN: Record<string, number> = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, fifth: 5, '5th': 5, last: -1 };
  const ordRe = '(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|last)';
  const nth = new RegExp(`\\s(?:(?:on\\s+)?(?:the|every|each)\\s+)?${ordRe}\\s+(${DAY_WORD})(?:\\s+(?:and|&)\\s+(?:the\\s+)?${ordRe}\\s+(${DAY_WORD}))?(?:\\s+of\\s+(?:the|each|every)\\s+month|\\s+(?:monthly|each month|every month))?\\b`, 'i').exec(s);
  if (nth && (/\b(every|each|month)\b/i.test(nth[0]))) {
    const pick = (o: string, d: string) => `${ORDN[o.toLowerCase()]}${d.slice(0, 3).toLowerCase()}`;
    const picks = [pick(nth[1], nth[2]), ...(nth[3] ? [pick(nth[3], nth[4])] : [])];
    return { s: s.slice(0, nth.index) + ' ' + s.slice(nth.index + nth[0].length), rec: `monthly:${picks.join(',')}`, timeHint: null, firstDay: null };
  }
  // Raw schema tokens, as written in the files: "monthly:1", "weekly:mon,thu", "every:3d", "after:14d", "yearly:02-15".
  const raw = /\s((?:daily|weekdays|weekly|monthly|every|after|yearly)(?::[a-z0-9,-]+)?)(?=\s|$)/i.exec(s);
  if (raw && raw[1].includes(':') && parseRec(raw[1].toLowerCase())) return { s: s.slice(0, raw.index) + ' ' + s.slice(raw.index + raw[0].length), rec: raw[1].toLowerCase(), timeHint: null, firstDay: null };
  // Relative completion repeats: "every 2 weeks after completion", "14 days after done", "3 months after finishing".
  const rel = /\s(?:(?:every|each)\s+)?(\d{1,3}|a|an|one|two|three|four|six)\s+(days?|weeks?|months?)\s+after\s+(?:completion|completing|done|finishing|finished)\b/i.exec(s);
  if (rel) {
    const nums: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, six: 6 };
    const n = nums[rel[1].toLowerCase()] ?? +rel[1];
    const u = rel[2].toLowerCase();
    const unit = u.startsWith('mo') ? 'mo' : u.startsWith('w') ? 'w' : 'd';
    if (n >= 1) return { s: s.slice(0, rel.index) + ' ' + s.slice(rel.index + rel[0].length), rec: `after:${n}${unit}`, timeHint: null, firstDay: null };
  }
  const rules: [RegExp, (m: RegExpExecArray) => string][] = [
    [/\s(?:on\s+)?the\s+first\s+weekday\s+of\s+(?:the|each|every)\s+month\b/i, () => 'monthly:1wd'],
    [/\s(?:every|each)\s+(\d{1,2}|two|three|four|six)\s+months\b|\squarterly\b/i, (m) => `every:${({ two: 2, three: 3, four: 4, six: 6 } as Record<string, number>)[(m[1] ?? '').toLowerCase()] ?? (m[1] ? +m[1] : 3)}mo`],
    [/\s(?:every|each)\s+year\b|\syearly\b|\sannually\b/i, () => 'yearly'],
    [/\s(?:every|each)\s+weekend\b|\son\s+weekends\b/i, () => 'weekly:sat,sun'],
    // "gym on Mondays", "Tuesdays and Thursdays": plural days mean every week.
    [/\s(?:on\s+)?((?:mon|tues|wednes|thurs|fri|satur|sun)days(?:\s*(?:,|and|&)\s*(?:mon|tues|wednes|thurs|fri|satur|sun)days)*)\b/i, (m) => `weekly:${m[1].toLowerCase().split(/\s*(?:,|and|&)\s*/).map((d) => d.slice(0, 3)).join(',')}`],
    [/\s(?:every|each)\s+other\s+day\b/i, () => 'every:2d'],
    [/\s(?:every|each)\s+other\s+week\b|\sfortnightly\b/i, () => 'every:2w'],
    [/\s(?:every|each)\s+weekdays?\b|\son\s+weekdays\b|\sweekdays(?=\s*$|\s+at\b|\s+\d)/i, () => 'weekdays'],
    [/\s(?:every|each)\s+(\d{1,2})\s+(days?|weeks?)\b/i, (m) => `every:${m[1]}${m[2][0].toLowerCase()}`],
    [/\s(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)?\s+of\s+(?:each|every)\s+month\b/i, (m) => `monthly:${m[1]}`],
    [/\s(?:every|each)\s+month\s+on\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\b|\smonthly\s+on\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\b/i, (m) => `monthly:${m[1] ?? m[2]}`],
    [new RegExp(`\\s(?:every|each)\\s+(${DAY_WORD}(?:\\s*(?:,|and|&)\\s*${DAY_WORD})*)\\b`, 'i'), (m) => `weekly:${m[1].toLowerCase().split(/\s*(?:,|and|&)\s*/).map((d) => d.slice(0, 3)).join(',')}`],
    [/\s(?:every|each)\s+(morning|afternoon|evening|night)\b/i, () => 'daily'],
    [/\s(?:every|each)\s+day\b|\sdaily(?=\s*$|\s+at\b|\s+\d)/i, () => 'daily'],
    [/\s(?:every|each)\s+week\b|\sweekly(?=\s*$|\s+at\b|\s+on\b|\s+\d)/i, () => 'weekly'],
    [/\s(?:every|each)\s+month\b|\smonthly(?=\s*$|\s+at\b|\s+\d)/i, () => 'monthly'],
  ];
  for (const [re, rec] of rules) {
    const m = re.exec(s);
    if (!m) continue;
    // "every Thursday evening": the part of the day right after the rule is its time.
    const after = /^\s+(?:in\s+the\s+)?(morning|afternoon|evening|night)s?\b/i.exec(s.slice(m.index + m[0].length));
    const end = m.index + m[0].length + (after ? after[0].length : 0);
    const part = (after?.[1] ?? /(morning|afternoon|evening|night)/i.exec(m[0])?.[1])?.toLowerCase() ?? null;
    const hint = part ? PART_TIME[part === 'night' ? 'tonight' : part] : null;
    return { s: s.slice(0, m.index) + ' ' + s.slice(end), rec: rec(m), timeHint: hint, firstDay: null };
  }
  return { s, rec: null, timeHint: null, firstDay: null };
}

const PART_TIME: Record<string, string> = { morning: '09:00', afternoon: '14:00', evening: '18:00', tonight: '20:00' };
// Loose times: shown as "about" in the preview.
const LOOSE: [RegExp, string, boolean][] = [
  [/\s(?:at\s+lunch(?:\s?time)?|(?:at\s+)?lunchtime|over lunch)\b/i, '12:30', false],
  [/\s(?:first thing(?: in the morning)?)\b/i, '09:00', false],
  [/\s(?:after work)\b/i, '18:00', false],
  [/\s(?:by\s+)?(?:the\s+)?end of (?:the\s+)?(?:work\s?)?day\b/i, '17:00', true],
  [/\s(?:at\s+)?midnight\b/i, '23:59', false],
];
const HOUR_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const WORD_NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, half: 0.5 };
const hm = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

export function parseQuickAdd(input: string, now: Date = new Date(), locale = 'en-GB'): Parsed {
  const guesses: Guess[] = [];
  let s = ` ${fixDateWords(input.replace(/\s+/g, ' ').trim(), guesses)} `;
  const tags: string[] = [];
  let project: string | null = null;
  let urgency: number | null = null;
  let minutes: Minutes | null = null;
  let duration: number | null = null;
  let due: string | null = null;
  let startDate: string | null = null;
  let dueWeek: string | null = null;
  let time: string | null = null;
  let approxTime = false;
  let reminder: string | null = null;
  let starred = false;
  let energy: Energy | null = null;
  let someday = false;

  // * star (A19), !low/!high energy (A13), +someday (A18)
  s = s.replace(/\s\*(?=\s)/, () => ((starred = true), ' '));
  s = s.replace(/\s!(low|medium|med|high)\b/i, (_, e: string) => {
    const v = e.toLowerCase() === 'med' ? 'medium' : e.toLowerCase();
    energy = (ENERGY as readonly string[]).includes(v) ? (v as Energy) : null;
    return ' ';
  });
  s = s.replace(/\s\+(someday|maybe|incubator)\b/i, () => ((someday = true), ' '));

  // #tags (removed from the title)
  s = s.replace(/\s#([\p{L}\p{N}_-]+)/gu, (_, t: string) => {
    tags.push(t.toLowerCase());
    return ' ';
  });
  // @lists. "@garden" at the end, or a known place (@home, @errands…), is a category: tagged and
  // left out of the title. "@dave" mid-sentence is a person: tagged, and the name stays ("Dave").
  const contexts: string[] = [];
  s = s.replace(/(\s)@([\p{L}\p{N}_.-]+)/gu, (_m: string, sp: string, name: string, offset: number, whole: string) => {
    tags.push(`@${name.toLowerCase()}`);
    const rest = whole.slice(offset + _m.length);
    if (isKnownContext(name) || /^(\s*[@#][\p{L}\p{N}_.-]+)*\s*$/u.test(rest)) {
      contexts.push(name.toLowerCase());
      return sp;
    }
    // "Call Kate about it @kate": the name is already there, so don't say it twice.
    if (new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`, 'iu').test(s.replace(`@${name}`, ''))) return sp;
    return sp + name[0].toUpperCase() + name.slice(1);
  });
  // +Project or +Project/Sub
  s = s.replace(/\s\+(\p{L}[\p{L}\p{N}_-]*(?:\/[\p{L}\p{N}_-]+)*)/u, (_, p: string) => {
    project = p;
    return ' ';
  });
  // !1..!5 priority, or a trailing "!!!"
  s = s.replace(/\s!([1-5])\b/, (_, n: string) => {
    urgency = +n;
    return ' ';
  });
  s = s.replace(/\s(!{2,3})(?=\s)/, (_, b: string) => {
    urgency = b.length === 3 ? 5 : 4;
    return ' ';
  });
  // ~30m, ~1h, ~1.5h
  s = s.replace(/\s~(\d+(?:\.\d+)?)\s?(m|min|mins|h|hr|hrs)\b/i, (_, n: string, u: string) => {
    minutes = roundMinutes(u.toLowerCase().startsWith('h') ? +n * 60 : +n);
    return ' ';
  });

  // "Text the instructor about the lesson on Monday at 3pm": hide the subject from date/time parsing.
  let subject: string | null = null;
  let subjectDate: string | null = null;
  const talk = TALK.test(input);
  if (talk || ARRANGE.test(input)) {
    const m = (talk ? SUBJECT : FOR).exec(s);
    if (m) {
      subject = s.slice(m.index);
      const sp = parseQuickAdd(subject.replace(/^\s*(?:about|regarding|re:?|concerning|that|to say|saying|for)\s/i, ' '), now, locale);
      // "Call Dave about the invoice today": a bare today/tomorrow at the end is when to call.
      const whenToAct = /\b(today|tonight|tomorrow|this evening|asap)\s*[.!]?\s*$/i.test(subject) && !/\b(?:on|is|are|was|happening|starts?|at)\s+(today|tonight|tomorrow)\b/i.test(subject);
      subjectDate = whenToAct ? null : sp.due_date;
      if (!whenToAct && (subjectDate || sp.time)) s = s.slice(0, m.index) + ' \u0001 ';
      else subject = null;
    }
  }

  let ambiguous: { label: string; due: string }[] | null = null;
  let forDefault: 'today' | 'date' | null = null;
  if (!subject) {
    const f = FOR_DATE.exec(s);
    if (f) {
      const sp = parseQuickAdd(f[1], now, locale);
      if (sp.due_date) {
        subjectDate = sp.due_date;
        subject = f[0];
        forDefault = PREP.test(input) ? 'today' : 'date';
        s = s.slice(0, f.index) + ' \u0001 ' + s.slice(f.index + f[0].length);
      }
    }
  }

  // Reminders (A20): "remind me 30m before", "remind me at 5pm", "remind me to …".
  s = s.replace(/\s(?:and\s+)?remind(?:\s+me)?\s+(\d{1,3})\s?(m|min|mins|minutes|h|hr|hrs|hours?)\s+(?:before|early)\b/i, (_, n: string, u: string) => {
    reminder = `-${u.toLowerCase().startsWith('h') ? +n * 60 : +n}m`;
    return ' ';
  });
  let wantsReminder = false;
  s = s.replace(/\s(?:and\s+)?remind\s+me(?!\s+to\b)/i, () => ((wantsReminder = true), ' '));
  if (/^\s*remind\s+me\s+to\b/i.test(s)) wantsReminder = true;

  // "Prepare for tomorrow's meeting": a possessive date describes the subject; the task is for today.
  const possessive = new RegExp(`\\b(today|tomorrow|tonight|${DAY_RE.slice(1, -1)})['’]s\\b`, 'i').exec(s);
  if (possessive && !subject) {
    const sp = parseQuickAdd(possessive[1], now, locale);
    if (sp.due_date) {
      subjectDate = sp.due_date;
      subject = possessive[0];
      s = s.slice(0, possessive.index) + '\u0001' + s.slice(possessive.index + possessive[0].length);
    }
  }

  // Repeats.
  const rep = parseRepeat(s);
  s = rep.s;
  const recurrence = rep.rec;
  if (rep.firstDay !== null) due = ymd(addDays(now, (rep.firstDay - now.getDay() + 7) % 7));

  // "for 1h", "for 30 min", "for 2 hours"
  s = s.replace(/\sfor\s+(\d+(?:\.\d+)?|an?|one|two|three|half an?)\s*(m|min|mins|minutes|h|hr|hrs|hours?)\b/i, (_, n: string, u: string) => {
    const k = WORD_NUM[n.toLowerCase().split(' ')[0]] ?? +n;
    duration = Math.round(u.toLowerCase().startsWith('h') ? k * 60 : k);
    return ' ';
  });

  // Time ranges: "16:45–17:30", "4-5pm", "from 2 to 3:30pm"
  const range = /\s(?:from\s+)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)?\s?(?:-|–|—|to)\s?(\d{1,2})(?::(\d{2}))?\s?(am|pm)?(?=\s|$|[,.])/i.exec(s);
  if (range && (range[2] || range[3] || range[5] || range[6])) {
    const mer = (h: number, ap?: string) => (ap ? (h % 12) + (ap.toLowerCase() === 'pm' ? 12 : 0) : h);
    const eh = mer(+range[4], range[6]);
    let sh = mer(+range[1], range[3] ?? range[6]);
    if (!range[3] && range[6] && sh > eh) sh -= 12;
    const sm = range[2] ? +range[2] : 0;
    const em = range[5] ? +range[5] : 0;
    if (sh >= 0 && sh < 24 && eh < 24 && sm < 60 && em < 60) {
      const len = eh * 60 + em - (sh * 60 + sm);
      if (len > 0) {
        time = hm(sh, sm);
        duration = len;
        s = s.slice(0, range.index) + ' ' + s.slice(range.index + range[0].length);
      }
    }
  }

  // Relative: "in 2 hours", "in 30 min", "in half an hour" → today + a time.
  if (!time) {
    const rel = /\sin\s+(\d{1,3}|an?|one|two|three|four|five|half an?)\s+(hours?|hrs?|h|minutes?|mins?|m)\b/i.exec(s);
    if (rel) {
      const k = WORD_NUM[rel[1].toLowerCase().split(' ')[0]] ?? +rel[1];
      const mins = rel[2].toLowerCase().startsWith('h') ? k * 60 : k;
      const t = new Date(now.getTime() + mins * 60_000);
      t.setMinutes(Math.ceil(t.getMinutes() / 5) * 5, 0, 0);
      time = hm(t.getHours(), t.getMinutes() % 60);
      due = ymd(t);
      s = s.slice(0, rel.index) + ' ' + s.slice(rel.index + rel[0].length);
    }
  }

  // "at 1700", "half past 3", "quarter to 5"
  if (!time) {
    const mil = /\s(?:at|by|from)\s+([01]\d|2[0-3])([0-5]\d)(?:\s?h(?:rs)?)?(?=\s|$|[,.])/i.exec(s);
    const half = /\s(?:at\s+)?(half|quarter)\s+(past|to)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s?(am|pm))?\b/i.exec(s);
    if (mil) {
      time = hm(+mil[1], +mil[2]);
      s = s.slice(0, mil.index) + ' ' + s.slice(mil.index + mil[0].length);
    } else if (half) {
      let h = HOUR_WORDS[half[3].toLowerCase()] ?? +half[3];
      let m = half[1].toLowerCase() === 'half' ? 30 : 15;
      if (half[2].toLowerCase() === 'to') {
        h = h - 1 || 12;
        m = 60 - m;
      }
      if (half[4]?.toLowerCase() === 'pm' && h < 12) h += 12;
      else if (!half[4] && h >= 1 && h <= 7) h += 12;
      if (h < 24) {
        time = hm(h, m);
        s = s.slice(0, half.index) + ' ' + s.slice(half.index + half[0].length);
      }
    }
  }

  // Time of day: "at 3pm", "3:30pm", "at 15:00", "noon", "midday". A bare number is never a time.
  if (!time) {
    const timeRe = /\s(?:at\s+|@\s*)?(?:(\d{1,2})(?::(\d{2}))?\s?(am|pm)|(\d{1,2})[:.](\d{2})|(noon|midday))(?=\s|$|[,.])/i;
    const atOnly = /\sat\s+(\d{1,2})(?=\s|$|[,.])/i; // "at 9" → 09:00
    const tm = timeRe.exec(s) ?? atOnly.exec(s);
    if (tm) {
      let h: number | null = null;
      let min = 0;
      if (tm[6]) h = 12;
      else if (tm[3]) {
        h = (+tm[1] % 12) + (tm[3].toLowerCase() === 'pm' ? 12 : 0);
        min = tm[2] ? +tm[2] : 0;
      } else if (tm[4]) {
        h = +tm[4];
        min = +tm[5];
      } else if (tm[1] && !tm[3]) {
        h = +tm[1];
        if (h >= 1 && h <= 7) h += 12; // "at 3" means the afternoon
        // "dinner at 8", "drinks at 9": evening plans mean pm.
        else if (h >= 8 && h <= 11 && /\b(dinner|supper|drinks?|party|pub|bar|movie|film|cinema|concert|gig|show|date night|tonight|evening|night)\b/i.test(s)) h += 12;
      }
      if (h !== null && h < 24 && min < 60) {
        time = hm(h, min);
        s = s.slice(0, tm.index) + ' ' + s.slice(tm.index + tm[0].length);
      }
    }
  }

  // Loose times: lunchtime, first thing, after work, end of day, midnight.
  if (!time)
    for (const [re, t, today] of LOOSE) {
      const m = re.exec(s);
      if (!m) continue;
      time = t;
      approxTime = true;
      if (today && !due) due = ymd(now);
      s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
      break;
    }

  // Parts of the day, only next to a date word ("tomorrow morning") or as "this evening" / "tonight".
  if (!time) {
    const part = /(\b(?:today|tomorrow|mon|tue|wed|thu|fri|sat|sun)[a-z]*\s+|\bthis\s+|\bin\s+the\s+)(morning|afternoon|evening)\b/i.exec(s);
    if (part) {
      time = PART_TIME[part[2].toLowerCase()];
      approxTime = true;
      const keep = /^(this|in)\b/i.test(part[1]) ? ' today ' : part[1];
      s = s.slice(0, part.index) + keep + s.slice(part.index + part[0].length);
    } else if (/\btonight\b/i.test(s)) {
      time = PART_TIME.tonight;
      approxTime = true;
    } else if (rep.timeHint) {
      time = rep.timeHint;
      approxTime = true;
    }
  }

  // Start / defer date: "starts Monday", "starting tomorrow", "defer until 2026-12-20", "defer to Friday".
  const startMatch = /\s(?:starts?|starting(?:\s+on)?|defer(?:red)?\s+(?:until|to)|not\s+before)\s+((?:\d{4}-\d{2}-\d{2}|tomorrow|tmrw|tmr|next\s+week|next\s+month|(?:next\s+|this\s+)?(?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|rsday|urday)?|\d{1,2}\s+[a-z]{3,9}(?:\s+\d{4})?|[a-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?(?:\s+\d{4})?))\b/i.exec(s);
  if (startMatch) {
    for (const r of rules(!locale.toLowerCase().startsWith('en-us'))) {
      const m = r.re.exec(` ${startMatch[1]} `);
      if (!m) continue;
      const d = r.date(m, now);
      if (d) {
        startDate = ymd(d);
        s = s.slice(0, startMatch.index) + ' ' + s.slice(startMatch.index + startMatch[0].length);
        break;
      }
    }
  }

  // Flexible next-week phrases ("sometime next week", "anytime next week", "during next week")
  // must run before the exact-date "next week" rule so they stay flexible (no specific day).
  if (!due && !time) {
    const flexNext = /\s(?:(?:sometime|anytime|at some point)\s+(?:during\s+|in\s+|for\s+)?|during\s+)next\s+week\b/i.exec(s);
    if (flexNext) {
      dueWeek = addWeeks(isoWeek(now), 1);
      s = s.slice(0, flexNext.index) + ' ' + s.slice(flexNext.index + flexNext[0].length);
    }
  }

  // First date phrase wins.
  if (!due && !dueWeek)
    for (const r of rules(!locale.toLowerCase().startsWith('en-us'))) {
      const m = r.re.exec(s);
      if (!m) continue;
      const d = r.date(m, now);
      if (!d) continue;
      due = ymd(d);
      s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
      break;
    }

  // Flexible this-week phrases ("this week", "sometime this week", "during the week", "in the week").
  // Runs after exact date rules so "end of this week" / "Friday this week" stay dated.
  if (!due && !dueWeek && !time) {
    const flexThis = /\s(?:(?:sometime|anytime|at some point)\s+)?(?:(?:during|in|for|over|by)\s+)?this\s+week\b|\s(?:(?:sometime|anytime|at some point)\s+)?(?:during|in)\s+the\s+week\b/i.exec(s);
    if (flexThis) {
      dueWeek = isoWeek(now);
      s = s.slice(0, flexThis.index) + ' ' + s.slice(flexThis.index + flexThis[0].length);
    }
  }

  // A time with no date: today, or tomorrow if that time has already gone ("call Sam at 9am" at 9pm).
  if (time && !due && !recurrence) {
    const [h, m] = time.split(':').map(Number);
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
    const passed = at.getTime() < now.getTime() - 30 * 60_000;
    due = ymd(passed ? addDays(now, 1) : now);
    if (passed) ambiguous = [{ label: dayLabel(due, now), due }, { label: 'Today', due: ymd(now) }];
  }
  if (duration && !minutes) minutes = roundMinutes(duration);
  if (subject) {
    s = s.replace('\u0001', subject.trim());
    // The message itself is a quick job for now (or for whenever you said: "tomorrow").
    const today = ymd(now);
    if (!due) due = forDefault === 'date' && subjectDate ? subjectDate : today;
    if (subjectDate && subjectDate !== due) ambiguous = [{ label: dayLabel(due, now), due }, { label: dayLabel(subjectDate, now), due: subjectDate }];
    else if (subjectDate && due !== today) ambiguous = [{ label: dayLabel(due, now), due }, { label: 'Today', due: today }];
  }
  if (wantsReminder && !reminder) reminder = '0';

  const title = s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^and\s+/i, '')
    .replace(/[\s,;:-]+$/g, '')
    .replace(/\s+(?:and|at|by)$/i, '')
    .trim();
  return {
    title: title || input.trim(),
    due_date: due,
    start_date: startDate,
    due_week: due ? null : dueWeek,
    time,
    tags: [...new Set(tags)],
    project,
    urgency,
    minutes,
    duration,
    approxTime,
    recurrence,
    reminder,
    starred,
    energy,
    someday,
    contexts,
    guesses,
    subjectDate,
    ambiguous,
  };
}

/** "Today", "Tomorrow", "Fri 4 Dec" */
export function dayLabel(d: string, now: Date = new Date()): string {
  const [y, m, dd] = d.split('-').map(Number);
  const date = new Date(y, m - 1, dd);
  const diff = Math.round((date.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

/** "tomorrow (from ‘tmmr’)" chips for the live preview. */
export function guessLabel(g: Guess): string {
  return `${g.to} (from ‘${g.from}’)`;
}

/**
 * Spoken input → quick-add grammar: "hashtag finance" → "#finance", "at dave" stays text
 * (too ambiguous), "plus work" → "+Work" only when said as "project work".
 */
const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const MIN_WORDS: Record<string, number> = { 'oh five': 5, 'o five': 5, ten: 10, fifteen: 15, twenty: 20, 'twenty five': 25, 'twenty-five': 25, thirty: 30, 'thirty five': 35, 'thirty-five': 35, forty: 40, 'forty five': 45, 'forty-five': 45, fifty: 50, 'fifty five': 55, 'fifty-five': 55 };
const ORD: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15,
  sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, 'twenty first': 21, 'twenty second': 22, 'twenty third': 23, 'twenty fourth': 24, 'twenty fifth': 25,
  'twenty sixth': 26, 'twenty seventh': 27, 'twenty eighth': 28, 'twenty ninth': 29, thirtieth: 30, 'thirty first': 31,
};
const sfx = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const MONTH_WORDS = 'january|february|march|april|may|june|july|august|september|october|november|december';

/**
 * Speech engines (especially the offline one) write numbers as words: "meeting at four thirty p m",
 * "dentist december third". Turn times and dates into the digits the parser reads.
 */
export function spokenNumbers(text: string): string {
  const hour = Object.keys(NUM).join('|');
  const mins = Object.keys(MIN_WORDS).sort((a, b) => b.length - a.length).join('|');
  const ords = Object.keys(ORD).sort((a, b) => b.length - a.length).join('|');
  return text
    .replace(/\b([ap])\.?\s?m\b\.?/gi, (_, x: string) => `${x.toLowerCase()}m`)
    .replace(/\bo'?\s?clock\b/gi, "o'clock")
    // "at four thirty pm", "four o'clock", "by ten am", "half past four" keeps words for the parser
    .replace(new RegExp(`\\b(at|by|from|until|till|to|around|about)\\s+(${hour})(?:\\s+(${mins}))?(?:\\s+(am|pm|o'clock))?\\b`, 'gi'), (_, pre: string, h: string, m?: string, ap?: string) => {
      let hh = NUM[h.toLowerCase()];
      const mm = m ? MIN_WORDS[m.toLowerCase()] : 0;
      const suffix = ap && ap.toLowerCase() !== "o'clock" ? ap.toLowerCase() : '';
      if (suffix) return `${pre} ${hh}${mm ? `:${String(mm).padStart(2, '0')}` : ''}${suffix}`;
      if (hh >= 1 && hh <= 7) hh += 12; // "at four thirty" means the afternoon, like "at 4"
      return `${pre} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    })
    .replace(new RegExp(`\\b(${hour})(?:\\s+(${mins}))?\\s+(am|pm)\\b`, 'gi'), (_, h: string, m: string | undefined, ap: string) => `${NUM[h.toLowerCase()]}${m ? `:${String(MIN_WORDS[m.toLowerCase()]).padStart(2, '0')}` : ''}${ap.toLowerCase()}`)
    // dates: "december third", "the third of december"
    .replace(new RegExp(`\\b(${MONTH_WORDS})\\s+(?:the\\s+)?(${ords})\\b`, 'gi'), (_, mo: string, o: string) => `${mo} ${sfx(ORD[o.toLowerCase()])}`)
    .replace(new RegExp(`\\bthe\\s+(${ords})(?=\\s+of\\s+(?:${MONTH_WORDS})|\\s*$|\\s+(?:at|by|for)\\b)`, 'gi'), (_, o: string) => `the ${sfx(ORD[o.toLowerCase()])}`);
}

export function normalizeSpoken(text: string): string {
  return spokenNumbers(text)
    .replace(/\bhash\s?tag\s+([\p{L}\p{N}_-]+)/giu, (_, t: string) => `#${t.toLowerCase()}`)
    .replace(/\bproject\s+([\p{L}\p{N}_-]+)\s*$/iu, (_, p: string) => `+${p[0].toUpperCase()}${p.slice(1)}`)
    .replace(/\s+/g, ' ')
    .trim();
}

/** If the wake phrase starts the utterance, return what follows it; null if the phrase isn't there. */
export function afterWakePhrase(heard: string, phrase: string): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();
  const h = norm(heard);
  const p = norm(phrase);
  if (!p) return null;
  const i = h.indexOf(p);
  if (i < 0) return null;
  // Find the same point in the original string (keeps "#", capitals, etc.).
  const words = p.split(' ').length;
  const orig = heard.trim().split(/\s+/);
  const before = h.slice(0, i).split(' ').filter(Boolean).length;
  return orig.slice(before + words).join(' ').replace(/^[,.\s]+/, '');
}
