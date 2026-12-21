# AuditLens AI · Phase 3 guide (for complete beginners)

**Phase 3 = File and folder upload, with drag-and-drop, preview, progress and validation.**

Phases 1 and 2 must already work on your computer (`SETUP.md`, `PHASE2.md`).
Do the steps **in order**. Expect about **30 minutes**.

---

## What is new in Phase 3

| New thing | What it means in plain English |
|---|---|
| **Upload center** (new menu item) | One page to bring data in: **one file, many files, or a whole folder**. |
| **Drag and drop** | Drag files **or folders** from File Explorer onto the dashed box. Sub-folders are kept, e.g. `Q1 Data/invoices/march.csv`. |
| **Checks before upload** | The browser checks each file first: wrong format, empty, too big, chosen twice, system files like `~$book.xlsx`. Bad files are **skipped with a reason**. |
| **Quick preview** | The eye icon shows the first rows of a CSV/TSV/TXT/JSON file **before** uploading. |
| **Real progress** | Every file has its own progress bar, plus one bar for the whole upload. |
| **Originals preserved** | Every file is stored **exactly as uploaded**, read-only, in `backend/storage/originals`. You can always download the original. |
| **Duplicate protection** | Each file gets a **SHA-256 fingerprint**. The same content is never stored twice, even under another name. |
| **Python validation** | Python reads each file (all 7 formats: CSV, TSV, TXT, Excel, JSON, XML, Parquet), finds the encoding, separator and Excel sheet, and reports problems in plain words. |
| **Dataset library** | Every uploaded file of your company: search, filter, open its report (columns, types, blanks, preview), download, **Analyze**, delete. |

### Who can do what (new permissions)

| | Admin | Data analyst | Finance manager | Vendor |
|---|:-:|:-:|:-:|:-:|
| Upload files and folders | ✓ | ✓ | ✓ | |
| Browse, preview, download datasets | ✓ | ✓ | ✓ | |
| Analyze a dataset | ✓ | ✓ | | |
| Delete a dataset | ✓ | | | |

### What each file's status means

| Status | Meaning |
|---|---|
| **Valid** | Read correctly, no problems. |
| **Warnings** | Readable, but something needs attention (duplicate rows, empty columns, repeated column names…). |
| **Unreadable** | Could not be read (broken JSON, rows with different numbers of cells…). The reason is shown. Fix the file and upload it again. |
| **Already uploaded** | The same content is already in the library. Not stored again. |
| **Skipped** | The browser refused it before sending (wrong format, empty, too big). |

---

# PART A · Rename the project folder to "AuditLens AI" (one time)

**Why:** the project is now named **AuditLens AI** everywhere, including the folder.

### Step A1 · Close everything that uses the folder
Windows will not rename a folder that is open in a program.
1. In VS Code, stop both servers: click each terminal, press **Ctrl + C**.
2. Close **VS Code** completely (**File → Exit**).
3. Close any PowerShell or File Explorer window that is inside the project folder.

### Step A2 · Rename it
1. Open File Explorer and go to `D:\projects`.
2. Right-click the folder **AuditLensAi** → **Rename** → type **`AuditLens AI`** → **Enter**.

**If Windows says "The action can't be completed because the folder is open":**
something is still using it. Close it, or restart the computer, then try again.

### Step A3 · Reopen it
VS Code → **File → Open Folder…** → `D:\projects\AuditLens AI` → **Select Folder**.

> **Important: the name has a space.** In PowerShell, always put such paths in quotes:
> `cd "D:\projects\AuditLens AI\backend"`. Without the quotes PowerShell stops at the space.

> **After renaming,** start the Python service with `python -m uvicorn …` (as in this guide),
> not with plain `uvicorn …`. The small `uvicorn.exe` launcher inside the venv remembers the
> old folder name and would show *"Fatal error in launcher"*. `python -m` always works.

### Step A4 · Tidy up GitHub (one time)
Your first GitHub upload accidentally included the old Phase 1 copy that sits **inside**
the project (the inner `AuditLensAi` folder). The `.gitignore` file now excludes it.
This command removes it **from GitHub only**. The folder on your PC is not deleted:
```powershell
cd "D:\projects\AuditLens AI\backend"
```
```powershell
git rm -r --cached AuditLensAi
```
You'll see many `rm 'AuditLensAi/...'` lines. They go with your Phase 3 commit in Part F.

---

# PART B · Update and check

Phase 3 adds **no new packages**, so there is nothing to install.

