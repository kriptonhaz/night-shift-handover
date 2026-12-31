# Night-shift handover

Turns a hotel's structured events and free-text night logs into an action-first handover for the morning manager. Every item links to the original entry behind it.

- Browser view: https://night-shift-handover-kappa.vercel.app
- API: `POST https://night-shift-handover-kappa.vercel.app/handover`

## Run it

Needs Node 22 and a Gemini API key from [AI Studio](https://aistudio.google.com).

```sh
npm install
cp .env.example .env   # then set GEMINI_API_KEY
npm run dev            # http://localhost:3000
```

```sh
npm test               # no key or network needed
npm run typecheck
npm run eval           # runs 29 and 30 May through the real model; uses quota. Add a date to run one morning.
npm run eval:unseen    # three invented feeds in other languages and layouts; uses quota
```

## Call it

Run this from the repo root. It needs `jq`. A first answer can take up to a minute.

```sh
BASE=https://night-shift-handover-kappa.vercel.app   # or http://localhost:3000
jq -n --slurpfile d public/data/events.json --rawfile p public/data/night-logs.md \
  '{hotel: $d[0].hotel, events: $d[0].events, proseText: $p, morningDate: "2026-05-30"}' |
curl -sS "$BASE/handover" -H 'content-type: application/json' -d @-
```

| Status | Meaning |
|---|---|
| 200 | A handover. An empty feed also returns 200, with a warning. |
| 400, 413 | Invalid or oversized input. `error.details` names the fields. |
| 503 | The model failed or is not configured. No handover was made. |

Design and limits: [DECISIONS.md](DECISIONS.md). Working rules: [AGENTS.md](AGENTS.md).
