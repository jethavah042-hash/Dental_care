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
| Database | MongoDB Atlas |
| ODM | Mongoose |
| Auth | JWT + bcryptjs |
| Security | Helmet, CORS, Rate Limiting |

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
│   ├── controllers/  ← Route handlers (Auth, Patients, Dentists, Appointments, Services, Treatments)
│   ├── docs/         ← Phase 7 clinical API, DB design, security & testing documentation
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
- [ ] **Phase 8** – Billing & Payments / Frontend Integration
- [ ] **Phase 9** – Notifications & Reports
- [ ] **Phase 10** – QA & Deployment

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
