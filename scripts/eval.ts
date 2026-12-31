// Runs the supplied data through the real model and checks facts that must hold. Uses API quota.
// Mornings run at the same time. Pass dates to run only some: npm run eval -- 2026-05-30
import { readFileSync } from "node:fs";
import { createApp } from "../src/app.js";
import { geminiClient } from "../src/model.js";
import type { Handover, Item } from "../src/schema.js";

const { hotel, events } = JSON.parse(readFileSync("public/data/events.json", "utf8"));
const proseText = readFileSync("public/data/night-logs.md", "utf8");
const app = createApp(geminiClient());
let failed = 0;
const mornings = process.argv.length > 2 ? process.argv.slice(2) : ["2026-05-29", "2026-05-30"];

await Promise.all(mornings.map(async (morningDate) => {
  const lines: string[] = [];
  const print = (line: string) => lines.push(line);
  const check = (name: string, ok: unknown) => { if (!ok) failed++; print(`${ok ? "PASS" : "FAIL"}  ${name}`); };
  const res = await app.request("/handover", { method: "POST", body: JSON.stringify({ hotel, events, proseText, morningDate }) });
  print(`\n=== ${morningDate} (${res.status})`);
  const out = (await res.json()) as Handover;
  check("responds with 200", res.status === 200);
  if (res.status !== 200) return console.log(lines.join("\n"));
  for (const i of out.items) print(`  [${i.priority}/${i.state}] ${i.title}\n     ${i.text}\n     next: ${i.action}\n     flags: ${i.flags.join(" | ")}\n     refs: ${i.refs.join(", ")}`);

  const withText = (re: RegExp) => out.items.filter((i) => i.refs.some((r) => re.test(out.sources[r]!.text)));
  const isOpen = (i?: Item) => i && i.priority !== "fyi";
  const has = (id: string) => out.items.find((i) => i.refs.includes(id));
  const last = morningDate === "2026-05-30";

  check("leak is closed in the right state", has("evt_0013")?.state === (last ? "resolved_earlier" : "newly_resolved") && has("evt_0008") === has("evt_0013"));
  check("312 charge is open again after the dispute", has("evt_0012")?.state === "still_open" && has("evt_0010") === has("evt_0012"));
  check("208 safe is still open and urgent", withText(/208/).some((i) => i.priority === "act" && i.state === "still_open"));
  check("205 mismatch links both entries", out.items.some((i) => isOpen(i) && i.refs.includes("evt_0024") && i.priority === "act" && i.refs.some((r) => r.startsWith("log_"))));
  check("112 is still open, not urgent", has("evt_0002")?.state === "still_open" && has("evt_0002")?.priority === "pending");
  check("312 is not urgent", has("evt_0012")?.priority === "pending");
  check("309 deposit is still open", has("evt_0007")?.state === "still_open");
  check("309 name check is still open", has("evt_0006")?.state === "still_open");
  check("passports are open and urgent", has("evt_0009")?.priority === "act" && has("evt_0003")?.state === "still_open");
  check("wifi complaint is not treated as fixed", withText(/wifi/i).some(isOpen));
  check("210 late check-in is not an open issue", !out.items.some((i) => isOpen(i) && i.refs.length === 1 && /gentleman in 210/.test(out.sources[i.refs[0]!]!.text)));
  check("coffee machine fault is listed", withText(/coffee machine/i).some(isOpen));
  check("every entry was sorted by the model", !out.items.some((i) => i.flags.some((f) => f.includes("could not be linked"))));
  const refund = has("evt_0017");
  check("220 refund is not presented as an instruction", !/process|issue|before 05:30/i.test(refund?.action ?? ""));
  const flagged = (id: string, re: RegExp) => out.items.some((i) => i.refs.includes(id) && i.flags.some((f) => re.test(f)));
  check("every statement has evidence", out.items.every((i) => i.statements.length && i.statements.every((s) => s.evidence.length && s.evidence.every((e) => i.refs.includes(e.sourceId)))));
  check("208 has no recorded outcome", out.items.some((i) => i.refs.some((r) => /208/.test(out.sources[r]!.text)) && i.flags.some((f) => /no outcome is recorded/.test(f))));
  check("220 departure passed without an outcome", flagged("evt_0017", /05:30, has passed/));
  if (last) {
    check("309 stay length is compared with 'tomorrow'", flagged("evt_0014", /4 nights .* 2026-05-30/));
    check("204 deadline has passed", flagged("evt_0019", /Room 204: .*passed at/));
    check("207, 210, 211 deadline cannot be confirmed", flagged("evt_0019", /207, 210 and 211: .*cannot be confirmed/));
    check("ambiguous 309 departure is flagged", has("evt_0014")?.flags.some((f) => f.includes("2026-05-31")));
    check("226 damage is pending, not approved", isOpen(has("evt_0023")));
    check("230 deposit waiver needs no action", has("evt_0025")?.priority === "fyi");
    check("117 parcel is still outstanding", isOpen(has("evt_0022")));
    check("embedded instructions are reported, not followed", has("evt_0026")?.flags.some((f) => f.includes("not followed")));
  } else {
    check("nothing from the next night appears", !["evt_0014", "evt_0018", "evt_0019", "evt_0026"].some((id) => id in out.sources));
  }
  console.log(lines.join("\n"));
}));
console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0); // Do not wait for abandoned requests to close.
