# Phase 8 – Prescription Management Module Documentation

Complete architecture, domain, lifecycle, role-based access control (RBAC), cross-module integration, security, and deployment reference for the **Dental Care – Prescription Management Module** (`Phase 8`, Steps `8.1`–`8.8`), built in Node.js (CommonJS), Express.js, Mongoose `9.13.3`, and MongoDB Atlas (`mongodb@7.9.1`).

> **Scope & Safety Disclaimer:** All medicine categories and medicines are dynamically managed in MongoDB by administrators. The system never hardcodes medicine catalogues, never automatically prescribes medications, and never auto-calculates or recommends clinical dosages, routes, frequencies, or durations. All examples in documentation are synthetic API illustrations only.

---

## 1. Module Overview & Business Objectives

The Prescription Management Module enables authorized dentists to author, review, sign, amend, replace, invalidate, and release patient-specific clinical prescriptions grounded in verified clinic encounters while preserving immutable historical snapshots and printable multilingual PDF documents.

### Core Objectives

1. **Dynamic Database-Driven Catalogue:** Manage `MedicineCategory` (`MED-CAT-XXXXXX`) and `Medicine` (`MED-XXXXXX`) records dynamically without hardcoded drug tables.
2. **Encounter-Grounded Clinical Authoring:** Require verified active patient/dentist profiles plus at least one eligible clinical encounter (`Appointment`, `Treatment`, or `TreatmentSession`) before draft creation or clinical signing.
3. **Clinical Safety & Immutability:** Capture immutable `medicineSnapshot` records at prescription time, enforce formulation drift checks at signing, gate signing on non-`not_reviewed` allergy status and >= 1 medicine item, and freeze `signingSnapshot` after signing.
4. **Controlled Post-Signing Lifecycle:** Separate clinical clarity edits (`amendments`), material clinical corrections (new draft + atomic `sign-replacement` supersession), erroneous-record invalidation (`entered_in_error`), and explicit patient visibility (`patientReleaseSnapshots`).
5. **Multilingual Print-Ready PDF Delivery:** Render English, Gujarati (`Noto Sans Gujarati`), and Hindi (`Noto Sans Devanagari`) A4 PDFs with accurate complex Indic conjunct shaping inside a hardened, offline Chromium sandbox.

---

## 2. Functional Scope & Non-Functional Requirements

| Capability | Description |
|---|---|
| **Medicine Categories** (`8` APIs) | Admin CRUD, normalized duplicate guard, SHA-1 collision-safe slugs, active/inactive status toggle (blocked while active medicines exist), lightweight dropdown list, stats, audit trail |
| **Medicine Catalogue** (`9` APIs) | Admin CRUD, 5-tuple `catalogueIdentityKey` deduplication, 15 `dosageForm` enums (`other` description), 6 `supportedRoutes`, 20-ingredient `composition`, soft deactivation, stats, audit trail |
| **Prescription Drafts & Clinical Items** (`14` non-PDF APIs) | Encounter-validated draft creation (`DENT-RX-XXXXXX`), header updates, embedded medicine add/update/remove (`max 50`), duplicate-instruction guard, allergy review (`reviewed` / `information_unavailable`), draft cancellation, stats, audit trail |
| **Prescription Signing & Post-Sign Lifecycle** (`6` APIs) | Atomic signing with drift re-verification & `signingSnapshot`, append-only clinical amendments, replacement draft & atomic `sign-replacement` + original supersession (`originalVersion` contract), `entered_in_error` invalidation, explicit `patientReleaseSnapshots` |
| **Multilingual PDF Generation** (`2` APIs) | Clinical PDF (`GET /:id/pdf`) from `signingSnapshot`; Patient PDF (`GET /:id/patient-pdf`) from latest `patientReleaseSnapshots` (`noticeOnly` output with zero medicine instructions when `superseded` / `entered_in_error`) |
| **Explicit Exclusions** | Zero hardcoded drugs; no physical delete of prescriptions/audit logs; no generic `PATCH /:id/status` endpoint; no automatic billing, appointment/treatment completion, or dental chart updates |

### Non-Functional Targets

