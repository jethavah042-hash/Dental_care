# Treatment Session API Reference (`/api/treatment-sessions`)

Complete documentation for all **8** Treatment Session REST endpoints implemented in `backend/routes/treatmentSessionRoutes.js`, `backend/controllers/treatmentSessionController.js`, `backend/validators/treatmentSessionValidator.js`, and `backend/services/treatmentSessionService.js`.

* **Base Path**: `http://localhost:5002/api/treatment-sessions`
* **Global Middleware**: `router.use(protect)` — valid `HS256` JWT Bearer token required on every route.
* **Identifier Convention**:
  * Session `:id`: 24-char MongoDB `ObjectId` OR `DENT-SES-XXXXXX`.
  * Treatment `:treatmentId`: 24-char MongoDB `ObjectId` OR `DENT-TRT-XXXXXX`.

---

## Core Lifecycle & Clinical Mechanics
1. **Atomic Session IDs & Sequential Numbering (`models/TreatmentSession.js`)**:
   * Every new session atomically allocates a global `sessionId` (`DENT-SES-000001`) via `Counter` (`treatmentSessionId`) AND a per-treatment sequential integer `sessionNumber` (`1, 2, 3...`) via `Counter` (`treatmentSessionNumber_<treatment._id>`) inside the same MongoDB transaction.
   * Client-supplied `sessionId` and `sessionNumber` are rejected (`400`).
2. **Appointment Integration**:
   * `appointmentId` must reference an `Appointment` in `checked_in`, `in_progress`, or `completed` status belonging to the same patient and dentist, and linked as either `treatment.appointmentId` (initial) or `treatment.followUpAppointmentId`.
   * Strict 1:1 uniqueness index (`uniqueTreatmentSessionAppointment`) prevents multiple sessions per appointment (`409`).
3. **Treatment Procedure & Dental Chart Integration**:
   * `procedureIds[]` and `proceduresPerformed[].procedureId` must belong to `treatment.treatmentPlan` and not be `cancelled`.
   * `treatedTeeth[]` and `proceduresPerformed[].toothNumbers` validate against FDI (`11–48`, `51–85`) and, if a `DentalChart` exists for the patient, against its `dentitionType` (`permanent` or `primary`).
4. **Finalization, Signing, Explicit Procedure & Appointment Completion**:
   * Finalizing via `POST /api/treatment-sessions/:id/finalize` requires `version`, non-empty `sessionOutcome`, and clinical substance (`procedureIds`, `proceduresPerformed`, `clinicalFindings`, `observations`, `clinicalObservations`, or `clinicalNotes`).
   * Sets `status: 'completed'`, `signedBy`, `signedAt`, `finalizedBy`, and `finalizedAt`.
   * `completedProcedureIds[]` **explicitly** marks linked procedures on the parent `Treatment` as `completed` and recalculates `treatment.progressPercentage` and `estimatedCost`.
   * `completeAppointment: true` **explicitly** transitions the associated `checked_in` or `in_progress` `Appointment` to `completed` inside the same transaction.
5. **Immutable Amendments, Releases & `entered_in_error`**:
   * Post-finalization edits via `PATCH /:id` return `409`. Corrections require `POST /:id/amendments`, appending an immutable `AMD-XXXXXXXX` subdocument guarded by `post('init')`/`pre('save')` hooks, query hooks, and `bulkWrite` guards.
   * Only finalized `completed` sessions may be released to the patient (`POST /:id/release`). If a released session is later marked `entered_in_error` (with mandatory `reason`), patient reads return an invalidation notice (`invalidated: true`, `snapshot: null`, `patientReleaseSnapshots: []`).

---

