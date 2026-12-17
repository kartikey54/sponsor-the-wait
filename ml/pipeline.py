# %% [markdown]
# # Sponsor the Wait: the model behind the fundraising app
#
# A pet that waits months for a home costs its rescuer money every day: food, litter, deworming, vet checks.
# This notebook trains a small model on the PetFinder.my adoption data that predicts how long a listed pet
# is likely to wait. The app turns that prediction into three fundraising tools:
#
# 1. **A care budget** for each pet (predicted days in care x daily cost). That becomes the campaign goal.
# 2. **A goal guard**: a campaign that asks for far more than the model's budget is flagged for review.
# 3. **A donor feed** that puts pets most likely to wait longest at the top, and "profile fixes"
#    that show the rescuer how many care days (and ringgit) a better listing may save.
#
# Everything here exports to one JSON file that runs in the browser, so inference costs nothing.

# %%
import json, os, re, glob, math, time, warnings
warnings.filterwarnings('ignore')
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import cohen_kappa_score, roc_auc_score, brier_score_loss, log_loss
from sklearn.model_selection import StratifiedGroupKFold

SEED = 42
OUT = os.environ.get("OUT_DIR", ".")


def find_train():
    pats = [
        "/kaggle/input/**/train/train.csv",
        os.path.join(os.path.dirname(__file__) if "__file__" in globals() else ".", "../../data/**/train/train.csv"),
        "../data/**/train/train.csv", "data/**/train/train.csv",
    ]
    for p in pats:
        hits = glob.glob(p, recursive=True)
        if hits:
            return hits[0]
    raise FileNotFoundError("train.csv not found")


TRAIN = find_train()
df = pd.read_csv(TRAIN)
print(TRAIN, df.shape)

# %% [markdown]
# ## Target
# `AdoptionSpeed` is 0 (same day) to 4 (no adoption after 100 days). For budgeting we map each class to a
# representative number of days in care. Class 4 has no upper bound; we use 120 days, a deliberately
# modest value, and say so in the app.

# %%
CLASS_DAYS = [0.5, 4.0, 19.0, 60.0, 120.0]
print(df.AdoptionSpeed.value_counts(normalize=True).sort_index().round(3))

# %% [markdown]
# ## Features
# Only fields a rescuer can type into a form about this one pet. No photo pixels (a photo count is used), no external calls.
# Text: a tiny bag-of-words logistic model scores the description; its out-of-fold score is a feature.
#
# Not shipped: `rescuer_listings` (how many listings the rescuer has in the whole dataset). It is the single strongest
# input, but it counts listings posted *after* this one (future information that grouped CV cannot catch), and in the
# app it would be self-reported, so a rescuer could move the budget by typing a different number. We report it only
# as an ablation row below.
#
# `desc_words` counts *distinct* real words (2+ letters), so padding a description with repeated filler does not
# lower the predicted wait.

# %%
TOKEN_RE = re.compile(r"[a-z]+")
FEATURES = [
    "Type", "Age", "Breed1", "is_mixed", "Gender", "Color1", "Color2", "MaturitySize", "FurLength",
    "Vaccinated", "Dewormed", "Sterilized", "Health", "Quantity", "Fee", "State", "VideoAmt", "PhotoAmt",
    "desc_words", "has_name", "text_score",
]
ABLATION = FEATURES + ["rescuer_listings"]  # leaky, reported only for comparison


def tokens(text):
    return set(TOKEN_RE.findall(str(text).lower() if isinstance(text, str) else ""))


def base_features(d):
    f = pd.DataFrame(index=d.index)
    for c in ["Type", "Age", "Breed1", "Gender", "Color1", "Color2", "MaturitySize", "FurLength", "Vaccinated",
              "Dewormed", "Sterilized", "Health", "Quantity", "Fee", "State", "VideoAmt", "PhotoAmt"]:
        f[c] = d[c].astype(float)
    f["is_mixed"] = ((d.Breed1 == 307) | ((d.Breed2 != 0) & (d.Breed2 != d.Breed1))).astype(float)
    f["desc_words"] = d.Description.fillna("").map(lambda s: len([w for w in tokens(s) if len(w) > 1])).astype(float)
    f["has_name"] = d.Name.fillna("").map(lambda s: float(len(str(s).strip()) > 0 and "no name" not in str(s).lower()))
    if "RescuerID" in d:
        f["rescuer_listings"] = d.groupby("RescuerID").RescuerID.transform("count").astype(float)
    else:
        f["rescuer_listings"] = 1.0
    return f