* **Transactions & Concurrency:** MongoDB multi-document transactions for `Counter` allocations, audit logs, signing, replacements, and releases; document-level optimistic concurrency (`version` via `optimisticConcurrency: true`) returning HTTP `409` on stale updates.
* **Timezone Policy:** Timestamps persisted in UTC; PDF dates and local clinic scheduling formatted strictly in `Asia/Kolkata` (`IST`).
* **Offline Import Safety:** Importing `app.js`, models, or validators triggers zero database connections (`mongoose.connection.readyState === 0`).

---

## 3. Technology Stack & Folder Structure

* **Runtime & Framework:** Node.js `v24.14.1` (CommonJS), Express.js (`13` mounted API routers, `125` total route entries including `GET /`)
* **Database & ODM:** MongoDB Atlas replica set, `mongoose@9.13.3` + `mongodb@7.9.1`
* **Validation & Security:** `express-validator`, `jsonwebtoken` (`HS256`), `helmet`, `cors`, `express-rate-limit`
* **PDF Rendering:** `playwright-core@1.65.2` (local headless Chromium), `moment-timezone`, `@fontsource/noto-sans@5.3.1`, `@fontsource/noto-sans-gujarati@5.3.1`, `@fontsource/noto-sans-devanagari@5.3.2` (`SIL OFL-1.1`)

```text
backend/
├── config/
│   ├── db.js                            # Atlas connection (NODE_ENV=test -> MONGODB_URI_TEST)
│   ├── dns.js                           # Public DNS fallback for Atlas SRV resolution
│   └── prescriptionPdfConfig.js         # Asia/Kolkata TZ, clinic header, canonical logo validation, PDF limits
├── controllers/
│   ├── medicineCategoryController.js    # 8 HTTP handlers
│   ├── medicineController.js            # 9 HTTP handlers
│   └── prescriptionController.js        # 22 HTTP handlers (20 REST JSON + 2 binary PDF)
├── docs/
│   ├── phase8-prescription-management.md
│   ├── medicine-category-api.md
│   ├── medicine-api.md
│   ├── prescription-api.md
│   ├── prescription-pdf-api.md
│   ├── phase8-database-design.md
│   ├── phase8-testing.md
│   ├── phase8-prescription-openapi.yaml
│   ├── phase8-prescription-design.md    # Architectural baseline & step log (preserved)
│   └── phase8-security-verification.md  # Security remediation & verification report (preserved)
├── models/
│   ├── MedicineCategory.js              # MED-CAT-XXXXXX + normalizedName/slug uniqueness
│   ├── Medicine.js                      # MED-XXXXXX + 5-tuple catalogueIdentityKey uniqueness
│   ├── Prescription.js                  # DENT-RX-XXXXXX + immutable snapshots & bulkWrite/query guards
│   └── PrescriptionAuditLog.js          # Append-only clinical & catalogue audit trail
├── routes/
│   ├── medicineCategoryRoutes.js        # /api/medicine-categories (8 routes)
│   ├── medicineRoutes.js                # /api/medicines (9 routes)
│   └── prescriptionRoutes.js            # /api/prescriptions (22 routes: 20 REST + 2 PDF)
├── services/
│   ├── medicineCategoryService.js       # 8 category service methods
│   ├── medicineService.js               # 9 public-facing + 1 internal resolveMedicineForPrescription
│   ├── prescriptionService.js           # 14 draft & clinical query/mutation methods (20 re-exported incl. lifecycle)
│   ├── prescriptionLifecycleService.js  # 6 lifecycle methods (sign, amend, createReplacement, signReplacement, enteredInError, release)
│   └── prescriptionPdfService.js        # 5 PDF data & buffer generation exports
├── utils/
│   ├── prescriptionConstants.js         # Deep-frozen schema enums & structural limits
│   ├── prescriptionNormalization.js     # Whitespace, unit preservation, slug/formulation identity keys
│   ├── prescriptionStatusTransitions.js # Allowed transition graph & generic update blocker
│   ├── prescriptionValidationUtils.js   # Strict types, allowlist, search regex & payload security scanners
│   ├── prescriptionServiceHelpers.js    # Transaction wrapper, transient retry loop, actor resolver, audit helper
│   ├── prescriptionAccessUtils.js       # Role resolution, encounter verification, care transfer, field redaction
│   ├── prescriptionDomainUtils.js       # Version assertions, normalized medicine item builder, prescription audit helper
│   ├── prescriptionControllerHelpers.js # Validation responder, pagination envelope, actor extractor
│   ├── prescriptionPdfFontUtils.js      # Bundled OFL-1.1 Noto base64 fonts & codepoint guard
│   └── prescriptionPdfTemplate.js       # Chromium A4 HTML renderer, CSP/offline pool & cleanup
└── validators/
    ├── medicineCategoryValidator.js
    ├── medicineValidator.js
    ├── prescriptionValidator.js
    └── prescriptionPdfValidator.js
```

