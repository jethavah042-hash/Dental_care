# Phase 8 – Database Design Documentation

Complete schema, index, transaction, optimistic concurrency, and Mongoose `9.13.3` / MongoDB driver `7.9.1` immutability reference for all four Phase 8 collections in [MedicineCategory.js](../models/MedicineCategory.js), [Medicine.js](../models/Medicine.js), [Prescription.js](../models/Prescription.js), and [PrescriptionAuditLog.js](../models/PrescriptionAuditLog.js).

---

## 1. Entity Relationship Diagram

```mermaid
erDiagram
    User ||--o| Patient : "userId"
    User ||--o| Dentist : "userId"
    User ||--o{ MedicineCategory : "createdBy"
    User ||--o{ Medicine : "createdBy"
    User ||--o{ Prescription : "createdBy / signedBy"
    User ||--o{ PrescriptionAuditLog : "performedBy"

    MedicineCategory ||--o{ Medicine : "categoryId"
    Patient ||--o{ Prescription : "patientId (immutable)"
    Dentist ||--o{ Prescription : "dentistId (immutable)"
    Appointment ||--o{ Prescription : "appointmentId (optional)"
    Treatment ||--o{ Prescription : "treatmentId (optional)"
    TreatmentSession ||--o{ Prescription : "treatmentSessionId (optional)"
    Prescription ||--o| Prescription : "replacesPrescriptionId / supersededByPrescriptionId"
    Prescription ||--o{ PrescriptionAuditLog : "prescriptionId"
```

---

## 2. Shared Atomic Counter Integration (`counters`)

All ID counters reuse Phase 1–7 `Counter` (`_id`, `seq`) with Mongoose `9.13.3` explicit `{ updatePipeline: true }`, `{ returnDocument: 'after' }`, and session binding (`$locals.*IdAllocated` + `allocatedSessionRef` prevent double increments across repeated `validate()` calls; aborted MongoDB transactions automatically roll back `Counter.seq`):

| Counter `_id` | Model | Public ID Format | Regex Validation |
|---|---|---|---|
| `medicineCategoryId` | `MedicineCategory` | `MED-CAT-000001` (`padStart(6, '0')`) | `/^MED-CAT-\d{6,}$/i` |
| `medicineId` | `Medicine` | `MED-000001` (`padStart(6, '0')`) | `/^MED-\d{6,}$/i` |
| `prescriptionId` | `Prescription` | `DENT-RX-000001` (`padStart(6, '0')`) | `/^DENT-RX-\d{6,}$/i` |

---

## 3. Collection 1: `medicinecategories` (`MedicineCategory`)

Schema options: `{ timestamps: true, strict: 'throw' }`.

| Field | Type | Required | Default | Validation / Constraint | Ref | Immutable | Indexes | Description |
|---|---|---|---|---|---|---|---|---|
| `categoryId` | String | Yes | Auto (`MED-CAT-*`) | Unique | — | Yes | `uniqueMedicineCategoryId` | Server-generated public category ID |
| `categoryName` | String | Yes | — | Trimmed whitespace-collapsed, `2–100` chars | — | No | — | Display category name |
| `normalizedName` | String | Yes | Auto | Lowercase trimmed single-spaced | — | No | `uniqueMedicineCategoryNormalizedName` | Case-insensitive duplicate key |
| `slug` | String | Yes | Auto | Lowercase slug + SHA-1 6-hex disambiguator on punctuation collision | — | No | `uniqueMedicineCategorySlug` | URL-safe unique slug |
| `description` | String | No | — | `<= 1000` chars | — | No | — | Administrative description |
| `displayOrder` | Number | No | `0` | Integer `>= 0` (`Number.isSafeInteger`) | — | No | `medCategoryActiveOrderIdx` | UI dropdown ordering |
| `isActive` | Boolean | No | `true` | Boolean | — | No | `medCategoryActiveOrderIdx` | Soft-active status |
| `createdBy` | ObjectId | Yes | — | Valid ObjectId | `User` | Yes | — | Creating admin user |
| `updatedBy` | ObjectId | No | — | Valid ObjectId | `User` | No | — | Last updating admin |
| `deactivatedAt` | Date | No | Auto when inactive | Date | — | No | — | Deactivation timestamp |
| `deactivatedBy` | ObjectId | No | — | Valid ObjectId | `User` | No | — | Deactivating admin |
| `deactivationReason` | String | No | — | `<= 500` chars | — | No | — | Audit reason |
| `catalogueGuardVersion` | Number | No | `0` | `select: false` | — | No | — | Internal tx write-lock field |

---

## 4. Collection 2: `medicines` (`Medicine`)

Schema options: `{ timestamps: true, strict: 'throw' }`. Stores catalogue metadata only.

