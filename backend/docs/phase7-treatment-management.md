# Phase 7 – Clinical Treatment Management System

Complete architectural, authorization, clinical workflow, status transition, environment configuration, and React frontend integration documentation for **Phase 7** of the **Dental Care – Dental Clinic Management System** backend (`PORT=5002`, CommonJS, MVC + Service Layer, MongoDB Atlas + Mongoose).

---

## Documentation Index

| Document | Scope |
|---|---|
| [Treatment Management API Reference](./treatment-api.md) | Complete specification of all **19** `/api/treatments` endpoints |
| [Dental Chart API Reference](./dental-chart-api.md) | Complete specification of all **9** `/api/dental-charts` endpoints & 52-tooth FDI system |
| [Treatment Session API Reference](./treatment-session-api.md) | Complete specification of all **8** `/api/treatment-sessions` endpoints, finalization, amendments & releases |
| [Phase 7 Database Design](./phase7-database-design.md) | `Treatment`, `DentalChart`, `DentalChartRevision`, `TreatmentSession`, `TreatmentAuditLog`, and `Counter` schemas + Mermaid ER diagram |
| [Phase 7 Security Architecture](./phase7-security.md) | JWT `HS256`, RBAC/IDOR guards, sanitization, immutability hooks/`bulkWrite` guards, audit logging & known limitations |
| [Phase 7 Testing & Verification Report](./phase7-testing.md) | All 6 suites (`182` test groups), `175/175` requirements, `36/36` API endpoints, cleanup audits & `npm audit` results |

---

## 1. Architecture & Mounted Routers

Defined in `backend/app.js` and started via `backend/server.js`:

* **Framework**: Express `^4.19.2`, Mongoose `^8.4.1`, CommonJS modules
* **Mounted Phase 7 Routers**:
  * `/api/treatments` -> `backend/routes/treatmentRoutes.js` (**19 endpoints**)
  * `/api/dental-charts` -> `backend/routes/dentalChartRoutes.js` (**9 endpoints**)
  * `/api/treatment-sessions` -> `backend/routes/treatmentSessionRoutes.js` (**8 endpoints**)
* **Integrated Prior-Phase Modules**:
  * `/api/auth` (Phase 2 JWT authentication & user profiles)
  * `/api/patients` (Phase 3 Patient profiles)
  * `/api/dentists` (Phase 4 Dentist profiles & schedules)
  * `/api/appointments` (Phase 5 Atomic slot booking, `Asia/Kolkata` scheduling, UTC storage)
  * `/api/dental-services`, `/api/service-categories` (Phase 6 Service catalogue, pricing, currency `INR`, duration snapshots)
* **Standard Response Envelope**:
  * Success: `{ "success": true, "message": "...", "data": { ... }, "pagination"?: { ... } }`
  * Failure (`errorMiddleware.js` / validators): `{ "success": false, "message": "...", "errors"?: [ ... ] }`

---

## 2. Role-Based Access Control (RBAC) Matrix (All 36 Endpoints)

Route middleware (`protect` + `authorizeRoles(...)`) enforces role eligibility first; the service layer then enforces **record-level authorization** and **field-level projection** (`sanitizeTreatment`, `sanitizeChartResponse`/`administrativeChartResponse`/`patientChartResponse`, `sanitizeSession`). **An allowed route role does NOT grant unrestricted access to all records.**

