# Phase 8 – Step 8.8: Prescription Module Security, Migration & Testing Verification

- **Module:** Dental Care – Prescription Management Module (Phase 8)
- **Target Branch:** `main` (base commit `77534ba`)
- **Runtime Baseline:** Node.js `v24.14.1`, `mongoose@9.13.3`, `mongodb@7.9.1`, `playwright-core@1.65.2`, `@fontsource/noto-sans*` (`OFL-1.1`)
- **Audit Status:** Production tree (`npm audit --omit=dev`): **`0` vulnerabilities** (`EXIT=0`); Dev tree (`npm audit`): `2` pre-existing moderate `minimatch` advisories through `nodemon`.

---

## 1. Complete Phase 8 Architecture & Cross-Module Integration

```mermaid
flowchart TD
    HTTP["Express App (app.js) - 13 Mounted Routers / 125 Route Entries"] --> SEC["Security Stack: Helmet, CORS, Body Limit 10mb, Depth/Key Guard, Rate Limiters, trust proxy=false"]
    SEC --> AUTH["JWT Middleware (protect: HS256 + DB User lookup) & Role Gate (authorizeRoles)"]
    AUTH --> VAL["Express Validators (medicineCategoryValidator, medicineValidator, prescriptionValidator, prescriptionPdfValidator)"]
    VAL --> CTRL["Controllers (medicineCategoryController: 8, medicineController: 9, prescriptionController: 22)"]
    CTRL --> SVC1["medicineCategoryService (8) & medicineService (10)"]
    CTRL --> SVC2["prescriptionService (20) & prescriptionLifecycleService (6)"]
    CTRL --> SVC3["prescriptionPdfService (5)"]
    SVC2 --> ACC["prescriptionAccessUtils (User/Patient/Dentist DB profiles, Encounter Care Auth, Transform/Redact)"]
    SVC2 --> TX["prescriptionServiceHelpers (withCatalogueTransaction, Bounded Retries, sanitizeError)"]
    SVC3 --> PDFR["prescriptionPdfTemplate + prescriptionPdfFontUtils (Hardened Chromium + OFL-1.1 Noto)"]
    SVC1 --> DB["MongoDB Atlas (Mongoose 9.13.3 / MongoDB Driver 7.9.1)"]
    SVC2 --> DB
    SVC3 --> DB
```

### Cross-Module Guarantees

* **Preserved Integrations:** User Accounts (`User`), Patient Profiles (`Patient` via `userId`), Dentist Profiles (`Dentist` via `userId`), Appointments (`Appointment`), Dental Services (`DentalService`), Treatments (`Treatment`), Dental Charts (`DentalChart`), and Treatment Sessions (`TreatmentSession`).
* **Strictly Non-Automated Clinical Safeguards:** Prescription workflows never compute clinical doses, suggest drugs from diagnoses, substitute medicines silently, complete appointments, alter dental chart tooth/surface records, change treatment completion progress, finalize treatment sessions, or create billing/fee adjustments.

---

## 2. End-to-End Clinical Workflow (48 Verified Operations)

```mermaid
flowchart LR
    CAT["Admin: Category & Medicines"] --> DRAFT["Dentist: Create Draft Linked to Active Encounter"]
    DRAFT --> MEDS["Dentist: Add / Update / Remove Medicines + Clinical Guidance"]
    MEDS --> ALLERGY["Dentist: Explicit Allergy Review (reviewed)"]
    ALLERGY --> SIGN["Dentist: Atomic Sign -> Immutable signingSnapshot"]
    SIGN --> CLINPDF["Dentist: Clinical PDF (/pdf)"]
    SIGN --> REL1["Dentist: Explicit Patient Release v1 -> patientReleaseSnapshots"]
    REL1 --> PAT1["Patient: Released Copy & Patient PDF (/patient-pdf)"]
    SIGN --> AMEND["Dentist: Append Internal / Patient-Facing Amendments"]
    AMEND --> REL2["Dentist: Re-Release v2 to Expose Patient-Facing Amendments"]
    SIGN --> REP["Dentist: Create Replacement Draft (allergy reset)"]
    REP --> SIGNREP["Dentist: Atomic Sign Replacement (version + originalVersion) -> Supersedes Original"]
    SIGNREP --> ERR["Dentist: Enter-in-Error Invalidation -> Notice-Only Patient PDF"]
```

