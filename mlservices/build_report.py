"""
build_report.py - Phase 9 entry point, run by Node.js with child_process.

stdin  (JSON): {"overview": {the same summary the dashboard shows, see backend/services/overview.service.js},
                "title": "...", "author": "...", "pdf_path": "....pdf", "xlsx_path": "....xlsx"}
stdout (JSON, last line): {"ok": true, "pages": 5, "sheets": [...]}  or  {"ok": false, "error": "..."} with exit code 1
"""
import json
import sys
import traceback
import warnings

warnings.filterwarnings("ignore")


def main():
    for stream in (sys.stdin, sys.stdout):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    try:
        request = json.loads(sys.stdin.read() or "{}")
        from app.reporting.management import build
        print(json.dumps({"ok": True, **build(request)}, ensure_ascii=False))
    except ValueError as error:
        print(json.dumps({"ok": False, "error": str(error)}))
        sys.exit(1)
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"ok": False, "error": f"The report could not be created: {error}"}))
        sys.exit(1)


if __name__ == "__main__":
    main()
