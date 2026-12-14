# Medicine Category API Reference (`/api/medicine-categories`)

Complete REST API documentation for all **8** Medicine Category endpoints implemented in [medicineCategoryRoutes.js](../routes/medicineCategoryRoutes.js), [medicineCategoryController.js](../controllers/medicineCategoryController.js), [medicineCategoryValidator.js](../validators/medicineCategoryValidator.js), and [medicineCategoryService.js](../services/medicineCategoryService.js).

* **Base URL:** `http://localhost:5002/api/medicine-categories`
* **Authentication:** Mandatory (`protect` -> `HS256` JWT Bearer token + live active database `User` verification).
* **Identifier Convention (`:id`):** Accepts a 24-character MongoDB `ObjectId` or generated human-readable identifier matching `^MED-CAT-\d{6,}$` (case-insensitive on lookup, uppercased internally).
* **Normalization & Slugs:** Leading/trailing and consecutive internal whitespace in `categoryName` is collapsed; `normalizedName` enforces case-insensitive uniqueness; `slug` is generated via `slugify(..., { lower: true, strict: true })` and automatically disambiguated with a 6-character SHA-1 hash suffix if punctuation folding causes a slug collision across distinct `normalizedName` values.

---

## Endpoint Summary

| # | Method | Route | Roles | Success |
|---|---|---|---|---|
| 1 | `POST` | `/api/medicine-categories` | `admin` | `201` |
| 2 | `GET` | `/api/medicine-categories` | `admin`, `dentist` | `200` |
| 3 | `GET` | `/api/medicine-categories/active` | `admin`, `dentist` | `200` |
| 4 | `GET` | `/api/medicine-categories/stats` | `admin` | `200` |
| 5 | `GET` | `/api/medicine-categories/:id` | `admin`, `dentist` | `200` |
| 6 | `PATCH` | `/api/medicine-categories/:id` | `admin` | `200` |
| 7 | `PATCH` | `/api/medicine-categories/:id/status` | `admin` | `200` |
| 8 | `GET` | `/api/medicine-categories/:id/audit-history` | `admin` | `200` |

---

## 1. Create Medicine Category (`POST /api/medicine-categories`)

* **Purpose:** Create a new dynamic medicine category with transactional `MED-CAT-XXXXXX` counter allocation and append-only `PrescriptionAuditLog` entry.
* **Authentication & Roles:** JWT required; `admin` only.
* **Path / Query Parameters:** None.
* **Request Body Fields:**
  * `categoryName` (**required**, string, `2–100` chars after trimming & whitespace collapse)
  * `description` (*optional*, string, `0–1000` chars)
  * `displayOrder` (*optional*, integer `>= 0`, default `0`)
  * *Forbidden fields (`400`)*: Any server-controlled or unallowlisted key (`categoryId`, `normalizedName`, `slug`, `isActive`, `deactivationReason`, `createdBy`, etc.).

**Example Request (`POST /api/medicine-categories`):**
```json
{
  "categoryName": "Antibiotics",
  "description": "Synthetic demonstration category for dental antibiotic preparations",
  "displayOrder": 1
}
```

**Example Success Response (`201 Created`):**
```json
{
  "success": true,
  "message": "Medicine category created successfully.",
  "data": {
    "category": {
      "_id": "66c1a0000000000000000101",
      "categoryId": "MED-CAT-000001",
      "categoryName": "Antibiotics",
      "slug": "antibiotics",
      "description": "Synthetic demonstration category for dental antibiotic preparations",
      "displayOrder": 1,
      "isActive": true,
      "createdBy": "66c1a0000000000000000001",
      "updatedBy": "66c1a0000000000000000001",
      "createdAt": "2026-12-10T06:00:00.000Z",
      "updatedAt": "2026-12-10T06:00:00.000Z"
    }
  }
}
```

* **Applicable Errors:** `400` validation/allowlist failure, `401` unauthenticated, `403` non-admin or inactive account, `409` `"A medicine category with this name already exists."`
* **Business & Audit Rules:** Transactionally allocates `Counter('medicineCategoryId')`, sets `isActive: true`, and records `PrescriptionAuditLog` (`entityType: 'MedicineCategory'`, `action: 'create'`). Failed audit log writes roll back both category and `Counter`.

