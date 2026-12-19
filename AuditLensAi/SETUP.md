# AuditLens AI - Phase 1 setup (beginner guide)

This folder already has all Phase 1 code changes done for you:
rebranding to AuditLens AI, the Node -> Python bridge, the database migration
script, the new requirements list and the folder structure.

You only need to **install things and run them**. Follow every step in order.
Every command is typed in **PowerShell** (Windows key -> type `powershell` -> Enter).

---

## Step 1 - Check your tools

```powershell
node -v
```
Must show v20 or higher.

```powershell
py -0
```
The list must include **3.12**.

```powershell
Get-Service MongoDB
```
Status must be **Running**. If it is Stopped: Start menu -> "Services" ->
right-click **MongoDB Server** -> Start.

Also install (free): **VS Code** (+ Python and Jupyter extensions),
**Microsoft Visual C++ Redistributable 2015-2022 x64** (TensorFlow needs it),
and later **Power BI Desktop** (Microsoft Store, needed in Phase 10).

---

## Step 2 - Open the project in VS Code

1. Open VS Code -> File -> Open Folder -> choose `D:\projects\AuditLensAi2`.
2. Open a terminal inside VS Code: menu **Terminal -> New Terminal**.
   (Make sure it says PowerShell in the terminal's top-right drop-down.)

---

## Step 3 - Create the Python 3.12 environment

A virtual environment ("venv") is a private copy of Python just for this project.

```powershell
cd D:\projects\AuditLensAi2\mlservices
```

```powershell
py -3.12 -m venv venv
```

```powershell
.\venv\Scripts\Activate.ps1
```
Your prompt now starts with `(venv)`.

If you see **"running scripts is disabled on this system"**, run this once,
type `Y`, then run the activate command again:
```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

```powershell
python --version
```
Must say **Python 3.12.x**.

---

## Step 4 - Install the Python libraries (5-15 minutes)

```powershell
python -m pip install --upgrade pip
```

```powershell
pip install -r requirements.txt
```

Save the exact versions that worked:
```powershell
pip freeze | Out-File -Encoding ascii requirements-lock.txt
```

Register the environment for Jupyter notebooks (used from Phase 6):
```powershell
python -m ipykernel install --user --name auditlens-ai --display-name "Python 3.12 (AuditLens AI)"
```

Check everything installed:
```powershell
python check_environment.py --pretty
```
Success = `"ok": true` and `"missing": []`.

**If TensorFlow fails:**
- "Could not find a version" -> you are not on Python 3.12, redo Step 3.
- "DLL load failed" -> install the Visual C++ Redistributable from Step 1.
- "OSError ... No such file or directory" during install -> Windows long-path
  limit. Open PowerShell **as Administrator**, run the line below, restart the
  PC, then run `pip install -r requirements.txt` again.
  ```powershell
  New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -Value 1 -PropertyType DWORD -Force
  ```

---

## Step 5 - Install the backend packages

Open a **second** terminal (Terminal -> New Terminal).

```powershell
cd D:\projects\AuditLensAi2\backend
```

```powershell
npm install
```

`backend\.env` is already filled in (your old JWT secret is kept, and the
database is now `auditlens_ai`). Never upload `.env` anywhere.

If `backend\.env` is missing (for example, you extracted the zip somewhere
else), create it from the example and put a long random value in JWT_SECRET:
```powershell
copy .env.example .env
```
```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```
Paste the printed value after `JWT_SECRET=` in `.env` (open it with `notepad .env`).

---

## Step 6 - Copy your old data into the new database (one time)

This copies everything from the old `anomai` database into `auditlens_ai`.
The old database is **not changed**.

```powershell
npm run migrate
```
You should see "copied N documents" for `users` and `analysishistories`.

Then create collections and indexes:
```powershell
npm run setup
```

---

## Step 7 - Run the app (two terminals)

**Terminal 1 - Python service** (still needed until Phase 4):
```powershell
cd D:\projects\AuditLensAi2\mlservices
```
```powershell
.\venv\Scripts\Activate.ps1
```
```powershell
uvicorn app.main:app --reload --port 8000
```

**Terminal 2 - backend:**
```powershell
cd D:\projects\AuditLensAi2\backend
```
```powershell
npm start
```

To stop a server: click its terminal and press **Ctrl + C**.

---

## Step 8 - Test checklist

Open each address in your browser:

| Test | Expected |
|---|---|
| http://localhost:8080/api/health | `"success": true`, `"database": "connected"`, `"mlService": "healthy"` |
| http://localhost:8080/api/health/python | `"success": true`, `"python": "3.12.x"`, `"missing": []` (first call ~15 s) |
| http://localhost:8080/auditlens | Page says **AuditLens AI** |
| Log in with your old account | Works (data was copied) |
| Upload `mlservices\datasets\test_dataset.csv` | Results appear |
| History | Old + new analyses listed; old cleaned file downloads |
| http://localhost:8080/audit.html | Business audit page opens |

Python tests (third terminal, venv activated, inside `mlservices`):
```powershell
python test_pipeline.py
```
It should finish without a red `Traceback`.

---

## Step 9 - Git and GitHub

```powershell
cd D:\projects\AuditLensAi2
```
```powershell
git init -b main
```
```powershell
git add -A
```
```powershell
git status
```
Check: **no `.env` file** in the list (`backend/.env.example` is fine), no
`node_modules`, no `venv`.

```powershell
git commit -m "Phase 1: AuditLens AI setup and architecture"
```

On github.com: **+ -> New repository** -> name `auditlens-ai` -> Private ->
do NOT add README/.gitignore/license -> Create. Then (replace YOUR-USERNAME):

```powershell
git remote add origin https://github.com/YOUR-USERNAME/auditlens-ai.git
```
```powershell
git push -u origin main
```
A browser window asks you to sign in to GitHub the first time.

---

## Phase 1 is done when

- [ ] All tests in Step 8 pass
- [ ] `/api/health/python` shows `"missing": []`
- [ ] Code is on GitHub without any `.env` file
