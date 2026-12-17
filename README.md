# Sponsor the Wait

Some rescue pets find a home in a week. Others wait three months or more. Every one of those days costs the rescuer money for food, litter, deworming and vet checks.

Sponsor the Wait turns that wait into a clear, fair fundraising ask.

- **Rescuers** describe a pet. A small model estimates how long the pet is likely to stay in care and what that costs. That becomes the campaign goal, and the rescuer gets a share link.
- **Donors** see pets most likely to wait longest first, with a progress bar toward each pet's care budget. RM 5 is about one day of food.
- **Listing fixes** show the rescuer which changes (more photos, a fuller description, a video) go with shorter waits, and how much care money each could save.
- **A goal guard** holds any campaign that asks for more than 2.5x the model's estimate for a quick human check.

Live demo: https://kartikey54.github.io/sponsor-the-wait/
Kaggle notebook: https://www.kaggle.com/code/kartikey54sharma/sponsor-the-wait-adoption-wait-model

![Donor feed](docs/feed.png)
![Campaign builder](docs/create.png)

## Why it is cheap to run

Everything is static files. The model is a 212 KB JSON file of decision trees, and it runs in the visitor's browser. There is no server, no database and no paid AI call. Campaign details travel inside the share link.

| Per 1,000 active users a month | Cost |
|---|---|
| Hosting (GitHub Pages or Cloudflare Pages free tier) | US$0 |
| Inference (client-side) | US$0 |
| Data transfer, about 1 GB | US$0 free tier, under US$0.10 on a paid CDN |
| Payment fees (taken by the gateway from each donation) | about 3% of funds |

Expected funds per 1,000 active users a month (assumptions to test in a pilot, not measured):

| Scenario | Share who donate | Average gift | Raised | Cost (hosting + fees) |
|---|---|---|---|---|
| Low | 1% | RM 10 | RM 100 | about RM 3 |
| Base | 3% | RM 20 | RM 600 | about RM 18 |
| High | 5% | RM 30 | RM 1,500 | about RM 45 |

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
| Logistic regression | 0.69 | 0.26 | 38.9 |
| **Gradient boosting + text score (shipped)** | **0.77** | **0.38** | **36.1** |

The long-wait probability is calibrated within 6 points in every bin with 100+ listings. Full error analysis (by species, age, photo count and rescuer size) is in the notebook.

One honest finding: vaccinated and spayed pets *look* slower to adopt in this data. They are also much older (median 7 and 12 months, against 2 months for unvaccinated and unspayed pets), and older pets wait longer. The app does not suggest those as "fixes". It only suggests changes the model links with shorter waits.

## Where the money goes

Donations go straight to the rescuer or shelter through a payment link (PetFinder.my's donation gateway, or a shelter's own). The app never holds money. In this demo, payments, rescuer verification and sponsor matching are **simulated**; donations are stored only in your browser.

## Run it

```bash
python3 -m venv .venv && .venv/bin/pip install pandas scikit-learn pytest
# put the Kaggle competition data under ../data/petfinder-adoption-prediction/
OUT_DIR=web/data .venv/bin/python ml/pipeline.py   # trains, validates, exports model.json (about 1 minute)
.venv/bin/python -m pytest -q tests                # validation sanity checks
node --test tests/*.test.js                         # browser model matches sklearn to 1e-5, edge cases
cd web && python3 -m http.server 8000               # open http://localhost:8000
```

## Layout

- `ml/pipeline.py`: data prep, grouped validation, baselines, calibration, error analysis, export. The Kaggle notebook is built from this file.
- `web/`: the app. `model.js` is the model and fundraising math, with no dependencies.
- `tests/`: parity between sklearn and the browser, edge cases, link tampering, bot checks.

## Limits

- The model learns patterns, not causes. A single pet's estimate can be off by about a month.
- Days for the "100+ days" class are set to 120 for budgeting, which is modest.
- Share links carry a checksum that catches edits; production links should be signed by the server.
- Data: the historical PetFinder.my Adoption Prediction dataset hosted on Kaggle. The app never queries the live PetFinder.my site.

MIT licensed.
