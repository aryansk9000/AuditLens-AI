"""
ml_models.py - Phase 6, 7 and 8 entry point, run by Node.js with child_process.

stdin (JSON):
  {"action": "score", "task": "overall" | "transaction" | "vendor" | "pattern", "file": {"path", "name", "mapping"}, "out_csv": "....csv", "limit": 1000}
stdout (JSON, last line): {"ok": true, ...}  or  {"ok": false, "error": "..."} with exit code 1

Training is NOT available here: it runs in the IDE with train_models.py, train_autoencoder.py and train_hybrid.py (or the notebooks).
"""
import json
import sys
import traceback
import warnings

warnings.filterwarnings("ignore")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        request = json.loads(sys.stdin.read() or "{}")
        from app.ml.engine import run
        from app.utils.serialization import make_json_safe
        result = run(request)
        print(json.dumps(make_json_safe(result), ensure_ascii=False, allow_nan=False))
    except ValueError as error:
        print(json.dumps({"ok": False, "error": str(error)}))
        sys.exit(1)
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"ok": False, "error": f"The model step could not finish: {error}"}))
        sys.exit(1)


if __name__ == "__main__":
    main()