---

## 3. Role-Based Authorization Flow

```mermaid
flowchart TD
    REQ["HTTP Request with Bearer JWT"] --> DEC["Verify HS256 Signature & Expiry"]
    DEC --> DBUSER["Load Authoritative User from MongoDB (select -password)"]
    DBUSER -- "Missing" --> E401["401 Unauthorized"]
    DBUSER -- "isActive !== true" --> E403["403 Forbidden"]
    DBUSER -- "Active" --> ROLE{"Server DB Role (Ignore Client Role Claims)"}
    ROLE -- "admin" --> ADM["Allowed: Category & Medicine CRUD, Prescription Metadata & Restricted Audit; Denied: Clinical Prescribing / Signing / PDF"]
    ROLE -- "dentist" --> DEN["Resolve Active Dentist via Dentist.userId; Require Clinical Relationship / Ownership; Allowed: Clinical Writes & Clinical PDF"]
    ROLE -- "receptionist" --> REC["Allowed: Restricted Operational Metadata Only; Denied: Clinical Notes, Mutations, Internal Audits, PDFs"]
    ROLE -- "patient" --> PAT["Resolve Active Patient via Patient.userId; Allowed: Own Explicitly Released Prescriptions & Patient PDFs Only"]
```

---

## 4. Signing & Replacement Transaction Sequence

```mermaid
sequenceDiagram
    participant Dentist as Authorized Dentist
    participant Service as prescriptionLifecycleService
    participant DB as MongoDB Transaction (Primary Snapshot + Majority Write)
    participant Audit as PrescriptionAuditLog

    Dentist->>Service: signReplacementPrescription(repId, { version, originalVersion }, actor)
    Service->>Service: Enforce mandatory integer originalVersion >= 1 & version >= 1
    Service->>DB: Start Snapshot Transaction (withCatalogueTransaction)
    Service->>DB: Load Replacement (check draft, owner) & Original (check signed, unsuperseded, clinical auth)
    Service->>DB: Assert version === replacement.version AND originalVersion === original.version
    Service->>DB: Re-verify Active Medicine & Category & Zero Formulation Drift -> Freeze signingSnapshot
    Service->>DB: Save Replacement (status=signed) & Original (status=superseded, supersededByPrescriptionId)
    Service->>Audit: Insert Atomic 'sign' & 'supersede' Audit Records
    alt Audit or Version Conflict Fails
        DB-->>Dentist: Transaction Aborted (409 / Error) -> Zero Partial Supersession
    else Commit Succeeds
        DB-->>Dentist: Committed Replacement + Superseded Original
    end
```

---

## 5. Patient Release & PDF Access Control

```mermaid
sequenceDiagram
    participant Patient as Authorized Patient
    participant Ctrl as prescriptionController
    participant PdfSvc as prescriptionPdfService
    participant Chromium as Hardened Local Chromium + Noto Fonts

    Patient->>Ctrl: GET /api/prescriptions/:id/patient-pdf?disposition=attachment
    Ctrl->>PdfSvc: generatePatientPrescriptionPdf(id, actor, options)
    PdfSvc->>PdfSvc: Verify DB Patient Profile & Ownership + Non-Empty patientReleaseSnapshots (else 404)
    alt Status is superseded or entered_in_error
        PdfSvc->>PdfSvc: Build Notice-Only Payload (zero medicines, zero internal reasons, zero unreleased replacement IDs)
    else Status is signed
        PdfSvc->>PdfSvc: Extract Latest patientReleaseSnapshots[last].patientFacingSnapshot
    end
    PdfSvc->>Chromium: Render A4 HTML (JS disabled, offline=true, CSP=default-src none, HTML escaped)
    Chromium-->>Ctrl: In-Memory PDF Buffer (<= 15 MB)
    Ctrl-->>Patient: 200 application/pdf (Cache-Control: private, no-store, nosniff)
```

