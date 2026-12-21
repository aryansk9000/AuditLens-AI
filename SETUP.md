# AuditLens AI · Phase 1 setup guide (for complete beginners)

This guide assumes you have never set up a project like this before.
Do the steps **in order** and do not skip any. Every step says:

- **Why** you are doing it
- **What to type or click**
- **What you should see** if it worked
- **What to do** if it did not

Expect the whole setup to take **45 to 90 minutes**. Most of that is waiting for downloads.

---

## What you will have at the end

When you finish, three programs will run on your own computer and talk to each other:

```
 Your browser  ──►  Node.js backend (port 8080)  ──►  MongoDB database (port 27017)
 (the website)            │
                          └──►  Python (data analysis + machine learning)
```

You will open **http://localhost:8080/auditlens**, sign in, upload a dataset, and get an
animated dashboard with charts, findings, the cleaned file and your full history.

---

## Words you will see (read once)

| Word | Meaning in plain English |
|---|---|
| **Terminal / PowerShell** | A window where you type commands instead of clicking. You press **Enter** after each command. |
| **Command** | One line of text you type into the terminal, for example `node -v`. Type it exactly, including spaces and dots. |
| **Folder path** | The address of a folder, for example `D:\projects\AuditLens AI`. |
| **`cd`** | "Change directory": it moves the terminal into a folder. Most commands only work in the right folder. |
| **Server** | A program that keeps running and waits for requests. You start it, and you **leave that terminal open**. |
| **Port** | A door number on your computer. The website uses 8080, Python uses 8000 and MongoDB uses 27017. |
| **localhost** | "This computer". `http://localhost:8080` means "the server on my own PC, door 8080". |
| **venv** | A private box of Python libraries only for this project, so other projects can't break it. |
| **npm** | Node's package installer. It downloads the JavaScript libraries the backend needs. |
| **pip** | Python's package installer. It downloads the Python libraries (pandas, TensorFlow…). |
| **`.env` file** | A small settings file holding secrets (the database address, the login secret). It is **never** uploaded or shared. |

### How to copy commands from this guide

1. Every command is in a grey box like this:
   ```powershell
   node -v
   ```
2. Copy **one box at a time**, paste it into the terminal (**right-click** or **Ctrl + V**) and press **Enter**.
3. **Wait** until the terminal shows the prompt again (a line ending with `>`) before you run the next box.
4. Lines starting with `#` inside a box are comments. You don't need to type them.

> **Tip:** if a command prints red text, **stop**. Read the "If it fails" note under that step, or the Troubleshooting table at the end.

---

# PART A · Get the project folder

## Step A1 · Put the folder in the right place

**Why:** every command in this guide uses the path `D:\projects\AuditLens AI`. Using the same path means you can copy the commands without changing them.

**Do this:**

1. Find the downloaded file **`AuditLens AI.zip`** (usually in your **Downloads** folder).
2. **Right-click** it and choose **Extract All…**.
3. In the box that asks *"Select a destination"*, type **`D:\projects`** and click **Extract**.
4. Open File Explorer and go to `D:\projects\AuditLens AI`.

**You should see** these items inside:
`backend`, `frontend`, `mlservices`, `powerbi`, `docs`, `README.md`, `SETUP.md`, `.gitignore`.

**If it fails:**
- You see `D:\projects\AuditLens AI\AuditLens AI\backend` (a folder inside a folder): move the inner `AuditLens AI` folder up one level.
- Your PC has no `D:` drive: use `C:\projects` instead, and replace `D:\projects` with `C:\projects` in **every** command below.
- A folder `D:\projects\AuditLens AI` already exists and Windows asks to replace files: click **Replace the files in the destination**. Your `backend\.env` file is kept, because the zip does not contain one.

---

# PART B · Install and check the tools (one time only)

Open PowerShell first: press the **Windows key**, type **`powershell`**, press **Enter**.
A blue or black window opens. Keep it open for all of Part B.

