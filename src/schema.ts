import { z } from "zod";

const nullableText = z.string().nullish().transform((v) => v ?? null);

export const eventSchema = z.object({
  id: z.string().min(1),
  // An explicit offset is required: guessing one could move an entry to another night.
  timestamp: z.iso.datetime({ offset: true }),
  type: z.string(),
  room: nullableText,
  guest: nullableText,
  description: z.string(),
  status: z.string(),
});

export const requestSchema = z.object({
  hotel: z.object({
    id: z.string().min(1),
    name: z.string(),
    timezone: z.string().regex(/^(Z|[+-](0\d|1[0-4]):[0-5]\d)$/, "Expected an offset such as +08:00"),
  }),
  events: z.array(eventSchema),
  proseText: z.string(),
  morningDate: z.iso.date(),
});

export type HotelEvent = z.infer<typeof eventSchema>;
export type HandoverRequest = z.infer<typeof requestSchema>;

export type Priority = "act" | "pending" | "fyi";
export type State = "still_open" | "newly_resolved" | "new_tonight" | "resolved_earlier";

/** One piece of evidence: a structured event or a verbatim excerpt of the prose log. */
export interface Source {
  id: string;
  kind: "event" | "prose";
  text: string;
  /** Morning (YYYY-MM-DD) that ends the shift this entry belongs to. Null when the log has no usable date. */
  morning: string | null;
  /** Exact time for events. Prose entries have no time of their own. */
  timestamp: string | null;
  type: string | null;
  room: string | null;
  guest: string | null;
  status: string | null;
}

/** One sentence of an item with what it rests on. `text` and `flags` hold the same sentences without it. */
export interface Statement {
  /** `fact` and `uncertainty` are worded by the model and quote a source. `check` is worked out by code. */
  kind: "fact" | "uncertainty" | "check";
  text: string;
  /** `quote` is verbatim. It is null when the entry's own fields, such as its time, are the evidence. */
  evidence: { sourceId: string; quote: string | null }[];
}

export interface Item {
  title: string;
  text: string;
  priority: Priority;
  state: State;
  refs: string[];
  action: string | null;
  flags: string[];
  statements: Statement[];
  /** Why the item has its priority, for the reader and for debugging. */
  priorityReasons: string[];
}

export interface Handover {
  hotel: { id: string; name: string };
  morningDate: string;
  items: Item[];
  sources: Record<string, Omit<Source, "id">>;
  warnings: string[];
  /** Closed one-off entries from earlier nights. Listed so that nothing disappears silently. */
  omittedRoutine: string[];
  meta: { requestId: string; model: string | null; cached: boolean };
}

// What the model may return. It proposes links and wording; it never sets state or priority.
export const URGENCY = [
  "guest_safety",
  "active_property_damage",
  "safety_or_security_fault",
  "guest_departure_at_risk",
  "legal_deadline",
  "occupancy_or_billing_mismatch",
  "payment_due_before_departure",
] as const;

export const modelOutputSchema = z.object({
  threads: z.array(
    z.object({
      title: z.string(),
      refs: z.array(
        z.object({
          sourceId: z.string(),
          effect: z.enum(["open", "resolved", "assumed_resolved", "info"]),
          quote: z.string(),
        }),
      ),
      claims: z.array(
        z.object({
          kind: z.enum(["fact", "uncertainty"]),
          text: z.string(),
          sourceId: z.string(),
          quote: z.string(),
        }),
      ),
      action: z.string().nullable(),
      urgency: z.array(z.enum(URGENCY)),
      containsInstructions: z.boolean(),
    }),
  ),
  smallTalk: z.array(z.string()).describe("Entry ids only, such as log_L4. Never the text."),
});
export type ModelOutput = z.infer<typeof modelOutputSchema>;
