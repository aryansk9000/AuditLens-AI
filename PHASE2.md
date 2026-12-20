# AuditLens AI · Phase 2 guide (for complete beginners)

**Phase 2 = Authentication with roles + companies + vendor management.**

This guide assumes Phase 1 already works on your computer (`SETUP.md`). Do the steps
**in order**. Every step says **why**, **what to type or click**, and **what you should see**.

Expect it to take **30 to 45 minutes**, most of it clicking through the tests in Parts C to E.

---

## What is new in Phase 2 (read this first)

Think of a real business that uses AuditLens AI. Different people need different
powers, and one business must never see another business's data. Phase 2 adds exactly that.

| New thing | What it means in plain English |
|---|---|
| **Companies** | Every account now belongs to a company. Each company is a private workspace. |
| **4 roles** | **Company administrator**, **Data analyst**, **Finance manager**, **Vendor**. Each role sees different menus and can do different things. |
| **Vendors page** | A list of the company's suppliers: add, edit, search, filter, delete, export to CSV. Codes like `VEN-0001` are made automatically. |
| **Team & company page** (admin only) | Add team members, change their role, reset passwords, disable accounts, edit the company profile, see the permission table and the activity log. |
| **My account page** | Your profile, what your role is allowed to do, and a "change password" form. |
| **Vendor portal** | A supplier can sign in and update **only** their own contact details. |
| **Activity log** | A record of who did what and when (sign-ins, new vendors, role changes, audits). |
| **Safer sign-in** | 5 wrong passwords in 15 minutes locks that email for a while. New members must set their own password at their first sign-in. |
| **Official MongoDB driver** | Behind the scenes the backend no longer uses the Mongoose library. It talks to MongoDB with the official driver, as the project specification asks. |

### Who can do what

| | Admin | Data analyst | Finance manager | Vendor |
|---|:-:|:-:|:-:|:-:|
| Upload and analyse datasets | ✓ | ✓ | | |
| See the company's analysis history | ✓ | ✓ | ✓ | |
| Run business audits | ✓ | ✓ | ✓ | |
| Record verified savings (review an audit) | ✓ | | ✓ | |
| See vendors | ✓ | ✓ | ✓ | |
| Add and edit vendors | ✓ | | ✓ | |
| Delete vendors | ✓ | | | |
| Manage the team, company profile, activity log | ✓ | | | |
| Edit own supplier contact details | | | | ✓ |

### What happens to your old account?

The first time the Phase 2 backend starts, it **upgrades** your existing account:

- It creates a company called **"&lt;your name&gt;'s company"** (you can rename it later).
- Your account becomes that company's **Company administrator**.
- Your old analyses and audits are attached to that company, so nothing disappears.

Nothing is deleted. We still make a backup first (Step A4), just to be safe.

---

## Words you will see (read once)

| Word | Meaning in plain English |
|---|---|
| **Role** | The job title inside the app. It decides which menus and buttons you get. |
| **Permission** | One allowed action, for example "add and edit vendors". A role is a bundle of permissions. |
| **Company / workspace** | A private area. Users, vendors and history of one company are invisible to every other company. |
| **Temporary password** | A password the admin gives a new member. The member must replace it at first sign-in. |
| **Disable** | Block a person from signing in, without deleting them (so the history still says who did what). |
| **Private / Incognito window** | A browser window that doesn't share sign-ins with your normal window. We use it to be two people at once. Chrome: **Ctrl + Shift + N**. Edge: **Ctrl + Shift + N**. |
| **403 / 404 / 409 / 429** | Server answers: 403 = "not allowed", 404 = "not found", 409 = "already exists / conflict", 429 = "too many tries". |

---

# PART A · Get the Phase 2 code ready

## Step A1 · Stop the running servers

**Why:** files are about to change; the old backend must not keep running.

In VS Code, click each terminal that is running a server (Python / backend) and press **Ctrl + C**.
If a terminal asks *"Terminate batch job (Y/N)?"*, type `Y` and press **Enter**.

## Step A2 · Put the new files in place

