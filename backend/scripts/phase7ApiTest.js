const path = require('path');
const crypto = require('crypto');
process.env.NODE_ENV = 'test';
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);

const jwt = require('jsonwebtoken');
const request = require('supertest');
const moment = require('moment-timezone');

const app = require('../app');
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
    fullName: `Phase7 API ${label}`,
    email: `p7-${role.slice(0, 3)}-${token.slice(0, 16)}@example.com`,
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
    email: `p7doc-${token.slice(0, 16)}@example.com`,
    phone: phone(),
    gender: 'male',
    dateOfBirth: new Date('1984-04-12'),
    specialization: 'Restorative Dentistry',
    experienceYears: 7,
    licenseNumber: `P7API-${label}-${runId}-${token}`,
    consultationFee: 550,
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
    dateOfBirth: new Date('1991-06-20'),
    gender: 'female',
    isActive: true,
    createdBy: admin._id,
  });
  created.patients.push(patient._id);
  return patient;
}

async function createAppointment(patient, dentist, admin, service, dayOffset, status = 'checked_in', type = 'Consultation') {
  const start = new Date(Date.now() + dayOffset * 86400000 + crypto.randomInt(1000, 999999));
  const end = new Date(start.getTime() + 30 * 60000);
  const appt = await Appointment.create({
    patientId: patient._id,
    dentistId: dentist._id,
    dentalServiceId: service?._id,
    appointmentDate: start,
    startTime: start,
    endTime: end,
    durationMinutes: 30,
    reasonForVisit: 'Phase 7 API integration visit',
    appointmentType: type,
    status,
    bookingSource: 'Admin',
    bookedBy: admin._id,
    consultationFee: service ? service.price : 550,
  });
  created.appointments.push(appt._id);
  return appt;
}