## S1. Create Treatment Session
1. **API Name**: Create Treatment Session
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatment-sessions`
4. **Purpose**: Create a clinical visit session for an eligible treatment and linked appointment inside a MongoDB transaction.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Authenticated `Dentist` must match `treatment.dentistId` (and optional `dentistId` if supplied).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: None
10. **Query Parameters**: None
11. **Request Body Schema**: `treatmentId`, `appointmentId`, optional `patientId`, `dentistId`, `status` (`draft` | `in_progress`), `sessionTitle`, `sessionDate`, `chiefComplaint`, `procedureIds`, `treatedTeeth`, `proceduresPerformed`, `materialsUsed`, `clinicalNotes`, `privateClinicalNotes`, `observations`, `clinicalObservations`, `clinicalExamination`, `clinicalFindings`, `patientResponse`, `complications`, `durationMinutes`, `estimatedSessionCost`, `patientInstructions`, `sessionOutcome`, `followUpRequired`, `followUpDate`, `followUpReason`, `followUpInstructions`. Rejects 19 server-controlled keys (`sessionId`, `sessionNumber`, `signedBy`, `finalizedBy`, `amendments`, `patientReleaseSnapshots`, `version`, etc.).
12. **Required vs Optional Fields**: `treatmentId`, `appointmentId` required; clinical fields optional.
13. **Data Types & Validation Rules**: Unique `ObjectId` arrays (`procedureIds`), unique valid FDI (`treatedTeeth`), non-negative `durationMinutes`/`estimatedSessionCost`, follow-up consistency (`followUpDate` requires `followUpRequired: true` and `followUpDate >= sessionDate`; `followUpRequired: true` requires `followUpDate` or `followUpReason`).
14. **Example Request**:
```json
{
  "treatmentId": "65f1a2b3c4d5e6f7a8b9c100",
  "appointmentId": "65f1a2b3c4d5e6f7a8b9c003",
  "sessionTitle": "Visit 1 - Canal Preparation",
  "treatedTeeth": ["36"],
  "procedureIds": ["65f1a2b3c4d5e6f7a8b9c111"],
  "clinicalFindings": "Working length 21mm confirmed",
  "durationMinutes": 45,
  "estimatedSessionCost": 2500
}
```
15. **Example Successful Response (`201`)**:
```json
{
  "success": true,
  "message": "Treatment session created successfully.",
  "data": {
    "session": {
      "_id": "65f1a2b3c4d5e6f7a8b9e001",
      "sessionId": "DENT-SES-000001",
      "sessionNumber": 1,
      "status": "draft",
      "currency": "INR",
      "version": 0
    }
  }
}
```
16. **Actual HTTP Status Codes**: `201`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**:
    * `409`: `{ "success": false, "message": "A treatment session already exists for this appointment." }`
    * `409`: `{ "success": false, "message": "Cannot create a session for a treatment in 'completed' status." }`
18. **Business Rules**: Parent `Treatment.status` must be in `['draft', 'planned', 'in_progress']`; `Patient.isActive` must be `true`. Audits `session_created`.
19. **Security Restrictions**: `privateClinicalNotes` stripped from response and redacted from audit logs; server-controlled fields rejected `400`.
20. **Related Database Models**: `TreatmentSession`, `Treatment`, `Appointment`, `DentalChart`, `Patient`, `Dentist`, `TreatmentAuditLog`, `Counter`.

---

## S2. List Sessions by Treatment
1. **API Name**: Get Sessions by Treatment
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatment-sessions/treatment/:treatmentId`
4. **Purpose**: Retrieve paginated sessions for a treatment with role-based projection and patient release privacy.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`, `patient`
7. **Record-Level Authorization Requirements**: Dentist must be current `treatment.dentistId`; Patient must own `treatment.patientId` (`403` otherwise) and sees ONLY released sessions (`patientReleaseSnapshots.0` exists).
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `treatmentId` (`ObjectId` or `DENT-TRT-XXXXXX`)
10. **Query Parameters**: `page` (`>=1`), `limit` (`1–100`, default `20`), `status` (`draft`|`in_progress`|`completed`|`cancelled`|`entered_in_error`), `dateFrom`, `dateTo`, `sortBy` (`sessionNumber`|`sessionDate`|`createdAt`|`updatedAt`|`status`, default `sessionNumber`), `sortOrder` (`asc`|`desc`, default `asc`).
11. **Request Body**: None
12. **Required vs Optional Fields**: `treatmentId` required; query filters optional.
13. **Data Types & Validation Rules**: `treatmentIdentifierValidator` & `listSessionsQueryValidator`.
14. **Example Request**: `GET /api/treatment-sessions/treatment/DENT-TRT-000001?page=1&limit=20&sortOrder=asc`
15. **Example Successful Response (`200`)**:
```json
{
  "success": true,
  "message": "Treatment sessions retrieved successfully.",
  "data": {
    "sessions": [{ "_id": "...", "sessionId": "DENT-SES-000001", "sessionNumber": 1, "status": "completed" }],
    "results": [{ "_id": "...", "sessionId": "DENT-SES-000001", "sessionNumber": 1, "status": "completed" }],
    "pagination": { "currentPage": 1, "totalPages": 1, "totalSessions": 1, "limit": 20 },
    "total": 1,
    "page": 1,
    "limit": 20
  },
  "pagination": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`
17. **Error Response Examples**: `403`: `{ "success": false, "message": "Access denied: treatment is not part of your current clinical care." }`
18. **Business Rules**: Admin/Receptionist see operational fields only (no clinical notes/observations/findings); patients see released snapshots only (or `invalidated: true` on `entered_in_error`).
19. **Security Restrictions**: Excludes `privateClinicalNotes` at query projection level (`select('-privateClinicalNotes')`) and in `sanitizeSession`.
20. **Related Database Models**: `TreatmentSession`, `Treatment`, `Patient`, `Dentist`.

---

## S3. Get Single Treatment Session
1. **API Name**: Get Treatment Session by Identifier
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatment-sessions/:id`
4. **Purpose**: Retrieve a single session by `_id` or `DENT-SES-XXXXXX`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`, `patient`
7. **Record-Level Authorization Requirements**: Dentist must own parent treatment (`403` otherwise); Patient must own `sessionDoc.patientId` (`403` otherwise) and have `patientReleaseSnapshots.length > 0` (`404` unreleased); Admin/Receptionist receive non-clinical summary.
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-SES-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body**: None
12. **Required vs Optional Fields**: `id` required.
13. **Data Types & Validation Rules**: `sessionIdentifierValidator`.
14. **Example Request**: `GET /api/treatment-sessions/DENT-SES-000001`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment session retrieved successfully.", "data": { "session": { "sessionId": "DENT-SES-000001", "sessionNumber": 1, "status": "completed" } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`
17. **Error Response Examples**: `404`: `{ "success": false, "message": "Released treatment session not found." }`
18. **Business Rules**: Conceals unreleased sessions from owning patient with `404`.
19. **Security Restrictions**: Strips `privateClinicalNotes`; `entered_in_error` hides `snapshot` and `patientReleaseSnapshots` from patients.
20. **Related Database Models**: `TreatmentSession`, `Treatment`, `Patient`, `Dentist`.

---

## S4. Update Draft / In-Progress Session
1. **API Name**: Update Treatment Session
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatment-sessions/:id`
4. **Purpose**: Update mutable clinical or scheduling fields on a `draft` or `in_progress` session with optimistic concurrency.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Current treating dentist only; blocked (`409`) if `status` is `completed`, `cancelled`, or `entered_in_error`.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-SES-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body Schema**: `version` (required) + at least one mutable field from S1 (excluding immutable/reference/server-controlled keys `treatmentId`, `patientId`, `dentistId`, `appointmentId`, `status`, `sessionId`, `sessionNumber`, `signedBy`, `finalizedBy`, `amendments`, `patientReleaseSnapshots`, etc.).
12. **Required vs Optional Fields**: `version` required + >=1 mutable field.
13. **Data Types & Validation Rules**: Same clinical, FDI, procedure reference, follow-up, and numeric rules as S1.
14. **Example Request**: `{ "version": 0, "observations": "Patient tolerated anesthesia well", "durationMinutes": 50 }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment session updated successfully.", "data": { "session": { "durationMinutes": 50, "version": 1 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `409`: `{ "success": false, "message": "A completed session cannot be modified directly." }`
18. **Business Rules**: Redacts `privateClinicalNotes` values (`[redacted]` -> `[updated]`) in `TreatmentAuditLog` (`action: 'session_updated'`); increments `version += 1`.
19. **Security Restrictions**: Enforces post-finalization immutability (`409`).
20. **Related Database Models**: `TreatmentSession`, `Treatment`, `DentalChart`, `TreatmentAuditLog`.

---

## S5. Update Session Lifecycle Status
1. **API Name**: Update Treatment Session Status
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatment-sessions/:id/status`
4. **Purpose**: Transition session status (`draft -> in_progress`, `cancelled`, or `entered_in_error`).
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Current treating dentist only.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-SES-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, status, reason? }`
12. **Required vs Optional Fields**: `version`, `status` required; `reason` required for `cancelled` or `entered_in_error`.
13. **Data Types & Validation Rules**: Validator rejects `completed` (`status` must be in `['draft', 'in_progress', 'cancelled', 'entered_in_error']` -> `400`); service `canTransitionSession` also enforces `422` if `completed` is attempted directly. `reason` trimmed `1–500` chars when required.
14. **Example Request**: `{ "version": 1, "status": "in_progress" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment session status updated successfully.", "data": { "session": { "status": "in_progress", "version": 2 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`, `422`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "Validation failed", "errors": [{ "msg": "Invalid target status for status update" }] }`
18. **Business Rules**: Records `cancellationReason`/`cancelledBy`/`cancelledAt` on `cancelled`, or `enteredInErrorReason`/`enteredInErrorBy`/`enteredInErrorAt` on `entered_in_error`. Audits `session_status_changed`, `session_cancelled`, or `session_entered_in_error`.
19. **Security Restrictions**: Finalization bypass via status transition is blocked.
20. **Related Database Models**: `TreatmentSession`, `Treatment`, `TreatmentAuditLog`.

---

## S6. Finalize and Clinically Sign Session
1. **API Name**: Finalize Treatment Session
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatment-sessions/:id/finalize`
4. **Purpose**: Lock and sign a `draft` or `in_progress` session (`status -> 'completed'`), optionally completing specified treatment procedures and/or completing the associated appointment transactionally.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Current treating dentist only. Rejects `409` if already finalized (`completed` / `signedAt` / `finalizedAt`) or in non-editable status (`cancelled`, `entered_in_error`).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-SES-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body Schema**: `version` (required), optional clinical update fields (`sessionOutcome`, `observations`, `clinicalFindings`, etc.), `completedProcedureIds`, `procedureOutcomes` (map `{ [procedureId]: outcomeText }`), `completeAppointment` (`boolean`). Server-controlled signing/release fields rejected `400`.
12. **Required vs Optional Fields**: `version` required; `sessionOutcome` required either in request or already on the session; at least one form of clinical substance required.
13. **Data Types & Validation Rules**: `completedProcedureIds`: unique `ObjectId[]` belonging to `treatment.treatmentPlan` (not `cancelled` or already `completed`); if `sessionDoc.procedureIds.length > 0`, completed IDs must be linked to `sessionDoc.procedureIds`.
14. **Example Request**:
```json
{
  "version": 2,
  "sessionOutcome": "Canals obturated cleanly, temporary restoration placed",
  "completedProcedureIds": ["65f1a2b3c4d5e6f7a8b9c111"],
  "procedureOutcomes": { "65f1a2b3c4d5e6f7a8b9c111": "Completed without complication" },
  "completeAppointment": true
}
```
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment session finalized successfully.", "data": { "session": { "status": "completed", "signedBy": "...", "finalizedBy": "...", "version": 3 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`, `422`
17. **Error Response Examples**:
    * `409`: `{ "success": false, "message": "Treatment session has already been finalized." }`
    * `422` (`completeAppointment: true` on `completed` appointment): `{ "success": false, "message": "Associated appointment in 'completed' status cannot be completed during session finalization." }`
