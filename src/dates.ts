const DAY = 86_400_000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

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

/** Reads the shift's morning from a heading such as "Night of Wed 27 May → morning Thu 28 May". */
export function headingMorning(heading: string, near: string): string | null {
  const month = `(${MONTHS.join("|")})[a-z]*\\.?`;
  const found: { at: number; date: string }[] = [];
  const scan = (re: RegExp, read: (m: RegExpMatchArray) => string | null) => {
    for (const m of heading.matchAll(re)) {
      const date = read(m);
      if (date) found.push({ at: m.index! + m[0].length, date });
    }
  };
  const mon = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
  const yr = (s?: string) => (s ? Number(s) : null);

  scan(/(\d{4})-(\d{2})-(\d{2})/g, (m) => build(+m[1]!, +m[2]!, +m[3]!, near));
  scan(/(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号]/g, (m) => build(yr(m[1]), +m[2]!, +m[3]!, near));
  scan(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${month}(?:,?\\s+(\\d{4}))?\\b`, "gi"), (m) =>
    build(yr(m[3]), mon(m[2]!), +m[1]!, near));
  scan(new RegExp(`\\b${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+(\\d{4}))?`, "gi"), (m) =>
    build(yr(m[3]), mon(m[1]!), +m[2]!, near));

  const dates = [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.date))];
  const last = dates.at(-1);
  if (!last) return null;
  const isRange = dates.length > 1 || new RegExp(`\\d\\s*[-–—/]\\s*\\d{1,2}(?:st|nd|rd|th)?\\s+${month}`, "i").test(heading);
  if (isRange || /\bmorning\b/i.test(heading)) return last;
  return addDays(last, 1); // Only the night's own date is given; the shift ends the next morning.
}
