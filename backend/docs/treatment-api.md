# Treatment Management API Reference (`/api/treatments`)

Complete documentation for all **19** Treatment Management REST endpoints implemented in `backend/routes/treatmentRoutes.js`, `backend/controllers/treatmentController.js`, `backend/validators/treatmentValidator.js`, and `backend/services/treatmentService.js`.

* **Base Path**: `http://localhost:5002/api/treatments`
* **Global Middleware**: `router.use(protect)` — valid `HS256` JWT Bearer token required on every route.
* **Identifier Convention**: `:id` accepts either a 24-character MongoDB `ObjectId` or a generated human-readable ID matching `^DENT-TRT-\d{6}$`.
* **Common Error Formats**:
  * **400 Validation Failed**: `{ "success": false, "message": "Validation failed", "errors": [{ "type": "field", "path": "...", "msg": "..." }] }`
  * **401 Unauthorized**: `{ "success": false, "message": "Access denied. No token provided. Please log in." }`
  * **403 Forbidden**: `{ "success": false, "message": "Access denied. This resource requires one of these roles: ..." }` or `{ "success": false, "message": "Access denied: treatment is not part of your current clinical care." }`
  * **404 Not Found**: `{ "success": false, "message": "Treatment not found." }` (or `"Released treatment information not found."` for patient access to unreleased records)
  * **409 Conflict**: `{ "success": false, "message": "Treatment has changed since it was loaded. Refresh and retry." }`
  * **422 Unprocessable Entity**: `{ "success": false, "message": "Invalid transition from '...' to '...'." }`

---