- **If you work in `D:\projects\AuditLens AI`** on this computer: it is **already updated**. Go to Step A3.
- **If you downloaded `AuditLens AI.zip`** (for example on another computer):
  1. Right-click the zip → **Extract All…** → extract it to your **Downloads** folder.
  2. Open the extracted `AuditLens AI` folder, select everything inside (**Ctrl + A**), copy (**Ctrl + C**).
  3. Open `D:\projects\AuditLens AI`, paste (**Ctrl + V**) and choose **Replace the files in the destination**.
  4. Delete the folder `D:\projects\AuditLens AI\backend\models` if it still exists (Phase 2 no longer uses it).

  The zip does **not** contain `backend\.env`, `backend\node_modules` or `mlservices\venv`,
  so your settings, installed packages and Python environment stay as they are.

## Step A3 · Update the backend packages

**Why:** Phase 2 removed the Mongoose library. `npm install` makes the installed packages match `package.json`.

Open a terminal (**Terminal → New Terminal**) and run one box at a time:
```powershell
cd "D:\projects\AuditLens AI\backend"
```
```powershell
npm install
```
**You should see** something like `removed 6 packages` (or `up to date`) and **no red `ERR!` lines**.

## Step A4 · Back up your database (one time, recommended)

**Why:** Step A5 upgrades your old account to the new company format. A backup lets you undo it if anything ever goes wrong.

Make sure MongoDB is running (as in Phase 1), then in the same terminal:
```powershell
npm run backup
```
**You should see:**
```
Backing up "auditlens_ai" -> "auditlens_ai_backup_20261218_2130"
- users: 1 document(s)
- analysishistories: 2 document(s)
...
Backup finished. Your original database was not changed.
```
(Your numbers and the date part of the name will be different.)

> **To restore later:** open `backend\.env` and change the database name at the end of
> `MONGODB_URI` from `auditlens_ai` to the backup's name, then restart the backend.

## Step A5 · Prepare the database

**Why:** this creates the new collections (companies, vendors, activityLogs), adds the
validation rules and indexes, and upgrades your old account.
```powershell
npm run setup
```
**You should see:**
```
[AuditLens AI] MongoDB connected: auditlens_ai
[AuditLens AI] Collections ready: companies, users, vendors, activityLogs, analysishistories, businessAudits
[AuditLens AI] Upgraded 1 older account(s): each now has its own company and the admin role.
  companies          1 document(s)
  users              1 document(s)
  vendors            0 document(s)
  ...
MongoDB setup finished.
```
The **"Upgraded … account(s)"** line appears **only the first time**. Running it again is safe and changes nothing.

## Step A6 · Run the automated tests

**Why:** 6 tests check registration, vendors, company isolation, every role and account
safety in about 5 seconds. They use their **own** database called `auditlens_test`
and delete it at the end, so your real data is never touched.
```powershell
npm test
```
**You should see** at the end:
```
ℹ tests 6
ℹ pass 6
ℹ fail 0
```
**If a test fails:** check that MongoDB is running, then run `npm test` again. If it still fails, copy the red text and send it to me.

---

# PART B · Run the app

Exactly like Phase 1: **two terminals, both left open.**

## Step B1 · Terminal 1: the Python service
```powershell
cd "D:\projects\AuditLens AI\mlservices"
```
```powershell
.\venv\Scripts\Activate.ps1
```
```powershell
python -m uvicorn app.main:app --reload --port 8000
```
Wait for `Application startup complete.`

## Step B2 · Terminal 2: the backend
Click **+** for a new terminal:
```powershell
cd "D:\projects\AuditLens AI\backend"
```
```powershell
npm start
```
**You should see:**
```
[AuditLens AI] MongoDB connected: auditlens_ai
[AuditLens AI] Collections ready: companies, users, vendors, activityLogs, analysishistories, businessAudits
[AuditLens AI] Backend: http://localhost:8080/auditlens
```

## Step B3 · Open the website

Go to **http://localhost:8080/auditlens** and press **Ctrl + Shift + R** once
(this makes the browser load the new Phase 2 files instead of old cached ones).

---

# PART C · Test as the company administrator (your own account)

Tick each box as you go.

### C1 · Sign in and look around
- [ ] Sign in with your **existing** email and password.
- [ ] Under the **AuditLens AI** logo you now see your company name (for example *"xyz's company"*).
- [ ] The left menu has three groups: **Workspace** (Analyze data, Analysis history, Business audit),
      **Management** (Vendors, Team & company) and **Account** (My account).
