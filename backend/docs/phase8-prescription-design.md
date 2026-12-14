# Phase 8 – Prescription Management Requirements Analysis & Database Design

Comprehensive requirements analysis, clinical safety boundaries, RBAC policy, schema definitions, transaction/concurrency design, and Step 8.2–8.10 roadmap for **Phase 8 (Prescription Management Module)** of the **Dental Care – Dental Clinic Management System**.

* **Implementation Status Notice**: Steps 8.1–8.4 are implemented and verified; REST route mounting, signing/replacement/release services, PDF generation, and frontend components for later steps remain planned/deferred.

---

## 1. Module Introduction
The Prescription Management Module enables authorized dentists to create, clinically review, digitally approve (`signed`), amend (`amendments`), supersede/invalidate, and explicitly release (`patientReleaseSnapshots`) patient-specific dental prescriptions linked to verified clinical encounters (`Appointment`, `Treatment`, `TreatmentSession`), supported by an administrative catalogue (`MedicineCategory`, `Medicine`) and an append-only audit trail (`PrescriptionAuditLog`).

---

## 2. Functional Requirements
1. **Dynamic Medicine Categories (`MedicineCategory`)**: Database-driven categories with server-generated `MED-CAT-000001` identifiers, whitespace/case-normalized uniqueness, collision-safe slugs, display ordering, and soft deactivation.
2. **Dynamic Medicine Catalogue (`Medicine`)**: Administrative medicine catalogue storing formulations (`dosageForm`, `strength`, optional `composition`), `supportedRoutes`, reference precautions/contraindications, regulatory metadata (`prescriptionRequired`, `isControlledMedicine` classification flags only), and soft deactivation without breaking historical prescriptions.
3. **Clinical Encounter Integration**: Prescriptions must reference at least one valid clinical encounter (`appointmentId`, `treatmentId`, or `treatmentSessionId`), supporting consultation-only prescriptions (`appointmentId` only) and multi-prescription clinical encounters.
4. **Patient-Specific Prescribing & Embedded Medicines (`Prescription.medicines[]`)**: Explicit dentist-entered `dose` (`amount + unit` or text `instructions`), `route`, structured `frequency` (`scheduled`, `interval`, `as_needed`, `custom`), `duration`, `quantity + quantityUnit`, `foodTiming`, dates, precautions, and immutable historical `medicineSnapshot` captured from verified DB records at selection time.
5. **Lifecycle, Signing, Amendments & Replacement**: Draft authoring -> application-level signing (`signedSnapshot` + `signingVersion`) -> immutable signed state supporting append-only clarifying `amendments[]` or explicit `superseded` replacement chains (`replacesPrescriptionId` <-> `supersededByPrescriptionId`) and `entered_in_error` invalidation.
6. **Patient Release Snapshots & Future PDF Support**: Explicit publishing of stripped `patientFacingSnapshot` records (excluding `privateClinicalNotes`, internal audits, and staff cancellation/error reasons) serving as the single authoritative source for future patient portal display and Step 8.7 PDF rendering.
7. **Clinical Audit Trail (`PrescriptionAuditLog`)**: Atomic append-only audit log for every catalogue creation/update/deactivation and prescription lifecycle mutation.

---

## 3. Non-Functional Requirements
* **Architecture**: CommonJS MVC + Service Layer consistent with Phases 1–7.
* **Timezone & Formatting**: All timestamps persisted in UTC; clinic appointment workflows align with `Asia/Kolkata`.
* **No Silent Schema Dropping**: Clinical and prescription schemas enforce `strict: 'throw'` so unexpected fields fail loudly instead of being silently ignored.
* **Atomic Integrity**: Counter allocation, parent writes, and audit logs execute within single MongoDB snapshot transactions (`readConcern: 'snapshot'`, `writeConcern: 'majority'`) in future services.
* **Test Isolation**: All automated model tests run exclusively against `MONGODB_URI_TEST` (`dental_care_test`) with `autoIndex: false` and `autoCreate: false` until DB identity is confirmed.

---

## 4. Clinical Safety Boundaries (Mandatory Policy)
* **No Automated Prescribing**: The system never recommends, selects, or generates prescriptions from diagnoses or clinical notes.
* **No Automated Dosage Calculation**: Never calculate dose from `Medicine.strength`, weight, or age; never auto-compute `quantity` from `dose × frequency × duration`.
* **No Implicit Substitutions or Clinical Merging**: Identical `medicineId` items with distinct schedules retain separate subdocument `_id`s and are never auto-merged or substituted across brands.
* **Administrative Catalogue Disclaimer**: `Medicine` and `MedicineCategory` represent administrative clinic reference records — **not** an authoritative drug-interaction or clinical decision-support database.
* **Application-Level Approval**: `Prescription.signedBy`/`signedAt` represents authenticated application-level practitioner confirmation, **not** a legally certified cryptographic PKI/e-sign certificate or digital signature.
* **No Auto-Completion**: Prescriptions never auto-transition to a "completed" state when medication duration expires; a prescription record does not prove patient adherence or pharmacy dispensing.
* **Explicit Allergy Review Status**: `allergyReview.status` defaults to `'not_reviewed'` and never auto-asserts absence of allergies.

---

## 5. User Roles & 6. RBAC Design Matrix *(Enforced in Future Steps 8.2–8.6 API/Service Layers)*

*(Model fields alone do not enforce role authorization; future route `protect`/`authorizeRoles` and service ownership checks will enforce this matrix.)*

| Capability | Admin | Dentist | Receptionist | Patient | Record-Level Constraint (Planned) |
|---|:---:|:---:|:---:|:---:|---|
| Manage `MedicineCategory` / `Medicine` catalogue | Full CRUD / Soft-deactivate | Read active only | Read active/admin list (`TBD`) | Denied (403) | Only active records selectable on new draft prescriptions |
| Create / Edit / Delete Draft `Prescription` | Denied (403) | Authorized treating dentist only | Denied (403) | Denied (403) | Must hold active clinical relationship (`dentist._id`) & valid `Patient` link (`Patient.userId`) |
| Sign / Amend / Supersede / Cancel / Enter-in-Error `Prescription` | Denied (403) | Original/authorized treating dentist | Denied (403) | Denied (403) | Blocked across other dentists; signed clinical fields strictly immutable |
| Release Snapshot to Patient (`POST .../release`) | Denied (403) | Treating dentist only | Denied (403) | Denied (403) | Requires `signed` prescription; excludes `privateClinicalNotes` |
| View Administrative Prescription Metadata | Permitted | Own caseload | Limited operational view | Denied (403) | Clinical notes & private notes stripped for Admin/Receptionist |
| View Released Prescriptions / Future PDF | Denied (clinic ops only unless explicitly permitted) | Own caseload | Denied (403) | Own released only | Patient sees released snapshots only; `superseded`/`entered_in_error` explicitly flagged invalid |
| View `PrescriptionAuditLog` | Administrative audit view | Own caseload history | Denied (403) | Denied (403) | Never exposed to patients |

---

## 7. Database Model Responsibilities & ER Diagram

```mermaid
erDiagram
    User ||--o| Patient : "userId"
    User ||--o| Dentist : "userId"
    Patient ||--o{ Appointment : "patientId"
    Dentist ||--o{ Appointment : "dentistId"
    Patient ||--o{ Treatment : "patientId"
    Appointment ||--o{ TreatmentSession : "appointmentId"
    Treatment ||--o{ TreatmentSession : "treatmentId"

    MedicineCategory ||--o{ Medicine : "categoryId"
    Patient ||--o{ Prescription : "patientId"
    Dentist ||--o{ Prescription : "dentistId"
    Appointment ||--o{ Prescription : "appointmentId (optional)"
    Treatment ||--o{ Prescription : "treatmentId (optional)"
    TreatmentSession ||--o{ Prescription : "treatmentSessionId (optional)"
    Prescription ||--o| Prescription : "replaces / supersededBy"

    Prescription ||--o{ PrescriptionAuditLog : "prescriptionId"
    Patient ||--o{ PrescriptionAuditLog : "patientId"
    User ||--o{ PrescriptionAuditLog : "performedBy"

    Prescription {
        string prescriptionId UK
        objectId patientId FK
        objectId dentistId FK
        string status
        array medicines_embedded
        array amendments_embedded
        array patientReleaseSnapshots_embedded
        number version
    }

    Counter {
        string _id PK
        number seq
    }
```

*Embedded arrays inside `Prescription` (`medicines[]`, `amendments[]`, `patientReleaseSnapshots[]`) are stored inside the `prescriptions` document with Mongoose subdocument ObjectIds for `medicines[]` — NOT separate MongoDB collections.*

---

## 8 & 9. Model Field & Embedded Schema Definitions

### `MedicineCategory` (`medicinecategories`, `backend/models/MedicineCategory.js`)
* **Identifiers & Names**: `categoryId` (`String`, required, immutable, `MED-CAT-XXXXXX`), `categoryName` (`String`, required, trimmed, `2–100` chars), `normalizedName` (server-computed lowercase collapsed whitespace, unique), `slug` (unique, `slugify` lowercase + SHA-1 disambiguator on punctuation collision).
* **Metadata**: `description` (trimmed, max `1000`), `displayOrder` (`Number`, integer `>= 0`, default `0`), `isActive` (`Boolean`, default `true`), `createdBy` (`ObjectId -> User`, required, immutable), `updatedBy`, `deactivatedAt`, `deactivatedBy`, `deactivationReason` (max `500`), `timestamps: true`.

