import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  endOfMonth,
  endOfQuarter,
  endOfWeek,
  endOfYear,
  isValid,
  startOfDay,
  startOfMonth,
  startOfQuarter,
  startOfWeek,
  startOfYear,
  subMonths,
  subQuarters,
  subYears,
} from "date-fns";

// Wingo UI Pro · https://wingo-ui.com/legal/license

// dates for pickers and calendars: which day a week starts on in a locale, localized month and weekday names,
// parsing what people type ("9/23/2026", "23.09.2026", "tomorrow") in the locale's field order, day matchers for disabled
// dates, month grids, preset ranges and "HH:mm" time strings. arithmetic comes from date-fns, names from Intl, so
// no locale data is bundled. every Date here is a local calendar date (midnight local time), never UTC

// 0 = Sunday ... 6 = Saturday, like Date#getDay and date-fns
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type DateRange = { from: Date | null; to: Date | null };

// what a calendar can disable or mark: one day, a list, an inclusive span, open-ended spans, weekdays, or a test
export type DateMatcher =
  | Date
  | readonly Date[]
  | { from: Date; to: Date }
  | { before: Date }
  | { after: Date }
  | { dayOfWeek: readonly number[] }
  | ((date: Date) => boolean);

type WeekInfo = { firstDay: number; weekend: number[] };

// CLDR regions whose week starts on Sunday / Saturday / Friday; everything else starts on Monday
const SUNDAY = new Set(
  "AG AS BD BR BS BT BW BZ CA CN CO DM DO ET GT GU HK HN ID IL IN JM JP KE KH KR LA MH MM MO MT MX MZ NI NP PA PE PH PK PR PT PY SA SG SV TH TT TW UM US VE VI WS YE ZA ZW".split(
    " ",
  ),
);
const SATURDAY = new Set("AE AF BH DJ DZ EG IQ IR JO KW LY OM QA SD SY".split(" "));
const FRIDAY_WEEKEND = new Set("AE BH DZ EG IQ JO KW LY OM QA SA SD SY YE".split(" "));

function region(locale?: string) {
  try {
    const loc = new Intl.Locale(locale ?? new Intl.DateTimeFormat().resolvedOptions().locale);
    return loc.region ?? loc.maximize().region ?? "US";
  } catch {
    return "US";
  }
}

function weekInfo(locale?: string): WeekInfo {
  try {
    const loc = new Intl.Locale(locale ?? new Intl.DateTimeFormat().resolvedOptions().locale) as Intl.Locale & {
      getWeekInfo?: () => WeekInfo;
      weekInfo?: WeekInfo;
    };
    const info = loc.getWeekInfo?.() ?? loc.weekInfo;
    if (info?.firstDay) return info;
  } catch {
    // unknown locale: fall through to the table
  }
  const code = region(locale);
  return {
    firstDay: SUNDAY.has(code) ? 7 : SATURDAY.has(code) ? 6 : 1,
    weekend: FRIDAY_WEEKEND.has(code) ? [5, 6] : [6, 7],
  };
}

// the first day of the week in a locale: ro-RO and en-GB 1 (Monday), en-US 0 (Sunday), ar-EG 6 (Saturday).
// Intl's week info where the browser has it, the CLDR table where it does not (Firefox)
export function getWeekStartsOn(locale?: string): Weekday {
  return (weekInfo(locale).firstDay % 7) as Weekday;
}

// weekend days as Date#getDay numbers: [6, 0] in most of the world, [5, 6] in much of the Middle East
export function getWeekendDays(locale?: string): Weekday[] {
  return weekInfo(locale).weekend.map((day) => (day % 7) as Weekday);
}

// "h23" (14:30) or "h12" (2:30 PM) for a locale
export function getHourCycle(locale?: string): "h12" | "h23" {
  const cycle = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
  }).resolvedOptions().hourCycle;
  return cycle === "h11" || cycle === "h12" ? "h12" : "h23";
}

// "septembrie" -> "Septembrie", locale-aware (Turkish i, Dutch ij are the locale's business)
export function capitalize(text: string, locale?: string): string {
  if (!text) return text;
  const first = String.fromCodePoint(text.codePointAt(0)!);
  return first.toLocaleUpperCase(locale) + text.slice(first.length);
}

// node and browsers ship different ICU data: node puts thin spaces around a range dash where chrome puts plain
// ones, and newer ICU writes "2:30\u202fPM". formatted text is rendered on the server and hydrated in the browser,
// so every formatter here swaps thin and narrow spaces for plain ones and both sides print the same string
function tidy(text: string) {
  return text.replace(/[\u2009\u202f]/g, " ");
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dtf(locale: string | undefined, options: Intl.DateTimeFormatOptions) {
  const key = `${locale ?? ""}|${JSON.stringify(options)}`;
  let formatter = dateFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    dateFormatters.set(key, formatter);
  }
  return formatter;
}