- [ ] **Analysis history** still shows your old analyses, now with *"by &lt;your name&gt;"*.

### C2 · Rename your company
1. Click **Team & company**. Scroll to **Company profile**.
2. Change **Company name** (for example `Sharma Traders`), type an **Industry** and **Country**, keep currency **INR**.
3. Click **Save profile**.
- [ ] A green message says it was saved and the name under the logo changes.

### C3 · Vendors: add, view, edit, delete
1. Click **Vendors** → **Add vendor**. A panel slides in from the right.
2. Type **Vendor name** `Acme Supplies`, **Category** `Raw materials`, a contact person, email, phone, city, country. Leave **Vendor code** empty.
3. Click **Add vendor**.
- [ ] The vendor appears in the table with code **VEN-0001**.
4. Add two more vendors, and give one of them **Status = On hold**.
- [ ] Codes are **VEN-0002** and **VEN-0003**. The cards at the top count them by status.
5. Try to add `ACME SUPPLIES` again (same name, capital letters).
- [ ] You get an error saying the vendor already exists. Duplicates are blocked.
6. Type in the **search box**, click the status chips (**Active / On hold / Blocked**), use the **category** list.
- [ ] The table filters immediately.
7. **Click a vendor row.**
- [ ] A details panel shows every field and a **Change history** at the bottom.
8. Click **Edit vendor**, change **Payment terms** to `45`, save.
- [ ] The change history now has a new line for that edit.
9. Click **Export CSV**.
- [ ] A `.csv` file downloads; it opens in Excel.
10. Click the **trash icon** on one vendor → **Delete**.
- [ ] A confirmation box appears first; after confirming the vendor disappears.

---

# PART D · Create your team and try each role

You will create three team members, then sign in **as them** in a **private window**,
so you stay signed in as the admin in your normal window.

### D1 · Add a Data analyst
1. **Team & company** → **Add team member**.
2. Name `Anil Analyst`, email `anil@test.com`, Role **Data analyst**.
3. The **Temporary password** box is already filled. Click the **copy** button next to it
   and paste it into Notepad (you need it in a moment).
4. Click **Create account**.
- [ ] Anil appears in the team table with an orange **must set password** label.

### D2 · Add a Finance manager
Same as D1 with name `Farah Finance`, email `farah@test.com`, Role **Finance manager**. Save the temporary password in Notepad too.

### D3 · Add a Vendor user
Same again with name `Ravi Vendor`, email `ravi@test.com`, Role **Vendor**.
- [ ] A **Vendor** dropdown appears. Choose **Acme Supplies**. (A vendor user must be linked to one vendor.)

### D4 · Sign in as the analyst (first sign-in)
1. Open a **private window** (**Ctrl + Shift + N**) and go to http://localhost:8080/auditlens
2. Sign in with `anil@test.com` and Anil's temporary password.
- [ ] Instead of the app you see **"Set your own password"**.
3. Type the temporary password, then a new password twice (at least 8 characters), click **Save new password**.
- [ ] You enter the app. The menu has **Analyze data, Analysis history, Business audit, Vendors, My account**, but **no Team & company**.
4. Open **Vendors**.
- [ ] You can see vendors but there is **no Add vendor button** and **no edit/delete icons** (analysts only read vendors).
5. Click your name at the bottom-left → **My account**.
- [ ] "What your role can do" lists exactly the analyst's permissions.
6. Sign out (the arrow button next to your name).

