# Sponsor the Wait

![Sponsor the Wait](docs/cover.png)

Some rescue pets find a home in a week. Others wait three months or more. In 14,993 past PetFinder.my listings, 28% were still waiting after 100 days. Every one of those days costs the rescuer money for food, litter, deworming and vet checks.

Sponsor the Wait turns that wait into a clear, fair fundraising ask.

- **Rescuers** describe a pet. A small model estimates how long the pet is likely to stay in care and what that costs. That becomes the campaign goal, and the rescuer gets a share link.
- **Donors** see pets most likely to wait longest first, with a progress bar toward each pet's care budget. RM 5 is about one day of food.
- **Listing fixes** show the rescuer which changes (more photos, a fuller description, a video) go with shorter waits, and how much care money each could save.
- **A goal guard** holds any campaign that asks for more than 2.5x the model's estimate for a quick human check. Raising the daily cost cannot unlock a padded goal: custom costs count only up to 1.5x the defaults.
- **A sponsor match** lets a partner pool match gifts 1:1 for pets with a 50%+ chance of a 100+ day wait, until the pool runs out.
- **Monthly sponsors and days of care.** Every gift is shown as days of care, and donors see how many days they have funded.
- **Only confirmed gifts count.** A gift starts a payment at a gateway (a Billplz adapter in `worker/gateway.js`). The campaign total moves only when the gateway's signed callback says the bill is paid, and every visitor sees the same total (Cloudflare D1). **The public demo runs in test mode:** no gateway account is connected and no money moves; a test checkout sends the same signed callback a gateway would.
- **Fail closed.** A shared link opens with its gift buttons off. They turn on only when the server confirms the link is signed and its goal is within the guard. A tampered link, a held goal, a busy server (429), a server error or no server at all keep them off, with a notice saying why.

Pets, pictures, earlier gifts and the sponsor pool in the demo are made up. Pet pictures are drawings.

Live demo (Cloudflare Workers, signed links): https://sponsor-the-wait.sharmakartikey54.workers.dev/
GitHub Pages copy (redirects to the live app, since links cannot be checked without the server): https://kartikey54.github.io/sponsor-the-wait/
Kaggle notebook: https://www.kaggle.com/code/kartikey54sharma/sponsor-the-wait-adoption-wait-model

## Try it in 60 seconds

1. Open the demo and click **Start a campaign**. Change any detail: the wait and budget update as you type.
2. Raise Photos to 6 and watch the listing fixes and the budget move.
3. Type a goal of RM 4,000. The guard holds it. Max out the daily costs: it still holds.
4. Set a fair goal, create the share link, give RM 10 and simulate the payment. The shared total moves only when the signed confirmation arrives.
5. Edit one character of the goal in the link, or open it offline: the gift buttons stay off.

![Donor feed](docs/feed.png)
![Campaign builder](docs/create.png)
![Goal guard](docs/guard.png)
![Campaign page](docs/campaign.png)
![Architecture](docs/architecture.png)

## Why it is cheap to run

The app and the model (a JSON file of decision trees, 47 KB compressed) are static files, and the model runs in the visitor's browser. A tiny Cloudflare Worker signs and checks campaign links and keeps a small ledger of confirmed gifts (Cloudflare D1, free plan). No paid AI call. Campaign details travel inside the signed share link.

| Per 1,000 active users a month | Cost |
|---|---|
| Hosting (GitHub Pages or Cloudflare Pages free tier) | US$0 |
| Inference (client-side) | US$0 |
| Data transfer, about 1 GB | US$0 free tier, under US$0.10 on a paid CDN |
| Payment fees (taken by the gateway from each donation) | FPX online banking is a flat fee per gift: RM 0.75 at Billplz, RM 1.00 at ToyyibPay (official pricing pages, checked 2026-12-22). That is 7.5% of a RM 10 gift and under 4% of a RM 20 gift. Cards: 1.5%. |

