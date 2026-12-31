import { headingMorning, isShiftLine, mentionsShift, morningFor } from "./dates.js";
import type { HandoverRequest, HotelEvent, Source } from "./schema.js";

const HEADING = /^\s{0,3}#{1,6}\s+/;
const BULLET = /^\s*(?:[-*•・]|\d+[.)])\s+/;
/** A line that starts with a time, such as "0145 lift stuck" or "23:40 - ...", is an entry of its own. */
export const TIMED = /^\s*(?:(?:[01]?\d|2[0-3])[:.][0-5]\d|(?:[01]\d|2[0-3])[0-5]\d|(?:1[0-2]|0?[1-9])\s?[ap]m)\b/i;
const startsEntry = (line: string) => BULLET.test(line) || TIMED.test(line);

/** Splits the log into verbatim excerpts, each assigned to the shift its heading names. */
export function splitProse(prose: string, near: string): Source[] {
  const sources: Source[] = [];
  let morning: string | null = null;
  let buffer: string[] = [];
  let start = 0;

  // A line such as "To pass on:" introduces the list below it, so it stays with the first bullet.
  const isLeadIn = () => /^[^\n]{1,80}[:：]$/.test(buffer.join("\n").trim()) && !startsEntry(buffer[0]!);

  const flush = () => {
    const text = buffer.join("\n").trim();
    buffer = [];
    // Quoted preamble and rules describe the document, not the night.
    if (!text || /^[-*_]{3,}$/.test(text) || (morning === null && text.startsWith(">"))) return;
    sources.push({
      id: `log_L${start}`, kind: "prose", text, morning,
      timestamp: null, type: null, room: null, guest: null, status: null,
    });
  };

  prose.split(/\r?\n/).forEach((line, i) => {
    if (HEADING.test(line) || (!startsEntry(line) && isShiftLine(line, near))) {
      flush();
      const next = headingMorning(line, near);
      // An undated subheading ("### Maintenance") stays in the current night, but an undated
      // night heading must not inherit the previous night's date.
      if (next) morning = next;
      else if ((mentionsShift(line) || /\d/.test(line)) && !/^\s*#\s/.test(line)) morning = null;
      return;
    }
    if (!line.trim()) {
      if (isLeadIn()) buffer.push(line);
      else flush();
      return;
    }
    if (startsEntry(line) && !isLeadIn()) flush();
    if (buffer.length === 0) start = i + 1;
    buffer.push(line);
  });
  flush();
  return sources;
}

function fromEvent(e: HotelEvent, id: string, timezone: string): Source {
  return {
    id, kind: "event", text: e.description, morning: morningFor(e.timestamp, timezone),
    timestamp: e.timestamp, type: e.type, room: e.room, guest: e.guest, status: e.status,
  };
}

export function ingest(req: HandoverRequest): { sources: Source[]; warnings: string[]; laterCount: number } {
  const warnings: string[] = [];
  const seen = new Map<string, string>();
  const all: Source[] = [];

  for (const e of req.events) {
    const body = JSON.stringify(e);
    let id = e.id;
    if (seen.get(id) === body) {
      warnings.push(`Event ${id} was sent twice with identical content; it is counted once.`);
      continue;
    }
    if (seen.has(id)) {
      let n = 2;
      while (seen.has(`${e.id}#${n}`)) n++;
      id = `${e.id}#${n}`;
      warnings.push(`Event ID ${e.id} is used by entries with different content; both are kept (${e.id}, ${id}).`);
    }
    seen.set(id, body);
    all.push(fromEvent(e, id, req.hotel.timezone));
  }
  all.push(...splitProse(req.proseText, req.morningDate));

  // Later entries are removed before anything else sees them, the model included.
  const sources = all.filter((s) => s.morning === null || s.morning <= req.morningDate);
  const undated = sources.filter((s) => s.morning === null);
  if (undated.length) {
    warnings.push(
      `${undated.length} log excerpt(s) have no readable shift date (${undated.map((s) => s.id).join(", ")}). ` +
      "They are included as unverified history and may belong to another night.",
    );
  }
  const order = (s: Source) =>
    s.morning === null ? 0 : s.timestamp ? Date.parse(s.timestamp) : Date.parse(`${s.morning}T06:59:00${req.hotel.timezone}`);
  sources.sort((a, b) => order(a) - order(b));
  return { sources, warnings, laterCount: all.length - sources.length };
}
