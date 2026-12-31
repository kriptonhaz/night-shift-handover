import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { memoryStore, type Store } from "../src/extract.js";
import { headingMorning, isShiftLine, morningFor } from "../src/dates.js";
import { GenerationError } from "../src/errors.js";
import { ingest } from "../src/ingest.js";
import { firstSuccess, type ModelClient } from "../src/model.js";
import type { Handover, HotelEvent, ModelOutput, Source } from "../src/schema.js";

beforeAll(() => { process.env.LOG_SILENT = "1"; });

const hotel = { id: "h1", name: "Test Hotel", timezone: "+08:00" };
const sample = JSON.parse(readFileSync("public/data/events.json", "utf8"));
const prose = readFileSync("public/data/night-logs.md", "utf8");
const base = { hotel, events: [] as HotelEvent[], proseText: "", morningDate: "2026-05-30" };

const event = (id: string, timestamp: string, description: string, over: Partial<HotelEvent> = {}): HotelEvent => ({
  id, timestamp, description, type: "note", room: null, guest: null, status: "unresolved", ...over,
});
type Thread = ModelOutput["threads"][number];
const thread = (refs: [string, Thread["refs"][number]["effect"], string][], over: Partial<Thread> = {}): Thread => ({
  title: "Issue", refs: refs.map(([sourceId, effect, quote]) => ({ sourceId, effect, quote })),
  claims: [], action: null, urgency: [], containsInstructions: false, ...over,
});
const fake = (threads: Thread[], seen?: (s: Source[]) => void): ModelClient => ({
  async extract(sources) { seen?.(sources); return { output: { threads, smallTalk: [] }, model: "fake" }; },
});
const post = (client: ModelClient, body: unknown) =>
  createApp(client).request("/handover", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const run = async (client: ModelClient, body: unknown) => (await (await post(client, body)).json()) as Handover;

describe("dates and ingestion", () => {
  it("assigns entries around 07:00 to the right morning, in hotel time", () => {
    expect(morningFor("2026-05-30T06:59:59+08:00", "+08:00")).toBe("2026-05-30");
    expect(morningFor("2026-05-30T07:00:00+08:00", "+08:00")).toBe("2026-05-31");
    expect(morningFor("2026-05-29T22:30:00Z", "+08:00")).toBe("2026-05-30");
  });

  it.each([
    ["## Night of Wed 27 May → morning Thu 28 May", "2026-05-28"],
    ["## Night of 27 May", "2026-05-28"],
    ["## Night of 27–28 May", "2026-05-28"],
    ["## Night of 2026-05-27", "2026-05-28"],
    ["## Morning of May 28, 2026", "2026-05-28"],
    ["## 5月27日 → 5月28日", "2026-05-28"],
    ["## Night of 31 Dec", "2026-01-01"],
    ["## Malam Rabu 27 Mei → pagi Kamis 28 Mei", "2026-05-28"],
    ["## Noche del 27 de mayo al 28 de mayo de 2026", "2026-05-28"],
    ["## Noche del mar 27 may", "2026-05-28"],
    ["## Nuit du 27 mai", "2026-05-28"],
  ])("reads %s", (heading, want) => {
    expect(headingMorning(heading, want.startsWith("2026-01") ? "2026-01-02" : "2026-05-30")).toBe(want);
  });

  it("keeps prose excerpts verbatim and dated", () => {
    const { sources } = ingest({ ...base, events: sample.events, proseText: prose });
    const log = sources.filter((s) => s.kind === "prose");
    expect(log.length).toBeGreaterThan(7);
    for (const s of log) {
      expect(prose).toContain(s.text);
      expect(s.morning).toBe("2026-05-28");
    }
  });

  it("treats a plain line as a heading only when it just names a shift", () => {
    const near = "2026-05-30";
    expect(isShiftLine("Night shift 27 May 2026 to 28 May 2026", near)).toBe(true);
    expect(isShiftLine("Noche del 9 de octubre al 10 de octubre", near)).toBe(true);
    expect(isShiftLine("Guest in 7 leaves on the morning of 5 Aug", near)).toBe(false);
    expect(isShiftLine("AC off 5 Aug night", near)).toBe(false);
    expect(isShiftLine("Kamar 9 bayar pagi 5 Agustus", near)).toBe(false);
  });

  it("splits lines that start with a time", () => {
    const proseText = "Night shift 28 May to 29 May\n2340 lift ok\n0210 noise\n5am alarm";
    expect(ingest({ ...base, proseText }).sources.map((s) => [s.text, s.morning]))
      .toEqual([["2340 lift ok", "2026-05-29"], ["0210 noise", "2026-05-29"], ["5am alarm", "2026-05-29"]]);
  });

  it("keeps a line that introduces a list with its first bullet", () => {
    const split = (proseText: string) => ingest({ ...base, proseText }).sources.map((s) => s.text);
    expect(split("## Night of 29 May\n\nAll quiet.\n\nTo pass on:\n\n- Lift stuck.\n- Tap drips."))
      .toEqual(["All quiet.", "To pass on:\n\n- Lift stuck.", "- Tap drips."]);
    expect(split("## Night of 29 May\n\nTo pass on:")).toEqual(["To pass on:"]);
  });

  it("never shows the model a later entry, whatever the array order", async () => {
    let ids: string[] = [];
    await run(fake([], (s) => { ids = s.map((x) => x.id); }), { ...base, events: sample.events, proseText: prose, morningDate: "2026-05-29" });
    expect(ids).toContain("evt_0015");
    expect(ids).not.toContain("evt_0014");
    expect(ids).not.toContain("evt_0018");
  });
});

describe("reconciliation", () => {
  const leak = [
    event("a", "2026-05-27T01:00:00+08:00", "Leak near room 215."),
    event("b", "2026-05-29T01:00:00+08:00", "Leak near room 215 stopped.", { status: "resolved" }),
  ];
  const leakThread = thread([["a", "open", "Leak"], ["b", "resolved", "stopped"]]);

  it.each([
    ["2026-05-27", "new_tonight"], ["2026-05-28", "still_open"],
    ["2026-05-29", "newly_resolved"], ["2026-05-30", "resolved_earlier"],
  ])("on %s the leak is %s", async (morningDate, state) => {
    const out = await run(fake([leakThread]), { ...base, events: leak, morningDate });
    expect(out.items.map((i) => i.state)).toEqual([state]);
  });

  it("reopens a settled issue when it is disputed", async () => {
    const out = await run(
      fake([thread([["a", "open", "Not charged"], ["b", "resolved", "Charged"], ["c", "open", "disputes"]])]),
      { ...base, events: [
        event("a", "2026-05-27T01:00:00+08:00", "Not charged", { room: "312" }),
        event("b", "2026-05-28T01:00:00+08:00", "Charged", { room: "312", status: "resolved" }),
        event("c", "2026-05-29T01:00:00+08:00", "Guest disputes it", { room: "312" }),
      ] },
    );
    expect(out.items[0]).toMatchObject({ state: "still_open", priority: "pending" });
  });

  it("does not let another room's entry close an issue", async () => {
    const out = await run(fake([thread([["a", "open", "Aircon"], ["b", "resolved", "fixed"]])]), { ...base, events: [
      event("a", "2026-05-29T01:00:00+08:00", "Aircon broken", { room: "112" }),
      event("b", "2026-05-30T01:00:00+08:00", "Aircon fixed", { room: "118", status: "resolved" }),
    ] });
    expect(out.items.find((i) => i.refs.includes("a"))!.state).toBe("still_open");
  });

  it("counts an unresolved entry as open even when the model calls it background", async () => {
    const out = await run(fake([thread([["a", "info", "Not charged"], ["b", "open", "disputes"]])]), { ...base, events: [
      event("a", "2026-05-27T01:00:00+08:00", "Not charged", { room: "312" }),
      event("b", "2026-05-30T01:00:00+08:00", "Guest disputes it", { room: "312" }),
    ] });
    expect(out.items[0]!.state).toBe("still_open");
  });

  it("treats an open compliance entry as urgent even when the model does not", async () => {
    const out = await run(fake([thread([["a", "open", "not scanned"]])]), { ...base, events: [
      event("a", "2026-05-30T01:00:00+08:00", "Passport not scanned", { type: "compliance" }),
    ] });
    expect(out.items[0]).toMatchObject({ priority: "act", priorityReasons: ["legal_deadline"] });
  });

  it("keeps an issue open when its resolution is only assumed", async () => {
    const proseText = "## Night of 28 May\n\n- Wifi dropped, I assume it is fine now.";
    const out = await run(fake([thread([["log_L3", "assumed_resolved", "I assume it is fine now"]])]), { ...base, proseText });
    expect(out.items[0]).toMatchObject({ state: "still_open", priority: "pending" });
  });

  it("does not reopen a finished entry because of an unrelated doubt", async () => {
    const out = await run(fake([thread([["log_L3", "resolved", "all fine"]], {
      claims: [{ kind: "uncertainty", text: "No guest name is recorded.", sourceId: "log_L3", quote: "all fine" }],
    })]), { ...base, proseText: "## Night of 29 May\n\n- Late check-in, all fine." });
    expect(out.items[0]!.priority).toBe("fyi");
  });

  it("recognises small talk given as text, and still lists it", async () => {
    const client: ModelClient = { async extract() { return { output: { threads: [], smallTalk: ["Hi all!"] }, model: "fake" }; } };
    const out = await run(client, { ...base, proseText: "## Night of 29 May\n\nHi all!" });
    expect(out.items).toEqual([]);
    expect(out.omittedRoutine).toEqual(["log_L3"]);
  });

  it("does not accept a fault as small talk without a second look", async () => {
    const proseText = "## Night of 29 May\n\n- Safe jammed.\n- Bye! Coffee machine is broken.";
    const client: ModelClient = { async extract(_s, _l, followUp) {
      return { model: "fake", output: followUp
        ? { threads: [thread([["log_L4", "open", "Coffee machine is broken"]])], smallTalk: [] }
        : { threads: [thread([["log_L3", "open", "Safe jammed"]])], smallTalk: ["log_L4"] } };
    } };
    const out = await run(client, { ...base, proseText });
    expect(out.items.flatMap((i) => i.refs).sort()).toEqual(["log_L3", "log_L4"]);
  });

  it("accepts a room mismatch as urgent only when something contradicts the system", async () => {
    const urgency: Thread["urgency"] = ["occupancy_or_billing_mismatch"];
    const events = [
      event("in", "2026-05-27T01:00:00+08:00", "Checked in for 4 nights.", { type: "check_in", room: "205", status: "resolved" }),
      event("empty", "2026-05-29T01:00:00+08:00", "Bed not slept in, no luggage.", { room: "205" }),
      event("ac", "2026-05-29T02:00:00+08:00", "Aircon broken, out of order.", { room: "112" }),
    ];
    const out = await run(fake([
      thread([["in", "info", "Checked in"], ["empty", "open", "no luggage"]], { urgency }),
      thread([["ac", "open", "Aircon broken"]], { urgency }),
    ]), { ...base, events, proseText: "## Night of 28 May\n\n- 301 looks empty but the system says in-house." });
    expect(out.items.find((i) => i.refs.includes("empty"))!.priority).toBe("act");
    expect(out.items.find((i) => i.refs.includes("ac"))).toMatchObject({ priority: "pending", priorityReasons: [] });
    const prose = await run(fake([thread([["log_L3", "open", "looks empty"]], { urgency })]), { ...base, proseText: "## Night of 28 May\n\n- 301 looks empty but the system says in-house." });
    expect(prose.items[0]!.priority).toBe("act");
  });

  it("asks once more about entries the model skipped", async () => {
    const calls: string[][] = [];
    const client: ModelClient = { async extract(sources) {
      calls.push(sources.map((s) => s.id));
      const id = sources[0]!.id;
      return { output: { threads: [thread([[id, "open", "Safe"]], { urgency: ["guest_departure_at_risk"] })], smallTalk: [] }, model: "fake" };
    } };
    const out = await run(client, { ...base, events: ["a", "b"].map((id, i) => event(id, `2026-05-30T0${i}:00:00+08:00`, "Safe jammed")) });
    expect(calls).toEqual([["a", "b"], ["b"]]);
    expect(out.items.map((i) => i.priority)).toEqual(["act", "act"]);
  });

  it("does not read the time at the start of an entry as a room", async () => {
    const proseText = "Night shift 28 May to 29 May\n0145 lift stuck\n\nNight shift 29 May to 30 May\n2340 lift running again";
    const out = await run(fake([thread([["log_L2", "open", "lift stuck"], ["log_L5", "resolved", "lift running again"]])]), { ...base, proseText });
    expect(out.items.map((i) => i.state)).toEqual(["newly_resolved"]);
  });

  it("does not let the model close an entry whose status is open", async () => {
    const out = await run(fake([thread([["a", "resolved", "Safe jammed"]])]), { ...base, events: [event("a", "2026-05-30T01:00:00+08:00", "Safe jammed")] });
    expect(out.items[0]!.priority).toBe("pending");
  });
});

describe("grounding", () => {
  const one = [event("a", "2026-05-30T00:45:00+08:00", "Guest leaves tomorrow morning. Deposit SGD 100 unpaid.", { room: "309" }),
    event("z", "2026-05-30T01:00:00+08:00", "Smooth.", { guest: "Priya Nair", status: "resolved" })];
  const claim = (text: string, quote = "Deposit SGD 100 unpaid", sourceId = "a") => ({ kind: "fact" as const, text, quote, sourceId });

  it("drops claims with invented numbers, guests, quotes or sources", async () => {
    const out = await run(fake([thread([["a", "open", "unpaid"]], {
      claims: [claim("Deposit of SGD 100 is unpaid."), claim("Guest owes SGD 250."), claim("Priya Nair has not paid."),
        claim("Manager approved a waiver.", "approved by manager"), claim("Paid.", "Smooth.", "z")],
      action: "Collect SGD 900.",
    })]), { ...base, events: one });
    const item = out.items.find((i) => i.refs.includes("a"))!;
    expect(item.text).toBe("Deposit of SGD 100 is unpaid.");
    expect(item.flags.join()).toContain("4 generated statement(s)");
    expect(item.action).not.toContain("900");
  });

  it("flags an ambiguous 'tomorrow' instead of choosing a date", async () => {
    const out = await run(fake([thread([["a", "open", "unpaid"]])]), { ...base, events: one });
    expect(out.warnings.join()).toContain("2026-05-30 or 2026-05-31");
  });

  it("accepts an entry's own log date, but not as the meaning of 'tomorrow'", async () => {
    const events = [event("in", "2026-05-25T23:14:00+08:00", "Passport not scanned."), one[0]!];
    const out = await run(fake([
      thread([["in", "open", "not scanned"]], { claims: [claim("Not scanned at check-in on 25 May at 23:14.", "not scanned", "in")] }),
      thread([["a", "open", "unpaid"]], { claims: [claim("Guest leaves on 30 May.", "Guest leaves tomorrow morning")] }),
    ]), { ...base, events });
    expect(out.items.find((i) => i.refs.includes("in"))!.text).toContain("25 May");
    expect(out.items.find((i) => i.refs.includes("a"))!.text).not.toContain("30 May");
  });

  it("shows an entry the model skipped", async () => {
    const out = await run(fake([]), { ...base, events: one });
    expect(out.items.find((i) => i.refs.includes("a"))!.text).toBe(one[0]!.description);
  });

  it("does not claim that a prose entry names no room", async () => {
    const out = await run(fake([thread([["log_L3", "open", "sesak napas"]])]), { ...base, proseText: "## Malam 29 Mei\n\n- Tamu kamar 3 sesak napas." });
    expect(out.items[0]!.flags.join()).not.toContain("No room");
  });

  it("never sends embedded instructions to the model, and reports them", async () => {
    let ids: string[] = [];
    const out = await run(fake([], (s) => { ids = s.map((x) => x.id); }), { ...base, events: sample.events, proseText: prose });
    expect(ids).not.toContain("evt_0026");
    const item = out.items.find((i) => i.refs.includes("evt_0026"))!;
    expect(item.priority).toBe("pending");
    expect(item.flags.join()).toContain("not followed");
  });

  it.each(["Charge SGD 100 to the card.", "Prepare the invoice and process the SGD 100 deposit refund."])("does not present moving money as the next step: %s", async (action) => {
    const out = await run(fake([thread([["a", "open", "unpaid"]], { action })]), { ...base, events: one });
    expect(out.items.find((i) => i.refs.includes("a"))!.action).toContain("decide before any money is moved");
  });

  it("gives every ref a source", async () => {
    const out = await run(fake([]), { ...base, events: sample.events, proseText: prose });
    for (const ref of out.items.flatMap((i) => i.refs)) expect(out.sources[ref]?.text).toBeTruthy();
  });
});

describe("gaps worked out by code", () => {
  const sampleRun = (threads: Thread[], morningDate: string) => run(fake(threads), { ...base, events: sample.events, proseText: prose, morningDate });
  const flagsOf = (out: Handover, id: string) => out.items.find((i) => i.refs.includes(id))!.flags.join(" ");

  it("compares an unclear departure with the recorded length of stay", async () => {
    const out = await sampleRun([thread([["evt_0014", "open", "never collected"]])], "2026-05-30");
    const item = out.items.find((i) => i.refs.includes("evt_0014"))!;
    expect(item.flags.join()).toContain("2026-05-30 or 2026-05-31. The check-in entry says 4 nights from the night of 2026-05-26, which would end on 2026-05-30.");
    expect(item.refs).toContain("evt_0006");
  });

  it("works out a limit counted from check-in, and says when it cannot", async () => {
    const out = await sampleRun([thread([["evt_0003", "open", "not scanned"], ["evt_0009", "open", "could not be scanned"], ["evt_0019", "open", "backlog"]])], "2026-05-30");
    expect(flagsOf(out, "evt_0019")).toContain("Room 204: check-in was logged at 2026-05-25 23:14, so the 48-hour limit passed at 2026-05-27 23:14.");
    expect(flagsOf(out, "evt_0019")).toContain("Rooms 207, 210 and 211: no single check-in time is recorded");
  });

  it("reports planned times that passed without an outcome", async () => {
    const out = await sampleRun([], "2026-05-30");
    expect(flagsOf(out, "evt_0017")).toContain("2026-05-29 05:30, has passed");
    expect(out.items.find((i) => i.text.includes("208 房"))!.flags.join()).toContain("Both dates have passed");
    const later = [event("a", "2026-05-30T04:50:00+08:00", "Guest leaving 05:30."), event("b", "2026-05-30T05:40:00+08:00", "Guest left, invoice still to send.")];
    const known = await run(fake([thread([["a", "open", "leaving"], ["b", "open", "invoice"]])]), { ...base, events: later });
    expect(known.items[0]!.flags.join()).not.toContain("no outcome");
    const future = await run(fake([]), { ...base, events: [event("a", "2026-05-30T04:50:00+08:00", "Guest leaving 09:30.")] });
    expect(future.items[0]!.flags.join()).not.toContain("has passed");
  });

  it("gives every statement evidence that is really in its source", async () => {
    const claims = [{ kind: "fact" as const, text: "The deposit was never collected.", sourceId: "evt_0014", quote: "deposit was ... never re-attempted" }];
    const out = await sampleRun([thread([["evt_0014", "open", "never collected"]], { claims })], "2026-05-30");
    expect(out.items.find((i) => i.refs.includes("evt_0014"))!.text).toBe(claims[0]!.text);
    for (const item of out.items) {
      expect(item.statements.length).toBeGreaterThan(0);
      for (const e of item.statements.flatMap((s) => s.evidence)) {
        expect(item.refs).toContain(e.sourceId);
        for (const part of e.quote?.split(" ... ") ?? []) expect(out.sources[e.sourceId]!.text).toContain(part);
      }
    }
  });

  it("rejects a shortened quote whose parts are not in order", async () => {
    const claims = [{ kind: "fact" as const, text: "Wrong.", sourceId: "evt_0014", quote: "never re-attempted ... Guest checks out" }];
    const out = await sampleRun([thread([["evt_0014", "open", "never collected"]], { claims })], "2026-05-30");
    expect(out.items.find((i) => i.refs.includes("evt_0014"))!.text).not.toBe("Wrong.");
  });
});

describe("repeated requests", () => {
  const body = { ...base, events: [event("a", "2026-05-30T01:00:00+08:00", "Safe jammed")] };
  const counting = () => {
    const client = { calls: 0, async extract() { client.calls++; return { output: { threads: [thread([["a", "open", "Safe"]])], smallTalk: [] }, model: "fake" }; } };
    return client;
  };
  const send = async (client: ModelClient, store?: Store) =>
    (await (await createApp(client, store).request("/handover", { method: "POST", body: JSON.stringify(body) })).json()) as Handover;

  it("reuses an answer made by another instance", async () => {
    const client = counting();
    const store = memoryStore();
    const first = await send(client, store);
    const second = await send(client, store);
    expect(client.calls).toBe(1);
    expect(second.meta.cached).toBe(true);
    expect(second.items).toEqual(first.items);
  });

  it("asks the model once for simultaneous requests", async () => {
    const client = counting();
    const app = createApp(client);
    await Promise.all([1, 2, 3].map(() => app.request("/handover", { method: "POST", body: JSON.stringify(body) })));
    expect(client.calls).toBe(1);
  });

  it("still works when the store fails or holds something unusable", async () => {
    const broken: Store = { get: async () => { throw new Error("x"); }, set: async () => { throw new Error("x"); } };
    const corrupt: Store = { get: async () => ({ output: 1 }), set: async () => {} };
    for (const store of [broken, corrupt]) expect((await send(counting(), store)).items).toHaveLength(1);
  });
});

describe("API failures", () => {
  it("warns on an empty feed without calling the model", async () => {
    const out = await run({ extract: async () => { throw new Error("called"); } }, base);
    expect(out).toMatchObject({ items: [], sources: {}, warnings: ["No input received; verify the feed."] });
  });

  it("warns when the requested shift has no entries", async () => {
    const out = await run(fake([]), { ...base, morningDate: "2026-06-05", events: [event("a", "2026-05-30T01:00:00+08:00", "Open issue")] });
    expect(out.warnings.join()).toContain("No entries for the shift ending 2026-06-05");
  });

  it.each([
    ["malformed JSON", "{"],
    ["an impossible date", { ...base, morningDate: "2026-02-30" }],
    ["a bad timestamp", { ...base, events: [event("a", "yesterday", "x")] }],
    ["an impossible timestamp", { ...base, events: [event("a", "2026-02-30T01:00:00+08:00", "x")] }],
    ["a wrong field type", { ...base, proseText: 5 }],
    ["a missing field", { hotel, events: [], morningDate: "2026-05-30" }],
    ["null", null],
  ])("rejects %s with 400", async (_name, body) => {
    expect((await post(fake([]), body)).status).toBe(400);
  });

  it("reports a model failure as 503 with no items", async () => {
    const res = await post(
      { extract: async () => { throw new GenerationError("model_unavailable", "Down."); } },
      { ...base, events: [event("q", "2026-05-30T01:00:00+08:00", "Unique failure case")] },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty("items");
  });
});

describe("model attempts", () => {
  const ok = async () => "ok";
  const down = async () => { throw new Error("down"); };
  const hang = () => new Promise<string>(() => {});

  it("moves on after a failure", async () => { expect(await firstSuccess([down, ok], 1000, 2000)).toBe("ok"); });
  it("starts the next attempt when one is slow", async () => { expect(await firstSuccess([hang, ok], 10, 2000)).toBe("ok"); });
  it("fails when every attempt fails", async () => { await expect(firstSuccess([down, down], 10, 2000)).rejects.toThrow("down"); });
  it("stops at the time budget", async () => { await expect(firstSuccess([hang], 10, 30)).rejects.toThrow("too long"); });
});
