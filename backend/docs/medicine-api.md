# Medicine Catalogue API Reference (`/api/medicines`)

Complete REST API documentation for all **9** public Medicine Catalogue endpoints implemented in [medicineRoutes.js](../routes/medicineRoutes.js), [medicineController.js](../controllers/medicineController.js), [medicineValidator.js](../validators/medicineValidator.js), and [medicineService.js](../services/medicineService.js).

> **Catalogue vs. Prescribing Boundary:** Medicine records store **administrative catalogue metadata only** (`dosageForm`, `strength`, `composition`, `supportedRoutes`, reference notes). Patient-specific clinical dose, administration route selection, frequency, duration, quantity, and food timing are always authored per patient by an authorized dentist on a `Prescription`.
>
> **Internal Service Note:** `medicineService.resolveMedicineForPrescription(medicineIdentifier, { actor, session, route })` is strictly an **internal domain helper** invoked inside transactions by `prescriptionService` and `prescriptionLifecycleService`. It is **not** exposed as a public HTTP endpoint.

* **Base URL:** `http://localhost:5002/api/medicines`
* **Authentication:** Mandatory (`protect` -> `HS256` JWT Bearer token + active DB `User`).
* **Identifiers:** Medicine `:id` accepts `ObjectId` or `^MED-\d{6,}$`; category `:categoryId` path parameter accepts `ObjectId` or `^MED-CAT-\d{6,}$` (query filter `?categoryId=` requires a 24-hex MongoDB `ObjectId`).

---

## Endpoint Summary

| # | Method | Route | Roles | Success |
|---|---|---|---|---|
| 1 | `POST` | `/api/medicines` | `admin` | `201` |
| 2 | `GET` | `/api/medicines` | `admin`, `dentist` | `200` |
| 3 | `GET` | `/api/medicines/active` | `admin`, `dentist` | `200` |
| 4 | `GET` | `/api/medicines/stats` | `admin` | `200` |
| 5 | `GET` | `/api/medicines/category/:categoryId` | `admin`, `dentist` | `200` |
| 6 | `GET` | `/api/medicines/:id` | `admin`, `dentist` | `200` |
| 7 | `PATCH` | `/api/medicines/:id` | `admin` | `200` |
| 8 | `PATCH` | `/api/medicines/:id/status` | `admin` | `200` |
| 9 | `GET` | `/api/medicines/:id/audit-history` | `admin` | `200` |

---

## Formulation Enums & Normalization Rules

* **`dosageForm` (15):** `tablet`, `capsule`, `syrup`, `suspension`, `solution`, `gel`, `cream`, `ointment`, `mouthwash`, `spray`, `drops`, `injection`, `powder`, `lozenge`, `other` (requires `customDosageFormDescription` `1–200` chars).
* **`supportedRoutes` (6):** `oral`, `topical`, `dental_local`, `rinse`, `injectable`, `other` (`1–6` unique values; `other` requires `otherRouteDescription` `1–200` chars).
* **Delimiter Guard & Unique `catalogueIdentityKey`:** `medicineName`, `brandName`, `manufacturer`, `customDosageFormDescription`, and `strength` cannot contain `|` (`400`). Uniqueness is enforced atomically over the normalized 5-tuple `normalizedName | brand | manufacturer | formIdentity | strength` (`409` on duplicate formulation; distinct strengths/dosage forms remain allowed as separate entries). `strength` display casing and units (e.g., `500 mg/5 mL`, `0.2% w/v`) are preserved for display while whitespace-normalized for identity keying.

---

## 1. Create Medicine (`POST /api/medicines`)

* **Purpose:** Register a new catalogue medicine linked to an **active** `MedicineCategory` inside a MongoDB transaction with audit logging (`MED-XXXXXX`).
* **Authentication & Roles:** JWT required; `admin` only.
* **Request Body Fields:**
  * *Required:* `medicineName` (`2–200` chars), `categoryId` (`ObjectId` or `MED-CAT-XXXXXX`), `dosageForm`, `strength` (`1–120` chars), `supportedRoutes` (`1–6` unique routes).
  * *Optional:* `genericName`, `brandName`, `manufacturer` (each `<= 200`), `description`, `generalInstructions`, `precautions`, `contraindicationNotes` (each `<= 2000`), `storageInstructions` (`<= 500`), `referenceSource` (`<= 300`), `composition` (`0–20` items of `{ ingredientName (1-150), strengthDescription (1-100) }`), `customDosageFormDescription` (required if `dosageForm === 'other'`), `otherRouteDescription` (required if `supportedRoutes` includes `'other'`), `prescriptionRequired` (boolean, default `true`), `isControlledMedicine` (boolean, default `false`).
  * *Forbidden (`400`):* `medicineId`, `isActive`, `deactivationReason`, `catalogueIdentityKey`, `normalizedName`, `normalizedGenericName`, audit timestamps/actors.