| Field | Type | Required | Default | Validation / Constraint | Ref | Immutable | Indexes | Description |
|---|---|---|---|---|---|---|---|---|
| `medicineId` | String | Yes | Auto (`MED-*`) | Unique | — | Yes | `uniqueMedicineId` | Server-generated public ID |
| `medicineName` | String | Yes | — | `2–200` chars, no `|` | — | No | — | Display medicine name |
| `genericName` | String | No | — | `<= 200` chars | — | No | — | Generic ingredient summary |
| `brandName` | String | No | — | `<= 200` chars, no `|` | — | No | — | Brand name |
| `manufacturer` | String | No | — | `<= 200` chars, no `|` | — | No | — | Manufacturer name |
| `categoryId` | ObjectId | Yes | — | Active category validated in service | `MedicineCategory` | No | `medicineCategoryActiveIdx` | Linked category |
| `description` | String | No | — | `<= 2000` chars | — | No | — | Reference notes |
| `dosageForm` | String | Yes | — | Enum (15 values), lowercase | — | No | `medicineDosageFormActiveIdx` | Tablet, capsule, syrup, etc. |
| `customDosageFormDescription` | String | Cond. | — | Required (`<= 200`, no `|`) when `dosageForm === 'other'` | — | No | — | Custom form label |
| `strength` | String | Yes | — | `1–120` chars, no `|` | — | No | — | Reference strength display |
| `composition` | `[SubSchema]` | No | `undefined` | `<= 20` items: `{ ingredientName (1-150), strengthDescription (1-100) }` (`_id: false, strict: 'throw'`) | — | No | — | Active ingredient breakdown |
| `supportedRoutes` | `[String]` | Yes | — | `1–6` unique enum routes (`oral`, `topical`, `dental_local`, `rinse`, `injectable`, `other`) | — | No | — | Valid routes for prescribing |
| `otherRouteDescription` | String | Cond. | — | Required (`<= 200`) if `'other'` in `supportedRoutes` | — | No | — | Custom route label |
| `generalInstructions`, `precautions`, `contraindicationNotes` | String | No | — | Each `<= 2000` chars | — | No | — | Catalogue reference notes |
| `storageInstructions` / `referenceSource` | String | No | — | `<= 500` / `<= 300` chars | — | No | — | Storage & source citation |
| `prescriptionRequired` / `isControlledMedicine` | Boolean | No | `true` / `false` | Boolean | — | No | — | Admin metadata flags only |
| `lastReviewedAt` / `lastReviewedBy` | Date / ObjectId | No | — | `User` ref | `User` | No | — | Catalogue review metadata |
| `normalizedName` | String | Yes | Auto | Lowercase whitespace-normalized | — | No | `medicineNormalizedNameIdx` | Normalized search field |
| `normalizedGenericName` | String | No | Auto | Lowercase whitespace-normalized | — | No | `medicineNormalizedGenericIdx` | Normalized generic search |
| `catalogueIdentityKey` | String | Yes | Auto | `name \| brand \| manufacturer \| form \| strength` | — | No | `uniqueMedicineCatalogueIdentity` | Prevents duplicate formulations |
| `isActive` | Boolean | No | `true` | Boolean | — | No | `medicineCategoryActiveIdx`, `medicineDosageFormActiveIdx` | Soft-active state |
| `createdBy`, `updatedBy`, `deactivatedAt`, `deactivatedBy`, `deactivationReason`, `catalogueGuardVersion` | Mixed | Mixed | `catalogueGuardVersion: 0` | `createdBy` immutable | `User` | `createdBy` only | — | Audit & lock metadata |

---

## 5. Collection 3: `prescriptions` (`Prescription`)

Schema options: `{ timestamps: true, optimisticConcurrency: true, versionKey: 'version', strict: 'throw' }`.

