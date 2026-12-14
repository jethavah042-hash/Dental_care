# Prescription Management API Reference (`/api/prescriptions`)

Complete documentation for all **20** non-PDF Prescription REST endpoints (plus a **consolidated 39-endpoint Phase 8 inventory** and **18-step synthetic clinical workflow walkthrough**). For the **2** binary PDF endpoints (`/:id/pdf`, `/:id/patient-pdf`), see [Prescription PDF API Reference](prescription-pdf-api.md).

> **Clinical Safety Notice:** All medication items, request payloads, and JSON examples below are **synthetic API demonstration data** only. Prescriptions require explicit clinician authoring and are never auto-prescribed or auto-dosed.

* **Base URL:** `http://localhost:5002/api/prescriptions`
* **Global Middleware:** `router.use(protect)` (`HS256` JWT + live database active `User`).
* **Supported Identifiers:**
  * Prescription `:id`: 24-hex MongoDB `ObjectId` or `^DENT-RX-\d{6,}$`
  * Patient `:patientId`: 24-hex `ObjectId` or `^DENT-PAT-\d{6,}$`
  * Dentist `:dentistId`: 24-hex `ObjectId` or `^DENT-DOC-\d{6,}$`
  * Embedded medicine `:medicineItemId`: 24-hex MongoDB `ObjectId`
* **Excluded Operations:** No physical prescription delete endpoint and no generic `PATCH /:id/status` endpoint exist. Lifecycle changes use dedicated endpoints (`/sign`, `/cancel`, `/replacements`, `/sign-replacement`, `/entered-in-error`, `/release`).

---

## Consolidated Phase 8 Endpoint Inventory (39 Endpoints Total)