## Step B1 · Node.js (runs the backend)

**Check it:**
```powershell
node -v
```
**You should see** a version such as `v24.x.x`. Any number **20 or higher** is fine.

**If you see** *"node is not recognized"*:
1. Go to **https://nodejs.org**, download the **LTS** Windows installer (`.msi`).
2. Run it and click **Next** on every screen (keep all defaults).
3. **Close PowerShell, open it again**, and run `node -v` again.

## Step B2 · Python 3.12 (runs the analysis and machine learning)

**Why 3.12 exactly?** TensorFlow (the deep-learning library this project needs) does **not** work on newer Pythons such as 3.13, 3.14 or 3.15 yet. Your PC can keep several Python versions side by side.

**Check it:**
```powershell
py -0
```
**You should see** a list of Pythons. One line must contain **`3.12`**, for example ` -V:3.12   Python 3.12 (64-bit)`.

**If 3.12 is missing:**
1. Go to **https://www.python.org/downloads/windows/**.
2. Find the newest **Python 3.12.x** release that has a **"Windows installer (64-bit)"** link and download it.
3. Run it. On the **first** screen, tick **"Add python.exe to PATH"**, then click **Install Now**.
4. When it finishes, click **"Disable path length limit"** if that button appears.
5. Close and reopen PowerShell, and run `py -0` again.

## Step B3 · MongoDB (the database)

**Check it is running:**
```powershell
Get-Service MongoDB
```
**You should see** `Running` in the Status column.

**If it says `Stopped`:** press the Windows key, type **Services**, open it, find **MongoDB Server**, right-click it and choose **Start**.

**If it says "Cannot find any service"**, MongoDB is not installed:
1. Go to **https://www.mongodb.com/try/download/community**, choose **Windows**, **msi**, and download.
2. Run the installer: choose **Complete**, keep **"Install MongoDB as a Service"** ticked, and keep **"Install MongoDB Compass"** ticked (Compass lets you look inside the database).
3. Run `Get-Service MongoDB` again.

## Step B4 · Visual C++ Redistributable (TensorFlow needs it)

**Why:** TensorFlow uses Microsoft C++ files. Without them you get a *"DLL load failed"* error.

1. Search the web for **"Microsoft Visual C++ Redistributable latest supported downloads"** and open the **learn.microsoft.com** page.
2. Download **X64** (`vc_redist.x64.exe`) and run it.
3. If it says *"another version is already installed"*, that's fine: close it.

## Step B5 · VS Code (the code editor)

1. If it is not installed, download it from **https://code.visualstudio.com** and install it. Tick **"Add to PATH"** during the install.
2. Open VS Code, click the **Extensions** icon on the left (four small squares), and install:
   - **Python** (by Microsoft)
   - **Jupyter** (by Microsoft)

## Step B6 · Git (saves versions of your code, needed for GitHub)

```powershell
git --version
```
**You should see** `git version 2.x`. If it is *"not recognized"*, install it from **https://git-scm.com/download/win** (keep all defaults), then reopen PowerShell.

> Power BI Desktop is **not** needed yet. You will install it in Phase 10.

---

# PART C · Set up the project

## Step C1 · Open the project in VS Code

1. Open VS Code.
2. Click **File → Open Folder…**, choose **`D:\projects\AuditLens AI`** and click **Select Folder**.
3. If VS Code asks *"Do you trust the authors of the files in this folder?"*, click **Yes, I trust the authors**.
4. Open a terminal **inside** VS Code: top menu **Terminal → New Terminal**.
5. A panel opens at the bottom. On its right side, a small drop-down should say **powershell**. If it says something else, click the **⌄** next to the **+** and choose **PowerShell**.

From now on, **"the terminal"** means this panel in VS Code.
You can open more terminals with the **+** button. Each one shows as a tab on the right.

## Step C2 · Create the Python environment (venv)

**Why:** this creates `mlservices\venv`, a private Python 3.12 just for this project.