### `Medicine` (`medicines`, `backend/models/Medicine.js`)
* **Identity**: `medicineId` (`String`, required, immutable, `MED-XXXXXX`), `medicineName` (`2–200` chars, NOT globally unique), `genericName`, `brandName`, `manufacturer`, `categoryId` (`ObjectId -> MedicineCategory`, required), `description` (max `2000`).
* **Formulation**:
  * `dosageForm`: enum `['tablet', 'capsule', 'syrup', 'suspension', 'solution', 'gel', 'cream', 'ointment', 'mouthwash', 'spray', 'drops', 'injection', 'powder', 'lozenge', 'other']` (`other` requires `customDosageFormDescription`).
  * `strength`: required string (`1–120` chars).
  * `composition[]`: optional (max `20`), embedded `{ ingredientName (1–150), strengthDescription (1–100) }`.
  * `supportedRoutes[]`: `1–6` unique enum values `['oral', 'topical', 'dental_local', 'rinse', 'injectable', 'other']` (`other` requires `otherRouteDescription`).
* **Reference & Admin**: `generalInstructions`, `precautions`, `contraindicationNotes` (max `2000`), `storageInstructions` (max `500`), `prescriptionRequired` (default `true`), `isControlledMedicine` (default `false`), `referenceSource` (max `300`), `lastReviewedAt`, `lastReviewedBy`, server-computed `normalizedName`, `normalizedGenericName`, `catalogueIdentityKey` (unique formulation tuple: `name|brand|manufacturer|form|strength`), `isActive` (default `true`), `createdBy` (immutable), `updatedBy`, `deactivatedAt`, `deactivatedBy`, `deactivationReason`.

### `Prescription` (`prescriptions`, `backend/models/Prescription.js`)
* **Header**: `prescriptionId` (`DENT-RX-XXXXXX`, immutable), `patientId` (`Patient`, immutable), `dentistId` (`Dentist`, immutable), optional encounter refs `appointmentId` (`Appointment`), `treatmentId` (`Treatment`), `treatmentSessionId` (`TreatmentSession`) — schema enforces at least one encounter reference.
* **Clinical Info**: `prescriptionDate`, `prescriptionTitle` (max `150`), `chiefComplaint`, `diagnosisSummary` (max `2000`), `diagnosisIds[]` (`ObjectId[]`, max `30`, service-verified against `Treatment.diagnoses`), `patientInstructions` (max `5000`), `dietaryInstructions`, `precautionInstructions`, `followUpDate`, `followUpInstructions`, `privateClinicalNotes` (`select: false`, max `10000`), `allergyReview` (`{ status: 'not_reviewed'|'reviewed'|'information_unavailable', reviewedBy, reviewedAt, clinicalNotes }`).
* **Embedded `medicines[]` (max `50`, stable subdocument `_id`s)**:
  * `medicineId` (`Medicine`, required), `medicineSnapshot` (catalogue snapshot with `capturedAt`, `medicineName`, `dosageForm`, `strength`, `composition`, etc.)
  * `dose` (`{ amount (>0, finite), unit (<=50), instructions (<=500) }` — requires amount+unit or instructions)
  * `route` (`SUPPORTED_ROUTES`), `routeInstructions` (required if `other`)
  * `frequency` (`{ type: 'scheduled'|'interval'|'as_needed'|'custom', timesPerDay (1..48), intervalHours (>0..720), instructions (<=500) }`)
  * `duration` (`{ value (>0..36500), unit: 'hours'|'days'|'weeks'|'months'|'custom', instructions }`)
  * `quantity` (`>0`, finite) & conditional `quantityUnit` (`tablet`|`capsule`|`ml`|`gram`|`bottle`|`tube`|`pack`|`other`)
  * `foodTiming` (`before_food`|`after_food`|`with_food`|`empty_stomach`|`not_applicable`|`custom`) + conditional `foodTimingInstructions`
  * `startDate`, `endDate` (`endDate >= startDate`), `specialInstructions`, `precautions`, `asNeededInstructions`, `maximumUseInstructions`, `sequenceOrder` (`1..1000` integer).
* **Duplicate Policy**: Same `medicineId` with different dosage/schedule/route is allowed (retaining distinct subdocument `_id`s); exact duplicate normalized instruction sets are rejected.
* **Lifecycle, Amendments & Releases**: `status` (`draft`, `signed`, `cancelled`, `superseded`, `entered_in_error`), signing fields (`signedBy`, `signedAt`, `signingVersion`, `signingSnapshot`), cancellation/supersession/error metadata, `amendments[]` (max `100`, append-only), `patientReleaseSnapshots[]` (max `100`, append-only, stripped of `privateClinicalNotes`/secrets), `releasedToPatientAt`, `lastReleasedBy`, `createdBy` (immutable), `updatedBy`, `version` (`versionKey: 'version'`, `optimisticConcurrency: true`).

### `PrescriptionAuditLog` (`prescriptionauditlogs`, `backend/models/PrescriptionAuditLog.js`)
* Uses MongoDB `_id` (virtual `auditId`), `entityType` (`MedicineCategory`, `Medicine`, `Prescription`, `PrescriptionMedicine`, `PrescriptionAmendment`, `PrescriptionRelease`), `entityId`, optional `prescriptionId` & `patientId` (required for prescription-scoped entities), `action` (13 allowed actions), `performedBy`, `performedByRole`, `performedAt`, `changedFields[]`, `previousValues`, `newValues`, `reason`, `correlationId`.

---

## 10, 11 & 12. Relationships, Counter Allocation & Index Strategy
* **Counter Keys (Reusing `backend/models/Counter.js`)**:
  * `medicineCategoryId` -> `MED-CAT-000001` (`>6` digits preserved without truncation)
  * `medicineId` -> `MED-000001`
  * `prescriptionId` -> `DENT-RX-000001`
  * Uses `$session()` propagation + `$locals` idempotency inside `pre('validate')` and atomic pipeline increment (`[{ $set: { seq: { $add: [{ $ifNull: ['$seq', 0] }, 1] } } }]`) so existing Phase 1–7 counters (`patientId`, `dentistId`, `treatmentId`, etc.) remain completely untouched. Gaps after aborted transactions are expected and acceptable.
* **Named Indexes (Zero Redundant Duplicates)**:
  * `MedicineCategory`: `uniqueMedicineCategoryId`, `uniqueMedicineCategoryNormalizedName`, `uniqueMedicineCategorySlug`, `medCategoryActiveOrderIdx` (`isActive, displayOrder`).
  * `Medicine`: `uniqueMedicineId`, `uniqueMedicineCatalogueIdentity`, `medicineCategoryActiveIdx` (`categoryId, isActive`), `medicineNormalizedNameIdx`, `medicineNormalizedGenericIdx`, `medicineDosageFormActiveIdx` (`dosageForm, isActive`).
  * `Prescription`: `uniquePrescriptionId`, `rxPatientDateIdx`, `rxDentistDateIdx`, `rxTreatmentDateIdx`, `rxSessionDateIdx`, `rxAppointmentDateIdx`, `rxPatientStatusDateIdx`, `rxDentistStatusDateIdx`, `rxReplacesIdx` (sparse), `rxPatientReleasedIdx` (sparse). No unique constraints on encounter IDs so multiple/replacement prescriptions are allowed.
  * `PrescriptionAuditLog`: `rxAuditPrescriptionTimeIdx`, `rxAuditPatientTimeIdx`, `rxAuditEntityTimeIdx`, `rxAuditActorTimeIdx`, `rxAuditActionTimeIdx` (no TTL expiration).

---

## 13, 14, 15 & 16. Lifecycle, Signing Immutability, Amendments & Releases

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> signed: Authorized signing (Step 8.5)
    draft --> cancelled: Cancellation reason required
    signed --> superseded: Linked replacement Rx created (Step 8.5)
    signed --> entered_in_error: Error reason required (Step 8.5)
    cancelled --> [*]
    superseded --> [*]
    entered_in_error --> [*]
```

* **Document, Query & `bulkWrite` Immutability**:
  * `Prescription`: `post('init')` + `pre('save')` enforce status transitions, immutable signing metadata/`signingSnapshot`, immutable clinical content/medicines once signed/terminal, and append-only `amendments[]` & `patientReleaseSnapshots[]`. Direct query hooks (`updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`) and `Prescription.bulkWrite` block direct mutation of protected fields, dotted/positional paths, `$unset`, `$rename`, `$replaceRoot`/`$replaceWith`/`$project`, and `arrayFilters`.
  * `PrescriptionAuditLog`: Blocks `pre('save')` on non-new documents, all query `update*`/`delete*`/`replace*` operations, and mutating/deleting `bulkWrite` calls.
  * **Clinical Workflow** (*Steps 8.2–8.7 planned; models implemented in Step 8.1*):

```mermaid
flowchart LR
    A["Dentist Auth"] --> B["Authorized Patient Selection (Planned 8.4)"]
    B --> C["Clinical Encounter Link"]
    C --> D["Prescription Draft (Implemented Model 8.1)"]
    D --> E["Medicine Selection + DB Snapshot"]
    E --> F["Explicit Dosage, Frequency & Quantity"]
    F --> G["Clinical & Allergy Review"]
    G --> H["Application Signing -> Immutable Snapshot (Planned 8.5)"]
    H --> I["Explicit Patient Release (Planned 8.5)"]
    I --> J["Patient Portal Access & Future PDF (Planned 8.6-8.7)"]