| # | Method | Full Endpoint | Purpose | Auth | Authorized Roles | Success | Key Error Statuses |
|---|---|---|---|---|---|---|---|
| 1 | `POST` | `/api/medicine-categories` | Create dynamic medicine category | JWT | `admin` | `201` | `400, 401, 403, 409` |
| 2 | `GET` | `/api/medicine-categories` | List / filter medicine categories | JWT | `admin, dentist` | `200` | `400, 401, 403` |
| 3 | `GET` | `/api/medicine-categories/active` | Active category dropdown catalogue | JWT | `admin, dentist` | `200` | `400, 401, 403` |
| 4 | `GET` | `/api/medicine-categories/stats` | Category & medicine count stats | JWT | `admin` | `200` | `400, 401, 403` |
| 5 | `GET` | `/api/medicine-categories/:id` | Get category by ID or `MED-CAT-*` | JWT | `admin, dentist` | `200` | `400, 401, 403, 404` |
| 6 | `PATCH` | `/api/medicine-categories/:id` | Update category metadata | JWT | `admin` | `200` | `400, 401, 403, 404, 409` |
| 7 | `PATCH` | `/api/medicine-categories/:id/status` | Activate / deactivate category | JWT | `admin` | `200` | `400, 401, 403, 404, 409` |
| 8 | `GET` | `/api/medicine-categories/:id/audit-history` | Category audit log history | JWT | `admin` | `200` | `400, 401, 403, 404` |
| 9 | `POST` | `/api/medicines` | Create dynamic catalogue medicine | JWT | `admin` | `201` | `400, 401, 403, 404, 409` |
| 10 | `GET` | `/api/medicines` | Search & filter medicines | JWT | `admin, dentist` | `200` | `400, 401, 403` |
| 11 | `GET` | `/api/medicines/active` | Active catalogue for prescribing | JWT | `admin, dentist` | `200` | `400, 401, 403` |
| 12 | `GET` | `/api/medicines/stats` | Medicine catalogue breakdown stats | JWT | `admin` | `200` | `400, 401, 403` |
| 13 | `GET` | `/api/medicines/category/:categoryId` | Filter medicines by category ID | JWT | `admin, dentist` | `200` | `400, 401, 403, 404` |
| 14 | `GET` | `/api/medicines/:id` | Get medicine by ID or `MED-*` | JWT | `admin, dentist` | `200` | `400, 401, 403, 404` |
| 15 | `PATCH` | `/api/medicines/:id` | Update medicine catalogue fields | JWT | `admin` | `200` | `400, 401, 403, 404, 409` |
| 16 | `PATCH` | `/api/medicines/:id/status` | Activate / deactivate medicine | JWT | `admin` | `200` | `400, 401, 403, 404, 409` |
| 17 | `GET` | `/api/medicines/:id/audit-history` | Medicine audit log history | JWT | `admin` | `200` | `400, 401, 403, 404` |
| 18 | `POST` | `/api/prescriptions` | Create encounter-linked draft Rx | JWT | `dentist` | `201` | `400, 401, 403, 404, 409` |
| 19 | `GET` | `/api/prescriptions` | Role-scoped Rx list & search | JWT | `admin, receptionist, dentist` | `200` | `400, 401, 403` |
| 20 | `GET` | `/api/prescriptions/stats` | Role-scoped Rx counts by status | JWT | `admin, dentist` | `200` | `400, 401, 403` |
| 21 | `GET` | `/api/prescriptions/my` | Patient own released Rx list | JWT | `patient` | `200` | `400, 401, 403` |
| 22 | `GET` | `/api/prescriptions/patient/:patientId` | Patient-scoped Rx list | JWT | `admin, receptionist, dentist, patient` | `200` | `400, 401, 403, 404` |
| 23 | `GET` | `/api/prescriptions/dentist/:dentistId` | Dentist-scoped Rx list | JWT | `admin, receptionist, dentist` | `200` | `400, 401, 403, 404` |
| 24 | `GET` | `/api/prescriptions/:id` | Get single Rx (role projected) | JWT | `admin, receptionist, dentist, patient` | `200` | `400, 401, 403, 404` |
| 25 | `PATCH` | `/api/prescriptions/:id` | Update draft clinical metadata | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 26 | `POST` | `/api/prescriptions/:id/medicines` | Add medicine item to draft | JWT | `dentist` | `201` | `400, 401, 403, 404, 409` |
| 27 | `PATCH` | `/api/prescriptions/:id/medicines/:medicineItemId` | Update draft medicine item | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 28 | `DELETE` | `/api/prescriptions/:id/medicines/:medicineItemId` | Remove medicine item from draft | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 29 | `PATCH` | `/api/prescriptions/:id/allergy-review` | Record allergy review on draft | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 30 | `PATCH` | `/api/prescriptions/:id/cancel` | Cancel draft prescription | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 31 | `GET` | `/api/prescriptions/:id/audit-history` | Redacted prescription audit trail | JWT | `admin, dentist` | `200` | `400, 401, 403, 404` |
| 32 | `POST` | `/api/prescriptions/:id/sign` | Sign draft into `signingSnapshot` | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 33 | `POST` | `/api/prescriptions/:id/amendments` | Append post-sign clarification | JWT | `dentist` | `201` | `400, 401, 403, 404, 409` |
| 34 | `POST` | `/api/prescriptions/:id/replacements` | Create replacement draft | JWT | `dentist` | `201` | `400, 401, 403, 404, 409` |
| 35 | `POST` | `/api/prescriptions/:id/sign-replacement` | Sign replacement & supersede original | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 36 | `POST` | `/api/prescriptions/:id/entered-in-error` | Invalidate signed Rx | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 37 | `POST` | `/api/prescriptions/:id/release` | Release immutable snapshot to patient | JWT | `dentist` | `200` | `400, 401, 403, 404, 409` |
| 38 | `GET` | `/api/prescriptions/:id/pdf` | Generate clinical PDF (`application/pdf`) | JWT | `dentist` | `200` | `400, 401, 403, 404, 409, 422, 503` |
| 39 | `GET` | `/api/prescriptions/:id/patient-pdf` | Generate patient PDF (`application/pdf`) | JWT | `patient` | `200` | `400, 401, 403, 404, 409, 422, 503` |

---

## Sequence Diagrams

### Prescription Creation Sequence

