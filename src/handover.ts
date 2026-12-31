import { addDays } from "./dates.js";
import type { Extract } from "./extract.js";
import { ingest } from "./ingest.js";
import type { Log } from "./log.js";
import { looksLikeInstructions, reconcile } from "./reconcile.js";
import type { Handover, HandoverRequest, ModelOutput } from "./schema.js";

export async function generateHandover(
  req: HandoverRequest, extract: Extract, requestId: string, log: Log,
): Promise<Handover> {
  const { sources, warnings, laterCount } = ingest(req);
  log("info", "ingested", {
    events: sources.filter((s) => s.kind === "event").length,
    excerpts: sources.filter((s) => s.kind === "prose").length,
    excludedLater: laterCount,
  });

  const result: Handover = {
    hotel: { id: req.hotel.id, name: req.hotel.name },
    morningDate: req.morningDate,
    items: [], sources: {}, warnings, omittedRoutine: [],
    meta: { requestId, model: null, cached: false },
  };

  if (!sources.length) {
    warnings.push(laterCount
      ? `All ${laterCount} entries are later than this morning; nothing is on record for it. Verify the feed.`
      : "No input received; verify the feed.");
    log("warn", "empty_feed", { excludedLater: laterCount });
    return result;
  }
  if (!sources.some((s) => s.morning === req.morningDate)) {
    warnings.push(`No entries for the shift ending ${req.morningDate} (${addDays(req.morningDate, -1)} night). This is not an all-clear; verify the feed.`);
    log("warn", "no_entries_for_shift");
  }

  const safe = sources.filter((s) => !looksLikeInstructions(s.text));
  let output: ModelOutput = { threads: [], smallTalk: [] };
  if (safe.length) {
    const extracted = await extract(safe, [req.hotel.id, req.morningDate], log);
    output = extracted.output;
    result.meta.model = extracted.model;
    result.meta.cached = extracted.cached;
  }

  const done = reconcile(sources, output, { morning: req.morningDate, timezone: req.hotel.timezone, log });
  result.items = done.items;
  result.omittedRoutine = done.omittedRoutine;
  result.warnings.push(...done.warnings);
  const used = new Set([...done.items.flatMap((i) => i.refs), ...done.omittedRoutine]);
  for (const { id, ...rest } of sources) if (used.has(id)) result.sources[id] = rest;

  log("info", "handover_ready", {
    items: done.items.length, cached: result.meta.cached,
    byPriority: Object.fromEntries((["act", "pending", "fyi"] as const).map((p) => [p, done.items.filter((i) => i.priority === p).length])),
    warnings: result.warnings.length,
  });
  return result;
}
