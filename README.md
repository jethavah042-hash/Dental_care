# 🦷 Dental Care – Dental Clinic Management System

> A professional, full-stack **Dental Clinic Management System** built with the **MERN Stack** (MongoDB, Express.js, React.js, Node.js).  
> Developed as an MCA Semester 4 Company Project.

---

## 📌 Project Overview

**Dental Care** is a web-based application designed to digitize and simplify the daily operations of a dental clinic. It provides a centralized platform for:

- 🧑‍⚕️ Patient registration and management
- 📅 Appointment scheduling and tracking
- 🦷 Treatment plans, diagnoses, and prescriptions
- 🧾 Billing, invoicing, and payment records
- 📊 Clinic reports and analytics
- 🔐 Role-based access for Admin, Dentist, Receptionist, and Patient

---

## 🏗️ Technology Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React.js + Vite + Tailwind CSS |
| Backend | Node.js + Express.js |
| **ODM** | Mongoose (`9.13.3` / `mongodb@7.9.1`) |
| **Auth** | JWT + bcryptjs |
| **PDF Engine** | `playwright-core@1.65.2` (Local Chromium) + SIL OFL-1.1 Noto Fonts |
| **Security** | Helmet, CORS, Rate Limiting |

---

## 👥 Roles

| Role | Responsibilities |
|------|-----------------|
| **Admin** | Manage users, services, appointments, reports |
| **Dentist** | View schedule, record examinations, treatments, prescriptions |
| **Receptionist** | Register patients, manage appointments, billing |
| **Patient** | Book appointments, view records, invoices |

---

## 📁 Project Structure

```
Dental_Care/
├── backend/          ← Node.js + Express REST API
│   ├── config/       ← MongoDB Atlas connection & DNS SRV setup
│   ├── controllers/  ← Route handlers (Auth, Patients, Dentists, Appointments, Services, Treatments, Prescriptions)
│   ├── docs/         ← Phase 7 & Phase 8 API, OpenAPI, DB design, security & testing documentation
│   ├── middleware/   ← JWT auth, RBAC & sanitized error handling
│   ├── models/       ← Mongoose schemas & atomic counters
│   ├── routes/       ← Express API route definitions
│   ├── scripts/      ← Automated unit, integration, API & workflow test suites
│   ├── services/     ← Transactional business logic
│   ├── utils/        ← JWT helper, FDI tooth numbering & status transitions
│   ├── validators/   ← Express-validator request schemas
│   ├── app.js
│   └── server.js
└── frontend/         ← React.js (Upcoming)
```

---

## 📚 Phase 7 Clinical Documentation

* [Phase 7 Clinical Management Overview, RBAC, Workflow, Status Transitions & Frontend Guide](backend/docs/phase7-treatment-management.md)
* [Treatment Management API Reference (19 Endpoints)](backend/docs/treatment-api.md)
* [Dental Chart API Reference (9 Endpoints & 52-Tooth FDI System)](backend/docs/dental-chart-api.md)
* [Treatment Session API Reference (8 Endpoints, Finalization & Amendments)](backend/docs/treatment-session-api.md)
* [Phase 7 Database Design & Mermaid ER Diagram](backend/docs/phase7-database-design.md)
* [Phase 7 Security Architecture & Limitations](backend/docs/phase7-security.md)
* [Phase 7 Testing & Verification Report (`182/182` Test Groups, `36/36` Endpoints)](backend/docs/phase7-testing.md)

---

## 💊 Phase 8 Prescription Management Documentation (`39` Endpoints)

