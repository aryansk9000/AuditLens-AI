"""
inspect_files.py - called by Node.js through child_process (Phase 3).

Input  (stdin, JSON):  {"files": [{"path": "D:/.../file.csv", "name": "orders.csv"}]}
Output (stdout, JSON): {"ok": true, "results": [ {...one report per file...} ]}

{"ping": true} only checks that Python and pandas start (used by GET /api/health).

Run by hand to try it:
    echo {"files":[{"path":"datasets/test_dataset.csv"}]} | python inspect_files.py
"""
import json
import sys

from app.ingestion.inspector import inspect_file


def main():
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        if payload.get("ping"):
            # Health check (Phase 4): Python starts and pandas imports.
            import pandas
            print(json.dumps({"ok": True, "python": sys.version.split()[0], "pandas": pandas.__version__}))
            return
        files = payload.get("files") or []
        if not isinstance(files, list) or not files:
            raise ValueError("Send at least one file: {\"files\": [{\"path\": ...}]}")
        results = [inspect_file(item["path"], item.get("name")) for item in files]
        print(json.dumps({"ok": True, "results": results}, default=str, allow_nan=False))
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