// January first, capitalized: ro ["Ianuarie", ..., "Decembrie"], short ["Ian.", ...]
export function getMonthNames(locale?: string, format: "long" | "short" | "narrow" = "long"): string[] {
  const formatter = dtf(locale, { month: format });
  return Array.from({ length: 12 }, (_, month) => capitalize(formatter.format(new Date(2026, month, 1)), locale));
}

// weekday names in display order, starting at weekStartsOn. "min" is two letters without a trailing dot, the
// calendar header look: en ["Mo", "Tu", "We", ...], de ["Mo", "Di", "Mi", ...]; "narrow" can repeat
// letters (en "T", "T" for Tuesday and Thursday), so prefer min for headers and long for aria labels
export function getWeekdayNames(
  locale?: string,
  weekStartsOn: Weekday = getWeekStartsOn(locale),
  format: "long" | "short" | "min" | "narrow" = "min",
): string[] {
  const formatter = dtf(locale, {
    weekday: format === "min" ? "short" : format,
  });
  // 2026-09-06 is a Sunday
  return Array.from({ length: 7 }, (_, i) => {
    const name = tidy(formatter.format(new Date(2026, 8, 6 + ((weekStartsOn + i) % 7))));
    return capitalize(format === "min" ? name.replace(/\.$/, "").slice(0, 2) : name, locale);
  });
}

// the calendar caption: "Septembrie 2026", "September 2026"
export function formatMonthYear(date: Date, locale?: string): string {
  return capitalize(tidy(dtf(locale, { month: "long", year: "numeric" }).format(date)), locale);
}

export type DatePart = "day" | "month" | "year";

export type DateOrder = {
  // the order of the numeric fields: ro-RO day month year, en-US month day year, sv-SE year month day
  order: DatePart[];
  // the numeric separator: "." / "/" / "-"
  separator: string;
  // a date-fns style pattern: "dd.MM.yyyy", "MM/dd/yyyy", "yyyy-MM-dd"
  pattern: string;
};

