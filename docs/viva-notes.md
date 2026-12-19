# AuditLens AI - Viva notes

## Phase 1: Setup and architecture

**Q: Explain your architecture.**
A three-tier web app plus an analytics layer. The browser (HTML/CSS/JS) calls a
Node.js/Express REST API using fetch and a JWT token. Express stores data in
MongoDB. For analytics and ML, Express starts Python scripts with child_process
and exchanges JSON with them. Cleaned data is exported to CSV/Excel for Power BI.

**Q: Why child_process instead of a Python web server (Flask/FastAPI)?**
Fewer moving parts: one server to run, no second port, no HTTP calls between
services. Python only runs when needed. The contract is simple: JSON in on stdin,
one JSON line out on stdout, exit code 0 = success. Trade-off: starting Python
(and importing TensorFlow) costs a few seconds per call, which is acceptable at
this scale.

**Q: Why the official MongoDB driver instead of Mongoose?**
It is the required stack, it has fewer abstractions to learn, and it shows the
real MongoDB queries (find, insertOne, aggregate). Validation is done in our own
code and with MongoDB's $jsonSchema validators.

**Q: Why Python 3.12 and a virtual environment?**
TensorFlow publishes installers only for supported Python versions (not 3.15).
A venv isolates project libraries from the rest of the PC, and
requirements-lock.txt records exact versions so the project installs the same
way on any machine.

**Q: How do you protect the original data?**
1) The original AnomAi folder is untouched, 2) the old database was copied, not
moved, 3) old cleaned files stay downloadable, 4) secrets live in .env, which is
never committed.

**Q: What is a JWT?**
A signed token the server gives after login. The browser sends it in the
Authorization header; the server checks the signature with JWT_SECRET, so it
knows who the user is without storing sessions.

**Q: Why is .env.example committed but .env is not?**
.env holds secrets (JWT secret, database URI). .env.example lists the required
settings with placeholder values so anyone can create their own .env.

---

## Frontend (interactive redesign)

**Q: Why vanilla JavaScript instead of React?**
The spec requires HTML5, CSS3, vanilla JS and the Fetch API. The UI is split into
`shell.js` (shared helpers: API calls, toasts, icons, sidebar, health checks),
`app.js` (sign in, upload, dashboard, history) and `audit.js` (business audit).
Each file is wrapped in an IIFE so its variables don't leak into the global scope.

**Q: How does the upload progress bar work? Is it fake?**
No. The upload percentage comes from `XMLHttpRequest.upload.onprogress`
(the Fetch API cannot report upload progress). Once the file has arrived, the
server's analysis time is unknown, so the bar switches to an "indeterminate" stripe
with a real elapsed-seconds timer. The stage chips only light up after the server
actually returns the result.

**Q: How are animations done, and are they accessible?**
They are CSS keyframes and transitions, plus an `IntersectionObserver` that reveals
cards and draws charts only when they scroll into view. Numbers count up with
`requestAnimationFrame`. If the operating system has "reduce motion" turned on,
`prefers-reduced-motion` disables all of them.

**Q: How does the page switch between Workspace and History without reloading?**
It uses the History API (`history.pushState` plus the `popstate` event). The URL
changes (`/auditlens/<userId>/history`), so the back button and refresh still work.

**Q: How do you prevent XSS when showing data from uploaded files?**
Every value from a file or the server passes through `AL.escape()` before it is
inserted into HTML.

**Q: How is the cleaned-file download protected?**
The download endpoint needs the JWT. The browser fetches the file with the
`Authorization` header, turns it into a Blob, and saves it. A plain link would
not send the token.

## Phase 2: Roles, companies and vendor management

**Q: What is role-based access control (RBAC) and how did you build it?**
Each user has one role: admin, analyst, finance or vendor. Instead of writing
`if (role === "admin")` everywhere, `backend/config/roles.js` has a permission
matrix, for example `vendors:write -> [admin, finance]`. Each route declares
the permission it needs (`requirePermission("vendors:write")`). Adding a role or
changing what a role can do means editing one file.

