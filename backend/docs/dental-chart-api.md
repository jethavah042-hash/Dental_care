# Dental Chart API Reference (`/api/dental-charts`)

Complete documentation for all **9** Dental Chart (Odontogram) REST endpoints implemented in `backend/routes/dentalChartRoutes.js`, `backend/controllers/dentalChartController.js`, `backend/validators/dentalChartValidator.js`, `backend/services/dentalChartService.js`, and `backend/utils/toothNumbering.js`.

* **Base Path**: `http://localhost:5002/api/dental-charts`
* **Global Middleware**: `router.use(protect)` — valid `HS256` JWT Bearer token required on every route.
* **Cardinality**: Strictly **1 active `DentalChart` per `patientId`** (`unique: true`). Revision history is append-only in `DentalChartRevision`.

---

## Clinical Standards & Validation Domain

### 1. FDI Tooth Numbering (`52` Supported Identifiers)
Implemented in `backend/utils/toothNumbering.js`:

* **Permanent Dentition (`32` teeth)** — `dentitionType: 'permanent'` allows ONLY permanent teeth:
  * Upper Right (Q1): `'11'`, `'12'`, `'13'`, `'14'`, `'15'`, `'16'`, `'17'`, `'18'`
  * Upper Left (Q2): `'21'`, `'22'`, `'23'`, `'24'`, `'25'`, `'26'`, `'27'`, `'28'`
  * Lower Left (Q3): `'31'`, `'32'`, `'33'`, `'34'`, `'35'`, `'36'`, `'37'`, `'38'`
  * Lower Right (Q4): `'41'`, `'42'`, `'43'`, `'44'`, `'45'`, `'46'`, `'47'`, `'48'`
* **Primary Dentition (`20` teeth)** — `dentitionType: 'primary'` allows ONLY primary teeth:
  * Upper Right (Q5): `'51'`, `'52'`, `'53'`, `'54'`, `'55'`
  * Upper Left (Q6): `'61'`, `'62'`, `'63'`, `'64'`, `'65'`
  * Lower Left (Q7): `'71'`, `'72'`, `'73'`, `'74'`, `'75'`
  * Lower Right (Q8): `'81'`, `'82'`, `'83'`, `'84'`, `'85'`
* **`mixed` and `unknown` Dentition**: Allow any combination across all `52` FDI identifiers (`ALL_FDI_NUMBERS`), with duplicate tooth entries inside `teeth[]` rejected.

### 2. Tooth Presence Statuses & Clinical Conditions
* **`presenceStatus` enum (7)**: `'unknown'`, `'present'`, `'missing'`, `'unerupted'`, `'partially_erupted'`, `'extracted'`, `'implant'` (default `'unknown'`).
* **`conditions` enum (12)**: `'healthy'`, `'caries'`, `'filled'`, `'fractured'`, `'sensitive'`, `'root_canal_treated'`, `'crowned'`, `'impacted'`, `'mobile'`, `'discolored'`, `'calculus'`, `'other'`.
* **Clinical Consistency Rules (`validateConditions` & `validateContradictoryPresence`)**:
  * Duplicate conditions within the same array are rejected (`400`).
  * `'healthy'` cannot be combined with `'caries'`, `'fractured'`, `'sensitive'`, `'impacted'`, `'mobile'`, `'discolored'`, `'calculus'`, `'root_canal_treated'`, or `'crowned'`.
  * `'missing'` or `'extracted'` teeth cannot hold `'healthy'`, `'caries'`, `'filled'`, `'fractured'`, `'sensitive'`, `'root_canal_treated'`, `'crowned'`, or `'discolored'`.
  * `'implant'` teeth cannot have `'caries'`.

### 3. Tooth Surfaces & Anatomical Compatibility
* **Supported `surfaceCode` values (8)** and case-insensitive aliases normalized to uppercase single letters:
  * `'M'` (`mesial`), `'D'` (`distal`), `'B'` (`buccal`), `'L'` (`lingual`), `'P'` (`palatal`), `'O'` (`occlusal`), `'I'` (`incisal`), `'F'` (`facial`)
* **Anatomical Compatibility (`validateSurfaceCompatibility` / `dentalChartValidator.js`)**:
  * **`I` (Incisal)** is allowed **only** on anterior teeth (`11–13`, `21–23`, `31–33`, `41–43`, `51–53`, `61–63`, `71–73`, `81–83`); rejected on premolars/molars (`400`).
  * **`O` (Occlusal)** is allowed **only** on posterior permanent teeth (`14–18`, `24–28`, `34–38`, `44–48`); rejected on incisors, canines, and primary teeth in the current validator/service map (`400`).

