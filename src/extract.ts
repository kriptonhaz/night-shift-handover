import { createHash } from "node:crypto";
import { z } from "zod";
import type { Log } from "./log.js";
import { PROMPT_VERSION, type ModelClient } from "./model.js";
import { modelOutputSchema, type Source } from "./schema.js";

const extractionSchema = z.object({ output: modelOutputSchema, model: z.string() });
export type Extraction = z.infer<typeof extractionSchema>;

/** Where answers are kept. It may lose entries at any time; it must never be the only copy of anything. */
export interface Store {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
}

export function memoryStore(limit = 50): Store {
  const entries = new Map<string, unknown>();
  return {
    async get(key) { return entries.get(key); },
    async set(key, value) {
      entries.set(key, value);
      if (entries.size > limit) entries.delete(entries.keys().next().value!);
    },
  };
}

const WEEK = 7 * 24 * 3600;
const HOUR = 3600;

export type Extract = (sources: Source[], scope: string[], log: Log) => Promise<Extraction & { cached: boolean }>;

/** Repeating a request must not change its facts, so identical input reuses the same model answer. */
export function cachedExtract(client: ModelClient, store: Store): Extract {
  const running = new Map<string, Promise<Extraction>>();

  const ask = async (sources: Source[], log: Log) => {
    // Some models list small talk by its text instead of its id.
    const toIds = (list: string[]) => list.map((v) => sources.find((s) => s.text === v.trim())?.id ?? v);
    const { output, model, backup } = await client.extract(sources, log);
    output.smallTalk = toIds(output.smallTalk);
    let complete = true;
    // One more look at everything left out of the threads. "Small talk" is checked too: on a long
    // input a model may file a real fault there, and that would push it out of the manager's list.
    const threaded = new Set(output.threads.flatMap((t) => t.refs.map((r) => r.sourceId)));
    const left = sources.filter((s) => !threaded.has(s.id));
    if (left.length && left.length < sources.length) {
      log("info", "second_look", { sourceIds: left.map((s) => s.id), model });
      try {
        const more = await client.extract(left, log, true);
        output.threads.push(...more.output.threads);
        output.smallTalk.push(...toIds(more.output.smallTalk));
      } catch {
        complete = false;
        log("warn", "follow_up_failed"); // Entries without a verdict are still shown as written.
      }
    }
    // A weaker answer is kept only briefly, so a better one can replace it.
    return { extraction: { output, model }, ttl: backup || !complete ? HOUR : WEEK };
  };

  return async (sources, scope, log) => {
    const key = createHash("sha256").update(JSON.stringify([PROMPT_VERSION, scope, sources])).digest("hex");
    try {
      const hit = extractionSchema.safeParse(await store.get(key));
      if (hit.success) return { ...hit.data, cached: true };
    } catch (err) {
      log("warn", "cache_read_failed", { error: (err as Error).name });
    }
    const other = running.get(key);
    if (other) return { ...(await other), cached: true };

    const job = ask(sources, log).then(async ({ extraction, ttl }) => {
      try {
        await store.set(key, extraction, ttl);
      } catch (err) {
        log("warn", "cache_write_failed", { error: (err as Error).name });
      }
      return extraction;
    });
    running.set(key, job);
    try {
      return { ...(await job), cached: false };
    } finally {
      running.delete(key);
    }
  };
}
