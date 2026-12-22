// Vague times: "before I sleep", "by the end of the day", "after lunch", "when I get home", "in a bit".
// Nobody means an exact minute by these. They become a day plus a part of the day (see dayparts.ts).
import { isDeadlinePart, type DayPart } from './dayparts';

export interface Vague {
  /** The text with the phrase taken out (or left in, when the words say more than the part does). */
  s: string;
  /** null when only the day is known ("before I leave") or it's minutes from now. */
  part: DayPart | null;
  /** Minutes from now ("in a bit"). */
  inMinutes: number | null;
  /** today = must be today, even if that part has gone; next = the next time it comes round. */
  day: 'today' | 'next' | 'leaving';
}

// "end of day report", "before bed routine", "after school club": a name for something, not a time.
const NOT_A_NAME =
  "(?!['’]s\\b|\\s+(?:report|reports|summary|update|review|meeting|meetings|standup|email|notes|checklist|routine|routines|ritual|story|stories|snack|snacks|club|clubs|drinks|mints|speech|sale|party|shift|run|yoga|menu|prep|care|pick\\s?up|activities)\\b)";
// "after lunch with Sam": his lunch, not a time of day.
const NOT_A_PLAN = '(?!\\s+(?:with|at|for|in)\\b)';
const SHOP = /\b(shop|shops|store|supermarket|bank|post office|chemist|pharmacy|library|gym|school|surgery|garage|office|tip)\b/i;
const N: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, 'a couple of': 2, 'couple of': 2, 'a couple': 2, couple: 2, 'a few': 3, few: 3, 'half an': 0.5 };
const COUNT = '(\\d{1,3}|(?:a\\s+)?couple(?:\\s+of)?|(?:a\\s+)?few|half an|an?|one|two|three|four|five|six)';
export const countOf = (w: string): number => N[w.toLowerCase().replace(/\s+/g, ' ')] ?? +w;

interface VagueRule {
  re: RegExp;
  part?: DayPart | ((m: RegExpExecArray) => DayPart);
  inMinutes?: (m: RegExpExecArray) => number;
  day?: Vague['day'];
  /** Leave the words in the title: "take tablets after lunch" says more than 13:30 does. */
  keep?: boolean;
  only?: (s: string) => boolean;
}

const re = (body: string) => new RegExp(`\\s(?:${body})`, 'i');
const ME = "(?:i|we)(?:['’]?(?:m|re|ve)|\\s+(?:am|are|have))?\\s+(?:finally\\s+|actually\\s+)?";
const SLEEP = 'go(?:ing)?\\s+(?:back\\s+)?(?:to\\s+)?(?:sleep|bed)|head(?:ing)?\\s+(?:off\\s+)?to\\s+bed|sleep(?:ing)?|(?:fall(?:ing)?|fell)\\s+asleep|get(?:ting)?\\s+(?:in|into|in\\s+to)\\s+bed|turn(?:ing)?\\s+in|nod(?:ding)?\\s+off|crash|hit(?:ting)?\\s+the\\s+(?:hay|sack)|call(?:ing)?\\s+it\\s+a\\s+(?:night|day)|in\\s+bed|asleep';
const MEAL = '(breakfast|lunch|dinner|tea|supper)(?:\\s?time)?';