X0 = base_features(df)
y = df.AdoptionSpeed.values
y_long = (y == 4).astype(int)
groups = df.RescuerID.values

# vocabulary: most frequent words, fixed size so it ships in the browser
VOCAB_SIZE = 400
from collections import Counter
cnt = Counter()
for s in df.Description.fillna(""):
    cnt.update(sorted(tokens(s)))  # sorted: same vocabulary on every run (set order depends on PYTHONHASHSEED)
STOP = {"the", "a", "and", "to", "is", "of", "in", "for", "her", "his", "he", "she", "it", "with", "i", "be"}
VOCAB = [w for w, c in sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0])) if w not in STOP and len(w) > 1][:VOCAB_SIZE]
VIDX = {w: i for i, w in enumerate(VOCAB)}


def bow(texts):
    M = np.zeros((len(texts), len(VOCAB)), dtype=np.float32)
    for r, s in enumerate(texts):
        for w in tokens(s):
            j = VIDX.get(w)
            if j is not None:
                M[r, j] = 1.0
    return M


B = bow(df.Description.fillna("").tolist())
print("vocab", len(VOCAB), "bow", B.shape)

# %% [markdown]
# ## Validation design
# Rescuers post many pets and write similar listings, so a random split leaks. We use **5-fold
# StratifiedGroupKFold grouped by RescuerID**: no rescuer appears in both train and validation.
# The text score is produced out-of-fold inside each training fold (nested), so it never sees validation rows.

# %%
cv = StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=SEED)
folds = list(cv.split(X0, y, groups))


def text_model():
    return LogisticRegression(C=0.3, max_iter=2000)


def add_text_score(train_idx, apply_idx):
    """Fit the text LR on train_idx (with inner OOF for train rows) and score apply_idx."""
    inner = StratifiedGroupKFold(n_splits=4, shuffle=True, random_state=SEED)
    oof = np.zeros(len(train_idx))
    for a, b in inner.split(train_idx, y_long[train_idx], groups[train_idx]):
        m = text_model().fit(B[train_idx[a]], y_long[train_idx[a]])
        oof[b] = m.decision_function(B[train_idx[b]])
    m = text_model().fit(B[train_idx], y_long[train_idx])
    return oof, m.decision_function(B[apply_idx]), m


def gbm():
    return GradientBoostingClassifier(n_estimators=120, max_depth=3, learning_rate=0.08, subsample=0.8,
                                      random_state=SEED)


def expected_days(P):
    return P @ np.array(CLASS_DAYS)


def qwk(a, b):
    return cohen_kappa_score(a, b, weights="quadratic")


def fit_cuts(score, y_true):
    """Ordinal cut points on expected days chosen on training data to maximise QWK (coordinate search)."""
    qs = np.quantile(score, np.cumsum(np.bincount(y_true, minlength=5))[:-1] / len(y_true))
    cuts = list(qs)
    for _ in range(2):
        for i in range(4):
            lo = cuts[i - 1] if i else score.min()
            hi = cuts[i + 1] if i < 3 else score.max()
            best = (qwk(y_true, np.digitize(score, cuts)), cuts[i])
            for c in np.linspace(lo, hi, 25)[1:-1]:
                t = cuts.copy(); t[i] = c
                k = qwk(y_true, np.digitize(score, t))
                if k > best[0]:
                    best = (k, c)
            cuts[i] = best[1]
    return cuts


rows = []
fold_models = []
oof_abl_P = np.zeros((len(df), 5))
oof_P = np.zeros((len(df), 5))
oof_lr_P = np.zeros((len(df), 5))
oof_lr1h_P = np.zeros((len(df), 5))
from sklearn.compose import ColumnTransformer
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.pipeline import make_pipeline
CATS = ["Breed1", "State", "Color1", "Color2", "Gender", "MaturitySize", "FurLength", "Vaccinated", "Dewormed", "Sterilized", "Health"]


