# Decisions

Started 2026-12-31 13:36 (UTC+7). Stopped: 2026-12-31 15:02.

## Built

- `POST /handover` and a browser view on the same backend.
- Ingestion of both formats, tracking across nights, evidence checks, structured logs, tests.

## Skipped

- **Storage.** The caller sends the full history each time, so there is no database. Repeated requests reuse the model's answer from Vercel's Runtime Cache.
- **Authentication and rate limiting.** The URL is public and can use up the model quota.
- **A second model pass** that checks whether each sentence follows from its quote. It would double quota use. The second look described below only covers entries that were left out.
- **React.** One form and one list did not need it.

## Reconciliation across nights

The model groups entries into issues and says whether each entry opens, resolves or only informs the issue. Code derives the state from those effects and the shift dates:

- Open, first seen this shift: `new_tonight`. Open, seen before: `still_open`.
- Closed this shift after being open earlier: `newly_resolved`. Closed before: `resolved_earlier`.
- A dispute after a settlement reopens the issue.

An entry whose own status is open always counts as open, whatever the model says. An entry naming only different rooms or guests cannot close an issue. Entries at or after 07:00 go to the next morning, so daytime entries are kept.

## Priority

The model proposes reasons why an issue is urgent, and code turns any accepted reason into `act`. Code adds a legal deadline to every open compliance entry. It rejects a room or billing mismatch unless the issue holds both a room status and a note that contradicts it. The other reasons are taken from the model, so a borderline case, such as the guest in 301 who felt unwell, can move between `act` and `pending` when another model answers.

## Grounding

1. The prose log is split by code, so excerpts are verbatim.
2. Each generated sentence must cite an entry in its issue and quote it exactly. Numbers and known guest names must appear in that issue's evidence. Failures are removed and flagged.
3. Entries the model skips or calls small talk get a second look from the fastest model. If they are skipped again, they are shown as written. Accepted small talk is still listed under closed or routine entries.
4. Some contradictions and gaps are worked out in code, so they do not depend on the model (`src/checks.ts`): an unclear "tomorrow", compared with the recorded length of stay; a limit counted from check-in; and a planned departure that passed with no recorded outcome.
5. Text aimed at the tool is withheld from the model and listed for review.
6. A next step that would move money is replaced with a request to decide.

Each item has `statements`: every generated or worked-out sentence with the source ID and the exact words it rests on, or a note that code worked it out. The browser view shows them above the original entries. General flags, such as "No room or guest is recorded", are only in `flags` and refer to the item's sources as a whole.

The next step is a suggestion, not a statement from the log, and is labelled so. Only its numbers and guest names are checked.

**What this does not catch:** a sentence with a real quote and correct numbers can still misstate what the quote means. For example, a model wrote that a guest may never have stayed, where the log only suggests an early checkout. The quoted words are one click away, but the check is not automatic.

## Model availability

The free Gemini tier was overloaded or out of quota during most of the build, so three models are tried. The next one starts when the previous one fails or takes over 25 s, and the first valid answer is used.

- `gemini-helium` and `gemini-4-hydrogen` passed every check `npm run eval` had at the time when they answered with the default settings, usually in 35 to 60 s. They were overloaded or out of quota later, so the final prompt has only been evaluated on the backup model.
- `gemini-3.5-flash-lite` usually takes 13 to 30 s including the second look, but judges less carefully. With the final code it passed all 45 checks on the sample in two runs. In earlier runs it often listed the parcel held for room 117 as FYI instead of pending, so that may return.
- On the deployed site a first request took about 50 s, because the two better models are tried first. A repeat took under 1 s.
- Identical requests reuse the first answer, so they stay consistent. Answers are kept for a week, or for an hour if they came from the backup model, so that a better one can replace them. The cache is regional and may drop entries early. An answer that is not cached may differ in wording and grouping.
- Cached answers contain guest details. Real use needs an agreed retention period.
- If all of them fail, the response is a 503.

## Limits on unseen input

- `npm run eval:unseen` runs three invented feeds: Indonesian; Malay and English in timed lines without headings; Spanish and Japanese with a negative timezone. The first run failed 11 of 21 checks. Unread month names let a later night's entry in, and a fire panel fault was not urgent. After general fixes it passed all 21 in five runs, on the backup model. The fixes were made against these feeds, so this shows the failures are gone, not how often new formats work.
- Shift headings are read with month names in twelve languages, ISO dates and Chinese or Japanese dates. Numeric dates such as 05/08 are not read, because day and month can be confused. Excerpts under an unread heading stay undated, with a warning, and may come from a later night.
- The instruction filter is a set of English patterns. For other languages it relies on the model noticing.
- Stay lengths, departure times and limits from check-in are read from common phrases in a few languages. Other phrasings are left to the model.
- "Tomorrow" is recognised in about ten languages. "Today" is not checked.
- Timezones must be offsets, not names such as Asia/Singapore.
- The Gemini free tier may use inputs to improve Google's products. That is acceptable for this public sample and not for real guest data, which needs a paid tier.

## AI use

- **Where it helped most:** writing and testing the whole slice quickly. Claude Code wrote the code, the tests and the first draft of this document. I chose Gemini and Vercel, asked for the public repo at the start, and set the priorities after the first deployment: a shared cache, removing filler items, then the browser view. AI also helped by reading the raw model answers when a check failed, which showed causes that the final handover hid.
- **A claim that was checked:** that an abort signal stops slow Gemini calls.
  - *Checked against:* a local server that never answers, then the real API.
  - *Command:* `npm run eval`, reading `ms` in the `model_attempt_failed` log lines.
  - *Result:* the local test passed, but with the real API one attempt ran for 190 s against a 90 s limit. The claim was wrong.
  - *Correction:* the limit is now enforced in our own code (commit `225b5a1`). In the next run slow attempts stopped at 90 s.

## Hours 3 to 6

1. The second verification pass, with a labelled set of messy logs in several languages.
2. Stored handovers, so a morning can be audited later.
3. Authentication, per-hotel limits and an alert when a hotel's feed is empty.

## What surprised me

How easily a real problem disappears without anything being invented. I expected made-up facts to be the main risk. Instead, the backup model marked the wifi complaint as resolved because the night staff wrote "I assume it sorted itself out", and filed the broken coffee machine under small talk because it was mentioned in a goodbye. Every quote was genuine, so the evidence checks passed.

That is why left-out entries now get a second look, and why an assumed resolution stays open.
