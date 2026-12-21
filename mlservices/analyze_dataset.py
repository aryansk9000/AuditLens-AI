"""
analyze_dataset.py - Phase 4 entry point, run by Node.js with child_process.

stdin  (JSON): {"path": "...", "name": "orders.csv",
                "options": {cleaning options, see app/analytics/config.json},
                "mapping": {"column": "field_key" or null},
                "cleaned_base": "storage/cleaned/auditlens_<id>",   (extension is added)
                "report_path": "storage/reports/auditlens_report_<id>.xlsx"}
stdout (JSON, last line): {"ok": true, ...analysis...}  or  {"ok": false, "error": "..."} with exit code 1
"""
import json
import sys
import traceback
import warnings

warnings.filterwarnings("ignore")


def main():
    # Always print UTF-8 (₹, accented names), even when run by hand in a Windows terminal.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        request = json.loads(sys.stdin.read() or "{}")
        if not request.get("path"):
            raise ValueError("No file path was given.")
        from app.analytics.pipeline import analyze_file
        result = analyze_file(
            request["path"], request.get("name"), request.get("options"), request.get("mapping"),
            request.get("cleaned_base"), request.get("report_path"),
        )
        from app.utils.serialization import make_json_safe
        print(json.dumps(make_json_safe(result), ensure_ascii=False, allow_nan=False))
    except ValueError as error:
        print(json.dumps({"ok": False, "error": str(error)}))
        sys.exit(1)
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"ok": False, "error": f"The analysis could not finish: {error}"}))
        sys.exit(1)


if __name__ == "__main__":
    main()