### Summary of Record-Level Rules
* **Dentist**: Clinical mutations require an active `Dentist` profile (`isActive: true`) matching the record's responsible `dentistId` (for Treatments/Sessions) or having an active treatment (`draft`, `planned`, `in_progress`, `on_hold`) or active clinical appointment (`checked_in`, `in_progress`) with the `patientId` (for Dental Charts). After an admin **transfers** a treatment (`PATCH /api/treatments/:id/transfer`), the previous dentist loses clinical read/write access to that treatment and its sessions.
* **Patient**: Restricted strictly to their own active `Patient` profile (`userId === req.user._id`). Cannot access unreleased Treatments (`404`) or unreleased Treatment Sessions (`404`; hidden from `GET /my`, `GET /`, and `GET /treatment/:treatmentId`), administrative views, audit history (`403`), or chart revision history (`403`). Note: `GET /api/dental-charts/my` and `GET /api/dental-charts/patient/:patientId` (for the owning patient) return `200 { released: false, chart: null }` when no chart release snapshot exists yet. Only released snapshots (`patientReleaseSnapshots`) are exposed.
* **Receptionist**: Administrative scheduling/coordination projection only. Blocked (`403`) from all clinical writes, chart clinical data (`administrativeChartResponse` returns metadata only; chart history returns `restricted: true, revisions: []`), treatment diagnoses/plan/examination/outcome/affected teeth (`sanitizeTreatment`), session clinical notes/findings (`sanitizeSession`), `clinicalNotes`/`privateClinicalNotes`, and `GET /api/treatments/:id/audit-history` (`403`).
* **Admin**: Full oversight/management including treatment transfers (`PATCH /api/treatments/:id/transfer`), follow-up appointment scheduling, treatment audit history (`GET /api/treatments/:id/audit-history`), and read access; blocked (`403`) from clinical documentation writes (creating/updating treatments, diagnoses, procedures, dental charts, tooth/surface records, sessions, finalization, amendments, or patient releases). For dental charts, admins receive administrative metadata (`administrativeChartResponse`) and restricted history metadata (`restricted: true, revisions: []`) rather than full clinical tooth findings or revision diffs; `clinicalNotes` and `privateClinicalNotes` are stripped from all API responses for admin as well.

### Endpoint Permission Matrix