**Q: Does hiding a button make the app secure?**
No. The frontend hides buttons using the permission list the server sends
(`AL.can(...)`), but that is only for a cleaner screen. The real check is on the
server for every request, so calling the API directly still returns 403.

**Q: How is one company's data kept away from another company (multi-tenancy)?**
Every document stores `companyId`, and the signed-in user's `companyId` comes
from the database, never from the request body. Every query adds
`{ companyId: req.user.companyId }`. A user from company B asking for company
A's vendor id gets 404, as if it did not exist, so ids cannot even be guessed.
The automated tests check this for vendors, users, history, downloads and the
activity log.

**Q: How do you sign someone out immediately when their role changes?**
A JWT cannot be "deleted" because the server does not store it. We store
`passwordChangedAt` on the user. When the role, status or password changes we
update it, and the middleware rejects any token issued (`iat`) before that time
with `TOKEN_REVOKED`.

**Q: Why must new team members change their password first?**
The admin creates the account with a temporary password, so the admin knows
it. `mustChangePassword: true` makes every protected route return
`PASSWORD_CHANGE_REQUIRED` until the person picks their own password.

**Q: How do you stop password-guessing attacks?**
A login limiter counts failures per IP + email. After 5 failures in 15 minutes
the server answers 429 (Too Many Requests) without checking the password.
Passwords are hashed with scrypt and a random salt, never stored in plain text.

**Q: Why the official MongoDB driver instead of Mongoose?**
The project specification asked for it, and it shows the database work
directly: `insertOne`, `find`, `updateOne`, `aggregate`. Validation that
Mongoose did in JavaScript is now done by MongoDB itself with `$jsonSchema`
validators (`backend/db/setup.js`), so even a script that bypasses the API
cannot insert a vendor without a name or with an unknown status.

**Q: How do you prevent duplicate vendors?**
Unique compound indexes: `{companyId, code}` and `{companyId, nameKey}`, where
`nameKey` is the lower-cased name. Two companies may both have "Acme", but one
company cannot have "Acme" and "ACME". The database rejects duplicates with
error 11000, which we turn into a friendly 409 message.

**Q: How are vendor codes like VEN-0001 generated safely?**
`findOneAndUpdate` with `$inc: { vendorSeq: 1 }` on the company document. The
increment is atomic, so two people adding vendors at the same moment get
different numbers.

**Q: Registration creates a company and a user. What if the second step fails?**
Our local MongoDB is a standalone server, which does not support multi-document
transactions. We use a compensating action: if creating the admin user fails,
the company that was just created is deleted, so no half-finished company
remains.

**Q: Why are team members disabled instead of deleted?**
The activity log and history store who did what. Deleting a person would break
that record. Disabling blocks sign-in and revokes their tokens while keeping
the history readable.

**Q: What is the activity log for?**
It is the company's audit trail: sign-ins, team changes, vendor changes,
business audits and reviews, with who, what and when. An auditing product must
itself be auditable.

**Q: How does the history list show who ran each analysis?**
An aggregation pipeline: `$match` by company, `$sort`, `$limit`, then `$lookup`
into `users` to fetch the name, like a SQL join. If the person no longer
exists it shows "Former member".

**Q: What happened to accounts created before Phase 2?**
On start-up, `upgradeLegacyData` finds users without a `companyId`, creates a
company named after them, makes them its administrator, and attaches their
old analyses and audits to it. It is idempotent: running it again changes
nothing.

**Q: How did you test Phase 2?**
`npm test` runs six API tests with Node's built-in `node:test` runner against a
separate `auditlens_test` database (it refuses to run on any database whose
name does not end in `_test`). They cover registration, vendor CRUD and
validation, cross-company isolation, every role's permissions, account safety
(disable, reset, lock-out) and the company profile. We also tested each role
by hand in the browser.
