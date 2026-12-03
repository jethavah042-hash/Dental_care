# Phase 7 – Database Design (`MongoDB Atlas` + `Mongoose 8.4.1`)

Schema, index, sequence-counter, transaction, optimistic concurrency, and historical snapshot architecture for all Phase 7 models (`backend/models/`).

---

## Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o| Patient : "userId"
    User ||--o| Dentist : "userId"
    Patient ||--o{ Appointment : "patientId"
    Dentist ||--o{ Appointment : "dentistId"
    DentalService ||--o{ Appointment : "dentalServiceId"
    ServiceCategory ||--o{ DentalService : "categoryId"
    Appointment ||--o{ AppointmentSlotReservation : "appointmentId"

    Patient ||--o{ Treatment : "patientId"
    Dentist ||--o{ Treatment : "dentistId"
    Appointment ||--o| Treatment : "appointmentId (1:1 initial)"
    Appointment ||--o{ Treatment : "followUpAppointmentId"
    DentalService ||--o{ Treatment : "dentalServiceId"

    Patient ||--|| DentalChart : "patientId (1:1 unique)"
    DentalChart ||--o{ DentalChartRevision : "dentalChartId"
    Patient ||--o{ DentalChartRevision : "patientId"

    Treatment ||--o{ TreatmentSession : "treatmentId"
    Patient ||--o{ TreatmentSession : "patientId"
    Dentist ||--o{ TreatmentSession : "dentistId"
    Appointment ||--o| TreatmentSession : "appointmentId (1:1 unique)"

    Treatment ||--o{ TreatmentAuditLog : "treatmentId"
    DentalChart ||--o{ TreatmentAuditLog : "dentalChartId"
    Patient ||--o{ TreatmentAuditLog : "patientId"
    User ||--o{ TreatmentAuditLog : "performedBy"

    Counter {
        string _id PK
        number seq
    }
```

---

## 1. `Treatment` (`treatments`, `backend/models/Treatment.js`)

Represents a clinical treatment plan, diagnoses, planned procedures, cost/progress totals, follow-up metadata, and immutable patient release snapshots.

### Top-Level Fields
* `treatmentId` (`String`, required, unique): Auto-generated `DENT-TRT-XXXXXX` via `Counter` (`treatmentId`) in `pre('validate')` using `$session()` when inside a transaction.
* `patientId` (`ObjectId -> Patient`, required, indexed)
* `dentistId` (`ObjectId -> Dentist`, required, indexed)
* `appointmentId` (`ObjectId -> Appointment`, required, unique via `uniqueInitialAppointmentTreatment`)
* `dentalServiceId` (`ObjectId -> DentalService`, optional)
* `serviceSnapshot` (embedded): `{ serviceId: String, serviceName: String, categoryName: String, price: Number, currency: String (default 'INR'), estimatedDurationMinutes: Number, capturedAt: Date (default Date.now) }`
* `treatmentTitle` (`String`, required, maxlength `150`)
* `chiefComplaint` (`String`, required, maxlength `2000`)
* `symptoms` (`[String]`)
* `medicalHistorySnapshot` (embedded): `{ allergies: [String], conditions: [String], medications: [String], remarks: String }`
* `clinicalExamination` (`Mixed` flexible subdocument)
* `diagnoses` (`[DiagnosisSubschema]`, embedded)
* `affectedTeeth` (`[String]`, unique valid FDI tooth identifiers)
* `treatmentPlan` (`[ProcedureSubschema]`, embedded)
* `priority` (`String`, enum `['routine', 'urgent', 'emergency']`, default `'routine'`)
* `status` (`String`, enum `['draft', 'planned', 'in_progress', 'on_hold', 'completed', 'cancelled', 'discontinued']`, default `'draft'`)
* `estimatedCost` (`Number`, min `0`, default `0`) — recomputed sum of non-cancelled procedures
* `currency` (`String`, default `'INR'`)
* `progressPercentage` (`Number`, min `0`, max `100`, default `0`) — `%` of required procedures (`isRequired !== false`) in `completed` status
* Dates: `plannedStartDate`, `actualStartDate`, `expectedCompletionDate`, `completedAt`, `followUpDate`, `releasedToPatientAt` (`Date`)
* Follow-up & Instructions: `followUpReason` (`String`, trimmed, maxlength `500`), `followUpInstructions` (`String`), `followUpAppointmentId` (`ObjectId -> Appointment`), `patientInstructions` (`String`), `clinicalNotes` (`String`, stripped from API responses), `outcome` (`String`), `discontinuationReason` (`String`), `cancellationReason` (`String`)
* `patientReleaseSnapshots` (`[ReleaseSnapshotSubschema]`, embedded)
* Audit & Concurrency: `createdBy` (`ObjectId -> User`), `updatedBy` (`ObjectId -> User`), `version` (`Number`, default `0`), `timestamps: true`, `optimisticConcurrency: true`

### Embedded Schemas in `Treatment`
* **`diagnoses[]`**: `{ diagnosisName: String (required), diagnosisCode: String, codingSystem: String, description: String, toothNumbers: [String], severity: enum ['mild', 'moderate', 'severe', 'unspecified'], diagnosisType: enum ['provisional', 'confirmed', 'differential'], diagnosedBy: ObjectId -> Dentist, diagnosedAt: Date, clinicalFindings: String, status: enum ['active', 'resolved', 'revised', 'entered_in_error'], revisionReason: String }`
* **`treatmentPlan[]`**: `{ procedureName: String (required), dentalServiceId: ObjectId -> DentalService, serviceSnapshot: Mixed, toothNumbers: [String], description: String, sequenceOrder: Number, estimatedCost: Number (min 0), estimatedDurationMinutes: Number, priority: enum ['routine', 'urgent', 'emergency'], isRequired: Boolean (default true), status: enum ['planned', 'in_progress', 'completed', 'deferred', 'cancelled'] (default 'planned'), plannedDate: Date, completedAt: Date, completedBy: ObjectId -> Dentist, clinicalOutcome: String, cancellationReason: String }`
* **`patientReleaseSnapshots[]`**: `{ releasedAt: Date (required), releasedBy: ObjectId -> User (required), releaseReason: String (required, maxlength 500), version: Number (required), snapshot: Mixed (required) }`

### Indexes on `Treatment`
* `{ treatmentId: 1 }` (`unique: true`)
* `{ patientId: 1 }` / `{ dentistId: 1 }`
* `patientCreatedIdx`: `{ patientId: 1, createdAt: -1 }`
* `dentistStatusIdx`: `{ dentistId: 1, status: 1, createdAt: -1 }`
* `uniqueInitialAppointmentTreatment`: `{ appointmentId: 1 }` (`unique: true`)

---

## 2. `DentalChart` (`dentalcharts`, `backend/models/DentalChart.js`)

Single-per-patient current odontogram state (`patientId` unique).

### Fields
* `chartId` (`String`, required, unique): Auto-generated `DENT-CHT-XXXXXX` via `Counter` (`dentalChartId`) inside `pre('validate')` supporting `$session()`.
* `patientId` (`ObjectId -> Patient`, required, unique: `true`)
* `dentitionType` (`String`, enum `['permanent', 'primary', 'mixed', 'unknown']`, default `'unknown'`)
* `teeth` (`[ToothSubschema]`, embedded):
  * `toothNumber` (`String`, required)
  * `presenceStatus` (`String`, enum `['unknown', 'present', 'missing', 'unerupted', 'partially_erupted', 'extracted', 'implant']`, default `'unknown'`)
  * `conditions` (`[String]`, enum of 12 clinical findings)
  * `surfaces` (`[SurfaceSubschema]`): `{ surfaceCode: enum ['M', 'D', 'B', 'L', 'P', 'O', 'I', 'F'], conditions: [String], observations: String, examinedBy: ObjectId -> Dentist, examinedAt: Date }`
  * `observations` (`String`), `relatedTreatmentIds` (`[ObjectId -> Treatment]`), `examinedBy` (`ObjectId -> Dentist`), `examinedAt` (`Date`)
* `generalFindings` (`String`), `clinicalObservations` (`String`)
* `privateClinicalNotes` (`String`, maxlength `10000`, **`select: false`** — never exposed to API callers or release snapshots)
* `lastExaminedBy` (`ObjectId -> Dentist`), `lastExaminedAt` (`Date`)
* `patientReleaseSnapshots` (`[{ releasedAt, releasedBy, releaseReason (maxlength 500), version, snapshot }]`)
* `releasedToPatientAt` (`Date`)
* `version` (`Number`, default `0`), `createdBy`, `updatedBy`, `timestamps: true`, `optimisticConcurrency: true`

### Indexes on `DentalChart`
* `{ chartId: 1 }` (`unique: true`)
* `{ patientId: 1 }` (`unique: true`)
* `lastExaminedIdx`: `{ lastExaminedAt: 1 }`

---

## 3. `DentalChartRevision` (`dentalchartrevisions`, `backend/models/DentalChartRevision.js`)

Append-only historical snapshots written atomically whenever a `DentalChart` is created, modified, or released.

### Fields
* `patientId` (`ObjectId -> Patient`, required, indexed)
* `dentalChartId` (`ObjectId -> DentalChart`, required)
* `previousVersion` (`Number`, required), `newVersion` (`Number`, required)
* `changeType` (`String`, enum `['create', 'chart_update', 'tooth_update', 'surface_update', 'release', 'rollback']`, required, default `'chart_update'`)
* `changedToothNumbers` (`[String]`)
* `previousValues` (`Mixed`), `updatedValues` (`Mixed`), `newValues` (`Mixed`)
* `changeReason` (`String`, required)
* `changedBy` (`ObjectId -> User`, required), `changedAt` (`Date`, default `Date.now`)
* `timestamps: true`

### Indexes & Append-Only Enforcement
* `uniqueRevision`: `{ patientId: 1, dentalChartId: 1, newVersion: 1 }` (`unique: true`)
* Blocks `updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`, `deleteOne`, `deleteMany`, `findOneAndDelete`, `findOneAndRemove` via `pre` hooks AND blocks mutating/deleting `DentalChartRevision.bulkWrite(...)` ops (`Dental chart revision history is append-only.`).

---

## 4. `TreatmentSession` (`treatmentsessions`, `backend/models/TreatmentSession.js`)

Individual clinical visit record attached 1:1 to a linked appointment and sequentially numbered per parent treatment.

### Top-Level Fields
* `sessionId` (`String`, required, **`immutable: true`**): Auto-generated `DENT-SES-XXXXXX` via atomic `Counter` (`treatmentSessionId`).
* `treatmentId` (`ObjectId -> Treatment`, required, indexed, **`immutable: true`**)
* `patientId` (`ObjectId -> Patient`, required, indexed)
* `dentistId` (`ObjectId -> Dentist`, required, indexed)
* `appointmentId` (`ObjectId -> Appointment`, required)
* `sessionNumber` (`Number`, required, min `1`, `Number.isSafeInteger`, **`immutable: true`**): Atomic per-treatment sequence via `Counter` (`treatmentSessionNumber_<treatmentId>`).
* `sessionTitle` (`String`, trimmed, maxlength `150`), `sessionDate` (`Date`, required), `chiefComplaint` (`String`, trimmed, maxlength `2000`)
* `procedureIds` (`[ObjectId]`), `completedProcedureIds` (`[ObjectId]`), `treatedTeeth` (`[String]`)
* `proceduresPerformed` (`[{ procedureId, procedureName (max 200), toothNumbers, observations (max 5000), durationMinutes (min 0), cost (min 0), clinicalOutcome (max 2000), markedCompleted (default false) }]`)
* Clinical Documentation: `clinicalNotes`, `privateClinicalNotes` (`select: false`, max `10000`), `observations`, `clinicalObservations`, `clinicalExamination` (`Mixed`), `clinicalFindings`, `materialsUsed` (`[Mixed]`), `patientResponse` (max `5000`), `complications` (max `5000`), `durationMinutes` (min `0`), `estimatedSessionCost` (min `0`, default `0`), `currency` (default `'INR'`), `patientInstructions` (max `5000`), `sessionOutcome` (max `5000`)
* Follow-up: `followUpRequired` (`Boolean`, default `false`), `followUpDate` (`Date`), `followUpReason` (max `500`), `followUpInstructions` (max `2000`)
* Lifecycle & Signing:
  * `status` (`enum ['draft', 'in_progress', 'completed', 'cancelled', 'entered_in_error']`, default `'draft'`)
  * `signedBy` (`ObjectId -> Dentist`), `signedAt` (`Date`), `finalizedBy` (`ObjectId -> Dentist`), `finalizedAt` (`Date`)
  * `cancellationReason`, `cancelledBy` (`ObjectId -> User`), `cancelledAt` (`Date`)
  * `enteredInErrorReason`, `enteredInErrorBy` (`ObjectId -> User`), `enteredInErrorAt` (`Date`)
* `amendments` (`[{ amendmentId (required), reason (required, max 1000), clinicalInformation (required, max 10000), correctedFields (Mixed), originalReferences (Mixed), amendedBy (ObjectId -> Dentist, required), amendedByUserId (ObjectId -> User, required), amendedAt (Date, required) }]`)
* `patientReleaseSnapshots` (`[{ releasedAt (required), releasedBy (ObjectId -> User, required), releaseReason (required, max 500), version (required), snapshot (Mixed, required) }]`), `releasedToPatientAt` (`Date`)
* `createdBy` (`ObjectId -> User`), `updatedBy` (`ObjectId -> User`), `version` (`Number`, default `0`), `timestamps: true`, `optimisticConcurrency: true`

### Indexes & Immutability Guards on `TreatmentSession`
* `uniqueSessionId`: `{ sessionId: 1 }` (`unique: true`)
* `treatmentSessionNumberIdx`: `{ treatmentId: 1, sessionNumber: 1 }` (`unique: true`)
* `uniqueTreatmentSessionAppointment`: `{ appointmentId: 1 }` (`unique: true`)
* `patientDentistStatusIdx`: `{ patientId: 1, dentistId: 1, status: 1 }`
* `treatmentSessionDateIdx`: `{ treatmentId: 1, sessionDate: -1 }`
* `treatmentStatusDateIdx`: `{ treatmentId: 1, status: 1, sessionDate: -1 }`
* `post('init')` + `pre('save')` append-only checks prevent editing or deleting existing entries in `amendments[]` or `patientReleaseSnapshots[]`.
* Query `pre` hooks (`updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`) and `statics.bulkWrite` block direct mutation of protected fields (`sessionId`, `sessionNumber`, `treatmentId`, `amendments`, `patientReleaseSnapshots`, `signedBy`, `signedAt`, `finalizedBy`, `finalizedAt`, `createdBy`) including dotted paths, `$unset`, `$rename`, `$replaceRoot`/`$replaceWith`/`$project`, and `arrayFilters`.

---

## 5. `TreatmentAuditLog` (`treatmentauditlogs`, `backend/models/TreatmentAuditLog.js`)

Append-only audit trail shared across Treatment, Diagnosis, Procedure, DentalChart, and TreatmentSession events.

### Fields, Indexes & Guards
* Fields: `treatmentId` (`ObjectId -> Treatment`, optional, indexed), `dentalChartId` (`ObjectId -> DentalChart`, optional, indexed), `patientId` (`ObjectId -> Patient`, required), `entityType` (`enum ['Treatment', 'Diagnosis', 'Procedure', 'Session', 'Chart']`, required), `entityId` (`ObjectId`, required), `action` (`String`, required), `changedFields` (`[String]`), `previousValues` (`Mixed`), `newValues` (`Mixed`), `reason` (`String`), `performedBy` (`ObjectId -> User`, required), `performedAt` (`Date`, default `Date.now`), `timestamps: true`.
* Indexes: `treatmentAuditIdx` (`{ treatmentId: 1, performedAt: -1 }`), `patientAuditIdx` (`{ patientId: 1, performedAt: -1 }`).
* Guards: Blocks query mutations/deletes (`pre` hooks) and mutating/deleting `bulkWrite` calls (`Treatment audit history is append-only.`).

---

## 6. `Counter` (`counters`, `backend/models/Counter.js`)

Simple `{ _id: String, seq: Number (default 0) }` counter collection supporting transactional `$inc` / pipeline upserts:
* **8 Shared Global Counters**: `dentistId`, `patientId`, `serviceCategoryId`, `dentalServiceId`, `appointmentId`, `treatmentId` (`DENT-TRT-XXXXXX`), `dentalChartId` (`DENT-CHT-XXXXXX`), `treatmentSessionId` (`DENT-SES-XXXXXX`).
* **Per-Treatment Session Counters**: `treatmentSessionNumber_<treatmentObjectId>` allocated atomically inside `TreatmentSession.pre('validate')` using `Math.max(existing.seq, highestExistingSessionNumber) + 1` within the active MongoDB transaction session (`incrementCounter`), retrying transient upsert conflicts safely in `treatmentSessionService.withTransaction`.
