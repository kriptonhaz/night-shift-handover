const $ = (id) => document.getElementById(id);

// All text is set with textContent, so HTML inside a log is shown and never run.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  const { text, ...rest } = props;
  for (const [name, value] of Object.entries(rest)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  node.append(...children);
  return node;
}

const SECTIONS = [["act", "Act now"], ["pending", "Pending"], ["fyi", "For your information"]];
const STATES = {
  new_tonight: "New tonight", still_open: "Still open from earlier nights",
  newly_resolved: "Resolved overnight", resolved_earlier: "Resolved on an earlier night",
};
const REASONS = {
  guest_safety: "A guest's safety or wellbeing may be at risk.",
  active_property_damage: "Property damage may be ongoing.",
  safety_or_security_fault: "A safety or security system may not be working.",
  guest_departure_at_risk: "A guest may not be able to leave on time.",
  legal_deadline: "A legal or compliance deadline applies.",
  occupancy_or_billing_mismatch: "The room status or the bill may be wrong.",
  payment_due_before_departure: "A payment is due before the guest leaves.",
};
let current = null;

/* Dates */

const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayLabel = (iso, options = { weekday: "short", day: "numeric", month: "short", year: "numeric" }) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" }).replace(",", "");

/** The time in the hotel's timezone, as a UTC number so that it can be formatted without conversion. */
function hotelTime(timestamp, timezone) {
  const [, sign, h, m] = /^([+-])(\d\d):(\d\d)$/.exec(timezone) ?? [null, "+", 0, 0];
  return Date.parse(timestamp) + (sign === "-" ? -1 : 1) * (Number(h) * 60 + Number(m)) * 60_000;
}

/** Offers every morning the events span, so a night with no events can still be chosen. */
function renderDays() {
  let mornings = [];
  try {
    const { hotel, events } = JSON.parse($("events").value);
    // A shift ends at 07:00; anything later belongs to the next morning.
    mornings = events.map((e) => hotelTime(e.timestamp, hotel.timezone) - 7 * 3_600_000 + DAY).filter(Number.isFinite);
  } catch { /* Submitting reports invalid input. The date field still works. */ }
  const days = [];
  if (mornings.length) {
    const last = Date.parse(isoDay(mornings.reduce((a, b) => Math.max(a, b))));
    const first = Math.max(Date.parse(isoDay(mornings.reduce((a, b) => Math.min(a, b)))), last - 6 * DAY);
    for (let t = first; t <= last; t += DAY) days.push(isoDay(t));
  }
  $("days").replaceChildren(...days.map((date) => {
    const button = el("button", { type: "button", "data-date": date },
      el("span", { text: dayLabel(date, { weekday: "short" }) }), " ",
      el("span", { text: dayLabel(date, { day: "numeric", month: "short" }) }));
    button.addEventListener("click", () => { $("morning").value = date; markDay(); generate(); });
    return button;
  }));
  markDay();
}

function markDay() {
  for (const b of $("days").children) b.setAttribute("aria-pressed", String(b.dataset.date === $("morning").value));
}

/* Handover */

function evidence(id, source, timezone) {
  if (!source) return el("p", { text: `Entry ${id} is missing from the response.` });
  let when = source.morning ? `Night log, shift ending ${dayLabel(source.morning)}` : "Night log, date unknown";
  if (source.timestamp) {
    const local = new Date(hotelTime(source.timestamp, timezone)).toISOString();
    when = `${dayLabel(local.slice(0, 10))}, ${local.slice(11, 16)}`;
  }
  const meta = [when, source.room && `Room ${source.room}`, source.guest, source.type?.replaceAll("_", " "),
    source.status && `Status: ${source.status}`, id].filter(Boolean);
  // The language of an entry is unknown, so it must not inherit "en".
  return el("div", { class: "evidence" },
    el("p", { class: "meta" }, ...meta.flatMap((text) => [el("span", { text }), " "])),
    el("blockquote", { text: source.text, lang: "", dir: "auto" }));
}

function row(name, label, ...content) {
  return el("div", { class: `row ${name}` }, el("p", { class: "label", text: label }), el("div", {}, ...content));
}

