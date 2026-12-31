const DAY = 86_400_000;

// Month and weekday names come from the runtime's own locale data rather than a hand-made list.
const LOCALES = ["en", "id", "ms", "es", "pt", "fr", "de", "it", "nl", "tr", "pl", "fil"];
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every prefix of three or more letters that means one month only, so "Aug", "Agu" and "ago" all work. */
const MONTHS = new Map<string, number>();
const WEEKDAYS = new Set<string>();
{
  const unclear = new Set<string>();
  for (const locale of LOCALES) {
    // Formatting with a day gives the form used in dates, which differs in some languages.
    const monthName = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" });
    const dayName = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
    for (let m = 1; m <= 12; m++) {
      const name = fold(monthName.formatToParts(Date.UTC(2026, m - 1, 5)).find((p) => p.type === "month")!.value);
      for (let n = 3; n <= name.length; n++) {
        const key = name.slice(0, n);
        if (MONTHS.has(key) && MONTHS.get(key) !== m) unclear.add(key);
        MONTHS.set(key, m);
      }
    }
    for (let d = 1; d <= 7; d++) {
      const name = fold(dayName.format(Date.UTC(2026, 0, d)));
      for (let n = 2; n <= name.length; n++) WEEKDAYS.add(name.slice(0, n));
    }
  }
  for (const key of unclear) MONTHS.delete(key);
}

const NIGHT = /^(night|overnight|shift|malam|syif|sif|noche|turno|noite|nuit|nacht|notte|gabi|gece)$/;
const MORNING = /^(morning|pagi|manana|madrugada|manha|matin|morgen|mattina|umaga|sabah)$/;
const words = (s: string) => fold(s).match(/\p{L}+/gu) ?? [];
export const mentionsShift = (s: string) => words(s).some((w) => NIGHT.test(w) || MORNING.test(w)) || /[夜晚朝早]|当直|야간/.test(s);

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

export function offsetMs(timezone: string): number {
  if (timezone === "Z") return 0;
  const [h, m] = timezone.slice(1).split(":").map(Number) as [number, number];
  return (timezone[0] === "-" ? -1 : 1) * (h * 60 + m) * 60_000;
}

/** The instant a shift ends: 07:00 hotel time on that morning. */
export const shiftEnd = (morning: string, timezone: string) =>
  Date.parse(`${morning}T07:00:00Z`) - offsetMs(timezone);

export const localTime = (timestamp: string, timezone: string) =>
  new Date(Date.parse(timestamp) + offsetMs(timezone)).toISOString().slice(0, 16);

/**
 * The morning whose handover first includes this instant. Entries logged at or after 07:00
 * belong to the next morning, so daytime entries are not lost between shifts.
 */
export function morningFor(timestamp: string, timezone: string): string {
  const local = localTime(timestamp, timezone);
  const date = local.slice(0, 10);
  return local.slice(11) < "07:00" ? date : addDays(date, 1);
}

const isRealDate = (d: string) => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/** Without a year, use the one that puts the date closest to the requested morning. */
function build(year: number | null, month: number, day: number, near: string): string | null {
  const pad = (n: number) => String(n).padStart(2, "0");
  if (year) {
    const d = `${year}-${pad(month)}-${pad(day)}`;
    return isRealDate(d) ? d : null;
  }
  const y = Number(near.slice(0, 4));
  const options = [y - 1, y, y + 1].map((v) => `${v}-${pad(month)}-${pad(day)}`).filter(isRealDate);
  const gap = (d: string) => Math.abs(Date.parse(d) - Date.parse(near));
  return options.sort((a, b) => gap(a) - gap(b))[0] ?? null;
}

function datesIn(line: string, near: string): { dates: string[]; range: boolean } {
  const text = fold(line);
  const found: { at: number; date: string }[] = [];
  let range = false;
  const scan = (re: RegExp, read: (m: RegExpMatchArray) => string | null) => {
    for (const m of text.matchAll(re)) {
      const date = read(m);
      if (date) found.push({ at: m.index! + m[0].length, date });
    }
  };
  const mon = (s: string) => MONTHS.get(s) ?? 0;
  const yr = (s?: string) => (s ? Number(s) : null);

  scan(/(\d{4})-(\d{2})-(\d{2})/g, (m) => build(+m[1]!, +m[2]!, +m[3]!, near));
  scan(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号號]/g, (m) => build(yr(m[1]), +m[2]!, +m[3]!, near));
  // "27 May", "27th of May 2026", "9 de octubre de 2026", and the range "27-28 May".
  scan(/(?<!\d)(?:(\d{1,2})\s*[-–—/]\s*)?(\d{1,2})(?:st|nd|rd|th|\.|º)?\s+(?:de\s+|of\s+)?(\p{L}{3,})\.?(?:,?\s+(?:de\s+|del\s+)?(\d{4}))?(?!\d)/gu, (m) => {
    const date = mon(m[3]!) ? build(yr(m[4]), mon(m[3]!), +m[2]!, near) : null;
    if (date && m[1]) range = true;
    return date;
  });
  // "May 27" only when nothing else matched: "mar 4 ago" is a Tuesday in Spanish, not 4 March.
  if (!found.length) {
    scan(/(?<!\p{L})(\p{L}{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?!\d)(?:,?\s+(\d{4}))?/gu, (m) =>
      mon(m[1]!) ? build(yr(m[3]), mon(m[1]!), +m[2]!, near) : null);
  }
  return { dates: [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.date))], range };
}

/** Reads the shift's morning from a heading such as "Night of Wed 27 May → morning Thu 28 May". */
export function headingMorning(heading: string, near: string): string | null {
  const { dates, range } = datesIn(heading, near);
  const last = dates.at(-1);
  if (!last) return null;
  if (range || dates.length > 1 || words(heading).some((w) => MORNING.test(w))) return last;
  return addDays(last, 1); // Only the night's own date is given; the shift ends the next morning.
}

/**
 * True for a line without heading marks that does nothing but name a shift. A sentence that happens
 * to hold a date must not match, because a heading's text is not kept as evidence.
 */
export function isShiftLine(line: string, near: string): boolean {
  const { dates } = datesIn(line, near);
  if (!dates.length || !(mentionsShift(line) || dates.length > 1)) return false;
  const naming = (w: string) => NIGHT.test(w) || MORNING.test(w) || MONTHS.has(w) || WEEKDAYS.has(w);
  const all = words(line);
  // Besides naming words, only short connectors ("to", "del") may appear, and not at the start.
  return (!all.length || naming(all[0]!)) && all.every((w) => naming(w) || w.length <= 3);
}