## T1. Create Treatment
1. **API Name**: Create Treatment
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatments`
4. **Purpose**: Create a new clinical treatment linked to an initial patient appointment inside a MongoDB transaction, capturing medical history and dental service snapshots.
5. **Authentication Requirements**: Valid JWT Bearer token (`protect`).
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Authenticated `Dentist` profile (`isActive: true`) must match `body.dentistId` AND match `appointment.dentistId`.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: None
10. **Query Parameters**: None
11. **Request Body Schema**: `patientId`, `dentistId`, `appointmentId`, optional `dentalServiceId`, `treatmentTitle`, `chiefComplaint`, optional `symptoms`, `clinicalExamination`, `affectedTeeth`, `treatmentPlan`, `priority`, `plannedStartDate`, `expectedCompletionDate`, `followUpDate`, `followUpReason`, `followUpInstructions`, `patientInstructions`, `clinicalNotes` (may pass clinical fields top-level or nested under `payload`). Server-controlled fields (`treatmentId`, `status`, `version`, `createdBy`, `updatedBy`, `patientReleaseSnapshots`, `releasedToPatientAt`, `progressPercentage`, `estimatedCost`) are rejected (`400`).
12. **Required vs Optional Fields**:
    * Required: `patientId`, `dentistId`, `appointmentId`, `treatmentTitle`, `chiefComplaint`
    * Optional: `dentalServiceId`, `symptoms`, `clinicalExamination`, `affectedTeeth`, `treatmentPlan`, `priority`, `plannedStartDate`, `expectedCompletionDate`, `followUpDate`, `followUpReason`, `followUpInstructions`, `patientInstructions`, `clinicalNotes`
13. **Data Types & Validation Rules**:
    * `patientId`, `dentistId`, `appointmentId`, `dentalServiceId`: valid MongoDB `ObjectId`
    * `treatmentTitle`: string, `1–150` chars (trimmed)
    * `chiefComplaint`: string, `1–2000` chars (trimmed)
    * `symptoms`: array of strings
    * `affectedTeeth`: array of unique valid FDI tooth strings (`11–48`, `51–85`)
    * `treatmentPlan`: array of procedure objects (`procedureName` non-empty string required, optional `dentalServiceId` ObjectId, `toothNumbers` unique valid FDI, `estimatedCost >= 0`, `estimatedDurationMinutes >= 0`, `isRequired` boolean)
    * `priority`: `routine` | `urgent` | `emergency` (default `routine`)
    * Dates: ISO 8601 (`plannedStartDate`, `expectedCompletionDate`, `followUpDate`)
14. **Example Request**:
```json
{
  "patientId": "65f1a2b3c4d5e6f7a8b9c001",
  "dentistId": "65f1a2b3c4d5e6f7a8b9c002",
  "appointmentId": "65f1a2b3c4d5e6f7a8b9c003",
  "dentalServiceId": "65f1a2b3c4d5e6f7a8b9c004",
  "treatmentTitle": "Root Canal Therapy Tooth 36",
  "chiefComplaint": "Severe throbbing pain in lower left first molar",
  "affectedTeeth": ["36"],
  "priority": "urgent",
  "clinicalNotes": "Internal endo prep observations",
  "treatmentPlan": [
    { "procedureName": "Access & cleaning", "toothNumbers": ["36"], "estimatedCost": 2500, "isRequired": true }
  ]
}
```
15. **Example Successful Response (`201`)**:
```json
{
  "success": true,
  "message": "Treatment created successfully.",
  "data": {
    "treatment": {
      "_id": "65f1a2b3c4d5e6f7a8b9c100",
      "treatmentId": "DENT-TRT-000001",
      "status": "draft",
      "estimatedCost": 2500,
      "currency": "INR",
      "progressPercentage": 0,
      "version": 0
    }
  }
}
```
16. **Actual HTTP Status Codes**: `201`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**:
    * `409`: `{ "success": false, "message": "A treatment already exists for this initial appointment." }`
    * `400`: `{ "success": false, "message": "Appointment must be checked in or in a clinical status before treatment creation." }`
18. **Business Rules**: Appointment must belong to same patient and dentist, and have status `checked_in`, `in_progress`, or `completed`. Enforces unique initial `appointmentId` index (`uniqueInitialAppointmentTreatment`). Generates sequential `DENT-TRT-XXXXXX` ID, stores `medicalHistorySnapshot`, calculates initial `estimatedCost` and `progressPercentage`, and writes `created` entry to `TreatmentAuditLog`.
19. **Security Restrictions**: Rejects server-controlled keys (`status`, `treatmentId`, `version`, etc.); assigns dentist strictly from authenticated `req.user`.
20. **Related Database Models**: `Treatment`, `Appointment`, `Patient`, `Dentist`, `DentalService`, `ServiceCategory`, `TreatmentAuditLog`, `Counter`.

---

## T2. List / Search Treatments
1. **API Name**: Get All Treatments
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatments`
4. **Purpose**: Retrieve paginated, filterable, sorted treatments scoped by caller role and record ownership.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`, `patient`
7. **Record-Level Authorization Requirements**: Dentist limited to own `dentistId`; Patient limited to own `patientId` AND `patientReleaseSnapshots.0` existing; Admin/Receptionist see all clinic treatments (projected).
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: None
10. **Query Parameters**: `page` (`>=1`, default `1`), `limit` (`1–100`, default `20`), `status`, `priority`, `patientId`, `dentistId`, `appointmentId`, `dentalServiceId`, `search` (matches `treatmentId` or `treatmentTitle` case-insensitively), `dateFrom`, `dateTo`, `sortBy` (`createdAt` | `updatedAt` | `treatmentId` | `status` | `priority` | `plannedStartDate`), `sortOrder` (`asc` | `desc`).
11. **Request Body**: None
12. **Required vs Optional Fields**: All query parameters optional.
13. **Data Types & Validation Rules**: `listTreatmentsQueryValidator` validates integers, enums, ObjectIds, and ISO 8601 dates.
14. **Example Request**: `GET /api/treatments?status=in_progress&page=1&limit=10&sortBy=createdAt&sortOrder=desc`
15. **Example Successful Response (`200`)**:
```json
{
  "success": true,
  "message": "Treatments retrieved successfully.",
  "data": {
    "treatments": [ { "_id": "...", "treatmentId": "DENT-TRT-000001", "status": "in_progress" } ],
    "results": [ { "_id": "...", "treatmentId": "DENT-TRT-000001", "status": "in_progress" } ],
    "pagination": { "currentPage": 1, "totalPages": 1, "totalTreatments": 1, "limit": 10 },
    "total": 1,
    "page": 1,
    "limit": 10
  },
  "pagination": { "page": 1, "limit": 10, "total": 1, "totalPages": 1 }
}
```
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`
17. **Error Response Examples**:
    * `400`: `{ "success": false, "message": "Validation failed", "errors": [{ "msg": "Invalid treatment status filter", "path": "status" }] }`
18. **Business Rules**: Populates `patientId` (`patientId`, `fullName`), `dentistId` (`dentistId`, `fullName`, `specialization`), and `appointmentId` (`appointmentId`, `appointmentDate`, `startTime`, `status`).
19. **Security Restrictions**: Escapes regex special chars in `search`; strips `clinicalNotes` for all roles; receptionist loses clinical arrays (`diagnoses`, `treatmentPlan`, `clinicalExamination`, `affectedTeeth`, `medicalHistorySnapshot`, `outcome`); patient receives released snapshots only.
20. **Related Database Models**: `Treatment`, `Patient`, `Dentist`, `Appointment`.

