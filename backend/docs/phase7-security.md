# Phase 7 – Security Architecture & Controls

Accurate catalog of security controls implemented in `backend/` and documented operational boundaries. (Security protections follow defense-in-depth engineering practices and do not by themselves claim external regulatory compliance certification.)

---

## 1. Authentication & JWT Hardening
* **`backend/utils/generateToken.js` & `backend/middleware/authMiddleware.js`**:
  * **Algorithm Pinning**: Tokens are signed and verified strictly with `{ algorithms: ["HS256"] }`, rejecting `none` or asymmetric/unsupported algorithms (`401`).
  * **Production Secret Validation (`server.js`, `generateToken.js`, `authMiddleware.js`)**: Server startup and auth helpers fail closed if `JWT_SECRET` is absent or, under `NODE_ENV === "production"`, shorter than `32` characters or matches `/change_this/i`.
  * **Strict Header Parsing (`protect`)**: Requires exact two-token `"Bearer <token>"` format; malformed Bearer headers return `401`.
  * **Payload & Account Integrity**: Validates `mongoose.Types.ObjectId.isValid(decoded.id)`, fetches live `User.findById(decoded.id).select("-password")`, verifies account existence (`401`) and `user.isActive` (`403`), and trusts DB-backed `req.user.role` — never trusting client-supplied claims or roles.

## 2. Authorization & IDOR Prevention
* **Two-Layer Enforcement**:
  1. Route middleware `authorizeRoles(...)` blocks unauthorized roles (`403`).
  2. Service layer enforces record-level ownership:
     * **Treating Dentist Binding**: Only the `Dentist` matching `treatment.dentistId` (or having active treatment/clinical appointment care for a `DentalChart`) may mutate clinical records. Transferring a treatment via `PATCH /api/treatments/:id/transfer` immediately revokes the prior dentist (`403`).
     * **Patient Ownership & Release Gate**: Patients cannot query other patients (`403`) and receive `404` on unreleased treatments/sessions or `{ released: false, chart: null }` on unreleased charts.
     * **Administrative Restrictions**: Admins and receptionists cannot mutate clinical records (`403`). Clinical notes, chart revision diffs, and treatment audit logs are withheld from receptionists and patients (admins also receive restricted chart history summaries and stripped clinical notes).

## 3. Request Parsing, Injection, Mass Assignment & Network Controls
* **`backend/app.js`**:
  * **`helmet()`**: Sets hardened HTTP response headers.
  * **`cors()`**: Restricts origins via `CLIENT_URL` (default `http://localhost:5173`) with `credentials: true` and explicit methods/headers (`Content-Type`, `Authorization`).
  * **`resolveTrustProxy(process.env.TRUST_PROXY)`**: Defaults strictly to `false` (ignoring spoofed `X-Forwarded-For` headers unless explicitly configured to `loopback`, `linklocal`, `uniquelocal`, or integer hops `1`–`5`). Invalid values fail startup immediately.
  * **Body Size Limits**: `express.json({ limit: "10mb" })` and `express.urlencoded({ extended: true, limit: "10mb" })`.
  * **Payload Safety Inspection (`inspectPayloadSafety`)**: Recursively scans `req.body`, `req.query`, and `req.params` and returns `400` on:
    * NoSQL operator keys starting with `$` (`$gt`, `$ne`, etc.)
    * Null bytes (`\0`)
    * Prototype pollution keys (`__proto__`, `constructor`, `prototype`)
    * Nesting depth `> 20` (`Excessive request nesting depth.`)
  * **Rate Limiting**: Global `/api` `apiLimiter` (`100` req/15m outside `test`, `5000` in `test`) plus dedicated `authLimiter` (`20` req/15m outside `test`, `5000` in `test`) on `/api/auth/login` and `/api/auth/register`.
