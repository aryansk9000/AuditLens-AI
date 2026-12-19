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
