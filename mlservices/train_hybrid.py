"""
train_hybrid.py - trains the "Overall risk" engine and compares all detectors (Phase 8). Run it in your IDE's terminal:

    cd mlservices
    .\\venv\\Scripts\\Activate.ps1
    python train_hybrid.py --check            # checks libraries, data, settings and the plan; trains nothing
    python train_hybrid.py                    # full training and comparison (thorough profile)
    python train_hybrid.py --profile quick    # optional first look, about a minute

Train Phase 6 (train_models.py) and Phase 7 (train_autoencoder.py) first: their best settings are used here.
It saves, in mlservices/models/overall/<run id>/:
    engine.joblib             the combined engine the website's backend loads (needs no TensorFlow)
    metadata.json             comparison, weights, settings, data and SHA-256 fingerprint
    comparison_report.xlsx    the full comparison with charts
and makes the run the ACTIVE engine unless --no-publish is given. A quick run never replaces a thorough one by itself.

Other commands:
    python train_hybrid.py --list                       # saved runs of every engine, * = active
    python train_hybrid.py --publish 20261224-101500    # make a saved run the active engine
    python train_hybrid.py --file my_history.xlsx --label "Fraud?" --positive Yes
"""
import argparse
import json
import os
import sys
import time
import warnings

warnings.filterwarnings("ignore")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")
HERE = os.path.dirname(os.path.abspath(__file__))
DEMO = os.path.join(HERE, "datasets", "synthetic", "phase6_ml", "invoice_history_labelled.csv")


def parse(argv=None):
    parser = argparse.ArgumentParser(description="Train the AuditLens AI overall risk engine and compare all detectors (Phase 8).")
    parser.add_argument("--file", default=DEMO, help="labelled invoice-line history; default: the synthetic demo history")
    parser.add_argument("--label", default="Irregular", help='yes/no column with audited results (default "Irregular")')
    parser.add_argument("--positive", default=None, help="the label value that means irregular (default: detected, e.g. 1 or Yes)")
    parser.add_argument("--type-column", default="Irregularity type", help="optional column naming the kind of problem; used only to compare what was caught")
    parser.add_argument("--mapping", default=None, help='optional JSON file with column corrections, e.g. {"Supplier": "vendor_name"}')
    parser.add_argument("--profile", choices=["thorough", "quick"], default="thorough", help="thorough (default, full training) or quick (~1 min)")
    parser.add_argument("--test-share", type=float, default=None, help="part kept for the final test (0.1-0.4, default 0.2)")
    parser.add_argument("--seed", type=int, default=None, help="random seed (default 42)")
    parser.add_argument("--no-refit", action="store_true", help="keep the tested engine instead of training it again on all lines")
    parser.add_argument("--no-report", action="store_true", help="skip the Excel report")
    parser.add_argument("--no-publish", action="store_true", help="save the run without making it the active engine")
    parser.add_argument("--models-dir", default=None, help="where engines are saved (default mlservices/models)")
    parser.add_argument("--check", action="store_true", help="check everything, then stop without training")
    parser.add_argument("--list", action="store_true", help="list saved runs and exit")
    parser.add_argument("--publish", metavar="RUN", help="make a saved run the active engine and exit")
    return parser.parse_args(argv)