### 4. Revisions, Optimistic Concurrency & Release Snapshots
* Every clinical mutation (`create`, `chart_update`, `tooth_update`, `surface_update`, `release`) runs inside a MongoDB snapshot transaction, increments `chart.version += 1` (after checking caller-supplied `version`), appends an immutable `DentalChartRevision` (`previousVersion`, `newVersion`, `changedToothNumbers`, `changeType`, `changeReason`), and writes a `TreatmentAuditLog` entry.
* Release snapshots exclude `privateClinicalNotes` (`select: false` and stripped via `sanitizeChartResponse` and `patientChartSnapshot`).

---

## C1. Create Dental Chart
1. **API Name**: Create Dental Chart
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/dental-charts`
4. **Purpose**: Initialize a patient's single odontogram record transactionally along with initial revision (`version: 0`) and audit log.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Authenticated active `Dentist` must have an active clinical relationship with `patientId` (an active `Treatment` in `draft`/`planned`/`in_progress`/`on_hold` OR an active `Appointment` in `checked_in`/`in_progress`).
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: None
10. **Query Parameters**: None
11. **Request Body Schema**: `patientId`, optional `dentitionType`, `teeth`, `generalFindings`, `clinicalObservations`, `privateClinicalNotes`, `changeReason`. Rejects server-controlled keys (`chartId`, `version`, `patientReleaseSnapshots`, `releasedToPatientAt`, `createdBy`, `updatedBy`).
12. **Required vs Optional Fields**: `patientId` required; all clinical fields optional.
13. **Data Types & Validation Rules**: `patientId` ObjectId; `dentitionType` in `['permanent', 'primary', 'mixed', 'unknown']`; `teeth[]` validated for FDI uniqueness, dentition compatibility, conditions, and surface anatomy; text fields max `10000` chars (`changeReason` `1–500`).
14. **Example Request**:
```json
{
  "patientId": "65f1a2b3c4d5e6f7a8b9c001",
  "dentitionType": "permanent",
  "teeth": [
    { "toothNumber": "36", "presenceStatus": "present", "conditions": ["caries"] }
  ],
  "generalFindings": "Occlusal carious lesion noted on 36",
  "changeReason": "Initial baseline examination"
}
```
15. **Example Successful Response (`201`)**:
```json
{
  "success": true,
  "message": "Dental chart created successfully.",
  "data": {
    "chart": {
      "_id": "65f1a2b3c4d5e6f7a8b9d001",
      "chartId": "DENT-CHT-000001",
      "patientId": "65f1a2b3c4d5e6f7a8b9c001",
      "dentitionType": "permanent",
      "teeth": [{ "toothNumber": "36", "presenceStatus": "present", "conditions": ["caries"], "surfaces": [] }],
      "version": 0
    }
  }
}
```
16. **Actual HTTP Status Codes**: `201`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**:
    * `409`: `{ "success": false, "message": "A dental chart already exists for this patient." }`
    * `403`: `{ "success": false, "message": "Access denied: no active clinical care relationship." }`
18. **Business Rules**: Generates sequential `DENT-CHT-XXXXXX`, records `DentalChartRevision` (`changeType: 'create'`, `previousVersion: 0`, `newVersion: 0`), and `TreatmentAuditLog` (`action: 'chart_created'`).
19. **Security Restrictions**: `privateClinicalNotes` excluded from response; non-dentists blocked (`403`); unrelated dentists blocked (`403`).
20. **Related Database Models**: `DentalChart`, `DentalChartRevision`, `TreatmentAuditLog`, `Patient`, `Dentist`, `Treatment`, `Appointment`, `Counter`.

---

## C2. Get My Dental Chart (Patient Portal)
1. **API Name**: Get My Dental Chart
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/dental-charts/my`
4. **Purpose**: Allow an authenticated patient to retrieve their own latest patient-released dental chart snapshot.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `patient` only.
7. **Record-Level Authorization Requirements**: Resolved strictly from authenticated `req.user._id` -> active `Patient` record.
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: None
10. **Query Parameters**: None
11. **Request Body**: None
12. **Required vs Optional Fields**: None
13. **Data Types & Validation Rules**: None
14. **Example Request**: `GET /api/dental-charts/my`
15. **Example Successful Response (`200`)**:
    * Unreleased: `{ "success": true, "message": "Dental chart retrieved successfully.", "data": { "released": false, "chart": null } }`
    * Released:
```json
{
  "success": true,
  "message": "Dental chart retrieved successfully.",
  "data": {
    "released": true,
    "chart": {
      "chartId": "DENT-CHT-000001",
      "dentitionType": "permanent",
      "teeth": [{ "toothNumber": "36", "presenceStatus": "present", "conditions": ["caries"] }],
      "generalFindings": "Occlusal carious lesion noted on 36"
    }
  }
}
```
16. **Actual HTTP Status Codes**: `200`, `401`, `403`, `404`
17. **Error Response Examples**: `403`: `{ "success": false, "message": "Access denied. This resource requires one of these roles: patient." }`
18. **Business Rules**: Never leaks unreleased findings, internal `releaseReason`, or `privateClinicalNotes`.
19. **Security Restrictions**: Clinicians/admin/receptionist cannot call `/my` (`403`).
20. **Related Database Models**: `DentalChart`, `Patient`.

---

## C3. Get Dental Chart by Patient
1. **API Name**: Get Patient Dental Chart
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/dental-charts/patient/:patientId`
4. **Purpose**: Retrieve a patient's dental chart with role-appropriate projection.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`, `patient`
7. **Record-Level Authorization Requirements**: Patient: own `patientId` (`403` cross-patient), released snapshot only (`{ released, chart }`); Dentist: active clinical relationship required (`403` otherwise); Admin/Receptionist: metadata projection (`_id`, `chartId`, `patientId`, `dentitionType`, `version`, `releasedToPatientAt`, `createdAt`, `updatedAt`).
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `patientId` (required `ObjectId`)
10. **Query Parameters**: None
11. **Request Body**: None
12. **Required vs Optional Fields**: `patientId` required.
13. **Data Types & Validation Rules**: `patientIdParamValidator`.
14. **Example Request**: `GET /api/dental-charts/patient/65f1a2b3c4d5e6f7a8b9c001`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Dental chart retrieved successfully.", "data": { "chart": { "chartId": "DENT-CHT-000001", "version": 0 } } }` (or `{ "data": { "released": true|false, "chart": ... } }` when role is `patient`).
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`
17. **Error Response Examples**: `403`: `{ "success": false, "message": "Access denied: no active clinical care relationship." }`
18. **Business Rules**: Prevents administrative roles from reading raw clinical tooth observations/notes while preserving metadata access.
19. **Security Restrictions**: Always excludes `privateClinicalNotes`.
20. **Related Database Models**: `DentalChart`, `Patient`, `Dentist`, `Treatment`, `Appointment`.

---

## C4. Update Dental Chart
1. **API Name**: Update Patient Dental Chart
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/dental-charts/patient/:patientId`
4. **Purpose**: Update dentition type, full teeth array, or chart-level findings with optimistic concurrency and immutable revision capture.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Active `Dentist` with active clinical care relationship to `patientId`.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `patientId` (`ObjectId`)
10. **Query Parameters**: None
11. **Request Body Schema**: `version` (required), optional `dentitionType`, `teeth`, `generalFindings`, `clinicalObservations`, `privateClinicalNotes`, `changeReason`. Rejects immutable fields (`patientId`, `chartId`, `patientReleaseSnapshots`, `releasedToPatientAt`, `createdBy`, `updatedBy`).
12. **Required vs Optional Fields**: `version` required.
13. **Data Types & Validation Rules**: Non-whitespace `changeReason` if provided (`1–500`), `updateDentalChartValidator` checks FDI teeth/surfaces/conditions.
14. **Example Request**: `{ "version": 0, "generalFindings": "Updated caries assessment", "changeReason": "Added molar findings" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Dental chart updated successfully.", "data": { "chart": { "chartId": "DENT-CHT-000001", "version": 1 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `409`: `{ "success": false, "message": "Dental chart has changed since it was loaded. Refresh and retry." }`
18. **Business Rules**: Appends `DentalChartRevision` (`changeType: 'chart_update'`) and `TreatmentAuditLog` (`action: 'chart_updated'`) transactionally; updates `lastExaminedBy`/`lastExaminedAt`.
19. **Security Restrictions**: Admin/Receptionist/Patient rejected (`403`); `privateClinicalNotes` stored securely (`select: false`) and omitted from response.
20. **Related Database Models**: `DentalChart`, `DentalChartRevision`, `TreatmentAuditLog`, `Dentist`.

---

## C5. Get Tooth Details
1. **API Name**: Get Single Tooth Details
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/dental-charts/patient/:patientId/teeth/:toothNumber`
4. **Purpose**: Retrieve clinical findings for a single FDI tooth on the patient's chart.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`, `patient`
7. **Record-Level Authorization Requirements**: Dentist: active relationship (returns full tooth subdocument); Admin/Receptionist: returns `{ toothNumber, presenceStatus }` only; Patient: own `patientId`, chart released, and tooth present in released snapshot (`404` if unreleased or absent).
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `patientId` (`ObjectId`), `toothNumber` (valid FDI string `11–48`, `51–85`)
10. **Query Parameters**: None
11. **Request Body**: None
12. **Required vs Optional Fields**: `patientId` and `toothNumber` required.
13. **Data Types & Validation Rules**: `toothParamValidator` validates `ObjectId` and `isValidFdiNumber`.
14. **Example Request**: `GET /api/dental-charts/patient/65f1a2b3c4d5e6f7a8b9c001/teeth/36`
15. **Example Successful Response (`200`)**:
```json
{
  "success": true,
  "message": "Tooth details retrieved successfully.",
  "data": {
    "tooth": {
      "toothNumber": "36",
      "presenceStatus": "present",
      "conditions": ["caries"],
      "surfaces": [{ "surfaceCode": "O", "conditions": ["caries"] }]
    }
  }
}
```
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "Validation failed", "errors": [{ "msg": "Invalid FDI toothNumber", "path": "toothNumber" }] }`
18. **Business Rules**: Rejects invalid FDI numbers such as `19`, `99`, or `0`.
19. **Security Restrictions**: Admin/Receptionist see only presence status; Patient cannot see unreleased tooth data (`404`).
20. **Related Database Models**: `DentalChart`, `Patient`, `Dentist`.

---

## C6. Update Tooth Findings
1. **API Name**: Update Tooth Findings
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/dental-charts/patient/:patientId/teeth/:toothNumber`
4. **Purpose**: Update presence, conditions, or observations on an existing tooth entry in `chart.teeth`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Responsible dentist with active relationship.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `patientId` (`ObjectId`), `toothNumber` (valid FDI)
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, presenceStatus?, conditions?, observations?, clinicalObservations?, changeReason? }`
12. **Required vs Optional Fields**: `version` required.
13. **Data Types & Validation Rules**: `presenceStatus` (7 enum values), `conditions` (12 enum values, validated against `healthy` & `missing`/`extracted`/`implant` rules).
14. **Example Request**: `{ "version": 1, "presenceStatus": "present", "conditions": ["caries", "sensitive"], "changeReason": "Thermal sensitivity test positive" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Tooth findings updated successfully.", "data": { "chart": { "...": "...", "version": 2 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "Missing or extracted teeth cannot have active tooth findings." }`
18. **Business Rules**: Tooth must already exist in `chart.teeth` (`404` if absent; add new teeth via C4 `PATCH /patient/:patientId`). Creates `tooth_update` revision and `tooth_updated` audit log.
19. **Security Restrictions**: Rejects unallowlisted keys via `allowed` field check.
20. **Related Database Models**: `DentalChart`, `DentalChartRevision`, `TreatmentAuditLog`, `Dentist`.

---

## C7. Update Tooth Surface Findings
1. **API Name**: Update Tooth Surface
2. **HTTP Method**: `PATCH`
3. **Complete Endpoint URL**: `/api/dental-charts/patient/:patientId/teeth/:toothNumber/surfaces/:surfaceCode`
4. **Purpose**: Upsert findings for a specific surface (`M, D, B, L, P, O, I, F`) on an existing tooth.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Responsible dentist with active relationship.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `patientId`, `toothNumber` (FDI), `surfaceCode` (`M, D, B, L, P, O, I, F` or alias e.g. `occlusal`)
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, conditions?, observations?, changeReason? }`
12. **Required vs Optional Fields**: `version` required.
13. **Data Types & Validation Rules**: Validates anatomical compatibility (`I` anterior only, `O` posterior permanent only), surface conditions, and consistency with `tooth.presenceStatus`.
14. **Example Request**: `{ "version": 2, "conditions": ["caries"], "observations": "Deep pit caries", "changeReason": "Surface mapped" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Tooth surface findings updated successfully.", "data": { "chart": { "...": "...", "version": 3 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "Incisal surface is incompatible with tooth 36." }`
18. **Business Rules**: Creates surface subdocument if not yet present or updates existing one in place; never duplicates `surfaceCode` on the same tooth. Appends `surface_update` revision & `tooth_surface_updated` audit log.
19. **Security Restrictions**: Anatomical checks execute in both validator and service layers.
20. **Related Database Models**: `DentalChart`, `DentalChartRevision`, `TreatmentAuditLog`, `Dentist`.

---

## C8. Get Dental Chart Revision History
1. **API Name**: Get Dental Chart History
2. **HTTP Method**: `GET`
3. **Complete Endpoint URL**: `/api/dental-charts/patient/:patientId/history`
4. **Purpose**: Retrieve paginated append-only `DentalChartRevision` history for clinical review.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `admin`, `receptionist`, `dentist`
7. **Record-Level Authorization Requirements**: Patients explicitly denied (`403`). Dentists require active clinical relationship and receive full paginated `revisions`. Admin and Receptionist receive `{ revisions: [], pagination: { page, limit, total: 0 }, restricted: true }` (metadata acknowledgment without clinical diffs).
8. **Request Headers**: `Authorization: Bearer <token>`
9. **Path Parameters**: `patientId` (`ObjectId`)
10. **Query Parameters**: `page` (`>=1`), `limit` (`1–100`), `sortOrder` (`asc` | `desc`, default `desc`).
11. **Request Body**: None
12. **Required vs Optional Fields**: `patientId` required.
13. **Data Types & Validation Rules**: `chartHistoryQueryValidator`.
14. **Example Request**: `GET /api/dental-charts/patient/65f1a2b3c4d5e6f7a8b9c001/history?page=1&limit=20&sortOrder=asc`
15. **Example Successful Response (`200`)**:
    * Dentist: `{ "success": true, "message": "Dental chart revision history retrieved successfully.", "data": { "revisions": [ ... ], "pagination": { "page": 1, "limit": 20, "total": 4, "totalPages": 1 } }, "pagination": { ... } }`
    * Admin/Receptionist: `{ "success": true, "data": { "revisions": [], "pagination": { "page": 1, "limit": 20, "total": 0 }, "restricted": true } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`
17. **Error Response Examples**: `403`: `{ "success": false, "message": "Patients cannot access internal dental chart revision history." }`
18. **Business Rules**: Sorted by `newVersion` and `changedAt`.
19. **Security Restrictions**: Protects raw revision diffs from patients (`403`) and non-clinical roles (`restricted: true`).
20. **Related Database Models**: `DentalChartRevision`, `DentalChart`, `Dentist`.

---

## C9. Release Dental Chart Snapshot to Patient
1. **API Name**: Release Dental Chart to Patient
2. **HTTP Method**: `POST`
3. **Complete Endpoint URL**: `/api/dental-charts/patient/:patientId/release`
4. **Purpose**: Publish an immutable patient-facing odontogram snapshot (`patientChartSnapshot`) excluding `privateClinicalNotes`.
5. **Authentication Requirements**: `protect`
6. **Allowed User Roles**: `dentist` only.
7. **Record-Level Authorization Requirements**: Responsible dentist with active relationship.
8. **Request Headers**: `Authorization: Bearer <token>`, `Content-Type: application/json`
9. **Path Parameters**: `patientId` (`ObjectId`)
10. **Query Parameters**: None
11. **Request Body Schema**: `{ version, releaseReason }`
12. **Required vs Optional Fields**: Both required.
13. **Data Types & Validation Rules**: `version >= 0`; `releaseReason` `1–500` chars trimmed.
14. **Example Request**: `{ "version": 3, "releaseReason": "Baseline odontogram shared with patient" }`
15. **Example Successful Response (`200`)**: `{ "success": true, "message": "Patient-facing dental chart released successfully.", "data": { "chart": { "releasedToPatientAt": "2026-12-03T04:10:00.000Z", "version": 4 } } }`
16. **Actual HTTP Status Codes**: `200`, `400`, `401`, `403`, `404`, `409`
17. **Error Response Examples**: `400`: `{ "success": false, "message": "Validation failed", "errors": [{ "msg": "releaseReason must be 1-500 characters" }] }`
18. **Business Rules**: Appends release object to `patientReleaseSnapshots`, increments `version`, creates `DentalChartRevision` (`changeType: 'release'`), and writes `chart_released` audit log.
19. **Security Restrictions**: Only treating dentist may publish chart snapshots; `privateClinicalNotes` never enters `patientChartSnapshot`.
20. **Related Database Models**: `DentalChart`, `DentalChartRevision`, `TreatmentAuditLog`, `Dentist`.