function renderItem(item, id, sources, timezone) {
  const urgent = item.priority === "act";
  const node = el("article", { id }, el("h3", { text: item.title }),
    el("p", { class: `state ${item.state}`, text: STATES[item.state] ?? item.state }));
  const what = row("what", "What happened", el("p", { text: item.text }));
  if (item.priorityReasons.length) {
    node.append(row("why", "Why urgent", ...item.priorityReasons.map((r) => el("p", { text: REASONS[r] ?? r.replaceAll("_", " ") }))));
  }
  if (urgent) node.append(what);
  if (item.action) node.append(row("next", "Suggested next step", el("p", { text: item.action })));
  if (item.flags.length) node.append(row("flags", "To check", el("ul", {}, ...item.flags.map((text) => el("li", { text })))));
  const count = `${item.refs.length} original ${item.refs.length === 1 ? "entry" : "entries"}`;
  node.append(el("details", {}, el("summary", { text: urgent ? count : `What happened, with ${count}` }),
    ...(urgent ? [] : [what]), basis(item.statements), el("h4", { text: "Original entries" }), ...item.refs.map((ref) => evidence(ref, sources[ref], timezone))));
  return node;
}

/** Pairs every sentence with the words it rests on, so a misreading can be spotted. */
function basis(statements) {
  return el("div", { class: "basis" }, el("h4", { text: "What each statement rests on" }), el("ul", {}, ...statements.map((s) =>
    el("li", {}, el("p", { text: s.text }), ...s.evidence.map(({ sourceId, quote }) => {
      const words = quote ? [el("q", { text: quote, lang: "", dir: "auto" })] : [el("span", { text: "Time and room of the entry" })];
      return el("p", { class: "muted" }, ...words, el("span", { text: ` ${sourceId}` }));
    }), ...(s.kind === "check" ? [el("p", { class: "muted", text: "Worked out by the service from these entries." })] : [])))));
}

function notice(title, lines) {
  return el("section", { class: "notice" }, el("h2", { text: title }), ...lines.map((text) => el("p", { text })));
}

function render(data, timezone) {
  const items = data.items.map((item, i) => ({ item, id: `item-${i + 1}` }));
  const groups = SECTIONS.map(([priority, heading]) => ({ priority, heading, list: items.filter(({ item }) => item.priority === priority) }));
  const out = [el("h2", { class: "morning", text: `Morning of ${dayLabel(data.morningDate, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}` }),
    el("p", { class: "muted", text: "Covers entries up to the end of the shift at 07:00." })];

  // The server repeats item flags as "title: flag". Only an exact repeat is left out here.
  const onItems = new Set(data.items.flatMap((i) => i.flags.map((f) => `${i.title}: ${f}`)));
  const warnings = data.warnings.filter((w) => !onItems.has(w));
  if (!items.length) out.push(notice("No items. This is not an all-clear.", warnings.length ? warnings : ["Check that the night's entries were received."]));
  else if (warnings.length) out.push(notice("Check the data behind this handover", warnings));

  if (items.length) {
    out.push(el("nav", { class: "counts", "aria-label": "Summary" }, ...groups.map(({ priority, heading, list }) =>
      el(list.length ? "a" : "span", { class: priority, ...(list.length && { href: `#${priority}` }) },
        el("strong", { text: list.length }), " ", el("span", { text: heading })))));
    const urgent = groups[0].list;
    if (urgent.length > 1) {
      out.push(el("ul", { class: "index", "aria-label": "Act now, in short" },
        ...urgent.map(({ item, id }) => el("li", {}, el("a", { href: `#${id}`, text: item.title })))));
    }
  }
  for (const { priority, heading, list } of groups) {
    if (list.length) {
      out.push(el("section", { id: priority, class: `group ${priority}` }, el("h2", { text: `${heading} (${list.length})` }),
        ...list.map(({ item, id }) => renderItem(item, id, data.sources, timezone))));
    }
  }
  if (data.omittedRoutine.length) {
    out.push(el("details", { class: "routine" }, el("summary", { text: `Closed or routine entries not listed above (${data.omittedRoutine.length})` }),
      ...data.omittedRoutine.map((id) => evidence(id, data.sources[id], timezone))));
  }
  out.push(el("p", { class: "muted foot", text: `${data.meta?.model ? "An AI model drafted the wording. Check the original entries before you act on it. " : ""}Request ID: ${data.meta?.requestId ?? "none"}` }));
  $("result").replaceChildren(...out);
  return groups.map(({ heading, list }) => `${heading}: ${list.length}`).join(". ");
}

