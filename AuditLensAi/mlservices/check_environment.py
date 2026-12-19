"""
check_environment.py  (Phase 1)

Checks that every Python library AuditLens AI needs is installed and prints
the result as ONE line of JSON, so Node.js can read it through child_process
(see backend/services/python.service.js).

Run by hand:   python check_environment.py --pretty
Run from Node: open http://localhost:8080/api/health/python
"""
import importlib
import json
import os
import platform
import sys

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")  # hide TensorFlow's info messages

# import name -> pip package name
REQUIRED = {
    "pandas": "pandas", "numpy": "numpy", "scipy": "scipy",
    "openpyxl": "openpyxl", "pyarrow": "pyarrow", "lxml": "lxml",
    "matplotlib": "matplotlib", "seaborn": "seaborn", "plotly": "plotly",
    "sklearn": "scikit-learn", "xgboost": "xgboost", "joblib": "joblib",
    "tensorflow": "tensorflow",
}


def check_packages():
    report = {}
    for import_name, pip_name in REQUIRED.items():
        try:
            module = importlib.import_module(import_name)
            report[pip_name] = {"installed": True, "version": getattr(module, "__version__", "unknown")}
        except Exception as error:  # ImportError, or a DLL error from TensorFlow on Windows
            report[pip_name] = {"installed": False, "error": str(error)[:300]}
    return report


def main():
    # Node.js sends "{}" on stdin. Read it so the pipe closes cleanly.
    # When you run the script by hand there is no input, so skip reading.
    if not sys.stdin.isatty():
        sys.stdin.read()

    packages = check_packages()
    missing = [name for name, info in packages.items() if not info["installed"]]
    result = {
        "ok": not missing,
        "python": platform.python_version(),
        "packages": packages,
        "missing": missing,
    }
    indent = 2 if "--pretty" in sys.argv else None
    print(json.dumps(result, indent=indent))


if __name__ == "__main__":
    main()