```

---

## 17–24. Integration, Transactions, Limitations & Roadmap
* **Existing Module Integration**: Preserves `Patient.userId` & `Dentist.userId` ownership separation; cross-document consistency (`Appointment`/`Treatment`/`TreatmentSession` belonging to the same patient/dentist, active catalogue check, non-cyclic replacements, and allergy review signing prerequisites) is **deferred to service-layer steps (8.3–8.5)** because Mongoose schema validators must not perform cross-collection business queries.
* **Transactions & Concurrency**: Single `version` key (`optimisticConcurrency: true`, `versionKey: 'version'`) prevents competing `__v` vs `version` counters; future services will wrap writes + `PrescriptionAuditLog` inside sequential `session.withTransaction(...)` blocks with transient retry handling.
* **Security Limitations**: Raw MongoDB driver calls (`Model.collection.*`) and external clients (`mongosh`, Atlas UI) bypass Mongoose ODM hooks/`bulkWrite` wrappers; production DB users must follow least-privilege RBAC.
* **Roadmap**:
  * **Step 8.1 (Completed)**: Requirements analysis, documentation, `MedicineCategory`, `Medicine`, `Prescription`, `PrescriptionAuditLog`, model tests (`test:step81`).
  * **Step 8.2 (Completed)**: Constants, normalization, status transitions, reusable validation helpers, operation-specific request validators (`test:step82` offline verification).
  * **Step 8.3 (Completed)**: Catalogue services (`medicineCategoryService.js`, `medicineService.js`), shared transaction/RBAC/audit helpers (`prescriptionServiceHelpers.js`), `catalogueGuardVersion` concurrency guards, `test:step83`.
  * **Step 8.4 (Completed)**: Prescription draft and clinical services (`prescriptionService.js`, `test:step84`) with 14 exported methods and 80/80 mapped requirements.
  * **Step 8.5**: Atomic signing/amendment/replacement/release service (deferred).
  * **Step 8.6**: Controllers, RBAC routes (`/api/medicine-categories`, `/api/medicines`, `/api/prescriptions`), `app.js` mounting.
  * **Step 8.7**: Safe snapshot-driven printable prescription PDF generation.
  * **Steps 8.8–8.10**: Security hardening, comprehensive integration/API test suite, final docs & commit.

---

## 25. Step 8.2 – Prescription Utilities & Request Validators (Implemented)

* **Scope Notice**: Step 8.2 provides **structural request validation and pure utilities only**. Production routes remain unmounted (`10` routers unchanged), controllers/services/PDF remain unimplemented, and structural validators do **not** implement authentication, RBAC, clinical ownership, or cross-document database validation.

### Utility Modules & Exported Helpers
* `backend/utils/prescriptionConstants.js`: Deeply frozen enums cloned directly from Step 8.1 models (`PRESCRIPTION_STATUSES`, `DOSAGE_FORMS`, `SUPPORTED_ROUTES`, `FREQUENCY_TYPES`, `DURATION_UNITS`, `QUANTITY_UNITS`, `FOOD_TIMING_VALUES`, `ALLERGY_REVIEW_STATUSES`, `AMENDMENT_TYPES`, `AUDIT_ENTITY_TYPES`, `AUDIT_ACTIONS`, `ACTOR_ROLES`, `PDF_DISPOSITIONS`, `SORT_ORDERS`), `IDENTIFIER_PATTERNS` (`OBJECT_ID`, `MEDICINE_CATEGORY_ID`, `MEDICINE_ID`, `PRESCRIPTION_ID`, `ISO_8601_DATE`), technical bounds (`PRESCRIPTION_LIMITS`, explicitly not clinical dosage guidance), `PAGINATION_LIMITS` (`DEFAULT_PAGE: 1`, `DEFAULT_CATALOGUE_LIMIT: 10`, `DEFAULT_PRESCRIPTION_LIMIT: 20`, `MAX_LIMIT: 100`), `ALLOWED_SORT_FIELDS`, and `PROHIBITED_PAYLOAD_KEYS`.
* `backend/utils/prescriptionNormalization.js`: Deterministic, non-mutating normalizers (`normalizeWhitespace`, `normalizeDisplayText`, `normalizeComparisonText`, `normalizeCategoryName`, `normalizeMedicineName`, `normalizeGenericName`, `normalizeBrandName`, `normalizeManufacturer`, `preserveStrengthDisplay`, `normalizeStrength`, `normalizeDosageForm`, `normalizeAdministrationRoute`, `normalizeFrequencyType`, `normalizeDurationUnit`, `normalizeQuantityUnit`, `normalizeFoodTiming`, `normalizeCatalogueIdentity`, `buildModelCatalogueIdentityKey`, `normalizeMedicineInstructionIdentity`).
  * **Clinical Preservation**: Preserves unit symbols without converting `mg` to `g`, `ml` to `l`, or `mcg` to `ug`, and never merges or substitutes formulations.
  * **Inspected Catalogue Identity Limitation**: `Medicine.js` persists `catalogueIdentityKey` as `'|'`-delimited fields (`buildModelCatalogueIdentityKey`); `normalizeCatalogueIdentity()` uses collision-proof `JSON.stringify` tuples in utilities/validators to avoid `'a|b'` concatenation collisions.
* `backend/utils/prescriptionStatusTransitions.js`: Exports `PRESCRIPTION_STATUS_TRANSITIONS`, `isValidPrescriptionStatus`, `getAllowedPrescriptionTransitions`, `isTerminalPrescriptionStatus`, `isEditablePrescriptionStatus`, `isSignedPrescriptionStatus`, `requiresPrescriptionTransitionReason`, `canTransitionPrescription`, `canApplyGenericStatusUpdate`, `canSignPrescription`, `canCancelPrescription`, `canSupersedePrescription`, `canInvalidatePrescription`, `canAmendPrescription`, and `canReleasePrescription` (release explicitly modeled as a separate operation on signed records, not a status).
* `backend/utils/prescriptionValidationUtils.js`: Pure offline validation & security helpers (`isPlainObject`, ObjectId/`MED-CAT-*`/`MED-*`/`DENT-RX-*` validators, strict numeric/boolean/ISO-date checks rejecting string coercion, bounded string/array checks, duplicate ObjectId/medicine-instruction checks, pagination/sort/search validators, recursive `findPayloadSecurityIssue`, `createBodyAllowlistValidator`, `createQueryAllowlistValidator`, `formatValidationResult`, `hasForbiddenIdentityDelimiter`).

### Planned Request Validator Exports *(Not Yet Mounted as Live Routes)*
* `backend/validators/medicineCategoryValidator.js`: `categoryIdentifierValidator`, `createMedicineCategoryValidator`, `updateMedicineCategoryValidator`, `updateMedicineCategoryStatusValidator`, `listMedicineCategoriesQueryValidator`.
* `backend/validators/medicineValidator.js`: `medicineIdentifierValidator`, `createMedicineValidator`, `updateMedicineValidator`, `updateMedicineStatusValidator`, `listMedicinesQueryValidator`.
* `backend/validators/prescriptionValidator.js`: `prescriptionIdentifierValidator`, `patientIdentifierValidator`, `dentistIdentifierValidator`, `prescriptionMedicineIdentifierValidator`, `createPrescriptionValidator`, `updatePrescriptionValidator`, `addPrescriptionMedicineValidator`, `updatePrescriptionMedicineValidator`, `removePrescriptionMedicineValidator`, `updateAllergyReviewValidator`, `signPrescriptionValidator`, `cancelPrescriptionValidator`, `createReplacementPrescriptionValidator`, `invalidatePrescriptionValidator`, `addPrescriptionAmendmentValidator`, `releasePrescriptionValidator`, `listPrescriptionsQueryValidator`, `prescriptionAuditQueryValidator`, `prescriptionPdfQueryValidator`, `validateEmbeddedMedicineItem`.

### Field Allowlists, Partial Updates, Security & Error Conventions
* **Server-Controlled Field Rejection**: Rejects client-supplied `_id`, generated business IDs (`categoryId`, `medicineId`, `prescriptionId`), `dentistId` on prescription creation (resolved via authenticated `Dentist.userId` in Step 8.4), `normalized*`/`slug`/`catalogueIdentityKey`/`catalogueGuardVersion`, `status` on create/update, `medicineSnapshot`/`capturedAt`, signing/cancellation/supersession/error metadata, `amendments`, `patientReleaseSnapshots`, `createdBy`/`updatedBy`, and review/deactivation timestamps/actors.
* **Security & Privacy**: Standalone allowlists reject `$`-prefixed operators, `__proto__`, `constructor`, `prototype`, modified prototypes, null bytes, dotted paths, nesting depth `> 20`, unsafe numeric/boolean coercion, and raw query/PDF path keys (`filePath`, `filename`, `templateUrl`, `snapshot`). `formatValidationResult()` omits raw `value` echoes so sensitive text such as `privateClinicalNotes` is never exposed in HTTP `400` responses (`401`/`403`/`404`/`409` handled by future auth middleware and services).
* **Partial Updates & Deferred Service Validation**: Partial catalogue/prescription/medicine updates validate all supplied fields and intra-payload pairs (e.g., `startDate`/`endDate` if both provided), deferring merged-record consistency (`dosageForm === 'other'`, `quantity`/`quantityUnit`, duplicate check across saved items), DB existence/ownership, cycle detection, and allergy signing policy to Steps 8.3–8.5.

### Step 8.2 Offline Verification (`npm run test:step82`)
* Command: `node --trace-warnings scripts/prescriptionValidatorTest.js` (`npm run test:step82`).
* Verified offline (`mongoose.connection.readyState === 0`, zero DB connections/writes, `10` existing `app.js` routers unchanged): **`9` test groups executed (`9 passed, 0 failed, 0 skipped`)**, **`120/120` mapped coverage requirements**, exit code **`0`**.

---

## 26. Step 8.3 – Medicine & Category Management Service (Implemented)

* **Scope Notice**: Step 8.3 implements transactional catalogue services (`medicineCategoryService.js`, `medicineService.js`) and shared helpers (`prescriptionServiceHelpers.js`). It also provides the internal medicine-resolution helper used by Step 8.4. Controllers, REST routes, signing/replacement/release services, billing, pharmacy stock, and PDF generation remain deferred to later steps.

### Service Exports & Signatures
* **`backend/services/medicineCategoryService.js` (`8` Exports)**:
  1. `createMedicineCategory(payload, actor, options = {})`
  2. `getMedicineCategories(query = {}, actor)`
  3. `getMedicineCategoryById(identifier, actor)`
  4. `updateMedicineCategory(identifier, payload, actor, options = {})`
  5. `updateMedicineCategoryStatus(identifier, payload, actor, options = {})`
  6. `getActiveMedicineCategories(queryOrActor = {}, maybeActor)`
  7. `getMedicineCategoryStats(actor)`
  8. `getMedicineCategoryAuditHistory(identifier, query = {}, actor)`
* **`backend/services/medicineService.js` (`10` Exports)**:
  1. `createMedicine(payload, actor, options = {})`
  2. `getMedicines(query = {}, actor)`
  3. `getMedicineById(identifier, actor)`
  4. `updateMedicine(identifier, payload, actor, options = {})`
  5. `updateMedicineStatus(identifier, payload, actor, options = {})`
  6. `getActiveMedicines(query = {}, actor)`
  7. `getMedicinesByCategory(categoryIdentifier, query = {}, actor)`
  8. `getMedicineStats(actor)`
  9. `getMedicineAuditHistory(identifier, query = {}, actor)`
  10. `resolveMedicineForPrescription(medicineIdentifier, options = {})` *(internal Step 8.4 helper supporting `{ actor, session, route }`; not exposed as an endpoint)*
* **`backend/utils/prescriptionServiceHelpers.js`**: Shared `httpError`, `escapeRegex`, `assertValidExternalSession`, retryable `withCatalogueTransaction`, verified `resolveCatalogueActor`, `recordCatalogueAudit`, and `computeFieldDiff`.

### Workflow Architecture

```mermaid
flowchart LR
    A["Admin Creates Category"] --> B["Admin Creates Medicine"]
    B --> C["Active Catalogue"]
    C --> D["Dentist Searches Medicine"]
    D --> E["Dentist Selects Medicine"]
    E --> F["Verified Medicine Snapshot (resolveMedicineForPrescription)"]
    F --> G["Prescription Draft Creation (Implemented Step 8.4)"]