Go to the Python folder:
```powershell
cd "D:\projects\AuditLens AI\mlservices"
```
**You should see** the prompt change to `PS D:\projects\AuditLens AI\mlservices>`.

Create the venv (takes about 20 seconds; nothing is printed when it works):
```powershell
py -3.12 -m venv venv
```

Switch it on ("activate" it):
```powershell
.\venv\Scripts\Activate.ps1
```
**You should see** **`(venv)`** in green at the start of the prompt.
That means every `python` and `pip` command now uses the project's own Python.

**If you see** *"running scripts is disabled on this system"*: Windows is blocking the activate script. Allow scripts for your user account only (this is a common, safe setting), then activate again:
```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```
Type **`Y`** and press Enter if asked, then:
```powershell
.\venv\Scripts\Activate.ps1
```

Confirm the version:
```powershell
python --version
```
**You should see** `Python 3.12.x`. If it shows another version, the venv is not active: run the `Activate.ps1` line again.

> **Remember:** each **new** terminal starts *without* `(venv)`. Whenever you need Python, first `cd` into `mlservices`, then run `.\venv\Scripts\Activate.ps1`.

## Step C3 · Install the Python libraries (5 to 15 minutes)

**Why:** this downloads pandas, NumPy, scikit-learn, XGBoost, TensorFlow and the other libraries listed in `requirements.txt` (about 1.5 GB).

Make sure the prompt still shows `(venv)`. Then update pip first:
```powershell
python -m pip install --upgrade pip
```

Install everything:
```powershell
pip install -r requirements.txt
```
**You will see** many lines scrolling (`Collecting…`, `Downloading…`). This is normal.
**It worked** when the last line starts with **`Successfully installed`**.

Save the exact versions that worked, so the project can be rebuilt identically later:
```powershell
pip freeze | Out-File -Encoding ascii requirements-lock.txt
```

Register this Python for Jupyter notebooks (you will use them from Phase 6):
```powershell
python -m ipykernel install --user --name auditlens-ai --display-name "Python 3.12 (AuditLens AI)"
```
**You should see** `Installed kernelspec auditlens-ai in …`.

Now check that every library loads:
```powershell
python check_environment.py --pretty
```
**You should see** `"ok": true` near the top and `"missing": []` at the bottom.
The first run takes 10 to 20 seconds because TensorFlow is large.

**If it fails:**

| What you see | What it means | What to do |
|---|---|---|
| `Could not find a version that satisfies the requirement tensorflow` | The venv is not Python 3.12 | Delete the `mlservices\venv` folder and redo Step C2 |
| `DLL load failed` when importing tensorflow | The Visual C++ files are missing | Do Step B4, then run `check_environment.py` again |
| `OSError: [Errno 2] No such file or directory` with a very long path | Windows' 260-character path limit | See "Long paths" below |
| `Read timed out` / `connection` errors | Slow or broken internet | Run `pip install -r requirements.txt` again; it continues where it stopped |
| `"missing": ["xyz"]` | One library failed | Run `pip install xyz` (replace xyz with the name shown) |

**Long paths:** open PowerShell **as Administrator** (Windows key → type `powershell` → right-click → *Run as administrator*), run the line below, **restart the PC**, then repeat `pip install -r requirements.txt` with the venv active.
```powershell
New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -Value 1 -PropertyType DWORD -Force
```

## Step C4 · Install the backend packages

**Why:** the backend needs Express (web server), the official MongoDB driver, JWT (login tokens) and a few other libraries.

Open a **second** terminal: click the **+** in the terminal panel. Then:
```powershell
cd "D:\projects\AuditLens AI\backend"
```
```powershell
npm install
```
**You should see** after 20 to 60 seconds something like `added 150 packages … found 0 vulnerabilities`.
A new `node_modules` folder appears inside `backend`. Never edit or upload that folder.

**If you see** `npm WARN …` lines: warnings are fine. Only `npm ERR!` is a real error; check your internet and run `npm install` again.

## Step C5 · Check the `.env` settings file