* **Overview:** Database-driven **Medicine Categories**, dynamic **Medicine Catalogue**, encounter-linked **Prescription Drafts**, clinical **Signing Snapshots**, append-only **Amendments**, atomic **Replacements & Supersession**, **Entered-in-Error** invalidation, explicit **Patient Releases**, and offline Chromium multilingual A4 **PDF Generation** (English, Gujarati, Hindi via SIL OFL-1.1 Noto fonts).
* **Four Phase 8 Models:** `MedicineCategory` (`MED-CAT-XXXXXX`), `Medicine` (`MED-XXXXXX`), `Prescription` (`DENT-RX-XXXXXX`), and `PrescriptionAuditLog` (`25` named indexes; optimistic concurrency `version`; immutable snapshots & `bulkWrite` guards).
* **Role-Based Access:** Admin (dynamic catalogue CRUD, stats, redacted audit history; no clinical notes/PDFs); Dentist (prescribing, drafts, signing, amendments, replacements, releases, clinical PDFs within authorized encounters/transferred care); Receptionist (restricted administrative metadata only); Patient (own explicitly released snapshots & patient PDFs only; notice-only PDFs with zero medicine instructions when superseded or entered in error).
* **Documentation Links:**
  * [Phase 8 Prescription Management Overview, Architecture, RBAC & Lifecycle](backend/docs/phase8-prescription-management.md)
  * [Medicine Category API Reference (`8` Endpoints)](backend/docs/medicine-category-api.md)
  * [Medicine Catalogue API Reference (`9` Endpoints)](backend/docs/medicine-api.md)
  * [Prescription Management API Reference (`20` Non-PDF Endpoints & `18`-Step Workflow)](backend/docs/prescription-api.md)
  * [Prescription PDF API Reference (`2` Binary Endpoints & Chromium/Noto Architecture)](backend/docs/prescription-pdf-api.md)
  * [Phase 8 Database Design & Mermaid ER Diagram](backend/docs/phase8-database-design.md)
  * [Phase 8 Testing & Verification Report (`1090/1090` Mapped Requirements)](backend/docs/phase8-testing.md)
  * [Phase 8 Security Architecture, Dependency Migration & Verification](backend/docs/phase8-security-verification.md)
  * [Phase 8 Design & Implementation Log](backend/docs/phase8-prescription-design.md)
  * [Phase 8 OpenAPI 3.1 Specification (`YAML`)](backend/docs/phase8-prescription-openapi.yaml)
* **Test Commands & Verified Historical Results (`dental_care_test`):**
  * `npm run test:phase8` (`task-4331`): **`66/66` groups passed (`0` failed, `0` skipped), `1090/1090` requirements**, `915.77s` runner (`exit=0`) across `test:step81` (`70/70`), `test:step82` (`120/120`, offline), `test:step83` (`100/100`), `test:step84` (`140/140`), `test:step85` (`160/160`), `test:step86` (`180/180`), `test:step87` (`120/120`), and `test:step88` (`200/200`).
  * `npm run test:migration` (`task-4388`): **`6/6` passed**, `50.83s` (`exit=0`, Phase `1`–`6` under `mongoose@9.13.3` + `mongodb@7.9.1`).
  * `node --trace-warnings scripts/fullTreatmentTest.js` (`task-4393`): **`182/182` groups, `175/175` requirements, `36/36` Phase 7 endpoints**, `412.88s` (`exit=0`).
* **PDF & Security Operational Prerequisites:** Requires Playwright Chromium or OS Chrome/Chromium (`PDF_BROWSER_EXECUTABLE_PATH`), MongoDB Atlas active outbound IP allowlisting, and least-privilege DB roles. Production dependencies report `0` vulnerabilities (`npm audit --omit=dev`); dev-only `nodemon@3.1.14` retains `2` moderate `minimatch@10.2.6` advisories. Electronic approval is application-level (not a certified PKI/eSign signature), and downloaded PDFs cannot be remotely revoked.

---

## 🚀 Getting Started

### Prerequisites
- Node.js >= 18.x
- MongoDB Atlas account (replica set with transaction support)
- npm

### Backend Setup

```bash
# 1. Clone the repository
git clone https://github.com/jethavah042-hash/Dental_care.git
cd Dental_care/backend

# 2. Install dependencies
npm install

# 3. Configure environment variables
cp .env.example .env
# Edit .env and add your MongoDB Atlas URIs and JWT_SECRET

# 4. Start development server
npm run dev

# 5. Run Phase 7 comprehensive test suite (uses MONGODB_URI_TEST -> dental_care_test)
npm test
```

---

## 🌐 API Endpoints