18. **Business Rules**: Runs inside MongoDB snapshot transaction; rolls back all procedure and session changes if appointment completion fails; recomputes parent `treatment.progressPercentage` and `estimatedCost`; audits `procedure_completed` and `session_finalized`.
19. **Security Restrictions**: Prevents duplicate/concurrent finalization (`409` on version mismatch or finalized check).
20. **Related Database Models**: `TreatmentSession`, `Treatment`, `Appointment`, `DentalChart`, `TreatmentAuditLog`.

---

## S7. Append Immutable Clinical Amendment
1. **API Name**: Add Clinical Amendment
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatment-sessions/:id/amendments`
4. **Purpose**: Append an addendum/correction to a finalized `completed` session without mutating the signed record or existing amendments.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Current treating dentist only; session must be finalized (`status === 'completed'` and signed/finalized -> `409` otherwise).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-SES-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, reason, clinicalInformation, correctedFields?, originalReferences? }` (service also accepts alias keys `amendmentReason`/`notes`). Server-controlled amendment metadata (`amendmentId`, `amendedBy`, `amendedByUserId`, `amendedAt`, `amendments`) rejected `400`.
12. **Required vs Optional Fields**: `version`, `reason`, `clinicalInformation` required.
13. **Data Types & Validation Rules**: `reason` `1–1000` chars trimmed; `clinicalInformation` `1–10000` chars trimmed.
14. **Example Request**: `{ "version": 3, "reason": "Post-op radiograph addendum", "clinicalInformation": "Apical seal confirmed on PA X-ray" }`
15. **Example Successful Response (`201`)**:
```json
{
  "success": true,
  "message": "Clinical amendment appended successfully.",
  "data": {
    "session": {
      "version": 4,
      "amendments": [
        { "amendmentId": "AMD-A1B2C3D4", "reason": "Post-op radiograph addendum", "clinicalInformation": "Apical seal confirmed on PA X-ray" }
      ]
    }
  }
}
```
16. **Actual HTTP Status Codes**: `201`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `409`: `{ "success": false, "message": "Clinical amendments may only be appended to finalized treatment sessions." }`
18. **Business Rules**: Generates `AMD-XXXXXXXX` ID; defaults `originalReferences` to `{ sessionVersion, signedAt, signedBy }`; audits `session_amended`. Existing entries in `amendments[]` are protected against modification/deletion by schema hooks.
19. **Security Restrictions**: Only treating dentist may append; admins and patients receive `403`.
20. **Related Database Models**: `TreatmentSession`, `Treatment`, `Dentist`, `TreatmentAuditLog`.

