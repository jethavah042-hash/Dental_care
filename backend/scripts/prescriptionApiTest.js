const path = require('path');
const http = require('http');
const crypto = require('crypto');

process.env.NODE_ENV = 'test';
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

const jwt = require('jsonwebtoken');
const request = require('supertest');

const app = require('../app');
const User = require('../models/User');
const Dentist = require('../models/Dentist');
const Patient = require('../models/Patient');
const Appointment = require('../models/Appointment');
const Treatment = require('../models/Treatment');
const TreatmentSession = require('../models/TreatmentSession');
const Counter = require('../models/Counter');
const MedicineCategory = require('../models/MedicineCategory');
const Medicine = require('../models/Medicine');
const Prescription = require('../models/Prescription');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');
const { createFixtureManifest } = require('./_fixtureManifest');

const runId = crypto.randomUUID().slice(0, 12);
const stats = { executed: 0, passed: 0, failed: 0, skipped: 0 };
const coveredReqs = new Set();
const usedPhones = new Set();

const created = {
  users: [],
  dentists: [],
  patients: [],
  appointments: [],
  treatments: [],
  sessions: [],
  categories: [],
  medicines: [],
  prescriptions: [],
};
const manifest = createFixtureManifest('step86', runId, created);

let server = null;
let agent = null;
let databaseReady = false;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function safeMsg(err) {
  return String(err?.message || err || 'Unknown error')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted MongoDB URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]');
}

async function runGroup(name, reqIds, fn, allowWithoutDb = false) {
  if (!databaseReady && !allowWithoutDb) {
    stats.skipped += 1;
    console.log(`SKIP: ${name} - test database setup did not complete`);
    return;
  }
  stats.executed += 1;
  try {
    await fn();
    if (databaseReady) manifest.persist();
    if (Array.isArray(reqIds)) {
      reqIds.forEach((id) => coveredReqs.add(id));
    }
    stats.passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    if (databaseReady) manifest.persist();
    stats.failed += 1;
    const loc = String(err?.stack || '').split('\n').slice(1, 4).map((s) => s.trim()).join(' <- ');
    console.log(`FAIL: ${name} - ${safeMsg(err)} ${loc}`);
  }
}