```mermaid
sequenceDiagram
    autonumber
    participant D as Dentist Client
    participant Ctrl as prescriptionController
    participant Svc as prescriptionService
    participant Access as prescriptionAccessUtils
    participant Med as medicineService
    participant DB as MongoDB Atlas Tx

    D->>Ctrl: POST /api/prescriptions (JWT + encounter + optional medicines)
    Ctrl->>Svc: createPrescription(payload, actor)
    Svc->>Access: resolvePrescriptionActor(dentist, active profile)
    Svc->>DB: Start MongoDB Transaction
    Svc->>Access: validateClinicalEncounterForPrescription() + $inc prescriptionGuardVersion
    loop Each medicine item (0..50)
        Svc->>Med: resolveMedicineForPrescription(medicineId, route, session)
        Med-->>Svc: Immutable medicineSnapshot (active medicine + active category)
    end
    Svc->>DB: Allocate DENT-RX-XXXXXX Counter + Save Prescription(status='draft')
    Svc->>DB: Append PrescriptionAuditLog(action='create')
    Svc->>DB: Commit Transaction
    Svc-->>Ctrl: Sanitized Dentist Draft Projection (version: 0)
    Ctrl-->>D: 201 Created
```

### Clinical Signing Sequence

```mermaid
sequenceDiagram
    autonumber
    participant D as Author or Transferred Dentist
    participant LC as prescriptionLifecycleService
    participant Med as medicineService
    participant DB as MongoDB Atlas Tx

    D->>LC: POST /api/prescriptions/:id/sign { version, confirmClinicalReview }
    LC->>DB: Start Transaction & Load Prescription
    LC->>LC: assertExpectedVersionMatch (409 on stale) + authorizeSignedLifecycleDentist
    LC->>LC: Verify status==='draft', medicines.length >= 1, allergyReview !== 'not_reviewed'
    LC->>Access: Re-verify active patient, dentist & clinical encounter ($inc guard)
    loop Each medicine item
        LC->>Med: resolveMedicineForPrescription(item.medicineId, item.route, session)
        LC->>LC: Detect formulation drift against stored medicineSnapshot (409 on drift)
    end
    LC->>LC: Build immutable signingSnapshot + set status='signed', signingVersion=nextVersion
    LC->>DB: Save Prescription + Record Audit Log(action='sign') -> Commit
    LC-->>D: 200 OK (Signed Prescription)
```

### Replacement & Atomic Supersession Sequence

```mermaid
sequenceDiagram
    autonumber
    participant D as Authorized Dentist
    participant LC as prescriptionLifecycleService
    participant DB as MongoDB Atlas Tx

    D->>LC: POST /api/prescriptions/:origId/replacements { version, supersessionReason, ... }
    LC->>DB: Check orig.status==='signed' & no existing active/superseded replacement conflict
    LC->>DB: Save replacement draft (replacesPrescriptionId=orig._id) + Audit Log(create)
    LC-->>D: 201 Created (Replacement Draft v0)

    D->>LC: POST /api/prescriptions/:repId/sign-replacement { version, originalVersion }
    LC->>DB: Start Single Transaction
    LC->>LC: Validate both version (replacement) AND originalVersion (original >= 0, 400/409)
    LC->>LC: Sign replacement (verify encounters, allergyReview, >=1 medicine, zero drift)
    LC->>LC: Transition original: status='superseded', supersededByPrescriptionId=rep._id
    LC->>DB: Save replacement + Save original + Write 2 Audit Logs ('sign' & 'supersede') -> Commit
    LC-->>D: 200 OK (Signed replacement + supersededPrescription summary)
```

---

## Core Clinical Rules (Applies Across Endpoints)

1. **Encounter Integrity (`appointmentId` / `treatmentId` / `treatmentSessionId`):** Every prescription must specify at least one valid encounter reference matching `(patientId, dentistId)`:
   * `Appointment`: must hold status in `['checked_in', 'in_progress', 'completed']` (`pending`, `confirmed`, `cancelled`, `no_show` rejected `409`).
   * `Treatment`: must belong to `patientId`, match authorized dentist (for creation, the dentist must own the treatment; for signed lifecycle actions, a receiving dentist of a transferred non-draft treatment is also authorized), and exclude `['cancelled', 'discontinued']`. Supplying `diagnosisIds` requires `treatmentId` or `treatmentSessionId`.
   * `TreatmentSession`: must match `patientId`, authorized dentist, and paired `treatmentId`/`appointmentId`; excludes `['cancelled', 'entered_in_error']`.