---

## 2. List Medicine Categories (`GET /api/medicine-categories`)

* **Purpose:** Search and list medicine categories with pagination and sorting.
* **Authentication & Roles:** JWT required; `admin`, `dentist`.
* **Query Parameters (Strict Allowlist):**
  * `page` (*optional*, int `>= 1`, default `1`)
  * `limit` (*optional*, int `1–100`, default `10`)
  * `search` (*optional*, safe string `1–100` chars; matches `categoryId`, `categoryName`, `description`, `slug` via regex-escaped case-insensitive search)
  * `isActive` (*optional*, strict `'true'` or `'false'`)
  * `sortBy` (*optional*, one of `categoryName`, `displayOrder`, `createdAt`, `updatedAt`, `categoryId`; default `displayOrder`)
  * `sortOrder` (*optional*, `'asc'` or `'desc'`; default `'asc'`)
* **Role-Level Filtering:**
  * `admin`: Sees active and inactive records plus administrative audit metadata (`createdBy`, `updatedBy`, `deactivatedAt`, `deactivatedBy`, `deactivationReason`, `createdAt`, `updatedAt`).
  * `dentist`: Always forced to `isActive: true` with lightweight fields only. Supplying `isActive=false` as a dentist returns **`403`** (`"Dentists cannot access inactive medicine categories."`).

**Example Success Response (`200 OK`):**
```json
{
  "success": true,
  "message": "Medicine categories retrieved successfully.",
  "data": {
    "categories": [
      {
        "_id": "66c1a0000000000000000101",
        "categoryId": "MED-CAT-000001",
        "categoryName": "Antibiotics",
        "slug": "antibiotics",
        "description": "Synthetic demonstration category for dental antibiotic preparations",
        "displayOrder": 1,
        "isActive": true
      }
    ],
    "pagination": { "page": 1, "limit": 10, "totalRecords": 1, "totalPages": 1 }
  },
  "pagination": { "page": 1, "limit": 10, "total": 1, "totalPages": 1 }
}
```

* **Applicable Errors:** `400` bad query/regex key, `401`, `403` (`dentist` filtering `isActive=false` or unauthorized role).

---

## 3. Get Active Medicine Categories (`GET /api/medicine-categories/active`)

* **Purpose:** Lightweight active category dropdown endpoint ordered by `displayOrder ASC, categoryName ASC`.
* **Authentication & Roles:** JWT required; `admin`, `dentist`.
* **Query Parameters:** Strictly allowlisted to `page` (default `1`), `limit` (`1–100`, default `50`), `search` (`1–100` chars).
* **Response (`200 OK`):** Returns `data.categories` containing `_id`, `categoryId`, `categoryName`, `slug`, `description`, `displayOrder` for active categories (`isActive: true`).
* **Applicable Errors:** `400`, `401`, `403`.

---

## 4. Get Medicine Category Statistics (`GET /api/medicine-categories/stats`)

* **Purpose:** Retrieve live administrative aggregation breakdown of categories and medicine counts per category.
* **Authentication & Roles:** JWT required; `admin` only (`noQueryValidator` rejects any query parameters with `400`).

**Example Success Response (`200 OK`):**
```json
{
  "success": true,
  "message": "Medicine category statistics retrieved successfully.",
  "data": {
    "stats": {
      "totalCategories": 3,
      "activeCategories": 2,
      "inactiveCategories": 1,
      "categoriesWithActiveMedicines": 2,
      "categoriesWithoutMedicines": 1,
      "categoryBreakdown": [
        {
          "_id": "66c1a0000000000000000101",
          "categoryId": "MED-CAT-000001",
          "categoryName": "Antibiotics",
          "isActive": true,
          "displayOrder": 1,
          "totalMedicines": 4,
          "activeMedicines": 3,
          "inactiveMedicines": 1
        }
      ]
    }
  }
}
```

* **Applicable Errors:** `400`, `401`, `403` (`dentist`/`receptionist`/`patient`).

---

## 5. Get Medicine Category by ID (`GET /api/medicine-categories/:id`)