| # | Method & Path | Admin | Dentist | Receptionist | Patient | Record-Level & Projection Rules |
|---|---|---|---|---|---|---|
| T1 | `POST /api/treatments` | 403 | **201** | 403 | 403 | Authenticated `dentist._id` must equal `body.dentistId`; appointment must belong to same patient & dentist and be `checked_in`/`in_progress`/`completed`; 1 treatment per initial appointment |
| T2 | `GET /api/treatments` | **200** | **200** | **200** | **200** | Dentist: own `dentistId` only; Patient: own released treatments (`patientReleaseSnapshots.0` exists) snapshot-only; Receptionist: admin projection; Admin: full sans `clinicalNotes` |
| T3 | `GET /api/treatments/stats` | **200** | **200** | **200** | 403 | Aggregates filtered via `buildRoleFilter` (Dentist sees own treatments only; Admin/Receptionist clinic-wide) |
| T4 | `GET /api/treatments/my` | **200** | **200** | **200** | **200** | Same role filter and projection as `GET /api/treatments` scoped to `req.user` |
| T5 | `GET /api/treatments/patient/:patientId` | **200** | **200** | **200** | **200** | Patient: own `patientId` only (`403` cross-patient), released only; Dentist: must have treatment relationship with `patientId` (`403` otherwise) & filtered to own `dentistId` |
| T6 | `GET /api/treatments/dentist/:dentistId` | **200** | **200** | **200** | 403 | Dentist: own `dentistId` only (`403` cross-dentist); Admin/Receptionist: any dentist with respective role projection |
| T7 | `GET /api/treatments/:id` | **200** | **200** | **200** | **200/404** | `:id` accepts ObjectId or `DENT-TRT-XXXXXX`; Dentist: current `dentistId` only (`403`); Patient: own & released only (`404` otherwise) |
| T8 | `PATCH /api/treatments/:id` | 403 | **200** | 403 | 403 | Current treating dentist only; blocked if terminal (`completed`/`cancelled`/`discontinued` -> `409`); requires `version` |
| T9 | `PATCH /api/treatments/:id/status` | 403 | **200** | 403 | 403 | Current treating dentist only; validated transition graph; requires `version` & reason for `on_hold`/`cancelled`/`discontinued` |
| T10 | `POST /api/treatments/:id/diagnoses` | 403 | **201** | 403 | 403 | Current treating dentist only; editable treatment; requires `version`; FDI validation |
| T11 | `PATCH /api/treatments/:id/diagnoses/:diagnosisId` | 403 | **200** | 403 | 403 | Current treating dentist only; editable treatment; requires `version` |
| T12 | `POST /api/treatments/:id/procedures` | 403 | **201** | 403 | 403 | Current treating dentist only; editable treatment; validates service assignment & FDI teeth; requires `version` |
| T13 | `PATCH /api/treatments/:id/procedures/:procedureId` | 403 | **200** | 403 | 403 | Current treating dentist only; procedure not `completed`/`cancelled` (`409`); requires `version` |
| T14 | `PATCH /api/treatments/:id/procedures/:procedureId/status` | 403 | **200** | 403 | 403 | Current treating dentist only; requires `version` & reason for `deferred`/`cancelled`; recalculates `progressPercentage` & `estimatedCost` |
| T15 | `PATCH /api/treatments/:id/follow-up` | 403 | **200** | 403 | 403 | Current treating dentist only; editable treatment; requires `version` |
| T16 | `POST /api/treatments/:id/follow-up-appointments` | **201** | **201** | 403 | 403 | Treating dentist or Admin; treatment not `cancelled`/`discontinued`; creates slot-locked Follow-up Appointment transactionally; requires `version` |
| T17 | `PATCH /api/treatments/:id/transfer` | **200** | 403 | 403 | 403 | Admin only; editable treatment; active target dentist (eligible for linked service if active); revokes previous dentist access; requires `version` |
| T18 | `POST /api/treatments/:id/release` | 403 | **200** | 403 | 403 | Treating dentist only; rejects `draft`/`cancelled`/`discontinued` (`409`); appends immutable snapshot; excludes `clinicalNotes`; requires `version` |
| T19 | `GET /api/treatments/:id/audit-history` | **200** | **200** | 403 | 403 | Treating dentist or Admin only; ordered newest first |
| C1 | `POST /api/dental-charts` | 403 | **201** | 403 | 403 | Dentist with active clinical relationship to `patientId`; max 1 chart per patient (`409` duplicate); excludes `privateClinicalNotes` in response |
| C2 | `GET /api/dental-charts/my` | 403 | 403 | 403 | **200** | Patient only; returns `{ released: false, chart: null }` until released, else latest release snapshot (`privateClinicalNotes` excluded) |
| C3 | `GET /api/dental-charts/patient/:patientId` | **200** | **200** | **200** | **200** | Patient: own `patientId` released-only (`403` other patient); Dentist: active relationship (`403` otherwise); Admin/Receptionist: metadata only (`administrativeChartResponse`) |
| C4 | `PATCH /api/dental-charts/patient/:patientId` | 403 | **200** | 403 | 403 | Responsible dentist with active relationship; requires `version`; creates `DentalChartRevision` & audit log |
| C5 | `GET /api/dental-charts/patient/:patientId/teeth/:toothNumber` | **200** | **200** | **200** | **200/404** | Dentist: active relationship (full tooth object); Admin/Receptionist: `{ toothNumber, presenceStatus }` only; Patient: own & released only |
| C6 | `PATCH /api/dental-charts/patient/:patientId/teeth/:toothNumber` | 403 | **200** | 403 | 403 | Responsible dentist with active relationship; tooth must exist in `chart.teeth`; requires `version` |
| C7 | `PATCH /api/dental-charts/patient/:patientId/teeth/:toothNumber/surfaces/:surfaceCode` | 403 | **200** | 403 | 403 | Responsible dentist with active relationship; validates FDI compatibility (`I`/`O`); requires `version` |
| C8 | `GET /api/dental-charts/patient/:patientId/history` | **200*** | **200** | **200*** | 403 | Patient blocked (`403`); Dentist (active relationship) gets full `revisions`; Admin/Receptionist receive `{ revisions: [], pagination, restricted: true }` |
| C9 | `POST /api/dental-charts/patient/:patientId/release` | 403 | **200** | 403 | 403 | Responsible dentist with active relationship; requires `version` & `releaseReason`; creates `patientReleaseSnapshots` entry without `privateClinicalNotes` |
| S1 | `POST /api/treatment-sessions` | 403 | **201** | 403 | 403 | Treating dentist only; treatment in `draft`/`planned`/`in_progress`; appointment initial or `followUpAppointmentId` in `checked_in`/`in_progress`/`completed`; 1 session per appointment (`409`) |
| S2 | `GET /api/treatment-sessions/treatment/:treatmentId` | **200** | **200** | **200** | **200** | Dentist: treating dentist only; Patient: own treatment (`403` other) & released sessions only (`entered_in_error` returns invalidated notice); Admin/Receptionist: operational summary only |
| S3 | `GET /api/treatment-sessions/:id` | **200** | **200** | **200** | **200/404** | `:id` accepts ObjectId or `DENT-SES-XXXXXX`; Dentist: treating dentist only (`403`); Patient: own & released (`404` unreleased); Admin/Receptionist: summary only |
| S4 | `PATCH /api/treatment-sessions/:id` | 403 | **200** | 403 | 403 | Treating dentist only; `draft` or `in_progress` sessions only (`409` if finalized/cancelled/entered_in_error); requires `version` |
| S5 | `PATCH /api/treatment-sessions/:id/status` | 403 | **200** | 403 | 403 | Treating dentist only; direct transition to `completed` blocked (`400`/`422`); requires `version` & reason for `cancelled`/`entered_in_error` |
| S6 | `POST /api/treatment-sessions/:id/finalize` | 403 | **200** | 403 | 403 | Treating dentist only; `draft`/`in_progress` only (`409` already finalized); requires `version`, `sessionOutcome`, and clinical substance; explicitly completes `completedProcedureIds` & optional `completeAppointment` |
| S7 | `POST /api/treatment-sessions/:id/amendments` | 403 | **201** | 403 | 403 | Treating dentist only; finalized `completed` sessions only (`409` otherwise); appends immutable `AMD-XXXXXXXX` amendment; requires `version` |
| S8 | `POST /api/treatment-sessions/:id/release` | 403 | **200** | 403 | 403 | Treating dentist only; finalized `completed` sessions only (`409` otherwise); requires `version` & `releaseReason`; strips `privateClinicalNotes` |