**Why:** the backend reads its secret settings from `backend\.env`.

In the same terminal:
```powershell
Test-Path .env
```

- **`True`**: the file exists (your old JWT secret was kept and the database name is `auditlens_ai`). Go to Step C6.
- **`False`**: create it now from the example file:
  ```powershell
  copy .env.example .env
  ```
  Then create a long random secret:
  ```powershell
  node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
  ```
  This prints a long line of letters and numbers. **Select it and copy it** (Ctrl + C).
  Open the file:
  ```powershell
  notepad .env
  ```
  Replace `CHANGE_THIS_TO_A_LONG_RANDOM_SECRET` with the value you copied. Save (**Ctrl + S**) and close Notepad.

Your `.env` must contain these lines (your JWT_SECRET will be different):
```
PORT=8080
MONGODB_URI=mongodb://127.0.0.1:27017/auditlens_ai
JWT_SECRET=<your long random value>
JWT_EXPIRES_IN=7d
MAX_UPLOAD_MB=25
LEGACY_DB_NAME=anomai
```

> Never share `.env`, paste it in chats or upload it to GitHub. The `.gitignore` file already stops Git from uploading it.

## Step C6 · Copy your old AnomAI data into the new database (one time)

**Why:** your old project stored users and history in a database called `anomai`. The new project uses `auditlens_ai`. This script **copies** the data across. It **never changes or deletes** the old database.

Still in the `backend` terminal:
```powershell
npm run migrate
```
**You should see** lines such as:
```
Copying "anomai" -> "auditlens_ai"
- users: copied 3 documents
- analysishistories: copied 12 documents
Migration finished. The old database was left untouched.
```
The numbers depend on your data. If a line says **`skipped (already has N documents)`**, that collection was already copied before. That's fine: running the script twice never duplicates data.
If it says **`Nothing to copy: "anomai" has no collections`**, you never used the old app. That's also fine.

Now create the collections and indexes the app needs:
```powershell
npm run setup
```
**You should see** `MongoDB ready: auditlens_ai` and `Collections ready: users, analysishistories`.

**Want to see the data?** Open **MongoDB Compass** → click **Connect** (the default `mongodb://localhost:27017` is correct) → open **auditlens_ai** → **users** / **analysishistories**.

---

# PART D · Run the app

You need **two servers running at the same time**, each in its own terminal.
Don't close these terminals while you use the app.

## Step D1 · Terminal 1: the Python service

> **From Phase 4 on, skip this step.** The backend starts Python by itself, so only Step D2 (`npm start`) is needed. See `PHASE4.md`.

Click **+** for a new terminal, then run these one at a time:
```powershell
cd "D:\projects\AuditLens AI\mlservices"
```
```powershell
.\venv\Scripts\Activate.ps1
```
```powershell
python -m uvicorn app.main:app --reload --port 8000
```
**You should see** after a few seconds:
```
INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)
INFO:     Application startup complete.
```
Leave this terminal alone. (This FastAPI service is temporary: from Phase 4 the backend calls Python directly through `child_process`.)

## Step D2 · Terminal 2: the backend

Click **+** for another terminal:
```powershell
cd "D:\projects\AuditLens AI\backend"
```
```powershell
npm start
```
**You should see:**
```
[AuditLens AI] MongoDB connected: auditlens_ai
[AuditLens AI] Backend: http://localhost:8080/auditlens
```

**If you see** `EADDRINUSE: address already in use :::8080`: another copy is already running (perhaps your old AnomAI backend). Find the terminal running it and press **Ctrl + C**, then run `npm start` again.

**If you see** `MongoDB connection failed`: MongoDB is stopped. Do Step B3 again.

## Step D3 · Open the website

Open **Chrome** or **Edge** and go to:

**http://localhost:8080/auditlens**

You should see the green **AuditLens AI** sign-in screen, with a magnifying lens scanning a ledger on the left.

> The charts and fonts load from the internet (CDN). Without internet the app still works, but charts show a notice instead.