Expected funds per 1,000 active users a month (assumptions to test in a pilot, not measured). Anchor: the 2025 M+R Benchmarks study (US) reports donation page conversion of about 8% (mobile) to 11% (desktop). If one in four visitors opens a campaign page, about 2 to 3% of users give.

| Scenario | Share who donate | Average gift | Raised | Cost (hosting + fees) |
|---|---|---|---|---|
| Low | 1% | RM 10 | RM 100 | about RM 8 (10 gifts x RM 0.75 FPX) |
| Base | 3% | RM 20 | RM 600 | about RM 23 |
| High | 5% | RM 30 | RM 1,500 | about RM 38 |

## Validation charts

![Validation charts](docs/validation_charts.png)

## How the model works

```mermaid
flowchart LR
  A[PetFinder.my adoption data<br>14,993 listings] --> B[Features a rescuer can type<br>age, breed, photos, health, fee, text]
  B --> C[Bag-of-words text score<br>logistic regression]
  B --> D[Gradient boosted trees<br>5 wait classes]
  C --> D
  D --> E[model.json 212 KB]
  E --> F[Browser: expected days in care]
  F --> G[Care budget = days x daily cost + vet check]
  G --> H[Campaign goal + goal guard]
  F --> I[Donor feed ranked by long-wait chance]
  F --> J[Listing fixes: what-if re-scoring]
```

Validation is 5-fold cross-validation **grouped by rescuer**, so no rescuer appears in both training and test folds. Out-of-fold results:

| Model | AUC (100+ day wait) | Quadratic kappa | MAE (days) |
|---|---|---|---|
| Predict class shares | 0.50 | 0.00 | 41.0 |
| Hand rule (no photo or age over 2 years) | n/a | 0.07 | 41.1 |
| Logistic regression (codes as numbers) | 0.67 | 0.26 | 39.0 |
| Logistic regression (codes one-hot) | 0.70 | 0.31 | 37.9 |
| **Gradient boosting + text score (shipped)** | **0.75** | **0.37** | **36.5** |
| Ablation, not shipped: + rescuer's total listings | 0.77 | 0.38 | 36.0 |

Across folds the long-wait AUC is 0.754 +/- 0.014. The ablation row adds how many listings the rescuer has in the whole dataset: it is the strongest single input, but it counts listings posted later (future information that grouped CV cannot catch) and would be self-reported in the app, so we dropped it and accept the lower score.

- **Does the feed put the right pets first?** Of the pets the model ranks in its top 10%, 65% really waited 100+ days (top 20%: 58%), against 28% overall.
- **Calibration:** the long-wait probability is within 2 points of the observed rate in every bin with 1,000+ listings, and within 5 points in every bin (worst: 0.74 predicted, 0.70 observed).
- **Listing fixes** are checked on held-out rows with the fold model that did not see them: 5+ photos lowers the predicted wait by 3.6 days on average (raising it for 4%), a video by 1.7, an 80+ distinct-word description by 1.7. `desc_words` counts distinct words, so filler text does not help.
- **Budget sensitivity:** if the 100+ day class means 100 days instead of 120, the median budget falls 9%; at 180 days it rises 29%. The feed ranking does not change.
- Tried in side runs, not in the notebook: extra features (non-ASCII share, second breed, photos per pet) gave no gain (AUC within 0.001).

Full error analysis (by species, age, photo count and rescuer size) is in the notebook.

One honest finding: vaccinated and spayed pets *look* slower to adopt in this data. They are also much older (median 7 and 12 months, against 2 months for unvaccinated and unspayed pets), and older pets wait longer. The app does not suggest those as "fixes". It only suggests changes the model links with shorter waits.

## Where the money goes

Gifts are paid at a payment gateway and counted only when the gateway's signed callback confirms them (`/api/gift` creates a pending payment, `/api/webhook/billplz` checks the Billplz X-Signature, amount and state, and moves it once from pending to paid). The live adapter is written to Billplz's published API but **not connected**: the public demo runs in test mode, where `/api/test/pay` builds the same signed callback with a separate test key and runs it through the same check. No money moves. A rescuer can also add their own payment page; gifts there are not counted. Rescuer verification, the feed's earlier gifts and the sponsor pool are simulated.