**Example Request (Synthetic API Illustration):**
```json
{
  "medicineName": "Demo Synthetic Capsule Alpha",
  "genericName": "Demo Beta-Lactam Agent",
  "brandName": "ClinicSynth",
  "manufacturer": "Synthetic Pharma Lab",
  "categoryId": "66c1a0000000000000000101",
  "dosageForm": "capsule",
  "strength": "500 mg",
  "composition": [
    { "ingredientName": "Demo Beta-Lactam Agent", "strengthDescription": "500 mg" }
  ],
  "supportedRoutes": ["oral"],
  "storageInstructions": "Store below 25 C in dry place",
  "prescriptionRequired": true,
  "isControlledMedicine": false
}
```

**Example Success Response (`201 Created`):**
```json
{
  "success": true,
  "message": "Medicine created successfully.",
  "data": {
    "medicine": {
      "_id": "66c1a0000000000000000301",
      "medicineId": "MED-000001",
      "medicineName": "Demo Synthetic Capsule Alpha",
      "genericName": "Demo Beta-Lactam Agent",
      "brandName": "ClinicSynth",
      "manufacturer": "Synthetic Pharma Lab",
      "categoryId": "66c1a0000000000000000101",
      "category": {
        "_id": "66c1a0000000000000000101",
        "categoryId": "MED-CAT-000001",
        "categoryName": "Antibiotics",
        "slug": "antibiotics",
        "isActive": true
      },
      "dosageForm": "capsule",
      "strength": "500 mg",
      "composition": [
        { "ingredientName": "Demo Beta-Lactam Agent", "strengthDescription": "500 mg" }
      ],
      "supportedRoutes": ["oral"],
      "storageInstructions": "Store below 25 C in dry place",
      "prescriptionRequired": true,
      "isControlledMedicine": false,
      "isActive": true
    }
  }
}
```

* **Applicable Errors:** `400` validation/delimiter/extra keys, `401`, `403`, `404` category missing, `409` category inactive OR duplicate `catalogueIdentityKey`.

---

## 2. List & Search Medicines (`GET /api/medicines`)

* **Purpose:** Paginated search and multi-attribute filtering over medicine catalogue entries.
* **Authentication & Roles:** JWT required; `admin`, `dentist`.
* **Query Parameters (Allowlisted):**
  * `page` (int `>= 1`, default `1`), `limit` (int `1–100`, default `10`)
  * `search` (`1–100` safe string matching `medicineId`, `medicineName`, `genericName`, `brandName`, `manufacturer`, `strength` via regex-escaped case-insensitive match)
  * `categoryId` (`ObjectId` filter)
  * `dosageForm`, `route` (enum-validated)
  * `isActive`, `prescriptionRequired`, `isControlledMedicine` (`'true'` | `'false'`)
  * `sortBy`: `medicineName`, `genericName`, `dosageForm`, `medicineId`, `createdAt`, `updatedAt` (default `medicineName`)
  * `sortOrder`: `asc` | `desc` (default `asc`)
* **Dentist Scope:** `dentist` only views `isActive: true` medicines belonging to active categories (`isActive=false` returns `403`). Pagination `totalRecords` matches the role-filtered count.
* **Applicable Errors:** `400`, `401`, `403`.

---

## 3. Get Active Medicines (`GET /api/medicines/active`)

* **Purpose:** Retrieve active medicines belonging strictly to active categories for clinical prescribing selection.
* **Authentication & Roles:** JWT required; `admin`, `dentist`.
* **Query Parameters:** Same allowlisted filters as `GET /api/medicines` (if `isActive=false` is requested, rejected `400`/`403` because this endpoint strictly scopes active records).
* **Applicable Errors:** `400`, `401`, `403`.

---