## How to stop and start again later

- **Stop:** click a server's terminal and press **Ctrl + C**. Do this for both.
- **Start again another day:** open the folder in VS Code and repeat **Step D1** and **Step D2** only. You don't need to repeat Parts A to C.

---

# PART E · Test everything (tick each box)

Do these in the browser. Each line says what should happen.

### E1 · Health checks (open each address)

| Open this address | You should see |
|---|---|
| http://localhost:8080/api/health | `"success":true`, `"database":"connected"`, `"mlService":"healthy"` |
| http://localhost:8080/api/health/python | `"success":true`, `"python":"3.12.x"`, `"missing":[]` (the first call can take 15 seconds) |

### E2 · Sign in

- [ ] Click **Create account**: the green highlight slides across.
- [ ] Type a password: the four-bar strength meter fills and shows *Weak / Fair / Good / Strong*.
- [ ] Click the **eye** icon: the password becomes visible.
- [ ] Try signing in with a wrong password: the card shakes and shows *"Invalid email or password."*
- [ ] Sign in with your **old AnomAI account** (it was copied in Step C6), or create a new one.
- [ ] A green **"Welcome"** message pops up at the bottom right and slides away by itself.

### E3 · Workspace (Analyze data)

- [ ] The top bar shows three green dots: **API**, **Database** and **ML service**. Click the ↻ button to re-check them.
- [ ] Drag **`D:\projects\AuditLens AI\mlservices\datasets\auditlens_enterprise_test.csv`** onto the dashed box. The box glows while you drag, a file card appears, and a **preview of the first 5 rows** slides in.
- [ ] Try a wrong file type (for example a `.png`): the box shakes and a red message explains why.
- [ ] Click **Analyze dataset**: the bar shows real upload progress, then a moving stripe with a seconds counter while the server works.
- [ ] Results appear:
  - a reliability banner
  - **six KPI cards** whose numbers count up (click a card to jump to its section)
  - **four charts** that animate as you scroll to them
- [ ] **Findings explorer:**
  - type in search
  - click the **High / Medium / Low** chips
  - change the method filter
  - click the column headers **Row / Severity / Confidence** to sort
  - **click any row** to expand its evidence and recommended action
- [ ] **Detected schema:** search for a column name.
- [ ] **Remediation:** switch between **Automatic changes** and **Needs review**. Old values are shown crossed out in red, new values in green.
- [ ] Click **Findings CSV**: a CSV downloads.
- [ ] Click **Cleaned CSV**: the cleaned dataset downloads.

### E4 · History

- [ ] Click **Analysis history** in the left sidebar. The page changes without reloading.
- [ ] Three summary cards count up, and every analysis has an animated score ring.
- [ ] Search by file name and change **Newest / Oldest / Best / Worst score**.
- [ ] Click **Open dashboard** on an old analysis: the full dashboard appears. Click **Back to history**.
- [ ] Click **Cleaned file** on an **old** analysis: it still downloads (old files were kept).

### E5 · Business audit

- [ ] Click **Business audit** in the sidebar.
- [ ] Click **Template** next to `orders.csv` and `invoices.csv` to download the empty templates. Fill in a few rows in Excel and save them as **CSV UTF-8**.
- [ ] Drag the files in, or use **Choose files** / **Choose folder**. Each slot turns green with its row count.
- [ ] Click **Verify & analyze**: the KPI cards, discrepancy table, category chips and vendor-risk chart appear.
- [ ] Enter a confirmed amount and an evidence ID, then click **Record final review**: **Verified savings** updates.
- [ ] Click **summary.csv / findings.csv / risks.csv**: they download (these feed Power BI in Phase 10).

### E6 · Mobile view and sign out

- [ ] Make the browser window narrow: the sidebar hides behind a **☰** button. Click it to slide the menu in.
- [ ] Click the **sign-out** icon next to your name at the bottom of the sidebar: you return to the sign-in screen.

