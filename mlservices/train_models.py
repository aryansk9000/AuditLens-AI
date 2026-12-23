"""
train_models.py - trains the AuditLens AI risk engines (Phase 6). Run it in your IDE's terminal:

    cd mlservices
    .\\venv\\Scripts\\Activate.ps1
    python train_models.py                       # both engines, thorough profile, demo data (20-60 min)
    python train_models.py --profile quick       # a first look in about a minute
    python train_models.py --task vendor         # only one engine
    python train_models.py --file my_history.xlsx --label "Fraud?" --positive Yes

For every task it saves, in mlservices/models/<task>/<run id>/:
    engine.joblib          the trained engine (the website's backend loads it)
    metadata.json          metrics, data, settings and the engine's SHA-256 fingerprint
    training_report.xlsx   the full report: model comparison, tuning, importance, calibration, charts
and makes the run the ACTIVE engine (mlservices/models/<task>/active.json) unless --no-publish is given.
The website picks the active engine up at once; no restart is needed.

Other commands:
    python train_models.py --list                    show the saved runs and which one is active
    python train_models.py --publish vendor 20261222-101500   make an older run active again
"""
import argparse
import json
import os
import sys
import time
import warnings

warnings.filterwarnings("ignore")
HERE = os.path.dirname(os.path.abspath(__file__))
DEMO = os.path.join(HERE, "datasets", "synthetic", "phase6_ml", "invoice_history_labelled.csv")


def parse(argv=None):
    parser = argparse.ArgumentParser(description="Train the AuditLens AI risk engines (Phase 6).")
    parser.add_argument("--task", choices=["all", "transaction", "vendor"], default="all", help="which engine to train (default: both)")
    parser.add_argument("--file", default=DEMO, help="labelled invoice-line file (CSV, Excel, ...); default: the synthetic demo history")
    parser.add_argument("--label", default="Irregular", help='the yes/no column that says which rows were irregular (default "Irregular")')
    parser.add_argument("--positive", default=None, help="the label value that means irregular (default: detected, e.g. 1 or Yes)")
    parser.add_argument("--mapping", default=None, help='optional JSON file with column corrections, e.g. {"Supplier": "vendor_name"}')
    parser.add_argument("--profile", choices=["thorough", "quick"], default="thorough", help="thorough (default, 20-60 min) or quick (~1 min)")
    parser.add_argument("--split", choices=["time", "random"], default=None, help="test on the most recent rows (time, default) or a random part")
    parser.add_argument("--test-share", type=float, default=None, help="part kept for the final test (0.1-0.4, default 0.2)")
    parser.add_argument("--threshold", choices=["f1", "recall"], default=None, help="how the alert threshold is chosen (default f1)")
    parser.add_argument("--recall-target", type=float, default=None, help="recall to reach with --threshold recall (default 0.8)")
    parser.add_argument("--period", choices=["quarter", "month"], default=None, help="vendor engine: group invoices by quarter (default) or month")
    parser.add_argument("--seed", type=int, default=None, help="random seed (default 42): same data + seed = same engine")
    parser.add_argument("--no-refit", action="store_true", help="keep the engine fitted on the training part only")
    parser.add_argument("--no-report", action="store_true", help="skip the Excel report (faster)")
    parser.add_argument("--no-publish", action="store_true", help="save the run without making it the active engine")
    parser.add_argument("--models-dir", default=None, help="where engines are saved (default mlservices/models)")
    parser.add_argument("--list", action="store_true", help="list saved runs and exit")
    parser.add_argument("--publish", nargs=2, metavar=("TASK", "RUN"), help="make a saved run the active engine and exit")
    return parser.parse_args(argv)