def lr_onehot():
    """Stronger linear baseline: codes such as breed and state one-hot encoded, numbers standardised."""
    num_cols = [c for c in FEATURES if c not in CATS]
    ct = ColumnTransformer([("cat", OneHotEncoder(handle_unknown="ignore", min_frequency=20), CATS),
                            ("num", StandardScaler(), num_cols)])
    return make_pipeline(ct, LogisticRegression(max_iter=3000, C=0.5))
oof_cls = np.zeros(len(df), dtype=int)
t0 = time.time()
for k, (tr, va) in enumerate(folds):
    Xtr, Xva = X0.iloc[tr].copy(), X0.iloc[va].copy()
    oof_t, va_t, _ = add_text_score(tr, va)
    Xtr["text_score"], Xva["text_score"] = oof_t, va_t
    m = gbm().fit(Xtr[FEATURES], y[tr])
    P_tr = m.predict_proba(Xtr[FEATURES])
    P = m.predict_proba(Xva[FEATURES])
    oof_P[va] = P
    cuts = fit_cuts(expected_days(P_tr), y[tr])
    oof_cls[va] = np.digitize(expected_days(P), cuts)
    # logistic baseline on the same features (standardised)
    mu, sd = Xtr[FEATURES].mean(), Xtr[FEATURES].std().replace(0, 1)
    lr = LogisticRegression(max_iter=3000, C=1.0).fit((Xtr[FEATURES] - mu) / sd, y[tr])
    oof_lr_P[va] = lr.predict_proba((Xva[FEATURES] - mu) / sd)
    oof_lr1h_P[va] = lr_onehot().fit(Xtr[FEATURES], y[tr]).predict_proba(Xva[FEATURES])
    # ablation: the same model plus the leaky rescuer_listings count (not shipped)
    oof_abl_P[va] = gbm().fit(Xtr[ABLATION], y[tr]).predict_proba(Xva[ABLATION])
    fold_models.append((m, Xva))
    print(f"fold {k}: n_va={len(va)} qwk={qwk(y[va], oof_cls[va]):.3f} t={time.time()-t0:.0f}s")

# %% [markdown]
# ## Results vs baselines (out-of-fold, grouped by rescuer)

# %%
prior = np.bincount(y, minlength=5) / len(y)


def report(name, P, cls=None):
    days_true = np.array(CLASS_DAYS)[y]
    if P is None:  # rule baselines give a class only, no probabilities
        return {"model": name, "auc_long_wait": None, "brier_long_wait": None, "logloss_5class": None,
                "mae_days": round(float(np.mean(np.abs(np.array(CLASS_DAYS)[cls] - days_true))), 2), "qwk": round(qwk(y, cls), 4)}
    ed = expected_days(P)
    r = {
        "model": name,
        "auc_long_wait": round(roc_auc_score(y_long, P[:, 4]), 4) if P[:, 4].std() > 0 else 0.5,
        "brier_long_wait": round(brier_score_loss(y_long, P[:, 4]), 4),
        "logloss_5class": round(log_loss(y, np.clip(P, 1e-6, 1)), 4),
        "mae_days": round(float(np.mean(np.abs(ed - days_true))), 2),
        "qwk": round(qwk(y, cls), 4) if cls is not None else None,
    }
    return r


rule_P = np.tile(prior, (len(y), 1))
# simple hand rule baseline: no photos or age > 24 months -> long wait class prior shifted
rule_cls = np.where((X0.PhotoAmt == 0) | (X0.Age > 24), 4, 2)
results = [
    report("prior (predict class shares)", rule_P, np.full(len(y), 4)),
    report("hand rule: no photo or age>24m -> long wait", None, rule_cls),
    report("logistic regression (raw codes)", oof_lr_P, np.digitize(expected_days(oof_lr_P), fit_cuts(expected_days(oof_lr_P), y))),
    report("logistic regression (one-hot codes)", oof_lr1h_P, np.digitize(expected_days(oof_lr1h_P), fit_cuts(expected_days(oof_lr1h_P), y))),
    report("gradient boosting + text score (shipped)", oof_P, oof_cls),
]
abl = report("ablation, NOT shipped: + rescuer_listings (leaky)", oof_abl_P,
             np.digitize(expected_days(oof_abl_P), fit_cuts(expected_days(oof_abl_P), y)))
