import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { GenerationError } from "./errors.js";
import { cachedExtract, memoryStore, type Store } from "./extract.js";
import { generateHandover } from "./handover.js";
import { makeLog } from "./log.js";
import type { ModelClient } from "./model.js";
import { requestSchema } from "./schema.js";

const MAX_BYTES = 1_000_000;

export function createApp(client: ModelClient, store: Store = memoryStore()) {
  const extract = cachedExtract(client, store);
  const app = new Hono();

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/handover", async (c) => {
    const requestId = randomUUID();
    const started = Date.now();
    c.header("x-request-id", requestId);
    const fail = (status: 400 | 413 | 500 | 503, code: string, message: string, details?: unknown) =>
      c.json({ error: { code, message, details, requestId } }, status);

    const raw = await c.req.text();
    if (Buffer.byteLength(raw) > MAX_BYTES) return fail(413, "too_large", "The request body is over 1 MB.");
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      makeLog({ requestId })("warn", "request_rejected", { reason: "malformed_json" });
      return fail(400, "malformed_json", "The request body is not valid JSON.");
    }
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      makeLog({ requestId })("warn", "request_rejected", { reason: "invalid_fields", paths: issues.map((i) => i.path) });
      return fail(400, "invalid_request", "Some fields are missing or invalid.", issues);
    }

    const log = makeLog({ requestId, hotelId: parsed.data.hotel.id, morningDate: parsed.data.morningDate });
    try {
      const handover = await generateHandover(parsed.data, extract, requestId, log);
      log("info", "request_done", { ms: Date.now() - started });
      return c.json(handover);
    } catch (err) {
      const known = err instanceof GenerationError;
      log("error", "generation_failed", {
        ms: Date.now() - started, code: known ? err.code : "internal",
        error: known ? err.message : (err as Error).stack,
      });
      return known
        ? fail(503, err.code, `No handover was generated. ${err.message} Retry shortly.`)
        : fail(500, "internal", "No handover was generated because of an internal error.");
    }
  });

  app.notFound((c) => c.json({ error: { code: "not_found", message: "Use POST /handover." } }, 404));
  return app;
}
