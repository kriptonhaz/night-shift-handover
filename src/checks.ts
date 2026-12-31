// Contradictions and gaps that follow from the entries by arithmetic. They are worked out in code,
// so they do not depend on which model answered.
import { addDays, localTime, morningFor, offsetMs, shiftEnd } from "./dates.js";
import type { Source, Statement } from "./schema.js";

const TOMORROW = /(?<!\p{L})(?:tomorrow|tmrw?|esok|besok|demain|domani|amanhã|bukas|(?<!la )mañana)(?!\p{L})|明天|明早|明日|明朝|내일/iu;
export const saysTomorrow = (text: string) => TOMORROW.test(text);

const LEAVES = /check(?:s|ing|ed)?[\s-]?out|\bleav(?:e|es|ing)\b|\bdepart|\bflight\b|\bpulang\b|\bkeluar\b|salida|退房|出发|出発|チェックアウト/i;
const LEAVES_AT = /(?:check(?:s|ing)?[\s-]?out|\bleav(?:es|ing)|\bdepart(?:s|ing)|退房|チェックアウト)\D{0,12}?((?:[01]?\d|2[0-3]):[0-5]\d)/i;
const NIGHTS = /(\d{1,2})[\s-]*(?:nights?\b|malam\b|noches\b|晚|泊)/i;
const LIMIT = /(\d{1,3})[\s-]*(?:hours?|hrs?|jam|horas)\s+(?:from|of|after|sejak|dari|desde)\s+(?:the\s+|el\s+)?check[\s-]?in/i;

const HOUR = 3_600_000;
const isCheckIn = (s: Source) => s.kind === "event" && !!s.type?.startsWith("check_in") && !!s.timestamp;
const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0]!);

interface Context {
  /** The issue's entries, oldest first. `open` marks those that report something outstanding. */
  entries: { source: Source; open: boolean }[];
  all: Source[];
  roomsIn: (s: Source) => Set<string>;
  morning: string;
  timezone: string;
}

export function findGaps({ entries, all, roomsIn, morning, timezone }: Context): Statement[] {
  const out: Statement[] = [];
  const add = (text: string, evidence: Statement["evidence"]) => {
    if (!out.some((s) => s.text === text)) out.push({ kind: "check", text, evidence });
  };
  const show = (ms: number) => new Date(ms + offsetMs(timezone)).toISOString().slice(0, 16).replace("T", " ");

  entries.forEach(({ source: s, open }, i) => {
    if (!open || !s.morning) return;
    const noOutcome = i === entries.length - 1;

    // "Tomorrow" written during a night shift can mean either of two days. Say so; never pick one.
    const word = s.text.match(TOMORROW)?.[0];
    const local = s.timestamp ? localTime(s.timestamp, timezone).slice(11) : null;
    if (word && (local === null || local < "07:00")) {
      const next = addDays(s.morning, 1);
      const evidence: Statement["evidence"] = [{ sourceId: s.id, quote: word }];
      let text = local
        ? `"${word}" was written at ${local} on ${s.morning}, so it could mean ${s.morning} or ${next}.`
        : `"${word}" was written during the shift ending ${s.morning} with no time, so it could mean ${s.morning} or ${next}.`;
      const stay = LEAVES.test(s.text) && s.room
        ? all.filter((c) => isCheckIn(c) && c.room === s.room && (!s.guest || c.guest === s.guest) && NIGHTS.test(c.text)).at(-1) : undefined;
      if (stay) {
        const [quote, nights] = stay.text.match(NIGHTS)!;
        const firstNight = addDays(morningFor(stay.timestamp!, timezone), -1);
        text += ` The check-in entry says ${nights} nights from the night of ${firstNight}, which would end on ${addDays(firstNight, Number(nights))}.`;
        evidence.push({ sourceId: stay.id, quote });
      }
      text += " Confirm the date.";
      if (noOutcome && morning > next) text += " Both dates have passed and no outcome is recorded.";
      else if (noOutcome && morning === next) text += " The first date has passed and no outcome is recorded.";
      add(text, evidence);
    }

    // A planned departure time that is over by the end of the requested shift.
    const planned = s.timestamp ? s.text.match(LEAVES_AT) : null;
    if (planned && !word && noOutcome) {
      const date = localTime(s.timestamp!, timezone).slice(0, 10);
      const at = (d: string) => Date.parse(`${d}T${planned[1]!.padStart(5, "0")}:00Z`) - offsetMs(timezone);
      const due = at(date) >= Date.parse(s.timestamp!) ? at(date) : at(addDays(date, 1));
      if (due < shiftEnd(morning, timezone)) {
        add(`The planned departure time, ${show(due)}, has passed and no outcome is recorded.`, [{ sourceId: s.id, quote: planned[0] }]);
      }
    }

    // A limit counted from check-in.
    const limit = s.text.match(LIMIT);
    if (limit) {
      const others = new Set(entries.filter((e) => e.source !== s).flatMap((e) => [...roomsIn(e.source)]));
      const named = [...roomsIn(s)];
      const shared = named.filter((r) => others.has(r));
      const unknown: string[] = [];
      for (const room of shared.length ? shared : named) {
        const checkIns = all.filter((c) => isCheckIn(c) && c.room === room);
        if (checkIns.length !== 1) { unknown.push(room); continue; }
        const from = Date.parse(checkIns[0]!.timestamp!);
        const due = from + Number(limit[1]) * HOUR;
        const passed = due < shiftEnd(morning, timezone);
        add(`Room ${room}: check-in was logged at ${show(from)}, so the ${limit[1]}-hour limit ${passed ? "passed" : "ends"} at ${show(due)}.`,
          [{ sourceId: s.id, quote: limit[0] }, { sourceId: checkIns[0]!.id, quote: null }]);
      }
      if (unknown.length) {
        add(`${unknown.length > 1 ? "Rooms" : "Room"} ${list(unknown)}: no single check-in time is recorded, so it cannot be confirmed whether the ${limit[1]}-hour limit has passed.`,
          [{ sourceId: s.id, quote: limit[0] }]);
      }
    }
  });
  return out;
}
