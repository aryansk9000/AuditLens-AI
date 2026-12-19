/**
 * python.service.js
 * -----------------
 * The ONE place where Node.js talks to Python.
 *
 * The contract (kept simple on purpose):
 *   1. Node starts a Python script with child_process.spawn().
 *   2. Node writes the input as JSON to the script's stdin.
 *   3. The script prints ONE JSON object as the LAST line of stdout.
 *   4. Exit code 0 = success. Any other exit code = failure, and the
 *      JSON should look like { "ok": false, "error": "message" }.
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const AppError = require("../utils/AppError");

const ML_DIR = path.resolve(__dirname, "..", "..", "mlservices");

// Finds python.exe: first .env PYTHON_PATH, then mlservices/venv, then system Python.
function getPythonPath() {
    if (process.env.PYTHON_PATH) return process.env.PYTHON_PATH;
    const windowsVenv = path.join(ML_DIR, "venv", "Scripts", "python.exe");
    const unixVenv = path.join(ML_DIR, "venv", "bin", "python");
    if (fs.existsSync(windowsVenv)) return windowsVenv;
    if (fs.existsSync(unixVenv)) return unixVenv;
    return process.platform === "win32" ? "python" : "python3";
}

// Libraries sometimes print warnings, so read the LAST line that is valid JSON.
function parseLastJsonLine(text) {
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
        try {
            return JSON.parse(lines[i]);
        } catch (_error) {
            // not JSON - keep looking upwards
        }
    }
    return null;
}

function runPythonScript(scriptName, input = {}, options = {}) {
    const timeoutMs = options.timeoutMs || 120000;
    const scriptPath = path.join(ML_DIR, scriptName);

    return new Promise((resolve, reject) => {
        if (!fs.existsSync(scriptPath)) {
            return reject(new AppError(`Python script not found: ${scriptName}`, 500, "PYTHON_SCRIPT_MISSING"));
        }

        let stdout = "";
        let stderr = "";
        let finished = false;
        let timer = null;

        const finish = (error, value) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve(value);
        };

        const child = spawn(getPythonPath(), [scriptPath], {
            cwd: ML_DIR,
            windowsHide: true,
            env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1", TF_CPP_MIN_LOG_LEVEL: "2" }
        });

        timer = setTimeout(() => {
            child.kill();
            finish(new AppError(`Python script timed out after ${timeoutMs / 1000}s: ${scriptName}`, 504, "PYTHON_TIMEOUT"));
        }, timeoutMs);

        child.stdout.on("data", chunk => { stdout += chunk; });
        child.stderr.on("data", chunk => { stderr += chunk; });
        child.stdin.on("error", () => { /* script ended before reading input; handled in "close" */ });

        child.on("error", error => finish(new AppError(
            "Could not start Python. Create mlservices/venv or set PYTHON_PATH in backend/.env.",
            500, "PYTHON_START_FAILED", error.message
        )));

        child.on("close", code => {
            const result = parseLastJsonLine(stdout);
            if (code === 0 && result) return finish(null, result);

            const details = stderr.trim().split(/\r?\n/).slice(-5).join("\n") || undefined;
            if (result && result.error) {
                return finish(new AppError(result.error, 422, "PYTHON_SCRIPT_ERROR", details));
            }
            finish(new AppError(`Python script ${scriptName} exited with code ${code} and returned no JSON.`, 502, "PYTHON_BAD_OUTPUT", details));
        });

        child.stdin.end(JSON.stringify(input));
    });
}

module.exports = { runPythonScript, getPythonPath, ML_DIR };