// how a locale writes a numeric date
export function getDateOrder(locale?: string): DateOrder {
  const parts = dtf(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(new Date(2026, 8, 23));
  const order = parts.filter((p) => p.type === "day" || p.type === "month" || p.type === "year").map((p) => p.type as DatePart);
  const separator = parts.find((p) => p.type === "literal")?.value.trim() || "/";
  const token = { day: "dd", month: "MM", year: "yyyy" };
  return {
    order,
    separator,
    pattern: order.map((part) => token[part]).join(separator),
  };
}

// a date in the locale: numeric "23.09.2026" by default, or any Intl options ({ dateStyle: "medium" } gives
// "23 sept. 2026"). "" for null or an invalid date
export function formatDate(date: Date | null | undefined, locale?: string, options?: Intl.DateTimeFormatOptions): string {
  if (!date || !isValid(date)) return "";
  return tidy(dtf(locale, options ?? { day: "2-digit", month: "2-digit", year: "numeric" }).format(date));
}

// "1–30 sept. 2026" (Intl collapses the shared parts); "1 sept. 2026 –" while only the start is picked
export function formatDateRange(range: DateRange | null | undefined, locale?: string, options?: Intl.DateTimeFormatOptions): string {
  const opts = options ?? { day: "numeric", month: "short", year: "numeric" };
  const from = range?.from && isValid(range.from) ? range.from : null;
  const to = range?.to && isValid(range.to) ? range.to : null;
  if (!from) return "";
  if (!to) return `${formatDate(from, locale, opts)} –`;
  const [start, end] = from <= to ? [from, to] : [to, from];
  const formatter = dtf(locale, opts) as Intl.DateTimeFormat & {
    formatRange?: (a: Date, b: Date) => string;
  };
  return tidy(formatter.formatRange ? formatter.formatRange(start, end) : `${formatter.format(start)} – ${formatter.format(end)}`);
}

// the spoken form for a day button: "miercuri, 23 septembrie 2026"
export function formatDayLabel(date: Date, locale?: string): string {
  return tidy(
    dtf(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(date),
  );
}

// inserts the locale's separator while someone types digits into a date field: "2309" -> "23.09.", "23092026" ->
// "23.09.2026". text that already has separators or letters ("tomorrow") passes through untouched
export function autoFormatDateInput(text: string, locale?: string): string {
  if (!/^\d+$/.test(text)) return text;
  const { order, separator } = getDateOrder(locale);
  const sizes = order.map((part) => (part === "year" ? 4 : 2));
  let out = "";
  let rest = text;
  for (let i = 0; i < order.length && rest; i++) {
    const chunk = rest.slice(0, sizes[i]);
    rest = rest.slice(sizes[i]);
    out += chunk;
    if (chunk.length === sizes[i] && i < order.length - 1) out += separator;
  }
  return out;
}

export type DateKeywords = Partial<Record<"today" | "tomorrow" | "yesterday", readonly string[]>>;

export type ParseDateOptions = {
  locale?: string;
  // "today" for keywords, relative offsets and a missing year. default: now
  reference?: Date;
  // words that mean a day, matched without case or diacritics. default English: today, tomorrow, yesterday.
  // Romanian: { today: ["azi", "astazi"], tomorrow: ["maine"], yesterday: ["ieri"] }
  keywords?: DateKeywords;
};

const DEFAULT_KEYWORDS: Required<DateKeywords> = {
  today: ["today"],
  tomorrow: ["tomorrow"],
  yesterday: ["yesterday"],
};

function fold(text: string) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function build(year: number, month: number, day: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  // 31.02 rolls over to March in the Date constructor; reject it instead
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

// a typed date, or null. accepts the locale's field order with any of . / - or spaces as separators, 1 or 2 digit
// day and month, a 2 digit year (the century that puts it nearest to the reference) or none (the reference year),
// ISO "2026-09-23" in any locale, keywords, and "+3" / "-2" for days from today
export function parseDate(text: string, options: ParseDateOptions = {}): Date | null {
  const { locale, reference = new Date(), keywords } = options;
  const source = fold(text);
  if (!source) return null;
  const today = startOfDay(reference);

  const words = { ...DEFAULT_KEYWORDS, ...keywords };
  for (const [key, offset] of [
    ["today", 0],
    ["tomorrow", 1],
    ["yesterday", -1],
  ] as const) {
    if (words[key]?.some((word) => fold(word) === source)) return addDays(today, offset);
  }
  const relative = /^([+-])\s*(\d{1,4})$/.exec(source);
  if (relative) return addDays(today, (relative[1] === "-" ? -1 : 1) * Number(relative[2]));

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(source);
  if (iso) return build(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const numbers = source.split(/[.\/\-\s]+/).filter(Boolean);
  if (!numbers.every((n) => /^\d+$/.test(n)) || numbers.length < 2 || numbers.length > 3) return null;
  const { order } = getDateOrder(locale);
  const parts: Partial<Record<DatePart, number>> = {};
  const fields = numbers.length === 2 ? order.filter((p) => p !== "year") : order;
  fields.forEach((part, i) => (parts[part] = Number(numbers[i])));
  let year = parts.year ?? today.getFullYear();
  if (parts.year !== undefined && numbers[fields.indexOf("year")].length <= 2) {
    const century = Math.floor(today.getFullYear() / 100) * 100;
    const candidates = [century - 100 + year, century + year, century + 100 + year];
    year = candidates.reduce((best, c) => (Math.abs(c - today.getFullYear()) < Math.abs(best - today.getFullYear()) ? c : best));
  }
  return build(year, parts.month ?? 0, parts.day ?? 0);
}

const pad = (n: number, size = 2) => String(n).padStart(size, "0");

// "2026-09-23" in local time (never toISOString, which shifts to UTC and can land on the previous day)
export function toISODate(date: Date | null | undefined): string {
  if (!date || !isValid(date)) return "";
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// "2026-09-23T14:30" in local time, for date-time hidden inputs
export function toISODateTime(date: Date | null | undefined): string {
  if (!date || !isValid(date)) return "";
  return `${toISODate(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// "2026-09-23" or "2026-09-23T14:30" back to a local Date; null when it is not one
export function fromISODate(text: string | null | undefined): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(text ?? "");
  if (!match) return null;
  const date = build(Number(match[1]), Number(match[2]), Number(match[3]));
  if (date && match[4]) date.setHours(Number(match[4]), Number(match[5]));
  return date;
}

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function matchOne(date: Date, matcher: DateMatcher): boolean {
  if (typeof matcher === "function") return matcher(date);
  if (matcher instanceof Date) return sameDay(date, matcher);
  if (Array.isArray(matcher)) return matcher.some((d) => sameDay(date, d));
  const day = startOfDay(date);
  if ("from" in matcher) {
    const [a, b] = matcher.from <= matcher.to ? [matcher.from, matcher.to] : [matcher.to, matcher.from];
    return day >= startOfDay(a) && day <= startOfDay(b);
  }
  if ("before" in matcher) return day < startOfDay(matcher.before);
  if ("after" in matcher) return day > startOfDay(matcher.after);
  if ("dayOfWeek" in matcher) return matcher.dayOfWeek.includes(date.getDay());
  return false;
}

// true when any matcher matches the day
export function matchesDate(date: Date, matcher: DateMatcher | readonly DateMatcher[] | null | undefined): boolean {
  if (!matcher) return false;
  const list: readonly DateMatcher[] =
    Array.isArray(matcher) && !matcher.every((m) => m instanceof Date) ? (matcher as readonly DateMatcher[]) : [matcher as DateMatcher];
  return list.some((m) => matchOne(date, m));
}

export type DateConstraints = {
  min?: Date | null;
  max?: Date | null;
  disabled?: DateMatcher | readonly DateMatcher[];
};

// outside min / max (by calendar day) or matched by disabled
export function isDateUnavailable(date: Date, { min, max, disabled }: DateConstraints = {}): boolean {
  const day = startOfDay(date);
  if (min && day < startOfDay(min)) return true;
  if (max && day > startOfDay(max)) return true;
  return matchesDate(date, disabled);
}

// the weeks of a month grid, each 7 days from weekStartsOn, including the days of the neighbour months that fill
// the first and last week. fixedWeeks always returns 6 weeks so the grid never changes height between months
export function getMonthWeeks(month: Date, weekStartsOn: Weekday = 1, fixedWeeks = false): Date[][] {
  const first = startOfWeek(startOfMonth(month), { weekStartsOn });
  const last = endOfWeek(endOfMonth(month), { weekStartsOn });
  const count = fixedWeeks ? 6 : Math.round((differenceInCalendarDays(last, first) + 1) / 7);
  return Array.from({ length: count }, (_, w) => Array.from({ length: 7 }, (_, d) => addDays(first, w * 7 + d)));
}

// from <= to (swapped when picked backwards); nulls stay
export function normalizeRange(range: DateRange): DateRange {
  const { from, to } = range;
  if (from && to && from > to) return { from: to, to: from };
  return { from, to };
}

// true when the day is inside the range, ends included
export function isInRange(date: Date, range: DateRange | null | undefined): boolean {
  if (!range?.from) return false;
  const { from, to } = normalizeRange({
    from: range.from,
    to: range.to ?? range.from,
  });
  const day = startOfDay(date);
  return day >= startOfDay(from!) && day <= startOfDay(to!);
}

// days in a range, ends included (a hotel stay of 3 nights is 4 days); 0 while incomplete
export function countDays(range: DateRange | null | undefined): number {
  if (!range?.from || !range.to) return 0;
  return Math.abs(differenceInCalendarDays(range.to, range.from)) + 1;
}

export type DatePresetKey = "today" | "tomorrow" | "yesterday" | "nextWeek" | "nextMonth";

// single-day presets from a reference day: nextWeek is the same weekday a week later, nextMonth a month later
export function getDatePresets(reference: Date = new Date()): Record<DatePresetKey, Date> {
  const today = startOfDay(reference);
  return {
    today,
    tomorrow: addDays(today, 1),
    yesterday: addDays(today, -1),
    nextWeek: addDays(today, 7),
    nextMonth: addMonths(today, 1),
  };
}

export type RangePresetKey =
  | "today"
  | "yesterday"
  | "last7Days"
  | "last30Days"
  | "last90Days"
  | "thisWeek"
  | "lastWeek"
  | "thisMonth"
  | "lastMonth"
  | "thisQuarter"
  | "lastQuarter"
  | "thisYear"
  | "lastYear"
  | "yearToDate";

// the usual report ranges, ends included. "last 7 days" ends today; "this month" runs to the month's last day
export function getRangePresets(reference: Date = new Date(), weekStartsOn: Weekday = 1): Record<RangePresetKey, { from: Date; to: Date }> {
  const today = startOfDay(reference);
  const lastWeek = addDays(today, -7);
  const lastMonth = subMonths(today, 1);
  const lastQuarter = subQuarters(today, 1);
  const lastYear = subYears(today, 1);
  const day = (d: Date) => startOfDay(d);
  return {
    today: { from: today, to: today },
    yesterday: { from: addDays(today, -1), to: addDays(today, -1) },
    last7Days: { from: addDays(today, -6), to: today },
    last30Days: { from: addDays(today, -29), to: today },
    last90Days: { from: addDays(today, -89), to: today },
    thisWeek: {
      from: startOfWeek(today, { weekStartsOn }),
      to: day(endOfWeek(today, { weekStartsOn })),
    },
    lastWeek: {
      from: startOfWeek(lastWeek, { weekStartsOn }),
      to: day(endOfWeek(lastWeek, { weekStartsOn })),
    },
    thisMonth: { from: startOfMonth(today), to: day(endOfMonth(today)) },
    lastMonth: {
      from: startOfMonth(lastMonth),
      to: day(endOfMonth(lastMonth)),
    },
    thisQuarter: { from: startOfQuarter(today), to: day(endOfQuarter(today)) },
    lastQuarter: {
      from: startOfQuarter(lastQuarter),
      to: day(endOfQuarter(lastQuarter)),
    },
    thisYear: { from: startOfYear(today), to: day(endOfYear(today)) },
    lastYear: { from: startOfYear(lastYear), to: day(endOfYear(lastYear)) },
    yearToDate: { from: startOfYear(today), to: today },
  };
}

// ---------- time of day, as "HH:mm" (or "HH:mm:ss") strings, 24h and locale-free like <input type="time"> ----------

export type ParseTimeOptions = {
  // how to read "2:30" without am / pm: h23 as 02:30, h12 as 02:30 too (am unless "pm" is typed). default h23
  hourCycle?: "h12" | "h23";
  // keep seconds when typed ("14:30:15"); otherwise they are dropped
  seconds?: boolean;
};

// what someone typed as "HH:mm", or null: "14:30", "1430", "14.30", "14h30", "9", "930", "2:30 pm", "2p", "12am",
// "14:30:15" (with seconds). day periods in English and Romanian ("a.m." / "p.m.")
export function parseTime(text: string, options: ParseTimeOptions = {}): string | null {
  const source = fold(text).replace(/\s+/g, "");
  if (!source) return null;
  const period = /(a|p)\.?m?\.?$/.exec(source);
  const body = period ? source.slice(0, period.index) : source;
  let hours: number;
  let minutes = 0;
  let secs = 0;
  const split = body.split(/[:.h]/).filter((p) => p !== "");
  if (split.length > 1) {
    if (!split.every((p) => /^\d{1,2}$/.test(p)) || split.length > 3) return null;
    [hours, minutes, secs = 0] = split.map(Number);
  } else if (/^\d{1,4}$/.test(body)) {
    // "9" -> 9:00, "930" -> 9:30, "1430" -> 14:30
    hours = Number(body.length <= 2 ? body : body.slice(0, body.length - 2));
    minutes = body.length <= 2 ? 0 : Number(body.slice(-2));
  } else return null;
  if (period) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (period[1] === "p" ? 12 : 0);
  }
  if (hours > 23 || minutes > 59 || secs > 59) return null;
  return `${pad(hours)}:${pad(minutes)}${options.seconds && split.length === 3 ? `:${pad(secs)}` : ""}`;
}

// "14:30" in the locale: ro-RO "14:30", en-US "2:30 PM". hourCycle forces 12 or 24 hours
export function formatTime(
  value: string | null | undefined,
  locale?: string,
  options: { hourCycle?: "h12" | "h23"; seconds?: boolean } = {},
): string {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value ?? "");
  if (!match) return "";
  const date = new Date(2026, 0, 1, Number(match[1]), Number(match[2]), Number(match[3] ?? 0));
  return tidy(
    dtf(locale, {
      hour: "numeric",
      minute: "2-digit",
      ...(options.seconds ? { second: "2-digit" } : {}),
      ...(options.hourCycle ? { hourCycle: options.hourCycle } : {}),
      ...(options.hourCycle === "h23" || (!options.hourCycle && getHourCycle(locale) === "h23") ? { hour: "2-digit" } : {}),
    }).format(date),
  );
}

// the locale's am / pm labels: en "AM" / "PM", ro "a.m." / "p.m."
export function getDayPeriodLabels(locale?: string): {
  am: string;
  pm: string;
} {
  const formatter = dtf(locale, { hour: "numeric", hourCycle: "h12" });
  const label = (hour: number) =>
    formatter.formatToParts(new Date(2026, 0, 1, hour)).find((p) => p.type === "dayPeriod")?.value ?? (hour < 12 ? "AM" : "PM");
  return { am: label(9), pm: label(15) };
}

// "14:30" -> 870
export function timeToMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

// 870 -> "14:30", wrapping around midnight
export function minutesToTime(minutes: number): string {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

// the same day at "HH:mm" (a new Date)
export function setTime(date: Date, value: string): Date {
  const minutes = timeToMinutes(value) ?? 0;
  const next = new Date(date);
  next.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return next;
}

// "HH:mm" of a Date
export function getTimeOfDay(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