def check(args, file, label):
    """Everything the training needs, without training anything."""
    from app.ml.common import TASKS
    from app.ml.data import load_lines
    from app.ml.hybrid_training import History, hybrid_options, saved_settings
    from app.ml.patterns import forward_folds
    print("Starting TensorFlow…", flush=True)
    from app.ml.autoencoder import tensorflow
    tf = tensorflow()
    print(f"  OK  TensorFlow {tf.__version__}, Python {sys.version.split()[0]}, {os.cpu_count()} CPU threads")
    frame, _meta = load_lines(file, "overall", label)
    frame = frame[frame["label"].notna().values].reset_index(drop=True)
    settings, options = saved_settings(args.models_dir), hybrid_options(args.profile)
    history = History(frame, settings["min_vendor_lines"])
    print(f"  OK  {file['name']}: {len(frame):,} invoice lines, {int(frame['label'].sum()):,} irregular, {len(history.features)} features, "
          f"{len(history.tables['checked'])} audit rules, {0 if history.vendors is None else len(history.vendors):,} vendor-quarters")
    for task, source in settings["sources"].items():
        print(f"  {'OK ' if source != 'defaults' else '-- '} settings for {TASKS[task]['label'].lower()}: {source}"
              + ("" if source != "defaults" else f"; for the best result train it first ({TASKS[task]['guide']})"))
    folds = forward_folds(int(len(frame) * (1 - options["test_share"])), options["folds"], options["valid_share"])
    print(f"  OK  {args.profile} plan: {len(folds)} periods to learn the combination, one final test"
          + (", every kind of problem hidden once" if options["new_kinds"] else "") + ", then the engine for the website")
    print("Everything is ready. Start the training with:  python train_hybrid.py" + ("" if args.profile == "thorough" else " --profile quick"))


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    args = parse(argv)
    sys.path.insert(0, HERE)
    if args.models_dir:
        args.models_dir = os.path.abspath(args.models_dir)
    if args.file != DEMO:
        args.file = os.path.abspath(args.file)
    if args.list:
        from train_models import show_runs
        return show_runs(args.models_dir)
    if args.publish:
        from app.ml.registry import publish
        print(f"Overall risk: run {publish('overall', args.publish, args.models_dir)['run']} is now the active engine.")
        return
    from app.analytics.pipeline import load
    from app.ml.common import guess_positive, label_text

    if not os.path.exists(args.file):
        sys.exit(f"File not found: {args.file}")
    mapping = {}
    if args.mapping:
        with open(args.mapping, encoding="utf-8") as handle:
            mapping = json.load(handle)
    file, positive = {"path": args.file, "name": os.path.basename(args.file), "mapping": mapping}, args.positive
    if positive is None:
        raw, _extension, _info = load(args.file, file["name"])
        if args.label not in raw.columns:
            sys.exit(f'The file has no column "{args.label}". Columns: {", ".join(map(str, raw.columns[1:]))}')
        values = sorted({text for text in (label_text(value) for value in raw[args.label]) if text is not None})
        positive = guess_positive(values)
        if positive is None:
            sys.exit(f'Could not tell which value of "{args.label}" means irregular ({", ".join(values[:6])}). Use --positive.')
    label = {"column": args.label, "positive": positive}
    try:
        if args.check:
            return check(args, file, label)
        from app.ml.hybrid_training import train_overall
        started = time.time()
        print(f"AuditLens AI · Phase 8 training · profile {args.profile} · label {args.label} = {positive!r}")
        meta = train_overall(file, label, profile=args.profile, models_dir=args.models_dir, publish_run=not args.no_publish,
                             progress=lambda message: print(f"[{time.strftime('%H:%M:%S')} +{time.time() - started:5.0f}s]", message, flush=True),
                             write_report=not args.no_report, type_column=args.type_column, seed=args.seed, test_share=args.test_share,
                             refit_on_all=False if args.no_refit else None)
    except ValueError as error:
        sys.exit(f"Not possible: {error}")
    show(meta)


def show(meta):
    print(f"\n== Model comparison on the {meta['data']['split']['description']} ==")
    print(f"   {'Detector':<22}{'PR-AUC':>8}{'ROC-AUC':>9}{'Precision':>11}{'Recall':>8}{'F1':>7}")
    for item in sorted(meta["models"], key=lambda item: -item["test"]["pr_auc"]):
        t = item["test"]
        print(f"   {item['label']:<22}{t['pr_auc']:>8.3f}{t['roc_auc']:>9.3f}{t['precision']:>11.0%}{t['recall']:>8.0%}{t['f1']:>7.3f}{'   <- overall risk' if item['key'] == 'hybrid' else ''}")
    print(f"\n== {meta['task_label']}: quality {meta['quality']['grade']} ==")
    for line in meta["insights"]:
        print("   -", line)
    print(f"   run {meta['run']}{'' if meta['published'] else ' (saved, not active)'}\n\nDone in {meta['seconds'] / 60:.1f} min. "
          + ("Reload the Risk intelligence page in the website." if meta["published"] else f"To use it: python train_hybrid.py --publish {meta['run']}"))


if __name__ == "__main__":
    main()