/* Requests */

function showError(title, message, retry) {
  const button = el("button", { type: "button", text: "Try again" });
  button.addEventListener("click", () => {
    $("submit").focus({ preventScroll: true }); // This button is about to be removed.
    retry();
  });
  $("status").replaceChildren(el("div", { class: "error" }, el("h2", { text: title }), el("p", { text: message }), button));
  $("status").scrollIntoView({ block: "nearest" }); // The input data may push it off a phone screen.
}

/** Shows real elapsed time. The server reports no progress, so none is implied. */
function showWaiting(morningDate) {
  const started = Date.now();
  // Not announced each second: the surrounding region is live.
  const elapsed = el("p", { class: "elapsed", role: "timer", "aria-live": "off" });
  const slow = el("p", { class: "muted", text: "This can take up to a minute." });
  const tick = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    elapsed.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} elapsed`;
    if (s === 60) slow.textContent = "This is taking longer than usual. Still waiting for the server.";
  };
  tick();
  $("status").replaceChildren(el("div", { class: "waiting" },
    el("p", { text: `Generating the handover for ${dayLabel(morningDate)}.` }), elapsed, slow));
  $("status").scrollIntoView({ block: "nearest" });
  return setInterval(tick, 1000);
}

async function request(body, signal) {
  const res = await fetch("/handover", { method: "POST", headers: { "content-type": "application/json" }, signal, body })
    .catch(() => { throw new Error("Could not reach the server. Check the connection."); });
  const data = await res.json().catch(() => null);
  if (res.ok && Array.isArray(data?.items)) return data;
  const e = data?.error;
  const details = Array.isArray(e?.details) ? ` ${e.details.slice(0, 3).map((d) => `${d.path}: ${d.message}`).join("; ")}` : "";
  const requestId = e?.requestId ?? res.headers.get("x-request-id");
  throw new Error(`${e?.message ?? (res.ok ? "The server's answer could not be read." : `The server returned ${res.status}.`)}${details}${requestId ? ` (request ${requestId})` : ""}`);
}

async function generate() {
  const morningDate = $("morning").value;
  let feed = null;
  try {
    feed = JSON.parse($("events").value);
  } catch { /* Reported below. */ }
  const body = JSON.stringify({ hotel: feed?.hotel, events: feed?.events, proseText: $("prose").value, morningDate });
  if (current?.body === body) return; // The same request is already running.

  current?.controller.abort();
  current = null;
  $("result").replaceChildren();
  if (feed === null || typeof feed !== "object") {
    $("input").open = true;
    return showError("No handover was generated", "The events field is not valid JSON. Correct it, then try again.", generate);
  }
  const mine = (current = { body, controller: new AbortController() });
  const timer = showWaiting(morningDate);
  try {
    const data = await request(body, mine.controller.signal);
    if (current !== mine) return;
    const counts = render(data, feed.hotel.timezone);
    $("hotel").textContent = data.hotel.name;
    $("status").replaceChildren(el("p", { class: "sr-only", text: data.items.length ? `Handover ready. ${counts}.` : "The handover has no items. This is not an all-clear." }));
  } catch (err) {
    if (current !== mine) return;
    showError(`No handover for ${dayLabel(morningDate)}`,
      err instanceof TypeError ? "The server answered, but the handover could not be displayed." : err.message, generate);
  } finally {
    clearInterval(timer);
    if (current === mine) current = null;
  }
}

async function loadSample() {
  $("status").replaceChildren(el("p", { text: "Loading the hotel's entries." }));
  try {
    const [events, prose] = await Promise.all(["/data/events.json", "/data/night-logs.md"].map(async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error();
      return res.text();
    }));
    $("events").value = events;
    $("prose").value = prose;
    $("hotel").textContent = JSON.parse(events).hotel.name;
    renderDays();
    $("status").replaceChildren(el("p", { text: "Choose a morning to generate its handover." }));
  } catch {
    showError("Entries not loaded", "The hotel's entries could not be loaded.", loadSample);
  }
}

$("form").addEventListener("submit", (e) => { e.preventDefault(); generate(); });
$("morning").addEventListener("input", markDay);
$("events").addEventListener("input", renderDays);
loadSample();
