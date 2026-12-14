const path = require('path');
const crypto = require('crypto');
process.env.NODE_ENV = 'test';
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);

const request = require('supertest');
const moment = require('moment-timezone');

const app = require('../app');
const generateToken = require('../utils/generateToken');
const { protect } = require('../middleware/authMiddleware');
const { errorHandler } = require('../middleware/errorMiddleware');

const User = require('../models/User');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const Appointment = require('../models/Appointment');
const AppointmentSlotReservation = require('../models/AppointmentSlotReservation');
const ServiceCategory = require('../models/ServiceCategory');
const DentalService = require('../models/DentalService');
const Treatment = require('../models/Treatment');
const TreatmentSession = require('../models/TreatmentSession');
const DentalChart = require('../models/DentalChart');
const DentalChartRevision = require('../models/DentalChartRevision');
const TreatmentAuditLog = require('../models/TreatmentAuditLog');
const Counter = require('../models/Counter');

const results = { passed: 0, failed: 0, skipped: 0 };
const created = {
  users: [],
  patients: [],
  dentists: [],
  categories: [],
  services: [],
  appointments: [],
  treatments: [],
  sessions: [],
  charts: [],
};
const runId = crypto.randomUUID();
const usedPhones = new Set();
let databaseReady = false;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function safeMessage(error) {
  return String(error?.message || error || 'Unknown error')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted MongoDB URI]')
    .replace(/(password|passwd|pwd)=([^&\s]+)/gi, '$1=[redacted]');
}

async function test(name, work, allowWithoutDatabase = false) {
  if (!databaseReady && !allowWithoutDatabase) {
    results.skipped += 1;
    console.log(`SKIP: ${name} - test database setup did not complete`);
    return;
  }
  try {
    await work();
    results.passed += 1;
    console.log(`PASS: ${name}`);
  } catch (error) {
    results.failed += 1;
    console.log(`FAIL: ${name} - ${safeMessage(error)}`);
  }
}

function uniqueToken() {
  return crypto.randomUUID().replace(/-/g, '');
}

