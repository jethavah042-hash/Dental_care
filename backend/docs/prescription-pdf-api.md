# Prescription PDF API Reference

Complete reference for both authorized binary prescription PDF generation endpoints implemented in [prescriptionRoutes.js](../routes/prescriptionRoutes.js), [prescriptionController.js](../controllers/prescriptionController.js), [prescriptionPdfValidator.js](../validators/prescriptionPdfValidator.js), [prescriptionPdfService.js](../services/prescriptionPdfService.js), [prescriptionPdfConfig.js](../config/prescriptionPdfConfig.js), [prescriptionPdfFontUtils.js](../utils/prescriptionPdfFontUtils.js), and [prescriptionPdfTemplate.js](../utils/prescriptionPdfTemplate.js).

---

## Endpoints Summary

| Method | Endpoint | Roles | Record Authorization | Data Source | Filename |
|---|---|---|---|---|---|
| `GET` | `/api/prescriptions/:id/pdf` | `dentist` only (`403` otherwise) | Authoring dentist (`rx.dentistId`) OR receiving dentist on non-draft active transferred `Treatment` | Immutable `signingSnapshot` + `amendments[]` | `prescription-DENT-RX-XXXXXX.pdf` |
| `GET` | `/api/prescriptions/:id/patient-pdf` | `patient` only (`403` otherwise) | Own prescription (`rx.patientId === patient._id`) + non-empty `patientReleaseSnapshots[]` (`404` unreleased) | Latest `patientReleaseSnapshots[].patientFacingSnapshot` | `patient-prescription-DENT-RX-XXXXXX.pdf` |

---

## 1. Clinical Prescription PDF (`GET /api/prescriptions/:id/pdf`)

* **Purpose:** Generate an authorized A4 clinical prescription PDF from immutable `signingSnapshot` data (never reconstructed from mutable current catalogue records).
* **Authentication & Roles:** JWT required (`protect`); `dentist` only (`admin`, `receptionist`, `patient` rejected `403`).
* **Path Parameter `:id`:** MongoDB `ObjectId` or `^DENT-RX-\d{6,}$`.
* **Query Parameter (Strict Allowlist):**
  * `disposition` (*optional*): `'attachment'` (default) or `'inline'`.
  * *Any other query parameter (`filename`, `filePath`, `logoUrl`, `$ne`, etc.) returns `400`!* Dangerous keys (`$*`, `__proto__`, `constructor`, `prototype`) are also rejected `400`.
* **Status Behavior:**
  * `draft` -> **`409`** (`"Draft prescriptions cannot be exported as clinical PDFs before signing."`)
  * `cancelled` -> **`409`** (`"Cancelled prescriptions cannot be exported as clinical PDFs."`)
  * `signed` -> **`200`** PDF from `signingSnapshot` + clinical amendments.
  * `superseded` -> **`200`** PDF with prominent warning banner (`"SUPERSEDED – HISTORICAL RECORD ONLY (NOT CURRENTLY VALID)"`) referencing replacement `DENT-RX-*` ID where available.
  * `entered_in_error` -> **`200`** PDF with prominent error banner (`"ENTERED IN ERROR – NOT VALID"`).
* **Privacy & Redaction:** Never renders `privateClinicalNotes` or `allergyReview.clinicalNotes` (instead displays a non-leaky clinician review status summary notice).

---

## 2. Patient Prescription PDF (`GET /api/prescriptions/:id/patient-pdf`)

* **Purpose:** Generate a patient-facing A4 PDF copy strictly from the latest explicitly released `patientReleaseSnapshots` entry.
* **Authentication & Roles:** JWT required (`protect`); `patient` only (`dentist`, `admin`, `receptionist` rejected `403`).
* **Path / Query Parameters:** `:id` (`ObjectId` or `DENT-RX-*`); strict query allowlist limited to `disposition` (`'inline'` | `'attachment'`).
* **Status & Privacy Rules:**
  * Unreleased prescription (`patientReleaseSnapshots.length === 0`) -> **`404`** (`"Released prescription not found."`).
  * `draft` / `cancelled` -> **`409`**.
  * `signed` -> **`200`** PDF containing `patientFacingSnapshot` + `patientFacingAmendments` (never internal clinical amendments, `privateClinicalNotes`, or `allergyReview.clinicalNotes`).
  * `superseded` / `entered_in_error` (after prior release) -> **`200`** **notice-only PDF** (`noticeOnly: true`, **`medicines: []`**, **`amendments: []`**) displaying a clear non-dispensing invalidity banner (`"SUPERSEDED – NO LONGER CURRENTLY VALID"` or `"ENTERED IN ERROR – NOT VALID (DO NOT USE)"`) with **zero medication instructions**.

---

## 3. Binary Response Headers & Error Formats

### Success Response (`200 OK`)

```http
HTTP/1.1 200 OK
Content-Type: application/pdf
Content-Disposition: attachment; filename="prescription-DENT-RX-000123.pdf"
Content-Length: 59684
Cache-Control: private, no-store
X-Content-Type-Options: nosniff
```