---

## 6. Comprehensive Master Test Runner Workflow

```mermaid
flowchart LR
    PRE["Atlas Preflight (MONGODB_URI_TEST -> dental_care_test, autoIndex=false)"] --> S81["Step 8.1 Models (70)"]
    S81 --> S82["Step 8.2 Validators Offline (120)"]
    S82 --> S83["Step 8.3 Catalogue Services (100)"]
    S83 --> S84["Step 8.4 Draft Services (140)"]
    S84 --> S85["Step 8.5 Lifecycle Services (160)"]
    S85 --> S86["Step 8.6 REST APIs (180)"]
    S86 --> S87["Step 8.7 Multilingual PDF (120)"]
    S87 --> S88["Step 8.8 Security & Concurrency (200)"]
    S88 --> OPT["Optional --with-migration / --with-phase7 -> Cumulative Report (1090/1090 Target)"]
```

---

## 7. Security Remediation & Migration Findings

### Dependency Vulnerability Remediation

| Package | Before (Step 8.7) | After (Step 8.8) | Advisories Resolved / Remaining | Status |
| :--- | :--- | :--- | :--- | :--- |
| `mongoose` (direct) | `8.24.10` | `9.13.3` | Parent of transitive `mongodb` advisories | Upgraded |
| `mongodb` (transitive via `mongoose`) | `6.20.0` | `7.9.1` | `GHSA-qmhq-mh7j-xr7c` (Critical, SRV domain validation), `GHSA-77w5-j825-v4qm` (High, timeout leak) | **Resolved (0 prod vulns)** |
| `playwright-core` + `@fontsource/noto-sans*` | Not installed | `1.65.2` + `5.3.1`/`5.3.2` | None | Added (`0` vulns) |
| `pdfkit` / `fontkit` | `0.21.0` / `3.0.0` | Uninstalled (`npm uninstall pdfkit`) | Unused after Chromium remediation | Removed cleanly |
| `nodemon` -> `minimatch` (dev-only) | `3.1.14` -> `10.2.6` | `3.1.14` -> `10.2.6` | `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4` (Moderate, dev-only) | **Documented Dev-Only Limitation** (`nodemon@3.1.14` is latest; no forced overrides used) |

### Mongoose 9 & MongoDB Driver 7 Compatibility Changes

* Converted 6 callback-`next()` schema `pre` hooks (`DentalChart.js`, `DentalService.js`, `Dentist.js`, `Patient.js`, `ServiceCategory.js`, `User.js`) to native `async` hooks.
* Kept global `updatePipeline` disabled (`false` default in Mongoose 9) and enabled explicit `{ updatePipeline: true }` strictly on atomic `Counter` aggregation-pipeline `findOneAndUpdate` calls (`MedicineCategory.js`, `Medicine.js`, `Prescription.js`, `TreatmentSession.js`), plus updated pipeline immutability probes in tests to verify schema hooks still reject with `Protected Prescription` / `immutable` even when `updatePipeline: true` is passed.
* Replaced all deprecated `{ new: true }` options across models, services, and helpers with `{ returnDocument: 'after' }` (`0` Mongoose warnings under `--trace-warnings`).
* Enforced mandatory integer `originalVersion >= 1` inside `prescriptionLifecycleService.signReplacementPrescription` for all direct service and HTTP callers.

---

## 8. PDF Multilingual Rendering, Security & Deployment