```

### RBAC, Catalogue Identity & Concurrency Design
* **Service-Layer Authorization**: `resolveCatalogueActor()` loads authoritative `User` (`isActive: true`) and validates role parity (rejecting forged caller roles, `receptionist`, `patient`, and inactive accounts with `401`/`403`). Dentist callers require an active linked `Dentist` profile (`Dentist.userId`). Admin manages catalogue writes, inactive access, stats, and audits; Dentist reads active categories and active medicines under active categories only (`404` on inaccessible records, `403` on `isActive: false` overrides).
* **Delimiter Collision Policy**: To preserve `Medicine.catalogueIdentityKey` (`name|brand|manufacturer|form|strength`) and its unique index without altering historical index schemas, `medicineValidator.js` and `medicineService.js` explicitly reject literal `'|'` characters in `medicineName`, `brandName`, `manufacturer`, `customDosageFormDescription`, and `strength` (`400`).
* **Transaction & Concurrency Protection**: Write operations use sequential MongoDB snapshot transactions (`readConcern: 'snapshot'`, `writeConcern: 'majority'`) with bounded retry (`8` attempts) strictly for `WriteConflict`, `TransientTransactionError`, and `Counter` upsert races. Hidden `catalogueGuardVersion` fields (`select: false`, validator-forbidden) on `MedicineCategory` and `Medicine` serialize concurrent category deactivation against medicine creation, reactivation, category reassignment, and `resolveMedicineForPrescription` selection (`409` on conflict; never auto-deactivates medicines or auto-reactivates categories).
* **Active Filtering Before Pagination**: `getMedicines`, `getActiveMedicines`, and `getMedicinesByCategory` execute `$lookup` + `$match` (`category.isActive: true`) inside MongoDB aggregation **before** `$facet` `$count`/`$skip`/`$limit`, ensuring accurate pagination totals.
* **Historical Snapshot Protection & Auditability**: `updateMedicine` / `updateMedicineStatus` never alter historical `Prescription.medicines[].medicineSnapshot` or signed `signingSnapshot` objects, and no catalogue delete methods exist. Every state-changing mutation commits an atomic `PrescriptionAuditLog` entry (`changedFields`, sanitized `previousValues`/`newValues`) in the same transaction; unchanged updates/status requests act idempotently without spurious audit rows.

### Step 8.3 Verification Results & Deferred Items
* Command: `node --trace-warnings scripts/medicineCatalogueServiceTest.js` (`npm run test:step83`, `dental_care_test` verified via `MONGODB_URI_TEST` with `autoIndex: false, autoCreate: false`): **`7` test groups executed (`7 passed, 0 failed, 0 skipped`)**, **`100/100` mapped coverage requirements**, exit code **`0`**, zero leftover synthetic fixtures.
* **Remaining Deferred Items**: Signing/replacement/release workflows belong to Step 8.5. Catalogue and prescription controller/route mounting, PDF generation, API integration, and frontend work remain deferred to later steps.

---

## 27. Step 8.4 – Prescription Draft & Clinical Service (Implemented)

### Scope
Step 8.4 implements draft prescription creation and clinical service operations in `backend/services/prescriptionService.js`. The implementation verifies authenticated actors, patient/dentist relationships, clinical encounter ownership, active medicine catalogue records, optimistic concurrency, lifecycle immutability, privacy projections, transaction rollback, and prescription audit integrity.

### Service Exports (`14` Prescription Methods)
1. `createPrescription`
2. `getPrescriptions`
3. `getPrescriptionById`
4. `getPrescriptionsByPatient`
5. `getPrescriptionsByDentist`
6. `getMyPrescriptions`
7. `updatePrescription`
8. `addPrescriptionMedicine`
9. `updatePrescriptionMedicine`
10. `removePrescriptionMedicine`
11. `updateAllergyReview`
12. `cancelPrescription`
13. `getPrescriptionStats`
14. `getPrescriptionAuditHistory`

### Service Behavior
* Draft and consultation/session encounter creation captures the authoritative `Medicine` snapshot at selection time.
* Draft editing supports clinical headers and embedded medicines with unique instruction checks and optimistic `version` matching.
* Signed prescriptions block draft, medicine, allergy, and cancellation mutations.
* Dentist access is restricted to authored/authorized clinical care; patient access is limited to explicitly released snapshots.
* Admin, receptionist, and patient projections exclude private clinical notes and sensitive audit values.
* Write operations use snapshot transactions with majority write concern and bounded retry handling.
* State changes append atomic `PrescriptionAuditLog` records in the same transaction.

### Step 8.4 Verification Results
* Command: `node --trace-warnings scripts/prescriptionServiceTest.js` (`npm run test:step84`)
* Database: `dental_care_test` verified through `MONGODB_URI_TEST`; development database was not used.
* Verified executions after `1..140` coverage expansion:
  * **Prior Run (`task-3008`):** `7` test groups executed (`7` passed, `0` failed, `0` skipped); `140/140` mapped requirements; `115.58s`; exit code `0`.
  * **Final Sequential Regression Run (`task-3117`):** `7` test groups executed (`7` passed, `0` failed, `0` skipped); `140/140` mapped requirements; `133.11s`; exit code `0`.
* **Transaction rollback, authorization, optimistic concurrency, audit redaction, and disconnect-aware `cleanup(true)` verification passed.**
* Final residue audit: `0` synthetic users, dentists, patients, appointments, treatments, sessions, categories, medicines, prescriptions, and prescription audit records remain in `dental_care_test`.

### 45-Item Step 8.4 Final Implementation Report
1. Prescription service module implemented.
2. All 14 exported prescription service methods are present.
3. Consultation-only draft creation is implemented.
4. Treatment-session-linked draft creation is implemented.
5. Server-generated `DENT-RX-*` identifiers are verified.
6. One-to-many encounter linking is supported.
7. Patient/dentist encounter consistency is enforced.
8. Active patient and dentist profiles are required.
9. Treating-dentist authorization is enforced.
10. `status: 'draft'` is applied to new prescriptions.
11. Empty-medicine drafts are supported.
12. Medicine catalogue resolution occurs inside the transaction.
13. Historical medicine snapshots are built from verified catalogue records.
14. Embedded medicine instructions remain distinct and stable.
15. Exact duplicate normalized medicine instructions are rejected.
16. Draft clinical headers are updateable.
17. Diagnosis IDs are validated and unique.
18. Private clinical notes are excluded from normal projections.
19. `privateClinicalNotes` audit leakage is blocked.
20. Draft medicine items can be added.
21. Draft medicine items can be updated.
22. Draft medicine items can be removed.
23. Signed prescriptions reject medicine mutations.
24. Signed prescription clinical fields remain immutable.
25. Draft cancellation requires a reason.
26. Cancellation metadata is recorded.
27. Optimistic `version` matching is enforced.
28. Concurrent stale writes return `409`.
29. Allergy review updates are supported on drafts.
30. Signed, cancelled, superseded, and entered-in-error records are blocked from draft mutation.
31. Patient listings require ownership for patient actors.
32. Dentist listings are scoped to authorized care.
33. Admin and receptionist operational access follows service policy.
34. Patient reads expose only released snapshots.
35. Entered-in-error released prescriptions return an invalidation notice.
36. Pagination and sort/filter validation is implemented.
37. Regex search input is escaped.
38. Unsafe NoSQL operators and prototype-pollution payloads are rejected.
39. Prescription statistics are available through the service.
40. Prescription audit history is available through the service.
41. Audit values redact private clinical notes.
42. Audit entries are append-only in the model.
43. State-changing operations write audit records transactionally.
44. Counter/document rollback behavior is verified.
45. Test-database synthetic fixture cleanup is verified.



---

## 28. Phase 8 Step 8.5 – Prescription Signing, Amendments, Replacement & Patient Release Lifecycle Service

### Architecture Overview

* **Lifecycle Service Module:** `backend/services/prescriptionLifecycleService.js`
* **Combined Facade Re-export:** `backend/services/prescriptionService.js` exports all 14 Step 8.4 operations plus all 6 Step 8.5 lifecycle operations (`20` total operations).
* **Shared Domain Helpers:** `backend/utils/prescriptionDomainUtils.js` eliminates duplicate identifier resolution, optimistic concurrency guards, clinical header normalization, medicine snapshot building, audit logging, and transferred-treatment authorization between draft and post-signing lifecycle services.
* **Encounter & Catalogue Concurrency Guards:** `Appointment.js`, `Treatment.js`, `TreatmentSession.js` carry `prescriptionGuardVersion` (incremented atomically via `findOneAndUpdate` inside transactions in `validateClinicalEncounterForPrescription`), while `Medicine` and `MedicineCategory` carry `catalogueGuardVersion`.
* **Verification Suite:** `backend/scripts/prescriptionLifecycleServiceTest.js` (`npm run test:step85`), mapping `1..160` requirements across Groups A–H and synthetic Cleanup.

### Service Operations Implemented

1. **`signPrescription(identifier, payload, actor, options)`** – Verifies dentist role, draft ownership/active encounter (`authorizeDraftMutation`), optimistic `version`, non-empty medicines (`>= 1`), explicit `allergyReview.status === 'reviewed'` (blocking `'not_reviewed'` and `'information_unavailable'`), sequential live catalogue active status + route compatibility + zero formulation drift (`409` on mismatch), generates immutable `signingSnapshot` with `signingVersion = rx.version + 1`, transitions `draft -> signed`, saves via `.save({ session })`, and records transactional `sign` audit entry.
2. **`addPrescriptionAmendment(identifier, payload, actor, options)`** – Permits authoring dentist or current responsible dentist on active transferred `Treatment` to append immutable amendment records (`clarification`, `administrative_correction`, `replacement_reference`) to `signed` prescriptions with `isPatientFacing` defaulting to `false` and optional `patientFacingText`, preserving frozen clinical fields and `signingSnapshot`, and writing `PrescriptionAmendment` (`amend`) audit logs.
3. **`createReplacementPrescription(originalIdentifier, payload, actor, options)`** – Creates a new `draft` prescription linked via `replacesPrescriptionId` to a `signed` prescription without prematurely superseding the original, enforcing single active replacement uniqueness, re-validating encounters and live catalogue snapshots, resetting `allergyReview.status = 'not_reviewed'` for independent clinical review, and preserving patient clinical isolation (`privateClinicalNotes` not auto-copied).
4. **`signReplacementPrescription(replacementIdentifier, payload, actor, options)`** – Atomically verifies all signing preconditions on the replacement draft and transitions BOTH documents inside one MongoDB snapshot transaction: replacement `draft -> signed` and original `signed -> superseded` (`supersededByPrescriptionId`, `supersededAt`, `supersededBy`, `supersessionReason`), recording both `sign` and `supersede` audit logs.
5. **`markPrescriptionEnteredInError(identifier, payload, actor, options)`** – Transitions `signed -> entered_in_error` with mandatory `enteredInErrorReason`, `enteredInErrorBy`, `enteredInErrorAt`, preserving `signingSnapshot` history while surfacing safe clinical invalidation notice (`invalidated: true`) to patients without leaking internal reason strings.
6. **`releasePrescription(identifier, payload, actor, options)`** – Publishes append-only sanitized `patientFacingSnapshot` releases (`REL-*`) exclusively for active patients from `signingSnapshot` + `isPatientFacing === true` amendments only, redacting private/internal clinical fields and rejecting repeat releases (`409`) when neither `signingVersion` nor patient-facing amendment count changed.

### Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> draft: createPrescription / createReplacementPrescription
    draft --> cancelled: cancelPrescription
    draft --> signed: signPrescription / signReplacementPrescription
    signed --> signed: addPrescriptionAmendment / releasePrescription
    signed --> superseded: signReplacementPrescription
    signed --> entered_in_error: markPrescriptionEnteredInError
    cancelled --> [*]
    superseded --> [*]
    entered_in_error --> [*]
```