### D5 · Sign in as the finance manager
Same private window. Sign in as `farah@test.com`, set her own password.
- [ ] The menu has **no Analyze data** (finance doesn't upload datasets), but has history, Business audit and Vendors.
- [ ] On **Vendors** she **can add and edit**, but there is **no delete icon**.
- [ ] Typing http://localhost:8080/team in the address bar sends her back. That page is admin-only.
- [ ] On **Business audit**, after running an audit, she can fill in **2 · Review and confirm savings** and click **Record final review** (an analyst only sees *"Waiting for review"* there).
Sign out.

### D6 · Sign in as the vendor
Sign in as `ravi@test.com`, set his own password.
- [ ] The menu has only **My vendor profile** and **My account**.
- [ ] He sees **Acme Supplies'** details, but can only change **contact person, email, phone, city, country**.
- [ ] Change the phone number and click **Save**: a message says *"Saved: phone."*
- [ ] Back in your **admin** window, open Acme Supplies on the Vendors page: the new phone number and a change-history line are there.

---

# PART E · Safety checks (the important part for your viva)

### E1 · Disable a member
1. In the admin window: **Team & company** → on Anil's row click the **power** icon → confirm.
- [ ] Anil now shows **disabled**.
2. In the private window, try to sign in as Anil.
- [ ] *"This account has been disabled by your company administrator."*
3. Click the power icon again to **enable** him.

### E2 · Reset a password
1. On Farah's row click the **key** icon. Copy the new temporary password, confirm.
- [ ] If Farah was signed in somewhere, she is signed out immediately.
- [ ] Next sign-in, she must set her own password again.

### E3 · Too many wrong passwords
1. In the private window, sign in as `farah@test.com` with a **wrong** password 5 times.
- [ ] The 6th try says *"Too many failed sign-in attempts. Try again in 15 minute(s)."*
      (Wait 15 minutes, or restart the backend with **Ctrl + C** and `npm start`, to clear it.)

### E4 · Companies can't see each other
1. In the private window click **Create company**. Fill in a new name, a new company (for example `Second Test Co`), a new email and password.
- [ ] The new company's **Vendors** page is **empty**, and **Analysis history** is **empty**.
      Your first company's vendors and analyses are invisible here. That is company isolation.

### E5 · The activity log
In the admin window: **Team & company** → scroll to **Activity log**.
- [ ] You see every action you just did: vendors added, team members added, password resets, sign-ins.
- [ ] **Export CSV** downloads it.
- [ ] The **Roles & permissions** table shows the same ✓ / ✗ grid as this guide.

---

# PART F · Save your work to GitHub

In a terminal:
```powershell
cd "D:\projects\AuditLens AI"
```
```powershell
git status
```
**Check** that `backend/.env` is **not** in the list (it must never be uploaded).
```powershell
git add .
```
```powershell
git commit -m "Phase 2: roles, companies, vendor management, team and activity log"
```
```powershell
git push
```

---

# Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| The page looks like Phase 1 (no Vendors menu) | The browser cached old files | **Ctrl + Shift + R** |
| `Cannot find module 'mongoose'` | An old file from Phase 1 is still there | Delete `backend\models`, then `npm start` |
| `Cannot find module 'mongodb'` | Packages not installed | `npm install` in `backend` (Step A3) |
| Sign-in works but you land on "Set your own password" | The account was created by an admin | Normal. Set your own password once |
| *"Your role (…) is not allowed to do this."* | That role doesn't have that permission | Normal. Sign in as an admin, or change the person's role on the Team page |
| *"Your account changed (password, role or status). Please sign in again."* | An admin changed your role, status or password | Sign in again |
| *"Too many failed sign-in attempts"* | 5 wrong passwords in 15 minutes | Wait, or restart the backend |
| Vendor role: *"Choose which vendor this account belongs to."* | Vendor users must be linked to a vendor | Add the vendor on the Vendors page first, then pick it |
| Can't delete a vendor: *"…still has 1 active user account(s)"* | A vendor user is linked to it | Disable that user on the Team page, then delete |
| `npm test` fails with a connection error | MongoDB is stopped | Start MongoDB (Phase 1, Step B3) and retry |
| You want the old data back | Something went wrong in the upgrade | Restore from the backup (Step A4 note) |

---

## Phase 2 is complete when

- [ ] `npm test` shows **6 pass, 0 fail**
- [ ] Your old account is the admin of its company and your old history is still there
- [ ] You added, edited, filtered, exported and deleted vendors
- [ ] You created an analyst, a finance manager and a vendor user, and each saw only their own menus
- [ ] Disable, password reset, lock-out and company isolation (Part E) all behaved as described
- [ ] The code is on GitHub **without** `backend/.env`

When everything is ticked, reply **"Phase 2 confirmed"** and we move to **Phase 3: file and folder upload**.
For viva preparation, read the **Phase 2** section of `docs/viva-notes.md`.