function phone() {
  let value;
  do {
    value = `${crypto.randomInt(6, 10)}${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  } while (usedPhones.has(value));
  usedPhones.add(value);
  return value;
}

async function createUser(role, label) {
  const token = uniqueToken();
  const user = await User.create({
    fullName: `Step78 ${label}`,
    email: `s78-${role.slice(0, 3)}-${token.slice(0, 16)}@example.com`,
    phone: phone(),
    password: 'TestPass123!',
    role,
    isActive: true,
  });
  created.users.push(user._id);
  return user;
}

async function createDentist(user, admin, label) {
  const token = uniqueToken();
  const dentist = await Dentist.create({
    userId: user._id,
    fullName: user.fullName,
    email: `s78doc-${token.slice(0, 16)}@example.com`,
    phone: phone(),
    gender: 'male',
    dateOfBirth: new Date('1983-03-15'),
    specialization: 'Prosthodontics',
    experienceYears: 8,
    licenseNumber: `S78-${label}-${runId}-${token}`,
    consultationFee: 700,
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    workingHours: { startTime: '09:00', endTime: '17:00' },
    createdBy: admin._id,
  });
  created.dentists.push(dentist._id);
  return dentist;
}

async function createPatient(user, admin) {
  const patient = await Patient.create({
    userId: user._id,
    fullName: user.fullName,
    email: user.email,
    phone: phone(),
    dateOfBirth: new Date('1993-11-10'),
    gender: 'female',
    isActive: true,
    createdBy: admin._id,
  });
  created.patients.push(patient._id);
  return patient;
}

async function loginToken(user, password = 'TestPass123!') {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email: user.email, password });
  assert(res.status === 200 && res.body?.data?.token, `Login failed for ${user.role}: ${res.status}`);
  return res.body.data.token;
}

function toObjectIds(values, label = 'identifier') {
  if (!Array.isArray(values) || values.length === 0) return [];
  const seen = new Set();
  const objectIds = [];
  for (const value of values) {
    const raw = value && typeof value === 'object' && value._id ? value._id : value;
    if (raw instanceof mongoose.Types.ObjectId) {
      const hex = raw.toString();
      if (!seen.has(hex)) {
        seen.add(hex);
        objectIds.push(raw);
      }
      continue;
    }
    const str = String(raw || '').trim();
    if (!mongoose.Types.ObjectId.isValid(str)) {
      throw new Error(`Invalid ObjectId in cleanup (${label}): ${str}`);
    }
    if (!seen.has(str)) {
      seen.add(str);
      objectIds.push(new mongoose.Types.ObjectId(str));
    }
  }
  return objectIds;
}

async function cleanup() {
  const hasOwned = Object.values(created).some((arr) => arr.length > 0);
  if (hasOwned && mongoose.connection.readyState !== 1) {
    throw new Error('Cannot clean up synthetic records without active test DB connection.');
  }

  const treatmentIds = toObjectIds(created.treatments, 'treatments');
  const sessionIds = toObjectIds(created.sessions, 'sessions');
  const chartIds = toObjectIds(created.charts, 'charts');
  const patientIds = toObjectIds(created.patients, 'patients');
  const appointmentIds = toObjectIds(created.appointments, 'appointments');
  const serviceIds = toObjectIds(created.services, 'services');
  const categoryIds = toObjectIds(created.categories, 'categories');
  const dentistIds = toObjectIds(created.dentists, 'dentists');
  const userIds = toObjectIds(created.users, 'users');
  const counterKeys = treatmentIds.map((id) => `treatmentSessionNumber_${id.toString()}`);

  const deleted = {
    counters: 0,
    audits: 0,
    revisions: 0,
    sessions: 0,
    charts: 0,
    treatments: 0,
    slotReservations: 0,
    appointments: 0,
    services: 0,
    categories: 0,
    patients: 0,
    dentists: 0,
    users: 0,
  };

  if (counterKeys.length) {
    deleted.counters += (await Counter.deleteMany({ _id: { $in: counterKeys } })).deletedCount || 0;
  }

  const auditOrFilters = [];
  if (treatmentIds.length) auditOrFilters.push({ treatmentId: { $in: treatmentIds } });
  if (sessionIds.length) auditOrFilters.push({ entityId: { $in: sessionIds } });
  if (chartIds.length) auditOrFilters.push({ dentalChartId: { $in: chartIds } });
  if (patientIds.length) auditOrFilters.push({ patientId: { $in: patientIds } });
  if (auditOrFilters.length) {
    deleted.audits += (await TreatmentAuditLog.collection.deleteMany({ $or: auditOrFilters })).deletedCount || 0;
  }

  const revisionOrFilters = [];
  if (chartIds.length) revisionOrFilters.push({ dentalChartId: { $in: chartIds } });
  if (patientIds.length) revisionOrFilters.push({ patientId: { $in: patientIds } });
  if (revisionOrFilters.length) {
    deleted.revisions += (await DentalChartRevision.collection.deleteMany({ $or: revisionOrFilters })).deletedCount || 0;
  }

  if (treatmentIds.length || sessionIds.length) {
    const sessionOrFilters = [];
    if (treatmentIds.length) sessionOrFilters.push({ treatmentId: { $in: treatmentIds } });
    if (sessionIds.length) sessionOrFilters.push({ _id: { $in: sessionIds } });
    deleted.sessions += (await TreatmentSession.deleteMany({ $or: sessionOrFilters })).deletedCount || 0;
  }

  if (chartIds.length) {
    deleted.charts += (await DentalChart.deleteMany({ _id: { $in: chartIds } })).deletedCount || 0;
  }
  if (treatmentIds.length) {
    deleted.treatments += (await Treatment.deleteMany({ _id: { $in: treatmentIds } })).deletedCount || 0;
  }
  if (appointmentIds.length) {
    deleted.slotReservations += (await AppointmentSlotReservation.deleteMany({ appointmentId: { $in: appointmentIds } })).deletedCount || 0;
    deleted.appointments += (await Appointment.deleteMany({ _id: { $in: appointmentIds } })).deletedCount || 0;
  }
  if (serviceIds.length) {
    deleted.services += (await DentalService.deleteMany({ _id: { $in: serviceIds } })).deletedCount || 0;
  }
  if (categoryIds.length) {
    deleted.categories += (await ServiceCategory.deleteMany({ _id: { $in: categoryIds } })).deletedCount || 0;
  }
  if (patientIds.length) {
    deleted.patients += (await Patient.deleteMany({ _id: { $in: patientIds } })).deletedCount || 0;
  }
  if (dentistIds.length) {
    deleted.dentists += (await Dentist.deleteMany({ _id: { $in: dentistIds } })).deletedCount || 0;
  }
  if (userIds.length) {
    deleted.users += (await User.deleteMany({ _id: { $in: userIds } })).deletedCount || 0;
  }

  const remaining = await Promise.all([
    revisionOrFilters.length ? DentalChartRevision.collection.countDocuments({ $or: revisionOrFilters }) : 0,
    auditOrFilters.length ? TreatmentAuditLog.collection.countDocuments({ $or: auditOrFilters }) : 0,
    counterKeys.length ? Counter.countDocuments({ _id: { $in: counterKeys } }) : 0,
    sessionIds.length || treatmentIds.length
      ? TreatmentSession.countDocuments({
          $or: [
            ...(treatmentIds.length ? [{ treatmentId: { $in: treatmentIds } }] : []),
            ...(sessionIds.length ? [{ _id: { $in: sessionIds } }] : []),
          ],
        })
      : 0,
    treatmentIds.length ? Treatment.countDocuments({ _id: { $in: treatmentIds } }) : 0,
    chartIds.length ? DentalChart.countDocuments({ _id: { $in: chartIds } }) : 0,
    appointmentIds.length ? AppointmentSlotReservation.countDocuments({ appointmentId: { $in: appointmentIds } }) : 0,
    appointmentIds.length ? Appointment.countDocuments({ _id: { $in: appointmentIds } }) : 0,
    serviceIds.length ? DentalService.countDocuments({ _id: { $in: serviceIds } }) : 0,
    categoryIds.length ? ServiceCategory.countDocuments({ _id: { $in: categoryIds } }) : 0,
    patientIds.length ? Patient.countDocuments({ _id: { $in: patientIds } }) : 0,
    dentistIds.length ? Dentist.countDocuments({ _id: { $in: dentistIds } }) : 0,
    userIds.length ? User.countDocuments({ _id: { $in: userIds } }) : 0,
  ]);
  assert(remaining.every((count) => count === 0), `Synthetic records remain after cleanup: ${JSON.stringify(remaining)}`);

  return {
    chartIds,
    treatmentIds,
    sessionIds,
    auditOrFilters,
    revisionOrFilters,
    deleted,
  };
}

async function main() {
  const uri = process.env.MONGODB_URI_TEST;
  console.log(`MONGODB_URI_TEST available: ${uri ? 'true' : 'false'}`);
  if (!uri) {
    results.skipped = 16;
    console.log('SKIP: Phase 7 Security & Workflow suite - MONGODB_URI_TEST unavailable');
    console.log('\nPhase 7 Security & Workflow summary: 0 passed, 0 failed, 16 skipped');
    return;
  }

  let admin, receptionist, dentistUser, outsiderDentistUser, patientUser, outsiderPatientUser;
  let adminToken, receptionistToken, dentistToken, outsiderDentistToken, patientToken, outsiderPatientToken;
  let dentist, outsiderDentist, patient, outsiderPatient;
  let wfCategory, wfService, wfAppt1, wfAppt2, wfTreatment, wfChart, wfSession1, wfSession2;

  try {
    await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 15000 });
    assert(mongoose.connection.name === 'dental_care_test', `Wrong DB '${mongoose.connection.name}'`);
    console.log(`Database verification: ${mongoose.connection.name}`);

    admin = await createUser('admin', 'Admin');
    receptionist = await createUser('receptionist', 'Receptionist');
    dentistUser = await createUser('dentist', 'DentistMain');
    outsiderDentistUser = await createUser('dentist', 'DentistOther');
    patientUser = await createUser('patient', 'PatientMain');
    outsiderPatientUser = await createUser('patient', 'PatientOther');

    dentist = await createDentist(dentistUser, admin, 'DocMain');
    outsiderDentist = await createDentist(outsiderDentistUser, admin, 'DocOther');
    patient = await createPatient(patientUser, admin);
    outsiderPatient = await createPatient(outsiderPatientUser, admin);

    adminToken = await loginToken(admin);
    receptionistToken = await loginToken(receptionist);
    dentistToken = await loginToken(dentistUser);
    outsiderDentistToken = await loginToken(outsiderDentistUser);
    patientToken = await loginToken(patientUser);
    outsiderPatientToken = await loginToken(outsiderPatientUser);

    databaseReady = true;
  } catch (setupErr) {
    results.failed += 1;
    console.log(`FAIL: Security & workflow setup - ${safeMessage(setupErr)}`);
  }

  try {
    // ── Security Gap Closure Tests ────────────────────────────────────────────
    await test('1. Nested NoSQL operator and null-byte key rejection', async () => {
      const nestedDollar = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          patientId: patient._id,
          dentistId: dentist._id,
          appointmentId: new mongoose.Types.ObjectId(),
          treatmentTitle: 'Nested check',
          chiefComplaint: 'Check',
          clinicalExamination: { oral: { findings: { $where: 'function(){return true}' } } },
        });
      assert(nestedDollar.status === 400, `Nested $where not blocked: ${nestedDollar.status}`);

      const nullByte = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ 'null\0key': 'bad' });
      assert(nullByte.status === 400, `Null-byte key not blocked: ${nullByte.status}`);
    });

    await test('2. Excessively nested payload rejection (depth > 20)', async () => {
      let deep = { leaf: 'ok' };
      for (let i = 0; i < 24; i += 1) deep = { child: deep };
      const res = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          patientId: patient._id,
          dentistId: dentist._id,
          appointmentId: new mongoose.Types.ObjectId(),
          treatmentTitle: 'Depth test',
          chiefComplaint: 'Depth check',
          clinicalExamination: deep,
        });
      assert(res.status === 400 && /nesting depth/i.test(res.body.message), `Expected 400 depth guard, got ${res.status}`);
    });

    await test('3. Malformed JSON, oversized payload, and safe error response redaction', async () => {
      const badJson = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .set('Content-Type', 'application/json')
        .send('{"bad": ');
      assert(badJson.status === 400 && badJson.body.success === false, `Malformed JSON returned ${badJson.status}`);

      const origEnv = process.env.NODE_ENV;
      try {
        process.env.NODE_ENV = 'production';
        let capturedStatus;
        let capturedBody;
        const fakeErr = new Error('mongodb+srv://user:secret@cluster/db Bearer abc.def.ghi password=topsecret');
        errorHandler(fakeErr, {}, {
          statusCode: 200,
          status(code) { capturedStatus = code; return this; },
          json(body) { capturedBody = body; return this; },
        }, () => {});
        assert(capturedStatus === 500 && capturedBody.message === 'Internal Server Error' && !capturedBody.stack, 'Production error leaked internals');

        let clientStatus;
        let clientBody;
        const clientErr = new Error('Fail with mongodb+srv://u:p@h/db Bearer aaa.bbb.ccc password=123');
        clientErr.statusCode = 400;
        errorHandler(clientErr, {}, {
          statusCode: 200,
          status(code) { clientStatus = code; return this; },
          json(body) { clientBody = body; return this; },
        }, () => {});
        assert(clientStatus === 400 && !clientBody.message.includes('u:p@h') && !clientBody.message.includes('aaa.bbb.ccc') && !clientBody.message.includes('123'), 'Credentials/Bearer leaked in 400 message');
      } finally {
        process.env.NODE_ENV = origEnv;
      }
    });

    await test('4. Production JWT secret validation and middleware guard', async () => {
      const origEnv = process.env.NODE_ENV;
      const origSecret = process.env.JWT_SECRET;
      try {
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = 'dental_care_jwt_secret_change_this_in_production';
        let threw = false;
        try {
          generateToken({ id: admin._id, role: 'admin' });
        } catch (err) {
          threw = /Insecure JWT_SECRET/i.test(err.message);
        }
        assert(threw, 'generateToken allowed insecure placeholder JWT_SECRET in production');

        let statusOut;
        await protect({ headers: { authorization: `Bearer ${adminToken}` } }, {
          status(code) { statusOut = code; return this; },
          json() { return this; },
        }, () => {});
        assert(statusOut === 500, 'protect middleware did not reject weak production JWT_SECRET');
      } finally {
        process.env.NODE_ENV = origEnv;
        process.env.JWT_SECRET = origSecret;
      }
    });

    await test('5. Helmet security headers, trust proxy default false (spoofed X-Forwarded-For ignored), CORS, and rate-limiter headers', async () => {
      assert(app.get('trust proxy') === false, `Expected default trust proxy false, got ${app.get('trust proxy')}`);
      const res1 = await request(app)
        .get('/api/health')
        .set('X-Forwarded-For', '203.0.113.10')
        .set('Origin', process.env.CLIENT_URL || 'http://localhost:5173');
      const res2 = await request(app)
        .get('/api/health')
        .set('X-Forwarded-For', '203.0.113.99')
        .set('Origin', process.env.CLIENT_URL || 'http://localhost:5173');
      assert(res1.status === 200 && res2.status === 200);
      assert(res1.headers['x-content-type-options'] === 'nosniff', 'Helmet X-Content-Type-Options missing');
      assert(res1.headers['ratelimit-limit'] !== undefined, 'RateLimit headers missing on /api routes');
      // If X-Forwarded-For were trusted blindly, both spoofed IPs would reset remaining count to identical values
      assert(Number(res2.headers['ratelimit-remaining']) < Number(res1.headers['ratelimit-remaining']), 'Spoofed X-Forwarded-For bypassed IP rate-limit tracking');
      assert(res1.headers['access-control-allow-origin'] !== '*', 'Wildcard CORS must not be active');
    });

    await test('6. Nested mass assignment rejection', async () => {
      const res = await request(app)
        .post('/api/treatment-sessions')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          treatmentId: new mongoose.Types.ObjectId(),
          appointmentId: new mongoose.Types.ObjectId(),
          proceduresPerformed: [{ procedureName: 'Crown', isAdmin: true }],
        });
      // Either fails validator or service allowlist with 400/404, never persists unknown nested fields
      assert([400, 404].includes(res.status), `Expected 400/404 on nested mass assignment, got ${res.status}`);
    });

    // ── Phase 1–5 Regression Checks (Safe DB-Verified) ────────────────────────
    await test('7. Phase 1-2 Regression: Register role-escalation guard, login, getMe, change-password', async () => {
      const regToken = uniqueToken().slice(0, 12);
      const regRes = await request(app)
        .post('/api/auth/register')
        .send({
          fullName: 'Reg Test Patient',
          email: `s78reg-${regToken}@example.com`,
          phone: phone(),
          password: 'Password123',
          role: 'admin',
        });
      assert(regRes.status === 201 && regRes.body.data.user.role === 'patient', 'Public register allowed non-patient role');
      created.users.push(regRes.body.data.user.id);

      const logRes = await request(app)
        .post('/api/auth/login')
        .send({ email: `s78reg-${regToken}@example.com`, password: 'Password123' });
      assert(logRes.status === 200 && logRes.body.data.token);
      const tok = logRes.body.data.token;

      const meRes = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${tok}`);
      assert(meRes.status === 200 && meRes.body.data.user.role === 'patient');

      const cpRes = await request(app)
        .patch('/api/auth/change-password')
        .set('Authorization', `Bearer ${tok}`)
        .send({ currentPassword: 'Password123', newPassword: 'Password456' });
      assert(cpRes.status === 200);
    });

    // ── End-to-End 28-Step Clinical Workflow (Section 11) ─────────────────────
    await test('8. Full Clinical Workflow Steps 1-9: Service, Appointment (30m + double-book 409), Treatment, Diagnosis, Procedure', async () => {
      const catRes = await request(app)
        .post('/api/service-categories')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ categoryName: `WF Category ${runId}`, description: 'Workflow end-to-end category' });
      assert(catRes.status === 201, `Category create failed: ${catRes.status}`);
      wfCategory = catRes.body.data.category;
      created.categories.push(wfCategory._id);

      const srvRes = await request(app)
        .post('/api/dental-services')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          serviceName: `WF Zirconia Crown ${runId}`,
          categoryId: wfCategory._id,
          shortDescription: 'Full coverage crown',
          description: 'End-to-end workflow crown service',
          price: 6000,
          currency: 'INR',
          durationMinutes: 45,
          assignedDentists: [dentist._id],
        });
      assert(srvRes.status === 201, `Service create failed: ${srvRes.status}`);
      wfService = srvRes.body.data.dentalService;
      created.services.push(wfService._id);

      const patRead = await request(app).get(`/api/patients/${patient._id}`).set('Authorization', `Bearer ${adminToken}`);
      assert(patRead.status === 200);
      const docRead = await request(app).get(`/api/dentists/${dentist._id}`).set('Authorization', `Bearer ${adminToken}`);
      assert(docRead.status === 200);

      const date1 = moment.tz('Asia/Kolkata').add(12, 'days').format('YYYY-MM-DD');
      const aptRes = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          patientId: patient._id,
          dentistId: dentist._id,
          dentalServiceId: wfService._id,
          appointmentDate: date1,
          startTime: '10:00',
          reasonForVisit: 'Fractured tooth crown consultation',
          appointmentType: 'Consultation',
        });
      assert(aptRes.status === 201 && aptRes.body.data.appointment.durationMinutes === 30, `Appointment create failed: ${aptRes.status}`);
      wfAppt1 = aptRes.body.data.appointment;
      created.appointments.push(wfAppt1._id);

      // Verify double-booking guard
      const dupApt = await request(app)
        .post('/api/appointments')
        .set('Authorization', `Bearer ${receptionistToken}`)
        .send({
          patientId: outsiderPatient._id,
          dentistId: dentist._id,
          dentalServiceId: wfService._id,
          appointmentDate: date1,
          startTime: '10:00',
          reasonForVisit: 'Conflicting booking',
          appointmentType: 'Consultation',
        });
      assert(dupApt.status === 409, `Double booking returned ${dupApt.status}`);

      await request(app).patch(`/api/appointments/${wfAppt1._id}/status`).set('Authorization', `Bearer ${receptionistToken}`).send({ status: 'confirmed' });
      await request(app).patch(`/api/appointments/${wfAppt1._id}/status`).set('Authorization', `Bearer ${receptionistToken}`).send({ status: 'checked_in' });

      const trRes = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          patientId: patient._id,
          dentistId: dentist._id,
          appointmentId: wfAppt1._id,
          dentalServiceId: wfService._id,
          treatmentTitle: 'Workflow Tooth 36 Crown',
          chiefComplaint: 'Cracked lower left molar',
          affectedTeeth: ['36'],
          clinicalNotes: 'WF PRIVATE TREATMENT NOTE',
          treatmentPlan: [
            { procedureName: 'Tooth preparation', toothNumbers: ['36'], estimatedCost: 2500, isRequired: true },
          ],
        });
      assert(trRes.status === 201);
      wfTreatment = trRes.body.data.treatment;
      created.treatments.push(wfTreatment._id);

      wfTreatment = (await request(app)
        .post(`/api/treatments/${wfTreatment._id}/diagnoses`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: wfTreatment.version, diagnosisName: 'Cracked tooth syndrome', diagnosisCode: 'K03.81', toothNumbers: ['36'] })).body.data.treatment;

      wfTreatment = (await request(app)
        .post(`/api/treatments/${wfTreatment._id}/procedures`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: wfTreatment.version, procedureName: 'Final crown delivery', dentalServiceId: wfService._id, toothNumbers: ['36'], estimatedCost: 3500, isRequired: true })).body.data.treatment;

      wfTreatment = (await request(app)
        .patch(`/api/treatments/${wfTreatment._id}/status`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: wfTreatment.version, status: 'planned' })).body.data.treatment;
      assert(wfTreatment.estimatedCost === 6000 && wfTreatment.treatmentPlan.length === 2);
    });

    await test('9. Full Clinical Workflow Steps 10-12: Dental Chart, Tooth Condition & Surface Update', async () => {
      const chRes = await request(app)
        .post('/api/dental-charts')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          patientId: patient._id,
          dentitionType: 'mixed',
          teeth: [{ toothNumber: '36', presenceStatus: 'present', conditions: ['fractured'] }],
          generalFindings: 'Molar cusp crack observed',
          privateClinicalNotes: 'WF PRIVATE CHART NOTE',
          changeReason: 'Workflow baseline chart',
        });
      assert(chRes.status === 201);
      wfChart = chRes.body.data.chart;
      created.charts.push(wfChart._id);

      wfChart = (await request(app)
        .patch(`/api/dental-charts/patient/${patient._id}/teeth/36`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: wfChart.version, conditions: ['fractured', 'sensitive'], changeReason: 'Sensitivity recorded' })).body.data.chart;

      wfChart = (await request(app)
        .patch(`/api/dental-charts/patient/${patient._id}/teeth/36/surfaces/O`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: wfChart.version, conditions: ['fractured'], observations: 'Mesio-occlusal crack line', changeReason: 'Surface mapped' })).body.data.chart;
      assert(wfChart.version === 2);
    });

    await test('10. Full Clinical Workflow Steps 13-17: Session 1, Finalize + Procedure 1 Completion & Progress', async () => {
      const s1Res = await request(app)
        .post('/api/treatment-sessions')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          treatmentId: wfTreatment._id,
          appointmentId: wfAppt1._id,
          sessionTitle: 'Crown Prep Visit',
          sessionDate: new Date().toISOString(),
          procedureIds: [wfTreatment.treatmentPlan[0]._id],
          treatedTeeth: ['36'],
          clinicalFindings: 'Core intact after preparation.',
          privateClinicalNotes: 'WF PRIVATE SESSION NOTE',
          durationMinutes: 45,
          estimatedSessionCost: 2500,
        });
      assert(s1Res.status === 201);
      wfSession1 = s1Res.body.data.session;
      created.sessions.push(wfSession1._id);

      wfSession1 = (await request(app)
        .patch(`/api/treatment-sessions/${wfSession1._id}`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: wfSession1.version, observations: 'Temporary crown placed.' })).body.data.session;

      const chartVersionBefore = wfChart.version;
      const fin1 = await request(app)
        .post(`/api/treatment-sessions/${wfSession1._id}/finalize`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          version: wfSession1.version,
          sessionOutcome: 'Preparation and impression completed.',
          completedProcedureIds: [wfTreatment.treatmentPlan[0]._id],
          completeAppointment: true,
        });
      assert(fin1.status === 200 && fin1.body.data.session.status === 'completed');
      wfSession1 = fin1.body.data.session;

      // Verify chart untouched & treatment progress updated to 50% without auto-completing treatment
      const chartAfter = await DentalChart.findById(wfChart._id).lean();
      assert(chartAfter.version === chartVersionBefore, 'Session finalization mutated dental chart');
      wfTreatment = (await request(app).get(`/api/treatments/${wfTreatment._id}`).set('Authorization', `Bearer ${dentistToken}`)).body.data.treatment;
      assert(wfTreatment.progressPercentage === 50 && wfTreatment.status !== 'completed');
    });

    await test('11. Concurrent finalization protection (409 on competing request)', async () => {
      const date2 = moment.tz('Asia/Kolkata').add(18, 'days').format('YYYY-MM-DD');
      const fuRes = await request(app)
        .post(`/api/treatments/${wfTreatment._id}/follow-up-appointments`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: wfTreatment.version, appointmentDate: date2, startTime: '14:00', followUpReason: 'Crown delivery' });
      assert(fuRes.status === 201);
      wfAppt2 = fuRes.body.data.appointment;
      created.appointments.push(wfAppt2._id);
      wfTreatment = fuRes.body.data.treatment;
      await Appointment.updateOne({ _id: wfAppt2._id }, { $set: { status: 'checked_in' } });

      wfSession2 = (await request(app)
        .post('/api/treatment-sessions')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          treatmentId: wfTreatment._id,
          appointmentId: wfAppt2._id,
          sessionTitle: 'Crown Delivery Visit',
          sessionDate: new Date(Date.now() + 60000).toISOString(),
          procedureIds: [wfTreatment.treatmentPlan[1]._id],
          treatedTeeth: ['36'],
          clinicalFindings: 'Crown fit verified.',
        })).body.data.session;
      created.sessions.push(wfSession2._id);

      const outcomes = await Promise.all([
        request(app).post(`/api/treatment-sessions/${wfSession2._id}/finalize`).set('Authorization', `Bearer ${dentistToken}`).send({
          version: wfSession2.version,
          sessionOutcome: 'Crown cemented.',
          completedProcedureIds: [wfTreatment.treatmentPlan[1]._id],
        }),
        request(app).post(`/api/treatment-sessions/${wfSession2._id}/finalize`).set('Authorization', `Bearer ${dentistToken}`).send({
          version: wfSession2.version,
          sessionOutcome: 'Crown cemented.',
          completedProcedureIds: [wfTreatment.treatmentPlan[1]._id],
        }),
      ]);
      const ok = outcomes.filter((r) => r.status === 200);
      const conflict = outcomes.filter((r) => r.status === 409);
      assert(ok.length === 1 && conflict.length === 1, `Expected 1x200 + 1x409 on concurrent finalize, got ${outcomes.map((r) => r.status).join(',')}`);
      wfSession2 = ok[0].body.data.session;
    });

    await test('12. Concurrent amendment and release protection (409 conflict handling)', async () => {
      const outcomes = await Promise.all([
        request(app).post(`/api/treatment-sessions/${wfSession2._id}/amendments`).set('Authorization', `Bearer ${dentistToken}`).send({
          version: wfSession2.version,
          reason: 'Lot documentation',
          clinicalInformation: 'Zirconia block batch #Z-2026.',
        }),
        request(app).post(`/api/treatment-sessions/${wfSession2._id}/release`).set('Authorization', `Bearer ${dentistToken}`).send({
          version: wfSession2.version,
          releaseReason: 'Concurrent release test',
        }),
      ]);
      const wins = outcomes.filter((r) => r.status === 200 || r.status === 201);
      const conflicts = outcomes.filter((r) => r.status === 409);
      assert(wins.length === 1 && conflicts.length === 1, `Expected 1 win + 1x409 on concurrent amendment/release, got ${outcomes.map((r) => r.status).join(',')}`);
      wfSession2 = wins[0].body.data.session;
      if (!wfSession2.amendments?.length) {
        wfSession2 = (await request(app).post(`/api/treatment-sessions/${wfSession2._id}/amendments`).set('Authorization', `Bearer ${dentistToken}`).send({
          version: wfSession2.version,
          reason: 'Lot documentation',
          clinicalInformation: 'Zirconia block batch #Z-2026.',
        })).body.data.session;
      }
    });

    await test('13. Full Clinical Workflow Steps 22-27: Releases, Patient Privacy, Audits, Revisions, Receptionist/Outsider Denial', async () => {
      wfTreatment = (await request(app).get(`/api/treatments/${wfTreatment._id}`).set('Authorization', `Bearer ${dentistToken}`)).body.data.treatment;
      assert(wfTreatment.progressPercentage === 100);

      await request(app).post(`/api/treatments/${wfTreatment._id}/release`).set('Authorization', `Bearer ${dentistToken}`).send({ version: wfTreatment.version, releaseReason: 'Final treatment release' });
      await request(app).post(`/api/dental-charts/patient/${patient._id}/release`).set('Authorization', `Bearer ${dentistToken}`).send({ version: wfChart.version, releaseReason: 'Final chart release' });
      if (!wfSession2.releasedToPatientAt) {
        await request(app).post(`/api/treatment-sessions/${wfSession2._id}/release`).set('Authorization', `Bearer ${dentistToken}`).send({ version: wfSession2.version, releaseReason: 'Final session release' });
      }

      const pTr = await request(app).get(`/api/treatments/${wfTreatment._id}`).set('Authorization', `Bearer ${patientToken}`);
      const pCh = await request(app).get('/api/dental-charts/my').set('Authorization', `Bearer ${patientToken}`);
      const pSe = await request(app).get(`/api/treatment-sessions/${wfSession2._id}`).set('Authorization', `Bearer ${patientToken}`);
      assert(pTr.status === 200 && pCh.status === 200 && pSe.status === 200);
      const serialized = JSON.stringify([pTr.body, pCh.body, pSe.body]);
      assert(!serialized.includes('WF PRIVATE'), 'Patient-facing released records leaked private notes');

      // Receptionist privacy check across all 3 modules
      const recTr = await request(app).get(`/api/treatments/${wfTreatment._id}`).set('Authorization', `Bearer ${receptionistToken}`);
      const recCh = await request(app).get(`/api/dental-charts/patient/${patient._id}`).set('Authorization', `Bearer ${receptionistToken}`);
      const recSe = await request(app).get(`/api/treatment-sessions/${wfSession2._id}`).set('Authorization', `Bearer ${receptionistToken}`);
      assert(recTr.status === 200 && !recTr.body.data.treatment.diagnoses && !recTr.body.data.treatment.clinicalNotes);
      assert(recCh.status === 200 && !recCh.body.data.chart.teeth);
      assert(recSe.status === 200 && !recSe.body.data.session.clinicalFindings && !recSe.body.data.session.clinicalNotes);

      // Audit & Revision verification + Outsider rejections
      const audits = await request(app).get(`/api/treatments/${wfTreatment._id}/audit-history`).set('Authorization', `Bearer ${dentistToken}`);
      const revs = await request(app).get(`/api/dental-charts/patient/${patient._id}/history`).set('Authorization', `Bearer ${dentistToken}`);
      assert(audits.status === 200 && audits.body.data.auditHistory.length >= 5);
      assert(revs.status === 200 && revs.body.data.revisions.length >= 4);
      assert((await request(app).get(`/api/treatments/${wfTreatment._id}`).set('Authorization', `Bearer ${outsiderDentistToken}`)).status === 403);
      assert((await request(app).get(`/api/treatments/${wfTreatment._id}`).set('Authorization', `Bearer ${outsiderPatientToken}`)).status === 404);
    });

    await test('14. Direct model query mutation hooks block bypassing document immutability', async () => {
      const checkBlocked = async (opWork, pattern, label) => {
        let blocked = false;
        try {
          await opWork();
        } catch (err) {
          blocked = pattern.test(err.message);
        }
        assert(blocked, `${label} bypassed immutability guard`);
      };

      await checkBlocked(() => TreatmentSession.updateOne({ _id: wfSession2._id }, { $set: { amendments: [] } }), /immutable/i, 'TreatmentSession.updateOne($set amendments)');
      await checkBlocked(() => TreatmentSession.updateOne({ _id: wfSession2._id }, { $set: { 'amendments.0.clinicalInformation': 'tampered' } }), /immutable/i, 'TreatmentSession.updateOne(dotted amendments path)');
      await checkBlocked(() => TreatmentSession.findOneAndUpdate({ _id: wfSession2._id }, [{ $unset: ['amendments'] }], { updatePipeline: true }), /immutable/i, 'TreatmentSession.findOneAndUpdate(pipeline $unset array)');
      await checkBlocked(() => TreatmentSession.updateOne({ _id: wfSession2._id }, { $rename: { clinicalFindings: 'patientReleaseSnapshots' } }), /immutable/i, 'TreatmentSession.updateOne($rename target)');
      await checkBlocked(() => TreatmentSession.replaceOne({ _id: wfSession2._id }, { sessionId: 'DENT-SES-999999' }), /immutable/i, 'TreatmentSession.replaceOne');
      await checkBlocked(() => TreatmentSession.findOneAndReplace({ _id: wfSession2._id }, { sessionId: 'DENT-SES-999999' }), /immutable/i, 'TreatmentSession.findOneAndReplace');
      await checkBlocked(() => TreatmentSession.updateOne({ _id: wfSession2._id }, [{ $replaceRoot: { newRoot: { _id: wfSession2._id } } }], { updatePipeline: true }), /immutable/i, 'TreatmentSession.updateOne($replaceRoot)');
      await checkBlocked(() => TreatmentSession.bulkWrite([{ updateOne: { filter: { _id: wfSession2._id }, update: { $set: { amendments: [] } } } }]), /immutable/i, 'TreatmentSession.bulkWrite(updateOne amendments)');
      await checkBlocked(() => TreatmentSession.bulkWrite([{ replaceOne: { filter: { _id: wfSession2._id }, replacement: { sessionId: 'DENT-SES-999999' } } }]), /immutable/i, 'TreatmentSession.bulkWrite(replaceOne)');

      await checkBlocked(() => TreatmentAuditLog.updateOne({ treatmentId: wfTreatment._id }, { $set: { action: 'tampered' } }), /append-only/i, 'TreatmentAuditLog.updateOne');
      await checkBlocked(() => TreatmentAuditLog.bulkWrite([{ deleteOne: { filter: { treatmentId: wfTreatment._id } } }]), /append-only/i, 'TreatmentAuditLog.bulkWrite(deleteOne)');
      await checkBlocked(() => DentalChartRevision.updateOne({ dentalChartId: wfChart._id }, { $set: { changeReason: 'tampered' } }), /append-only/i, 'DentalChartRevision.updateOne');
      await checkBlocked(() => DentalChartRevision.bulkWrite([{ updateOne: { filter: { dentalChartId: wfChart._id }, update: { $set: { changeReason: 'tampered' } } } }]), /append-only/i, 'DentalChartRevision.bulkWrite(updateOne)');
    });

    await test('15. Partial fixture setup failure cleanup safety', async () => {
      const partialUser = await createUser('patient', 'PartialFail');
      assert(await User.countDocuments({ _id: partialUser._id }) === 1);
      // Cleanup verification in test 16 confirms partial fixture is removed cleanly
    });
  } finally {
    await test('16. Complete synthetic-record cleanup verification', async () => {
      let invalidRejected = false;
      try {
        toObjectIds(['not-a-valid-objectid'], 'regression-check');
      } catch (err) {
        invalidRejected = /Invalid ObjectId/i.test(err.message);
      }
      assert(invalidRejected, 'toObjectIds must reject invalid identifiers.');

      const chartIds = toObjectIds(created.charts, 'charts');
      let preRevisions = 0;
      let unrelatedRevisionsBefore = 0;
      if (chartIds.length > 0) {
        assert(created.charts.some((id) => typeof id === 'string'), 'Expected string chart ID from API response.');
        const deduped = toObjectIds([created.charts[0], new mongoose.Types.ObjectId(String(created.charts[0]))], 'regression-dedupe');
        assert(deduped.length === 1 && deduped[0] instanceof mongoose.Types.ObjectId, 'toObjectIds must convert strings and deduplicate ObjectIds.');
        preRevisions = await DentalChartRevision.collection.countDocuments({ dentalChartId: { $in: chartIds } });
        assert(preRevisions > 0, 'Expected chart revisions for tracked chart IDs prior to cleanup.');
        unrelatedRevisionsBefore = await DentalChartRevision.collection.countDocuments({ dentalChartId: { $nin: chartIds } });
      }

      const cleanupResult = await cleanup();

      if (chartIds.length > 0) {
        assert(
          cleanupResult.deleted.revisions >= preRevisions,
          `Expected at least ${preRevisions} deleted chart revisions, got ${cleanupResult.deleted.revisions}.`
        );
        const remainingTrackedRevs = await DentalChartRevision.collection.countDocuments({ dentalChartId: { $in: chartIds } });
        assert(remainingTrackedRevs === 0, 'Chart revisions still remain for tracked chart IDs after cleanup.');
        const unrelatedRevisionsAfter = await DentalChartRevision.collection.countDocuments({ dentalChartId: { $nin: chartIds } });
        assert(
          unrelatedRevisionsAfter === unrelatedRevisionsBefore,
          `Unrelated chart revisions changed during cleanup (${unrelatedRevisionsBefore} -> ${unrelatedRevisionsAfter}).`
        );
      }
    }, mongoose.connection.readyState === 1);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  console.log(`\nPhase 7 Security & Workflow summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = results.failed || results.skipped ? 1 : 0;
}

main().catch(async (error) => {
  results.failed += 1;
  console.log(`FAIL: Security & workflow harness - ${safeMessage(error)}`);
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  console.log(`\nPhase 7 Security & Workflow summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = 1;
});