## Cost, measured on Cloudflare Workers (free plan)

`wrangler.toml` deploys `web/` as Workers static assets (free and unmetered) plus a small Worker (`worker/index.js`) for the API: `/api/campaign` re-scores the pet with the same `model.js`, applies the goal guard server-side, picks the campaign id and signs the link with HMAC-SHA256; `/api/verify` checks a link and returns the confirmed total; `/api/gift`, `/api/webhook/billplz` and `/api/test/pay` run the payment ledger. A goal edited in a signed link fails verification and its gift buttons stay off; so do they whenever the check cannot run. Writes are rate limited to 20 a minute per IP. (The load test below predates the ledger.)

`bench/load.mjs` sent 1,000 simulated visitors (every static file, 40% open a signed campaign, 10% create one). Worker CPU time comes from the Cloudflare GraphQL analytics API (`bench/cf_analytics.py`). Raw outputs (two runs, the second on the final build): `bench/run-2026-12-17*.json`, `bench/analytics-2026-12-17*.json`.

| Per 1,000 visitors | Measured |
|---|---|
| Static file requests (free, unmetered) | 7,000 |
| Worker requests (free plan allows 100,000 a day) | 501 |
| Worker CPU per request | 0.6 ms median; p99 2.3 ms and 5.0 ms in two runs (free plan limit 10 ms) |
| Data per first visit (brotli) | 64 KB |
| Errors / rate-limited | 0 / 0 |
| API latency (one client) | 33 ms median, 105 ms p95 |
| **Cost** | **US$0**; at Workers Paid rates (US$0.30 per million requests, US$0.02 per million CPU ms) about US$0.0002 |

At this mix the free plan covers about 200,000 visitors a day. Past the daily limit the API returns 429: new links are unsigned, every campaign link opens with gifts held until the server answers again, and static pages keep loading.

## Run it

```bash
python3 -m venv .venv && .venv/bin/pip install pandas scikit-learn pytest
# put the Kaggle competition data under ../data/petfinder-adoption-prediction/
OUT_DIR=web/data .venv/bin/python ml/pipeline.py   # trains, validates, exports model.json (about 1 minute)
.venv/bin/python -m pytest -q tests                # validation sanity checks
node --test tests/*.test.js                         # browser model matches sklearn to 1e-5, edge cases, link gate, callback signatures
npx wrangler d1 execute sponsor-the-wait --local --file worker/schema.sql
npx wrangler dev --var DEV:1                        # app + API at http://localhost:8787 (test gateway, dev keys)
BASE=http://localhost:8787/ node tests/e2e/app.e2e.mjs   # browser checks: tampered/429/offline/held links stay closed, 60-second walk-through, mirror redirect
npx wrangler deploy && node bench/load.mjs https://<your-worker>.workers.dev 1000
```

## Layout

- `ml/pipeline.py`: data prep, grouped validation, baselines, calibration, error analysis, export. The Kaggle notebook is built from this file.
- `web/`: the app. `model.js` is the model and fundraising math, with no dependencies.
- `worker/`: the API (`index.js`), the gateway adapter and callback signatures (`gateway.js`), the ledger schema (`schema.sql`).
- `tests/`: parity between sklearn and the browser, edge cases, link tampering, the fail-closed link gate, callback signatures, bot checks; `tests/e2e/` runs the same flows in a real browser.

## Limits

- The model learns patterns, not causes. A single pet's estimate can be off by about a month.
- Days for the "100+ days" class are set to 120 for budgeting, which is modest.
- On the Workers deployment links are HMAC-signed; on the static mirror they carry only a checksum. Rescuer identity is not verified in the demo: on PetFinder.my only a listing's owner could start its campaign.
- Data: the historical PetFinder.my Adoption Prediction dataset hosted on Kaggle. The app never queries the live PetFinder.my site.

MIT licensed.