### Clinical Signing Verification & Formulation Drift Flow

```mermaid
flowchart TD
    A["signPrescription Call"] --> B["Resolve Dentist Actor & Load Draft Rx"]
    B --> C{"Draft Status & Version Match?"}
    C -- No --> C1["Reject 409/400"]
    C -- Yes --> D["authorizeDraftMutation + Encounter Guard Inc"]
    D --> E{"Medicines >= 1 & allergyReview === 'reviewed'?"}
    E -- No --> E1["Reject 409 Conflict"]
    E -- Yes --> F["Sequential Catalogue Verification & Formulation Drift Check"]
    F --> G{"Drift or Inactive Found?"}
    G -- Yes --> G1["Reject 409 Conflict"]
    G -- No --> H["Build Immutable signingSnapshot & signingVersion"]
    H --> I["Save Signed Rx & Write Audit Log in Transaction"]
```

### Atomic Replacement & Supersession Sequence

```mermaid
sequenceDiagram
    participant D as Dentist Actor
    participant S as PrescriptionLifecycleService
    participant DB as MongoDB Transaction
    participant A as PrescriptionAuditLog
    D->>S: createReplacementPrescription(originalId, payload)
    S->>DB: Verify original === signed & no active replacement
    DB-->>S: Create draft with replacesPrescriptionId, allergyReview=not_reviewed
    D->>S: updateAllergyReview(replacementId, 'reviewed')
    D->>S: signReplacementPrescription(replacementId, payload)
    S->>DB: Validate replacement medicines, allergy & encounters
    S->>DB: Save replacement (status='signed', signingSnapshot)
    S->>DB: Save original (status='superseded', supersededByPrescriptionId)
    S->>A: Write atomic 'sign' + 'supersede' audit entries
    DB-->>D: Commit or atomic full rollback
```

### Patient Release Sanitization & Redaction Flow

```mermaid
flowchart TD
    R["releasePrescription Call"] --> S["Verify Signed Status, Dentist Auth & Active Patient"]
    S --> D{"New signingVersion or New isPatientFacing Amendment?"}
    D -- No --> D1["Reject 409 Duplicate Release"]
    D -- Yes --> F["Extract Base signingSnapshot Medicines & Guidance"]
    F --> A["Filter Amendments Where isPatientFacing === true"]
    A --> T["Strip privateClinicalNotes, allergyReview.clinicalNotes, authoredBy, reason"]
    T --> P["Push patientReleaseSnapshots Entry & Save Inside Transaction"]
```