2. **Draft vs. Post-Draft Authorship:** Only the authoring dentist (`rx.dentistId === caller.dentist._id`) can edit draft clinical text, add/update/remove medicines, review allergies, or cancel a `draft`. Receiving dentists after treatment transfer cannot modify or sign another dentist's `draft` (`403`), but can view non-draft prescriptions, sign-amend/release/invalidate/replace non-draft prescriptions under active care.
3. **Server-Controlled Snapshots & Formulation Drift:** Client-submitted `medicineSnapshot`, `patientIdentity`, `dentistIdentity`, `_id`, or `signingSnapshot` fields are rejected (`400`). Signing verifies active catalogue state AND compares stored `medicineSnapshot` fields (`medicineName`, `genericName`, `brandName`, `manufacturer`, `dosageForm`, `strength`, normalized `composition`) against current catalogue metadata (`409` if catalogue formulation drifted).
4. **Optimistic Concurrency & `originalVersion`:** All mutating endpoints require integer `version >= 0`. Missing/non-integer/negative values return `400`; stale integers return `409`. On `POST /:id/sign-replacement`, **both** `version` (replacement draft) and `originalVersion` (target signed prescription) are mandatory non-negative integers (`originalVersion < 0`, float, or omitted returns `400`; `originalVersion: 0` when the signed original is at `version >= 1` returns `409` stale conflict!).

---

## Non-PDF Endpoints (`1`–`20`)

### 1. Create Prescription Draft (`POST /api/prescriptions`)
* **Auth & Roles:** JWT; `dentist` only (`403` for admin/receptionist/patient).
* **Body:** Required `patientId` + at least one of `appointmentId | treatmentId | treatmentSessionId`; optional `prescriptionTitle` (`<=150`), `chiefComplaint` (`<=2000`), `diagnosisSummary` (`<=2000`), `diagnosisIds` (`<=30` unique ObjectIds; requires treatment/session), `patientInstructions` (`<=5000`), `dietaryInstructions` (`<=2000`), `precautionInstructions` (`<=2000`), `followUpDate` (ISO 8601), `followUpInstructions` (`<=2000`), `privateClinicalNotes` (`<=10000`, `select: false`), optional `medicines` (`0–50` items).
* **Success (`201`):** Returns `{ success: true, message: "Prescription draft created successfully.", data: { prescription } }` with `status: "draft"`, `version: 0`, and `prescriptionId: "DENT-RX-XXXXXX"`.

### 2. Search & List Prescriptions (`GET /api/prescriptions`)
* **Auth & Roles:** JWT; `admin`, `receptionist`, `dentist` (`patient` must use `/my` or `/patient/:patientId` -> `403` here).
* **Query Allowlist:** `page` (default `1`), `limit` (`1–100`, default `20`), `search`, `status`, `patientId`, `dentistId`, `appointmentId`, `treatmentId`, `treatmentSessionId`, `fromDate`, `toDate`, `released` (`true`/`false`), `sortBy` (`prescriptionDate`, `createdAt`, `updatedAt`, `prescriptionId`, `status`), `sortOrder` (`asc`/`desc`).
* **Role Projections & Scope:**
  * `dentist`: Automatically scoped to own authored prescriptions OR non-draft prescriptions under actively transferred treatments (`query.dentistId` referencing another dentist returns `403`).
  * `admin`: Administrative/status metadata only; **never** sees `privateClinicalNotes` or clinical dose instructions.
  * `receptionist`: Restricted administrative metadata only (`_id`, `prescriptionId`, `patientId`, `dentistId`, `appointmentId`, `treatmentId`, `treatmentSessionId`, `prescriptionDate`, `status`, release timestamps/counts).
* **Success (`200`):** Paginated `data.prescriptions` + top-level `pagination`.

### 3. Get Prescription Statistics (`GET /api/prescriptions/stats`)
* **Auth & Roles:** JWT; `admin` (clinic-wide) or `dentist` (own prescriptions only). Query allowlisted to optional `fromDate`, `toDate` (`toDate >= fromDate`).
* **Success (`200`):** `data.stats` contains `totalPrescriptions`, `draft`, `signed`, `cancelled`, `superseded`, `entered_in_error`, `releasedPrescriptions`.

### 4. Get My Released Prescriptions (`GET /api/prescriptions/my`)
* **Auth & Roles:** JWT; `patient` only (`403` for clinical/admin staff).
* **Query Allowlist:** `page`, `limit`, `status`, `fromDate`, `toDate`, `sortBy`, `sortOrder`.
* **Privacy Guarantee:** Automatically filters `patientReleaseSnapshots.0` exists (`releasedToPatientAt != null`) for `Patient.userId === req.user._id`. Unreleased drafts, signed originals, internal clinical notes, internal amendments, and status-transition reasons (`cancellationReason`, `supersessionReason`, `enteredInErrorReason`) are never returned.

