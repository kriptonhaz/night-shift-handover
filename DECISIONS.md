# Decisions

Started 2026-12-31 13:36 (UTC+7). Stopped: _to fill in_.

## Built

- `POST /handover` and a browser view on the same backend.
- Ingestion of both formats, tracking across nights, evidence checks, structured logs, tests.

## Skipped

- **Storage.** The caller sends the full history each time, so there is no database. Repeated requests reuse the model's answer from Vercel's Runtime Cache.
- **Authentication and rate limiting.** The URL is public and can use up the model quota.
- **A second model pass** that checks whether each sentence follows from its quote. It would double quota use.
- **React.** One form and one list did not need it.

## Reconciliation across nights

The model groups entries into issues and says whether each entry opens, resolves or only informs the issue. Code derives the state from those effects and the shift dates:

- Open, first seen this shift: `new_tonight`. Open, seen before: `still_open`.
- Closed this shift after being open earlier: `newly_resolved`. Closed before: `resolved_earlier`.
- A dispute after a settlement reopens the issue.

An entry whose own status is open always counts as open, whatever the model says. An entry naming only different rooms or guests cannot close an issue. Entries at or after 07:00 go to the next morning, so daytime entries are kept.

## Grounding

1. The prose log is split by code, so excerpts are verbatim.
2. Each generated sentence must cite an entry in its issue and quote it exactly. Numbers and known guest names must appear in that issue's evidence. Failures are removed and flagged.
3. Entries the model skips or calls small talk get a second look from the fastest model. If they are skipped again, they are shown as written. Accepted small talk is still listed under closed or routine entries.
4. "Tomorrow" written during a night shift is flagged with both possible dates.
5. Text aimed at the tool is withheld from the model and listed for review.
6. A next step that would move money is replaced with a request to decide.

**What this does not catch:** a sentence with a real quote and correct numbers can still misstate what the quote means. The source is one click away, but the check is not automatic.

## Model availability

The free Gemini tier was overloaded or out of quota during most of the build, so three models are tried. The next one starts when the previous one fails or takes over 25 s, and the first valid answer is used.

- `gemini-helium` and `gemini-4-hydrogen` passed every check in `npm run eval` for a morning when they answered with the default settings, usually in 35 to 60 s.
- `gemini-3.5-flash-lite` answers in about 10 s but groups less carefully. In some runs it listed the parcel held for room 117 as FYI instead of pending.
- Identical requests reuse the first answer, so they stay consistent. Answers are kept for a week, or for an hour if they came from the backup model, so that a better one can replace them. The cache is regional and may drop entries early. An answer that is not cached may differ in wording and grouping.
- Cached answers contain guest details. Real use needs an agreed retention period.
- If all of them fail, the response is a 503.

## Limits on unseen input

- Shift headings are read in English month names, ISO dates and Chinese dates. Other headings leave excerpts undated, with a warning.
- The instruction filter is a set of English patterns. For other languages it relies on the model noticing.
- "Tomorrow" is recognised in English, Chinese and Malay/Indonesian.
- Timezones must be offsets, not names such as Asia/Singapore.
- The Gemini free tier may use inputs to improve Google's products. That is acceptable for this public sample and not for real guest data, which needs a paid tier.

## AI use

- **Where it helped most:** _to fill in by the author._
- **A claim that was checked:** the AI-written Gemini call relied on an abort signal to stop slow attempts, and the AI said this worked after a local test. The `npm run eval` log disproved it: with a 90 s limit, one attempt ended after 190 s. The time limit is now enforced in our own code. In the next run every slow attempt stopped at 90 s. Fixed in "Handle overloaded models and tighten state rules".

## Hours 3 to 6

1. The second verification pass, with a labelled set of messy logs in several languages.
2. Shared cache and stored handovers, so a morning can be audited later.
3. Authentication, per-hotel limits and an alert when a hotel's feed is empty.

## What surprised me

_To fill in by the author._
