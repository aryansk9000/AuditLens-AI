"""
registry.py - saving, publishing and loading the trained risk engines (Joblib).

Layout (one folder per task, one sub-folder per training run):

    mlservices/models/<task>/<run id>/engine.joblib        the fitted engine + everything needed to use it
    mlservices/models/<task>/<run id>/metadata.json        metrics, data, settings, SHA-256 of engine.joblib
    mlservices/models/<task>/<run id>/training_report.xlsx the full training report (for people, in Excel)
    mlservices/models/<task>/active.json                    which run the website uses, with its SHA-256

Joblib files are Python pickles, and loading a pickle can run code. So:
  * only engine.joblib files inside the models folder are ever loaded, found through active.json
    (the website never passes a path), and
  * the SHA-256 written when the engine was saved is checked before every load, so a file that was
    replaced or changed is refused.
"""
import hashlib
import json
import os
import platform
import re
import shutil
from datetime import datetime, timezone

import joblib
import numpy as np
import sklearn
import xgboost

from app.ml.common import MODELS_DIR, TASKS

BUNDLE_FORMAT = 2
ENGINE_FILE = "engine.joblib"
RUN_ID = re.compile(r"^\d{8}-\d{6}(-\d+)?$")


def sha256_of(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def versions():
    return {"python": platform.python_version(), "scikit_learn": sklearn.__version__, "xgboost": xgboost.__version__,
            "numpy": np.__version__}


def task_dir(task, models_dir=None):
    if task not in TASKS:
        raise ValueError(f'Unknown task "{task}".')
    return os.path.join(models_dir or MODELS_DIR, task)


def new_run_dir(task, models_dir=None):
    base = task_dir(task, models_dir)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    run, n = stamp, 1
    while os.path.exists(os.path.join(base, run)):
        n += 1
        run = f"{stamp}-{n}"
    path = os.path.join(base, run)
    os.makedirs(path)
    return run, path


def save_engine(bundle, run_dir):
    path = os.path.join(run_dir, ENGINE_FILE)
    joblib.dump({"format": BUNDLE_FORMAT, **bundle, "versions": versions()}, path, compress=3)
    return {"name": ENGINE_FILE, "size": os.path.getsize(path), "sha256": sha256_of(path)}


def write_json(path, data):
    temp = f"{path}.tmp"
    with open(temp, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2, default=str)
    os.replace(temp, path)            # atomic: the backend never reads a half-written file


def read_json(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def publish(task, run, models_dir=None):
    """Make a run the engine the website uses for its task."""
    base = task_dir(task, models_dir)
    if not RUN_ID.match(str(run)) or not os.path.isdir(os.path.join(base, run)):
        raise ValueError(f'There is no training run "{run}" for {task}.')
    metadata = read_json(os.path.join(base, run, "metadata.json"))
    active = {"task": task, "run": run, "file": ENGINE_FILE, "sha256": metadata["engine"]["sha256"],
              "published_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    write_json(os.path.join(base, "active.json"), active)
    return active


def publish_new(task, run, profile, models_dir=None):
    """Publish a run that has just been trained - unless it is a quick look and a thorough engine is active.

    Returns None when it was published, else the sentence that explains why it was not.
    """
    info = active_info(task, models_dir)
    if profile == "quick" and info and (info["metadata"] or {}).get("profile") == "thorough":
        return f"the thorough run {info['active']['run']} stays active; this quick run was only saved (publish it by hand to use it)"
    publish(task, run, models_dir)
    return None


def list_runs(task, models_dir=None):
    base = task_dir(task, models_dir)
    if not os.path.isdir(base):
        return []
    runs = []
    for run in sorted(os.listdir(base), reverse=True):
        path = os.path.join(base, run, "metadata.json")
        if RUN_ID.match(run) and os.path.exists(path):
            runs.append(read_json(path))
    return runs


def active_info(task, models_dir=None):
    path = os.path.join(task_dir(task, models_dir), "active.json")
    if not os.path.exists(path):
        return None
    active = read_json(path)
    metadata_path = os.path.join(task_dir(task, models_dir), active["run"], "metadata.json")
    return {"active": active, "metadata": read_json(metadata_path) if os.path.exists(metadata_path) else None}


def load_active(task, models_dir=None):
    info = active_info(task, models_dir)
    if not info:
        raise ValueError(f"The {TASKS[task]['label'].lower()} engine has not been trained yet. Train it in the IDE "
                         f"(see {TASKS[task]['guide']}).")
    active = info["active"]
    if not RUN_ID.match(str(active.get("run"))) or active.get("file") != ENGINE_FILE:
        raise ValueError("active.json is not valid. Train the engine again.")
    path = os.path.join(task_dir(task, models_dir), active["run"], ENGINE_FILE)
    if not os.path.exists(path):
        raise ValueError("The trained engine file is missing. Train the engine again.")
    if sha256_of(path) != active.get("sha256") or (info["metadata"] or {}).get("engine", {}).get("sha256") != active.get("sha256"):
        raise ValueError("The trained engine file does not match its fingerprint (SHA-256), so it was not loaded. "
                         "Train the engine again.")
    bundle = joblib.load(path)
    if not isinstance(bundle, dict) or bundle.get("format") != BUNDLE_FORMAT:
        raise ValueError("The trained engine file has an unknown format. Train the engine again.")
    return bundle, info


def remove_run(task, run, models_dir=None):
    base = task_dir(task, models_dir)
    if not RUN_ID.match(str(run)):
        raise ValueError("Invalid run id.")
    shutil.rmtree(os.path.join(base, run), ignore_errors=True)