async function loginToken(user) {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email: user.email, password: 'TestPass123!' });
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
    throw new Error('Cannot clean up synthetic records without verified DB connection.');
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
  assert(remaining.every((count) => count === 0), `One or more synthetic API test records remain after cleanup: ${JSON.stringify(remaining)}`);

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
    results.skipped = 1;
    console.log('SKIP: Phase 7 API suite - MONGODB_URI_TEST unavailable');
    process.exitCode = 0;
    return;
  }

  let admin, receptionist, dentistUser, secondDentistUser, patientUser, secondPatientUser, inactiveUser, deletedUser;
  let adminToken, receptionistToken, dentistToken, secondDentistToken, patientToken, secondPatientToken, deletedToken;
  let dentist, secondDentist, patient, secondPatient, category, service;
  let initialAppt, followUpAppt, transferAppt;
  let treatment, diagnosisId, procedureId, transferTreatment, sessionDoc, session2Doc, chartDoc;

  try {
    assert(mongoose.connection.readyState === 0, 'Importing app.js unexpectedly initiated a database connection.');
    await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 15000 });
    assert(mongoose.connection.name === 'dental_care_test', `Wrong database '${mongoose.connection.name}'. Expected 'dental_care_test'.`);
    console.log(`Database verification: ${mongoose.connection.name}`);

    admin = await createUser('admin', 'Admin');
    receptionist = await createUser('receptionist', 'Receptionist');
    dentistUser = await createUser('dentist', 'Dentist1');
    secondDentistUser = await createUser('dentist', 'Dentist2');
    patientUser = await createUser('patient', 'Patient1');
    secondPatientUser = await createUser('patient', 'Patient2');
    inactiveUser = await createUser('dentist', 'Inactive');
    await User.updateOne({ _id: inactiveUser._id }, { $set: { isActive: false } });
    deletedUser = await createUser('dentist', 'Deleted');
    deletedToken = jwt.sign({ id: deletedUser._id, role: 'dentist' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    await User.deleteOne({ _id: deletedUser._id });

    dentist = await createDentist(dentistUser, admin, 'Doc1');
    secondDentist = await createDentist(secondDentistUser, admin, 'Doc2');
    patient = await createPatient(patientUser, admin);
    secondPatient = await createPatient(secondPatientUser, admin);

    adminToken = await loginToken(admin);
    receptionistToken = await loginToken(receptionist);
    dentistToken = await loginToken(dentistUser);
    secondDentistToken = await loginToken(secondDentistUser);
    patientToken = await loginToken(patientUser);
    secondPatientToken = await loginToken(secondPatientUser);

    category = await ServiceCategory.create({
      categoryName: `Phase7 API Cat ${runId}`,
      description: 'Phase 7 API integration category',
      createdBy: admin._id,
    });
    created.categories.push(category._id);

    service = await DentalService.create({
      serviceName: `Phase7 API Crown ${runId}`,
      categoryId: category._id,
      shortDescription: 'API Crown service',
      description: 'Synthetic dental service for API tests',
      price: 4500,
      currency: 'INR',
      durationMinutes: 30,
      assignedDentists: [dentist._id, secondDentist._id],
      isActive: true,
      createdBy: admin._id,
    });
    created.services.push(service._id);

    initialAppt = await createAppointment(patient, dentist, admin, service, 3, 'checked_in', 'Consultation');
    transferAppt = await createAppointment(secondPatient, dentist, admin, service, 5, 'checked_in', 'Consultation');
    databaseReady = true;
  } catch (setupErr) {
    results.failed += 1;
    console.log(`FAIL: API test setup - ${safeMessage(setupErr)}`);
  }

  try {
    // ── Auth & Security Hardening Tests ───────────────────────────────────────
    await test('Security 1: Missing, malformed, invalid signature, expired, and unsupported-algorithm JWT rejection', async () => {
      for (const route of ['/api/treatments', '/api/dental-charts/my', '/api/treatment-sessions/treatment/000000000000000000000000']) {
        assert((await request(app).get(route)).status === 401, `Missing token not 401 on ${route}`);
        assert((await request(app).get(route).set('Authorization', 'Bearer invalid.jwt.token')).status === 401, `Invalid signature not 401 on ${route}`);
      }

      const malformedHeader1 = await request(app).get('/api/treatments').set('Authorization', 'Bearer token extra');
      assert(malformedHeader1.status === 401, `Extra-part Bearer header not 401: ${malformedHeader1.status}`);
      const malformedHeader2 = await request(app).get('/api/treatments').set('Authorization', `Token ${dentistToken}`);
      assert(malformedHeader2.status === 401, `Non-Bearer scheme not 401: ${malformedHeader2.status}`);

      const expiredToken = jwt.sign({ id: dentistUser._id, role: 'dentist' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '-10s' });
      assert((await request(app).get('/api/treatments').set('Authorization', `Bearer ${expiredToken}`)).status === 401, 'Expired JWT not 401');

      const algNoneToken = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ id: dentistUser._id, role: 'admin' })).toString('base64url')}.`;
      assert((await request(app).get('/api/treatments').set('Authorization', `Bearer ${algNoneToken}`)).status === 401, 'alg=none JWT was not rejected');

      const hs512Token = jwt.sign({ id: dentistUser._id, role: 'dentist' }, process.env.JWT_SECRET, { algorithm: 'HS512', expiresIn: '1h' });
      assert((await request(app).get('/api/treatments').set('Authorization', `Bearer ${hs512Token}`)).status === 401, 'Unsupported HS512 JWT was not rejected');
    });

    await test('Security 2: Invalid decoded ID, deleted user, inactive user, and DB-backed role enforcement', async () => {
      const badIdToken = jwt.sign({ id: 'not-a-valid-objectid', role: 'admin' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
      assert((await request(app).get('/api/treatments').set('Authorization', `Bearer ${badIdToken}`)).status === 401, 'Invalid decoded ObjectId not 401');

      assert((await request(app).get('/api/treatments').set('Authorization', `Bearer ${deletedToken}`)).status === 401, 'Deleted user token not 401');

      const inactiveToken = jwt.sign({ id: inactiveUser._id, role: 'dentist' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
      assert((await request(app).get('/api/treatments').set('Authorization', `Bearer ${inactiveToken}`)).status === 403, 'Inactive user token not 403');

      // Patient attempts privilege escalation via forged JWT role claim and body role/actor injection
      const forgedPatientToken = jwt.sign({ id: patientUser._id, role: 'admin' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
      const escalateRes = await request(app)
        .get('/api/treatments/stats')
        .set('Authorization', `Bearer ${forgedPatientToken}`);
      assert(escalateRes.status === 403, `Server trusted forged JWT role claim instead of DB role: ${escalateRes.status}`);
    });

    await test('Security 3: Health endpoint, NoSQL operator ($gt/$ne), null-byte, and prototype key rejection', async () => {
      const health = await request(app).get('/api/health');
      assert(health.status === 200 && health.body.success === true, 'Health check failed');

      const nosqlBody = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ patientId: patient._id, dentistId: dentist._id, appointmentId: initialAppt._id, treatmentTitle: 'Test', chiefComplaint: 'Pain', clinicalExamination: { $gt: '' } });
      assert(nosqlBody.status === 400, `NoSQL $gt body key not rejected: ${nosqlBody.status}`);

      const nosqlQuery = await request(app).get('/api/treatments?status[$ne]=draft').set('Authorization', `Bearer ${adminToken}`);
      assert(nosqlQuery.status === 400, `NoSQL query operator not rejected: ${nosqlQuery.status}`);

      const protoBody = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send('{"patientId":"1","constructor":{"prototype":{"polluted":true}}}');
      assert(protoBody.status === 400, `Constructor/prototype JSON key not rejected: ${protoBody.status}`);
    });

    // ── Treatment Management: All 19 Endpoints ────────────────────────────────
    await test('Endpoint T1: POST /api/treatments (201 + 403 RBAC + 400 validation)', async () => {
      assert((await request(app).post('/api/treatments').set('Authorization', `Bearer ${adminToken}`).send({})).status === 403);
      assert((await request(app).post('/api/treatments').set('Authorization', `Bearer ${receptionistToken}`).send({})).status === 403);
      assert((await request(app).post('/api/treatments').set('Authorization', `Bearer ${patientToken}`).send({})).status === 403);

      const badId = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ patientId: patient._id, dentistId: dentist._id, appointmentId: initialAppt._id, treatmentTitle: 'T', chiefComplaint: 'C', treatmentId: 'DENT-TRT-999999' });
      assert(badId.status === 400);

      const res = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          patientId: patient._id,
          dentistId: dentist._id,
          appointmentId: initialAppt._id,
          dentalServiceId: service._id,
          treatmentTitle: 'API Porcelain Crown',
          chiefComplaint: 'Fractured premolar',
          affectedTeeth: ['14'],
          clinicalNotes: 'PRIVATE TREATMENT CLINICAL NOTE',
          treatmentPlan: [
            { procedureName: 'Core buildup', toothNumbers: ['14'], estimatedCost: 1500, isRequired: true },
          ],
        });
      assert(res.status === 201 && res.body.success === true, `Create failed: ${res.status}`);
      treatment = res.body.data.treatment;
      created.treatments.push(treatment._id);

      const trRes = await request(app)
        .post('/api/treatments')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          patientId: secondPatient._id,
          dentistId: dentist._id,
          appointmentId: transferAppt._id,
          dentalServiceId: service._id,
          treatmentTitle: 'API Transfer Treatment',
          chiefComplaint: 'Molar sensitivity',
        });
      assert(trRes.status === 201);
      transferTreatment = trRes.body.data.treatment;
      created.treatments.push(transferTreatment._id);
    });

    await test('Endpoint T2: GET /api/treatments (200 paginated + patient unreleased privacy + 400 bad filter)', async () => {
      const adm = await request(app).get('/api/treatments?page=1&limit=10').set('Authorization', `Bearer ${adminToken}`);
      assert(adm.status === 200 && Array.isArray(adm.body.data.treatments) && adm.body.pagination);
      assert(!JSON.stringify(adm.body).includes('PRIVATE TREATMENT CLINICAL NOTE'));

      const pat = await request(app).get('/api/treatments').set('Authorization', `Bearer ${patientToken}`);
      assert(pat.status === 200 && pat.body.data.treatments.every((t) => t._id !== treatment._id));

      const badFilter = await request(app).get('/api/treatments?status=invalid').set('Authorization', `Bearer ${adminToken}`);
      assert(badFilter.status === 400);
    });

    await test('Endpoint T3: GET /api/treatments/stats (200 admin/dentist + 403 patient)', async () => {
      assert((await request(app).get('/api/treatments/stats').set('Authorization', `Bearer ${adminToken}`)).status === 200);
      assert((await request(app).get('/api/treatments/stats').set('Authorization', `Bearer ${dentistToken}`)).status === 200);
      assert((await request(app).get('/api/treatments/stats').set('Authorization', `Bearer ${patientToken}`)).status === 403);
    });

    await test('Endpoint T4: GET /api/treatments/my (200 dentist + 200 patient released privacy + 401 unauth)', async () => {
      const docMy = await request(app).get('/api/treatments/my').set('Authorization', `Bearer ${dentistToken}`);
      assert(docMy.status === 200 && docMy.body.data.treatments.some((t) => t._id === treatment._id));
      const patMy = await request(app).get('/api/treatments/my').set('Authorization', `Bearer ${patientToken}`);
      assert(patMy.status === 200 && patMy.body.data.treatments.every((t) => t._id !== treatment._id));
      assert((await request(app).get('/api/treatments/my')).status === 401);
    });

    await test('Endpoint T5: GET /api/treatments/patient/:patientId (200 authorized + 403 cross-patient & unrelated dentist)', async () => {
      assert((await request(app).get(`/api/treatments/patient/${patient._id}`).set('Authorization', `Bearer ${dentistToken}`)).status === 200);
      assert((await request(app).get(`/api/treatments/patient/${secondPatient._id}`).set('Authorization', `Bearer ${patientToken}`)).status === 403);
      assert((await request(app).get(`/api/treatments/patient/${patient._id}`).set('Authorization', `Bearer ${secondDentistToken}`)).status === 403);
    });

    await test('Endpoint T6: GET /api/treatments/dentist/:dentistId (200 authorized + 403 cross-dentist & patient)', async () => {
      assert((await request(app).get(`/api/treatments/dentist/${dentist._id}`).set('Authorization', `Bearer ${dentistToken}`)).status === 200);
      assert((await request(app).get(`/api/treatments/dentist/${dentist._id}`).set('Authorization', `Bearer ${secondDentistToken}`)).status === 403);
      assert((await request(app).get(`/api/treatments/dentist/${dentist._id}`).set('Authorization', `Bearer ${patientToken}`)).status === 403);
    });

    await test('Endpoint T7: GET /api/treatments/:id (200 dentist/admin + 404 unreleased patient + 403 other dentist)', async () => {
      assert((await request(app).get(`/api/treatments/${treatment.treatmentId}`).set('Authorization', `Bearer ${dentistToken}`)).status === 200);
      assert((await request(app).get(`/api/treatments/${treatment._id}`).set('Authorization', `Bearer ${patientToken}`)).status === 404);
      assert((await request(app).get(`/api/treatments/${treatment._id}`).set('Authorization', `Bearer ${secondDentistToken}`)).status === 403);
    });

    await test('Endpoint T8: PATCH /api/treatments/:id (200 + 409 stale version + 403 admin/receptionist)', async () => {
      assert((await request(app).patch(`/api/treatments/${treatment._id}`).set('Authorization', `Bearer ${adminToken}`).send({ version: treatment.version, patientInstructions: 'Admin' })).status === 403);
      assert((await request(app).patch(`/api/treatments/${treatment._id}`).set('Authorization', `Bearer ${receptionistToken}`).send({ version: treatment.version, patientInstructions: 'Rec' })).status === 403);
      assert((await request(app).patch(`/api/treatments/${treatment._id}`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version + 5, patientInstructions: 'Stale' })).status === 409);

      const upd = await request(app)
        .patch(`/api/treatments/${treatment._id}`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, patientInstructions: 'Warm salt water rinse.' });
      assert(upd.status === 200 && upd.body.data.treatment.version === treatment.version + 1);
      treatment = upd.body.data.treatment;
    });

    await test('Endpoint T9: PATCH /api/treatments/:id/status (200 + 400 missing reason + 403 admin)', async () => {
      assert((await request(app).patch(`/api/treatments/${treatment._id}/status`).set('Authorization', `Bearer ${adminToken}`).send({ version: treatment.version, status: 'planned' })).status === 403);
      assert((await request(app).patch(`/api/treatments/${treatment._id}/status`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version, status: 'cancelled' })).status === 400);

      const res = await request(app)
        .patch(`/api/treatments/${treatment._id}/status`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, status: 'planned' });
      assert(res.status === 200 && res.body.data.treatment.status === 'planned');
      treatment = res.body.data.treatment;
    });

    await test('Endpoint T10: POST /api/treatments/:id/diagnoses (201 + 400 invalid FDI + 403 admin)', async () => {
      assert((await request(app).post(`/api/treatments/${treatment._id}/diagnoses`).set('Authorization', `Bearer ${adminToken}`).send({ version: treatment.version, diagnosisName: 'X' })).status === 403);
      assert((await request(app).post(`/api/treatments/${treatment._id}/diagnoses`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version, diagnosisName: 'Bad FDI', toothNumbers: ['99'] })).status === 400);

      const res = await request(app)
        .post(`/api/treatments/${treatment._id}/diagnoses`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, diagnosisName: 'Cusp fracture', diagnosisCode: 'K03.81', toothNumbers: ['14'] });
      assert(res.status === 201);
      treatment = res.body.data.treatment;
      diagnosisId = treatment.diagnoses[0]._id;
    });

    await test('Endpoint T11: PATCH /api/treatments/:id/diagnoses/:diagnosisId (200 + 400 invalid ID + 403 admin)', async () => {
      assert((await request(app).patch(`/api/treatments/${treatment._id}/diagnoses/${diagnosisId}`).set('Authorization', `Bearer ${adminToken}`).send({ version: treatment.version, diagnosisDescription: 'X' })).status === 403);
      assert((await request(app).patch(`/api/treatments/${treatment._id}/diagnoses/bad-id`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version, diagnosisDescription: 'X' })).status === 400);

      const res = await request(app)
        .patch(`/api/treatments/${treatment._id}/diagnoses/${diagnosisId}`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, diagnosisDescription: 'Confirmed palatal cusp fracture', revisionReason: 'Refined' });
      assert(res.status === 200);
      treatment = res.body.data.treatment;
    });

    await test('Endpoint T12: POST /api/treatments/:id/procedures (201 + 400 invalid FDI + 403 receptionist)', async () => {
      assert((await request(app).post(`/api/treatments/${treatment._id}/procedures`).set('Authorization', `Bearer ${receptionistToken}`).send({ version: treatment.version, procedureName: 'X' })).status === 403);
      assert((await request(app).post(`/api/treatments/${treatment._id}/procedures`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version, procedureName: 'X', toothNumbers: ['99'] })).status === 400);

      const res = await request(app)
        .post(`/api/treatments/${treatment._id}/procedures`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, procedureName: 'Crown cementation', dentalServiceId: service._id, toothNumbers: ['14'], isRequired: true });
      assert(res.status === 201);
      treatment = res.body.data.treatment;
      procedureId = treatment.treatmentPlan[1]._id;
    });

    await test('Endpoint T13: PATCH /api/treatments/:id/procedures/:procedureId (200 + 409 stale + 403 admin)', async () => {
      assert((await request(app).patch(`/api/treatments/${treatment._id}/procedures/${procedureId}`).set('Authorization', `Bearer ${adminToken}`).send({ version: treatment.version, description: 'X' })).status === 403);
      assert((await request(app).patch(`/api/treatments/${treatment._id}/procedures/${procedureId}`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version - 1, description: 'Stale' })).status === 409);

      const res = await request(app)
        .patch(`/api/treatments/${treatment._id}/procedures/${procedureId}`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, description: 'Zirconia crown placement' });
      assert(res.status === 200);
      treatment = res.body.data.treatment;
    });

    await test('Endpoint T14: PATCH /api/treatments/:id/procedures/:procedureId/status (200 + 400 missing reason + 403 patient)', async () => {
      assert((await request(app).patch(`/api/treatments/${treatment._id}/procedures/${procedureId}/status`).set('Authorization', `Bearer ${patientToken}`).send({ version: treatment.version, status: 'in_progress' })).status === 403);
      assert((await request(app).patch(`/api/treatments/${treatment._id}/procedures/${procedureId}/status`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version, status: 'cancelled' })).status === 400);

      const res = await request(app)
        .patch(`/api/treatments/${treatment._id}/procedures/${treatment.treatmentPlan[0]._id}/status`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, status: 'in_progress' });
      assert(res.status === 200);
      treatment = res.body.data.treatment;

      treatment = (await request(app)
        .patch(`/api/treatments/${treatment._id}/status`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, status: 'in_progress' })).body.data.treatment;
    });

    await test('Endpoint T15: PATCH /api/treatments/:id/follow-up (200 + 403 receptionist + 400 blank reason)', async () => {
      assert((await request(app).patch(`/api/treatments/${treatment._id}/follow-up`).set('Authorization', `Bearer ${receptionistToken}`).send({ version: treatment.version, followUpReason: 'X' })).status === 403);
      assert((await request(app).patch(`/api/treatments/${treatment._id}/follow-up`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version, followUpReason: '   ' })).status === 400);

      const res = await request(app)
        .patch(`/api/treatments/${treatment._id}/follow-up`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, followUpReason: 'Crown try-in check', followUpInstructions: 'Soft diet' });
      assert(res.status === 200);
      treatment = res.body.data.treatment;
    });

    await test('Endpoint T16: POST /api/treatments/:id/follow-up-appointments (201 + 403 receptionist + 409 slot conflict)', async () => {
      const futureDateStr = moment.tz('Asia/Kolkata').add(10, 'days').format('YYYY-MM-DD');
      assert((await request(app).post(`/api/treatments/${treatment._id}/follow-up-appointments`).set('Authorization', `Bearer ${receptionistToken}`).send({ version: treatment.version, appointmentDate: futureDateStr, startTime: '11:00' })).status === 403);

      const res = await request(app)
        .post(`/api/treatments/${treatment._id}/follow-up-appointments`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, appointmentDate: futureDateStr, startTime: '11:00', followUpReason: 'Crown fitting' });
      assert(res.status === 201 && res.body.data.appointment.durationMinutes === 30);
      followUpAppt = res.body.data.appointment;
      created.appointments.push(followUpAppt._id);
      treatment = res.body.data.treatment;

      const conflict = await request(app)
        .post(`/api/treatments/${treatment._id}/follow-up-appointments`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, appointmentDate: futureDateStr, startTime: '11:00', followUpReason: 'Duplicate slot' });
      assert(conflict.status === 409);

      await Appointment.updateOne({ _id: followUpAppt._id }, { $set: { status: 'checked_in' } });
    });

    await test('Endpoint T17: PATCH /api/treatments/:id/transfer (200 admin + 403 dentist + access revocation)', async () => {
      assert((await request(app).patch(`/api/treatments/${transferTreatment._id}/transfer`).set('Authorization', `Bearer ${dentistToken}`).send({ version: transferTreatment.version, newDentistId: secondDentist._id, transferReason: 'No' })).status === 403);

      const res = await request(app)
        .patch(`/api/treatments/${transferTreatment._id}/transfer`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ version: transferTreatment.version, newDentistId: secondDentist._id, transferReason: 'Specialist referral' });
      assert(res.status === 200 && res.body.data.treatment.dentistId === String(secondDentist._id) && !res.body.data.treatment.clinicalNotes);
      assert((await request(app).get(`/api/treatments/${transferTreatment._id}`).set('Authorization', `Bearer ${dentistToken}`)).status === 403);
      assert((await request(app).get(`/api/treatments/${transferTreatment._id}`).set('Authorization', `Bearer ${secondDentistToken}`)).status === 200);
    });

    await test('Endpoint T18: POST /api/treatments/:id/release (200 dentist + 403 admin + 400 empty reason + patient privacy)', async () => {
      assert((await request(app).post(`/api/treatments/${treatment._id}/release`).set('Authorization', `Bearer ${adminToken}`).send({ version: treatment.version, releaseReason: 'Admin' })).status === 403);
      assert((await request(app).post(`/api/treatments/${treatment._id}/release`).set('Authorization', `Bearer ${dentistToken}`).send({ version: treatment.version, releaseReason: '  ' })).status === 400);

      const res = await request(app)
        .post(`/api/treatments/${treatment._id}/release`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: treatment.version, releaseReason: 'Patient summary approved' });
      assert(res.status === 200);
      treatment = res.body.data.treatment;

      const patGet = await request(app).get(`/api/treatments/${treatment._id}`).set('Authorization', `Bearer ${patientToken}`);
      assert(patGet.status === 200 && !JSON.stringify(patGet.body).includes('PRIVATE TREATMENT CLINICAL NOTE'));
    });

    await test('Endpoint T19: GET /api/treatments/:id/audit-history (200 dentist/admin + 403 patient/receptionist)', async () => {
      assert((await request(app).get(`/api/treatments/${treatment._id}/audit-history`).set('Authorization', `Bearer ${dentistToken}`)).status === 200);
      assert((await request(app).get(`/api/treatments/${treatment._id}/audit-history`).set('Authorization', `Bearer ${adminToken}`)).status === 200);
      assert((await request(app).get(`/api/treatments/${treatment._id}/audit-history`).set('Authorization', `Bearer ${patientToken}`)).status === 403);
      assert((await request(app).get(`/api/treatments/${treatment._id}/audit-history`).set('Authorization', `Bearer ${receptionistToken}`)).status === 403);
    });

    // ── Dental Chart Management: All 9 Endpoints ──────────────────────────────
    await test('Endpoint C1: POST /api/dental-charts (201 + 403 admin/patient + 409 duplicate)', async () => {
      assert((await request(app).post('/api/dental-charts').set('Authorization', `Bearer ${adminToken}`).send({ patientId: patient._id })).status === 403);
      assert((await request(app).post('/api/dental-charts').set('Authorization', `Bearer ${patientToken}`).send({ patientId: patient._id })).status === 403);

      const res = await request(app)
        .post('/api/dental-charts')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          patientId: patient._id,
          dentitionType: 'permanent',
          teeth: [{ toothNumber: '14', presenceStatus: 'present', conditions: ['fractured'] }],
          generalFindings: 'Pre-crown chart',
          privateClinicalNotes: 'PRIVATE API CHART NOTE',
          changeReason: 'Baseline chart',
        });
      assert(res.status === 201 && !JSON.stringify(res.body).includes('PRIVATE API CHART NOTE'));
      chartDoc = res.body.data.chart;
      created.charts.push(chartDoc._id);

      assert((await request(app).post('/api/dental-charts').set('Authorization', `Bearer ${dentistToken}`).send({ patientId: patient._id, dentitionType: 'permanent' })).status === 409);
    });

    await test('Endpoint C2: GET /api/dental-charts/my (200 unreleased patient + 403 dentist/admin)', async () => {
      assert((await request(app).get('/api/dental-charts/my').set('Authorization', `Bearer ${dentistToken}`)).status === 403);
      assert((await request(app).get('/api/dental-charts/my').set('Authorization', `Bearer ${adminToken}`)).status === 403);
      const res = await request(app).get('/api/dental-charts/my').set('Authorization', `Bearer ${patientToken}`);
      assert(res.status === 200 && res.body.data.released === false && res.body.data.chart === null);
    });

    await test('Endpoint C3: GET /api/dental-charts/patient/:patientId (200 dentist/admin + 403 cross-dentist & cross-patient)', async () => {
      assert((await request(app).get(`/api/dental-charts/patient/${patient._id}`).set('Authorization', `Bearer ${dentistToken}`)).status === 200);
      const adm = await request(app).get(`/api/dental-charts/patient/${patient._id}`).set('Authorization', `Bearer ${adminToken}`);
      assert(adm.status === 200 && !adm.body.data.chart.teeth);
      assert((await request(app).get(`/api/dental-charts/patient/${patient._id}`).set('Authorization', `Bearer ${secondDentistToken}`)).status === 403);
      assert((await request(app).get(`/api/dental-charts/patient/${patient._id}`).set('Authorization', `Bearer ${secondPatientToken}`)).status === 403);
    });

    await test('Endpoint C4: PATCH /api/dental-charts/patient/:patientId (200 + 409 stale + 403 admin)', async () => {
      assert((await request(app).patch(`/api/dental-charts/patient/${patient._id}`).set('Authorization', `Bearer ${adminToken}`).send({ version: chartDoc.version, generalFindings: 'X' })).status === 403);
      assert((await request(app).patch(`/api/dental-charts/patient/${patient._id}`).set('Authorization', `Bearer ${dentistToken}`).send({ version: chartDoc.version + 5, generalFindings: 'Stale' })).status === 409);

      const res = await request(app)
        .patch(`/api/dental-charts/patient/${patient._id}`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: chartDoc.version, clinicalObservations: 'Good gingival margin', changeReason: 'Margin check' });
      assert(res.status === 200);
      chartDoc = res.body.data.chart;
    });

    await test('Endpoint C5: GET /api/dental-charts/patient/:patientId/teeth/:toothNumber (200 + 400 invalid FDI + 403 unrelated dentist)', async () => {
      assert((await request(app).get(`/api/dental-charts/patient/${patient._id}/teeth/14`).set('Authorization', `Bearer ${dentistToken}`)).status === 200);
      assert((await request(app).get(`/api/dental-charts/patient/${patient._id}/teeth/99`).set('Authorization', `Bearer ${dentistToken}`)).status === 400);
      assert((await request(app).get(`/api/dental-charts/patient/${patient._id}/teeth/14`).set('Authorization', `Bearer ${secondDentistToken}`)).status === 403);
    });

    await test('Endpoint C6: PATCH /api/dental-charts/patient/:patientId/teeth/:toothNumber (200 + 403 admin + 400 invalid condition)', async () => {
      assert((await request(app).patch(`/api/dental-charts/patient/${patient._id}/teeth/14`).set('Authorization', `Bearer ${adminToken}`).send({ version: chartDoc.version, conditions: ['filled'] })).status === 403);
      assert((await request(app).patch(`/api/dental-charts/patient/${patient._id}/teeth/14`).set('Authorization', `Bearer ${dentistToken}`).send({ version: chartDoc.version, conditions: ['healthy', 'caries'] })).status === 400);

      const res = await request(app)
        .patch(`/api/dental-charts/patient/${patient._id}/teeth/14`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: chartDoc.version, conditions: ['filled', 'crowned'], changeReason: 'Crown prep' });
      assert(res.status === 200);
      chartDoc = res.body.data.chart;
    });

    await test('Endpoint C7: PATCH /api/dental-charts/patient/:patientId/teeth/:toothNumber/surfaces/:surfaceCode (200 + 400 bad surface + 403 receptionist)', async () => {
      assert((await request(app).patch(`/api/dental-charts/patient/${patient._id}/teeth/14/surfaces/O`).set('Authorization', `Bearer ${receptionistToken}`).send({ version: chartDoc.version, conditions: ['crowned'] })).status === 403);
      assert((await request(app).patch(`/api/dental-charts/patient/${patient._id}/teeth/14/surfaces/Z`).set('Authorization', `Bearer ${dentistToken}`).send({ version: chartDoc.version, conditions: ['crowned'] })).status === 400);

      const res = await request(app)
        .patch(`/api/dental-charts/patient/${patient._id}/teeth/14/surfaces/O`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: chartDoc.version, conditions: ['crowned'], observations: 'Occlusal reduction complete', changeReason: 'Occlusal surface update' });
      assert(res.status === 200);
      chartDoc = res.body.data.chart;
    });

    await test('Endpoint C8: GET /api/dental-charts/patient/:patientId/history (200 dentist + 200 restricted admin + 403 patient)', async () => {
      const docHist = await request(app).get(`/api/dental-charts/patient/${patient._id}/history?page=1&limit=10`).set('Authorization', `Bearer ${dentistToken}`);
      assert(docHist.status === 200 && docHist.body.data.revisions.length >= 4);
      const admHist = await request(app).get(`/api/dental-charts/patient/${patient._id}/history`).set('Authorization', `Bearer ${adminToken}`);
      assert(admHist.status === 200 && admHist.body.data.restricted === true && admHist.body.data.revisions.length === 0);
      assert((await request(app).get(`/api/dental-charts/patient/${patient._id}/history`).set('Authorization', `Bearer ${patientToken}`)).status === 403);
    });

    await test('Endpoint C9: POST /api/dental-charts/patient/:patientId/release (200 + 403 admin + 400 missing reason + released GET /my privacy)', async () => {
      assert((await request(app).post(`/api/dental-charts/patient/${patient._id}/release`).set('Authorization', `Bearer ${adminToken}`).send({ version: chartDoc.version, releaseReason: 'Admin' })).status === 403);
      assert((await request(app).post(`/api/dental-charts/patient/${patient._id}/release`).set('Authorization', `Bearer ${dentistToken}`).send({ version: chartDoc.version, releaseReason: '' })).status === 400);

      const res = await request(app)
        .post(`/api/dental-charts/patient/${patient._id}/release`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: chartDoc.version, releaseReason: 'Patient requested chart copy' });
      assert(res.status === 200);

      const patMyAfter = await request(app).get('/api/dental-charts/my').set('Authorization', `Bearer ${patientToken}`);
      assert(patMyAfter.status === 200 && patMyAfter.body.data.released === true && !JSON.stringify(patMyAfter.body).includes('PRIVATE API CHART NOTE'));
    });

    // ── Treatment Session Management: All 8 Endpoints ─────────────────────────
    await test('Endpoint S1: POST /api/treatment-sessions (201 + 400 client sessionNumber + 403 admin + 409 duplicate appt)', async () => {
      assert((await request(app).post('/api/treatment-sessions').set('Authorization', `Bearer ${adminToken}`).send({ treatmentId: treatment._id, appointmentId: initialAppt._id })).status === 403);
      assert((await request(app).post('/api/treatment-sessions').set('Authorization', `Bearer ${dentistToken}`).send({ treatmentId: treatment._id, appointmentId: initialAppt._id, sessionNumber: 99 })).status === 400);

      const create1 = await request(app)
        .post('/api/treatment-sessions')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          treatmentId: treatment._id,
          appointmentId: initialAppt._id,
          sessionTitle: 'API Visit 1 - Core Buildup',
          sessionDate: new Date().toISOString(),
          procedureIds: [treatment.treatmentPlan[0]._id],
          treatedTeeth: ['14'],
          clinicalFindings: 'Sufficient remaining tooth structure.',
          clinicalNotes: 'PRIVATE API SESSION CLINICAL NOTE',
          privateClinicalNotes: 'PRIVATE API SESSION STAFF NOTE',
          durationMinutes: 30,
          estimatedSessionCost: 1500,
        });
      assert(create1.status === 201 && !JSON.stringify(create1.body).includes('PRIVATE API SESSION STAFF NOTE'));
      sessionDoc = create1.body.data.session;
      created.sessions.push(sessionDoc._id);

      assert((await request(app).post('/api/treatment-sessions').set('Authorization', `Bearer ${dentistToken}`).send({ treatmentId: treatment._id, appointmentId: initialAppt._id })).status === 409);

      const create2 = await request(app)
        .post('/api/treatment-sessions')
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          treatmentId: treatment._id,
          appointmentId: followUpAppt._id,
          sessionTitle: 'API Visit 2 - Crown Cementation',
          sessionDate: new Date(Date.now() + 60000).toISOString(),
          procedureIds: [procedureId],
          treatedTeeth: ['14'],
          clinicalFindings: 'Margins seated.',
        });
      assert(create2.status === 201);
      session2Doc = create2.body.data.session;
      created.sessions.push(session2Doc._id);
    });

    await test('Endpoint S2: GET /api/treatment-sessions/treatment/:treatmentId (200 dentist + 200 patient unreleased hidden + 403 cross-patient)', async () => {
      const docList = await request(app).get(`/api/treatment-sessions/treatment/${treatment.treatmentId}?page=1&limit=10`).set('Authorization', `Bearer ${dentistToken}`);
      assert(docList.status === 200 && docList.body.data.sessions.length === 2 && docList.body.pagination);
      const patList = await request(app).get(`/api/treatment-sessions/treatment/${treatment._id}`).set('Authorization', `Bearer ${patientToken}`);
      assert(patList.status === 200 && patList.body.data.sessions.length === 0);
      assert((await request(app).get(`/api/treatment-sessions/treatment/${treatment._id}`).set('Authorization', `Bearer ${secondPatientToken}`)).status === 403);
    });

    await test('Endpoint S3: GET /api/treatment-sessions/:id (200 dentist + 404 unreleased patient + 403 unrelated dentist)', async () => {
      assert((await request(app).get(`/api/treatment-sessions/${sessionDoc.sessionId}`).set('Authorization', `Bearer ${dentistToken}`)).status === 200);
      assert((await request(app).get(`/api/treatment-sessions/${sessionDoc._id}`).set('Authorization', `Bearer ${patientToken}`)).status === 404);
      assert((await request(app).get(`/api/treatment-sessions/${sessionDoc._id}`).set('Authorization', `Bearer ${secondDentistToken}`)).status === 403);
    });

    await test('Endpoint S4: PATCH /api/treatment-sessions/:id (200 + 409 stale + 403 admin/receptionist)', async () => {
      assert((await request(app).patch(`/api/treatment-sessions/${sessionDoc._id}`).set('Authorization', `Bearer ${adminToken}`).send({ version: sessionDoc.version, observations: 'Admin' })).status === 403);
      assert((await request(app).patch(`/api/treatment-sessions/${sessionDoc._id}`).set('Authorization', `Bearer ${receptionistToken}`).send({ version: sessionDoc.version, observations: 'Rec' })).status === 403);
      assert((await request(app).patch(`/api/treatment-sessions/${sessionDoc._id}`).set('Authorization', `Bearer ${dentistToken}`).send({ version: sessionDoc.version + 3, observations: 'Stale' })).status === 409);

      const res = await request(app)
        .patch(`/api/treatment-sessions/${sessionDoc._id}`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: sessionDoc.version, observations: 'Core cured properly.' });
      assert(res.status === 200);
      sessionDoc = res.body.data.session;
    });

    await test('Endpoint S5: PATCH /api/treatment-sessions/:id/status (200 + 400 direct completed blocked + 403 receptionist)', async () => {
      assert((await request(app).patch(`/api/treatment-sessions/${sessionDoc._id}/status`).set('Authorization', `Bearer ${receptionistToken}`).send({ version: sessionDoc.version, status: 'in_progress' })).status === 403);
      assert((await request(app).patch(`/api/treatment-sessions/${sessionDoc._id}/status`).set('Authorization', `Bearer ${dentistToken}`).send({ version: sessionDoc.version, status: 'completed' })).status === 400);

      const res = await request(app)
        .patch(`/api/treatment-sessions/${sessionDoc._id}/status`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: sessionDoc.version, status: 'in_progress' });
      assert(res.status === 200 && res.body.data.session.status === 'in_progress');
      sessionDoc = res.body.data.session;
    });

    await test('Endpoint S6: POST /api/treatment-sessions/:id/finalize (200 + 403 admin + 409 duplicate & post-finalize edit blocked)', async () => {
      assert((await request(app).post(`/api/treatment-sessions/${sessionDoc._id}/finalize`).set('Authorization', `Bearer ${adminToken}`).send({ version: sessionDoc.version, sessionOutcome: 'Admin' })).status === 403);

      const res = await request(app)
        .post(`/api/treatment-sessions/${sessionDoc._id}/finalize`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          version: sessionDoc.version,
          sessionOutcome: 'Core buildup completed.',
          completedProcedureIds: [treatment.treatmentPlan[0]._id],
          completeAppointment: false,
        });
      assert(res.status === 200 && res.body.data.session.status === 'completed');
      sessionDoc = res.body.data.session;

      assert((await request(app).post(`/api/treatment-sessions/${sessionDoc._id}/finalize`).set('Authorization', `Bearer ${dentistToken}`).send({ version: sessionDoc.version, sessionOutcome: 'Dup' })).status === 409);
      assert((await request(app).patch(`/api/treatment-sessions/${sessionDoc._id}`).set('Authorization', `Bearer ${dentistToken}`).send({ version: sessionDoc.version, observations: 'Post-finalize edit' })).status === 409);
    });

    await test('Endpoint S7: POST /api/treatment-sessions/:id/amendments (201 + 403 admin/patient + 400 empty reason)', async () => {
      assert((await request(app).post(`/api/treatment-sessions/${sessionDoc._id}/amendments`).set('Authorization', `Bearer ${adminToken}`).send({ version: sessionDoc.version, reason: 'X', clinicalInformation: 'Y' })).status === 403);
      assert((await request(app).post(`/api/treatment-sessions/${sessionDoc._id}/amendments`).set('Authorization', `Bearer ${patientToken}`).send({ version: sessionDoc.version, reason: 'X', clinicalInformation: 'Y' })).status === 403);
      assert((await request(app).post(`/api/treatment-sessions/${sessionDoc._id}/amendments`).set('Authorization', `Bearer ${dentistToken}`).send({ version: sessionDoc.version, reason: ' ', clinicalInformation: 'Y' })).status === 400);

      const res = await request(app)
        .post(`/api/treatment-sessions/${sessionDoc._id}/amendments`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({
          version: sessionDoc.version,
          reason: 'Shade documentation',
          clinicalInformation: 'Recorded shade A2 for lab prescription.',
        });
      assert(res.status === 201 && res.body.data.session.amendments.length === 1);
      sessionDoc = res.body.data.session;
    });

    await test('Endpoint S8: POST /api/treatment-sessions/:id/release (200 + 403 admin + 400 missing reason + entered_in_error privacy)', async () => {
      assert((await request(app).post(`/api/treatment-sessions/${sessionDoc._id}/release`).set('Authorization', `Bearer ${adminToken}`).send({ version: sessionDoc.version, releaseReason: 'Admin' })).status === 403);
      assert((await request(app).post(`/api/treatment-sessions/${sessionDoc._id}/release`).set('Authorization', `Bearer ${dentistToken}`).send({ version: sessionDoc.version, releaseReason: '' })).status === 400);

      const res = await request(app)
        .post(`/api/treatment-sessions/${sessionDoc._id}/release`)
        .set('Authorization', `Bearer ${dentistToken}`)
        .send({ version: sessionDoc.version, releaseReason: 'Visit 1 summary released' });
      assert(res.status === 200);

      const patGet = await request(app).get(`/api/treatment-sessions/${sessionDoc._id}`).set('Authorization', `Bearer ${patientToken}`);
      assert(patGet.status === 200 && patGet.body.data.session.snapshot && !JSON.stringify(patGet.body).includes('PRIVATE API SESSION'));

      let s2 = (await request(app).post(`/api/treatment-sessions/${session2Doc._id}/finalize`).set('Authorization', `Bearer ${dentistToken}`).send({ version: session2Doc.version, sessionOutcome: 'Seated' })).body.data.session;
      s2 = (await request(app).post(`/api/treatment-sessions/${session2Doc._id}/release`).set('Authorization', `Bearer ${dentistToken}`).send({ version: s2.version, releaseReason: 'Initial release' })).body.data.session;
      await request(app).patch(`/api/treatment-sessions/${session2Doc._id}/status`).set('Authorization', `Bearer ${dentistToken}`).send({ version: s2.version, status: 'entered_in_error', reason: 'Wrong tooth chart reference' });

      const patInvalidated = await request(app).get(`/api/treatment-sessions/${session2Doc._id}`).set('Authorization', `Bearer ${patientToken}`);
      assert(patInvalidated.status === 200 && patInvalidated.body.data.session.invalidated === true && patInvalidated.body.data.session.snapshot === null);
      assert(!JSON.stringify(patInvalidated.body).includes('Wrong tooth chart reference'));
    });
  } finally {
    await test('Cleanup: Synthetic-record cleanup verification', async () => {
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

  console.log(`\nPhase 7 API summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = results.failed || results.skipped ? 1 : 0;
}

main().catch(async (error) => {
  results.failed += 1;
  console.log(`FAIL: Phase 7 API test harness - ${safeMessage(error)}`);
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  console.log(`\nPhase 7 API summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = 1;
});
