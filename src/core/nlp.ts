// Low-friction quick-add grammar, parsed locally:
//   "Create a budget due tomorrow #finance"   → title "Create a budget", due tomorrow, tag finance
//   "Call @dave about the invoice by Friday !5" → tag "@dave", due Friday, urgency 5
//   "Draft slides +Work/Clients ~45m"          → project Work/Clients, 60 min
// Anything not recognised stays in the title.
import { MINUTES, type Minutes } from './types';

export interface Parsed {
  title: string;
  due_date: string | null;
  /** "15:00" when a time was given ("at 3pm", "15:30", "noon"). */
  time: string | null;
  tags: string[];
  project: string | null;
  urgency: number | null;
  minutes: Minutes | null;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_RE = '(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const LEAD = '(?:\\b(?:due|by|on|for|before|until)\\s+)?';

export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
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
    { re: new RegExp(`${LEAD}\\bnext week\\b`, 'i'), date: (_, n) => addDays(n, ((8 - n.getDay()) % 7) || 7) },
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
  ];
}

function roundMinutes(n: number): Minutes {
  return MINUTES.reduce((best, m) => (Math.abs(m - n) <= Math.abs(best - n) ? m : best), MINUTES[0]);
}

export function parseQuickAdd(input: string, now: Date = new Date(), locale = 'en-GB'): Parsed {
  let s = ` ${input.replace(/\s+/g, ' ').trim()} `;
  const tags: string[] = [];
  let project: string | null = null;
  let urgency: number | null = null;
  let minutes: Minutes | null = null;
  let due: string | null = null;
  let time: string | null = null;

  // #tags (removed from the title)
  s = s.replace(/\s#([\p{L}\p{N}_-]+)/gu, (_, t: string) => {
    tags.push(t.toLowerCase());
    return ' ';
  });
  // @people: tag "@dave", keep the name in the title as "Dave"
  s = s.replace(/(\s)@([\p{L}\p{N}_.-]+)/gu, (_, sp: string, name: string) => {
    tags.push(`@${name.toLowerCase()}`);
    return sp + name[0].toUpperCase() + name.slice(1);
  });
  // +Project or +Project/Sub
  s = s.replace(/\s\+([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/u, (_, p: string) => {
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

  // Time of day: "at 3pm", "3:30pm", "at 15:00", "noon", "midday". A bare number is never a time.
  const timeRe = /\s(?:at\s+|@\s*)?(?:(\d{1,2})(?::(\d{2}))?\s?(am|pm)|(\d{1,2}):(\d{2})|(noon|midday))(?=\s|$|[,.])/i;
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
    }
    if (h !== null && h < 24 && min < 60) {
      time = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
      s = s.slice(0, tm.index) + ' ' + s.slice(tm.index + tm[0].length);
    }
  }

  // First date phrase wins.
  for (const r of rules(!locale.toLowerCase().startsWith('en-us'))) {
    const m = r.re.exec(s);
    if (!m) continue;
    const d = r.date(m, now);
    if (!d) continue;
    due = ymd(d);
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    break;
  }

  const title = s
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/[\s,;:-]+$/g, '')
    .trim();
  return { title: title || input.trim(), due_date: due, time, tags: [...new Set(tags)], project, urgency, minutes };
}

/**
 * Spoken input → quick-add grammar: "hashtag finance" → "#finance", "at dave" stays text
 * (too ambiguous), "plus work" → "+Work" only when said as "project work".
 */
export function normalizeSpoken(text: string): string {
  return text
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