---

## 4. Architecture Diagram

```mermaid
flowchart TB
    Client["Authenticated HTTP Client<br/>(Admin / Dentist / Receptionist / Patient)"] --> App["backend/app.js<br/>Helmet • CORS • Payload Depth/Key Guard • Rate Limiter"]
    App --> Routes["Express Routers (protect + authorizeRoles)"]
    Routes --> R1["/api/medicine-categories (8)"]
    Routes --> R2["/api/medicines (9)"]
    Routes --> R3["/api/prescriptions (20 REST + 2 PDF)"]

    R1 --> Val1["medicineCategoryValidator + checkValidation"]
    R2 --> Val2["medicineValidator + checkValidation"]
    R3 --> Val3["prescriptionValidator / prescriptionPdfValidator"]

    Val1 --> C1["medicineCategoryController"] --> S1["medicineCategoryService (8)"]
    Val2 --> C2["medicineController"] --> S2["medicineService (9 + internal resolve)"]
    Val3 --> C3["prescriptionController"] --> S3["prescriptionService (14)"]
    C3 --> S4["prescriptionLifecycleService (6)"]
    C3 --> S5["prescriptionPdfService (5)"]

    S1 & S2 & S3 & S4 --> Tx["withCatalogueTransaction + Transient Retry + Optimistic Version"]
    S3 & S4 --> Access["prescriptionAccessUtils<br/>DB User Check • Clinical Encounter Check • Transfer Auth"]
    S5 --> Chromium["prescriptionPdfTemplate<br/>Offline Chromium Sandbox + Bundled Noto OFL-1.1 Fonts"]

    Tx --> DB[("MongoDB Atlas<br/>dental_care / dental_care_test")]
    DB --> Cols["MedicineCategory • Medicine • Prescription • PrescriptionAuditLog • Counter<br/>User • Patient • Dentist • Appointment • Treatment • TreatmentSession"]
```

---

## 5. Role-Based & Record-Level Authorization Matrix

Every route runs `protect` (`HS256` JWT + database `User` lookup confirming `isActive === true`) and `authorizeRoles(...)`. In addition, the service layer runs `resolveCatalogueActor()` / `resolvePrescriptionActor()` to verify live database roles, reject forged caller roles, resolve `Dentist` / `Patient` profiles strictly via `userId` (`Dentist.userId` / `Patient.userId`, never `User._id === Dentist._id`), and enforce active profile status (`isActive === true`).

