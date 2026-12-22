"""
audit_files.py - Phase 5 entry point, run by Node.js with child_process.

stdin  (JSON): {"files": [{"path": "...", "name": "invoices.csv", "role": "auto" | "invoice" | ...,
                           "mapping": {"column": "field_key" or null}, "dataset_id": "..."}],
                "vendors": [{"code", "name", "status", "paymentTermsDays"}],   (the company's vendor list)
                "options": {audit options, see app/audit/config.json},
                "as_of": "YYYY-MM-DD" (optional, for overdue invoices),
                "report_path": "storage/audits/auditlens_audit_<id>.xlsx"}
stdout (JSON, last line): {"ok": true, ...audit...}  or  {"ok": false, "error": "..."} with exit code 1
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
        from app.audit.engine import run_audit
        from app.utils.serialization import make_json_safe
        result = run_audit(request)
        print(json.dumps(make_json_safe(result), ensure_ascii=False, allow_nan=False))
    except ValueError as error:
        print(json.dumps({"ok": False, "error": str(error)}))
        sys.exit(1)
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"ok": False, "error": f"The audit could not finish: {error}"}))
        sys.exit(1)


if __name__ == "__main__":
    main()