### Step B1 · Run the automated tests
```powershell
cd "D:\projects\AuditLens AI\backend"
```
```powershell
npm test
```
It takes about one minute (every upload is checked by Python). **You should see:**
```
ℹ tests 12
ℹ pass 12
ℹ fail 0
```
(6 tests from Phase 2 + 6 new upload tests.) They use their own test databases and delete the files they create.

### Step B2 · Run the Python tests
Open a second terminal:
```powershell
cd "D:\projects\AuditLens AI\mlservices"
```
```powershell
.\venv\Scripts\Activate.ps1
```
```powershell
python -m pytest test_inspector.py -v
```
**You should see** `20 passed`. These build a small file in every format (CSV, TSV, TXT, Excel,
JSON, JSON Lines, XML, Parquet) plus broken files, and check the validator's answer for each.

---

# PART C · Run the app

**Terminal 1 (Python):** the venv is already active from B2:
```powershell
python -m uvicorn app.main:app --reload --port 8000
```
Wait for `Application startup complete.`

**Terminal 2 (backend):**
```powershell
cd "D:\projects\AuditLens AI\backend"
```
```powershell
npm start
```
You should see `Collections ready: …, datasets, uploadBatches, …`.

Open **http://localhost:8080/auditlens** and press **Ctrl + Shift + R** once.

---

# PART D · Test the Upload center (tick each box)

### D1 · Prepare a test folder (2 minutes)
1. On your Desktop, make a folder **`Q1 Data`** with a sub-folder **`receipts`**.
2. Copy these two files from `D:\projects\AuditLens AI\mlservices\datasets` into **Q1 Data**: `test_dataset.csv` and `auditlens_enterprise_test.csv`.
3. Open Notepad, type the 3 lines below, and save as **`Q1 Data\receipts\grn.csv`** (choose *Save as type: All files*):
   ```
   grn,po,qty
   GRN-1,PO-1,10
   GRN-1,PO-1,10
   ```
4. In Notepad, type `[{"a": 1},` and save as **`Q1 Data\broken.json`**.
5. Save an empty Notepad file as **`Q1 Data\empty.csv`**.
6. Put any **PDF or image** into **Q1 Data**.
7. Optional: any Excel file (`.xlsx`) of your own.