*Note on response sanitization*: `clinicalNotes` (Treatment) and `privateClinicalNotes` (`select: false` on DentalChart and TreatmentSession) are explicitly stripped from HTTP controller/service responses (`sanitizeResponse`, `sanitizeChartResponse`, `sanitizeSessionResponse`). In `GET /api/treatments/patient/:patientId`, `GET /api/treatments/:id`, `GET /api/treatment-sessions/:id`, `clinicalNotes` is also excluded for dentists by `sanitizeTreatment`/`sanitizeSession` rules (while dentists can view treatment `clinicalNotes` only when directly stored or omitted per `sanitizeTreatment` — specifically `treatmentService.sanitizeTreatment` deletes `clinicalNotes` for all callers in `getAllTreatments` / `getTreatmentById`, and `treatmentController.sanitizeResponse` strips `clinicalNotes` unless `role === 'dentist'`; on `DentalChart` and `TreatmentSession`, `privateClinicalNotes` is always deleted from API responses).

---

## 3. Clinical Workflow

The backend enforces an **explicit clinical state model** inside MongoDB transactions. Nothing silently marks treatments, dental charts, or appointments completed without explicit practitioner action.

```mermaid
flowchart TD
    A["1. Patient Registration & Dentist Assignment"] --> B["2. Initial Appointment Booking (Consultation, UTC stored / Asia/Kolkata slots)"]
    B --> C["3. Check-in / In-Progress Appointment (checked_in / in_progress)"]
    C --> D["4. Treatment Creation (POST /api/treatments -> status: draft)"]
    D --> E["5. Diagnoses & Treatment Plan Procedures (POST diagnoses / procedures)"]
    E --> F["6. Dental Chart Creation & Tooth/Surface Mapping (POST /api/dental-charts & PATCH teeth/surfaces)"]
    F --> G["7. Treatment Plan Approved (PATCH /api/treatments/:id/status -> planned / in_progress)"]
    G --> H["8. Treatment Session 1 (POST /api/treatment-sessions -> auto sessionNumber=1)"]
    H --> I["9. Finalize Session 1 (POST /api/treatment-sessions/:id/finalize -> explicit completedProcedureIds & optional completeAppointment)"]
    I --> J["10. Schedule Follow-up Appointment (POST /api/treatments/:id/follow-up-appointments)"]
    J --> K["11. Additional Treatment Session N (POST /api/treatment-sessions -> auto sessionNumber=2+)"]
    K --> L{"Need Post-Finalize Correction?"}
    L -- Yes --> M["12. Append Immutable Amendment (POST /api/treatment-sessions/:id/amendments)"]
    L -- No --> N["13. Release Records to Patient (POST release on Treatment, Chart & Session)"]
    M --> N
    N --> O["14. Patient Portal Access (GET /my, /patient/:id -> released snapshots only)"]
```

### Explicit vs. Automatic Operations