---

## S8. Release Treatment Session Snapshot to Patient
1. **API Name**: Release Treatment Session to Patient
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatment-sessions/:id/release`
4. **Purpose**: Publish an immutable patient-facing snapshot of a finalized session (including its amendments) excluding `privateClinicalNotes`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Current treating dentist only; session must be finalized (`status === 'completed'` and signed/finalized -> `409` otherwise).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-SES-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, releaseReason }`
12. **Required vs Optional Fields**: Both required.
13. **Data Types & Validation Rules**: `version >= 0`; `releaseReason` `1–500` chars trimmed.
14. **Example Request**: `{ "version": 4, "releaseReason": "Visit 1 finalized clinical summary shared" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Patient-facing treatment session released successfully.", "data": { "session": { "releasedToPatientAt": "2026-12-03T04:20:00.000Z", "version": 5 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `409`: `{ "success": false, "message": "Only finalized treatment sessions may be released to the patient." }`
18. **Business Rules**: Appends snapshot (`buildPatientSnapshot`) to `patientReleaseSnapshots[]`, increments `version += 1`, and writes `session_released` to `TreatmentAuditLog`. Historical snapshots are append-only (`post('init')`/`pre('save')` and query/`bulkWrite` guards).
19. **Security Restrictions**: Excludes `privateClinicalNotes` from snapshots; non-treating roles blocked (`403`).
20. **Related Database Models**: `TreatmentSession`, `Treatment`, `TreatmentAuditLog`.
