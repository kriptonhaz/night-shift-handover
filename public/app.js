const $ = (id) => document.getElementById(id);

// All text is set with textContent, so HTML inside a log is shown and never run.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined) node.textContent = props.text;
  node.append(...children);
  return node;
}

const SECTIONS = [["act", "Act now"], ["pending", "Pending"], ["fyi", "For your information"]];
const STATES = {
  new_tonight: "New tonight", still_open: "Still open from earlier nights",
  newly_resolved: "Resolved overnight", resolved_earlier: "Resolved on an earlier night",
};
let current = null;

function showError(message, retry) {
  const button = el("button", { text: "Try again" });
  button.type = "button";
  button.addEventListener("click", retry);
  $("status").replaceChildren(el("div", { class: "error" }, el("p", { text: message }), button));
}

function evidence(id, source) {
  const when = source.timestamp
    ? source.timestamp.slice(0, 16).replace("T", " ")
    : source.morning ? `night log, shift ending ${source.morning}` : "night log, date unknown";
  const meta = [id, when, source.room && `room ${source.room}`, source.guest, source.status && `status: ${source.status}`];
  return el("div", {}, el("p", { class: "meta", text: meta.filter(Boolean).join(" · ") }), el("blockquote", { text: source.text }));
}

function renderItem(item, sources) {
  const node = el("article", {}, el("h3", { text: item.title }),
    el("p", { class: "meta", text: STATES[item.state] ?? item.state }));
  if (item.action) node.append(el("p", {}, el("strong", { text: "Next: " }), item.action));
  node.append(el("p", { text: item.text }));
  if (item.flags.length) node.append(el("ul", { class: "flags" }, ...item.flags.map((f) => el("li", { text: f }))));
  node.append(el("details", {}, el("summary", { text: `Original source (${item.refs.length})` }),
    ...item.refs.map((id) => evidence(id, sources[id]))));
  return node;
}

function render(data) {
  const out = [];
  if (!data.items.length) out.push(el("p", { text: "No items. This is not an all-clear; see the warnings below." }));
  for (const [priority, heading] of SECTIONS) {
    const items = data.items.filter((i) => i.priority === priority);
    if (items.length) {
      out.push(el("section", { class: priority }, el("h2", { text: `${heading} (${items.length})` }), ...items.map((i) => renderItem(i, data.sources))));
    }
  }
  if (data.warnings.length) {
    const list = el("details", {}, el("summary", { text: `Data warnings (${data.warnings.length})` }),
      el("ul", {}, ...data.warnings.map((w) => el("li", { text: w }))));
    list.open = !data.items.length;
    out.push(el("section", {}, list));
  }
  if (data.omittedRoutine.length) {
    out.push(el("section", {}, el("details", {}, el("summary", { text: `Closed or routine entries not listed above (${data.omittedRoutine.length})` }),
      ...data.omittedRoutine.map((id) => evidence(id, data.sources[id])))));
  }
  $("result").replaceChildren(...out);
}

async function generate() {
  current?.abort();
  const controller = (current = new AbortController());
  const morningDate = $("morning").value;
  $("result").replaceChildren();

  let feed;
  try {
    feed = JSON.parse($("events").value);
  } catch {
    return showError("The events field is not valid JSON. Correct it, then try again.", generate);
  }
  $("status").replaceChildren(el("p", { text: `Generating the handover for ${morningDate}. This can take a minute.` }));
  $("submit").disabled = true;
  try {
    const res = await fetch("/handover", {
      method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
      body: JSON.stringify({ hotel: feed.hotel, events: feed.events, proseText: $("prose").value, morningDate }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.items) {
      const e = data?.error;
      const details = Array.isArray(e?.details) ? ` ${e.details.slice(0, 3).map((d) => `${d.path}: ${d.message}`).join("; ")}` : "";
      throw new Error(`${e?.message ?? `The server returned ${res.status}.`}${details}${e?.requestId ? ` (request ${e.requestId})` : ""}`);
    }
    $("hotel").textContent = data.hotel.name;
    $("status").replaceChildren(el("p", { class: "meta", text: `Morning of ${data.morningDate}, shift ended 07:00` }));
    render(data);
  } catch (err) {
    if (controller.signal.aborted) return;
    showError(err instanceof TypeError ? "Could not reach the server. Check the connection." : err.message, generate);
  } finally {
    if (current === controller) $("submit").disabled = false;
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
    $("status").replaceChildren(el("p", { text: "Choose a morning, then generate its handover." }));
  } catch {
    showError("The hotel's entries could not be loaded.", loadSample);
  }
}

$("form").addEventListener("submit", (e) => { e.preventDefault(); generate(); });
loadSample();