### Post-Transfer Authorization Decision Matrix

```mermaid
flowchart TD
    Q["Lifecycle Request by Dentist"] --> T{"Prescription Status"}
    T -- draft --> D["Require Authoring Dentist === Caller AND Active Encounter Match"]
    T -- signed --> S{"Caller === Authoring Dentist OR Active Linked Treatment.dentistId?"}
    D -- True --> OK1["Authorize Draft Sign"]
    D -- False --> DENY1["Reject 403 Forbidden"]
    S -- True --> OK2["Authorize Amend / Replace / Invalidate / Release"]
    S -- False --> DENY2["Reject 403 Forbidden"]
```

### Transaction Rollback & Concurrency Guard Architecture

```mermaid
flowchart TD
    TX["withCatalogueTransaction"] --> M["Mongoose Session Snapshot + Majority Write Concern"]
    M --> G1["Counter Allocation / Version Check (optimisticConcurrency)"]
    G1 --> G2["Encounter & Catalogue prescriptionGuardVersion / catalogueGuardVersion $inc"]
    G2 --> G3["Prescription.save({ session })"]
    G3 --> G4["PrescriptionAuditLog.create({ session })"]
    G4 -- Any Error / Conflict --> RB["Abort Transaction & Preserve Original State"]
    G4 -- Success --> CM["Commit Atomically"]
```

### Clinical & Security Boundaries

* Service-layer enforcement does not execute external PDF rendering, pharmacy transmission, e-signature PKI certificates, WhatsApp/email dispatch, billing, or HTTP controller routing (reserved for Step 8.6+).
* Application-level immutability hooks (`pre('save')`, query middleware, `bulkWrite` guards) protect Mongoose model operations but cannot block raw MongoDB driver operations bypassing Mongoose or external privileged DB clients; production database users should be configured with least privilege.
* Patient views never expose raw `privateClinicalNotes`, internal `allergyReview.clinicalNotes`, amendment `reason`, internal non-patient-facing amendments, `cancellationReason`, `supersessionReason`, or `enteredInErrorReason`.
* `createReplacementPrescription` defaults transferred-treatment replacements (when encounters are omitted by a receiving responsible dentist) to the active transferred `treatmentId` so prior dentist initial appointments are never misattributed.

### Step 8.5 & Final Regression Verification Results

* **Step 8.5 Lifecycle Suite (`task-3081`, `node --trace-warnings scripts/prescriptionLifecycleServiceTest.js`):**
  * Database: `dental_care_test` (`MONGODB_URI_TEST`)
  * **9 test groups executed: 9 passed, 0 failed, 0 skipped**
  * **160/160 mapped coverage requirements verified**
  * Duration: `215.93s` | Exit code: `0`
* **Sequential Phase 8 Regression Verification:**
  * `test:step81` (`task-3117`): `12/12` groups passed (`0` failed, `0` skipped) | `70/70` reqs | `10.48s` | Exit code: `0`
  * `test:step82` (offline): `9/9` groups passed (`0` failed, `0` skipped) | `120/120` reqs | `ReadyState: 0` | Exit code: `0`
  * `test:step83` (`task-3117`): `7/7` groups passed (`0` failed, `0` skipped) | `100/100` reqs | `68.05s` | Exit code: `0`
  * `test:step84` (`task-3117`): `7/7` groups passed (`0` failed, `0` skipped) | `140/140` reqs | `133.11s` | Exit code: `0`
  * `test:step85` (`task-3081`): `9/9` groups passed (`0` failed, `0` skipped) | `160/160` reqs | `215.93s` | Exit code: `0`
  * **Cumulative Phase 8 Verified Total:** `44/44` test groups passed (`0` failed, `0` skipped), **`590/590`** mapped coverage requirements.
* **Complete Phase 7 Master Regression (`task-3123`, `node --trace-warnings scripts/fullTreatmentTest.js`):**
  * **182/182 test groups passed (`0` failed, `0` skipped)** (`28` Phase 6 + `18` Treatment + `40` Dental Chart + `40` Treatment Session + `40` REST API + `16` Security/Workflow)
  * **175/175 Phase 7 coverage requirements verified**
  * **36/36 Treatment Management endpoints verified** (`19` Treatment + `9` Dental Chart + `8` Treatment Session)
  * Duration: `249.56s` internal (`250.14s` wall) | Exit code: `0`
* **Express Route Inventory & Discrepancy Resolution:**
  * Mounted API routers: `10` (`/api/health`: 1, `/api/auth`: 5, `/api/patients`: 6, `/api/dentists`: 6, `/api/appointments`: 11, `/api/dental-services`: 14, `/api/service-categories`: 6, `/api/treatments`: 19, `/api/dental-charts`: 9, `/api/treatment-sessions`: 8) + root `GET /` = `86` total route entries.
  * Phase 7 Treatment Management routes: **36** (`19 + 9 + 8`). The earlier `50` figure came from an inspection regex also matching the `14` Phase 6 `/api/dental-services` routes (`36 + 14 = 50`).
  * Phase 8 production REST routes mounted: **0** (reserved for Step 8.6).
* **Infrastructure Interruptions & Database Cleanup Evidence:**
  * Dynamic ISP outbound IP rotation (`157.32.36.125` -> `1.38.94.53` -> `157.32.36.211`) interrupted `task-3046` (pre-connection Atlas whitelist rejection) and `task-3087` (`tlsv1 alert internal error` / SSL alert 80). Both interrupted runs (`a882b56f-d33` from `task-3087` and `369dc02c-c16` from `2026-12-03`) were positively identified by exact `runId`/`_id` and removed, and `cleanup(true)` was hardened to fail if disconnected during verification.
  * Final read-only `dental_care_test` audit confirmed `0` current-run synthetic fixtures across users, dentists, patients, medicine categories, medicines, prescriptions, and prescription audit logs, while preserving shared `Counter` sequences (`prescriptionId: 154`, `medicineId: 99`, `medicineCategoryId: 99`) and pre-existing baseline records.
  * Offline static verification: `26/26` JS files passed `node --check`, `20` `prescriptionService` exports, `6` `prescriptionLifecycleService` exports, `Mongoose ReadyState: 0`, zero duplicate index warnings, zero `OverwriteModelError`, `git diff --check` exit code `0`.

### Step 8.5 Acceptance Status
* **Status:** Step 8.1 through Step 8.5 service-layer and model implementation is verified and ready for **Step 8.6 (Controllers and REST API Routes)**.


---

## 29. Phase 8 Step 8.6 – Prescription Controllers, REST API Routes & HTTP Integration Verification

### Implemented Files & Architecture

* **Controller Helpers:** `backend/utils/prescriptionControllerHelpers.js` (`checkValidation`, `formatPagination`, `actorFromReq`).
* **Controllers:**
  * `backend/controllers/medicineCategoryController.js` (`8` handlers)
  * `backend/controllers/medicineController.js` (`9` handlers; `resolveMedicineForPrescription` strictly omitted)
  * `backend/controllers/prescriptionController.js` (`20` handlers matching `prescriptionService.js` exports)
* **Routes Mounted on `backend/app.js`:**
  * `/api/medicine-categories` (`backend/routes/medicineCategoryRoutes.js`) – `8` endpoints
  * `/api/medicines` (`backend/routes/medicineRoutes.js`) – `9` endpoints
  * `/api/prescriptions` (`backend/routes/prescriptionRoutes.js`) – `20` endpoints
* **HTTP Validation & Optimistic Concurrency Contracts:**
  * `DELETE /api/prescriptions/:id/medicines/:medicineItemId` accepts expected `version` via either validated `?version=` query string OR JSON `{ version }` request body, rejecting dual/conflicting sources or missing versions with `400 Bad Request`.
  * `POST /api/prescriptions/:id/sign-replacement` enforces BOTH `version` (replacement draft version) AND `originalVersion` (original signed prescription version) via `signReplacementPrescriptionValidator`, returning `409 Conflict` if either version is stale.
  * `GET /api/prescriptions/:id` validates `?includePrivateNotes=true|false` strictly while service-layer role gating guarantees only the authoring dentist ever sees `privateClinicalNotes`.

### Express Application Route Inventory

* **Mounted `/api/*` Routers:** `13` (`10` preserved Phase 1–7 routers + `3` Phase 8 routers)
* **Total Route Entries (including root `GET /`):** `123` (`86` existing + `37` Phase 8)
* **Phase 7 Treatment Management Routes Preserved:** `36` (`19` Treatment, `9` Dental Chart, `8` Treatment Session)
* **Phase 8 Production Routes:** `37` (`8` Medicine Category, `9` Medicine, `20` Prescription; generic prescription status mutation and physical prescription deletion omitted)

### Step 8.6 & Cumulative Verification Results

* **Step 8.6 HTTP API Suite (`task-3310`, `npm run test:step86` / `node --trace-warnings scripts/prescriptionApiTest.js`):**
  * **7/7 test groups passed (`0` failed, `0` skipped)**
  * **180/180 mapped coverage requirements verified**
  * Duration: `153.01s` | Exit code: `0`