res = pd.DataFrame(results)
print(res.to_string(index=False))
print(pd.DataFrame([abl]).to_string(index=False))
print("note: LR and ablation cut points are fit on their own OOF scores (optimistic); shipped GBM cuts are fit per training fold.")

# %% [markdown]
# ## Does the feed put the right pets first?
# The donor feed sorts by the chance of a 100+ day wait. Of the pets the model ranks in its top 10% / 20%,
# how many really waited 100+ days, against the 28% base rate? (Out-of-fold.)

# %%
order = np.argsort(-oof_P[:, 4])
base_rate = float(y_long.mean())
lift = []
for frac in (0.1, 0.2, 0.3):
    top = order[: int(frac * len(order))]
    lift.append({"top_share": frac, "observed_long_wait_rate": round(float(y_long[top].mean()), 3),
                 "base_rate": round(base_rate, 3), "lift": round(float(y_long[top].mean()) / base_rate, 2)})
lift = pd.DataFrame(lift)
print(lift.to_string(index=False))

# %% [markdown]
# ## How much does the days-per-class assumption move the budget?
# AdoptionSpeed is a class, not a number of days, so the budget depends on the day value given to each class.
# The open-ended class 4 matters most. We recompute every out-of-fold budget with other choices.
# The feed ranking uses the class-4 probability only, so it does not change at all.

# %%
sens = []
base_b = expected_days(oof_P)
for name, cd in {"shipped (120 for 100+ days)": CLASS_DAYS, "class 4 = 100 days": [0.5, 4, 19, 60, 100],
                 "class 4 = 180 days": [0.5, 4, 19, 60, 180], "midpoints (1, 4, 19, 60, 150)": [1, 4, 19, 60, 150]}.items():
    alt = oof_P @ np.array(cd, dtype=float)
    sens.append({"mapping": name, "median_expected_days": round(float(np.median(alt)), 1),
                 "median_change_vs_shipped": f"{100 * (np.median(alt) / np.median(base_b) - 1):+.0f}%"})
sens = pd.DataFrame(sens)
print(sens.to_string(index=False))

# %% [markdown]
# ## Calibration of the long-wait probability
# Donors see "likely to wait 100+ days", so this probability must mean what it says.

# %%
bins = np.linspace(0, 1, 11)
idx = np.digitize(oof_P[:, 4], bins) - 1
calib = []
for b in range(10):
    m = idx == b
    if m.sum() >= 30:
        calib.append({"bin": f"{bins[b]:.1f}-{bins[b+1]:.1f}", "n": int(m.sum()),
                      "predicted": round(float(oof_P[m, 4].mean()), 3), "observed": round(float(y_long[m].mean()), 3)})
calib = pd.DataFrame(calib)
print(calib.to_string(index=False))

# %% [markdown]
# ## Error analysis
# Where is the model weakest? We slice the out-of-fold error by species, age, photos and rescuer size.

# %%
ed = expected_days(oof_P)
err = pd.DataFrame({
    "species": np.where(df.Type == 1, "dog", "cat"),
    "age": pd.cut(df.Age, [-1, 3, 12, 36, 999], labels=["0-3m", "4-12m", "1-3y", "3y+"]),
    "photos": pd.cut(df.PhotoAmt, [-1, 0, 2, 5, 99], labels=["0", "1-2", "3-5", "6+"]),
    "rescuer": pd.cut(X0.rescuer_listings, [0, 1, 5, 50, 1e9], labels=["1 listing", "2-5", "6-50", "50+"]),
    "abs_err_days": np.abs(ed - np.array(CLASS_DAYS)[y]),
    "long": y_long, "p_long": oof_P[:, 4],
})
slices = []
for col in ["species", "age", "photos", "rescuer"]:
    for v, g in err.groupby(col, observed=True):
        auc = roc_auc_score(g.long, g.p_long) if g.long.nunique() > 1 else float("nan")
        slices.append({"slice": f"{col}={v}", "n": len(g), "long_wait_rate": round(g.long.mean(), 3),
                       "auc": round(auc, 3), "mae_days": round(g.abs_err_days.mean(), 1)})