| Module | Base Path | Endpoints / Description |
|--------|-----------|-------------------------|
| Health | `/api/health` | `GET /api/health` — Server and MongoDB connectivity check |
| Auth & Users | `/api/auth` | Registration, login, profile & password management |
| Patients | `/api/patients` | Patient profile registration & clinical metadata |
| Dentists | `/api/dentists` | Dentist profiles, schedules & assignments |
| Appointments | `/api/appointments` | Transactional booking, slot reservations (`Asia/Kolkata`) & status transitions |
| Dental Services | `/api/dental-services`, `/api/service-categories` | Service catalogue, pricing (`INR`) & categories |
| Treatment Management | `/api/treatments` | 19 endpoints — see [Treatment API Docs](backend/docs/treatment-api.md) |
| Dental Charts | `/api/dental-charts` | 9 endpoints — see [Dental Chart API Docs](backend/docs/dental-chart-api.md) |
| Treatment Sessions | `/api/treatment-sessions` | 8 endpoints — see [Treatment Session API Docs](backend/docs/treatment-session-api.md) |
| Medicine Categories | `/api/medicine-categories` | 8 endpoints — see [Medicine Category API Docs](backend/docs/medicine-category-api.md) |
| Medicines Catalogue | `/api/medicines` | 9 endpoints — see [Medicine API Docs](backend/docs/medicine-api.md) |
| Prescriptions & PDFs | `/api/prescriptions` | 20 REST + 2 PDF endpoints — see [Prescription API](backend/docs/prescription-api.md) & [PDF API](backend/docs/prescription-pdf-api.md) |

---

## 🔧 Environment Variables

Copy `backend/.env.example` to `backend/.env` and configure:

```env
PORT=5002
NODE_ENV=development
MONGODB_URI=your_mongodb_atlas_connection_string
MONGODB_URI_TEST=your_mongodb_atlas_test_connection_string
JWT_SECRET=your_jwt_secret_key
JWT_EXPIRES_IN=7d
CLIENT_URL=http://localhost:5173
TRUST_PROXY=false
APPOINTMENT_SLOT_MINUTES=30
```

---

## 📦 Development Phases

- [x] **Phase 1** – Backend Foundation (server, DB connection, health API)
- [x] **Phase 2** – Authentication (register, login, HS256 JWT, RBAC, password management)
- [x] **Phase 3** – Patient Management
- [x] **Phase 4** – Dentist Management & Schedules
- [x] **Phase 5** – Appointment Management (transactional slot reservations)
- [x] **Phase 6** – Dental Services & Categories Management
- [x] **Phase 7** – Clinical Workflow (Treatments, FDI Dental Charts, Treatment Sessions, Security & Documentation)
- [x] **Phase 8** – Prescription Management (Medicine Categories, Dynamic Medicines, Signing/Lifecycle/Releases, Multilingual Chromium PDF, Security & API Docs)
- [ ] **Phase 9** – Billing, Payments, Notifications & Frontend Integration
- [ ] **Phase 10** – Reports, QA & Deployment

---

## 🔒 Security

- Passwords hashed with **bcryptjs**
- `HS256` JWT authentication with server-side DB user & active-status checks (`authMiddleware.js`)
- Record-level authorization & role-based response projection (IDOR prevention, released-only patient snapshots)
- **Helmet.js** HTTP security headers, **CORS** restricted to `CLIENT_URL`, validated `TRUST_PROXY` (defaults to `false`)
- Payload safety inspection (blocks NoSQL `$` operators, null bytes, prototype keys, nesting depth `> 20`)
- Global `/api` and authentication `/api/auth/login` + `/api/auth/register` **rate limiting**
- MongoDB transactions, optimistic concurrency (`version`), append-only audit/revision logs & `bulkWrite` guards
- `.env` excluded from Git — never commit secrets

---

## 👨‍💻 Author

**Hardik Jethava**  
MCA Semester 4 | Company Project  
GitHub: [@jethavah042-hash](https://github.com/jethavah042-hash)

---

## 📄 License

This project is for academic and demonstration purposes.
