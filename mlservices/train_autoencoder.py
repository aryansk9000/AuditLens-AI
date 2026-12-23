"""
train_autoencoder.py - trains the "Unusual patterns" engine with TensorFlow (Phase 7). Run it in your IDE's terminal:

    cd mlservices
    .\\venv\\Scripts\\Activate.ps1
    python train_autoencoder.py                    # full training on the demo history (thorough profile)
    python train_autoencoder.py --profile quick    # optional first look, about a minute
    python train_autoencoder.py --check            # only checks libraries and data; trains nothing

It saves, in mlservices/models/pattern/<run id>/:
    engine.joblib          the engine the website's backend loads (needs no TensorFlow)
    network_1.keras ...    the trained TensorFlow networks
    metadata.json          metrics, settings, data and SHA-256 fingerprints
    training_report.xlsx   the full report with charts
and makes the run the ACTIVE engine unless --no-publish is given. The website needs no restart.

Other commands:
    python train_autoencoder.py --file my_history.xlsx --label "Fraud?" --positive Yes
    python train_autoencoder.py --file my_history.xlsx --label none      # no audited labels at all
    python train_autoencoder.py --list                                   # saved runs, * = active
    python train_autoencoder.py --publish 20261223-101500                # make an older run active again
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
    parser = argparse.ArgumentParser(description="Train the AuditLens AI unusual-pattern engine with TensorFlow (Phase 7).")
    parser.add_argument("--file", default=DEMO, help="invoice-line history (CSV, Excel, ...); default: the synthetic demo history")
    parser.add_argument("--label", default="Irregular", help='yes/no column with audited results (default "Irregular"), or "none" to train without labels')
    parser.add_argument("--positive", default=None, help="the label value that means irregular (default: detected, e.g. 1 or Yes)")
    parser.add_argument("--type-column", default="Irregularity type", help="optional column naming the kind of problem; used only to report what was caught")
    parser.add_argument("--mapping", default=None, help='optional JSON file with column corrections, e.g. {"Supplier": "vendor_name"}')
    parser.add_argument("--profile", choices=["thorough", "quick"], default="thorough", help="thorough (default, full training) or quick (~1 min)")
    parser.add_argument("--test-share", type=float, default=None, help="part kept for the final test (0.1-0.4, default 0.2)")
    parser.add_argument("--seed", type=int, default=None, help="random seed (default 42)")
    parser.add_argument("--no-refit", action="store_true", help="keep the tested engine instead of training it again on all normal lines")
    parser.add_argument("--no-report", action="store_true", help="skip the Excel report")
    parser.add_argument("--no-publish", action="store_true", help="save the run without making it the active engine")
    parser.add_argument("--models-dir", default=None, help="where engines are saved (default mlservices/models)")
    parser.add_argument("--check", action="store_true", help="check libraries, file and training plan, then stop without training")
    parser.add_argument("--list", action="store_true", help="list saved runs and exit")
    parser.add_argument("--publish", metavar="RUN", help="make a saved run the active engine and exit")
    return parser.parse_args(argv)


def check(args, file, label):
    """Everything the training needs, without training anything."""
    from app.ml.data import load_lines
    from app.ml.patterns import pattern_features, pattern_options, planned_fits, quarter_windows
    print("Starting TensorFlow…", flush=True)
    from app.ml.autoencoder import tensorflow
    tf = tensorflow()
    print(f"  OK  TensorFlow {tf.__version__}, Keras {tf.keras.__version__}, Python {sys.version.split()[0]}, {os.cpu_count()} CPU threads")
    frame, _meta = load_lines(file, "pattern", label)
    _table, features, _missing = pattern_features(frame)
    irregular = f", {int(frame['label'].sum()):,} irregular" if label else ", no labels"
    print(f"  OK  {file['name']}: {len(frame):,} invoice lines{irregular}, {len(features)} features, {len(quarter_windows(frame))} quarters")
    print(f"  OK  {args.profile} training would train {planned_fits(pattern_options(args.profile), bool(label))} networks")
    print("Everything is ready. Start the training with:  python train_autoencoder.py" + ("" if args.profile == "thorough" else " --profile quick"))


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
        print(f"Unusual patterns: run {publish('pattern', args.publish, args.models_dir)['run']} is now the active engine.")
        return
    from app.analytics.pipeline import load
    from app.ml.common import guess_positive, label_text

    if not os.path.exists(args.file):
        sys.exit(f"File not found: {args.file}")
    mapping = {}
    if args.mapping:
        with open(args.mapping, encoding="utf-8") as handle:
            mapping = json.load(handle)
    file, label = {"path": args.file, "name": os.path.basename(args.file), "mapping": mapping}, None
    if args.label.lower() != "none":
        positive = args.positive
        if positive is None:
            raw, _extension, _info = load(args.file, file["name"])
            if args.label not in raw.columns:
                sys.exit(f'The file has no column "{args.label}". Columns: {", ".join(map(str, raw.columns[1:]))}. Use --label none to train without labels.')
            values = sorted({text for text in (label_text(value) for value in raw[args.label]) if text is not None})
            positive = guess_positive(values)
            if positive is None:
                sys.exit(f'Could not tell which value of "{args.label}" means irregular ({", ".join(values[:6])}). Use --positive.')
        label = {"column": args.label, "positive": positive}
    try:
        if args.check:
            return check(args, file, label)
        from app.ml.patterns import train_patterns
        started = time.time()
        print(f"AuditLens AI · Phase 7 training · profile {args.profile} · label {label['column'] + ' = ' + repr(label['positive']) if label else 'none'}")
        meta = train_patterns(file, label, profile=args.profile, models_dir=args.models_dir, publish_run=not args.no_publish,
                              progress=lambda message: print(f"[{time.strftime('%H:%M:%S')} +{time.time() - started:5.0f}s]", message, flush=True),
                              write_report=not args.no_report, type_column=args.type_column, seed=args.seed, test_share=args.test_share,
                              refit_on_all=False if args.no_refit else None)
    except ValueError as error:
        sys.exit(f"Not possible: {error}")
    print(f"\n== {meta['task_label']}: quality {meta['quality']['grade']} ==")
    if meta["test"]:
        t = meta["test"]
        print(f"   test ROC-AUC {t['roc_auc']:.3f} · PR-AUC {t['pr_auc']:.3f} (chance {meta['baseline_pr_auc']:.3f}) · recall {t['recall']:.0%} · precision {t['precision']:.0%}")
    for line in meta["insights"]:
        print("   -", line)
    print(f"   run {meta['run']}\n\nDone in {meta['seconds'] / 60:.1f} min. Reload the Risk intelligence page in the website.")


if __name__ == "__main__":
    main()
