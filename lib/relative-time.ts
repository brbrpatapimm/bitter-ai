import { useSyncExternalStore } from "react";
import { capitalize, formatDate, formatTime } from "@/lib/date-utils";

// Wingo UI Pro · https://wingo-ui.com/legal/license

// timestamps for feeds, comments, timelines and file lists: "5 min ago", "Yesterday", "4:40 PM", day groups.
// everything takes `now` explicitly, so the server and the hydration render print the same text: get it from
// useNow(), which is null until the page is hydrated, and render a date (never "5 min ago") while it is null.

export type TimeInput = Date | string | number;

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

// a timestamp in ms, or null for missing / unparseable values
export function toTime(value: TimeInput | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const time = value instanceof Date ? value.getTime() : typeof value === "number" ? value : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

// local midnight of the day the time falls on
export function startOfDayTime(time: number): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

// calendar days from now to time: 0 today, -1 yesterday, 1 tomorrow (dst safe)
export function dayDiff(time: number, now: number): number {
  return Math.round((startOfDayTime(time) - startOfDayTime(now)) / DAY);
}

// node's icu and browsers disagree on thin / narrow no-break spaces, which breaks hydration
const tidy = (text: string) => text.replace(/[\u00a0\u2009\u202f]/g, " ");

const formatters = new Map<string, Intl.RelativeTimeFormat>();
function rtf(locale: string | undefined, numeric: "auto" | "always", style: RelativeTimeStyle) {
  const key = `${locale ?? ""}|${numeric}|${style}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(locale, { numeric, style });
    formatters.set(key, formatter);
  }
  return formatter;
}

export type RelativeTimeStyle = "long" | "short" | "narrow";

export type RelativeTimeOptions = {
  // the reference time in ms, from useNow()
  now: number;
  locale?: string;
  // "5 minutes ago" (long) / "5 min. ago" (short) / narrow
  style?: RelativeTimeStyle;
  // older than this many days (either direction) prints the date instead
  maxDays?: number;
  // options for that date, default dd.MM.yyyy in the locale's order
  dateOptions?: Intl.DateTimeFormatOptions;
};

// "now", "5 min. ago", "3 hr. ago", "yesterday", "3 days ago", "2 wk. ago", then the date. future times read "in 5 min."
export function formatRelativeTime(value: TimeInput, { now, locale, style = "short", maxDays = 28, dateOptions }: RelativeTimeOptions): string {
  const time = toTime(value);
  if (time === null) return "";
  const seconds = (time - now) / 1000;
  const abs = Math.abs(seconds);
  const sign = seconds < 0 ? -1 : 1;
  if (abs < 45) return tidy(rtf(locale, "auto", style).format(0, "second"));
  if (abs < 3600) return tidy(rtf(locale, "always", style).format(sign * Math.max(1, Math.round(abs / 60)), "minute"));
  const days = Math.abs(dayDiff(time, now));
  if (abs < DAY / 1000 && days === 0) return tidy(rtf(locale, "always", style).format(sign * Math.round(abs / 3600), "hour"));
  if (days > maxDays) return tidy(formatDate(new Date(time), locale, dateOptions));
  if (days < 7) return tidy(rtf(locale, "auto", style).format(sign * Math.max(1, days), "day"));
  return tidy(rtf(locale, "always", style).format(sign * Math.floor(days / 7), "week"));
}

// "4:40 PM" (en-US) / "16:40" (en-GB)
export function formatClock(value: TimeInput, locale?: string): string {
  const time = toTime(value);
  if (time === null) return "";
  const date = new Date(time);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return tidy(formatTime(`${hh}:${mm}`, locale));
}

// the heading of a day group: "Today", "Yesterday", "Tomorrow", a weekday this week ("Monday"), then the date.
// with now null (server, hydration) it is always the date
export function formatDayGroupLabel(value: TimeInput, now: number | null, locale?: string, dateOptions?: Intl.DateTimeFormatOptions): string {
  const time = toTime(value);
  if (time === null) return "";
  const date = new Date(time);
  if (now === null) return tidy(formatDate(date, locale, dateOptions));
  const diff = dayDiff(time, now);
  if (diff >= -1 && diff <= 1) return capitalize(tidy(rtf(locale, "auto", "long").format(diff, "day")), locale);
  if (diff < -1 && diff > -7) return capitalize(date.toLocaleDateString(locale, { weekday: "long" }), locale);
  return tidy(formatDate(date, locale, dateOptions));
}

export type TimestampFormat = "relative" | "time" | "date" | "datetime";

export type TimestampOptions = {
  // null while hydrating: "relative" falls back to the date and time
  now: number | null;
  locale?: string;
  format?: TimestampFormat;
  style?: RelativeTimeStyle;
  maxDays?: number;
};

// one call for every row timestamp in the library
export function formatTimestamp(value: TimeInput, { now, locale, format = "relative", style, maxDays }: TimestampOptions): string {
  const time = toTime(value);
  if (time === null) return "";
  if (format === "time") return formatClock(time, locale);
  if (format === "date") return tidy(formatDate(new Date(time), locale));
  if (format === "relative" && now !== null) return formatRelativeTime(time, { now, locale, style, maxDays });
  return `${tidy(formatDate(new Date(time), locale))}, ${formatClock(time, locale)}`;
}

// the full date and time for a title / tooltip / <time dateTime>: "joi, 24 septembrie 2026, 16:40"
export function formatFullTimestamp(value: TimeInput, locale?: string): string {
  const time = toTime(value);
  if (time === null) return "";
  return tidy(
    capitalize(
      new Date(time).toLocaleString(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }),
      locale,
    ),
  );
}

// "2026-09-24T16:40:00.000Z" for <time dateTime>
export function toDateTimeAttr(value: TimeInput): string | undefined {
  const time = toTime(value);
  return time === null ? undefined : new Date(time).toISOString();
}

export type DayGroup<T> = {
  // "2026-09-24" (local), or "undated"
  key: string;
  // local midnight of the day, null for the undated group
  date: Date | null;
  // "Today", "Yesterday", "Monday", "9/12/2026"
  label: string;
  items: T[];
};

export type GroupByDayOptions = {
  now: number | null;
  locale?: string;
  // "desc" newest first (feeds), "asc" oldest first (order tracking, chat), "none" keeps the input order
  order?: "desc" | "asc" | "none";
  // heading of items without a valid time; they always come last
  undatedLabel?: string;
  dateOptions?: Intl.DateTimeFormatOptions;
};

// splits items into consecutive day groups with a heading each
export function groupByDay<T>(items: readonly T[], getTime: (item: T) => TimeInput | null | undefined, options: GroupByDayOptions): DayGroup<T>[] {
  const { now, locale, order = "desc", undatedLabel = "Earlier", dateOptions } = options;
  const rows = items.map((item, index) => ({ item, index, time: toTime(getTime(item)) }));
  if (order !== "none") {
    const dir = order === "desc" ? -1 : 1;
    rows.sort((a, b) => {
      if (a.time === null || b.time === null) return a.time === b.time ? a.index - b.index : a.time === null ? 1 : -1;
      return (a.time - b.time) * dir || a.index - b.index;
    });
  }
  const groups: DayGroup<T>[] = [];
  const byKey = new Map<string, DayGroup<T>>();
  for (const { item, time } of rows) {
    const day = time === null ? null : startOfDayTime(time);
    const key = day === null ? "undated" : isoDay(day);
    let group = byKey.get(key);
    if (!group) {
      group = {
        key,
        date: day === null ? null : new Date(day),
        label: day === null ? undatedLabel : formatDayGroupLabel(day, now, locale, dateOptions),
        items: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  // undated last even when the input order put it elsewhere
  const undated = byKey.get("undated");
  if (undated && groups[groups.length - 1] !== undated) {
    groups.splice(groups.indexOf(undated), 1);
    groups.push(undated);
  }
  return groups;
}

function isoDay(time: number) {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// ---------- useNow ----------

const subscribers = new Map<number, (onChange: () => void) => () => void>();

function subscribeEvery(interval: number) {
  let subscribe = subscribers.get(interval);
  if (!subscribe) {
    subscribe = (onChange) => {
      const id = window.setInterval(onChange, Math.min(interval, 60_000));
      // a tab that wakes up shows fresh times at once
      document.addEventListener("visibilitychange", onChange);
      return () => {
        window.clearInterval(id);
        document.removeEventListener("visibilitychange", onChange);
      };
    };
    subscribers.set(interval, subscribe);
  }
  return subscribe;
}

// the current time rounded down to `interval` ms (default one minute), re-rendering when it ticks over.
// null on the server and during hydration, so relative labels never mismatch; the real time arrives right after
export function useNow(interval: number = MINUTE): number | null {
  const step = Math.max(1000, interval);
  return useSyncExternalStore<number | null>(
    subscribeEvery(step),
    () => Math.floor(Date.now() / step) * step,
    () => null,
  );
}