function phone() {
  let p;
  do {
    p = `${crypto.randomInt(6, 10)}${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  } while (usedPhones.has(p));
  usedPhones.add(p);
  return p;
}

function signToken(userId, role = 'admin', expiresIn = '1h') {
  return jwt.sign({ id: String(userId), role }, process.env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn,
  });
}

function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

function uniqueOids(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw) continue;
    const hex = String(raw);
    if (mongoose.Types.ObjectId.isValid(hex) && !seen.has(hex)) {
      seen.add(hex);
      out.push(new mongoose.Types.ObjectId(hex));
    }
  }
  return out;
}

async function cleanup(throwIfDisconnected = false) {
  if (databaseReady) manifest.persist();
  if (mongoose.connection.readyState !== 1) {
    if (throwIfDisconnected) {
      throw new Error('Cleanup cannot verify deletion while MongoDB connection is closed.');
    }
    return;
  }
  if (mongoose.connection.db.databaseName !== 'dental_care_test') return;

  const rxOids = uniqueOids(created.prescriptions);
  const medOids = uniqueOids(created.medicines);
  const catOids = uniqueOids(created.categories);
  const sesOids = uniqueOids(created.sessions);
  const trtOids = uniqueOids(created.treatments);
  const apptOids = uniqueOids(created.appointments);
  const patOids = uniqueOids(created.patients);
  const denOids = uniqueOids(created.dentists);
  const usrOids = uniqueOids(created.users);

  const auditOr = [];
  if (rxOids.length) auditOr.push({ prescriptionId: { $in: rxOids } });
  if (catOids.length || medOids.length) auditOr.push({ entityId: { $in: [...catOids, ...medOids] } });
  if (usrOids.length) auditOr.push({ performedBy: { $in: usrOids } });

  const medFilter = usrOids.length ? { $or: [{ _id: { $in: medOids } }, { createdBy: { $in: usrOids } }] } : { _id: { $in: medOids } };
  const rxFilter = usrOids.length ? { $or: [{ _id: { $in: rxOids } }, { createdBy: { $in: usrOids } }] } : { _id: { $in: rxOids } };

  if (auditOr.length) await PrescriptionAuditLog.collection.deleteMany({ $or: auditOr });
  if (rxOids.length || usrOids.length) await Prescription.collection.deleteMany(rxFilter);
  if (sesOids.length) await TreatmentSession.deleteMany({ _id: { $in: sesOids } });
  if (trtOids.length) await Treatment.deleteMany({ _id: { $in: trtOids } });
  if (medOids.length || usrOids.length) await Medicine.deleteMany(medFilter);
  if (catOids.length) await MedicineCategory.deleteMany({ _id: { $in: catOids } });
  if (apptOids.length) await Appointment.deleteMany({ _id: { $in: apptOids } });
  if (patOids.length) await Patient.deleteMany({ _id: { $in: patOids } });
  if (denOids.length) await Dentist.deleteMany({ _id: { $in: denOids } });
  if (usrOids.length) await User.deleteMany({ _id: { $in: usrOids } });

  const remaining = await Promise.all([
    auditOr.length ? PrescriptionAuditLog.collection.countDocuments({ $or: auditOr }) : 0,
    rxOids.length || usrOids.length ? Prescription.countDocuments(rxFilter) : 0,
    sesOids.length ? TreatmentSession.countDocuments({ _id: { $in: sesOids } }) : 0,
    trtOids.length ? Treatment.countDocuments({ _id: { $in: trtOids } }) : 0,
    medOids.length || usrOids.length ? Medicine.countDocuments(medFilter) : 0,
    catOids.length ? MedicineCategory.countDocuments({ _id: { $in: catOids } }) : 0,
    apptOids.length ? Appointment.countDocuments({ _id: { $in: apptOids } }) : 0,
    patOids.length ? Patient.countDocuments({ _id: { $in: patOids } }) : 0,
    denOids.length ? Dentist.countDocuments({ _id: { $in: denOids } }) : 0,
    usrOids.length ? User.countDocuments({ _id: { $in: usrOids } }) : 0,
  ]);
  assert(remaining.every((c) => c === 0), `Remaining synthetic Step 8.6 fixtures: ${JSON.stringify(remaining)}`);
  manifest.remove();
}

async function main() {
  console.log('\n=== Dental Care Phase 8 Step 8.6 – Prescription REST API Integration Verification ===');
  const testUri = process.env.MONGODB_URI_TEST;
  console.log('MONGODB_URI_TEST available:', Boolean(testUri));
  if (!testUri) throw new Error('MONGODB_URI_TEST is required.');

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  agent = request(`http://127.0.0.1:${addr.port}`);
  console.log(`Ephemeral HTTP test server started on 127.0.0.1:${addr.port}`);

  try {
    await mongoose.connect(testUri, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 30000,
    });
    const dbName = mongoose.connection.db?.databaseName;
    assert(dbName === 'dental_care_test', `Refusing to run against unexpected database '${dbName}'`);
    console.log('Database verified:', dbName);

    for (const mdl of [MedicineCategory, Medicine, Prescription, PrescriptionAuditLog]) {
      await mdl.createCollection().catch((err) => {
        if (err.code !== 48 && err.codeName !== 'NamespaceExists') throw err;
      });
      await mdl.createIndexes();
    }
    databaseReady = true;

    const initialCounterSeq = {
      cat: (await Counter.findById('medicineCategoryId').lean())?.seq || 0,
      med: (await Counter.findById('medicineId').lean())?.seq || 0,
      rx: (await Counter.findById('prescriptionId').lean())?.seq || 0,
    };

    // Seed isolated users & clinical entities
    const adminUser = await User.create({ fullName: 'S86 Admin', email: `s86-adm-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'admin', isActive: true });
    const dentAUser = await User.create({ fullName: 'S86 Dentist A', email: `s86-denA-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const dentBUser = await User.create({ fullName: 'S86 Dentist B', email: `s86-denB-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const dentCUser = await User.create({ fullName: 'S86 Dentist C', email: `s86-denC-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const recUser = await User.create({ fullName: 'S86 Receptionist', email: `s86-rec-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'receptionist', isActive: true });
    const pat1User = await User.create({ fullName: 'S86 Patient One', email: `s86-pat1-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'patient', isActive: true });
    const pat2User = await User.create({ fullName: 'S86 Patient Two', email: `s86-pat2-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'patient', isActive: true });
    const inactiveUser = await User.create({ fullName: 'S86 Inactive User', email: `s86-inact-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: false });
    created.users.push(
      adminUser._id,
      dentAUser._id,
      dentBUser._id,
      dentCUser._id,
      recUser._id,
      pat1User._id,
      pat2User._id,
      inactiveUser._id
    );

    const tokens = {
      admin: signToken(adminUser._id, 'admin'),
      dentA: signToken(dentAUser._id, 'dentist'),
      dentB: signToken(dentBUser._id, 'dentist'),
      dentC: signToken(dentCUser._id, 'dentist'),
      rec: signToken(recUser._id, 'receptionist'),
      pat1: signToken(pat1User._id, 'patient'),
      pat2: signToken(pat2User._id, 'patient'),
      inactive: signToken(inactiveUser._id, 'dentist'),
      forgedAdmin: signToken(dentAUser._id, 'admin'), // token claims admin, DB user is dentist!
      expired: jwt.sign({ id: String(adminUser._id), role: 'admin' }, process.env.JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: -10,
      }),
      missingUser: signToken(new mongoose.Types.ObjectId(), 'admin'),
    };

    const makeDen = (u, sfx, isActive = true) => ({
      userId: u._id,
      fullName: u.fullName,
      email: `s86-prof-${sfx}-${runId}@test.local`,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1983-02-14'),
      specialization: 'Endodontics',
      experienceYears: 8,
      licenseNumber: `S86-LIC-${sfx}-${runId}`,
      consultationFee: 600,
      workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      isActive,
      createdBy: adminUser._id,
    });

    const dentA = await Dentist.create(makeDen(dentAUser, 'A', true));
    const dentB = await Dentist.create(makeDen(dentBUser, 'B', true));
    const dentC = await Dentist.create(makeDen(dentCUser, 'C', true));
    created.dentists.push(dentA._id, dentB._id, dentC._id);

    const pat1 = await Patient.create({ userId: pat1User._id, fullName: pat1User.fullName, email: pat1User.email, phone: phone(), gender: 'female', dateOfBirth: new Date('1992-07-10'), isActive: true, createdBy: adminUser._id });
    const pat2 = await Patient.create({ userId: pat2User._id, fullName: pat2User.fullName, email: pat2User.email, phone: phone(), gender: 'male', dateOfBirth: new Date('1990-01-22'), isActive: true, createdBy: adminUser._id });
    created.patients.push(pat1._id, pat2._id);

    const day0 = new Date();
    day0.setUTCHours(0, 0, 0, 0);
    day0.setUTCDate(day0.getUTCDate() + 6);
    const makeSlot = (h) => ({
      appointmentDate: day0,
      startTime: new Date(day0.getTime() + h * 3600 * 1000),
      endTime: new Date(day0.getTime() + (h * 60 + 30) * 60 * 1000),
      durationMinutes: 30,
      appointmentType: 'Consultation',
      bookingSource: 'Admin',
      bookedBy: adminUser._id,
      consultationFee: 600,
    });

    const apptEligible = await Appointment.create({ ...makeSlot(9), patientId: pat1._id, dentistId: dentA._id, reasonForVisit: `S86 Appt ${runId}`, status: 'checked_in' });
    const apptPending = await Appointment.create({ ...makeSlot(10), patientId: pat1._id, dentistId: dentA._id, reasonForVisit: `S86 Pending ${runId}`, status: 'pending' });
    const apptTransfer = await Appointment.create({ ...makeSlot(11), patientId: pat1._id, dentistId: dentA._id, reasonForVisit: `S86 Transfer ${runId}`, status: 'in_progress' });
    created.appointments.push(apptEligible._id, apptPending._id, apptTransfer._id);

    const trtMain = await Treatment.create({
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: apptEligible._id,
      treatmentTitle: `S86 RCT ${runId}`,
      chiefComplaint: 'Molar pain',
      status: 'in_progress',
      diagnoses: [{ diagnosisName: 'Pulp necrosis', severity: 'moderate', diagnosisType: 'confirmed', status: 'active' }],
      createdBy: dentAUser._id,
    });
    const trtTransfer = await Treatment.create({
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: apptTransfer._id,
      treatmentTitle: `S86 Transfer Trt ${runId}`,
      chiefComplaint: 'Post-op care',
      status: 'in_progress',
      createdBy: adminUser._id,
    });
    created.treatments.push(trtMain._id, trtTransfer._id);

    const sesMain = await TreatmentSession.create({
      treatmentId: trtMain._id,
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: apptEligible._id,
      sessionNumber: 1,
      sessionDate: new Date(),
      status: 'in_progress',
      createdBy: dentAUser._id,
    });
    created.sessions.push(sesMain._id);

    let cat1;
    let cat2;
    let med1;
    let med2;
    let medInactive;

    // ── GROUP A (1..20): Application Integration & Authentication ──────────────
    await runGroup(
      'Group A: Router mounting, route inventory & JWT authentication enforcement',
      Array.from({ length: 20 }, (_, i) => 1 + i),
      async () => {
        const mountedRouters = app._router.stack.filter((l) => l.name === 'router');
        assert(mountedRouters.length === 13, `Expected 13 routers, got ${mountedRouters.length}`);

        const unknownRes = await agent.get(`/api/non-existent-${runId}`).set(authHeader(tokens.admin));
        assert(unknownRes.status === 404 && unknownRes.body.success === false);

        // Missing / Invalid / Expired / Missing User / Inactive User
        const unauthRes = await agent.get('/api/medicine-categories');
        assert(unauthRes.status === 401 && unauthRes.body.success === false);

        const badJwtRes = await agent.get('/api/medicines').set('Authorization', 'Bearer not.a.jwt');
        assert(badJwtRes.status === 401);

        const expRes = await agent.get('/api/prescriptions').set(authHeader(tokens.expired));
        assert(expRes.status === 401);

        const missUserRes = await agent.get('/api/medicine-categories').set(authHeader(tokens.missingUser));
        assert(missUserRes.status === 401);

        const inactRes = await agent.get('/api/prescriptions').set(authHeader(tokens.inactive));
        assert(inactRes.status === 403);

        // Forged admin JWT (DB user is actually dentist) cannot access admin stats
        const forgedRes = await agent.get('/api/medicine-categories/stats').set(authHeader(tokens.forgedAdmin));
        assert(forgedRes.status === 403);

        // Forged actor identity on body rejected
        const actorSpoof = await agent
          .post('/api/medicine-categories')
          .set(authHeader(tokens.admin))
          .send({ categoryName: `SpoofCat-${runId}`, createdBy: String(dentAUser._id) });
        assert(actorSpoof.status === 400 && actorSpoof.body.success === false);

        // Unsupported role rejected (patient hitting admin/dentist endpoint)
        const roleReject = await agent.get('/api/medicine-categories/active').set(authHeader(tokens.pat1));
        assert(roleReject.status === 403);
      }
    );

    // ── GROUP B (21..40): Medicine Category API (8 Endpoints) ────────────────
    await runGroup(
      'Group B: Medicine Category REST API (8 endpoints, RBAC, stats, status & audit)',
      Array.from({ length: 20 }, (_, i) => 21 + i),
      async () => {
        const c1Res = await agent
          .post('/api/medicine-categories')
          .set(authHeader(tokens.admin))
          .send({ categoryName: `S86Analgesics-${runId}`, description: 'Pain control', displayOrder: 2 });
        assert(c1Res.status === 201 && c1Res.body.success === true);
        cat1 = c1Res.body.data.category;
        created.categories.push(cat1._id);
        assert(/^MED-CAT-\d{6,}$/.test(cat1.categoryId));

        const c2Res = await agent
          .post('/api/medicine-categories')
          .set(authHeader(tokens.admin))
          .send({ categoryName: `S86Antibiotics-${runId}`, displayOrder: 1 });
        assert(c2Res.status === 201);
        cat2 = c2Res.body.data.category;
        created.categories.push(cat2._id);

        // Validation & duplicate rejection
        const badCreate = await agent
          .post('/api/medicine-categories')
          .set(authHeader(tokens.admin))
          .send({ categoryName: 'A', unknownKey: 1 });
        assert(badCreate.status === 400);

        const dupCat = await agent
          .post('/api/medicine-categories')
          .set(authHeader(tokens.admin))
          .send({ categoryName: `  s86analgesics-${runId}  ` });
        assert(dupCat.status === 409);

        // Listing, search & pagination
        const listRes = await agent
          .get(`/api/medicine-categories?page=1&limit=10&search=S86Analgesics-${runId}&sortBy=displayOrder&sortOrder=asc`)
          .set(authHeader(tokens.admin));
        assert(listRes.status === 200 && listRes.body.data.categories.length === 1 && listRes.body.pagination.total === 1);

        // Active static route resolves cleanly (Dentist allowed)
        const actRes = await agent
          .get(`/api/medicine-categories/active?search=S86Antibiotics-${runId}`)
          .set(authHeader(tokens.dentA));
        assert(actRes.status === 200 && actRes.body.data.categories.length === 1);

        // Retrieval by ObjectId and public MED-CAT-*
        const byOid = await agent.get(`/api/medicine-categories/${cat1._id}`).set(authHeader(tokens.dentA));
        const byPub = await agent.get(`/api/medicine-categories/${cat1.categoryId}`).set(authHeader(tokens.dentA));
        assert(byOid.status === 200 && byPub.status === 200 && byPub.body.data.category.categoryId === cat1.categoryId);

        assert((await agent.get('/api/medicine-categories/bad-cat-id').set(authHeader(tokens.admin))).status === 400);
        assert((await agent.get('/api/medicine-categories/MED-CAT-9999999').set(authHeader(tokens.admin))).status === 404);

        // Update + Status deactivate/reactivate
        const updRes = await agent
          .patch(`/api/medicine-categories/${cat2._id}`)
          .set(authHeader(tokens.admin))
          .send({ description: 'Updated antibiotic class' });
        assert(updRes.status === 200 && updRes.body.data.category.description === 'Updated antibiotic class');
        assert((await agent.patch(`/api/medicine-categories/${cat2._id}`).set(authHeader(tokens.admin)).send({})).status === 400);

        const deactRes = await agent
          .patch(`/api/medicine-categories/${cat2._id}/status`)
          .set(authHeader(tokens.admin))
          .send({ isActive: false, deactivationReason: 'Seasonal pause' });
        assert(deactRes.status === 200 && deactRes.body.data.category.isActive === false);
        assert((await agent.get(`/api/medicine-categories/${cat2._id}`).set(authHeader(tokens.dentA))).status === 404);

        const reactRes = await agent
          .patch(`/api/medicine-categories/${cat2._id}/status`)
          .set(authHeader(tokens.admin))
          .send({ isActive: true });
        assert(reactRes.status === 200 && reactRes.body.data.category.isActive === true);

        // Stats & Audit history (Admin only)
        const statsRes = await agent.get('/api/medicine-categories/stats').set(authHeader(tokens.admin));
        assert(statsRes.status === 200 && statsRes.body.data.stats.totalCategories >= 2);
        const audRes = await agent.get(`/api/medicine-categories/${cat2._id}/audit-history`).set(authHeader(tokens.admin));
        assert(audRes.status === 200 && audRes.body.data.auditLogs.length >= 3);

        // RBAC rejections (Dentist cannot mutate/stats/audit; Rec & Patient blocked everywhere)
        assert((await agent.post('/api/medicine-categories').set(authHeader(tokens.dentA)).send({ categoryName: 'Nope' })).status === 403);
        assert((await agent.get('/api/medicine-categories/stats').set(authHeader(tokens.dentA))).status === 403);
        assert((await agent.get(`/api/medicine-categories/${cat1._id}/audit-history`).set(authHeader(tokens.dentA))).status === 403);
        assert((await agent.get('/api/medicine-categories').set(authHeader(tokens.rec))).status === 403);
        assert((await agent.get('/api/medicine-categories').set(authHeader(tokens.pat1))).status === 403);
      }
    );

    // ── GROUP C (41..65): Medicine API (9 Endpoints) ─────────────────────────
    await runGroup(
      'Group C: Medicine REST API (9 endpoints, filters, dependency checks, RBAC & audit)',
      Array.from({ length: 25 }, (_, i) => 41 + i),
      async () => {
        const m1Res = await agent
          .post('/api/medicines')
          .set(authHeader(tokens.admin))
          .send({
            medicineName: `S86Amoxicillin-${runId}`,
            genericName: 'Amoxicillin',
            brandName: `MoxS86-${runId}`,
            manufacturer: 'DentLab',
            categoryId: cat2._id,
            dosageForm: 'capsule',
            strength: '500 mg',
            composition: [{ ingredientName: 'Amoxicillin', strengthDescription: '500 mg' }],
            supportedRoutes: ['oral'],
            prescriptionRequired: true,
          });
        assert(m1Res.status === 201 && /^MED-\d{6,}$/.test(m1Res.body.data.medicine.medicineId));
        med1 = m1Res.body.data.medicine;
        created.medicines.push(med1._id);

        const m2Res = await agent
          .post('/api/medicines')
          .set(authHeader(tokens.admin))
          .send({
            medicineName: `S86KetoprofenGel-${runId}`,
            genericName: 'Ketoprofen',
            brandName: `KetoGel-${runId}`,
            categoryId: cat1._id,
            dosageForm: 'gel',
            strength: '2.5 %',
            supportedRoutes: ['topical', 'dental_local'],
          });
        assert(m2Res.status === 201);
        med2 = m2Res.body.data.medicine;
        created.medicines.push(med2._id);

        const m3Res = await agent
          .post('/api/medicines')
          .set(authHeader(tokens.admin))
          .send({
            medicineName: `S86InactiveMed-${runId}`,
            categoryId: cat1._id,
            dosageForm: 'tablet',
            strength: '100 mg',
            supportedRoutes: ['oral'],
          });
        assert(m3Res.status === 201);
        medInactive = m3Res.body.data.medicine;
        created.medicines.push(medInactive._id);

        // Deactivate category with active med must return 409 (Group B req 36 verified live via category+med)
        assert(
          (await agent.patch(`/api/medicine-categories/${cat2._id}/status`).set(authHeader(tokens.admin)).send({ isActive: false })).status === 409
        );

        // Validation & duplicate formulation checks
        assert((await agent.post('/api/medicines').set(authHeader(tokens.admin)).send({ medicineName: 'NoStr', categoryId: cat1._id })).status === 400);
        assert((await agent.post('/api/medicines').set(authHeader(tokens.admin)).send({ medicineName: 'NoCat', categoryId: new mongoose.Types.ObjectId(), dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['oral'] })).status === 404);
        assert((await agent.post('/api/medicines').set(authHeader(tokens.admin)).send({ medicineName: `S86Amoxicillin-${runId}`, brandName: `MoxS86-${runId}`, manufacturer: 'DentLab', categoryId: cat2._id, dosageForm: 'capsule', strength: '500 mg', supportedRoutes: ['oral'] })).status === 409);

        // Deactivate medInactive -> Dentist cannot see inactive, Admin sees via GET /api/medicines
        assert((await agent.patch(`/api/medicines/${medInactive._id}/status`).set(authHeader(tokens.admin)).send({ isActive: false, deactivationReason: 'Discontinued' })).status === 200);
        assert((await agent.get(`/api/medicines/${medInactive._id}`).set(authHeader(tokens.dentA))).status === 404);

        // Search, pagination, sorting, dosageForm filter & /category/:categoryId
        const listRes = await agent
          .get(`/api/medicines?search=S86&dosageForm=capsule&sortBy=medicineName&sortOrder=asc&page=1&limit=10`)
          .set(authHeader(tokens.admin));
        assert(listRes.status === 200 && listRes.body.data.medicines.length === 1);

        const activeList = await agent.get(`/api/medicines/active?search=S86`).set(authHeader(tokens.dentA));
        assert(activeList.status === 200 && activeList.body.data.medicines.every((m) => m.isActive === true));

        const byCat = await agent.get(`/api/medicines/category/${cat1.categoryId}`).set(authHeader(tokens.dentA));
        assert(byCat.status === 200 && byCat.body.data.medicines.some((m) => String(m._id) === String(med2._id)));
        assert(byCat.body.data.medicines.every((m) => String(m._id) !== String(medInactive._id)));

        const byId = await agent.get(`/api/medicines/${med1.medicineId}`).set(authHeader(tokens.dentA));
        assert(byId.status === 200 && byId.body.data.medicine.medicineId === med1.medicineId);
        assert((await agent.get('/api/medicines/bad-med').set(authHeader(tokens.admin))).status === 400);
        assert((await agent.get('/api/medicines/MED-9999999').set(authHeader(tokens.admin))).status === 404);

        // Update + invalid merged update + reactivate + stats + audit
        const updMed = await agent
          .patch(`/api/medicines/${med2._id}`)
          .set(authHeader(tokens.admin))
          .send({ storageInstructions: 'Store below 25C' });
        assert(updMed.status === 200 && updMed.body.data.medicine.storageInstructions === 'Store below 25C');
        assert((await agent.patch(`/api/medicines/${med2._id}`).set(authHeader(tokens.admin)).send({ dosageForm: 'other' })).status === 400);

        const reactMed = await agent.patch(`/api/medicines/${medInactive._id}/status`).set(authHeader(tokens.admin)).send({ isActive: true });
        assert(reactMed.status === 200 && reactMed.body.data.medicine.isActive === true);
        await agent.patch(`/api/medicines/${medInactive._id}/status`).set(authHeader(tokens.admin)).send({ isActive: false });

        const mStats = await agent.get('/api/medicines/stats').set(authHeader(tokens.admin));
        assert(mStats.status === 200 && mStats.body.data.stats.totalMedicines >= 3);
        const mAud = await agent.get(`/api/medicines/${medInactive._id}/audit-history`).set(authHeader(tokens.admin));
        assert(mAud.status === 200 && mAud.body.data.auditLogs.length >= 3);

        // RBAC & internal helper NOT exposed
        assert((await agent.post('/api/medicines').set(authHeader(tokens.dentA)).send({ medicineName: 'No' })).status === 403);
        assert((await agent.get('/api/medicines/stats').set(authHeader(tokens.dentA))).status === 403);
        assert((await agent.get(`/api/medicines/${med1._id}/audit-history`).set(authHeader(tokens.dentA))).status === 403);
        assert((await agent.get('/api/medicines').set(authHeader(tokens.rec))).status === 403);
        assert((await agent.get('/api/medicines').set(authHeader(tokens.pat1))).status === 403);
        assert((await agent.post('/api/medicines/resolve').set(authHeader(tokens.dentA)).send({})).status === 404);
      }
    );

    const medItemPayload = (med = med1, overrides = {}) => ({
      medicineId: String(med._id),
      dose: { amount: 1, unit: 'capsule', instructions: 'Take one capsule after meals' },
      route: 'oral',
      frequency: { type: 'scheduled', timesPerDay: 3, instructions: 'Every 8 hours' },
      duration: { value: 5, unit: 'days' },
      quantity: 15,
      quantityUnit: 'capsule',
      foodTiming: 'after_food',
      ...overrides,
    });

    const privateNoteSecret = `API_PRIV_NOTE_${runId}`;
    let draftRx;
    let signedRx;

    // ── GROUP D (66..95): Prescription Draft & Retrieval API ─────────────────
    await runGroup(
      'Group D: Prescription draft CRUD, embedded medicines, DELETE version transport, retrieval & RBAC',
      Array.from({ length: 30 }, (_, i) => 66 + i),
      async () => {
        // Appointment-linked empty draft
        const emptyRes = await agent
          .post('/api/prescriptions')
          .set(authHeader(tokens.dentA))
          .send({
            patientId: String(pat1._id),
            appointmentId: String(apptEligible._id),
            prescriptionTitle: `S86 Empty ${runId}`,
            privateClinicalNotes: privateNoteSecret,
            medicines: [],
          });
        assert(emptyRes.status === 201 && /^DENT-RX-\d{6,}$/.test(emptyRes.body.data.prescription.prescriptionId));
        const emptyRx = emptyRes.body.data.prescription;
        created.prescriptions.push(emptyRx._id);

        // Treatment + Session + Diagnosis linked draft with initial medicine
        const trtRxRes = await agent
          .post('/api/prescriptions')
          .set(authHeader(tokens.dentA))
          .send({
            patientId: String(pat1._id),
            appointmentId: String(apptEligible._id),
            treatmentId: String(trtMain._id),
            treatmentSessionId: String(sesMain._id),
            diagnosisIds: [String(trtMain.diagnoses[0]._id)],
            prescriptionTitle: `S86 Endo Rx ${runId}`,
            diagnosisSummary: 'Necrotic pulp antibiotic support',
            patientInstructions: 'Finish all capsules',
            privateClinicalNotes: privateNoteSecret,
            medicines: [medItemPayload(med1)],
          });
        assert(trtRxRes.status === 201 && trtRxRes.body.data.prescription.medicines.length === 1);
        draftRx = trtRxRes.body.data.prescription;
        created.prescriptions.push(draftRx._id);

        // Encounter/inactive rejection
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(apptPending._id) })).status === 409);
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(apptEligible._id), medicines: [medItemPayload(medInactive)] })).status === 409);
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(apptEligible._id), medicines: [medItemPayload(med1, { route: 'topical' })] })).status === 400);

        // GET /api/prescriptions (Admin, Dentist, Rec vs Patient 403) & ?includePrivateNotes=true
        const admList = await agent.get(`/api/prescriptions?search=S86 Endo Rx ${runId}&page=1&limit=10`).set(authHeader(tokens.admin));
        assert(admList.status === 200 && admList.body.data.prescriptions.length === 1 && !JSON.stringify(admList.body).includes(privateNoteSecret));
        const recList = await agent.get(`/api/prescriptions?patientId=${pat1._id}`).set(authHeader(tokens.rec));
        assert(recList.status === 200 && recList.body.data.prescriptions.every((r) => !Object.prototype.hasOwnProperty.call(r, 'medicines')));
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.pat1))).status === 403);

        const privOk = await agent.get(`/api/prescriptions/${draftRx.prescriptionId}?includePrivateNotes=true`).set(authHeader(tokens.dentA));
        assert(privOk.status === 200 && privOk.body.data.prescription.privateClinicalNotes === privateNoteSecret);
        const admPrivBlocked = await agent.get(`/api/prescriptions/${draftRx._id}?includePrivateNotes=true`).set(authHeader(tokens.admin));
        assert(admPrivBlocked.status === 200 && !JSON.stringify(admPrivBlocked.body).includes(privateNoteSecret));

        // Stats, By Patient (ObjectId & DENT-PAT-*), By Dentist (ObjectId & DENT-DOC-*), My
        assert((await agent.get('/api/prescriptions/stats').set(authHeader(tokens.dentA))).status === 200);
        assert((await agent.get('/api/prescriptions/stats').set(authHeader(tokens.pat1))).status === 403);
        assert((await agent.get(`/api/prescriptions/patient/${pat1.patientId}`).set(authHeader(tokens.dentA))).status === 200);
        assert((await agent.get(`/api/prescriptions/patient/${pat2._id}`).set(authHeader(tokens.dentA))).status === 403);
        assert((await agent.get(`/api/prescriptions/patient/${pat2._id}`).set(authHeader(tokens.pat1))).status === 403);
        assert((await agent.get(`/api/prescriptions/dentist/${dentA.dentistId}`).set(authHeader(tokens.dentA))).status === 200);
        assert((await agent.get(`/api/prescriptions/dentist/${dentA.dentistId}`).set(authHeader(tokens.dentB))).status === 403);
        assert((await agent.get('/api/prescriptions/my').set(authHeader(tokens.pat1))).status === 200);
        assert((await agent.get('/api/prescriptions/my').set(authHeader(tokens.dentA))).status === 403);

        // PATCH draft clinical header + stale 409
        const patchDraft = await agent
          .patch(`/api/prescriptions/${emptyRx._id}`)
          .set(authHeader(tokens.dentA))
          .send({ version: emptyRx.version, patientInstructions: 'Warm saline rinses', followUpDate: '2026-12-28' });
        assert(patchDraft.status === 200 && patchDraft.body.data.prescription.version === emptyRx.version + 1);
        assert((await agent.patch(`/api/prescriptions/${emptyRx._id}`).set(authHeader(tokens.dentA)).send({ version: 0, chiefComplaint: 'Stale' })).status === 409);

        // POST / PATCH / DELETE embedded medicines (including BOTH ?version= query and body + conflict rejection)
        const addMed1 = await agent
          .post(`/api/prescriptions/${emptyRx._id}/medicines`)
          .set(authHeader(tokens.dentA))
          .send({ version: patchDraft.body.data.prescription.version, ...medItemPayload(med1) });
        assert(addMed1.status === 201 && addMed1.body.data.prescription.medicines.length === 1);
        assert((await agent.post(`/api/prescriptions/${emptyRx._id}/medicines`).set(authHeader(tokens.dentA)).send({ version: addMed1.body.data.prescription.version, ...medItemPayload(med1) })).status === 409);

        const addMed2 = await agent
          .post(`/api/prescriptions/${emptyRx._id}/medicines`)
          .set(authHeader(tokens.dentA))
          .send({
            version: addMed1.body.data.prescription.version,
            ...medItemPayload(med2, {
              dose: { instructions: 'Apply thin layer' },
              route: 'dental_local',
              frequency: { type: 'as_needed', instructions: 'Up to 3x daily as needed' },
              duration: { unit: 'days', value: 4 },
              quantity: 1,
              quantityUnit: 'tube',
            }),
          });
        assert(addMed2.status === 201 && addMed2.body.data.prescription.medicines.length === 2);

        const item1Id = addMed2.body.data.prescription.medicines[0]._id;
        const item2Id = addMed2.body.data.prescription.medicines[1]._id;

        const updItem = await agent
          .patch(`/api/prescriptions/${emptyRx._id}/medicines/${item1Id}`)
          .set(authHeader(tokens.dentA))
          .send({ version: addMed2.body.data.prescription.version, quantity: 12 });
        assert(updItem.status === 200 && updItem.body.data.prescription.medicines.find((m) => String(m._id) === String(item1Id)).quantity === 12);

        // Reject ambiguous dual version sources on DELETE
        const dualDelete = await agent
          .delete(`/api/prescriptions/${emptyRx._id}/medicines/${item2Id}?version=${updItem.body.data.prescription.version}`)
          .set(authHeader(tokens.dentA))
          .send({ version: updItem.body.data.prescription.version });
        assert(dualDelete.status === 400);

        // Valid DELETE via ?version= query parameter!
        const delViaQuery = await agent
          .delete(`/api/prescriptions/${emptyRx._id}/medicines/${item2Id}?version=${updItem.body.data.prescription.version}`)
          .set(authHeader(tokens.dentA));
        assert(delViaQuery.status === 200 && delViaQuery.body.data.prescription.medicines.length === 1);

        // Valid DELETE via request body { version }!
        const delViaBody = await agent
          .delete(`/api/prescriptions/${emptyRx._id}/medicines/${item1Id}`)
          .set(authHeader(tokens.dentA))
          .send({ version: delViaQuery.body.data.prescription.version });
        assert(delViaBody.status === 200 && delViaBody.body.data.prescription.medicines.length === 0);

        // Allergy review & Cancel draft + Audit check
        const allergyUpd = await agent
          .patch(`/api/prescriptions/${emptyRx._id}/allergy-review`)
          .set(authHeader(tokens.dentA))
          .send({ version: delViaBody.body.data.prescription.version, status: 'information_unavailable', clinicalNotes: 'Pending allergy check' });
        assert(allergyUpd.status === 200 && allergyUpd.body.data.prescription.allergyReview.status === 'information_unavailable');

        const cancelRes = await agent
          .patch(`/api/prescriptions/${emptyRx._id}/cancel`)
          .set(authHeader(tokens.dentA))
          .send({ version: allergyUpd.body.data.prescription.version, cancellationReason: 'Switched plan' });
        assert(cancelRes.status === 200 && cancelRes.body.data.prescription.status === 'cancelled');

        const audRx = await agent.get(`/api/prescriptions/${emptyRx._id}/audit-history`).set(authHeader(tokens.admin));
        assert(audRx.status === 200 && audRx.body.data.auditLogs.length >= 6 && !JSON.stringify(audRx.body).includes(privateNoteSecret));
        assert((await agent.get(`/api/prescriptions/${emptyRx._id}/audit-history`).set(authHeader(tokens.pat1))).status === 403);
      }
    );

    // ── GROUP E (96..125): Signing, Amendments & Entered-In-Error API ────────
    await runGroup(
      'Group E: Signing preconditions, formulation drift, amendments, entered-in-error & immutability API',
      Array.from({ length: 30 }, (_, i) => 96 + i),
      async () => {
        // Signing without reviewed allergy rejected (409)
        assert((await agent.post(`/api/prescriptions/${draftRx._id}/sign`).set(authHeader(tokens.dentA)).send({ version: draftRx.version })).status === 409);

        // Formulation drift draft check
        const driftCreate = await agent
          .post('/api/prescriptions')
          .set(authHeader(tokens.dentA))
          .send({ patientId: String(pat1._id), appointmentId: String(apptEligible._id), medicines: [medItemPayload(med2, { dose: { instructions: 'Apply thinly' }, route: 'dental_local', frequency: { type: 'as_needed', instructions: 'PRN' }, duration: { unit: 'days', value: 3 }, quantity: 1, quantityUnit: 'tube' })] });
        const driftRx = driftCreate.body.data.prescription;
        created.prescriptions.push(driftRx._id);
        const driftRev = (await agent.patch(`/api/prescriptions/${driftRx._id}/allergy-review`).set(authHeader(tokens.dentA)).send({ version: driftRx.version, status: 'reviewed' })).body.data.prescription;
        await agent.patch(`/api/medicines/${med2._id}`).set(authHeader(tokens.admin)).send({ strength: '5.0 %' });
        const driftFail = await agent.post(`/api/prescriptions/${driftRx._id}/sign`).set(authHeader(tokens.dentA)).send({ version: driftRev.version });
        assert(driftFail.status === 409 && /formulation changed/i.test(driftFail.body.message));

        // Review allergy & Sign primary draftRx -> 200
        const revDraft = (
          await agent.patch(`/api/prescriptions/${draftRx._id}/allergy-review`).set(authHeader(tokens.dentA)).send({ version: draftRx.version, status: 'reviewed', clinicalNotes: `NKDA_${runId}` })
        ).body.data.prescription;

        const signRes = await agent
          .post(`/api/prescriptions/${draftRx._id}/sign`)
          .set(authHeader(tokens.dentA))
          .send({ version: revDraft.version, confirmClinicalReview: true });
        assert(signRes.status === 200 && signRes.body.data.prescription.status === 'signed');
        signedRx = signRes.body.data.prescription;
        assert(signedRx.signingSnapshot.medicines.length === 1 && !JSON.stringify(signedRx.signingSnapshot).includes(privateNoteSecret));

        // Re-sign & post-sign draft mutations rejected 409
        assert((await agent.post(`/api/prescriptions/${signedRx._id}/sign`).set(authHeader(tokens.dentA)).send({ version: signedRx.version })).status === 409);
        assert((await agent.patch(`/api/prescriptions/${signedRx._id}`).set(authHeader(tokens.dentA)).send({ version: signedRx.version, diagnosisSummary: 'Tamper' })).status === 409);
        assert((await agent.post(`/api/prescriptions/${signedRx._id}/medicines`).set(authHeader(tokens.dentA)).send({ version: signedRx.version, ...medItemPayload(med1) })).status === 409);
        assert((await agent.patch(`/api/prescriptions/${signedRx._id}/cancel`).set(authHeader(tokens.dentA)).send({ version: signedRx.version, cancellationReason: 'Cannot' })).status === 409);

        // Amendments API
        const amdRes = await agent
          .post(`/api/prescriptions/${signedRx._id}/amendments`)
          .set(authHeader(tokens.dentA))
          .send({
            version: signedRx.version,
            amendmentType: 'clarification',
            reason: `INTERNAL_AMD_REASON_${runId}`,
            clarificationText: `INTERNAL_AMD_TEXT_${runId}`,
            isPatientFacing: false,
          });
        assert(amdRes.status === 201 && amdRes.body.data.prescription.amendments.length === 1);
        signedRx = amdRes.body.data.prescription;
        assert((await agent.post(`/api/prescriptions/${signedRx._id}/amendments`).set(authHeader(tokens.dentA)).send({ version: signedRx.version, amendmentType: 'replacement_reference', reason: 'Self', clarificationText: 'Self', relatedPrescriptionId: signedRx._id })).status === 400);

        // Entered-in-error API on a signed & released Rx
        const errCreate = await agent
          .post('/api/prescriptions')
          .set(authHeader(tokens.dentA))
          .send({ patientId: String(pat1._id), appointmentId: String(apptEligible._id), prescriptionTitle: `Err API ${runId}`, medicines: [medItemPayload(med1)] });
        let errRx = errCreate.body.data.prescription;
        created.prescriptions.push(errRx._id);
        errRx = (await agent.patch(`/api/prescriptions/${errRx._id}/allergy-review`).set(authHeader(tokens.dentA)).send({ version: errRx.version, status: 'reviewed' })).body.data.prescription;
        errRx = (await agent.post(`/api/prescriptions/${errRx._id}/sign`).set(authHeader(tokens.dentA)).send({ version: errRx.version })).body.data.prescription;
        errRx = (await agent.post(`/api/prescriptions/${errRx._id}/release`).set(authHeader(tokens.dentA)).send({ version: errRx.version, releaseReason: 'Pre-err release' })).body.data.prescription;

        assert((await agent.post(`/api/prescriptions/${errRx._id}/entered-in-error`).set(authHeader(tokens.dentA)).send({ version: errRx.version, enteredInErrorReason: '  ' })).status === 400);
        const invRes = await agent
          .post(`/api/prescriptions/${errRx._id}/entered-in-error`)
          .set(authHeader(tokens.dentA))
          .send({ version: errRx.version, enteredInErrorReason: `ERR_REASON_${runId}` });
        assert(invRes.status === 200 && invRes.body.data.prescription.status === 'entered_in_error');

        const patInv = await agent.get(`/api/prescriptions/${errRx.prescriptionId}`).set(authHeader(tokens.pat1));
        assert(patInv.status === 200 && patInv.body.data.prescription.invalidated === true && !JSON.stringify(patInv.body).includes(`ERR_REASON_${runId}`));
        assert((await agent.post(`/api/prescriptions/${errRx._id}/release`).set(authHeader(tokens.dentA)).send({ version: invRes.body.data.prescription.version, releaseReason: 'Blocked' })).status === 409);
      }
    );

    // ── GROUP F (126..155): Replacements, Atomic Sign-Replacement, Releases & Transfers ──
    await runGroup(
      'Group F: Replacement workflow, dual-version sign-replacement, patient releases & treatment transfer API',
      Array.from({ length: 30 }, (_, i) => 126 + i),
      async () => {
        // Patient cannot view unreleased signedRx yet
        assert((await agent.get(`/api/prescriptions/${signedRx._id}`).set(authHeader(tokens.pat1))).status === 404);

        // Release v1 + duplicate release rejection (409) + patient-facing amendment -> release v2
        const rel1Res = await agent
          .post(`/api/prescriptions/${signedRx._id}/release`)
          .set(authHeader(tokens.dentA))
          .send({ version: signedRx.version, releaseReason: 'Share initial signed Rx' });
        assert(rel1Res.status === 200 && rel1Res.body.data.prescription.patientReleaseSnapshots.length === 1);
        signedRx = rel1Res.body.data.prescription;

        assert((await agent.post(`/api/prescriptions/${signedRx._id}/release`).set(authHeader(tokens.dentA)).send({ version: signedRx.version, releaseReason: 'Duplicate' })).status === 409);

        const patRel1 = await agent.get('/api/prescriptions/my').set(authHeader(tokens.pat1));
        assert(patRel1.status === 200 && patRel1.body.data.prescriptions.some((p) => p.prescriptionId === signedRx.prescriptionId));
        assert(!JSON.stringify(patRel1.body).includes(`INTERNAL_AMD_TEXT_${runId}`) && !JSON.stringify(patRel1.body).includes(privateNoteSecret));

        // Add patient-facing amendment -> Release v2
        const patFacingText = `PATIENT_CARE_NOTE_${runId}`;
        signedRx = (
          await agent
            .post(`/api/prescriptions/${signedRx._id}/amendments`)
            .set(authHeader(tokens.dentA))
            .send({ version: signedRx.version, amendmentType: 'clarification', reason: 'Dosing note', clarificationText: 'Clarified dosing', isPatientFacing: true, patientFacingText: patFacingText })
        ).body.data.prescription;
        const rel2Res = await agent
          .post(`/api/prescriptions/${signedRx._id}/release`)
          .set(authHeader(tokens.dentA))
          .send({ version: signedRx.version, releaseReason: 'Updated dosing clarification' });
        assert(rel2Res.status === 200 && rel2Res.body.data.prescription.patientReleaseSnapshots.length === 2);
        signedRx = rel2Res.body.data.prescription;

        const patRel2 = await agent.get(`/api/prescriptions/${signedRx.prescriptionId}`).set(authHeader(tokens.pat1));
        assert(patRel2.status === 200 && patRel2.body.data.prescription.latestReleaseVersion === 2 && JSON.stringify(patRel2.body).includes(patFacingText));

        // Replacement draft creation & atomic dual-version sign-replacement!
        const repRes = await agent
          .post(`/api/prescriptions/${signedRx._id}/replacements`)
          .set(authHeader(tokens.dentA))
          .send({ version: signedRx.version, supersessionReason: `REPL_REASON_${runId}`, patientInstructions: 'Updated replacement instruction' });
        assert(repRes.status === 201 && repRes.body.data.prescription.status === 'draft');
        let repDraft = repRes.body.data.prescription;
        created.prescriptions.push(repDraft._id);

        assert((await agent.post(`/api/prescriptions/${signedRx._id}/replacements`).set(authHeader(tokens.dentA)).send({ version: signedRx.version, supersessionReason: 'Dup' })).status === 409);
        repDraft = (await agent.patch(`/api/prescriptions/${repDraft._id}/allergy-review`).set(authHeader(tokens.dentA)).send({ version: repDraft.version, status: 'reviewed' })).body.data.prescription;

        // Require both version and originalVersion; reject missing or stale originalVersion!
        assert((await agent.post(`/api/prescriptions/${repDraft._id}/sign-replacement`).set(authHeader(tokens.dentA)).send({ version: repDraft.version })).status === 400);
        assert((await agent.post(`/api/prescriptions/${repDraft._id}/sign-replacement`).set(authHeader(tokens.dentA)).send({ version: repDraft.version, originalVersion: 0 })).status === 409);

        const signRepRes = await agent
          .post(`/api/prescriptions/${repDraft._id}/sign-replacement`)
          .set(authHeader(tokens.dentA))
          .send({ version: repDraft.version, originalVersion: signedRx.version, confirmClinicalReview: true });
        assert(signRepRes.status === 200 && signRepRes.body.data.prescription.status === 'signed');
        assert(signRepRes.body.data.prescription.supersededPrescription.status === 'superseded');

        const patSup = await agent.get(`/api/prescriptions/${signedRx.prescriptionId}`).set(authHeader(tokens.pat1));
        assert(patSup.status === 200 && patSup.body.data.prescription.superseded === true && !JSON.stringify(patSup.body).includes(`REPL_REASON_${runId}`));

        // Transferred treatment API flow
        let preTrRx = (
          await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(apptTransfer._id), treatmentId: String(trtTransfer._id), medicines: [medItemPayload(med1)] })
        ).body.data.prescription;
        created.prescriptions.push(preTrRx._id);
        preTrRx = (await agent.patch(`/api/prescriptions/${preTrRx._id}/allergy-review`).set(authHeader(tokens.dentA)).send({ version: preTrRx.version, status: 'reviewed' })).body.data.prescription;
        const postTrSigned = (await agent.post(`/api/prescriptions/${preTrRx._id}/sign`).set(authHeader(tokens.dentA)).send({ version: preTrRx.version })).body.data.prescription;

        let postTrDraft = (
          await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(apptTransfer._id), treatmentId: String(trtTransfer._id), medicines: [medItemPayload(med1)] })
        ).body.data.prescription;
        created.prescriptions.push(postTrDraft._id);

        await Treatment.findByIdAndUpdate(trtTransfer._id, { $set: { dentistId: dentB._id } });

        // Both displaced DentA and receiving DentB blocked from DentA pre-transfer draft
        assert((await agent.patch(`/api/prescriptions/${postTrDraft._id}`).set(authHeader(tokens.dentA)).send({ version: postTrDraft.version, chiefComplaint: 'No' })).status === 403);
        assert((await agent.patch(`/api/prescriptions/${postTrDraft._id}`).set(authHeader(tokens.dentB)).send({ version: postTrDraft.version, chiefComplaint: 'No' })).status === 403);

        // Receiving DentB CAN release & replace signed transferred Rx; DentC blocked 403!
        assert((await agent.post(`/api/prescriptions/${postTrSigned._id}/release`).set(authHeader(tokens.dentC)).send({ version: postTrSigned.version, releaseReason: 'Unauth' })).status === 403);
        const relByB = await agent.post(`/api/prescriptions/${postTrSigned._id}/release`).set(authHeader(tokens.dentB)).send({ version: postTrSigned.version, releaseReason: 'Covering release' });
        assert(relByB.status === 200 && String(relByB.body.data.prescription.dentistId) === String(dentA._id));
      }
    );

    // ── GROUP G (156..180): API Security, Concurrency, Audit Redaction & DB Cleanup ──
    await runGroup(
      'Group G: Payload security, Helmet/CORS/rate-limit, HTTP concurrency races, encounter safety & cleanup',
      Array.from({ length: 25 }, (_, i) => 156 + i),
      async () => {
        // Security checks: NoSQL operator, __proto__, null byte, depth > 20, malformed JSON, headers
        assert((await agent.get('/api/prescriptions?status[$ne]=draft').set(authHeader(tokens.admin))).status === 400);
        assert((await agent.post('/api/medicine-categories').set(authHeader(tokens.admin)).set('Content-Type', 'application/json').send('{"categoryName":"X","__proto__":{"a":1}}')).status === 400);
        assert((await agent.post('/api/medicine-categories').set(authHeader(tokens.admin)).send({ categoryName: 'Bad\0Name' })).status === 400);

        let deep = { leaf: 'x' };
        for (let i = 0; i < 23; i += 1) deep = { nested: deep };
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send(deep)).status === 400);
        assert((await agent.post('/api/medicine-categories').set(authHeader(tokens.admin)).set('Content-Type', 'application/json').send('{bad-json')).status === 400);

        const hdrCheck = await agent.get('/api/health');
        assert(hdrCheck.status === 200 && hdrCheck.headers['x-content-type-options'] === 'nosniff' && hdrCheck.headers['ratelimit-limit']);

        // Concurrent HTTP update race
        const raceDraft = (
          await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(apptEligible._id), medicines: [medItemPayload(med1)] })
        ).body.data.prescription;
        created.prescriptions.push(raceDraft._id);

        const raceResults = await Promise.all([
          agent.patch(`/api/prescriptions/${raceDraft._id}`).set(authHeader(tokens.dentA)).send({ version: raceDraft.version, chiefComplaint: 'Race 1' }),
          agent.patch(`/api/prescriptions/${raceDraft._id}`).set(authHeader(tokens.dentA)).send({ version: raceDraft.version, chiefComplaint: 'Race 2' }),
        ]);
        const statuses = raceResults.map((r) => r.status).sort();
        assert(statuses[0] === 200 && statuses[1] === 409, `Expected [200, 409] race outcome, got ${JSON.stringify(statuses)}`);

        // Clinical encounter statuses untouched
        const [apptCheck, trtCheck, sesCheck] = await Promise.all([
          Appointment.findById(apptEligible._id).select('status').lean(),
          Treatment.findById(trtMain._id).select('status').lean(),
          TreatmentSession.findById(sesMain._id).select('status').lean(),
        ]);
        assert(apptCheck.status === 'checked_in' && trtCheck.status === 'in_progress' && sesCheck.status === 'in_progress');

        // Exact fixture cleanup verification + counter continuity
        await cleanup(true);
        assert(mongoose.connection.db.databaseName === 'dental_care_test');
        assert(((await Counter.findById('medicineCategoryId').lean())?.seq || 0) >= initialCounterSeq.cat);
        assert(((await Counter.findById('medicineId').lean())?.seq || 0) >= initialCounterSeq.med);
        assert(((await Counter.findById('prescriptionId').lean())?.seq || 0) >= initialCounterSeq.rx);
      }
    );
  } finally {
    await cleanup();
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  const exitCode = stats.failed > 0 || stats.skipped > 0 || coveredReqs.size < 180 ? 1 : 0;

  console.log('\n==============================================================');
  console.log('Phase 8 Step 8.6 Summary');
  console.log('==============================================================');
  console.log(`Executed test groups: ${stats.executed} (${stats.passed} passed, ${stats.failed} failed, ${stats.skipped} skipped)`);
  console.log(`Mapped coverage requirements: ${coveredReqs.size}/180`);
  console.log(`Exit code: ${exitCode}`);
  console.log('==============================================================\n');

  process.exit(exitCode);
}

main().catch((err) => {
  console.error('Fatal Step 8.6 API test error:', safeMsg(err));
  process.exit(1);
});