### 5. Get Prescriptions by Patient (`GET /api/prescriptions/patient/:patientId`)
* **Auth & Roles:** JWT; `admin`, `receptionist`, `dentist`, `patient` (`:patientId` accepts `ObjectId` or `DENT-PAT-XXXXXX`).
* **Record Scope:** `patient` must own that patient profile (`403` cross-patient) and sees released snapshots only; `dentist` sees only records within their own/transferred active care; missing patient returns `404`.

### 6. Get Prescriptions by Dentist (`GET /api/prescriptions/dentist/:dentistId`)
* **Auth & Roles:** JWT; `admin`, `receptionist`, `dentist` (`:dentistId` accepts `ObjectId` or `DENT-DOC-XXXXXX`).
* **Record Scope:** `dentist` may only query their own `dentistId` (`403` if querying another dentist); `patient` rejected `403`.

### 7. Get Prescription by ID (`GET /api/prescriptions/:id`)
* **Auth & Roles:** JWT; `admin`, `receptionist`, `dentist`, `patient`.
* **Query Allowlist:** Optional `includePrivateNotes=true|false` (`400` on any other query key).
* **Visibility & Privacy Rules:**
  * `patient`: Must own `rx.patientId` (`403` cross-patient) AND at least one explicit release snapshot must exist (**unreleased prescriptions return `404`** `"Released prescription not found."`). Returns sanitized latest `patientReleaseSnapshots` projection (`patientReleaseSnapshot`), suppressing all private/internal fields and hiding clinical medicine instructions with explicit invalidity notices if status is `entered_in_error` or `superseded`.
  * `dentist`: Must be authoring dentist (can request `includePrivateNotes=true` to select `privateClinicalNotes`) OR current dentist of an active non-draft transferred treatment (`privateClinicalNotes` excluded).
  * `admin` / `receptionist`: Administrative/restricted metadata only; `privateClinicalNotes` and sensitive clinical fields excluded.

### 8. Update Prescription Draft (`PATCH /api/prescriptions/:id`)
* **Auth & Roles:** JWT; authoring `dentist` only while `status === 'draft'`.
* **Body:** Required `version` (`>=0` int) + at least one field from `prescriptionTitle`, `chiefComplaint`, `diagnosisSummary`, `diagnosisIds`, `patientInstructions`, `dietaryInstructions`, `precautionInstructions`, `followUpDate`, `followUpInstructions`, `privateClinicalNotes`. Immutable/server fields (`status`, `medicines`, `patientId`, encounters) return `400`. Non-draft records return `409`. Stale `version` returns `409`.