### E7 · Python tests (optional but recommended)

Open a third terminal:
```powershell
cd "D:\projects\AuditLens AI\mlservices"
```
```powershell
.\venv\Scripts\Activate.ps1
```
```powershell
python test_pipeline.py
```
**It worked** if it finishes without a red `Traceback`.

---

# PART F · Save your work to GitHub

**Why:** GitHub keeps a safe online copy and shows your examiner the project's history.

Open a new terminal and stop no servers. Then:
```powershell
cd "D:\projects\AuditLens AI"
```
Create the Git repository with a branch called `main`:
```powershell
git init -b main
```
If Git has never been used on this PC, tell it who you are (use your own name and email):
```powershell
git config --global user.name "Your Name"
```
```powershell
git config --global user.email "you@example.com"
```
Stage all files:
```powershell
git add -A
```
**Check before committing:**
```powershell
git status
```
Read the green list carefully:
- There must be **no `backend/.env`** in the list. (`backend/.env.example` is fine and should be there.)
- There must be **no `node_modules`** and **no `venv`** in the list.

If `.env` appears, **stop** and check that the `.gitignore` file exists in `D:\projects\AuditLens AI`.

Save a version (a "commit"):
```powershell
git commit -m "Phase 1: AuditLens AI setup, architecture and interactive frontend"
```

Create the online repository:
1. Go to **https://github.com**, sign in, click **+** (top right) → **New repository**.
2. Name: **`auditlens-ai`**. Choose **Private**.
3. Do **not** tick *Add a README*, *.gitignore* or *license* (you already have them).
4. Click **Create repository**.

Connect and upload. Replace **YOUR-USERNAME** with your GitHub username:
```powershell
git remote add origin https://github.com/YOUR-USERNAME/auditlens-ai.git
```
```powershell
git push -u origin main
```
The first time, a browser window asks you to sign in to GitHub. Approve it.
Refresh the GitHub page: your files are now there.

---

# Troubleshooting (most common problems)

| Problem | Cause | Fix |
|---|---|---|
| `… is not recognized as the name of a cmdlet` | The tool isn't installed, or PowerShell was opened before it was installed | Install it (Part B) and **reopen** the terminal |
| No `(venv)` in the prompt | The venv isn't active in this terminal | `cd "D:\projects\AuditLens AI\mlservices"` then `.\venv\Scripts\Activate.ps1` |
| `uvicorn is not recognized` or `Fatal error in launcher` | The venv is not active, or the folder was renamed | Activate the venv and use `python -m uvicorn …` |
| The page shows *"This site can't be reached"* | The backend isn't running | Do Step D2, and keep that terminal open |
| Top bar shows a red **ML service** dot | The Python service isn't running | Do Step D1 |
| Top bar shows a red **Database** dot | MongoDB is stopped | Step B3 |
| Upload fails with *"ML service unavailable"* | Same as the red ML dot | Step D1 |
| *"Session expired"* and you're sent back to sign in | Your login token is older than 7 days, or the JWT secret changed | Just sign in again |
| Old account can't sign in | The migration wasn't run | `npm run migrate` in `backend` (Step C6) |
| Charts show *"Charts need an internet connection"* | Chart.js loads from the internet | Connect to the internet and refresh |
| The page looks old or unstyled after an update | The browser cached old files | Press **Ctrl + Shift + R** to hard-refresh |
| `EADDRINUSE :::8080` or `:8000` | Another server is using the port | Close the other server with **Ctrl + C** |

---

## Phase 1 is complete when

- [ ] `/api/health` and `/api/health/python` both show success, with `"missing": []`
- [ ] You can sign in with your old account, and your old history is visible
- [ ] A new upload produces the full animated dashboard
- [ ] The business audit page runs an audit and records a review
- [ ] The code is on GitHub **without** any `.env` file

When everything is ticked, reply **"Phase 1 confirmed"** and we move to Phase 2.
For viva preparation, read `docs/viva-notes.md`.