const RULES: VagueRule[] = [
  // ---- bed ----
  { re: re(`(?:(?:just|right|shortly|some\\s?time|any\\s?time)\\s+)?(?:before|by\\s+the\\s+time|when|until|as)\\s+${ME}(?:${SLEEP})\\b`), part: 'before_bed', day: 'today' },
  { re: re(`(?:(?:just|right|shortly|some\\s?time|any\\s?time)\\s+)?before\\s+(?:${SLEEP}|(?:my\\s+)?bed(?:\\s?time)?|lights\\s+out)\\b${NOT_A_NAME}`), part: 'before_bed', day: 'today' },
  { re: re(`(?:at|by)\\s+(?:my\\s+)?bed\\s?time\\b${NOT_A_NAME}`), part: 'before_bed', day: 'today' },
  { re: re(`(?:before|by\\s+the\\s+time)\\s+(?:the|to)\\s?night(?:['’]s|\\s+is)?\\s+(?:over|out|ends|done)\\b`), part: 'before_bed', day: 'today' },
  { re: re('(?:late|later(?:\\s+on)?)\\s+tonight\\b|overnight(?=\\s*$)'), part: 'before_bed', day: 'today' },
  // ---- end of the working day ----
  { re: re(`(?:(?:by|before|at)\\s+)?(?:the\\s+)?(?:eod|cob|close\\s+of\\s+(?:business|play)|end\\s+of\\s+(?:business|play|(?:the\\s+|my\\s+)?work(?:ing)?\\s?day))\\b${NOT_A_NAME}`), part: 'end_of_work', day: 'today' },
  { re: re(`before\\s+${ME}(?:finish(?:ing)?|leave|leaving|clock(?:ing)?\\s+(?:off|out)\\s+(?:from\\s+)?)\\s*work\\b|before\\s+${ME}clock(?:ing)?\\s+(?:off|out)\\b`), part: 'end_of_work', day: 'today' },
  // ---- end of the day ----
  { re: re(`(?:(?:by|before|at|until|till)\\s+)?(?:the\\s+)?(?:very\\s+)?end\\s+of\\s+(?:the\\s+|my\\s+)?day\\b${NOT_A_NAME}`), part: 'end_of_day', day: 'today' },
  { re: re(`(?:before|by\\s+the\\s+time)\\s+(?:(?:the|my)\\s+day|today)(?:['’]s|\\s+is)?\\s+(?:over|out|up|done|through|ends|finishes|finished)\\b`), part: 'end_of_day', day: 'today' },
  // "before tomorrow" is today's job. "before tomorrow at 3pm" and "before tomorrow's meeting" aren't.
  { re: re(`before\\s+tomorrow\\b(?!['’]|\\s+(?:at|morning|afternoon|evening|night|noon|lunch|\\d))`), part: 'end_of_day', day: 'today' },
  // ---- in a while ----
  { re: re('in\\s+a\\s+(?:little\\s+)?(?:bit|while)\\b|shortly(?=\\s*$)'), inMinutes: () => 60 },
  { re: re('(?:with)?in\\s+(?:the|an)\\s+(?:next\\s+)?hour\\b'), inMinutes: () => 60, only: (s) => !/\sin\s+an\s+hour\b/i.test(s) },
  { re: re(`(?:within|in)\\s+(?:the\\s+next\\s+)?${COUNT}\\s+(hours?|hrs?|minutes?|mins?)\\b`), inMinutes: (m) => countOf(m[1]) * (/^h/i.test(m[2]) ? 60 : 1), only: (s) => /\s(?:within|in\s+the\s+next|in\s+(?:a\s+)?(?:few|couple))\b/i.test(s) },
  // ---- round meals, work, school and home ----
  { re: re(`(before|by|after|straight\\s+after|right\\s+after)\\s+${MEAL}\\b${NOT_A_NAME}${NOT_A_PLAN}`), day: 'next', keep: true, part: (m) => {
      const after = /after/i.test(m[1]);
      const meal = m[2].toLowerCase();
      if (meal === 'breakfast') return 'morning';
      if (meal === 'lunch') return after ? 'afternoon' : 'lunch';
      return after ? 'tonight' : 'evening';
    } },
  { re: re('at\\s+(?:tea|dinner|supper)\\s?time\\b'), part: 'evening', day: 'next' },
  { re: re(`before\\s+(?:work|${ME}(?:go|get|head)\\s+to\\s+work|${ME}start\\s+work)\\b${NOT_A_NAME}`), part: 'morning', day: 'next', keep: true },
  { re: re(`before\\s+(?:school|the\\s+school\\s+run)\\b${NOT_A_NAME}`), part: 'morning', day: 'next', keep: true },
  { re: re(`after\\s+(?:school|the\\s+school\\s+run)\\b${NOT_A_NAME}`), part: 'afternoon', day: 'next', keep: true },
  { re: re(`(?:when|once|after|as\\s+soon\\s+as)\\s+${ME}(?:wake\\s+up|woken\\s+up|get\\s+up|awake|up)(?=\\s*$|[,.]|\\s+(?:tomorrow|today|on)\\b)`), part: 'morning', day: 'next', keep: true },
  { re: re(`(?:when|once|after|as\\s+soon\\s+as)\\s+${ME}(?:(?:get|got|come|arrive|reach)\\s+(?:back\\s+)?(?:home|in|back)|home|back(?:\\s+home)?)(?=\\s*$|[,.]|\\s+(?:today|tonight|tomorrow|from|on)\\b)|on\\s+(?:the|my)\\s+way\\s+(?:back\\s+)?home\\b`), part: 'evening', day: 'today', keep: true },
  // ---- the day is clear, the time isn't ----
  { re: re(`before\\s+${ME}(?:leave|leaving|go(?:ing)?\\s+out|head(?:ing)?\\s+(?:out|off)|set(?:ting)?\\s+off)(?:\\s+the\\s+(?:house|flat))?(?=\\s*$|[,.]|\\s+(?:today|tomorrow|on|in\\s+the\\s+morning)\\b)|on\\s+(?:the|my)\\s+way\\s+out(?=\\s*$|[,.])`), day: 'leaving', keep: true },
  { re: re('before\\s+(?:it|they|the\\s+\\S+(?:\\s+office)?)\\s+(?:closes?|shuts?)\\b'), day: 'today', keep: true, only: (s) => SHOP.test(s) },
];

