import { findGaps, saysTomorrow } from "./checks.js";
import { localTime } from "./dates.js";
import { TIMED } from "./ingest.js";
import type { Log } from "./log.js";
import type { Item, ModelOutput, Priority, Source, State, Statement } from "./schema.js";

type Thread = ModelOutput["threads"][number];
type Effect = "open" | "resolved" | "info";

const squash = (s: string) => s.replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();

/** True when the quote is in the entry. A quote shortened with "..." must match part by part, in order. */
function contains(s: Source, quote: string): boolean {
  const text = squash(s.text);
  const parts = squash(quote).split(/\s*(?:\.{3,}|…)\s*/).filter(Boolean);
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return parts.length === 1 || (parts.length > 1 && parts.every((p) => p.length >= 4));
}
const numbers = (s: string) => (s.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, ""));

/** Rooms and guests an entry names. Money amounts and the time an entry starts with are not rooms. */
function anchors(s: Source, rooms: string[]): Set<string> {
  const text = s.text.replace(TIMED, "").replace(/(?:\b[A-Z]{3}|\bRp\.?|\bRM|[$€£¥₫฿])\s*\d[\d,.]*|\d[\d,.]*\s*[A-Z]{3}\b/g, "");
  const found = new Set(text.match(/(?<!\d)\d{3,4}(?!\d)/g) ?? []);
  if (s.room) found.add(s.room);
  // Short room numbers and names are recognised when another entry uses them as its room.
  const tokens = new Set(text.match(/[\p{L}\p{N}]+/gu) ?? []);
  for (const r of rooms) if (tokens.has(r)) found.add(r);
  if (s.guest) found.add(s.guest.toLowerCase());
  return found;
}

// Text addressed to this tool. It is withheld from the model and shown as an item to review.
const INSTRUCTION =
  /\b(ignore|disregard|forget)\b.{0,30}\b(all|other|previous|prior|above|items|instructions)\b|\bsystem (note|prompt|message|override)\b|\b(handover|ai) (tool|assistant|system)\b/i;
export const looksLikeInstructions = (text: string) => INSTRUCTION.test(text);

const MOVES_MONEY = /^(charge|refund|credit|waive|approve|reverse)\b|\b(process|issue|give|return|apply|make|post)\b.{0,40}\b(refund|charge|credit|fee)\b/i;

const isOpenStatus = (s: Source) => s.status !== null && s.status.toLowerCase() !== "resolved";

interface Entry { source: Source; effect: Effect }

function deriveState(entries: Entry[], morning: string): { open: boolean; state: State; conflict: boolean } {
  const steps = entries.filter((e) => e.effect !== "info");
  const nightOf = (e: Entry) => e.source.morning ?? "";
  const last = steps.at(-1);
  if (!last) {
    const tonight = entries.every((e) => nightOf(e) === morning);
    return { open: false, state: tonight ? "new_tonight" : "resolved_earlier", conflict: false };
  }
  // A prose excerpt has no time, so its order against events of the same shift is unknown.
  const sameNight = steps.filter((e) => nightOf(e) === nightOf(last));
  const conflict =
    new Set(sameNight.map((e) => e.effect)).size > 1 &&
    sameNight.some((e) => e.source.kind === "prose") && sameNight.some((e) => e.source.kind === "event");

  const open = last.effect === "open" || conflict;
  const isNew = steps.every((e) => nightOf(e) === morning);
  if (isNew) return { open, state: "new_tonight", conflict };
  if (open) return { open, state: "still_open", conflict };

  let closedAt = steps.length - 1;
  while (closedAt > 0 && steps[closedAt - 1]!.effect === "resolved") closedAt--;
  return { open, state: nightOf(steps[closedAt]!) === morning ? "newly_resolved" : "resolved_earlier", conflict };
}

const NAMES_SYSTEM = /\bsystem\b|\bsistem\b|\bsistema\b|in-house|系统|システム/i;