* **Purpose:** Fetch a single category by `ObjectId` or `MED-CAT-XXXXXX`.
* **Authentication & Roles:** JWT required; `admin`, `dentist`.
* **Path Parameter:** `id` (required `ObjectId` or `MED-CAT-XXXXXX`). Query params prohibited (`400`).
* **Visibility Rule:** If the category is inactive (`isActive: false`), `admin` receives it (`200`), while `dentist` receives **`404`** (`"Medicine category not found."`).
* **Applicable Errors:** `400`, `401`, `403`, `404`.

---

## 6. Update Medicine Category (`PATCH /api/medicine-categories/:id`)

* **Purpose:** Update editable category metadata (`categoryName`, `description`, `displayOrder`) atomically without mutating historical prescription snapshots.
* **Authentication & Roles:** JWT required; `admin` only.
* **Validation Rules:** At least one editable field required; unknown/server fields rejected (`400`); duplicate `normalizedName` rejected (`409`). Uses transactional `catalogueGuardVersion` increment and writes an `update` audit log only when field values actually changed.
* **Example Request (`PATCH /api/medicine-categories/MED-CAT-000001`):**
  ```json
  { "description": "Updated antibiotic catalogue classification", "displayOrder": 2 }
  ```
* **Response (`200 OK`):** `{ "success": true, "message": "Medicine category updated successfully.", "data": { "category": { ... } } }`.
* **Applicable Errors:** `400`, `401`, `403`, `404`, `409`.

---

## 7. Activate / Deactivate Medicine Category (`PATCH /api/medicine-categories/:id/status`)

* **Purpose:** Soft-activate or soft-deactivate a category safely within a transaction.
* **Authentication & Roles:** JWT required; `admin` only.
* **Request Body:**
  * `isActive` (**required**, real boolean `true` or `false`)
  * `deactivationReason` (*optional*, non-empty string `1–500` chars; prohibited when `isActive: true`)
* **Dependency & Concurrency Business Rules:**
  * Deactivating (`isActive: false`) while any active medicine (`Medicine.exists({ categoryId, isActive: true })`) references the category returns **`409`** (`"Cannot deactivate medicine category while active medicines are assigned to it. Deactivate or reassign those medicines first."`).
  * Uses shared `catalogueGuardVersion` atomic lock inside `withCatalogueTransaction` so concurrent medicine creation or reactivation against a being-deactivated category triggers safe conflict/rejection rather than inconsistent state.
  * Calling with the same `isActive` state is an idempotent no-op (returns `200` without duplicate audit logs).
  * State changes record `PrescriptionAuditLog` (`action: 'activate'` or `'deactivate'`).
* **Applicable Errors:** `400`, `401`, `403`, `404`, `409`.

---

## 8. Get Medicine Category Audit History (`GET /api/medicine-categories/:id/audit-history`)

* **Purpose:** Retrieve paginated append-only audit logs for a medicine category (`ObjectId` or `MED-CAT-XXXXXX`).
* **Authentication & Roles:** JWT required; `admin` only.
* **Query Parameters:** `page` (default `1`), `limit` (`1–100`, default `20`), `action` (valid `AUDIT_ACTIONS`), `fromDate`, `toDate` (ISO 8601; `toDate >= fromDate`), `sortOrder` (`asc` | `desc`).
* **Response (`200 OK`):**
  ```json
  {
    "success": true,
    "message": "Medicine category audit history retrieved successfully.",
    "data": {
      "category": { "_id": "66c1a0000000000000000101", "categoryId": "MED-CAT-000001", "categoryName": "Antibiotics" },
      "auditLogs": [
        {
          "_id": "66c1a0000000000000000201",
          "entityType": "MedicineCategory",
          "entityId": "66c1a0000000000000000101",
          "action": "create",
          "performedBy": "66c1a0000000000000000001",
          "performedByRole": "admin",
          "performedAt": "2026-12-10T06:00:00.000Z",
          "changedFields": ["categoryName", "description", "displayOrder", "isActive"],
          "newValues": { "...": "..." }
        }
      ],
      "pagination": { "page": 1, "limit": 20, "totalRecords": 1, "totalPages": 1 }
    },
    "pagination": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
  }
  ```
* **Applicable Errors:** `400`, `401`, `403`, `404`.