* `filename` strips `"`, `\`, `\r`, and `\n` and derives solely from the authoritative uppercase `prescriptionId`.
* **Client-Disconnect Guard:** `sendPdfBufferResponse()` checks `res.writableEnded || res.destroyed || res.headersSent || res.req?.aborted` before sending.

### Applicable JSON Error Responses

* `400`: Invalid `:id`, unsupported query parameters, or prohibited keys.
* `401`: Missing/invalid JWT.
* `403`: Wrong role or IDOR attempt (unrelated dentist / unrelated patient).
* `404`: Prescription missing or unreleased for patient.
* `409`: `draft`/`cancelled` export attempt, or corrupted/missing snapshot fields (`validatePdfSnapshot`).
* `413`: Rendered PDF exceeds `15 MB` (`15 * 1024 * 1024` bytes).
* `422`: Clinical text contains characters outside verified Latin/Gujarati/Devanagari/Unicode punctuation coverage (`isSupportedCodePoint()`).
* `503`: Chromium executable unavailable on host (`resolveBrowserExecutablePath()` returns `null`); broken Helvetica fallback is refused.

---

## 4. Chromium Multilingual Rendering & Security Architecture

### Sequence Diagram – Patient Release & PDF Access

```mermaid
sequenceDiagram
    autonumber
    participant D as Dentist
    participant LC as prescriptionLifecycleService
    participant P as Patient
    participant PDF as prescriptionPdfService
    participant Ch as Offline Chromium + Noto Fonts

    D->>LC: POST /api/prescriptions/:id/release { version, releaseReason }
    LC->>LC: Build sanitized patientFacingSnapshot (only isPatientFacing amendments)
    LC-->>D: 200 OK (patientReleaseSnapshots appended, releaseVersion=1)

    P->>PDF: GET /api/prescriptions/:id/patient-pdf?disposition=attachment
    PDF->>PDF: Verify Patient userId ownership + patientReleaseSnapshots.length > 0
    alt status is 'signed'
        PDF->>Ch: Render latest patientFacingSnapshot (Notice=null, medicines=snapshot.medicines)
    else status is 'superseded' or 'entered_in_error'
        PDF->>Ch: Render Notice-Only Validity PDF (medicines=[], amendments=[])
    end
    Ch->>Ch: Validate codepoints -> Escaped HTML -> Offline CSP Chromium A4 PDF
    Ch-->>PDF: Validated PDF Buffer (<= 15 MB)
    PDF-->>P: 200 application/pdf (Cache-Control: private, no-store, nosniff)
```

### Key Technical Specifications (`prescriptionPdfConfig.js` & `prescriptionPdfTemplate.js`)

| Property | Implemented Configuration |
|---|---|
| Renderer Engine | Local headless Chromium via `playwright-core@1.65.2` (`Blink` + `HarfBuzz`) |
| Browser Binary Discovery | `process.env.PDF_BROWSER_EXECUTABLE_PATH`, Playwright `chromium.executablePath()`, or OS Chrome/Edge/Chromium paths |
| Bundled Portable Fonts (`SIL OFL-1.1`) | `@fontsource/noto-sans@5.3.1` (Latin 400/700), `@fontsource/noto-sans-gujarati@5.3.1` (Gujarati 400/700), `@fontsource/noto-sans-devanagari@5.3.2` (Devanagari 400/700), loaded inline as base64 `woff2` `@font-face` rules |
| Timezone & Layout | `Asia/Kolkata` (`DD MMM YYYY, hh:mm A IST`), A4 portrait (`595.28 x 841.89 pt`), margins `13.5mm` / `19mm` bottom, repeated `THEAD` (`PRESCRIBED MEDICINES`) + dynamic `Page X of Y` footer |
| Security & XSS Controls | Active Chromium sandbox (no `--no-sandbox`), `javaScriptEnabled: false`, `offline: true`, CSP `default-src 'none'; font-src data:; style-src 'unsafe-inline'; img-src data:;`, route interception blocking `http://`, `https://`, and `file://`, HTML entity escaping + Unicode bidi override neutralization (`U+202A–202E`, `U+2066–2069`) |
| Local Logo Validation | `OPTIONAL_CLINIC_SETTINGS`: `clinicName: 'Dental Care'`, `clinicTagline: 'Dental Clinic Management System'`, `clinicLogoPath` env validated via `fs.realpathSync()` within `backend/assets`, regular file check, `.png`/`.jpg`/`.jpeg` extension, `<= 2 MB` |
| Resource Limits & Cleanup | `maxConcurrentRenders: 4`, `renderTimeoutMs: 15000`, `maxOutputPdfBytes: 15 MB`, `finally` closing `page`/`context` and releasing slot, 400ms idle browser pool close, `SIGTERM` shutdown via `closePdfBrowserPool()` in `server.js` |

### Clinical, Audit & Revocation Disclaimers

* **Read-Only Download Policy:** `GET /pdf` and `GET /patient-pdf` perform zero database writes and emit no `PrescriptionAuditLog` records (`AUDIT_ACTIONS` has no download event).
* **No Fabricated Clinic Credentials:** Only explicitly configured clinic name/tagline appear on PDFs—no invented registration numbers, clinic addresses, or physical signature graphics.
* **Application Approval vs. Certified Signature:** Rendered approval lines reflect application-level authenticated clinician signing metadata (`signedAt`, `signedBy`), **not** a legally binding PKI/eSign cryptographic signature.
* **Non-Revocability:** Once a PDF binary is transmitted to a client, previously downloaded copies cannot be remotely invalidated; generation timestamps (`Generated: ... IST`) and status notices communicate generation-time validity.