* **Post-Step 8.6 Sequential Phase 8 Regression (`task-3287`):**
  * `test:step85`: `9/9` (`160/160`, `139.03s`, exit `0`)
  * `test:step84`: `7/7` (`140/140`, `130.61s`, exit `0`)
  * `test:step83`: `7/7` (`100/100`, `71.69s`, exit `0`)
  * `test:step82`: `9/9` (`120/120`, `2.03s`, `ReadyState: 0`, exit `0`)
  * `test:step81`: `12/12` (`70/70`, `10.63s`, exit `0`)
* **Cumulative Phase 8 Verified Total (Steps 8.1–8.6):** **`51/51` test groups passed (`0` failed, `0` skipped), `770/770` mapped coverage requirements**.
* **Phase 7 Master Regression (`task-3292`, `node --trace-warnings scripts/fullTreatmentTest.js`):**
  * **`182/182` test groups passed (`0` failed, `0` skipped), `175/175` Phase 7 coverage requirements, `36/36` Phase 7 endpoints**, duration `352.95s` internal (`353.52s` wall), exit code `0`.
* **Acceptance Status:** Step 8.6 Controllers & REST APIs are implemented and verified (`COMPLETE`).

---

## 30. Step 8.7 – Prescription PDF Generation Module

Step 8.7 delivers on-demand, snapshot-backed A4 portrait Prescription PDF generation for authorized clinical users (`Dentist`) and authorized patients (`Patient`) using `pdfkit` (`^0.21.0`), strict input allowlisting, historical snapshot rendering, and read-only delivery.

### Architecture & Separation of Responsibilities

```mermaid
flowchart TD
    R["prescriptionRoutes.js (GET /:id/pdf & /:id/patient-pdf)"] --> V["prescriptionPdfValidator.js (strict ID + allowlisted disposition)"]
    V --> C["prescriptionController.js (PDF binary response & security headers)"]
    C --> S["prescriptionPdfService.js (RBAC, lifecycle policy, snapshot extraction)"]
    S --> A["prescriptionAccessUtils.js (profile + encounter authorization & transformPrivateFields)"]
    S --> CFG["prescriptionPdfConfig.js (clinic settings, asset path guard, font resolver)"]
    S --> T["prescriptionPdfTemplate.js (A4 PDFKit renderer & pagination)"]
```

### Clinical Prescription PDF Flow (`GET /api/prescriptions/:id/pdf`)

```mermaid
sequenceDiagram
    participant DentistClient as Authenticated Dentist
    participant Router as prescriptionRoutes / Validator
    participant PdfSvc as prescriptionPdfService
    participant DB as MongoDB (dental_care)
    participant Renderer as prescriptionPdfTemplate (PDFKit)

    DentistClient->>Router: GET /api/prescriptions/:id/pdf?disposition=attachment
    Router->>PdfSvc: generatePrescriptionPdf(id, actor)
    PdfSvc->>DB: Resolve User + Dentist + Prescription + Treatment + Replacement Ref
    PdfSvc->>PdfSvc: Enforce role=dentist, active profile, clinical care/ownership
    PdfSvc->>PdfSvc: Reject draft/cancelled (409), build data from signingSnapshot + amendments
    PdfSvc->>Renderer: renderPrescriptionPdfBuffer(clinicalData)
    Renderer-->>PdfSvc: In-memory A4 PDF Buffer
    PdfSvc-->>DentistClient: 200 application/pdf (Cache-Control: private, no-store, nosniff)
```

### Patient Prescription PDF Flow (`GET /api/prescriptions/:id/patient-pdf`)

```mermaid
sequenceDiagram
    participant PatientClient as Authenticated Patient
    participant Router as prescriptionRoutes / Validator
    participant PdfSvc as prescriptionPdfService
    participant DB as MongoDB (dental_care)
    participant Renderer as prescriptionPdfTemplate (PDFKit)

    PatientClient->>Router: GET /api/prescriptions/:id/patient-pdf
    Router->>PdfSvc: generatePatientPrescriptionPdf(id, actor)
    PdfSvc->>DB: Resolve User + Patient + Prescription
    PdfSvc->>PdfSvc: Enforce role=patient, active profile, own prescription only
    PdfSvc->>PdfSvc: Require non-empty patientReleaseSnapshots (else 404 Not Found)
    alt Status is entered_in_error or superseded
        PdfSvc->>PdfSvc: Build notice-only payload (no medicines, no internal reasons/refs)
    else Status is signed
        PdfSvc->>PdfSvc: Extract latest patientFacingSnapshot + released patientFacingAmendments
    end
    PdfSvc->>Renderer: renderPrescriptionPdfBuffer(patientData)
    Renderer-->>PdfSvc: In-memory A4 PDF Buffer
    PdfSvc-->>PatientClient: 200 application/pdf (patient-prescription-DENT-RX-*.pdf)
```

### Snapshot Isolation & Notice-Only Policy

```mermaid
flowchart TD
    Q["Authorized Request for Prescription PDF"] --> AUD{"Audience Role"}
    AUD -- "Dentist (Clinical /pdf)" --> ST1{"Status"}
    ST1 -- "draft / cancelled" --> E409["409 Conflict"]
    ST1 -- "signed / superseded / entered_in_error" --> CLIN["Render signingSnapshot + clinical amendments + status banner"]
    AUD -- "Patient (/patient-pdf)" --> REL{"Has patientReleaseSnapshots?"}
    REL -- "No" --> E404["404 Not Found"]
    REL -- "Yes" --> ST2{"Status"}
    ST2 -- "signed" --> PAT["Render latest patientFacingSnapshot + released patientFacingAmendments"]
    ST2 -- "superseded / entered_in_error" --> NOTICE["Render notice-only PDF (zero medicines, zero internal reasons)"]
```

### Multilingual Font & Path-Safety Pipeline

```mermaid
flowchart LR
    BUNDLED["backend/assets/fonts/ (Open-Source TTF if supplied)"] --> CHK{"Exists on Disk?"}
    CHK -- "Yes" --> USE["Register Regular + Bold Fonts in PDFKit"]
    CHK -- "No" --> WIN["Windows Fallback: C:/Windows/Fonts/Nirmala.ttf + NirmalaB.ttf"]
    WIN -- "Exists" --> USE
    WIN -- "Missing (e.g. Linux container)" --> HELV["Fallback: Built-in Helvetica / Helvetica-Bold (Latin only)"]
```

### Implemented Step 8.7 Files & Contracts

* **`backend/config/prescriptionPdfConfig.js`:** Defines `TIMEZONE = 'Asia/Kolkata'`, safe non-fabricated `OPTIONAL_CLINIC_SETTINGS` (`clinicName: 'Dental Care'`), `resolveSafeLocalLogoPath()` restricting optional local image paths strictly inside `backend/assets/`, and `resolveFontConfig()`.
* **`backend/utils/prescriptionPdfTemplate.js`:** Pure in-memory A4 (`595.28 x 841.89` pt) PDFKit renderer with teal clinical branding, IST date/time formatting via `moment-timezone`, continuation page banners (`Rx – PRESCRIBED MEDICINES (CONTINUED)`), flow-based long section rendering (`totalH > 620`), neutral electronic approval notice (`application-level clinical approval; not a PKI-certified digital signature`), neutral allergy status phrasing (never claiming `No Known Allergies`), buffered bottom footers (`Page i of N`), and zero external HTTP requests or temporary files.
* **`backend/services/prescriptionPdfService.js`:** Exports `getAuthorizedPrescriptionPdfData`, `generatePrescriptionPdf`, `generatePatientPrescriptionPdf`, `buildPrescriptionPdfFilename`, and `validatePdfSnapshot`. Preserves all `20` existing `prescriptionService.js` exports and all `6` `prescriptionLifecycleService.js` exports without altering clinical write workflows.
* **`backend/validators/prescriptionPdfValidator.js`:** Validates `:id` (24-char ObjectId or `DENT-RX-XXXXXX`), blocks NoSQL `$`/`.`/`\0`/`__proto__`/`constructor`/`prototype` keys across query strings (`req.originalUrl`) and parsed objects, and strictly allowlists only optional `disposition` (`inline` | `attachment`).
* **`backend/controllers/prescriptionController.js` & `backend/routes/prescriptionRoutes.js`:** Expose `GET /api/prescriptions/:id/pdf` (Dentist only) and `GET /api/prescriptions/:id/patient-pdf` (Patient only) with `Content-Type: application/pdf`, sanitized `Content-Disposition`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, and exact `Content-Length`.

### Audit Policy, Font Licensing & Unicode Limitations