def show_runs(models_dir):
    from app.ml.common import TASKS
    from app.ml.registry import active_info, list_runs
    for task in TASKS:
        info = active_info(task, models_dir)
        active = info["active"]["run"] if info else None
        print(f"\n{TASKS[task]['label']} ({task})")
        runs = list_runs(task, models_dir)
        if not runs:
            print("  no runs yet")
        for meta in runs:
            t = meta["test"]
            if not t:                                    # the unusual-pattern engine can be trained without labels
                print(f"  {'*' if meta['run'] == active else ' '} {meta['run']}  {meta['profile']:<8} {meta['best_label']:<20} trained without labels")
                continue
            print(f"  {'*' if meta['run'] == active else ' '} {meta['run']}  {meta['profile']:<8} {meta['best_label']:<20} "
                  f"test ROC-AUC {t['roc_auc']:.3f}  PR-AUC {t['pr_auc']:.3f}  recall {t['recall']:.0%}  precision {t['precision']:.0%}"
                  f"  ({meta['quality']['grade']})")
    print("\n* = active (used by the website)")


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):            # "×" and "≥" print correctly in any Windows terminal
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    args = parse(argv)
    sys.path.insert(0, HERE)
    os.chdir(HERE)
    if args.list:
        return show_runs(args.models_dir)
    if args.publish:
        from app.ml.registry import publish
        active = publish(args.publish[0], args.publish[1], args.models_dir)
        print(f"{active['task']}: run {active['run']} is now the active engine.")
        return
    from app.ml.common import guess_positive, label_text
    from app.ml.engine import train
    from app.analytics.pipeline import load

    if not os.path.exists(args.file):
        sys.exit(f"File not found: {args.file}")
    mapping = {}
    if args.mapping:
        with open(args.mapping, encoding="utf-8") as handle:
            mapping = json.load(handle)
    positive = args.positive
    if positive is None:
        raw, _ext, _info = load(args.file, os.path.basename(args.file))
        if args.label not in raw.columns:
            sys.exit(f'The file has no column "{args.label}". Columns: {", ".join(map(str, raw.columns[1:]))}')
        values = sorted({text for text in (label_text(value) for value in raw[args.label]) if text is not None})
        positive = guess_positive(values)
        if positive is None:
            sys.exit(f'Could not tell which value of "{args.label}" means irregular ({", ".join(values[:6])}). Use --positive.')
    tasks = ["transaction", "vendor"] if args.task == "all" else [args.task]
    overrides = {"split": args.split, "test_share": args.test_share, "threshold_strategy": args.threshold,
                 "recall_target": args.recall_target, "seed": args.seed}
    if args.no_refit:
        overrides["refit_on_all"] = False
    started = time.time()
    stamp = lambda: f"[{time.strftime('%H:%M:%S')} +{time.time() - started:5.0f}s]"
    file = {"path": args.file, "name": os.path.basename(args.file), "mapping": mapping}
    print(f"AuditLens AI · Phase 6 training · profile {args.profile} · label {args.label} = {positive!r}")
    for task in tasks:
        task_overrides = dict(overrides, period=args.period) if task == "vendor" else overrides
        meta = train(task, file, {"column": args.label, "positive": positive}, profile=args.profile, models_dir=args.models_dir,
                     publish_run=not args.no_publish, progress=lambda message: print(stamp(), message, flush=True),
                     write_report=not args.no_report, **task_overrides)
        t = meta["test"]
        print(f"\n== {meta['task_label']}: final engine {meta['best_label']} · quality {meta['quality']['grade']} ==")
        print(f"   test ROC-AUC {t['roc_auc']:.3f} · PR-AUC {t['pr_auc']:.3f} (chance {meta['baseline_pr_auc']:.3f}) · "
              f"recall {t['recall']:.0%} · precision {t['precision']:.0%} · Brier {t['brier']:.4f}")
        for line in meta["insights"]:
            print("   -", line)
        print(f"   run {meta['run']} · {meta['seconds']:.0f} s\n")
    print(f"Done in {time.time() - started:.0f} s. Reload the Risk intelligence page in the website.")


if __name__ == "__main__":
    main()