/** The first vague time in `s` (which has a space at each end), or null. */
export function readVague(s: string): Vague | null {
  for (const r of RULES) {
    const m = r.re.exec(s);
    if (!m || (r.only && !r.only(s))) continue;
    // At the start ("before bed, take tablets") the comma goes too.
    const rest = s.slice(m.index + m[0].length);
    return {
      s: r.keep ? s : `${s.slice(0, m.index)} ${s.slice(0, m.index).trim() ? rest : rest.replace(/^\s*,/, '')}`,
      part: typeof r.part === 'function' ? r.part(m) : (r.part ?? null),
      inMinutes: r.inMinutes ? r.inMinutes(m) : null,
      day: r.day ?? 'today',
    };
  }
  return null;
}

/** True when a vague deadline ends the text: "call Dave about the invoice before I sleep". */
export function endsWithDeadline(s: string): boolean {
  const v = readVague(` ${s.trim()} `);
  return !!v && isDeadlinePart(v.part) && s.trim().startsWith(v.s.trim());
}

const DAY = '(?:today|tonight|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)';

/** Rewrites that make the rest of the parser's job easier. Expects a space at each end. */
export function tidyVague(s: string): string {
  return (
    s
      .replace(/\bb4(?=\s+(?:i|we|the|bed|sleep|lunch|dinner|tea|work|end|tomorrow|midnight|\d)\b)/gi, 'before')
      // "by the end of Friday" → "by the end of the day Friday"
      .replace(new RegExp(`\\bend\\s+of\\s+(${DAY})\\b(?!['’])`, 'gi'), 'end of the day $1')
      // "at some point today", "sometime on Friday", "later today": any time that day
      .replace(new RegExp(`\\s(?:at\\s+some\\s+(?:point|stage|time)|some\\s?time|any\\s?time|whenever)\\s+(?:on\\s+|during\\s+)?(?=${DAY}\\b)`, 'gi'), ' \u0002 ')
      .replace(/\s(?:at\s+some\s+(?:point|stage|time)|some\s?time|any\s?time|whenever)\s+(?=(?:this\s+(?:morning|afternoon|evening|weekend)|before|by)\b)/gi, ' ')
      .replace(new RegExp(`\\s(${DAY})\\s+(?:at\\s+some\\s+(?:point|stage|time)|some\\s?time|any\\s?time|later(?:\\s+on)?)(?=\\s*$|\\s*[,.]|\\s+(?:about|and|for|with)\\b)`, 'gi'), ' $1 \u0002 ')
      .replace(/\slater(?:\s+on)?\s+(?=today\b)/gi, ' \u0002 ')
      .replace(/\s(?:(?:at\s+some\s+point|some\s?time)\s+)?(?:during|within|throughout|(?:over|in)\s+the\s+course\s+of)\s+(?:the|this|my)\s+day(?=\s*$|\s*[,.]|\s+(?:today|tomorrow|on|and|about|for|with|mon|tues|wednes|thurs|fri|satur|sun))/gi, ' \u0002 ')
      // "do the washing later (on)" is today. "read later", "2 days later" and "see you later" aren't.
      .replace(/(\S+)\s+later(?:\s+on)?(?=\s*[.!]?\s*$)/i, (all, w: string) => (/^(?:for|until|till|you|ya|or|read|watch|it|days?|weeks?|months?|years?|hours?|minutes?)$/i.test(w) ? all : `${w} \u0002`))
  );
}
/** Left by tidyVague where the words meant "any time that day" (today, unless another day is given). */
export const TODAY_MARK = '\u0002';