---

## T3. Get Treatment Statistics
1. **API Name**: Get Treatment Statistics
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatments/stats`
4. **Purpose**: Aggregate treatment counts per status and average `estimatedCost`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`
7. **Record-Level Authorization Requirements**: Dentist aggregates only their own `dentistId` treatments; Admin and Receptionist aggregate across clinic treatments.
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: None
10. **Query Parameters**: None
11. **Request Body**: None
12. **Required vs Optional Fields**: None
13. **Data Types & Validation Rules**: None
14. **Example Request**: `GET /api/treatments/stats`
15. **Example Successful Response (`200`)**:
```json
{
  "success": true,
  "message": "Treatment statistics retrieved successfully.",
  "data": {
    "stats": {
      "total": 12,
      "draft": 1,
      "planned": 3,
      "in_progress": 4,
      "on_hold": 0,
      "completed": 3,
      "cancelled": 1,
      "discontinued": 0,
      "averageEstimatedCost": 3250
    }
  }
}
```
16. **Actual HTTP Status Codes**: `200`, `401`, `403`
17. **Error Response Examples**:
    * `403`: `{ "success": false, "message": "Access denied. This resource requires one of these roles: admin, receptionist, dentist." }`
18. **Business Rules**: Returns zeroed stats object when no matching treatments exist.
19. **Security Restrictions**: Patients explicitly blocked (`403`).
20. **Related Database Models**: `Treatment`, `Dentist`.

---

## T4. Get My Treatments
1. **API Name**: Get My Treatments
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatments/my`
4. **Purpose**: Convenience endpoint returning the caller's scoped treatments (dentist's caseload or patient's released treatments).
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`, `patient`
7. **Record-Level Authorization Requirements**: Resolves `req.user._id` to `Dentist` or `Patient`; patient only receives treatments with at least one `patientReleaseSnapshots` entry.
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: None
10. **Query Parameters**: Same as `GET /api/treatments` (`listTreatmentsQueryValidator`)
11. **Request Body**: None
12. **Required vs Optional Fields**: Optional query filters only.
13. **Data Types & Validation Rules**: Same as T2.
14. **Example Request**: `GET /api/treatments/my?page=1&limit=20`
15. **Example Successful Response (`200`)**: Same envelope and fields as `GET /api/treatments`, with `message: "My treatments retrieved successfully."` (patients receive `_id`, `treatmentId`, and `patientReleaseSnapshots: [{ releasedAt, snapshot }]`).
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`
17. **Error Response Examples**: `401`: `{ "success": false, "message": "Access denied. No token provided. Please log in." }`
18. **Business Rules**: Delegates directly to `treatmentService.getAllTreatments(query, user)`.
19. **Security Restrictions**: Enforces strict patient snapshot-only projection (`sanitizeTreatment`).
20. **Related Database Models**: `Treatment`, `Patient`, `Dentist`.

---

## T5. Get Treatments by Patient
1. **API Name**: Get Treatments by Patient
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatments/patient/:patientId`
4. **Purpose**: List all authorized treatments for a specific patient.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`, `patient`
7. **Record-Level Authorization Requirements**: Patient may only query their own `patientId` (`403` cross-patient); Dentist must have at least one current `Treatment` matching `(patientId, dentist._id)` (`403` if unrelated or transferred away), and results are restricted to that dentist's treatments.
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `patientId` (required MongoDB `ObjectId`)
10. **Query Parameters**: Same as T2 (`listTreatmentsQueryValidator`)
11. **Request Body**: None
12. **Required vs Optional Fields**: `patientId` required in path.
13. **Data Types & Validation Rules**: `patientId` verified via `mongoose.Types.ObjectId.isValid`.
14. **Example Request**: `GET /api/treatments/patient/65f1a2b3c4d5e6f7a8b9c001?page=1`
15. **Example Successful Response (`200`)**: Same paginated shape as T2 with `message: "Patient treatments retrieved successfully."`.
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`
17. **Error Response Examples**:
    * `403`: `{ "success": false, "message": "Access denied: no current clinical care relationship." }`
18. **Business Rules**: Patients only see treatments for themselves that have been released.
19. **Security Restrictions**: Prevents cross-patient IDOR and cross-dentist snooping.
20. **Related Database Models**: `Treatment`, `Patient`, `Dentist`.

---

