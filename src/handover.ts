import { createHash } from "node:crypto";
import { addDays } from "./dates.js";
import { ingest } from "./ingest.js";
import type { Log } from "./log.js";
import { PROMPT_VERSION, type ModelClient } from "./model.js";
import { looksLikeInstructions, reconcile } from "./reconcile.js";
import type { Handover, HandoverRequest, ModelOutput } from "./schema.js";

const CACHE_LIMIT = 50;
type Extraction = { output: ModelOutput; model: string };
// Kept per client, so one client's answers are never served for another.
const caches = new WeakMap<ModelClient, Map<string, Extraction>>();

export async function generateHandover(
  req: HandoverRequest, client: ModelClient, requestId: string, log: Log,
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

  const cache = caches.get(client) ?? new Map<string, Extraction>();
  caches.set(client, cache);
  const safe = sources.filter((s) => !looksLikeInstructions(s.text));
  let extracted = { output: { threads: [], smallTalk: [] } as ModelOutput, model: null as string | null };
  if (safe.length) {
    // Repeating a request must not change its facts, so identical input reuses the same extraction.
    const key = createHash("sha256").update(JSON.stringify([PROMPT_VERSION, req.hotel.id, req.morningDate, safe])).digest("hex");
    const hit = cache.get(key);
    if (hit) {
      extracted = hit;
      result.meta.cached = true;
    } else {
      const fresh = await client.extract(safe, log);
      const used = new Set([...fresh.output.threads.flatMap((t) => t.refs.map((r) => r.sourceId)), ...fresh.output.smallTalk]);
      const missed = safe.filter((s) => !used.has(s.id));
      if (missed.length && missed.length < safe.length) {
        // One more look at skipped entries, so an urgent one is not left without a priority.
        log("warn", "entries_missed", { sourceIds: missed.map((s) => s.id), model: fresh.model });
        try {
          const more = await client.extract(missed, log, fresh.model);
          fresh.output = {
            threads: [...fresh.output.threads, ...more.output.threads],
            smallTalk: [...fresh.output.smallTalk, ...more.output.smallTalk],
          };
        } catch {
          log("warn", "follow_up_failed"); // The entries are still shown as written.
        }
      }
      cache.set(key, fresh);
      if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      extracted = fresh;
    }
  }

  const done = reconcile(sources, extracted.output, { morning: req.morningDate, timezone: req.hotel.timezone, log });
  result.items = done.items;
  result.omittedRoutine = done.omittedRoutine;
  result.warnings.push(...done.warnings);
  result.meta.model = extracted.model;
  const used = new Set([...done.items.flatMap((i) => i.refs), ...done.omittedRoutine]);
  for (const { id, ...rest } of sources) if (used.has(id)) result.sources[id] = rest;

  log("info", "handover_ready", {
    items: done.items.length, cached: result.meta.cached,
    byPriority: Object.fromEntries((["act", "pending", "fyi"] as const).map((p) => [p, done.items.filter((i) => i.priority === p).length])),
    warnings: result.warnings.length,
  });
  return result;
}