* **Defect Identified:** Visual screenshot inspection of PDFKit/`fontkit@3.0.0` + Windows `Nirmala.ttf` (`scratch/current_pdfkit.pdf`) revealed misordered Indic rephs and vowel signs (`દર્દ` → `દદર્`, `दर्द के लिए` → `ददर् के िलए`) and Windows host coupling.
* **Selected Remediation:** Controlled local Chromium via `playwright-core@1.65.2` (`Blink` + `HarfBuzz`) embedding SIL Open Font License (`OFL-1.1`) `@fontsource/noto-sans` (`5.3.1`), `@fontsource/noto-sans-gujarati` (`5.3.1`), and `@fontsource/noto-sans-devanagari` (`5.3.2`) base64 `woff2` `@font-face` rules directly from `node_modules`. Visually confirmed accurate Gujarati (`ચિકિત્સા દર્દ ... સ્વાસ્થ્ય ક્ષ જ્ઞ શ્ર ક્ર દ્ર પ્ર મહત્ત્વ`) and Hindi (`चिकित्सा भोजन के बाद १ गोली ... दर्द के लिए लें ... स्वास्थ्य क्ष ज्ञ श्र क्र द्र प्र त्र`) conjunct shaping (`scratch/visual_verification/clinical_multilingual.pdf`).
* **PDF Resource & Security Hardening:**
  * Active Chromium sandbox preserved (no `--no-sandbox`).
  * Browser context isolates with `javaScriptEnabled: false`, `offline: true`, `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; img-src data:;">`, strict route interception aborting external or `file://` URLs, HTML entity escaping + bidi override stripping (`\u202A-\u202E`, `\u2066-\u2069`).
  * Unsupported script / emoji characters (`422`) and missing browser runtime (`503`) fail safely instead of silently substituting broken Helvetica glyphs.
  * Canonical path validation (`fs.realpathSync` + regular file + `<= 2 MB` size limit) protects `resolveSafeLocalLogoPath()` against traversal and symlink/junction escapes; PDF buffer size capped at `15 MB`; concurrency bounded (`maxConcurrentRenders: 4`) and timeout enforced (`15000 ms`) with `try/finally` page/context/pool cleanup and `SIGTERM` shutdown hook in `server.js`.
* **Browser Deployment Prerequisite:** Clean `npm audit` alone does not guarantee OS-level browser patching. Production Linux/Docker hosts must either provide an updated OS `chromium` / `google-chrome` package (`PDF_BROWSER_EXECUTABLE_PATH`) or keep Playwright Chromium updated on a regular OS/image patch cadence.

---

## 9. Download Audit Policy & Database Boundaries

* **Read-Only PDF Download Policy:** `PrescriptionAuditLog.js` (`AUDIT_ACTIONS`) has no PDF download event. Both `/pdf` and `/patient-pdf` remain strictly read-only, never mutating `Prescription.version`, snapshots, encounters, or overloading clinical audit actions. If compliance auditing of downloads is needed in a future phase, introduce an explicit, dedicated access audit log / action without falsifying clinical state.
* **ODM vs. Database-Level Privilege Boundary:** Schema pre-hooks and `Model.bulkWrite` wrappers protect against Mongoose query/bulk bypasses (`updateOne`, `findOneAndUpdate` incl. `{ updatePipeline: true }`, `replaceOne`, `bulkWrite`). However, **raw native MongoDB driver collection calls** or privileged DB admin connections operate below Mongoose ODM hooks. Production deployments **must** enforce least-privilege MongoDB Atlas database roles restricting delete/update privileges appropriately on clinical snapshot/audit collections. Notice also generation-time PDFs embed snapshot timestamps (`Generated: ... IST`), and previously downloaded PDF files cannot be remotely revoked once delivered to a client.

---

## 10. Final Verified Master Test, Migration & Audit Matrix (`COMPLETE`)

All Phase 8 steps (`8.1`–`8.8`), Phase `1`–`6` Mongoose `9.13.3` / MongoDB driver `7.9.1` migration checks, Phase `7` master regressions, dependency security audits, crash-recovery audits, and static checks have passed against `dental_care_test`:

| Verification Suite / Check | Task Ref | Passed / Total Groups | Mapped Coverage | Duration | Exit Code | Key Evidence |
|---|---|---|---|---|---|---|
| `npm run test:phase8` (Master Suite, sequential) | `task-4331` | **`66/66`** (`0` failed, `0` skipped) | **`1090/1090`** | `915.77s` runner (`938.63s` wall) | `0` | Steps `8.1`–`8.8` sequentially in one master run |
| — Step `8.1` Models | `task-4331` | `12/12` | `70/70` | `33.14s` | `0` | Schemas, 25 indexes, tx rollback, immutability |
| — Step `8.2` Utilities & Validators (Offline) | `task-4331` | `9/9` | `120/120` | `2.85s` | `0` | Pure normalization, validators, `ReadyState: 0` |
| — Step `8.3` Medicine & Category Services | `task-4331` | `7/7` | `100/100` | `60.29s` | `0` | Dynamic CRUD, formulation key, RBAC, stats |
| — Step `8.4` Prescription Draft Service | `task-4331` | `7/7` | `140/140` | `104.81s` | `0` | Drafts, allergy review, privacy, encounter links |
| — Step `8.5` Prescription Lifecycle Service | `task-4331` | `9/9` | `160/160` | `138.09s` | `0` | Sign, amend, replace/supersede, error, release |
| — Step `8.6` Controllers & REST APIs | `task-4331` | `7/7` | `180/180` | `248.96s` | `0` | 39 Phase 8 endpoints, JWT/RBAC, HTTP races |
| — Step `8.7` Multilingual PDF Generation | `task-4331` | `7/7` | `120/120` | `103.63s` | `0` | Chromium + OFL-1.1 Noto English/Gujarati/Hindi |
| — Step `8.8` Security, Workflow & Concurrency | `task-4331` | `8/8` | `200/200` | `224.00s` | `0` | 48-op workflow, all 20 concurrency races, `originalVersion` |
| `npm run test:migration` (Phase `1`–`6` Migration) | `task-4388` | **`6/6`** (`0` failed, `0` skipped) | Core Ph. `1`–`6` | `50.83s` | `0` | Auth, `bcrypt`, `returnDocument: 'after'`, slot races, CastError |
| `node --trace-warnings scripts/fullTreatmentTest.js` | `task-4393` | **`182/182`** (`0` failed, `0` skipped) | **`175/175`** (`36/36` APIs) | `412.88s` runner (`413.48s` wall) | `0` | Phase `6` (`28`) + Phase `7` (`154`) |
| `node --trace-warnings scripts/prescriptionPdfVisualTest.js` | `task-3851` | Visual PDF render | English/Gujarati/Hindi + Notice | — | `0` | Verified `clinical_multilingual.pdf` (`59,684` B) & `patient_entered_in_error_notice.pdf` (`39,176` B) |
| Historical solo / pre-master checkpoints | `task-4116` (`8.5`), `task-4250` (`8.7`) | `9/9` (`8.5`), `7/7` (`8.7`) | `160/160`, `120/120` | `104.23s`, `200.58s` | `0` | Preserved standalone validations |

### Crash-Safe Recovery, Residue Audit & Static Inventory