### D2 · Upload the folder
1. Sign in as the admin → left menu **Upload center**.
- [ ] The page shows 4 cards (Files in library, Ready, Need attention, Unreadable) and a dashed drop box.
2. **Drag the `Q1 Data` folder** from the Desktop onto the dashed box. (Or click **Choose folder**, pick `Q1 Data`, and click **Upload** in the browser's question.)
- [ ] A list appears titled **Folder "Q1 Data"**, showing sub-folder paths like `Q1 Data/receipts`.
- [ ] The PDF/image shows **Skipped: format not supported**; `empty.csv` shows **Skipped: Empty file**.
3. Click the **eye** icon on `test_dataset.csv`.
- [ ] A panel shows its first rows *before* uploading.
4. Click **Upload N files**.
- [ ] Each file shows a moving progress bar, then **Checking…**, then its result.
- [ ] `test_dataset.csv` is **Valid**. `auditlens_enterprise_test.csv` and `grn.csv` show **Warnings** (they contain duplicate rows on purpose). `broken.json` shows **Unreadable** with the reason *Invalid JSON…*.
- [ ] The bottom line says *Finished: … stored, … skipped* and a green message appears.

### D3 · Open a report
1. In **Dataset library**, click the `auditlens_enterprise_test.csv` row.
- [ ] A panel shows rows, columns, blank cells, duplicate rows, encoding, separator, who uploaded it, the **SHA-256 fingerprint**, a **Columns** table (type, blanks, unique values, examples) and a **Data preview**.
2. If you uploaded an Excel file with several sheets, open it.
- [ ] *Sheet used* names the sheet that was read, e.g. "Invoices (of 2)".

### D4 · Duplicates
1. On the Desktop, make a copy of `Q1 Data\test_dataset.csv`, rename the copy to `copy.csv`, drag **that one file** onto the box and upload.
- [ ] It shows **Already uploaded** and *Same content as "Q1 Data/…" uploaded … ago*. Nothing new is stored.

### D5 · Filters, download, export
- [ ] Type `receipts` in the search box: only `grn.csv` stays.
- [ ] Click the **Warnings** chip or the **Need attention** card: only files with warnings appear.
- [ ] Choose a format in **All formats**, or an upload in **All uploads**.
- [ ] Click a **Recent uploads** item: the library shows only that upload's files.
- [ ] The **download** icon saves the original file. Open it: it is byte-for-byte the same as yours.
- [ ] **Export list** downloads a CSV of the library.

### D6 · Analyze from the library
1. Click the **chart** icon on the `auditlens_enterprise_test.csv` row (or **Analyze** in its panel).
- [ ] After a few seconds you are taken to **Analysis history** with the full results dashboard.
- [ ] Back in the Upload center, that row now says *analysed … ago*.
- [ ] `broken.json` has **no** Analyze button (an unreadable file can't be analysed).

### D7 · Delete
1. Click the **trash** icon on `broken.json` → **Delete dataset**.
- [ ] A warning box appears first, then the file disappears and the cards update.
- [ ] **Team & company → Activity log** shows *uploaded … file(s) to the dataset library* and *deleted dataset "broken.json"*.

### D8 · Roles
Use a private window (**Ctrl + Shift + N**) and the team members from Phase 2:
- [ ] **Finance manager:** sees Upload center, can upload and download, but has **no Analyze and no Delete** icons.
- [ ] **Data analyst:** can upload and Analyze, but has **no Delete** icon.
- [ ] **Vendor:** has no Upload center. Typing `/datasets` in the address bar sends them back to *My vendor profile*.

### D9 · Phone size
Press **F12** → click the phone icon (or make the window narrow).
- [ ] The drop box buttons stack, and the tables scroll sideways instead of breaking.

---

# PART E · Where things are stored

| What | Where |
|---|---|
| Original files | `backend\storage\originals\<company id>\<dataset id>.<ext>` (read-only) |
| One record per file | MongoDB collection **`datasets`** (name, folder path, size, SHA-256, status, report, columns, preview) |
| One record per upload | MongoDB collection **`uploadBatches`** (single / files / folder, counts) |
| Temporary files during upload | `backend\uploads` (emptied automatically) |

`backend\storage` and `backend\uploads` are in `.gitignore`: **your data never goes to GitHub.**

Optional limits in `backend\.env` (defaults shown):
```
MAX_UPLOAD_MB=25      # one file
MAX_BATCH_FILES=50    # files in one upload
MAX_BATCH_MB=200      # all files of one upload together
```

---

# PART F · Save to GitHub
```powershell
cd "D:\projects\AuditLens AI"
```
```powershell
git status
```
Check that `backend/.env` and `backend/storage` are **not** listed. The `deleted: AuditLensAi/...` lines from Step A4 are expected.
```powershell
git add .
```
```powershell
git commit -m "Phase 3: file and folder upload with validation, preview and dataset library"
```
```powershell
git push
```

---

# Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| Can't rename the folder ("in use") | VS Code or a terminal is open inside it | Close them all (Part A1) or restart the PC |
| `Fatal error in launcher` when starting Python | The folder was renamed | Use `python -m uvicorn app.main:app --reload --port 8000` |
| `cd : A positional parameter cannot be found…` | The path has a space and no quotes | `cd "D:\projects\AuditLens AI\backend"` |
| No **Upload center** in the menu | Old files cached, or you are a vendor | **Ctrl + Shift + R**; vendors don't have it |
| Every file says **Not checked** | Python could not start | Check that `mlservices\venv` exists; restart the backend |
| A folder drop does nothing | Old browser | Use **Choose folder** instead (Chrome or Edge recommended) |
| *"This upload is already complete"* | The upload was closed | Start a new upload |
| *"One upload can be at most 200 MB"* | Too much data at once | Upload in parts, or raise `MAX_BATCH_MB` in `.env` |
| Analyze says *ML service is unavailable* | The Python service (Terminal 1) is not running | Start it (Part C) |

---

## Phase 3 is complete when

- [ ] The project folder is `D:\projects\AuditLens AI` and opens in VS Code
- [ ] `npm test` shows **12 pass** and `python -m pytest test_inspector.py` shows **20 passed**
- [ ] A whole folder uploaded with progress bars, and bad files were skipped or marked with a reason
- [ ] Reports show columns and a preview, duplicates are caught, originals download unchanged
- [ ] Analyze from the library opens the results in Analysis history
- [ ] Each role saw only what it is allowed to do
- [ ] The code is on GitHub without `.env` or `storage`

When everything is ticked, reply **"Phase 3 confirmed"** and we move to **Phase 4: data analytics and cleaning**.
For the viva, read the **Phase 3** section of `docs/viva-notes.md`.