## T6. Get Treatments by Dentist
1. **API Name**: Get Treatments by Dentist
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatments/dentist/:dentistId`
4. **Purpose**: List treatments assigned to a specific dentist.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`
7. **Record-Level Authorization Requirements**: Dentist role can only query their own `dentistId` (`403` on another dentist's ID).
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `dentistId` (required MongoDB `ObjectId`)
10. **Query Parameters**: Same as T2 (`listTreatmentsQueryValidator`)
11. **Request Body**: None
12. **Required vs Optional Fields**: `dentistId` required in path.
13. **Data Types & Validation Rules**: `dentistId` must be a valid `ObjectId`.
14. **Example Request**: `GET /api/treatments/dentist/65f1a2b3c4d5e6f7a8b9c002?status=planned`
15. **Example Successful Response (`200`)**: Same paginated shape as T2 with `message: "Dentist treatments retrieved successfully."`.
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`
17. **Error Response Examples**:
    * `403`: `{ "success": false, "message": "Access denied." }` (dentist querying another dentist, or patient role)
18. **Business Rules**: Supports all T2 filters and sorting.
19. **Security Restrictions**: Receptionist still receives non-clinical sanitized view (`sanitizeTreatment`).
20. **Related Database Models**: `Treatment`, `Dentist`.

---

## T7. Get Single Treatment
1. **API Name**: Get Treatment by Identifier
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatments/:id`
4. **Purpose**: Retrieve a single treatment by `_id` or `treatmentId` (`DENT-TRT-XXXXXX`).
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`, `patient`
7. **Record-Level Authorization Requirements**: Dentist must be current `treatment.dentistId` (`403` if not or post-transfer); Patient must own `treatment.patientId` AND have `patientReleaseSnapshots.length > 0` (returns `404` if unreleased or owned by another patient).
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-TRT-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body**: None
12. **Required vs Optional Fields**: `id` required in path.
13. **Data Types & Validation Rules**: Matches `ObjectId` or `/^DENT-TRT-\d{6}$/i`.
14. **Example Request**: `GET /api/treatments/DENT-TRT-000001`
15. **Example Successful Response (`200`)**:
```json
{
  "success": true,
  "message": "Treatment retrieved successfully.",
  "data": {
    "treatment": {
      "_id": "65f1a2b3c4d5e6f7a8b9c100",
      "treatmentId": "DENT-TRT-000001",
      "status": "planned",
      "version": 1
    }
  }
}
```
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`
17. **Error Response Examples**:
    * `404` (unreleased to patient): `{ "success": false, "message": "Released treatment information not found." }`
18. **Business Rules**: Patient projection exposes only `_id`, `treatmentId`, and `patientReleaseSnapshots` (`[{ releasedAt, snapshot }]`).
19. **Security Restrictions**: Conceals existence of unreleased treatments from patients (`404`); strips `clinicalNotes`.
20. **Related Database Models**: `Treatment`, `Patient`, `Dentist`.

---

## T8. Update Treatment Metadata & Clinical Fields
1. **API Name**: Update Treatment
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatments/:id`
4. **Purpose**: Update editable treatment fields atomically with optimistic concurrency and audit logging.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist`
7. **Record-Level Authorization Requirements**: Current treating dentist only; treatment must NOT be terminal (`completed`, `cancelled`, `discontinued`).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-TRT-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body Schema**: `version` (required) plus allowlisted mutable fields: `treatmentTitle`, `chiefComplaint`, `symptoms`, `clinicalExamination`, `affectedTeeth`, `priority`, `plannedStartDate`, `actualStartDate`, `expectedCompletionDate`, `followUpDate`, `followUpReason`, `followUpInstructions`, `patientInstructions`, `clinicalNotes`. Rejects immutable keys (`treatmentId`, `patientId`, `dentistId`, `appointmentId`, `status`, `createdBy`, `updatedBy`, `patientReleaseSnapshots`).
12. **Required vs Optional Fields**: `version` required; clinical fields optional.
13. **Data Types & Validation Rules**: `version` integer `>= 0`; `affectedTeeth` unique valid FDI; `treatmentTitle`/`chiefComplaint` cannot be whitespace-empty.
14. **Example Request**:
```json
{
  "version": 0,
  "treatmentTitle": "Root Canal Therapy & Crown Tooth 36",
  "priority": "urgent",
  "patientInstructions": "Avoid chewing on left side"
}
```
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment updated successfully.", "data": { "treatment": { "...": "...", "version": 1 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `409`: `{ "success": false, "message": "Treatment has changed since it was loaded. Refresh and retry." }`
18. **Business Rules**: Increments `version += 1` inside transaction and appends `updated` `TreatmentAuditLog`.
19. **Security Restrictions**: Mass assignment blocked by validator and `pickAllowed`; `clinicalNotes` omitted in `sanitizeResponse` for non-dentist.
20. **Related Database Models**: `Treatment`, `TreatmentAuditLog`, `Dentist`.

---

## T9. Update Treatment Status
1. **API Name**: Update Treatment Status
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatments/:id/status`
4. **Purpose**: Explicitly transition a treatment's lifecycle status with transition-graph validation and audit logging.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist`
7. **Record-Level Authorization Requirements**: Current treating dentist only; treatment not already terminal.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-TRT-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, status, reason? }`
12. **Required vs Optional Fields**: `version` required, `status` required, `reason` required if `status` in `['cancelled', 'discontinued', 'on_hold']`.
13. **Data Types & Validation Rules**: `status` enum (`draft`, `planned`, `in_progress`, `on_hold`, `completed`, `cancelled`, `discontinued`), `reason` trimmed `1–500` chars when required.
14. **Example Request**: `{ "version": 1, "status": "planned" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment status updated successfully.", "data": { "treatment": { "status": "planned", "version": 2 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`, `422`
17. **Error Response Examples**:
    * `422`: `{ "success": false, "message": "Invalid transition from 'draft' to 'completed'. Allowed: planned, cancelled." }`
18. **Business Rules**: Sets `cancellationReason`, `discontinuationReason`, or `completedAt` based on target status; logs `status_changed` audit entry; increments `version`.
19. **Security Restrictions**: Terminal treatments cannot leave terminal state (`409`).
20. **Related Database Models**: `Treatment`, `TreatmentAuditLog`, `Dentist`.

---

## T10. Add Diagnosis
1. **API Name**: Add Diagnosis to Treatment
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatments/:id/diagnoses`
4. **Purpose**: Append a clinical diagnosis to `treatment.diagnoses`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist`
7. **Record-Level Authorization Requirements**: Current treating dentist only; treatment editable.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id`
10. **Query Parameters**: None
11. **Request Body Schema**: `version`, `diagnosisName` or `diagnosisTitle`, optional `diagnosisCode`, `codingSystem`, `description`/`diagnosisDescription`, `toothNumbers`/`affectedTeeth`, `severity`, `diagnosisType`, `clinicalFindings`.
12. **Required vs Optional Fields**: `version`, and (`diagnosisTitle` or `diagnosisName`) required.
13. **Data Types & Validation Rules**: Teeth unique valid FDI; `severity` (`mild` | `moderate` | `severe` | `unspecified`); `diagnosisType` (`provisional` | `confirmed` | `differential`).
14. **Example Request**:
```json
{
  "version": 2,
  "diagnosisName": "Irreversible Pulpitis",
  "diagnosisCode": "K04.0",
  "codingSystem": "ICD-10",
  "toothNumbers": ["36"],
  "severity": "severe",
  "diagnosisType": "confirmed"
}
```
15. **Example Successful Response (`201`)**: `{ "success": true, "message": "Diagnosis added successfully.", "data": { "treatment": { "diagnoses": [{ "diagnosisName": "Irreversible Pulpitis", "status": "active" }], "version": 3 } } }`
16. **Actual HTTP Status Codes**: `201`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "Validation failed", "errors": [{ "msg": "toothNumbers must contain unique valid FDI numbers" }] }`
18. **Business Rules**: Records `diagnosedBy: dentist._id`, `diagnosedAt`, `status: 'active'`, increments `version`, and creates `diagnosis_created` audit entry (`entityType: 'Diagnosis'`).
19. **Security Restrictions**: Rejects non-treating dentists (`403`) and terminal treatments (`409`).
20. **Related Database Models**: `Treatment`, `TreatmentAuditLog`, `Dentist`.

---

## T11. Update Diagnosis
1. **API Name**: Update Diagnosis
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatments/:id/diagnoses/:diagnosisId`
4. **Purpose**: Update an existing embedded diagnosis subdocument.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist`
7. **Record-Level Authorization Requirements**: Current treating dentist only; treatment editable.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id` (Treatment), `diagnosisId` (`ObjectId`)
10. **Query Parameters**: None
11. **Request Body Schema**: `version`, optional `diagnosisTitle`/`diagnosisName`, `diagnosisCode`, `codingSystem`, `diagnosisDescription`/`description`, `toothNumbers`/`affectedTeeth`, `severity`, `diagnosisType`, `clinicalFindings`, `status` (`active` | `resolved` | `revised` | `entered_in_error`), `revisionReason`.
12. **Required vs Optional Fields**: `version` required; diagnosis update fields optional.
13. **Data Types & Validation Rules**: `diagnosisId` valid `ObjectId`; FDI tooth validation; enum validation.
14. **Example Request**: `{ "version": 3, "status": "revised", "revisionReason": "Confirmed necrotic pulp on radiograph" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Diagnosis updated successfully.", "data": { "treatment": { "...": "...", "version": 4 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `404`: `{ "success": false, "message": "Diagnosis not found." }`
18. **Business Rules**: Increments `version` and records `diagnosis_updated` in `TreatmentAuditLog` with `previousValues`, `newValues`, and `reason: updates.revisionReason`.
19. **Security Restrictions**: Only `dentist` assigned to the treatment can revise diagnoses.
20. **Related Database Models**: `Treatment`, `TreatmentAuditLog`, `Dentist`.

---

## T12. Add Treatment Plan Procedure
1. **API Name**: Add Treatment Procedure
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatments/:id/procedures`
4. **Purpose**: Append a planned procedure to `treatment.treatmentPlan`, optionally linking a `DentalService` snapshot, and recalculate totals.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist`
7. **Record-Level Authorization Requirements**: Current treating dentist only; editable treatment; dentist must be in `dentalService.assignedDentists` if `dentalServiceId` is supplied.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id`
10. **Query Parameters**: None
11. **Request Body Schema**: `version`, `procedureName`, optional `dentalServiceId`, `toothNumbers`, `description`, `sequenceOrder`, `estimatedCost`, `estimatedDurationMinutes`, `priority`, `isRequired`, `plannedDate`.
12. **Required vs Optional Fields**: `version`, `procedureName` required.
13. **Data Types & Validation Rules**: `procedureName` `1–200` chars; `estimatedCost >= 0`; `estimatedDurationMinutes >= 0`; unique valid FDI `toothNumbers`.
14. **Example Request**: `{ "version": 4, "procedureName": "Zirconia Crown 36", "dentalServiceId": "65f1a2b3c4d5e6f7a8b9c004", "toothNumbers": ["36"], "isRequired": true }`
15. **Example Successful Response (`201`)**: `{ "success": true, "message": "Treatment procedure added successfully.", "data": { "treatment": { "estimatedCost": 8000, "version": 5 } } }`
16. **Actual HTTP Status Codes**: `201`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "Treatment dentist is not assigned to this dental service." }`
18. **Business Rules**: Defaults `estimatedCost`/`estimatedDurationMinutes` from `DentalService` when omitted; auto-recomputes `treatment.estimatedCost` & `progressPercentage`; logs `procedure_created`.
19. **Security Restrictions**: New procedures must start in `planned` status (`status` other than `planned` rejected `400`).
20. **Related Database Models**: `Treatment`, `DentalService`, `ServiceCategory`, `TreatmentAuditLog`.

---

## T13. Update Treatment Procedure
1. **API Name**: Update Treatment Procedure
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatments/:id/procedures/:procedureId`
4. **Purpose**: Modify details of an existing non-terminal procedure in `treatmentPlan`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist`
7. **Record-Level Authorization Requirements**: Current treating dentist only; treatment editable; procedure not `completed` or `cancelled` (`409`).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id`, `procedureId` (`ObjectId`)
10. **Query Parameters**: None
11. **Request Body Schema**: `version` + optional `procedureName`, `dentalServiceId`, `toothNumbers`, `description`, `sequenceOrder`, `estimatedCost`, `estimatedDurationMinutes`, `priority`, `isRequired`, `plannedDate`.
12. **Required vs Optional Fields**: `version` required.
13. **Data Types & Validation Rules**: `updateProcedureValidator` rules; refreshing `dentalServiceId` validates category active & dentist assignment and refreshes `serviceSnapshot`.
14. **Example Request**: `{ "version": 5, "estimatedCost": 7500, "description": "Updated shade selection A2" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment procedure updated successfully.", "data": { "treatment": { "...": "...", "version": 6 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `409`: `{ "success": false, "message": "A completed procedure cannot be overwritten." }`
18. **Business Rules**: Recalculates `estimatedCost` and `progressPercentage`; logs `procedure_updated`.
19. **Security Restrictions**: Cannot overwrite completed/cancelled procedures or mutate `status` via this endpoint.
20. **Related Database Models**: `Treatment`, `DentalService`, `ServiceCategory`, `TreatmentAuditLog`.

---

## T14. Update Treatment Procedure Status
1. **API Name**: Update Procedure Status
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatments/:id/procedures/:procedureId/status`
4. **Purpose**: Transition an individual procedure status and recalculate treatment progress & billable cost.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist`
7. **Record-Level Authorization Requirements**: Current treating dentist only; treatment editable.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id`, `procedureId` (`ObjectId`)
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, status, reason? }`
12. **Required vs Optional Fields**: `version`, `status` required; `reason` required for `deferred` or `cancelled`.
13. **Data Types & Validation Rules**: `status` in `['planned', 'in_progress', 'completed', 'deferred', 'cancelled']`; `reason` `1–500` chars when required.
14. **Example Request**: `{ "version": 6, "status": "completed" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Procedure status updated successfully.", "data": { "treatment": { "progressPercentage": 50, "version": 7 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`, `422`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "A reason is required when deferring or cancelling a procedure" }`
18. **Business Rules**: On `completed`, sets `completedAt` & `completedBy`; on `cancelled`, excludes from `estimatedCost` and required procedure denominator; recalculates `progressPercentage`; does NOT auto-complete parent `Treatment`.
19. **Security Restrictions**: Terminal procedure transitions rejected (`422`).
20. **Related Database Models**: `Treatment`, `TreatmentAuditLog`, `Dentist`.

---

## T15. Update Treatment Follow-Up Metadata
1. **API Name**: Update Follow-up Metadata
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatments/:id/follow-up`
4. **Purpose**: Update `followUpDate`, `followUpReason`, and `followUpInstructions` on an editable treatment.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist`
7. **Record-Level Authorization Requirements**: Current treating dentist only; treatment editable.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id`
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, followUpDate?, followUpReason?, followUpInstructions? }`
12. **Required vs Optional Fields**: `version` required; follow-up fields optional (`followUpReason` cannot be blank if supplied).
13. **Data Types & Validation Rules**: `followUpDate` ISO 8601; `followUpReason` `1–500` chars; `followUpInstructions` max `2000` chars.
14. **Example Request**: `{ "version": 7, "followUpDate": "2026-12-15T10:00:00.000Z", "followUpReason": "Crown trial fitting" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment follow-up updated successfully.", "data": { "treatment": { "followUpReason": "Crown trial fitting", "version": 8 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "followUpReason cannot be empty." }`
18. **Business Rules**: Audits `follow_up_updated` and increments `version`.
19. **Security Restrictions**: Rejects unallowlisted keys via `pickAllowed`.
20. **Related Database Models**: `Treatment`, `TreatmentAuditLog`.

---

## T16. Schedule Linked Follow-Up Appointment
1. **API Name**: Create Follow-up Appointment
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatments/:id/follow-up-appointments`
4. **Purpose**: Atomically book a `Follow-up` appointment in the same MongoDB transaction and link `treatment.followUpAppointmentId`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `dentist`
7. **Record-Level Authorization Requirements**: Treating dentist (current `dentistId`) OR `admin`; rejected if treatment is `cancelled` or `discontinued` (`409`).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id`
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, appointmentDate, startTime, reasonForVisit?, followUpReason?, followUpInstructions?, notes? }`
12. **Required vs Optional Fields**: `version`, `appointmentDate`, `startTime` required.
13. **Data Types & Validation Rules**: `appointmentDate` ISO `YYYY-MM-DD`; `startTime` `HH:mm` (`Asia/Kolkata`, must align to `APPOINTMENT_SLOT_MINUTES` and dentist `workingDays`/`workingHours`).
14. **Example Request**:
```json
{
  "version": 8,
  "appointmentDate": "2026-12-20",
  "startTime": "11:00",
  "followUpReason": "Final crown cementation",
  "followUpInstructions": "Bring temporary crown if loose"
}
```
15. **Example Successful Response (`201`)**:
```json
{
  "success": true,
  "message": "Follow-up appointment created successfully.",
  "data": {
    "treatment": { "_id": "...", "followUpAppointmentId": "65f1a2b3c4d5e6f7a8b9c200", "version": 9 },
    "appointment": { "_id": "65f1a2b3c4d5e6f7a8b9c200", "appointmentId": "DENT-APT-000010", "appointmentType": "Follow-up" }
  }
}
```
16. **Actual HTTP Status Codes**: `201`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `409` (slot conflict via `AppointmentSlotReservation`): `{ "success": false, "message": "This time slot is already booked for the dentist. Please choose another slot." }`
18. **Business Rules**: Runs `appointmentService.createAppointment` inside the treatment's transaction session so double-booking aborts the entire update. Sets `treatment.followUpAppointmentId` so future `TreatmentSession` visits can attach to this follow-up appointment. Audits `follow_up_appointment_created`.
19. **Security Restrictions**: Receptionist and patient blocked (`403`).
20. **Related Database Models**: `Treatment`, `Appointment`, `AppointmentSlotReservation`, `TreatmentAuditLog`, `Dentist`.

---

## T17. Transfer Treatment Responsibility
1. **API Name**: Transfer Treatment
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/treatments/:id/transfer`
4. **Purpose**: Administrative reassignment of an editable treatment to another active dentist, immediately revoking the previous dentist's clinical access.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin` only.
7. **Record-Level Authorization Requirements**: Treatment must not be terminal (`409`). Target `newDentistId` must be active (`isActive: true`) and assigned to the treatment's `dentalServiceId` (if the service is active).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id`
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, newDentistId, transferReason }`
12. **Required vs Optional Fields**: All three required.
13. **Data Types & Validation Rules**: `version >= 0`; `newDentistId` `ObjectId`; `transferReason` `1–500` chars.
14. **Example Request**: `{ "version": 9, "newDentistId": "65f1a2b3c4d5e6f7a8b9c099", "transferReason": "Prosthodontist specialist handover" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Treatment transferred successfully.", "data": { "treatment": { "dentistId": "65f1a2b3c4d5e6f7a8b9c099", "version": 10 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "Receiving dentist is not eligible for the linked dental service." }`
18. **Business Rules**: Logs `dentist_transferred` with previous and new `dentistId`. Previous dentist receives `403` on subsequent read/write calls.
19. **Security Restrictions**: Strictly `admin` only; dentists cannot transfer their own or others' cases.
20. **Related Database Models**: `Treatment`, `Dentist`, `DentalService`, `TreatmentAuditLog`.

---

## T18. Release Treatment Snapshot to Patient
1. **API Name**: Release Treatment to Patient
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/treatments/:id/release`
4. **Purpose**: Publish an immutable patient-facing clinical snapshot to `patientReleaseSnapshots`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Current treating dentist only; rejects `draft`, `cancelled`, or `discontinued` treatments (`409`).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `id`
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, releaseReason }`
12. **Required vs Optional Fields**: Both required.
13. **Data Types & Validation Rules**: `version >= 0`; `releaseReason` `1–500` chars trimmed.
14. **Example Request**: `{ "version": 10, "releaseReason": "Approved treatment plan shared with patient" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Patient-facing treatment information released successfully.", "data": { "treatment": { "releasedToPatientAt": "2026-12-03T04:00:00.000Z", "version": 11 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `409`: `{ "success": false, "message": "Treatment must be clinically approved before release." }`
18. **Business Rules**: Snapshot excludes `clinicalNotes`, `medicalHistorySnapshot`, `clinicalExamination`, and internal `releaseReason` from patient projection (`sanitizeTreatment`). Audits `patient_information_released`.
19. **Security Restrictions**: Admins and receptionists blocked (`403`).
20. **Related Database Models**: `Treatment`, `TreatmentAuditLog`, `Dentist`.

---

## T19. Get Treatment Audit History
1. **API Name**: Get Treatment Audit History
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/treatments/:id/audit-history`
4. **Purpose**: Retrieve chronological (newest-first) immutable audit log entries for a treatment.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `dentist`
7. **Record-Level Authorization Requirements**: Dentist must be current `treatment.dentistId` (`403` otherwise); Admin permitted on any treatment.
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `id` (`ObjectId` or `DENT-TRT-XXXXXX`)
10. **Query Parameters**: None
11. **Request Body**: None
12. **Required vs Optional Fields**: `id` required in path.
13. **Data Types & Validation Rules**: `treatmentIdParamValidator`.
14. **Example Request**: `GET /api/treatments/DENT-TRT-000001/audit-history`
15. **Example Successful Response (`200`)**:
```json
{
  "success": true,
  "message": "Treatment audit history retrieved successfully.",
  "data": {
    "auditHistory": [
      {
        "_id": "65f1a2b3c4d5e6f7a8b9c901",
        "entityType": "Treatment",
        "action": "patient_information_released",
        "performedAt": "2026-12-03T04:00:00.000Z"
      }
    ],
    "count": 1
  }
}
```
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`
17. **Error Response Examples**: `403`: `{ "success": false, "message": "Access denied to internal treatment audit history." }`
18. **Business Rules**: Reads `TreatmentAuditLog` sorted by `performedAt: -1`.
19. **Security Restrictions**: Receptionists and patients explicitly blocked (`403`).
20. **Related Database Models**: `Treatment`, `TreatmentAuditLog`, `Dentist`.