* **Crash-Safe Manifest Mechanism (`scripts/_fixtureManifest.js`):** Wired into all 7 live Phase 8 suites (`step81`, `step83`–`step88`) and `mongoose9MigrationRegressionTest.js` (`migration`); persists only `suite`, `runId`, and synthetic ObjectIds under `scratch/fixture_manifests/`, deletes the manifest only after verified zero-residue cleanup, and `remove()` marks `cleaned = true` so subsequent post-group `persist()` hooks are no-ops (`MANIFEST_OFFLINE_VERIFY=OK`).
* **Interrupted-Run Recovery History:**
  * `task-4069` (`b5eeb7ea-916`, from `task-4032`): recovered & deleted `52` audit logs, `12` prescriptions, `1` session, `2` treatments, `3` medicines, `2` categories, `5` appointments, `2` patients, `4` dentists, `8` users (`0` residue).
  * Manifest `step85-5418b5b2-70d.json` (from `task-4095`): recovered & deleted `54` audit logs, `13` prescriptions, `8` users, `4` dentists, `2` patients, `5` appointments, `2` treatments, `1` session, `2` categories, `3` medicines (`0` residue).
  * `8728cf2d-4b3` (`task-4123` Step 8.7): recovered & deleted `37` audit logs, `8` prescriptions, `1` session, `2` treatments, `2` medicines, `1` category, `4` appointments, `3` patients, `3` dentists, `10` users (`0` residue).
  * `task-4287` (`step88-2d9704d1-8.json` from standby-interrupted `task-4255` & stale `step81-1e967736-bfc.json`): deleted `53` audit logs, `13` prescriptions, `2` sessions, `1` chart, `4` treatments, `6` medicines, `2` categories, `7` appointments, `1` dental service, `1` service category, `4` patients, `4` dentists, `12` users (`0` residue).
  * `step84-802e906d-1a7.json` (from standby-interrupted `task-4314`): recovered & deleted `9` audit logs, `4` prescriptions, `2` sessions, `2` treatments, `3` medicines, `1` category, `7` appointments, `3` patients, `3` dentists, `7` users (`0` residue).
* **Final Independent Read-Only Audit (`dental_care_test`):** `users: 2` (`step74` baseline records), `treatmentsessions: 1` (baseline), `dentalcharts: 1` (baseline), `dentalchartrevisions: 47` (baseline), `counters: 86` preserved monotonically; all `medicinecategories`, `medicines`, `prescriptions`, `prescriptionauditlogs`, `appointments`, `treatments`, `patients`, `dentists`, and `s8*`/`m9-*` counts = **`0`**. Zero files in `scratch/fixture_manifests/`; zero orphaned Playwright Chromium or test Node processes; zero credential leaks (`CREDENTIAL_LEAK_HITS` limited strictly to 3 synthetic redaction test strings).
* **Dependency Security (`task-4399`):** `npm audit --omit=dev` -> **`0` vulnerabilities (`PROD_AUDIT_EXIT=0`)** under `mongoose@9.13.3` + `mongodb@7.9.1`. `npm audit` -> `2` pre-existing dev-only moderate advisories in `minimatch@10.2.6` via `nodemon@3.1.14` (`GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`).
* **Static & Offline Inventory:** `63` JS files syntax-checked cleanly (`node --check`), `git diff --check` exited `0`, `readyState: 0`, `13` mounted routers, `125` total route entries, `39` Phase 8 endpoints, `36` Phase 7 endpoints, `20` `prescriptionService` exports, `6` `prescriptionLifecycleService` exports, `5` `prescriptionPdfService` exports.
* **Remaining Operational Limitations:**
  * Development/dev-tool only: `nodemon@3.1.14` retains 2 moderate `minimatch` advisories (`devDependencies`).
  * Dynamic ISP CGNAT public IP rotation requires allowlisting the host's active outbound IP in MongoDB Atlas Network Access (never `0.0.0.0/0`).
  * Production Linux/container hosts running PDF generation must keep OS/Playwright Chromium patched (`PDF_BROWSER_EXECUTABLE_PATH`).
  * Previously downloaded PDFs cannot be remotely revoked after client delivery; generation-time snapshots embed generation timestamps (`Asia/Kolkata`) and lifecycle validity notices.
  * ODM immutability guards cannot block direct raw MongoDB driver calls by an over-privileged DB user; least-privilege Atlas DB roles remain mandatory.
  * Minor non-blocking `Document.prototype.validateSync()` Mongoose 10 deprecation warning remains in two legacy Phase 6/7 test helper calls (`phase6ServiceTest.js`, `treatmentServiceTest.js`) and does not affect production runtime.