* **Audit Logging Policy (Read-Only PDF Delivery):** `PrescriptionAuditLog.js` (`AUDIT_ACTIONS`) does not currently include a PDF download action. Step 8.7 intentionally treats PDF downloads as strictly read-only operations: neither `Prescription.version`, `signingSnapshot`, `patientReleaseSnapshots`, encounter states, nor `PrescriptionAuditLog` records are mutated during PDF downloads. Dedicated download auditing should be introduced only when `AUDIT_ACTIONS` is explicitly extended in a future step.
* **Font Licensing & Container Deployment:** On Windows development hosts, `prescriptionPdfConfig.js` resolves `C:/Windows/Fonts/Nirmala.ttf` and `NirmalaB.ttf` (Microsoft Nirmala UI) to avoid bundling licensed Windows fonts in Git or npm packages. For Linux/Docker production deployments requiring Gujarati (`ગુજરાતી`), Hindi (`हिन्दी`), or broader Unicode scripts, place redistributable open-source fonts (e.g., Google Noto Sans / Noto Sans Gujarati / Noto Sans Devanagari `.ttf`) into `backend/assets/fonts/`.
* **Indic Shaping Limitation (`fontkit`):** PDFKit embeds glyphs via `fontkit`, which handles basic OpenType GSUB/GPOS substitutions and embeds Unicode `ToUnicode` CMap entries (verified across English, Gujarati, and Hindi strings with `0` missing `.notdef` glyphs), but does not perform full HarfBuzz Universal Shaping Engine (USE) complex Indic conjunct/reordrant shaping across arbitrary mixed-script runs.

### Express Application Route Inventory (Post-Step 8.7)

* **Mounted `/api/*` Routers:** `13` (`10` Phase 1–7 routers + `3` Phase 8 routers)
* **Total Route Entries (including root `GET /`):** `125` (`86` Phase 1–7 + `39` Phase 8)
* **Phase 7 Treatment Management Routes Preserved:** `36` (`19` Treatment, `9` Dental Chart, `8` Treatment Session)
* **Phase 8 Production Routes:** `39` (`8` Medicine Category, `9` Medicine, `22` Prescription including `GET /:id/pdf` and `GET /:id/patient-pdf`)

### Step 8.7 & Full Regression Verification Results (`dental_care_test`)

* **Step 8.7 PDF Suite (`task-3513`, `npm run test:step87` / `node --trace-warnings scripts/prescriptionPdfTest.js`):**
  * **`7/7` test groups passed (`0` failed, `0` skipped)** | **`120/120` mapped coverage requirements** | Duration: `79.74s` | Exit code: `0`
* **Post-Step 8.7 Sequential Phase 8 Regression (`task-3527`):**
  * `npm run test:step86`: `7/7` (`180/180`, `107.67s`, exit `0`)
  * `npm run test:step85`: `9/9` (`160/160`, `100.29s`, exit `0`)
  * `npm run test:step84`: `7/7` (`140/140`, `108.29s`, exit `0`)
  * `npm run test:step83`: `7/7` (`100/100`, `75.58s`, exit `0`)
  * `npm run test:step82`: `9/9` (`120/120`, `2.99s`, `ReadyState: 0`, exit `0`)
  * `npm run test:step81`: `12/12` (`70/70`, `15.61s`, exit `0`)
* **Cumulative Phase 8 Verified Total (Steps 8.1–8.7):** **`58/58` test groups passed (`0` failed, `0` skipped), `890/890` mapped coverage requirements**.
* **Phase 7 Master Regression (`task-3532`, `node --trace-warnings scripts/fullTreatmentTest.js`):**
  * **`182/182` test groups passed (`0` failed, `0` skipped), `175/175` Phase 7 coverage requirements, `36/36` Phase 7 endpoints**, duration `541.34s` internal (`541.91s` wall), exit code `0`.
* **Security & Dependency Audit (`npm audit`):**
  * `pdfkit@^0.21.0` installed cleanly with `0` newly introduced advisories.
  * `npm audit --omit=dev` (exit `1`): `2 critical` pre-existing advisories in `mongodb` (`mongoose` dependency tree).
  * `npm audit` (exit `1`): `4` pre-existing advisories (`2 moderate` `minimatch` via `nodemon`, `2 critical` `mongodb` via `mongoose`).
* **Database Cleanup Audit (`dental_care_test`):** Confirmed `0` remaining synthetic Step 8.7 or earlier S81–S87/P7Api test fixtures across `users`, `dentists`, `patients`, `appointments`, `treatments`, `treatmentsessions`, `medicinecategories`, `medicines`, `prescriptions`, and `prescriptionauditlogs`, with all shared `Counter` documents preserved intact.
* **Acceptance Status:** Step 8.7 Prescription PDF Generation Module is verified (`COMPLETE`).

---

## 31. Step 8.8 – Security Hardening, Dependency Migration, PDF Remediation & Final Acceptance (`COMPLETE`)

* **Dependency & Advisory Remediation:** Upgraded `mongoose` (`8.24.10` → `9.13.3`) bringing `mongodb@7.9.1`, resolving `GHSA-qmhq-mh7j-xr7c` (Critical) and `GHSA-77w5-j825-v4qm` (High). `npm audit --omit=dev` exits `0` with `0` production vulnerabilities (`task-4399`). Dev-only `nodemon@3.1.14` retains transitive `minimatch@10.2.6` (`GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`). Unused `pdfkit` (`fontkit`) uninstalled cleanly (`12` packages removed).
* **Mongoose 9 Compatibility:** Migrated 6 legacy callback-`next()` pre-hooks (`DentalChart.js`, `DentalService.js`, `Dentist.js`, `Patient.js`, `ServiceCategory.js`, `User.js`), added explicit `{ updatePipeline: true }` strictly on Counter pipelines (`MedicineCategory.js`, `Medicine.js`, `Prescription.js`, `TreatmentSession.js`) and immutability pipeline probes, and replaced `{ new: true }` with `{ returnDocument: 'after' }` across models/services/utils (`0` remaining `{ new: true }`).
* **Multilingual PDF Rendering Remediation:** Replaced PDFKit/`Nirmala.ttf` with hardened local Chromium (`playwright-core@1.65.2`) + SIL OFL-1.1 `@fontsource/noto-sans` (`5.3.1`), `@fontsource/noto-sans-gujarati` (`5.3.1`), and `@fontsource/noto-sans-devanagari` (`5.3.2`), plus canonical `realpathSync` asset validation (`<= 2 MB`), `15 MB` PDF cap, strict CSP, `javaScriptEnabled: false`, `offline: true`, HTML escaping + bidi override neutralization, active Chromium sandbox, and `422`/`503` fail-safe rejections. Visually verified Gujarati and Devanagari conjunct shaping (`clinical_multilingual.pdf` `59,684` B; `patient_entered_in_error_notice.pdf` `39,176` B).
* **Contract & Recovery Hardening:** Enforced mandatory `originalVersion` (`>= 0` integer; `0` -> `409` stale version conflict, missing/negative/float -> `400`) in `prescriptionLifecycleService.signReplacementPrescription`, added `scripts/phase8SecurityWorkflowTest.js` (`test:step88`), `scripts/fullPrescriptionTest.js` (`test:phase8` with per-suite Atlas preflight, expanded network/cleanup abort propagation, and child-tree cleanup), `scripts/mongoose9MigrationRegressionTest.js` (`test:migration`), shared crash-safe fixture tracker `scripts/_fixtureManifest.js` across Steps `8.1`, `8.3`–`8.8`, and `migration`, `scripts/prescriptionPdfVisualTest.js`, and `docs/phase8-security-verification.md`.
* **Final Verified Execution Results (All Executed Sequentially Against `dental_care_test`):**
  * **Phase 8 Master Suite (`npm run test:phase8`, `task-4331`):** **`66/66` groups passed (`0` failed, `0` skipped), `1090/1090` mapped requirements**, `915.77s` runner (`938.63s` wall), exit `0` — Step `8.1` (`12/12`, `70/70`, `33.14s`), Step `8.2` (`9/9`, `120/120`, `2.85s`), Step `8.3` (`7/7`, `100/100`, `60.29s`), Step `8.4` (`7/7`, `140/140`, `104.81s`), Step `8.5` (`9/9`, `160/160`, `138.09s`), Step `8.6` (`7/7`, `180/180`, `248.96s`), Step `8.7` (`7/7`, `120/120`, `103.63s`), Step `8.8` (`8/8`, `200/200`, `224s`, incl. 48-operation HTTP workflow and all 20 concurrency races).
  * **Phase `1`–`6` Migration Regression (`npm run test:migration`, `task-4388`):** **`6/6` passed (`0` failed)**, `50.83s`, exit `0`.
  * **Phase 7 Master Regression (`node --trace-warnings scripts/fullTreatmentTest.js`, `task-4393`):** **`182/182` passed (`0` failed, `0` skipped), `175/175` requirements, `36/36` endpoints**, `412.88s` runner (`413.48s` wall), exit `0`.
* **Final Residue, Inventory & Acceptance Status:**
  * Post-run read-only audit of `dental_care_test`: `0` current-run or interrupted-run (`task-4032`, `task-4095`, `task-4123`, `task-4255`, `task-4314`) synthetic residue; `0` files in `scratch/fixture_manifests/`; baseline `2` `step74` users, `1` session, `1` chart, `47` chart revisions, and `86` counters preserved intact.
  * Offline route/service inventory: `mongoose.connection.readyState === 0`, `13` mounted routers, `125` total routes, `39` Phase 8 endpoints, `36` Phase 7 endpoints, `20` `prescriptionService` exports, `6` lifecycle exports, `5` PDF exports; `63` JS files passed `node --check`; `git diff --check` exited `0`.
  * **Acceptance Status:** **COMPLETE** (see `docs/phase8-security-verification.md` Section 10 for detailed evidence and operational limitations).