| Operation | Behavior in Codebase | Notes |
|---|---|---|
| ID & Sequence Generation | **Automatic** (`DENT-TRT-XXXXXX`, `DENT-CHT-XXXXXX`, `DENT-SES-XXXXXX`, per-treatment `sessionNumber`) | Allocated transactionally via `Counter` (`pre('validate')` hooks) |
| Service & Medical Snapshots | **Automatic on creation/addition** | Copies `DentalService` pricing/category/duration and `Patient` allergies/conditions/medications at creation time |
| `estimatedCost` & `progressPercentage` | **Automatic recalculation on plan/procedure mutations** | Excludes `cancelled` procedures; computes `%` of completed required procedures (`isRequired !== false`) |
| `DentalChartRevision` & `TreatmentAuditLog` | **Automatic on mutations** | Created inside the same MongoDB transaction as the parent write |
| Treatment Status -> `completed` | **Explicit only** | Completing all procedures updates `progressPercentage = 100` but does **not** automatically mark the `Treatment` as `completed`; dentist must call `PATCH /api/treatments/:id/status` |
| Dental Chart Tooth/Surface Updates | **Explicit only** | Creating or finalizing a `TreatmentSession` validates `treatedTeeth` against `DentalChart.dentitionType` if a chart exists, but does **not** auto-mutate teeth or surfaces |
| Appointment Status -> `completed` | **Explicit opt-in** | Finalizing a session completes its linked appointment **only** when `completeAppointment: true` is passed AND the appointment is `checked_in` or `in_progress` |
| Patient Record Visibility | **Explicit release required** | Patients receive `404` on unreleased Treatments/Sessions and `{ released: false, chart: null }` on unreleased Charts until the treating dentist executes `POST .../release` |

---

## 4. Status Transitions

Defined in `backend/utils/treatmentStatusTransitions.js` and `backend/services/appointmentService.js`. Unsupported transitions return **HTTP 422**. Missing mandatory reasons return **HTTP 400**.

### Treatment Status (`Treatment.status`)
* **Allowed values**: `draft`, `planned`, `in_progress`, `on_hold`, `completed`, `cancelled`, `discontinued`
* **Terminal statuses**: `completed`, `cancelled`, `discontinued` (all clinical writes rejected with **409**)
* **Reason required (`reason`)**: `on_hold`, `cancelled`, `discontinued`

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> planned
    draft --> cancelled: reason required
    planned --> in_progress
    planned --> on_hold: reason required
    planned --> cancelled: reason required
    in_progress --> completed
    in_progress --> on_hold: reason required
    in_progress --> cancelled: reason required
    on_hold --> in_progress
    on_hold --> cancelled: reason required
    on_hold --> discontinued: reason required
    completed --> [*]
    cancelled --> [*]
    discontinued --> [*]
```

### Treatment Procedure Status (`Treatment.treatmentPlan[].status`)
* **Allowed values**: `planned`, `in_progress`, `completed`, `deferred`, `cancelled`
* **Terminal statuses**: `completed`, `cancelled` (cannot update procedure content afterward -> **409**)
* **Reason required (`reason`)**: `deferred`, `cancelled`

```mermaid
stateDiagram-v2
    [*] --> planned
    planned --> in_progress
    planned --> deferred: reason required
    planned --> cancelled: reason required
    in_progress --> completed
    in_progress --> deferred: reason required
    in_progress --> cancelled: reason required
    deferred --> planned
    deferred --> in_progress
    deferred --> cancelled: reason required
    completed --> [*]
    cancelled --> [*]
```

### Treatment Session Status (`TreatmentSession.status`)
* **Allowed values**: `draft`, `in_progress`, `completed`, `cancelled`, `entered_in_error`
* **Critical rule**: `PATCH /api/treatment-sessions/:id/status` **cannot** transition to `completed` (HTTP **400** validator / **422** service). A session reaches `completed` **only** via `POST /api/treatment-sessions/:id/finalize`, which records `signedBy`, `signedAt`, `finalizedBy`, and `finalizedAt`.
* **Terminal statuses (in transition map)**: `cancelled`, `entered_in_error`. `completed` sessions cannot be edited (`PATCH /api/treatment-sessions/:id` -> **409**), can accept immutable clinical amendments (`POST .../amendments`) and releases (`POST .../release`), and can be marked `entered_in_error` (with mandatory `reason`). Once `entered_in_error`, patient queries return an invalidation notice with `snapshot: null`.
* **Reason required (`reason`)**: `cancelled`, `entered_in_error`

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> in_progress: status endpoint
    draft --> cancelled: status endpoint (reason required)
    draft --> entered_in_error: status endpoint (reason required)
    draft --> completed: finalize endpoint ONLY
    in_progress --> cancelled: status endpoint (reason required)
    in_progress --> entered_in_error: status endpoint (reason required)
    in_progress --> completed: finalize endpoint ONLY
    completed --> entered_in_error: status endpoint (reason required)
    cancelled --> [*]
    entered_in_error --> [*]
```