### 9. Add Medicine Item to Draft (`POST /api/prescriptions/:id/medicines`)
* **Auth & Roles:** JWT; authoring `dentist` only on `status === 'draft'`.
* **Body:** Required `version` (`>=0` int), `medicineId` (`ObjectId`), `dose` (`amount` > 0 + `unit`, and/or `instructions`), `route` (must exist in medicine's active `supportedRoutes`; `route='other'` requires `routeInstructions`), `frequency` (`type`: `scheduled` -> `timesPerDay` or `instructions`; `interval` -> `intervalHours`; `as_needed` -> `instructions` or `asNeededInstructions`; `custom` -> `instructions`), plus optional `duration`, `quantity` + `quantityUnit` (paired), `foodTiming`, `foodTimingInstructions` (required if `custom`), `startDate`, `endDate`, `specialInstructions`, `precautions`, `asNeededInstructions`, `maximumUseInstructions`, `sequenceOrder` (`1–1000`).
* **Rules:** Enforces max `50` items (`409`/`400`), rejects identical duplicate instructions on the same prescription (`400`/`409`), builds fresh server `medicineSnapshot`. Returns **`201 Created`**.

### 10. Update Embedded Medicine Item (`PATCH /api/prescriptions/:id/medicines/:medicineItemId`)
* **Auth & Roles:** JWT; authoring `dentist` only on `status === 'draft'`.
* **Body:** Required `version` (`>=0` int) + at least one editable medicine-item field. Validates cross-field rules against merged subdocument, checks duplicate instruction signatures, re-verifies medicine/category/route if `medicineId` or `route` changed, preserves item `_id`. Returns `200 OK`.

### 11. Remove Medicine Item from Draft (`DELETE /api/prescriptions/:id/medicines/:medicineItemId`)
* **Auth & Roles:** JWT; authoring `dentist` only on `status === 'draft'`.
* **Version Transport Rules:** Required expected `version` (`>=0` int) MUST be supplied in **either** query string (`?version=1`) **or** JSON body (`{ "version": 1 }`) — **never both (`400`)**. Query/body allowlisted strictly to `version`. Removes subdocument by `_id`, increments `version`, writes `remove_medicine` audit entry. Returns `200 OK`.

### 12. Update Allergy Review (`PATCH /api/prescriptions/:id/allergy-review`)
* **Auth & Roles:** JWT; authoring `dentist` only on `status === 'draft'`.
* **Body:** Required `version` (`>=0` int), `status` (`'not_reviewed' | 'reviewed' | 'information_unavailable'`), optional `clinicalNotes` (`<=2000`, stored in `allergyReview.clinicalNotes` and redacted from patient/admin audit responses). Server records `reviewedBy` & `reviewedAt`. Returns `200 OK`.

### 13. Cancel Draft Prescription (`PATCH /api/prescriptions/:id/cancel`)
* **Auth & Roles:** JWT; authoring `dentist` only on `status === 'draft'` (`409` on signed/terminal).
* **Body:** Required `version` (`>=0` int), `cancellationReason` (`1–500` chars). Sets terminal `status: 'cancelled'`, `cancelledBy`, `cancelledAt`. Unreleased patient visibility remains hidden (`404`). Returns `200 OK`.

### 14. Get Prescription Audit History (`GET /api/prescriptions/:id/audit-history`)
* **Auth & Roles:** JWT; `admin` or authorized `dentist` (author or transferred active treatment dentist).
* **Query Allowlist:** `page`, `limit` (`1–100`, default `20`), `action`, `entityType`, `fromDate`, `toDate`, `sortOrder`.
* **Redaction:** `previousValues` and `newValues` always pass through `redactAuditSnapshot()` (`privateClinicalNotes`, `clinicalNotes`, credentials redacted even for Admin). Returns `200 OK`.

### 15. Sign Prescription (`POST /api/prescriptions/:id/sign`)
* **Auth & Roles:** JWT; authoring `dentist` on own draft (`403` for other/transferred dentist attempting to sign someone else's draft!).
* **Body:** Required `version` (`>=0` int), optional `confirmClinicalReview` (when provided, must be boolean `true`).
* **Preconditions (`409` if unmet):** `status === 'draft'`, `medicines.length >= 1`, `allergyReview.status !== 'not_reviewed'` (`'reviewed'` or `'information_unavailable'` required), active encounter/patient/dentist re-verified, zero formulation drift against current catalogue (`resolveMedicineForPrescription`).
* **Result (`200 OK`):** Transitions `status -> 'signed'`, sets `signedBy`, `signedAt`, `signingVersion` (incremented version), and permanently freezes `signingSnapshot` (excluding `privateClinicalNotes`).

### 16. Append Clarification Amendment (`POST /api/prescriptions/:id/amendments`)
* **Auth & Roles:** JWT; authorized `dentist` (author or active transferred treatment dentist) while `status === 'signed'` (`409` on draft/cancelled/entered_in_error).
* **Body:** Required `version` (`>=0` int), `amendmentType` (`'clarification' | 'administrative_correction' | 'replacement_reference'`), `reason` (`1–1000`), `clarificationText` (`1–5000`); optional `relatedPrescriptionId` (**required** when `amendmentType === 'replacement_reference'`), `isPatientFacing` (boolean, default `false`), `patientFacingText` (`<=5000`, permitted/stored for patient release snapshots when `isPatientFacing === true`).
* **Rules:** Strictly append-only (`max 100` entries); never alters `signingSnapshot` or medicines; does NOT auto-release to patient (`POST /:id/release` still required if patient copy should reflect the new amendment!). Returns **`201 Created`**.

### 17. Create Replacement Prescription Draft (`POST /api/prescriptions/:id/replacements`)
* **Auth & Roles:** JWT; authorized `dentist` targeting a `signed` original prescription (`:id`) without an existing superseded target or active replacement conflict (`409` on concurrent duplicate replacement creation).
* **Body:** Required `version` (`>=0` int of original `signed` prescription), `supersessionReason` (`1–500`), optional `appointmentId`/`treatmentId`/`treatmentSessionId` (when omitted on a transferred treatment, does **not** falsely attribute the displaced original dentist's appointment; authorizes against transferred active treatment/session!), clinical fields, and `medicines`.
* **Result (`201 Created`):** Creates new `draft` prescription with `replacesPrescriptionId = original._id` without yet superseding original.

### 18. Sign Replacement & Atomically Supersede Original (`POST /api/prescriptions/:id/sign-replacement`)
* **Auth & Roles:** JWT; authorized `dentist` on replacement draft `:id` (`replacesPrescriptionId` must reference a `signed` unsuperseded original of the same patient).
* **Body Contract (Mandatory Versions):**
  * `version` (**required**, non-negative integer `>= 0` for the replacement draft)
  * `originalVersion` (**required**, non-negative integer `>= 0` for the original prescription — missing/negative/non-integer returns **`400`**; valid integer mismatched against current `original.version` including `0` when original `version >= 1` returns **`409`**!)
  * `confirmClinicalReview` (*optional*, must be boolean `true`)
  * `supersessionReason` (*optional* if already set on replacement draft, `1–500` non-empty string)
* **Atomic Result (`200 OK`):** Single MongoDB transaction verifies signing preconditions + zero drift on replacement, signs replacement (`status: 'signed'`), transitions original (`status: 'superseded'`, `supersededByPrescriptionId`, `supersededAt`, `supersededBy`, `supersessionReason`), writes `'sign'` + `'supersede'` audit logs, and returns replacement + `supersededPrescription` summary.

### 19. Mark Entered In Error (`POST /api/prescriptions/:id/entered-in-error`)
* **Auth & Roles:** JWT; authorized `dentist` on `status === 'signed'` (`409` on draft/cancelled/superseded/already entered_in_error).
* **Body:** Required `version` (`>=0` int), `enteredInErrorReason` (`1–500`).
* **Result (`200 OK`):** Transitions to terminal `entered_in_error`, preserves `signingSnapshot`, records `enteredInErrorBy`/`enteredInErrorAt`. Subsequent patient API/PDF reads expose validity notice only (`medicines: []`).

### 20. Release Immutable Patient Snapshot (`POST /api/prescriptions/:id/release`)
* **Auth & Roles:** JWT; authorized `dentist` on `status === 'signed'` (`409` on draft/cancelled/superseded/entered_in_error).
* **Body:** Required `version` (`>=0` int), `releaseReason` (`1–500`).
* **Duplicate Release Rule:** Rejects identical repeat release (`409` `"Latest signed prescription version and patient-facing amendments have already been released."`) unless new `signingVersion` or new `isPatientFacing: true` amendment (`sourceAmendmentVersion`) occurred.
* **Privacy:** Constructs `patientReleaseSnapshots[]` entry omitting `privateClinicalNotes`, `allergyReview.clinicalNotes`, and internal `isPatientFacing: false` amendments. Returns `200 OK`.

---

## 18-Step Synthetic API Usage Walkthrough (`cURL` + JSON)

> All IDs, tokens (`$ADMIN_TOKEN`, `$DENTIST_TOKEN`, `$PATIENT_TOKEN`), and drug data below use placeholders and **synthetic** API demonstration inputs only.

```bash
export BASE_URL="http://localhost:5002/api"

# 1. Admin authentication
curl -s -X POST "$BASE_URL/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"admin.demo@clinic.local","password":"<ADMIN_PASSWORD>"}'

# 2. Create dynamic medicine category
curl -s -X POST "$BASE_URL/medicine-categories" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"categoryName":"Antibiotics","description":"Synthetic category example","displayOrder":1}'

# 3. Create dynamic medicine catalogue entry
curl -s -X POST "$BASE_URL/medicines" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"medicineName":"Demo Synthetic Capsule Alpha","genericName":"Demo Agent A","categoryId":"<CATEGORY_OBJECT_ID>","dosageForm":"capsule","strength":"500 mg","supportedRoutes":["oral"]}'

# 4. Dentist authentication
curl -s -X POST "$BASE_URL/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"dentist.demo@clinic.local","password":"<DENTIST_PASSWORD>"}'

# 5. Retrieve active medicine catalogue
curl -s "$BASE_URL/medicines/active?page=1&limit=20" \
  -H "Authorization: Bearer $DENTIST_TOKEN"

# 6. Create encounter-linked prescription draft
curl -s -X POST "$BASE_URL/prescriptions" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"patientId":"<PATIENT_OBJECT_ID>","appointmentId":"<APPT_OBJECT_ID>","prescriptionTitle":"Post-Op Synthetic Rx","chiefComplaint":"Synthetic post-procedure tenderness"}'

# 7. Add medicine item to draft (version 0 -> returns 201, version 1)
curl -s -X POST "$BASE_URL/prescriptions/<RX_ID>/medicines" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":0,"medicineId":"<MEDICINE_OBJECT_ID>","dose":{"amount":1,"unit":"capsule"},"route":"oral","frequency":{"type":"scheduled","timesPerDay":3},"duration":{"value":5,"unit":"days"},"quantity":15,"quantityUnit":"capsule","foodTiming":"after_food"}'

# 8. Update draft clinical instructions (version 1 -> returns 200, version 2)
curl -s -X PATCH "$BASE_URL/prescriptions/<RX_ID>" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":1,"patientInstructions":"Synthetic API instruction example","privateClinicalNotes":"Internal clinician observation"}'

# 9. Record allergy review (version 2 -> returns 200, version 3)
curl -s -X PATCH "$BASE_URL/prescriptions/<RX_ID>/allergy-review" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":2,"status":"reviewed","clinicalNotes":"Internal chart review note"}'

# 10. Sign prescription (version 3 -> creates signingSnapshot, status='signed', version 4)
curl -s -X POST "$BASE_URL/prescriptions/<RX_ID>/sign" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":3,"confirmClinicalReview":true}'

# 11. Release snapshot explicitly to patient (version 4 -> version 5)
curl -s -X POST "$BASE_URL/prescriptions/<RX_ID>/release" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":4,"releaseReason":"Initial patient discharge copy"}'

# 12. Patient authentication
curl -s -X POST "$BASE_URL/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"patient.demo@clinic.local","password":"<PATIENT_PASSWORD>"}'

# 13. Retrieve released prescription as patient
curl -s "$BASE_URL/prescriptions/<RX_ID>" \
  -H "Authorization: Bearer $PATIENT_TOKEN"

# 14. Download patient PDF (application/pdf)
curl -s -o patient-copy.pdf "$BASE_URL/prescriptions/<RX_ID>/patient-pdf?disposition=attachment" \
  -H "Authorization: Bearer $PATIENT_TOKEN"

# 15. Append clarification amendment (dentist, version 5 -> returns 201, version 6)
curl -s -X POST "$BASE_URL/prescriptions/<RX_ID>/amendments" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":5,"amendmentType":"clarification","reason":"Clarify synthetic hydration advice","clarificationText":"Drink adequate water alongside synthetic regimen.","isPatientFacing":true,"patientFacingText":"Maintain hydration while following this synthetic plan."}'

# 16. Create replacement prescription draft (dentist, version 6 -> returns 201, new draft v0)
curl -s -X POST "$BASE_URL/prescriptions/<RX_ID>/replacements" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":6,"supersessionReason":"Synthetic regimen adjustment"}'

# 17. Sign replacement and atomically supersede original (version & originalVersion required)
curl -s -X PATCH "$BASE_URL/prescriptions/<REPLACEMENT_RX_ID>/allergy-review" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":0,"status":"reviewed"}' && \
curl -s -X POST "$BASE_URL/prescriptions/<REPLACEMENT_RX_ID>/sign-replacement" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":1,"originalVersion":6,"confirmClinicalReview":true,"supersessionReason":"Synthetic regimen adjustment"}'

# 18. Mark an eligible signed prescription entered in error
curl -s -X POST "$BASE_URL/prescriptions/<OTHER_SIGNED_RX_ID>/entered-in-error" \
  -H "Authorization: Bearer $DENTIST_TOKEN" -H "Content-Type: application/json" \
  -d '{"version":<CURRENT_VERSION>,"enteredInErrorReason":"Recorded on wrong clinical encounter"}'
```
