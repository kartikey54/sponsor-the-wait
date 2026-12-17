"""Sanity checks on the exported model and the validation report produced by ml/pipeline.py."""
import json, pathlib
D = pathlib.Path(__file__).resolve().parent.parent / "web" / "data"
M = json.loads((D / "metrics.json").read_text())
MODEL = json.loads((D / "model.json").read_text())


def by_name(prefix):
    return next(r for r in M["results"] if r["model"].startswith(prefix))


def test_model_beats_baselines():
    gbm, lr, prior = by_name("gradient"), by_name("logistic"), by_name("prior")
    assert gbm["qwk"] > lr["qwk"] > prior["qwk"]
    assert gbm["auc_long_wait"] > lr["auc_long_wait"] > 0.5
    assert gbm["mae_days"] < prior["mae_days"]


def test_long_wait_probability_is_calibrated():
    for b in M["calibration"]:
        if b["n"] >= 300:
            assert abs(b["predicted"] - b["observed"]) < 0.07, b


def test_validation_is_grouped_by_rescuer():
    assert "RescuerID" in M["cv"]


def test_model_is_small_enough_for_the_browser():
    assert (D / "model.json").stat().st_size < 400_000
    assert len(MODEL["features"]) == len(set(MODEL["features"]))
    assert len(MODEL["class_days"]) == 5 and len(MODEL["cuts"]) == 4


def test_goal_guard_simulation():
    g = M["guard"]
    assert g["false_flag_rate_honest"] < 0.02 and g["catch_rate_inflated"] > 0.95