slices = pd.DataFrame(slices)
print(slices.to_string(index=False))

# %% [markdown]
# ## Do "profile fixes" move the prediction the right way?
# The app suggests fixes (more photos, longer description, a video). We check on held-out rows, with the
# model of the fold that did not see them, that each fix lowers the predicted wait on average, and how often it
# would raise it.

# %%
final_text = text_model().fit(B, y_long)
Xall = X0.copy()
_, _, _ = None, None, None
oof_text_all = np.zeros(len(df))
for tr, va in folds:
    m = text_model().fit(B[tr], y_long[tr])
    oof_text_all[va] = m.decision_function(B[va])
Xall["text_score"] = oof_text_all
final = gbm().fit(Xall[FEATURES], y)
final_cuts = fit_cuts(expected_days(oof_P), y)  # cut points from out-of-fold predictions, not in-sample

FIXES = {
    "photos to 5": lambda d: d.assign(PhotoAmt=np.maximum(d.PhotoAmt, 5)),
    "vaccinated": lambda d: d.assign(Vaccinated=1.0),
    "dewormed": lambda d: d.assign(Dewormed=1.0),
    "sterilised": lambda d: d.assign(Sterilized=1.0),
    "description 80+ words": lambda d: d.assign(desc_words=np.maximum(d.desc_words, 80)),
    "add a video": lambda d: d.assign(VideoAmt=np.maximum(d.VideoAmt, 1)),
}
fix_rows = []
for name, f in FIXES.items():
    d_parts, ch_parts = [], []
    for fm, Xva in fold_models:  # each fold's model on its own held-out rows
        Xf = f(Xva.copy())
        ch_parts.append((Xf[FEATURES] != Xva[FEATURES]).any(axis=1).values)
        d_parts.append(expected_days(fm.predict_proba(Xf[FEATURES])) - expected_days(fm.predict_proba(Xva[FEATURES])))
    changed, d_ed = np.concatenate(ch_parts), np.concatenate(d_parts)
    fix_rows.append({"fix": name, "rows_affected": int(changed.sum()),
                     "mean_days_change": round(float(d_ed[changed].mean()), 2) if changed.any() else 0,
                     "share_that_raise_wait": round(float((d_ed[changed] > 0.5).mean()), 3) if changed.any() else 0})
fixes = pd.DataFrame(fix_rows)
print(fixes.to_string(index=False))
print("These are model associations, not causal effects. The app words them as 'listings like this tend to wait less'.")
print("Median age (months) by Vaccinated (1 yes, 2 no, 3 unsure):", df.groupby("Vaccinated").Age.median().to_dict())
print("Median age (months) by Sterilized:", df.groupby("Sterilized").Age.median().to_dict())
print("Vaccinated/sterilised pets are older, and older pets wait longer, so the app never suggests these as fixes.")

# %% [markdown]
# ## Goal guard (sanity check, not a detection benchmark)
# A campaign goal far above the model's care budget is a common sign of padding.
# We have no labelled fraud data, so this only checks the threshold choice: how often would an honest goal
# with realistic spread (lognormal, sigma 0.35) be held? Inflated goals are simulated at 3x to 10x, so they
# are caught by construction; that number is shown only to confirm the code path.
# In the app, the guard base is the budget at the rescuer's own daily costs, but those custom costs can lift it
# to at most 1.5x the budget at default costs. So a rescuer cannot unlock a padded goal by raising the daily cost.

# %%
rng = np.random.default_rng(SEED)
DAILY = np.where(df.Type == 1, 6.0, 4.0) * df.Quantity.clip(1, 5)  # RM per day, editable in the app
budget = expected_days(oof_P) * DAILY + 150  # +RM150 one-off vet check, editable
honest = budget * rng.lognormal(0, 0.35, len(df))
inflated = budget * rng.uniform(3, 10, len(df))
GUARD = 2.5
guard = {"threshold_x_budget": GUARD,
         "false_flag_rate_honest": round(float((honest > GUARD * budget).mean()), 4),
         "catch_rate_inflated": round(float((inflated > GUARD * budget).mean()), 4)}