## 4. Get Medicine Statistics (`GET /api/medicines/stats`)

* **Purpose:** Administrative live catalogue statistics across totals, categories, and dosage forms.
* **Authentication & Roles:** JWT required; `admin` only (query parameters rejected `400`).
* **Response (`200 OK`):** Includes `totalMedicines`, `activeMedicines`, `inactiveMedicines`, `prescriptionRequiredMedicines`, `controlledMedicines`, explicit `classificationNotice` stating flags are administrative metadata only, `categoryBreakdown`, and `dosageFormBreakdown`.
* **Applicable Errors:** `400`, `401`, `403`.

---

## 5. Get Medicines by Category (`GET /api/medicines/category/:categoryId`)

* **Purpose:** Retrieve paginated/filtered medicines under a specific category (`:categoryId` accepts `ObjectId` or `MED-CAT-XXXXXX`).
* **Authentication & Roles:** JWT required; `admin`, `dentist`.
* **Visibility Rule:** `dentist` sees active medicines only and receives `404` if the target category does not exist or is inactive.
* **Applicable Errors:** `400`, `401`, `403`, `404`.

---

## 6. Get Medicine by ID (`GET /api/medicines/:id`)

* **Purpose:** Retrieve a single medicine (`ObjectId` or `MED-XXXXXX`) with populated `category` summary.
* **Authentication & Roles:** JWT required; `admin`, `dentist`. Query parameters forbidden (`400`).
* **Visibility Rule:** `dentist` receives `404` if the medicine or its parent category is inactive. Admin receives full administrative audit metadata (`createdBy`, `updatedBy`, `deactivatedAt`, etc.).
* **Applicable Errors:** `400`, `401`, `403`, `404`.

---

## 7. Update Medicine (`PATCH /api/medicines/:id`)

* **Purpose:** Partially update editable medicine fields or reassign to another active category inside a transaction while preserving historical `Prescription.medicines[].medicineSnapshot` and `signingSnapshot`.
* **Authentication & Roles:** JWT required; `admin` only.
* **Validation & Business Rules:**
  * At least one field from editable allowlist required.
  * Target `categoryId` (if changed) must exist (`404`) and be active (`409`).
  * Recomputes normalized keys and checks duplicate `catalogueIdentityKey` (`409`).
  * Cross-field consistency validated against merged record (`dosageForm === 'other'` requires `customDosageFormDescription`; `'other'` in `supportedRoutes` requires `otherRouteDescription`).
  * Formulation updates (`medicineName`, `genericName`, `brandName`, `manufacturer`, `dosageForm`, `strength`, `composition`) are permitted administratively on the catalogue; **draft prescriptions referencing old snapshots fail signing (`409`) with a formulation drift error until refreshed**, while already-signed prescriptions remain permanently locked to their original `signingSnapshot`.
* **Applicable Errors:** `400`, `401`, `403`, `404`, `409`.

---

## 8. Activate / Deactivate Medicine (`PATCH /api/medicines/:id/status`)

* **Purpose:** Soft-activate or soft-deactivate a medicine atomically without altering past signed prescriptions or removing the catalogue item.
* **Authentication & Roles:** JWT required; `admin` only.
* **Request Body:** `{ "isActive": false, "deactivationReason": "Manufacturer discontinued SKU" }` (`deactivationReason` optional `1–500` chars on deactivation only; prohibited when `isActive: true`).
* **Business Rule:** Activating a medicine whose assigned category is inactive returns **`409`** (`"Cannot activate medicine while its assigned category is inactive. Activate or reassign the category first."`).
* **Applicable Errors:** `400`, `401`, `403`, `404`, `409`.

---

## 9. Get Medicine Audit History (`GET /api/medicines/:id/audit-history`)

* **Purpose:** Retrieve paginated append-only `PrescriptionAuditLog` history for `entityType: 'Medicine'`.
* **Authentication & Roles:** JWT required; `admin` only.
* **Query Parameters:** `page`, `limit` (`1–100`, default `20`), `action`, `fromDate`, `toDate`, `sortOrder`.
* **Response (`200 OK`):** `{ success: true, message: "...", data: { medicine: { _id, medicineId, medicineName }, auditLogs: [...], pagination: {...} }, pagination: {...} }`.
* **Applicable Errors:** `400`, `401`, `403`, `404`.