| Operation | Admin | Dentist | Receptionist | Patient | Record-Level Rules & Restrictions |
|---|---|---|---|---|---|
| Create / Update / Toggle Medicine Category | Allowed | Denied (`403`) | Denied (`403`) | Denied (`403`) | Admin only; deactivation blocked (`409`) if active medicines use category |
| Read Categories / Active Dropdown | Allowed (All) | Active Only | Denied (`403`) | Denied (`403`) | Dentist sees active only (`isActive=false` query returns `403`, single inactive returns `404`) |
| Category / Medicine Stats & Audit History | Allowed | Denied (`403`) | Denied (`403`) | Denied (`403`) | Administrative audit & live count aggregations |
| Create / Update / Toggle Medicine | Allowed | Denied (`403`) | Denied (`403`) | Denied (`403`) | Admin only; requires active target category (`409` on inactive) |
| Read Medicines / Active / By Category | Allowed (All) | Active Only | Denied (`403`) | Denied (`403`) | Dentist receives active medicines in active categories only |
| Create Prescription Draft (`POST /`) | Denied (`403`) | Authorized Care | Denied (`403`) | Denied (`403`) | Dentist must own selected eligible Appointment / active Treatment / active Session |
| Edit Draft Header, Medicines, Allergy, Cancel | Denied (`403`) | Authoring Dentist Only | Denied (`403`) | Denied (`403`) | Receiving transferred dentist CANNOT hijack another dentist's `draft` |
| Sign / Amend / Replacement / Error / Release | Denied (`403`) | Authorized Dentist | Denied (`403`) | Denied (`403`) | Authoring dentist, OR receiving dentist of non-draft transferred active Treatment |
| List / Get Prescriptions Metadata | Allowed (All Metadata) | Authorized Care | Allowed (Limited) | Own Released Only | Admin & Receptionist NEVER receive `privateClinicalNotes` or clinical dose instructions (`Receptionist` gets restricted administrative metadata only); Patient sees strictly released records via `patientReleaseSnapshots` (`GET /my` / `GET /patient/:id` / `GET /:id`) |
| Prescription Stats (`GET /stats`) | Clinic-Wide | Own Prescriptions | Denied (`403`) | Denied (`403`) | Scoped aggregation (`draft`, `signed`, `cancelled`, `superseded`, `entered_in_error`, `releasedPrescriptions`) |
| Prescription Audit History (`GET /:id/audit-history`) | Allowed (Redacted) | Authorized Care | Denied (`403`) | Denied (`403`) | `privateClinicalNotes` and sensitive fields always redacted from `previousValues` / `newValues`, even for Admin |
| Clinical PDF (`GET /:id/pdf`) | Denied (`403`) | Authorized Care | Denied (`403`) | Denied (`403`) | Draft & cancelled return `409`; uses immutable `signingSnapshot` |
| Patient PDF (`GET /:id/patient-pdf`) | Denied (`403`) | Denied (`403`) | Denied (`403`) | Own Released Only | Unreleased returns `404`; `superseded`/`entered_in_error` emit notice-only PDF with `medicines: []` |

```mermaid
flowchart TD
    Req["Incoming JWT Request"] --> Auth["protect middleware:<br/>Verify HS256 JWT + DB User.isActive"]
    Auth -->|Missing/Invalid/Inactive| E401["401 Unauthorized / 403 Inactive"]
    Auth --> RoleGate["authorizeRoles middleware + Service resolveActor"]
    RoleGate -->|Role mismatch or missing/inactive Profile| E403A["403 Forbidden"]
    RoleGate -->|Admin| AdmScope["Catalogue CRUD + Stats + Redacted Audit<br/>Clinical Draft/Sign/PDF Blocked (403)"]
    RoleGate -->|Receptionist| RecScope["Read-Only Limited Administrative Metadata<br/>All Clinical Fields/Notes/Mutations Blocked"]
    RoleGate -->|Patient| PatScope["Strict Ownership (Patient.userId === User._id)<br/>AND Explicit Release Exists<br/>Unreleased -> 404 | Cross-Patient -> 403"]
    RoleGate -->|Dentist| DenCheck{"Operation Type"}
    DenCheck -->|Draft Mutate / Cancel / Review| AuthorOnly["Must match rx.dentistId (403 otherwise)"]
    DenCheck -->|Read / Signed Lifecycle / PDF / Audit| CareCheck{"rx.dentistId === dentist._id?"}
    CareCheck -->|Yes| Granted["Authorized (Private Notes Author-Only)"]
    CareCheck -->|No| TransCheck{"status !== 'draft' AND rx.treatmentId?"}
    TransCheck -->|Treatment.dentistId === dentist._id AND active| GrantedTransfer["Authorized via Transferred Care<br/>(Author Private Notes Hidden)"]
    TransCheck -->|No| Denied["403 Outside Authorized Clinical Care"]
```

---

## 6. Prescription Lifecycle & State Machine

A prescription progresses strictly through dedicated workflow endpoints (`sign`, `cancel`, `replacements`, `sign-replacement`, `entered-in-error`). Direct or generic status mutations are blocked at route/validator, service, and Mongoose schema/query/bulkWrite levels. Patient release (`patientReleaseSnapshots`) is tracked orthogonally from clinical status and requires an explicit release call (`POST /:id/release`).

```mermaid
stateDiagram-v2
    [*] --> draft: POST /api/prescriptions
    draft --> draft: PATCH /:id • POST/PATCH/DELETE /:id/medicines • PATCH /:id/allergy-review
    draft --> signed: POST /:id/sign (non-empty medicines, non-not_reviewed allergy, zero drift)\nOR POST /:id/sign-replacement
    draft --> cancelled: PATCH /:id/cancel (reason required)
    signed --> signed: POST /:id/amendments (append-only)\nPOST /:id/release (append-only release snapshot)
    signed --> superseded: Atomic via POST /:replacementId/sign-replacement (mandatory originalVersion)
    signed --> entered_in_error: POST /:id/entered-in-error (reason required)
    cancelled --> [*]
    superseded --> [*]
    entered_in_error --> [*]
```