print(guard)

# %% [markdown]
# ## Export the model for the browser
# Trees are written as flat arrays. The JavaScript evaluator in the app reproduces `predict_proba`;
# a parity test in the repo checks the two agree to 1e-5 on 500 synthetic rows.

# %%
def export_tree(t):
    tr = t.tree_
    return {"f": tr.feature.tolist(), "t": [round(float(v), 6) for v in tr.threshold],
            "l": tr.children_left.tolist(), "r": tr.children_right.tolist(),
            "v": [round(float(v[0][0]), 8) for v in tr.value]}


init_raw = final._raw_predict_init(Xall[FEATURES].iloc[:1])[0].tolist()
model = {
    "version": 1, "features": FEATURES, "class_days": CLASS_DAYS, "init": init_raw,
    "lr": final.learning_rate, "trees": [[export_tree(final.estimators_[i, k]) for k in range(5)]
                                          for i in range(final.estimators_.shape[0])],
    "cuts": [round(float(c), 4) for c in final_cuts],
    "text": {"vocab": VOCAB, "coef": [round(float(c), 5) for c in final_text.coef_[0]],
             "intercept": round(float(final_text.intercept_[0]), 5)},
    "guard": GUARD,
}
os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, "model.json"), "w") as fh:
    json.dump(model, fh, separators=(",", ":"))
metrics = {"results": results, "ablation": abl, "feed_lift": lift.to_dict("records"),
           "class_days_sensitivity": sens.to_dict("records"), "calibration": calib.to_dict("records"), "slices": slices.to_dict("records"),
           "fixes": fixes.to_dict("records"), "guard": guard, "n_rows": int(len(df)),
           "n_rescuers": int(df.RescuerID.nunique()), "cv": "StratifiedGroupKFold(5) by RescuerID"}
with open(os.path.join(OUT, "metrics.json"), "w") as fh:
    json.dump(metrics, fh, indent=1)
# parity sample for the JS test: synthetic rows (no competition records leave this notebook)
prng = np.random.default_rng(7)
lo, hi = Xall[FEATURES].min().values, Xall[FEATURES].max().values
synth = pd.DataFrame(prng.uniform(lo, hi, size=(500, len(FEATURES))).round(3), columns=FEATURES)
synth_desc = [" ".join(prng.choice(VOCAB, size=int(prng.integers(0, 40)))) for _ in range(500)]
par = {"X": synth.values.tolist(), "P": final.predict_proba(synth).round(8).tolist(),
       "desc": synth_desc, "text": final_text.decision_function(bow(synth_desc)).round(6).tolist()}
with open(os.path.join(OUT, "parity.json"), "w") as fh:
    json.dump(par, fh)
print("model.json KB:", round(os.path.getsize(os.path.join(OUT, "model.json")) / 1024, 1))

# %% [markdown]
# ## Cost per 1,000 active users
# The app is static files (HTML, JS, this model JSON). Inference runs on the visitor's device.
# See the writeup for the funds-raised side of the table.

# %%
import gzip
raw = open(os.path.join(OUT, "model.json"), "rb").read()
print(f"model.json: {len(raw)/1024:.0f} KB raw, {len(gzip.compress(raw))/1024:.0f} KB gzipped")
# Measured on the live Cloudflare Workers deployment (repo bench/): a cold visit downloads about 64 KB (brotli),
# static files never run Worker code, and only the two /api calls (sign, verify) count as Worker requests.
# See the README section "Cost, measured on Cloudflare Workers" and bench/ for the 1,000-user runs and Worker CPU time.
print("inference: US$0 (client-side), hosting: US$0 on the Workers free plan, database: none")

# %% [markdown]
# ## Charts
# The same validation results as above, as pictures: fold-to-fold spread, calibration, confusion matrix,
# where the model is weaker, what the what-if fixes do, and which inputs matter (permutation importance
# on held-out rows of one fold).

# %%
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from sklearn.inspection import permutation_importance
from sklearn.metrics import confusion_matrix

