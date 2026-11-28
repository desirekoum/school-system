# Users, roles and secure sign-in

## Roles

The system administrator has every permission and is the only role that manages user accounts.
The five other roles cover the school's main jobs:

| Role | Who | Can | Cannot |
|---|---|---|---|
| **System administrator** (`admin`) | IT / head of administration | Everything, including creating users and assigning roles | — |
| **Principal** (`principal`) | Head of school, deputy | Read every module; manage academic years, classes, courses, assignments and **timetables**; approve or reject instalment plans; financial and **attendance** reports; correct attendance; **print the report cards** of any class; **promote classes** at the end of the year | Record or void money, edit students, enter grades |
| **Registrar** (`registrar`) | Admissions / school office | Create and edit students and guardians; register students; request instalment plans; read tuition accounts, grades, teachers; **attendance** reports and corrections; **print the report cards** of any class; **promote classes** at the end of the year | Take payments, approve plans, see expenses or reports |
| **Bursar** (`bursar`) | Finance manager | Payments, voids, plans (request and approve), item catalog and stock, sales, expenses, financial reports | Edit students, registrations or academics; see salaries |
| **Cashier** (`cashier`) | Front desk | Record tuition payments and sales; read accounts and the catalog | Void anything, see expenses or reports, approve plans |
| **Teacher** (`teacher`) | Teaching staff | Read students, classes, timetables and results; enter grades and **take attendance only for their own courses** (attendance only while the class happens); attendance reports of the classes they teach | Anything financial, registrations, staff data |
| **Homeroom teacher** (`homeroom`) | Teacher in charge of a class (professeur principal) | Everything a teacher does, plus **printing the report cards of their own class** (the class whose homeroom teacher is their teacher record) | Print other classes' report cards, anything a teacher can't do |

### OHADA accounting roles (only when the module is on)

With `ACCOUNTING_ENABLED=true` (or `EDITION=ohada`) two roles are added and the existing ones get accounting rights.
Off, none of these roles or permissions exist.

| Role | Accounting rights |
|---|---|
| **Accountant** (`accountant`, comptable) | Everything in the books: entries (prepare, post, reverse), periods and year-end close, settings, receivables, cash, treasury, purchases, payroll (prepare), assets, budget (prepare), taxes, audit trail. **Not** the three approvals below |
| **Auditor** (`auditor`, commissaire aux comptes) | Read only: books, statements, payroll, audit trail, FEC / DSF exports |
| **Principal** | Reads the books; **approves** purchase orders and supplier invoices, **validates and pays** payroll, **approves** budgets |
| **Bursar** | Prepares entries, receivables, cash sessions, treasury, purchases, assets and budgets. No payroll access |
| **Cashier** | Issues receipts and opens / closes their cash session (billetage) |

Segregation of duties is enforced by the API: whoever requested a purchase cannot approve it; with the
`accounting.four_eyes` setting, whoever prepared an entry or a payroll cannot post or validate it. Posted entries are
immutable (database triggers), numbered per journal and chained by SHA-256 (Settings → Audit trail → Verify the chain).

The full permission matrix is in the app (Users & roles → Roles & permissions) and in
`backend/src/modules/auth/roles.js`. Roles live in code, not in the database, so every change is reviewed.

How it is enforced:
- **Server side, on every request.** `middleware/auth.js` has one access table (method + path → permission).
  A request that matches no rule is refused: *deny by default*. A teacher's grade entry is also checked row by row
  (`class_courses.teacher_id`).
- **Attendance**: a teacher takes the roll call of their own timetable slots, from 15 minutes before the start to
  60 minutes after the end (school time, `SCHOOL_TZ`, default `Africa/Douala`). After that, only `attendance:manage`
  (principal, registrar) can record or correct it. Reports: `attendance:read` sees the whole school; a teacher only the
  classes where they teach a course or are homeroom teacher.
- **Client side, for comfort only.** The menu, pages and buttons a role can't use are hidden (`useAuth().can()`).
  Hiding is not security: the API refuses anyway.
- Payments, sales and expenses record the signed-in user's name (`received_by`), not a value typed in the form.

## Sign-in: password + one-time code (MFA)

1. **Username + password** → the server checks the password (scrypt hash) and answers with a short-lived *challenge*.
   Unknown user and wrong password give the same message and take the same time (no account enumeration).