### Appointment Status (`Appointment.status`)
* **Allowed values**: `pending`, `confirmed`, `checked_in`, `in_progress`, `completed`, `cancelled`, `no_show`
* **Terminal statuses**: `completed`, `cancelled`, `no_show`
* **Clinical eligibility for Treatment / Session creation**: `checked_in`, `in_progress`, or `completed` (to complete an appointment during session finalization via `completeAppointment: true`, the appointment must be `checked_in` or `in_progress`).

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> confirmed
    pending --> cancelled
    confirmed --> checked_in
    confirmed --> cancelled
    confirmed --> no_show
    checked_in --> in_progress
    in_progress --> completed
    completed --> [*]
    cancelled --> [*]
    no_show --> [*]
```

---

## 5. Environment Configuration

All variables read by `backend/` code (`config/db.js`, `server.js`, `app.js`, `utils/generateToken.js`, `middleware/authMiddleware.js`, `services/appointmentService.js`, `services/dentistService.js`):

| Variable | Default | Required | Purpose & Behavior |
|---|---|---|---|
| `PORT` | `5000` (`.env.example`: `5002`) | No | HTTP listen port (`backend/server.js`) |
| `NODE_ENV` | `development` | Recommended | `development`, `test`, or `production`; selects `MONGODB_URI` vs `MONGODB_URI_TEST`, controls rate limits (`5000` in `test`, `100`/`20` otherwise), enforces strict `JWT_SECRET` check and redacts `500` stacks in `production` |
| `MONGODB_URI` | — | Yes (non-test) | MongoDB Atlas SRV URI for development/production (`dental_care`) |
| `MONGODB_URI_TEST` | — | Yes (`NODE_ENV=test`) | Isolated test database URI targeting **`dental_care_test`** (`config/db.js` exits `1` if `conn.connection.name !== 'dental_care_test'` under `NODE_ENV=test`) |
| `JWT_SECRET` | — | **Yes** | `HS256` signing/verification key; in `production`, `server.js`, `generateToken.js`, and `authMiddleware.js` reject secrets `< 32` characters or matching `/change_this/i` |
| `JWT_EXPIRES_IN` | `7d` | No | Token lifetime passed to `jwt.sign` |
| `CLIENT_URL` | `http://localhost:5173` | No | Allowed CORS origin with `credentials: true` |
| `TRUST_PROXY` | `false` (empty/unset) | No | Validated by `resolveTrustProxy`: `false`/`0`, `loopback`, `linklocal`, `uniquelocal`, or integer hops `1`–`5`; invalid values throw on startup |
| `APPOINTMENT_SLOT_MINUTES` | `30` | No | Positive integer slot step for appointment booking and follow-ups |
| `DEFAULT_PAGE` | `1` | No | Default pagination page in `dentistService.js` (Phase 7 defaults to `page=1`) |
| `DEFAULT_LIMIT` | `10` | No | Default pagination limit in `dentistService.js` (Phase 7 services default to `limit=20`, max `100`) |

### MongoDB Atlas & Timezone Notes
* **DNS SRV Resolution (`backend/config/dns.js` & `config/db.js`)**: Sets public DNS resolvers (`8.8.8.8`, `8.8.4.4`, `1.1.1.1`) early so `mongodb+srv://` lookups succeed reliably, with fallback handling for transient `querySrv` errors.
* **Atlas IP Access List & Transactions**: Atlas cluster Network Access must allow the server/test runner's outbound public IP. MongoDB replica set / Atlas cluster transactions (`readConcern: 'snapshot'`, `writeConcern: 'majority'`) are required for treatments, charts, sessions, and follow-up appointment creation.
* **UTC Storage & `Asia/Kolkata` Clinic Scheduling**: Dates (`createdAt`, `sessionDate`, `finalizedAt`, `appointment.startTime`, `endTime`) are stored in MongoDB as UTC `Date` values, while `appointmentService.js` computes slot availability and working hours in `Asia/Kolkata` (`moment-timezone`) before converting slot boundaries to UTC.