| Field | Type | Required | Default | Validation / Constraint | Ref | Immutable | Indexes |
|---|---|---|---|---|---|---|---|
| `prescriptionId` | String | Yes | Auto (`DENT-RX-*`) | Unique | — | Yes | `uniquePrescriptionId` |
| `patientId` | ObjectId | Yes | — | Active `Patient` in service | `Patient` | Yes | `rxPatientDateIdx`, `rxPatientStatusDateIdx`, `rxPatientReleasedIdx` |
| `dentistId` | ObjectId | Yes | — | Active `Dentist` authoring owner | `Dentist` | Yes | `rxDentistDateIdx`, `rxDentistStatusDateIdx` |
| `appointmentId` | ObjectId | Cond. | — | At least one of appt/treatment/session required | `Appointment` | Post-draft | `rxAppointmentDateIdx` |
| `treatmentId` | ObjectId | Cond. | — | Matched to patient & active treatment | `Treatment` | Post-draft | `rxTreatmentDateIdx` |
| `treatmentSessionId` | ObjectId | Cond. | — | Matched to patient, dentist, treatment | `TreatmentSession` | Post-draft | `rxSessionDateIdx` |
| `prescriptionDate` | Date | Yes | `Date.now` | Date | — | Post-draft | Compound date indexes |
| `prescriptionTitle`, `chiefComplaint`, `diagnosisSummary` | String | No | — | `<= 150`, `<= 2000`, `<= 2000` | — | Post-draft | — |
| `diagnosisIds` | `[ObjectId]` | No | `undefined` | `<= 30` unique IDs belonging to treatment | — | Post-draft | — |
| `patientInstructions`, `dietaryInstructions`, `precautionInstructions`, `followUpInstructions` | String | No | — | `<= 5000`, `<= 2000`, `<= 2000`, `<= 2000` | — | Post-draft | — |
| `followUpDate` | Date | No | — | ISO 8601 Date | — | Post-draft | — |
| `privateClinicalNotes` | String | No | — | `<= 10000`, **`select: false`** | — | Post-draft | Never exposed to patient/admin/receptionist/PDF |
| `allergyReview` | SubDoc | No | `{ status: 'not_reviewed' }` | `status` in `['not_reviewed','reviewed','information_unavailable']`; `clinicalNotes <= 2000` | `User` (`reviewedBy`) | Post-draft | — |
| `medicines` | `[SubSchema]` | No | `[]` | `0–50` items (`>=1` to sign), unique instruction signature (`buildMedicineInstructionSignature`) | `Medicine` | Post-draft | — |
| `status` | String | Yes | `'draft'` | `draft`, `signed`, `cancelled`, `superseded`, `entered_in_error` | — | State machine | `rxPatientStatusDateIdx`, `rxDentistStatusDateIdx` |
| `signedBy`, `signedAt`, `signingVersion`, `signingSnapshot` | Mixed | Cond. | — | Mandatory when `status === 'signed'`; permanently immutable once signed | `User` | Immutable once set | — |
| `cancellationReason`, `cancelledBy`, `cancelledAt` | Mixed | Cond. | — | Required when `status === 'cancelled'` (`<= 500`) | `User` | Terminal | — |
| `supersessionReason`, `supersededByPrescriptionId`, `supersededAt`, `supersededBy`, `replacesPrescriptionId` | Mixed | Cond. | — | `supersessionReason` + `supersededByPrescriptionId` required when `superseded`; self-reference blocked | `Prescription`, `User` | Immutable once set | `rxReplacesIdx` (sparse) |
| `enteredInErrorReason`, `enteredInErrorBy`, `enteredInErrorAt` | Mixed | Cond. | — | Required when `entered_in_error` (`<= 500`) | `User` | Terminal | — |
| `amendments` | `[SubSchema]` | No | `[]` | `<= 100`, append-only, unique `amendmentId` | `User`, `Prescription` | Append-only | — |
| `patientReleaseSnapshots` | `[SubSchema]` | No | `[]` | `<= 100`, append-only, rejects restricted keys | `User` | Append-only | — |
| `releasedToPatientAt`, `lastReleasedBy` | Date / ObjectId | No | — | Tracked on release | `User` | Monotonic | `rxPatientReleasedIdx` (sparse) |
| `createdBy`, `updatedBy`, `version` | Mixed | `createdBy` | `version: 0` | `optimisticConcurrency: true` | `User` | `createdBy` | — |

### Embedded Sub-Schemas

* **`medicines[]` (`prescriptionMedicineSchema`):** `medicineId`, server-generated immutable `medicineSnapshot` (`catalogueMedicineId`, `medicineName`, `genericName`, `brandName`, `manufacturer`, `categoryName`, `dosageForm`, `strength`, `composition`, `capturedAt`), `dose` (`amount` `0 < x <= 1e6`, `unit <= 50`, `instructions <= 500`), `route` (enum, `other` -> `routeInstructions <= 500`), `frequency` (`scheduled` / `interval` / `as_needed` / `custom`), `duration` (`hours` / `days` / `weeks` / `months` / `custom`), paired `quantity` + `quantityUnit`, `foodTiming` + `foodTimingInstructions`, `startDate <= endDate`, `specialInstructions`, `precautions`, `asNeededInstructions`, `maximumUseInstructions`, `sequenceOrder` (`1–1000`).
* **`signingSnapshot`:** Authoritative clinical freeze (`prescriptionId`, `prescriptionDate`, `patientIdentity`, `dentistIdentity`, `medicines[1..50]`, clinical summaries/instructions, `signedAt`, `signingVersion`; excludes `privateClinicalNotes`).
* **`amendments[]`:** `amendmentId`, `amendmentType` (`clarification` | `administrative_correction` | `replacement_reference`), `reason`, `clarificationText`, `authoredBy`, `authoredAt`, `originalSigningVersion`, `relatedPrescriptionId`, `isPatientFacing`, `patientFacingText`.
* **`patientReleaseSnapshots[]`:** `releaseId`, `releaseVersion >= 1`, `releasedBy`, `releasedAt`, `releaseReason`, `sourceSigningVersion`, `sourceAmendmentVersion`, sanitized `patientFacingSnapshot` (rejecting `privateClinicalNotes`, `password`, `jwt`, `token`).