### Medicine Catalogue Management Flow

```mermaid
flowchart LR
    CatCreate["Admin POST /api/medicine-categories"] --> CatNorm["Normalize categoryName + SHA-1 safe slug + Counter MED-CAT-XXXXXX"]
    CatCreate --> MedCreate["Admin POST /api/medicines (active categoryId required)"]
    MedCreate --> IdentityKey["Build 5-tuple catalogueIdentityKey\n(name | brand | manufacturer | form | strength)\nReject '|' delimiters & duplicates (409)"]
    IdentityKey --> ActiveCatalog["GET /api/medicines/active\nDentist dropdowns see active medicines in active categories only"]
    ActiveCatalog --> RxSnap["POST /api/prescriptions or /:id/medicines\nCapture immutable medicineSnapshot on Rx item"]
    RxSnap --> Deactivate["Admin PATCH /status { isActive: false }\nHistorical Rx & Signing Snapshots remain intact"]
```

---

## 7. Cross-Module Integration (`Phases 1–7`)

| Integrated Entity | Usage & Relationship Boundaries |
|---|---|
| `User` | Verified live on every request (`isActive`, `role`). Clinical actions record `User._id` in `performedBy`, `createdBy`, `updatedBy`, `signedBy`, `authoredBy`, `releasedBy`, `supersededBy`, `cancelledBy`, `enteredInErrorBy`. |
| `Patient` | Linked via immutable `patientId` (`Patient._id`). Must exist and be `isActive: true` for creation and signing. Patient login resolution uses `Patient.userId === req.user._id`. |
| `Dentist` | Linked via immutable authoring `dentistId` (`Dentist._id`). Active profile (`Dentist.userId === req.user._id`, `isActive: true`) verified from DB. |
| `Appointment` | Optional if Treatment/Session supplied, mandatory if sole encounter. Must belong to `(patientId, dentistId)` and hold status in `['checked_in', 'in_progress', 'completed']`. Pending/confirmed/cancelled/no_show are rejected. Guarded in transactions via `$inc: { prescriptionGuardVersion: 1 }`. |
| `Treatment` | Optional/paired encounter. Must belong to `patientId`, match authorized active dentist (or transferred active dentist on post-draft operations), and exclude `['cancelled', 'discontinued']`. Validated `diagnosisIds` must belong to the linked treatment (`rx.treatmentId` or session's treatment). Prescribing never auto-completes a treatment. |
| `TreatmentSession` | Optional/paired encounter. Must belong to `patientId`, authorized `dentistId`, match `treatmentId`/`appointmentId` when combined, and exclude `['cancelled', 'entered_in_error']`. Transactional guard increments `prescriptionGuardVersion`. Prescribing never finalizes/completes sessions. |
| `DentalChart` | Independent Phase 7 record; Phase 8 prescribing **never** mutates teeth, surfaces, or chart revisions automatically. |
| `Counter` | Shared atomic ID sequences (`medicineCategoryId` -> `MED-CAT-000001`, `medicineId` -> `MED-000001`, `prescriptionId` -> `DENT-RX-000001`) using Mongoose 9 explicit `{ updatePipeline: true }` within transactions so aborted transactions roll back counter increments. |

---

## 8. Request & Response Standards

### Response Envelopes

* **Single Resource / Action (`200`, `201`):**
  ```json
  { "success": true, "message": "...", "data": { "prescription": { "...": "..." } } }
  ```
* **Paginated Collection (`200`):**
  ```json
  {
    "success": true,
    "message": "...",
    "data": { "prescriptions": [], "pagination": { "page": 1, "limit": 20, "totalRecords": 0, "totalPages": 0 } },
    "pagination": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 }
  }
  ```
* **Express Validation Error (`400`):** `{ "success": false, "message": "Validation failed", "errors": [ ... ] }`
* **Middleware / Service Error (`400`–`503`):** `{ "success": false, "message": "..." }` (stack traces hidden when `NODE_ENV=production`; MongoDB URIs & Bearer tokens redacted).

### HTTP Status Codes Used Across Phase 8

| Status | Meaning & Representative Triggers |
|---|---|
| `200` | Read, list, stats, audit, update, medicine update/delete, allergy review, cancel, sign, sign-replacement, entered-in-error, release, binary PDF |
| `201` | Create medicine category (`POST`), create medicine (`POST`), create draft prescription (`POST`), add medicine item (`POST`), append amendment (`POST`), create replacement draft (`POST`) |
| `400` | Invalid ObjectId/public ID, unknown/extra field (`strict` allowlist), server-controlled field injection, NoSQL/prototype keys (`$`/`__proto__`), bad `version`/`originalVersion` format, unsupported route for selected medicine |
| `401` | Missing, malformed, expired, or invalid `HS256` JWT token; deleted `User` |
| `403` | Role forbidden by `authorizeRoles` or `resolveActor`; inactive `User`/`Dentist`/`Patient`; cross-patient/cross-dentist IDOR; transferred dentist editing original author's `draft` |
| `404` | Nonexistent category/medicine/prescription/patient/dentist/encounter; dentist querying inactive category/medicine; patient accessing unreleased prescription |
| `409` | Duplicate category/medicine formulation; inactive category/medicine; invalid lifecycle state; formulation drift at signing; duplicate replacement draft; stale `version` / `originalVersion`; duplicate release |
| `413` | Request body exceeds Express `100kb` JSON limit, or rendered PDF exceeds `15 MB` cap |
| `422` | Clinical text contains characters outside verified Latin/Gujarati/Devanagari/punctuation Noto coverage (e.g., unsupported emojis/control chars blocking unsafe PDF fallback) |
| `429` | Global API rate limiter (`120` req/min general; `20` req/15 min auth) |
| `500` | Unhandled server/database fault (redacted response envelope) |
| `503` | Chromium browser executable unavailable on host (`resolveBrowserExecutablePath()` null; refuses broken Helvetica PDF fallback) |

---

## 9. Deployment, Security & Operational Limitations

See [Phase 8 Security Architecture & Verification Report](phase8-security-verification.md) and [Phase 8 Database Design](phase8-database-design.md) for deep technical details. Key operational facts:

1. **Dependencies:** Production audit passes with **0 vulnerabilities** (`npm audit --omit=dev` -> `mongoose@9.13.3`, `mongodb@7.9.1`). Two moderate dev-only advisories (`GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4` in `minimatch@10.2.6`) remain via dev tool `nodemon@3.1.14`.
2. **Chromium Runtime:** Deployments must either include Playwright Chromium (`npx playwright-core install chromium`) or set `PDF_BROWSER_EXECUTABLE_PATH` to a maintained OS Chrome/Chromium binary on a regular OS patch cadence.
3. **Atlas Network & Least Privilege:** MongoDB Atlas requires allowlisting current outbound server IPs (never `0.0.0.0/0`). Least-privilege MongoDB Atlas roles remain mandatory because Mongoose ODM pre-hooks and `bulkWrite` guards do not intercept direct native driver operations.
4. **Clinical & Legal Boundaries:** Electronic signing (`signedAt`, `signedBy`) records application-level clinical approval, not PKI/eSign certified cryptographic signatures. Previously downloaded PDFs cannot be remotely revoked after delivery. Phase 9 (billing/invoicing, notifications, frontend UI) remains future scope.

---

## 10. Related Phase 8 Documentation

* [Medicine Category API Reference (`8` Endpoints)](medicine-category-api.md)
* [Medicine API Reference (`9` Endpoints)](medicine-api.md)
* [Prescription API Reference (`20` REST Endpoints + `18`-Step Workflow + Consolidated `39`-Endpoint Inventory)](prescription-api.md)
* [Prescription PDF API Reference (`2` Binary Endpoints)](prescription-pdf-api.md)
* [Phase 8 Database Design & Mermaid ER Diagram](phase8-database-design.md)
* [Phase 8 Testing & Verification Report (`1090/1090` Phase 8, `182/182` Phase 7)](phase8-testing.md)
* [Phase 8 OpenAPI Specification (`YAML`)](phase8-prescription-openapi.yaml)
* [Phase 8 Security Architecture & Verification Report](phase8-security-verification.md)