2. **6-digit code**, by the method set on the account:
   - **Authenticator app** (TOTP, RFC 6238): Google / Microsoft Authenticator, Authy. The first sign-in shows a
     QR code; the secret is stored encrypted (AES-256-GCM with `APP_SECRET`). A code can be used only once.
   - **Email** (SMTP) or **SMS** (Twilio or Africa's Talking): a random code valid 5 minutes, stored as an HMAC.
     A new code can be requested after 30 s.
3. Success → a **session cookie** `sd_session`: random 256-bit token (only its SHA-256 hash is in the database),
   `HttpOnly` (JavaScript can't read it), `Secure` (HTTPS only), `SameSite=Strict` (not sent from other sites).
   It ends after 30 min without activity or 12 h in all (`SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS`).

Protections:
- 5 wrong passwords **or codes** in a row lock the account for 15 minutes (admin can unlock). Wrong codes count too,
  otherwise someone who knows the password could keep guessing codes.
- Rate limit on `/api/auth/*`: 20 attempts per 5 minutes per IP.
- New accounts and reset passwords get a temporary password, shown once to the admin; the user must change it
  at first sign-in (10+ characters, letters and digits). Changing it signs out the other devices.
- Deactivating a user or changing their role ends their sessions immediately.
- The last active administrator can't be demoted, deactivated or deleted.
- Every sign-in, failure, lockout and account change goes to the security log (Users & roles → Security log).

Configure delivery in `backend/.env` (`SMTP_*`, `SMS_PROVIDER` + keys). Without it, development prints codes in the
API console and production refuses to send (503).

## Secure connection (HTTPS)

All traffic between the browser and the API is encrypted with TLS:

- **Development:** `npm run dev-cert` (backend) creates `certs/localhost.pem`. Vite serves https://localhost:5173 and
  proxies `/api` to the API on https://localhost:3000, verifying its certificate (no `rejectUnauthorized: false`).
  For a certificate the browser trusts without a warning, use [mkcert](https://github.com/FiloSottile/mkcert)
  (command in `backend/scripts/dev-cert.js`).
- **Production:** put the API and the built frontend behind a reverse proxy that gets a free Let's Encrypt
  certificate. With Caddy:

  ```
  school.example.cm {
    encode gzip
    handle /api/* {
      reverse_proxy 127.0.0.1:3000
    }
    handle {
      root * /var/www/schooldoc/frontend/dist
      try_files {path} /index.html
      file_server
    }
  }
  ```

  and in `backend/.env`: `TRUST_PROXY=1`, `REQUIRE_HTTPS=true`, `CORS_ORIGIN=https://school.example.cm`,
  `NODE_ENV=production`, `HOST=127.0.0.1`, empty `TLS_*`: the API is then reachable only through the proxy.
  Alternatively set `TLS_CERT_FILE` / `TLS_KEY_FILE` and the API serves HTTPS itself (TLS 1.2 minimum).

Other headers and checks (helmet): HSTS (browsers refuse to go back to HTTP for a year), no MIME sniffing, no
framing, `Cache-Control: no-store` on API answers, and state-changing requests from another origin are refused
(CSRF defense on top of `SameSite`).

## Report cards

Printing a whole class's report cards (class page → **Print report cards**, one card per page) needs `report-cards:print`:
the principal and the registrar (office) for any class, a **homeroom teacher** account only for the class whose
*Homeroom teacher* field is its teacher record. The API enforces it (`GET /api/classes/:id/report-cards` → 403 otherwise).
To set one up: on the class, pick the homeroom teacher; in Users, give that teacher's account the *Homeroom teacher* role.

## End-of-year promotion

Class page → **Promote** (`promotions:manage`: principal, registrar, admin). The screen lists each student with their
year average and rank and proposes **moves up** (average ≥ 10/20) or **repeats**; after Tle, students who pass
**graduate**. Any decision and target class can be changed (class council) before **Register**. Applying creates the
students' registrations for the next academic year in one transaction (all or nothing: a full class cancels everything
and names the student), with the new class's fee. Last year's registration, grades and report cards are untouched.
Prerequisite: create the next academic year and its classes. Students already registered for that year are skipped.