---

## 6. Collection 4: `prescriptionauditlogs` (`PrescriptionAuditLog`)

Schema options: `{ timestamps: true, strict: 'throw' }`. **Append-only**; `pre('save')` rejects updates; all query update/delete hooks and `bulkWrite` mutations throw `'Prescription audit history is append-only.'`

| Field | Type | Required | Constraints / Notes | Index |
|---|---|---|---|---|
| `entityType` | String | Yes | `'MedicineCategory' \| 'Medicine' \| 'Prescription' \| 'PrescriptionMedicine' \| 'PrescriptionAmendment' \| 'PrescriptionRelease'` | `rxAuditEntityTimeIdx` |
| `entityId` | ObjectId | Yes | Target entity `_id` | `rxAuditEntityTimeIdx` |
| `prescriptionId` | ObjectId | Cond. | Required for Prescription* entity types | `rxAuditPrescriptionTimeIdx` |
| `patientId` | ObjectId | Cond. | Required for Prescription* entity types | `rxAuditPatientTimeIdx` |
| `action` | String | Yes | `create, update, activate, deactivate, add_medicine, update_medicine, remove_medicine, sign, cancel, supersede, enter_in_error, amend, release` | `rxAuditActionTimeIdx` |
| `performedBy` / `performedByRole` | ObjectId / String | Yes | Immutable (`admin`, `dentist`, `receptionist`, `patient`) | `rxAuditActorTimeIdx` |
| `performedAt` | Date | Yes | Default `Date.now`, immutable; **no TTL index** | All 5 compound indexes (`-1`) |
| `changedFields`, `previousValues`, `newValues`, `reason`, `correlationId` | Mixed | No | `changedFields <= 100`, `reason <= 1000`, `correlationId <= 128` | — |

---

## 7. Complete Index Inventory (25 Named Indexes Verified)

1. **MedicineCategory (4):** `uniqueMedicineCategoryId` (U), `uniqueMedicineCategoryNormalizedName` (U), `uniqueMedicineCategorySlug` (U), `medCategoryActiveOrderIdx`.
2. **Medicine (6):** `uniqueMedicineId` (U), `uniqueMedicineCatalogueIdentity` (U), `medicineCategoryActiveIdx`, `medicineNormalizedNameIdx`, `medicineNormalizedGenericIdx`, `medicineDosageFormActiveIdx`.
3. **Prescription (10):** `uniquePrescriptionId` (U), `rxPatientDateIdx`, `rxDentistDateIdx`, `rxTreatmentDateIdx`, `rxSessionDateIdx`, `rxAppointmentDateIdx`, `rxPatientStatusDateIdx`, `rxDentistStatusDateIdx`, `rxReplacesIdx` (sparse), `rxPatientReleasedIdx` (sparse).
4. **PrescriptionAuditLog (5):** `rxAuditPrescriptionTimeIdx`, `rxAuditPatientTimeIdx`, `rxAuditEntityTimeIdx`, `rxAuditActorTimeIdx`, `rxAuditActionTimeIdx`.

---

## 8. Model Immutability, Mongoose 9 Hooks & Native Bypass Boundary

* **Document Immutability (`post('init')` + `pre('save')`):** Tracks `originalStatus`, `originalIdentity`, `originalClinicalJson`, `originalSigningJson`, `originalAmendments`, and `originalReleaseSnapshots`. Blocks status regressions, deleting/editing existing amendments or release snapshots, and post-draft mutations of clinical content or signing snapshots.
* **Query & `bulkWrite` Protection:** Intercepts `updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`, `arrayFilters`, `$unset`, `$rename`, `$replaceRoot`, `$replaceWith`, `$project`, and `statics.bulkWrite` whenever any protected clinical/lifecycle path is targeted. Note that under Mongoose `9.13.3`, update pipelines require explicit `{ updatePipeline: true }` (used solely for `Counter` atomic sequence increments).
* **Database Privilege Boundary:** Direct raw MongoDB driver calls (`collection.updateOne`, `collection.deleteMany`) bypass Mongoose ODM middleware. Production MongoDB Atlas roles must apply least-privilege restrictions protecting audit logs and prescription collections outside controlled service/test cleanup boundaries.