fold_auc = [roc_auc_score(y_long[va], oof_P[va, 4]) for _, va in folds]
fold_qwk = [qwk(y[va], oof_cls[va]) for _, va in folds]
print(f"long-wait AUC by fold: mean {np.mean(fold_auc):.3f}, std {np.std(fold_auc):.3f}  {np.round(fold_auc, 3).tolist()}")
print(f"QWK by fold: mean {np.mean(fold_qwk):.3f}, std {np.std(fold_qwk):.3f}")

fig, ax = plt.subplots(2, 3, figsize=(16, 9.5))
a = ax[0, 0]
a.plot([0, 1], [0, 1], ls="--", c="#999", lw=1)
a.plot(calib.predicted, calib.observed, "o-", c="#2f6f5e")
for _, r in calib.iterrows():
    a.annotate(f"n={r.n}", (r.predicted, r.observed), textcoords="offset points", xytext=(4, -10), fontsize=7, color="#666")
a.set(title="Calibration: chance of a 100+ day wait", xlabel="predicted", ylabel="observed", xlim=(0, 1), ylim=(0, 1))

a = ax[0, 1]
cm = confusion_matrix(y, oof_cls, labels=range(5))
cmn = cm / cm.sum(axis=1, keepdims=True)
a.imshow(cmn, cmap="Greens", vmin=0, vmax=1)
for i in range(5):
    for j in range(5):
        a.text(j, i, f"{cmn[i, j]:.2f}", ha="center", va="center", fontsize=8, color="black" if cmn[i, j] < .6 else "white")
a.set(title="Confusion matrix (row-normalised, out-of-fold)", xlabel="predicted AdoptionSpeed", ylabel="true AdoptionSpeed",
      xticks=range(5), yticks=range(5))

a = ax[0, 2]
a.bar(range(5), fold_auc, color="#2f6f5e")
a.axhline(np.mean(fold_auc), c="#d9572b", ls="--", lw=1)
a.set(title=f"Long-wait AUC by rescuer-grouped fold\nmean {np.mean(fold_auc):.3f} +/- {np.std(fold_auc):.3f}",
      ylim=(0.6, 0.85), xticks=range(5), xlabel="fold")

a = ax[1, 0]
s = slices.dropna(subset=["auc"])
a.barh(s.slice, s.auc, color=["#d9572b" if v < 0.74 else "#2f6f5e" for v in s.auc])
a.axvline(res.auc_long_wait.dropna().iloc[-1], c="#333", ls="--", lw=1)
a.set(title="Long-wait AUC by slice (dashed = overall)", xlim=(0.6, 0.85))
a.tick_params(axis="y", labelsize=8)

a = ax[1, 1]
fx = fixes.sort_values("mean_days_change")
a.barh(fx.fix, fx.mean_days_change, color=["#2f6f5e" if v < 0 else "#d9572b" for v in fx.mean_days_change])
a.axvline(0, c="#333", lw=1)
a.set(title="What-if fixes: mean change in predicted days\n(green = shorter wait; red ones are never suggested)", xlabel="days")

a = ax[1, 2]
tr, va = folds[0]
Xtr, Xva = X0.iloc[tr].copy(), X0.iloc[va].copy()
oof_t, va_t, _ = add_text_score(tr, va)
Xtr["text_score"], Xva["text_score"] = oof_t, va_t
m0 = gbm().fit(Xtr[FEATURES], y[tr])
sample = np.random.default_rng(SEED).choice(len(va), size=min(1500, len(va)), replace=False)
pi = permutation_importance(m0, Xva[FEATURES].iloc[sample], y[va][sample], n_repeats=3, random_state=SEED,
                            scoring="neg_log_loss")
imp = pd.Series(pi.importances_mean, index=FEATURES).sort_values().tail(12)
a.barh(imp.index, imp.values, color="#2f6f5e")
a.set(title="Permutation importance (fold 0, held-out rows)", xlabel="increase in log loss")
a.tick_params(axis="y", labelsize=8)

plt.tight_layout()
plt.savefig(os.path.join(OUT, "validation_charts.png"), dpi=110)
plt.show()