* **Express Validators & Mass Assignment Prevention**:
  * All 36 Phase 7 endpoints run `express-validator` chains rejecting server-controlled fields (`treatmentId`, `chartId`, `sessionId`, `sessionNumber`, `status` on create/update, `signedBy`, `finalizedBy`, `amendments`, `patientReleaseSnapshots`, `createdBy`, etc.) with `400`.
  * Services additionally enforce strict `pickAllowed` / `allowlistChartUpdate` field whitelists inside business logic.

## 4. Concurrency, Transactions, Privacy & Error Sanitization
* **Optimistic Concurrency & Snapshot Transactions**:
  * `Treatment`, `DentalChart`, and `TreatmentSession` enable `optimisticConcurrency: true` with explicit `version` tokens checked inside `withTransaction` (`readConcern: 'snapshot'`, `writeConcern: { w: 'majority' }`). Stale versions or Mongo write conflicts throw HTTP `409`.
* **Clinical Record Immutability & Auditability**:
  * `TreatmentAuditLog` and `DentalChartRevision` reject `update*`/`delete*`/`replaceOne` query hooks AND `bulkWrite` mutation/deletion operations (`append-only`).
  * `TreatmentSession` locks finalized sessions against direct edits (`409`), enforces `post('init')`/`pre('save')` append-only checks on `amendments[]` and `patientReleaseSnapshots[]`, and blocks query middleware (`updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `findOneAndReplace`) + `TreatmentSession.bulkWrite` from altering immutable fields (`sessionId`, `sessionNumber`, `treatmentId`, `amendments`, `patientReleaseSnapshots`, `signedBy`, `signedAt`, `finalizedBy`, `finalizedAt`, `createdBy`, dotted paths, `$unset`, `$rename`, `$replaceRoot`, `$replaceWith`, `$project`, `arrayFilters`).
* **Private Clinical Information Protection**:
  * `DentalChart.privateClinicalNotes` and `TreatmentSession.privateClinicalNotes` use `select: false` and are omitted from queries, audit value logs (`[redacted]`/`[updated]`), patient release snapshots, and controller responses (`sanitizeResponse`, `sanitizeChartResponse`, `sanitizeSessionResponse`).
* **Sanitized Error Responses (`backend/middleware/errorMiddleware.js`)**:
  * Maps malformed JSON (`entity.parse.failed`), `CastError`, and `ValidationError` to `400`, and `VersionError` / `11000` duplicate keys to `409`.
  * Redacts MongoDB URIs, `Bearer` JWTs, and password parameters from error messages.
  * Suppresses `500` internal details (`"Internal Server Error"`) and omits `stack` when `NODE_ENV === "production"`.

## 5. Remaining Documented Security & Operational Limitations
1. **Raw MongoDB Driver Operations Bypass ODM Hooks**: Calling `Model.collection.*` directly (for example, controlled test cleanup operations on `TreatmentAuditLog.collection` and `DentalChartRevision.collection`) bypasses Mongoose middleware and model `statics.bulkWrite` wrappers.
2. **External Database Clients Bypass Application Guards**: Direct access via `mongosh`, MongoDB Compass, or MongoDB Atlas Data Explorer operates outside Node/Mongoose protections.
3. **Database Least-Privilege RBAC Required in Production**: MongoDB Atlas database users in production should restrict write/delete privileges per collection, and Network Access IP Access Lists should limit direct cluster connectivity.
4. **Application-Level vs. Database/Cryptographic Immutability**: Mongoose hooks, audit logs, and immutable `patientReleaseSnapshots` provide application-layer tamper resistance, which is not equivalent to WORM storage, database-level append-only triggers, or cryptographic signatures/hash chains.
5. **Development-Only Dependency Advisories**: `npm audit --omit=dev --json` reports `0` production vulnerabilities; `npm audit --json` reports `2` moderate dev-only advisories (`minimatch` `7.0.0 - 11.0.7`: `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`) inside dev dependency `nodemon >=3.1.12`.