---

## 6. React Frontend Integration Guide

1. **Base URL & Headers**:
   * Base URL: `http://localhost:5002/api` (configured via `VITE_API_URL` or Axios `baseURL`, allowed by `CLIENT_URL`).
   * Include `Content-Type: application/json` and `Authorization: Bearer <jwt_token>` on all protected requests.
2. **Role-Gated Navigation**:
   * Inspect authenticated user role (`GET /api/auth/me`) to render role-appropriate screens:
     * **Dentist Portal**: Create/edit treatments, diagnoses, procedures, dental charts, teeth/surfaces, sessions, finalize/amend/release records, and schedule follow-up appointments.
     * **Admin Dashboard**: View treatment stats (`GET /api/treatments/stats`), transfer treatment ownership (`PATCH /api/treatments/:id/transfer`), view treatment audit history (`GET /api/treatments/:id/audit-history`), schedule follow-ups, and inspect administrative chart/session metadata (`restricted: true` for clinical details).
     * **Receptionist Desk**: View treatment/session scheduling summaries and administrative chart metadata (`toothNumber` + `presenceStatus` only).
     * **Patient Portal**: Call `GET /api/treatments/my`, `GET /api/dental-charts/my`, and `GET /api/treatment-sessions/treatment/:treatmentId`. Handle `{ released: false, chart: null }` cleanly for unreleased charts, `404` on direct unreleased treatment/session detail lookups, and `invalidated: true` on `entered_in_error` sessions (render a notice and hide clinical details).
3. **Pagination & Filtering**:
   * Treatment list endpoints support `page` (`>=1`), `limit` (`1–100`, default `20`), `status`, `priority`, `patientId`, `dentistId`, `appointmentId`, `dentalServiceId`, `search`, `dateFrom`, `dateTo`, `sortBy`, `sortOrder`.
   * Treatment session lists support `page`, `limit`, `status`, `dateFrom`, `dateTo`, `sortBy`, `sortOrder`.
   * Read pagination metadata from `response.data.pagination` (or top-level `response.pagination`).
4. **FDI Dental Chart UI Mapping**:
   * Map tooth components to the **52 valid FDI string identifiers**: permanent `11–18`, `21–28`, `31–38`, `41–48`; primary `51–55`, `61–65`, `71–75`, `81–85`.
   * Disable incompatible UI controls client-side before `PATCH /surfaces/:surfaceCode`: only allow surface **`I` (Incisal)** on anterior teeth (`11–13, 21–23, 31–33, 41–43, 51–53, 61–63, 71–73, 81–83`), only allow surface **`O` (Occlusal)** on posterior permanent teeth (`14–18, 24–28, 34–38, 44–48`), prevent `healthy` from co-selecting pathological conditions, and block caries/active findings on `missing`/`extracted`/`implant` teeth.
5. **Treatment Session & Finalization Forms**:
   * Create draft sessions using `POST /api/treatment-sessions` linked to `treatmentId` and either the initial `appointmentId` or `treatment.followUpAppointmentId`. Never send `sessionId` or `sessionNumber`.
   * Keep the latest `version` from every mutation response in state.
   * For **Finalize**, submit `POST /api/treatment-sessions/:id/finalize` with `version`, `sessionOutcome`, optional `completedProcedureIds` + `procedureOutcomes`, and opt-in `completeAppointment: true/false`. Once finalized, switch UI from Edit mode to Read-Only + **Add Amendment** (`POST .../amendments`) + **Release to Patient** (`POST .../release`).
6. **Error & Concurrency Conflict Handling**:
   * `400`: Display inline field validation messages from `error.response.data.errors`.
   * `401`: Token missing/expired/invalid -> clear session and redirect to login.
   * `403`: Role or record ownership denied (e.g., after treatment transfer) -> display access denied banner and refresh list.
   * `404`: Resource absent or unreleased patient record -> show empty/unreleased state.
   * `409`: Stale `version`, duplicate initial treatment/chart/session, or finalized/terminal lock -> prompt user to reload latest record (`GET` fresh `version`), highlight any remote changes, and retry.