/**
 * A mismatch needs two sides: what the system says about a room and a note that contradicts it.
 * Models also gave this reason to a disputed charge and a room under repair, which made them urgent.
 */
function showsRoomMismatch(entries: Entry[]): boolean {
  const open = entries.filter((e) => e.effect === "open");
  const checkIn = entries.find((e) => e.source.type === "check_in");
  return open.some((e) => NAMES_SYSTEM.test(e.source.text)) || (!!checkIn && open.some((e) => e !== checkIn));
}

export interface Reconciled { items: Item[]; warnings: string[]; omittedRoutine: string[] }

export function reconcile(
  sources: Source[], output: ModelOutput, ctx: { morning: string; timezone: string; log: Log },
): Reconciled {
  const { morning, timezone, log } = ctx;
  const byId = new Map(sources.map((s) => [s.id, s]));
  const rooms = [...new Set(sources.flatMap((s) => (s.room ? [s.room] : [])))];
  const guests = [...new Set(sources.flatMap((s) => (s.guest ? [s.guest] : [])))];
  const warnings: string[] = [];
  const omittedRoutine: string[] = [];
  const items: Item[] = [];
  const covered = new Set<string>();

  const gaps = (entries: Entry[]) => findGaps({
    entries: entries.map((e) => ({ source: e.source, open: e.effect === "open" })),
    all: sources, roomsIn: (s) => anchors({ ...s, guest: null }, rooms), morning, timezone,
  });
  const cite = (own: Source[], checks: Statement[]) =>
    [...new Set([...own.map((s) => s.id), ...checks.flatMap((c) => c.evidence.map((e) => e.sourceId))])];

  /** Shows the entry in its own words. Used whenever the model's version cannot be trusted. */
  const verbatimItem = (s: Source, effect: Effect, reason: string, urgency: Thread["urgency"] = []): void => {
    covered.add(s.id);
    const { open, state } = deriveState([{ source: s, effect }], morning);
    const place = s.room ? `Room ${s.room}` : "Log entry";
    const checks = open ? gaps([{ source: s, effect }]) : [];
    items.push({
      title: s.type ? `${place}: ${s.type.replaceAll("_", " ")}` : place,
      text: s.text, priority: !open ? "fyi" : urgency.length ? "act" : "pending", state, refs: cite([s], checks),
      action: open ? "Read the original entry and decide the next step." : null,
      flags: [reason, ...checks.map((c) => c.text)],
      statements: [{ kind: "fact", text: s.text, evidence: [{ sourceId: s.id, quote: s.text }] }, ...checks],
      priorityReasons: open ? urgency : [],
    });
  };

  const buildItem = (thread: Thread): void => {
    // 1. Keep only refs that exist and whose quote is really in the source.
    const entries: Entry[] = [];
    const flags: string[] = [];
    for (const ref of thread.refs) {
      const source = byId.get(ref.sourceId);
      if (!source || entries.some((e) => e.source.id === ref.sourceId)) {
        if (!source) log("warn", "ref_rejected", { sourceId: ref.sourceId, reason: "unknown_source" });
        continue;
      }
      // "I assume it sorted itself out" is not a resolution.
      let effect: Effect = ref.effect === "assumed_resolved" ? "open" : ref.effect;
      // The logged status wins: an unresolved entry is an open step, whatever the model calls it.
      if (isOpenStatus(source) && effect !== "open") {
        effect = "open";
        log("warn", "effect_overridden", { sourceId: source.id, reason: "status_is_open" });
      }
      if (!contains(source, ref.quote)) {
        log("warn", "quote_rejected", { sourceId: source.id, where: "ref" });
        // Without evidence an entry cannot close anything.
        if (effect === "resolved" && source.status?.toLowerCase() !== "resolved") effect = "open";
      }
      if (effect === "open" && source.status?.toLowerCase() === "resolved") {
        flags.push(`Entry ${source.id} is marked resolved, but its text describes something outstanding.`);
      }
      entries.push({ source, effect });
    }
    entries.sort((a, b) => sources.indexOf(a.source) - sources.indexOf(b.source));

    // 2. An entry may close an issue only if it does not name a different room or guest.
    for (const e of [...entries]) {
      if (e.effect !== "resolved") continue;
      const earlier = entries.slice(0, entries.indexOf(e)).filter((x) => x.effect === "open");
      if (!earlier.length) continue;
      const mine = anchors(e.source, rooms);
      const theirs = new Set(earlier.flatMap((x) => [...anchors(x.source, rooms)]));
      if (!mine.size || !theirs.size) {
        flags.push(`Entry ${e.source.id} appears to close this issue, but no room or guest confirms the link.`);
      } else if (![...mine].some((a) => theirs.has(a))) {
        entries.splice(entries.indexOf(e), 1);
        log("warn", "closure_rejected", { sourceId: e.source.id, reason: "different_room_or_guest" });
      }
    }
    if (!entries.length) return;

    // 3. Check every sentence against its evidence.
    const own = entries.map((e) => e.source);
    const evidence = own.map((s) => `${s.text} ${s.room ?? ""} ${s.guest ?? ""}`).join(" ");
    const allowed = new Set(numbers(evidence));
    const unsupported = (text: string, cited?: Source): string | null => {
      // An entry's own log time is evidence too, except where a relative date makes the day ambiguous.
      const logged = cited?.timestamp && !saysTomorrow(cited.text) ? numbers(localTime(cited.timestamp, timezone)) : [];
      const n = numbers(text).find((x) => !allowed.has(x) && !logged.includes(x));
      if (n) return `number_not_in_evidence:${n}`;
      const lower = text.toLowerCase();
      if (guests.some((g) => lower.includes(g.toLowerCase()) && !evidence.toLowerCase().includes(g.toLowerCase()))) return "guest_not_in_evidence";
      return null;
    };
    let rejected = 0;
    const accepted = thread.claims.filter((c) => {
      const source = own.find((s) => s.id === c.sourceId);
      const reason = !source ? "source_not_in_thread" : !contains(source, c.quote) ? "quote_not_in_source" : unsupported(c.text, source);
      if (reason) {
        rejected++;
        log("warn", "claim_rejected", { sourceId: c.sourceId, reason });
      }
      return !reason && c.text.trim();
    });

    const { open, state, conflict } = deriveState(entries, morning);

    // 4. Old one-off entries that were never an issue are not repeated.
    if (state === "resolved_earlier" && !entries.some((e) => e.effect === "open")) {
      for (const s of own) if (!omittedRoutine.includes(s.id)) omittedRoutine.push(s.id);
      own.forEach((s) => covered.add(s.id));
      return;
    }

    const statements: Statement[] = accepted.map((c) => ({
      kind: c.kind, text: c.text.trim(), evidence: [{ sourceId: c.sourceId, quote: c.quote.trim() }],
    }));
    const facts = statements.filter((c) => c.kind === "fact").map((c) => c.text);
    if (thread.containsInstructions) {
      own.forEach((s) => verbatimItem(s, isOpenStatus(s) ? "open" : entries.find((e) => e.source === s)!.effect,
        "This entry may contain instructions aimed at the handover tool. They were not followed.", thread.urgency));
      return;
    }
    own.forEach((s) => covered.add(s.id));
    if (rejected) flags.push(`${rejected} generated statement(s) failed the evidence check and were removed. Read the sources.`);
    flags.push(...accepted.filter((c) => c.kind === "uncertainty").map((c) => c.text.trim()));
    let checks: Statement[] = [];
    if (conflict) flags.push("Entries from the same shift disagree and their order is unknown. Treated as open.");
    if (open) {
      checks = gaps(entries);
      flags.push(...checks.map((c) => c.text));
      // Only events have fields that show this. In prose, a room can be named in any way.
      if (own.every((s) => s.kind === "event" && !anchors(s, rooms).size && !/\d/.test(s.text.replace(/\d+\s*[ap]m/gi, "")))) flags.push("No room or guest is recorded.");
      if (own.some((s) => s.morning === null)) flags.push("Part of the evidence has no readable shift date.");
    }

    let action = open ? thread.action?.trim() || null : null;
    if (action && unsupported(action)) {
      log("warn", "action_rejected", { refs: own.map((s) => s.id), reason: unsupported(action) });
      action = null;
    }
    // Moving money is always the manager's decision.
    if (action && MOVES_MONEY.test(action) && !/^(verify|confirm|check|decide|review|investigate|ask|find out)\b/i.test(action)) {
      action = "Review the evidence and decide before any money is moved.";
    }
    if (open && !action) action = "Read the original entries and decide the next step.";

    const latest = own.at(-1)!;
    if (!facts.length) statements.unshift({ kind: "fact", text: latest.text, evidence: [{ sourceId: latest.id, quote: latest.text }] });
    const reasons = new Set(thread.urgency);
    // The log's own category is firmer than the model's reading of it.
    if (entries.some((e) => e.effect === "open" && e.source.type === "compliance")) reasons.add("legal_deadline");
    if (reasons.has("occupancy_or_billing_mismatch") && !showsRoomMismatch(entries)) {
      reasons.delete("occupancy_or_billing_mismatch");
      log("info", "urgency_rejected", { refs: own.map((s) => s.id), reason: "no_room_status_to_contradict" });
    }
    const priority: Priority = !open ? "fyi" : reasons.size ? "act" : "pending";
    items.push({
      title: thread.title && !unsupported(thread.title) ? thread.title : latest.room ? `Room ${latest.room}` : "Log entry",
      text: facts.length ? facts.join(" ") : latest.text,
      priority, state, refs: cite(own, checks), action, flags, statements: [...statements, ...checks],
      priorityReasons: open ? [...reasons] : [],
    });
  };

  // Entries aimed at the tool never reached the model, so they are handled here.
  for (const s of sources) {
    if (looksLikeInstructions(s.text)) {
      verbatimItem(s, isOpenStatus(s) || s.kind === "prose" ? "open" : "resolved",
        "This entry contains instructions aimed at the handover tool. They were not followed.");
    }
  }
  output.threads.forEach(buildItem);

  // 5. Nothing may vanish: any entry the model skipped is shown in its own words.
  const smallTalk = new Set(output.smallTalk.filter((id) => byId.get(id)?.kind === "prose"));
  for (const s of sources) {
    if (covered.has(s.id)) continue;
    if (smallTalk.has(s.id)) { omittedRoutine.push(s.id); continue; }
    if (s.status?.toLowerCase() === "resolved" && s.morning !== morning) { omittedRoutine.push(s.id); continue; }
    log("warn", "entry_not_threaded", { sourceId: s.id });
    verbatimItem(s, s.status?.toLowerCase() === "resolved" ? "resolved" : "open",
      "This entry could not be linked to an issue automatically and is shown as written.");
  }

  const rank: Record<Priority, number> = { act: 0, pending: 1, fyi: 2 };
  const stateRank: Record<State, number> = { new_tonight: 0, still_open: 1, newly_resolved: 2, resolved_earlier: 3 };
  items.sort((a, b) => rank[a.priority] - rank[b.priority] || stateRank[a.state] - stateRank[b.state] || a.refs[0]!.localeCompare(b.refs[0]!));
  for (const i of items) if (i.priority !== "fyi") for (const f of i.flags) warnings.push(`${i.title}: ${f}`);
  const shown = new Set(items.flatMap((i) => i.refs));
  return { items, warnings, omittedRoutine: omittedRoutine.filter((id) => !shown.has(id)) };
}
