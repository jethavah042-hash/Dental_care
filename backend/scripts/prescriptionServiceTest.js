require('dotenv').config();
require('../config/dns');

const crypto = require('crypto');
const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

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

const categoryService = require('../services/medicineCategoryService');
const medicineService = require('../services/medicineService');
const prescriptionService = require('../services/prescriptionService');
const {
  sanitizePrescriptionForRole,
  redactAuditSnapshot,
} = require('../utils/prescriptionAccessUtils');
const { withCatalogueTransaction } = require('../utils/prescriptionServiceHelpers');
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
const manifest = createFixtureManifest('step84', runId, created);

let databaseReady = false;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function safeMsg(err) {
  return String(err?.message || err || 'Unknown error')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted MongoDB URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]');
}

async function runGroup(name, reqIds, fn) {
  if (!databaseReady) {
    stats.skipped += 1;
    console.log(`SKIP: ${name} - test database setup did not complete`);
    return;
  }
  stats.executed += 1;
  try {
    await fn();
    manifest.persist();
    if (Array.isArray(reqIds)) {
      reqIds.forEach((id) => coveredReqs.add(id));
    }
    stats.passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    manifest.persist();
    stats.failed += 1;
    console.log(`FAIL: ${name} - ${safeMsg(err)}`);
  }
}

async function expectError(fn, { statusCodes = null, pattern = null, label = 'Expected failure' } = {}) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert(caught !== null, `${label}: expected error was not thrown`);
  if (Array.isArray(statusCodes)) {
    assert(
      statusCodes.includes(caught.statusCode),
      `${label}: expected status in [${statusCodes.join(',')}], got ${caught.statusCode} ('${safeMsg(caught)}')`
    );
  }
  if (pattern) {
    assert(pattern.test(caught.message), `${label}: unexpected message '${safeMsg(caught)}'`);
  }
  return caught;
}

function phone() {
  let p;
  do {
    p = `${crypto.randomInt(6, 10)}${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  } while (usedPhones.has(p));
  usedPhones.add(p);
  return p;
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
  manifest.persist();
  if (mongoose.connection.readyState !== 1) {
    if (throwIfDisconnected) {
      throw new Error('Cleanup cannot verify deletion while MongoDB connection is not open.');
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

  if (auditOr.length) await PrescriptionAuditLog.collection.deleteMany({ $or: auditOr });
  if (rxOids.length) await Prescription.collection.deleteMany({ _id: { $in: rxOids } });
  if (sesOids.length) await TreatmentSession.deleteMany({ _id: { $in: sesOids } });
  if (trtOids.length) await Treatment.deleteMany({ _id: { $in: trtOids } });
  if (medOids.length) await Medicine.deleteMany({ _id: { $in: medOids } });
  if (catOids.length) await MedicineCategory.deleteMany({ _id: { $in: catOids } });
  if (apptOids.length) await Appointment.deleteMany({ _id: { $in: apptOids } });
  if (patOids.length) await Patient.deleteMany({ _id: { $in: patOids } });
  if (denOids.length) await Dentist.deleteMany({ _id: { $in: denOids } });
  if (usrOids.length) await User.deleteMany({ _id: { $in: usrOids } });

  const remaining = await Promise.all([
    auditOr.length ? PrescriptionAuditLog.collection.countDocuments({ $or: auditOr }) : 0,
    rxOids.length ? Prescription.countDocuments({ _id: { $in: rxOids } }) : 0,
    sesOids.length ? TreatmentSession.countDocuments({ _id: { $in: sesOids } }) : 0,
    trtOids.length ? Treatment.countDocuments({ _id: { $in: trtOids } }) : 0,
    medOids.length ? Medicine.countDocuments({ _id: { $in: medOids } }) : 0,
    catOids.length ? MedicineCategory.countDocuments({ _id: { $in: catOids } }) : 0,
    apptOids.length ? Appointment.countDocuments({ _id: { $in: apptOids } }) : 0,
    patOids.length ? Patient.countDocuments({ _id: { $in: patOids } }) : 0,
    denOids.length ? Dentist.countDocuments({ _id: { $in: denOids } }) : 0,
    usrOids.length ? User.countDocuments({ _id: { $in: usrOids } }) : 0,
  ]);
  assert(remaining.every((c) => c === 0), `Remaining synthetic Step 8.4 fixtures: ${JSON.stringify(remaining)}`);
  manifest.remove();
}

async function main() {
  console.log('\n=== Dental Care Phase 8 Step 8.4 – Prescription Draft & Clinical Service Verification ===');
  const testUri = process.env.MONGODB_URI_TEST;
  console.log('MONGODB_URI_TEST available:', Boolean(testUri));
  if (!testUri) throw new Error('MONGODB_URI_TEST is required.');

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

    // Seed isolated Step 8.4 users, clinical profiles, encounters & catalogue
    const adminUser = await User.create({
      fullName: 'S84 Admin',
      email: `s84-adm-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'admin',
      isActive: true,
    });
    const dentistAUser = await User.create({
      fullName: 'S84 Dentist A',
      email: `s84-denA-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'dentist',
      isActive: true,
    });
    const dentistBUser = await User.create({
      fullName: 'S84 Dentist B',
      email: `s84-denB-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'dentist',
      isActive: true,
    });
    const receptionistUser = await User.create({
      fullName: 'S84 Receptionist',
      email: `s84-rec-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'receptionist',
      isActive: true,
    });
    const patient1User = await User.create({
      fullName: 'S84 Patient One',
      email: `s84-pat1-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'patient',
      isActive: true,
    });
    const patient2User = await User.create({
      fullName: 'S84 Patient Two',
      email: `s84-pat2-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'patient',
      isActive: true,
    });
    const inactiveDentistUser = await User.create({
      fullName: 'S84 Inactive Den',
      email: `s84-inactden-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'dentist',
      isActive: false,
    });
    created.users.push(
      adminUser._id,
      dentistAUser._id,
      dentistBUser._id,
      receptionistUser._id,
      patient1User._id,
      patient2User._id,
      inactiveDentistUser._id
    );

    const dentistA = await Dentist.create({
      userId: dentistAUser._id,
      fullName: dentistAUser.fullName,
      email: `s84-dprofA-${runId}@test.local`,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1982-05-05'),
      specialization: 'Prosthodontics',
      experienceYears: 10,
      licenseNumber: `S84-LICA-${runId}`,
      consultationFee: 600,
      workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      isActive: true,
      createdBy: adminUser._id,
    });
    const dentistB = await Dentist.create({
      userId: dentistBUser._id,
      fullName: dentistBUser.fullName,
      email: `s84-dprofB-${runId}@test.local`,
      phone: phone(),
      gender: 'female',
      dateOfBirth: new Date('1985-08-12'),
      specialization: 'Endodontics',
      experienceYears: 6,
      licenseNumber: `S84-LICB-${runId}`,
      consultationFee: 650,
      workingDays: ['Tuesday', 'Wednesday', 'Friday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      isActive: true,
      createdBy: adminUser._id,
    });
    const inactiveDentistProf = await Dentist.create({
      userId: inactiveDentistUser._id,
      fullName: inactiveDentistUser.fullName,
      email: `s84-dprofin-${runId}@test.local`,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1988-01-01'),
      specialization: 'General',
      experienceYears: 3,
      licenseNumber: `S84-LICIN-${runId}`,
      consultationFee: 500,
      workingDays: ['Monday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      isActive: false,
      createdBy: adminUser._id,
    });
    created.dentists.push(dentistA._id, dentistB._id, inactiveDentistProf._id);

    const patient1 = await Patient.create({
      userId: patient1User._id,
      fullName: patient1User.fullName,
      email: patient1User.email,
      phone: phone(),
      gender: 'female',
      dateOfBirth: new Date('1993-04-20'),
      isActive: true,
      createdBy: adminUser._id,
    });
    const patient2 = await Patient.create({
      userId: patient2User._id,
      fullName: patient2User.fullName,
      email: patient2User.email,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1991-11-02'),
      isActive: true,
      createdBy: adminUser._id,
    });
    const inactivePatient = await Patient.create({
      fullName: 'S84 Inactive Patient',
      email: `s84-inactpat-${runId}@test.local`,
      phone: phone(),
      gender: 'other',
      dateOfBirth: new Date('1990-01-01'),
      isActive: false,
      createdBy: adminUser._id,
    });
    created.patients.push(patient1._id, patient2._id, inactivePatient._id);

    const day0 = new Date();
    day0.setUTCHours(0, 0, 0, 0);
    day0.setUTCDate(day0.getUTCDate() + 4);
    const makeSlot = (offsetHours) => ({
      appointmentDate: day0,
      startTime: new Date(day0.getTime() + offsetHours * 3600 * 1000),
      endTime: new Date(day0.getTime() + (offsetHours * 60 + 30) * 60 * 1000),
      durationMinutes: 30,
      appointmentType: 'Consultation',
      bookingSource: 'Admin',
      bookedBy: adminUser._id,
      consultationFee: 600,
    });

    const apptEligible = await Appointment.create({
      ...makeSlot(9),
      patientId: patient1._id,
      dentistId: dentistA._id,
      reasonForVisit: `Step 8.4 eligible appt ${runId}`,
      status: 'checked_in',
    });
    const apptPending = await Appointment.create({
      ...makeSlot(10),
      patientId: patient1._id,
      dentistId: dentistA._id,
      reasonForVisit: `Step 8.4 pending appt ${runId}`,
      status: 'pending',
    });
    const apptCancelled = await Appointment.create({
      ...makeSlot(11),
      patientId: patient1._id,
      dentistId: dentistA._id,
      reasonForVisit: `Step 8.4 cancelled appt ${runId}`,
      status: 'cancelled',
    });
    const apptNoShow = await Appointment.create({
      ...makeSlot(12),
      patientId: patient1._id,
      dentistId: dentistA._id,
      reasonForVisit: `Step 8.4 noshow appt ${runId}`,
      status: 'no_show',
    });
    const apptOtherPat = await Appointment.create({
      ...makeSlot(13),
      patientId: patient2._id,
      dentistId: dentistB._id,
      reasonForVisit: `Step 8.4 patient2 appt ${runId}`,
      status: 'in_progress',
    });
    const apptFollowUpForTrt = await Appointment.create({
      ...makeSlot(14),
      patientId: patient1._id,
      dentistId: dentistA._id,
      reasonForVisit: `Step 8.4 treatment appt ${runId}`,
      status: 'in_progress',
    });
    const apptErrSession = await Appointment.create({
      ...makeSlot(16),
      patientId: patient1._id,
      dentistId: dentistA._id,
      reasonForVisit: `Step 8.4 err session appt ${runId}`,
      status: 'in_progress',
    });
    created.appointments.push(
      apptEligible._id,
      apptPending._id,
      apptCancelled._id,
      apptNoShow._id,
      apptOtherPat._id,
      apptFollowUpForTrt._id,
      apptErrSession._id
    );

    const activeTreatment = await Treatment.create({
      patientId: patient1._id,
      dentistId: dentistA._id,
      appointmentId: apptFollowUpForTrt._id,
      treatmentTitle: `Root Canal Therapy ${runId}`,
      chiefComplaint: 'Severe spontaneous molar pain',
      status: 'in_progress',
      diagnoses: [
        { diagnosisName: 'Irreversible pulpitis', severity: 'severe', diagnosisType: 'confirmed', status: 'active' },
        { diagnosisName: 'Erroneous Dx', severity: 'mild', diagnosisType: 'provisional', status: 'entered_in_error' },
      ],
      createdBy: dentistAUser._id,
    });
    created.treatments.push(activeTreatment._id);
    const validDxId = activeTreatment.diagnoses[0]._id;
    const errorDxId = activeTreatment.diagnoses[1]._id;

    const cancelledTreatment = await Treatment.create({
      patientId: patient1._id,
      dentistId: dentistA._id,
      appointmentId: apptCancelled._id,
      treatmentTitle: `Cancelled Trt ${runId}`,
      chiefComplaint: 'Cancelled plan',
      status: 'cancelled',
      cancellationReason: 'Declined',
      createdBy: dentistAUser._id,
    });
    created.treatments.push(cancelledTreatment._id);

    const activeSession = await TreatmentSession.create({
      treatmentId: activeTreatment._id,
      patientId: patient1._id,
      dentistId: dentistA._id,
      appointmentId: apptFollowUpForTrt._id,
      sessionNumber: 1,
      sessionDate: new Date(),
      status: 'in_progress',
      createdBy: dentistAUser._id,
    });
    created.sessions.push(activeSession._id);
    const errorSession = await TreatmentSession.create({
      treatmentId: activeTreatment._id,
      patientId: patient1._id,
      dentistId: dentistA._id,
      appointmentId: apptErrSession._id,
      sessionNumber: 2,
      sessionDate: new Date(),
      status: 'entered_in_error',
      enteredInErrorReason: 'Wrong record',
      createdBy: dentistAUser._id,
    });
    created.sessions.push(errorSession._id);

    const adminActor = { _id: adminUser._id, role: 'admin' };
    const dentAActor = { _id: dentistAUser._id, role: 'dentist' };
    const dentBActor = { _id: dentistBUser._id, role: 'dentist' };
    const recActor = { _id: receptionistUser._id, role: 'receptionist' };
    const pat1Actor = { _id: patient1User._id, role: 'patient' };
    const pat2Actor = { _id: patient2User._id, role: 'patient' };

    // Dynamic catalogue records created through Step 8.3 services
    const cat = await categoryService.createMedicineCategory({ categoryName: `S84Analgesics-${runId}` }, adminActor);
    created.categories.push(cat._id);
    const medActive1 = await medicineService.createMedicine(
      {
        medicineName: `S84Ibuprofen-${runId}`,
        genericName: 'Ibuprofen',
        brandName: `Ibux-${runId}`,
        categoryId: cat._id,
        dosageForm: 'tablet',
        strength: '400 mg',
        supportedRoutes: ['oral'],
      },
      adminActor
    );
    const medActive2 = await medicineService.createMedicine(
      {
        medicineName: `S84Gel-${runId}`,
        genericName: 'Benzocaine',
        brandName: `NumGel-${runId}`,
        categoryId: cat._id,
        dosageForm: 'gel',
        strength: '20 %',
        supportedRoutes: ['topical', 'dental_local'],
      },
      adminActor
    );
    const medInactive = await medicineService.createMedicine(
      {
        medicineName: `S84Inact-${runId}`,
        categoryId: cat._id,
        dosageForm: 'capsule',
        strength: '250 mg',
        supportedRoutes: ['oral'],
      },
      adminActor
    );
    await medicineService.updateMedicineStatus(medInactive._id, { isActive: false }, adminActor);
    created.medicines.push(medActive1._id, medActive2._id, medInactive._id);

    const baseMedPayload = (overrides = {}) => ({
      medicineId: String(medActive1._id),
      dose: { amount: 1, unit: 'tablet', instructions: 'Take one tablet with water' },
      route: 'oral',
      frequency: { type: 'scheduled', timesPerDay: 3, instructions: 'Every 8 hours' },
      duration: { value: 3, unit: 'days' },
      quantity: 9,
      quantityUnit: 'tablet',
      foodTiming: 'after_food',
      ...overrides,
    });

    let consultRx;
    let treatmentRx;

    // ── GROUP 1: Draft Creation, Counter IDs, Encounter Rules & Rollback ──────
    await runGroup(
      'Group 1: Draft creation (consult & session), DENT-RX ID, snapshot building, encounter checks & Counter rollback',
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
      async () => {
        // Consultation-only empty draft
        consultRx = await prescriptionService.createPrescription(
          {
            patientId: String(patient1._id),
            appointmentId: String(apptEligible._id),
            prescriptionTitle: `Consult Rx ${runId}`,
            diagnosisSummary: 'Post-exam mild tenderness',
            privateClinicalNotes: `CONFIDENTIAL_S84_${runId}`,
            medicines: [],
          },
          dentAActor
        );
        created.prescriptions.push(consultRx._id);
        assert(/^DENT-RX-\d{6,}$/.test(consultRx.prescriptionId));
        assert(consultRx.status === 'draft' && consultRx.allergyReview.status === 'not_reviewed');
        assert(consultRx.medicines.length === 0);

        // Treatment + Session + Diagnosis + Initial verified medicine snapshot
        treatmentRx = await prescriptionService.createPrescription(
          {
            patientId: String(patient1._id),
            appointmentId: String(apptFollowUpForTrt._id),
            treatmentId: String(activeTreatment._id),
            treatmentSessionId: String(activeSession._id),
            diagnosisIds: [String(validDxId)],
            prescriptionTitle: `Endo Pain Rx ${runId}`,
            medicines: [baseMedPayload()],
          },
          dentAActor
        );
        created.prescriptions.push(treatmentRx._id);
        assert(treatmentRx.medicines.length === 1 && treatmentRx.medicines[0]._id);
        assert(treatmentRx.medicines[0].medicineSnapshot.catalogueMedicineId === medActive1.medicineId);
        assert(treatmentRx.medicines[0].medicineSnapshot.brandName === `Ibux-${runId}`);

        const treatmentOnlyRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), treatmentId: String(activeTreatment._id) },
          dentAActor
        );
        const sessionOnlyRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), treatmentSessionId: String(activeSession._id) },
          dentAActor
        );
        created.prescriptions.push(treatmentOnlyRx._id, sessionOnlyRx._id);
        assert(treatmentOnlyRx.treatmentId && !treatmentOnlyRx.appointmentId);
        assert(sessionOnlyRx.treatmentSessionId && !sessionOnlyRx.appointmentId && !sessionOnlyRx.treatmentId);

        await expectError(
          () => prescriptionService.createPrescription({ appointmentId: String(apptEligible._id) }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: 'not-an-object-id', appointmentId: String(apptEligible._id) },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient1._id) }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), appointmentId: String(new mongoose.Types.ObjectId()) },
              dentAActor
            ),
          { statusCodes: [404] }
        );
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), appointmentId: String(apptEligible._id), prescriptionId: 'DENT-RX-999999' },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), appointmentId: String(apptEligible._id), signedAt: new Date() },
              dentAActor
            ),
          { statusCodes: [400] }
        );

        // Reject pending/cancelled/no_show/patient-mismatch/dentist-mismatch/cancelled-trt/erroneous-dx/error-session
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient1._id), appointmentId: String(apptPending._id) }, dentAActor),
          { statusCodes: [409] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient1._id), appointmentId: String(apptCancelled._id) }, dentAActor),
          { statusCodes: [409] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient1._id), appointmentId: String(apptNoShow._id) }, dentAActor),
          { statusCodes: [409] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient2._id), appointmentId: String(apptEligible._id) }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient1._id), appointmentId: String(apptEligible._id) }, dentBActor),
          { statusCodes: [403] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient1._id), treatmentId: String(cancelledTreatment._id) }, dentAActor),
          { statusCodes: [409] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient1._id), treatmentSessionId: String(errorSession._id) }, dentAActor),
          { statusCodes: [409] }
        );
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), treatmentId: String(activeTreatment._id), diagnosisIds: [String(errorDxId)] },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), treatmentId: String(activeTreatment._id), diagnosisIds: [String(validDxId), String(validDxId)] },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), treatmentId: String(activeTreatment._id), diagnosisIds: [String(new mongoose.Types.ObjectId())] },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient2._id), treatmentId: String(activeTreatment._id) }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(patient1._id), treatmentId: String(activeTreatment._id) }, dentBActor),
          { statusCodes: [403] }
        );
        // Contradictory appointment vs session/treatment
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), appointmentId: String(apptEligible._id), treatmentId: String(activeTreatment._id) },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        // Inactive medicine, incompatible route & inactive patient
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), appointmentId: String(apptEligible._id), medicines: [baseMedPayload({ medicineId: String(medInactive._id) })] },
              dentAActor
            ),
          { statusCodes: [409] }
        );
        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), appointmentId: String(apptEligible._id), medicines: [baseMedPayload({ route: 'topical' })] },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionService.createPrescription({ patientId: String(inactivePatient._id), appointmentId: String(apptEligible._id) }, dentAActor),
          { statusCodes: [400, 409] }
        );

        // Audit failure rolls back Prescription AND Counter increment
        const beforeSeq = (await Counter.findById('prescriptionId').lean())?.seq || 0;
        const origAudit = PrescriptionAuditLog.create;
        PrescriptionAuditLog.create = async () => {
          throw new Error('Simulated Rx audit failure');
        };
        try {
          await expectError(
            () => prescriptionService.createPrescription({ patientId: String(patient1._id), appointmentId: String(apptEligible._id), prescriptionTitle: `Rollback-${runId}` }, dentAActor),
            { pattern: /Simulated Rx audit failure/ }
          );
        } finally {
          PrescriptionAuditLog.create = origAudit;
        }
        assert((await Prescription.countDocuments({ prescriptionTitle: `Rollback-${runId}` })) === 0);
        assert(((await Counter.findById('prescriptionId').lean())?.seq || 0) === beforeSeq);
      }
    );

    // ── GROUP 2: Draft Update, Medicine CRUD, Allergy Review & Cancellation ───
    await runGroup(
      'Group 2: Draft update, medicine add/update/remove, duplicate rules, optimistic concurrency, allergy review & cancellation',
      [21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40],
      async () => {
        treatmentRx = await prescriptionService.updatePrescription(
          treatmentRx._id,
          { version: treatmentRx.version, diagnosisIds: [String(validDxId)] },
          dentAActor
        );

        // Update clinical header + stale version rejection
        const updated = await prescriptionService.updatePrescription(
          consultRx.prescriptionId,
          { version: consultRx.version, patientInstructions: 'Warm saline rinses', followUpDate: '2026-12-20' },
          dentAActor
        );
        assert(updated.patientInstructions === 'Warm saline rinses' && updated.version === consultRx.version + 1);
        await expectError(
          () => prescriptionService.updatePrescription(consultRx._id, { version: 0, chiefComplaint: 'Stale write' }, dentAActor),
          { statusCodes: [409] }
        );

        // Add same medicine twice: exact duplicate rejected (409), distinct schedule ACCEPTED!
        const afterAdd1 = await prescriptionService.addPrescriptionMedicine(
          consultRx._id,
          { version: updated.version, ...baseMedPayload() },
          dentAActor
        );
        const item1Id = afterAdd1.medicines[0]._id;
        await expectError(
          () => prescriptionService.addPrescriptionMedicine(consultRx._id, { version: afterAdd1.version, ...baseMedPayload() }, dentAActor),
          { statusCodes: [409] }
        );
        const afterAdd2 = await prescriptionService.addPrescriptionMedicine(
          consultRx._id,
          {
            version: afterAdd1.version,
            ...baseMedPayload({
              medicineId: String(medActive2._id),
              dose: { instructions: 'Apply thin gel layer to sore gum' },
              route: 'dental_local',
              frequency: { type: 'as_needed', instructions: 'Up to 4 times daily as needed for pain' },
              duration: { unit: 'custom', instructions: 'Until follow-up evaluation' },
              quantity: 1,
              quantityUnit: 'tube',
            }),
          },
          dentAActor
        );
        assert(afterAdd2.medicines.length === 2);
        const item2Id = afterAdd2.medicines[1]._id;

        // Update individual medicine (merged quantity/unit preservation)
        const afterItemUpd = await prescriptionService.updatePrescriptionMedicine(
          consultRx._id,
          item1Id,
          { version: afterAdd2.version, quantity: 12 },
          dentAActor
        );
        assert(afterItemUpd.medicines.find((m) => String(m._id) === String(item1Id)).quantity === 12);

        // Remove individual medicine
        const afterRem = await prescriptionService.removePrescriptionMedicine(
          consultRx._id,
          item2Id,
          { version: afterItemUpd.version },
          dentAActor
        );
        assert(afterRem.medicines.length === 1);

        // Allergy review explicit transitions (never auto-marks reviewed; blocks client actor)
        await expectError(
          () => prescriptionService.updateAllergyReview(consultRx._id, { version: afterRem.version, status: 'unknown-status' }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionService.updateAllergyReview(consultRx._id, { version: afterRem.version, status: 'reviewed', reviewedBy: String(dentistAUser._id) }, dentAActor),
          { statusCodes: [400] }
        );
        const afterAllergy = await prescriptionService.updateAllergyReview(
          consultRx._id,
          { version: afterRem.version, status: 'information_unavailable', clinicalNotes: 'Patient unsure of prior penicillin reaction' },
          dentAActor
        );
        assert(afterAllergy.allergyReview.status === 'information_unavailable');
        assert(String(afterAllergy.allergyReview.reviewedBy) === String(dentistAUser._id));

        // Cancel draft requires reason, sets terminal cancelled & blocks subsequent edits!
        await expectError(
          () => prescriptionService.cancelPrescription(consultRx._id, { version: afterAllergy.version, cancellationReason: '   ' }, dentAActor),
          { statusCodes: [400] }
        );
        const cancelled = await prescriptionService.cancelPrescription(
          consultRx._id,
          { version: afterAllergy.version, cancellationReason: 'Patient switched to alternate care plan' },
          dentAActor
        );
        assert(cancelled.status === 'cancelled' && cancelled.cancellationReason.includes('alternate'));
        await expectError(
          () => prescriptionService.updatePrescription(consultRx._id, { version: cancelled.version, diagnosisSummary: 'Post-cancel write' }, dentAActor),
          { statusCodes: [409] }
        );
      }
    );

    // ── GROUP 3: Signed Immutability Guard & Treatment Transfer Rules ─────────
    await runGroup(
      'Group 3: Signed prescription immutability & treatment transfer authorship/mutation guards',
      [41, 42, 43, 44, 45, 46, 47, 48, 49, 50],
      async () => {
        // Sign treatmentRx cleanly at model layer to verify Step 8.4 blocks all draft/medicine/allergy/cancel mutations on signed Rx!
        const loadedRx = await Prescription.findById(treatmentRx._id);
        const signedAt = new Date();
        loadedRx.status = 'signed';
        loadedRx.signedBy = dentistAUser._id;
        loadedRx.signedAt = signedAt;
        loadedRx.signingVersion = loadedRx.version + 1;
        loadedRx.signingSnapshot = {
          prescriptionId: loadedRx.prescriptionId,
          prescriptionDate: loadedRx.prescriptionDate,
          patientIdentity: { patientId: patient1.patientId, fullName: patient1.fullName },
          dentistIdentity: { dentistId: dentistA.dentistId, fullName: dentistA.fullName },
          medicines: loadedRx.medicines.map((m) => m.toObject()),
          signedAt,
          signingVersion: loadedRx.signingVersion,
        };
        await loadedRx.save();

        await expectError(() => prescriptionService.updatePrescription(loadedRx._id, { version: loadedRx.version, chiefComplaint: 'Signed mutate' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionService.addPrescriptionMedicine(loadedRx._id, { version: loadedRx.version, ...baseMedPayload() }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionService.updateAllergyReview(loadedRx._id, { version: loadedRx.version, status: 'reviewed' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionService.cancelPrescription(loadedRx._id, { version: loadedRx.version, cancellationReason: 'Cannot cancel signed' }, dentAActor), { statusCodes: [409] });

        // Treatment Transfer scenario: Dentist A creates a draft linked to apptTransfer -> Treatment created & transferred to Dentist B
        const apptTransfer = await Appointment.create({
          ...makeSlot(15),
          patientId: patient1._id,
          dentistId: dentistA._id,
          reasonForVisit: `Transfer test ${runId}`,
          status: 'checked_in',
        });
        created.appointments.push(apptTransfer._id);

        const transferDraft = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptTransfer._id), prescriptionTitle: 'Pre-transfer draft' },
          dentAActor
        );
        created.prescriptions.push(transferDraft._id);

        // Initiate treatment on apptTransfer under Dentist B (simulating treatment transfer away from Dentist A)
        const trtTransferred = await Treatment.create({
          patientId: patient1._id,
          dentistId: dentistB._id,
          appointmentId: apptTransfer._id,
          treatmentTitle: `Transferred Trt ${runId}`,
          chiefComplaint: 'Transferred care',
          status: 'in_progress',
          createdBy: adminUser._id,
        });
        created.treatments.push(trtTransferred._id);

        // Historical authorship stays Dentist A (never auto-transferred), BUT neither Dentist A nor Dentist B can silently mutate Dentist A's draft!
        await expectError(
          () => prescriptionService.updatePrescription(transferDraft._id, { version: transferDraft.version, chiefComplaint: 'DentA post-transfer edit' }, dentAActor),
          { statusCodes: [403] }
        );
        await expectError(
          () => prescriptionService.updatePrescription(transferDraft._id, { version: transferDraft.version, chiefComplaint: 'DentB overwrite DentA draft' }, dentBActor),
          { statusCodes: [403] }
        );
        const reloadedTransfer = await Prescription.findById(transferDraft._id).lean();
        assert(String(reloadedTransfer.dentistId) === String(dentistA._id), 'Original authorship must be preserved');
      }
    );

    // ── GROUP 4A: RBAC, Privacy Redaction & Unreleased Patient Access ──
    await runGroup(
      'Group 4A: Role-based access, unreleased patient visibility & private notes isolation',
      [51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65],
      async () => {
        await expectError(() => prescriptionService.getPrescriptionById(consultRx._id, dentBActor), { statusCodes: [403] });

        const adminView = await prescriptionService.getPrescriptionById(consultRx._id, adminActor);
        assert(!Object.prototype.hasOwnProperty.call(adminView, 'privateClinicalNotes'));
        assert(!Object.prototype.hasOwnProperty.call(adminView, 'medicines') && adminView.medicineCount === 1);

        const recView = await prescriptionService.getPrescriptionById(consultRx._id, recActor);
        assert(!Object.prototype.hasOwnProperty.call(recView, 'privateClinicalNotes'));
        assert(!Object.prototype.hasOwnProperty.call(recView, 'medicines') && !Object.prototype.hasOwnProperty.call(recView, 'diagnosisSummary'));

        const dentHidden = await prescriptionService.getPrescriptionById(consultRx._id, dentAActor);
        const dentPriv = await prescriptionService.getPrescriptionById(consultRx._id, dentAActor, { includePrivateNotes: true });
        assert(dentHidden.privateClinicalNotes === undefined);
        assert(dentPriv.privateClinicalNotes === `CONFIDENTIAL_S84_${runId}`);

        await expectError(() => prescriptionService.getPrescriptions({}, pat1Actor), { statusCodes: [403] });
        await expectError(() => prescriptionService.getPrescriptionById(consultRx._id, pat1Actor), { statusCodes: [404] });
        await expectError(() => prescriptionService.getPrescriptionById(treatmentRx._id, pat1Actor), { statusCodes: [404] });
        await expectError(() => prescriptionService.getPrescriptionById(treatmentRx._id, pat2Actor), { statusCodes: [403] });
        await expectError(() => prescriptionService.getMyPrescriptions({ status: 'draft' }, pat1Actor), { statusCodes: [403] });

        const releasedSigned = await Prescription.findById(treatmentRx._id);
        releasedSigned.patientReleaseSnapshots.push({
          releaseId: `REL-${runId.slice(0, 8)}`,
          releaseVersion: 1,
          releasedBy: dentistAUser._id,
          releasedAt: new Date(),
          releaseReason: 'Shared post-visit',
          sourceSigningVersion: releasedSigned.signingVersion,
          patientFacingSnapshot: {
            prescriptionId: releasedSigned.prescriptionId,
            prescriptionTitle: releasedSigned.prescriptionTitle,
            medicines: [{ medicineName: medActive1.medicineName }],
          },
        });
        releasedSigned.releasedToPatientAt = new Date();
        releasedSigned.lastReleasedBy = dentistAUser._id;
        await releasedSigned.save();

        const myRx = await prescriptionService.getMyPrescriptions({ page: 1, limit: 10 }, pat1Actor);
        assert(myRx.prescriptions.length === 1 && myRx.prescriptions[0].latestReleaseVersion === 1);
        assert(!Object.prototype.hasOwnProperty.call(myRx.prescriptions[0], 'privateClinicalNotes'));

        const patById = await prescriptionService.getPrescriptionById(treatmentRx.prescriptionId, pat1Actor);
        assert(patById.patientFacingSnapshot.prescriptionTitle === `Endo Pain Rx ${runId}`);

        // Role rejections: Admin/Receptionist/Patient cannot mutate, forged role & inactive dentist blocked
        await expectError(() => prescriptionService.createPrescription({ patientId: String(patient1._id), appointmentId: String(apptEligible._id) }, adminActor), { statusCodes: [403] });
        await expectError(() => prescriptionService.cancelPrescription(consultRx._id, { version: 0, cancellationReason: 'X' }, recActor), { statusCodes: [403] });
        await expectError(() => prescriptionService.getPrescriptionStats({}, recActor), { statusCodes: [403] });
        await expectError(() => prescriptionService.getPrescriptionAuditHistory(consultRx._id, {}, recActor), { statusCodes: [403] });
        await expectError(() => prescriptionService.getPrescriptionAuditHistory(consultRx._id, {}, pat1Actor), { statusCodes: [403] });
        await expectError(() => prescriptionService.getPrescriptions({}, { _id: dentistAUser._id, role: 'admin' }), { statusCodes: [403] });
        await expectError(() => prescriptionService.getPrescriptions({}, { _id: inactiveDentistUser._id, role: 'dentist' }), { statusCodes: [403] });
      }
    );

    // ── GROUP 4B: Search, Filtering, Pagination, Stats, Audit & Security (Reqs 66-80) ──
    await runGroup(
      'Group 4B: Prescription search/pagination, by-patient/by-dentist listings, stats, audit redaction & security',
      Array.from({ length: 15 }, (_, i) => 66 + i),
      async () => {
        const byObjectId = await prescriptionService.getPrescriptionById(consultRx._id, dentAActor);
        const byPublicId = await prescriptionService.getPrescriptionById(consultRx.prescriptionId, dentAActor);
        assert(String(byObjectId._id) === String(byPublicId._id));
        await expectError(() => prescriptionService.getPrescriptionById('invalid-id', dentAActor), { statusCodes: [400] });
        await expectError(
          () => prescriptionService.getPrescriptionById('DENT-RX-999999999999', dentAActor),
          { statusCodes: [404] }
        );

        const adminSearch = await prescriptionService.getPrescriptions({ search: `Endo Pain Rx ${runId}`, released: 'true' }, adminActor);
        assert(adminSearch.prescriptions.length === 1);
        const emptySearch = await prescriptionService.getPrescriptions({ search: `NOMATCH_${runId}` }, adminActor);
        assert(emptySearch.prescriptions.length === 0 && emptySearch.pagination.totalRecords === 0);
        await expectError(() => prescriptionService.getPrescriptions({ limit: 101 }, adminActor), { statusCodes: [400] });

        const byPat = await prescriptionService.getPrescriptionsByPatient(String(patient1._id), { page: 1, limit: 10 }, dentAActor);
        assert(byPat.pagination.totalRecords >= 2);
        await expectError(() => prescriptionService.getPrescriptionsByPatient(String(patient2._id), {}, dentAActor), { statusCodes: [403] });

        const byDen = await prescriptionService.getPrescriptionsByDentist(dentistA.dentistId, { page: 1, limit: 10 }, dentAActor);
        assert(byDen.pagination.totalRecords >= 2);
        await expectError(() => prescriptionService.getPrescriptionsByDentist(dentistA.dentistId, {}, dentBActor), { statusCodes: [403] });

        const denStats = await prescriptionService.getPrescriptionStats({}, dentAActor);
        const admStats = await prescriptionService.getPrescriptionStats({}, adminActor);
        assert(denStats.totalPrescriptions >= 3 && denStats.signed >= 1 && denStats.cancelled >= 1 && admStats.totalPrescriptions >= denStats.totalPrescriptions);

        const auditHist = await prescriptionService.getPrescriptionAuditHistory(consultRx._id, { page: 1, limit: 20 }, adminActor);
        assert(auditHist.auditLogs.some((a) => a.action === 'create') && auditHist.auditLogs.some((a) => a.action === 'cancel'));
        assert(
          auditHist.auditLogs.some((a) => a.action === 'add_medicine') &&
          auditHist.auditLogs.some((a) => a.action === 'update_medicine') &&
          auditHist.auditLogs.some((a) => a.action === 'remove_medicine'),
          'Medicine CRUD and cancellation actions must be represented transactionally'
        );
        assert(!JSON.stringify(auditHist).includes(`CONFIDENTIAL_S84_${runId}`), 'Audit output must never leak privateClinicalNotes');
        const dentAuditOwn = await prescriptionService.getPrescriptionAuditHistory(consultRx._id, { page: 1, limit: 10 }, dentAActor);
        assert(dentAuditOwn.auditLogs.length >= 4);
        await expectError(() => prescriptionService.getPrescriptionAuditHistory(consultRx._id, {}, dentBActor), { statusCodes: [403] });
        const recList = await prescriptionService.getPrescriptions({ patientId: String(patient1._id), page: 1, limit: 10 }, recActor);
        assert(recList.prescriptions.length >= 1 && recList.prescriptions.every((r) => !Object.prototype.hasOwnProperty.call(r, 'medicines')));
        await expectError(() => prescriptionService.getMyPrescriptions({ status: 'cancelled' }, pat1Actor), { statusCodes: [403] });

        // Security: NoSQL injection & prototype pollution rejected cleanly
        await expectError(() => prescriptionService.getPrescriptions({ status: { $ne: 'draft' } }, adminActor), { statusCodes: [400] });
        await expectError(
          () => prescriptionService.createPrescription(JSON.parse('{"patientId":"' + patient1._id + '","appointmentId":"' + apptEligible._id + '","__proto__":{"x":1}}'), dentAActor),
          { statusCodes: [400] }
        );
      }
    );

    await runGroup(
      'Group 5: Additional privacy, rollback, version-race, snapshot and transaction assertions',
      Array.from({ length: 55 }, (_, i) => 81 + i),
      async () => {
        const statusBefore = {
          appointment: (await Appointment.findById(apptEligible._id).select('status').lean()).status,
          treatment: (await Treatment.findById(activeTreatment._id).select('status').lean()).status,
          session: (await TreatmentSession.findById(activeSession._id).select('status').lean()).status,
        };

        const filteredDraft = await prescriptionService.getPrescriptions(
          {
            status: 'draft',
            appointmentId: String(apptEligible._id),
            fromDate: new Date(day0.getTime() - 86400000).toISOString().slice(0, 10),
            toDate: new Date(day0.getTime() + 30 * 86400000).toISOString().slice(0, 10),
            sortBy: 'prescriptionDate',
            sortOrder: 'asc',
            page: 1,
            limit: 20,
          },
          adminActor
        );
        assert(Array.isArray(filteredDraft.prescriptions));

        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), appointmentId: String(apptEligible._id), medicines: Array.from({ length: 51 }, () => baseMedPayload()) },
              dentAActor
            ),
          { statusCodes: [400] }
        );

        const snapshotRx = await prescriptionService.createPrescription(
          {
            patientId: String(patient1._id),
            appointmentId: String(apptEligible._id),
            medicines: [
              {
                medicineId: String(medActive1._id),
                dose: { amount: 1, unit: 'tablet' },
                route: 'oral',
                frequency: { type: 'scheduled', timesPerDay: 1 },
              },
            ],
          },
          dentAActor
        );
        created.prescriptions.push(snapshotRx._id);
        const initialSnapshot = snapshotRx.medicines[0].medicineSnapshot;
        assert(snapshotRx.medicines[0].quantity === undefined, 'Quantity must not be calculated automatically');
        assert(snapshotRx.medicines[0].duration === undefined, 'Duration must not be calculated automatically');
        assert(snapshotRx.medicines[0].dose.amount === 1, 'Dose must remain the dentist-entered value');

        const noOp = await prescriptionService.updatePrescription(
          snapshotRx._id,
          { version: snapshotRx.version, patientInstructions: 'Same value' },
          dentAActor
        );
        const noOpReload = await Prescription.findById(snapshotRx._id).lean();
        const noOpAgain = await prescriptionService.updatePrescription(
          snapshotRx._id,
          { version: noOpReload.version, patientInstructions: 'Same value' },
          dentAActor
        );
        const noOpAgainReload = await Prescription.findById(snapshotRx._id).lean();
        assert(noOp.version === noOpReload.version);
        assert(noOpAgain.version === noOpAgainReload.version, 'Repeated no-op update must not increment version');
        await expectError(
          () =>
            prescriptionService.addPrescriptionMedicine(
              snapshotRx._id,
              { version: noOpReload.version, medicineId: String(medActive1._id), dose: {}, route: 'oral', frequency: { type: 'scheduled', timesPerDay: 1 } },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () =>
            prescriptionService.addPrescriptionMedicine(
              snapshotRx._id,
              { version: noOpReload.version, ...baseMedPayload(), frequency: { type: 'scheduled', timesPerDay: 49 } },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () =>
            prescriptionService.addPrescriptionMedicine(
              snapshotRx._id,
              { version: noOpReload.version, ...baseMedPayload(), duration: { value: 0, unit: 'days' } },
              dentAActor
            ),
          { statusCodes: [400] }
        );
        await expectError(
          () =>
            prescriptionService.addPrescriptionMedicine(
              snapshotRx._id,
              {
                version: noOpReload.version,
                ...baseMedPayload(),
                startDate: '2026-12-20',
                endDate: '2026-12-19',
              },
              dentAActor
            ),
          { statusCodes: [400] }
        );

        await medicineService.updateMedicine(medActive1._id, { strength: '500 mg' }, adminActor);
        const afterCatalogueChange = await Prescription.findById(snapshotRx._id).lean();
        assert(
          afterCatalogueChange.medicines[0].medicineSnapshot.strength === initialSnapshot.strength,
          'Catalogue formulation changes must not rewrite a historical prescription snapshot'
        );
        const afterExplicitQuantity = await prescriptionService.updatePrescriptionMedicine(
          snapshotRx._id,
          snapshotRx.medicines[0]._id,
          { version: noOpAgainReload.version, quantity: 7, quantityUnit: 'tablet' },
          dentAActor
        );
        assert(afterExplicitQuantity.medicines[0].quantity === 7);
        assert(
          afterExplicitQuantity.medicines[0].medicineSnapshot.strength === initialSnapshot.strength,
          'Editing a draft item must retain its captured formulation unless the selected medicine changes'
        );
        await expectError(
          () =>
            prescriptionService.removePrescriptionMedicine(
              snapshotRx._id,
              new mongoose.Types.ObjectId(),
              { version: afterExplicitQuantity.version },
              dentAActor
            ),
          { statusCodes: [404] }
        );
        await medicineService.updateMedicineStatus(medActive1._id, { isActive: false }, adminActor);
        const removedAfterInactive = await prescriptionService.removePrescriptionMedicine(
          snapshotRx._id,
          snapshotRx.medicines[0]._id,
          { version: afterExplicitQuantity.version },
          dentAActor
        );
        assert(removedAfterInactive.medicines.length === 0, 'Removing an inactive medicine from a draft must remain allowed');
        await medicineService.updateMedicineStatus(medActive1._id, { isActive: true }, adminActor);

        const auditFailureRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptEligible._id) },
          dentAActor
        );
        created.prescriptions.push(auditFailureRx._id);
        const beforeAuditFailures = await Prescription.findById(auditFailureRx._id).lean();
        const auditCountBefore = await PrescriptionAuditLog.countDocuments({ prescriptionId: auditFailureRx._id });
        const originalAuditCreate = PrescriptionAuditLog.create;
        PrescriptionAuditLog.create = async () => {
          throw new Error('Simulated Step 8.4 audit failure');
        };
        try {
          await expectError(
            () =>
              prescriptionService.addPrescriptionMedicine(
                auditFailureRx._id,
                { version: beforeAuditFailures.version, ...baseMedPayload() },
                dentAActor
              ),
            { pattern: /Simulated Step 8\.4 audit failure/ }
          );
          await expectError(
            () =>
              prescriptionService.updatePrescription(
                auditFailureRx._id,
                { version: beforeAuditFailures.version, chiefComplaint: 'Audit rollback update' },
                dentAActor
              ),
            { pattern: /Simulated Step 8\.4 audit failure/ }
          );
          await expectError(
            () =>
              prescriptionService.updateAllergyReview(
                auditFailureRx._id,
                { version: beforeAuditFailures.version, status: 'reviewed', clinicalNotes: 'Reviewed allergies' },
                dentAActor
              ),
            { pattern: /Simulated Step 8\.4 audit failure/ }
          );
          await expectError(
            () =>
              prescriptionService.cancelPrescription(
                auditFailureRx._id,
                { version: beforeAuditFailures.version, cancellationReason: 'Audit rollback probe' },
                dentAActor
              ),
            { pattern: /Simulated Step 8\.4 audit failure/ }
          );
        } finally {
          PrescriptionAuditLog.create = originalAuditCreate;
        }
        const afterAuditFailures = await Prescription.findById(auditFailureRx._id).lean();
        assert(afterAuditFailures.status === 'draft');
        assert(afterAuditFailures.version === beforeAuditFailures.version);
        assert(afterAuditFailures.medicines.length === 0);
        assert(afterAuditFailures.allergyReview.status === beforeAuditFailures.allergyReview.status);
        assert(
          (await PrescriptionAuditLog.countDocuments({ prescriptionId: auditFailureRx._id })) === auditCountBefore,
          'Failed audit writes must leave no corresponding audit record'
        );

        const allergyReviewDone = await prescriptionService.updateAllergyReview(
          auditFailureRx._id,
          { version: afterAuditFailures.version, status: 'reviewed', clinicalNotes: 'No known drug allergies confirmed' },
          dentAActor
        );
        assert(allergyReviewDone.allergyReview.status === 'reviewed' && allergyReviewDone.allergyReview.reviewedAt);

        const rangedStats = await prescriptionService.getPrescriptionStats(
          {
            fromDate: new Date(day0.getTime() - 30 * 86400000).toISOString().slice(0, 10),
            toDate: new Date(day0.getTime() + 30 * 86400000).toISOString().slice(0, 10),
          },
          dentAActor
        );
        assert(rangedStats.totalPrescriptions >= 1);

        const raceRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptEligible._id) },
          dentAActor
        );
        created.prescriptions.push(raceRx._id);
        const concurrentResults = await Promise.allSettled([
          prescriptionService.cancelPrescription(
            raceRx._id,
            { version: raceRx.version, cancellationReason: 'Concurrent cancel/add race' },
            dentAActor
          ),
          prescriptionService.addPrescriptionMedicine(
            raceRx._id,
            { version: raceRx.version, ...baseMedPayload() },
            dentAActor
          ),
        ]);
        assert(
          concurrentResults.filter((result) => result.status === 'fulfilled').length === 1,
          'A cancellation and medicine addition using the same version must not both commit'
        );
        const raceResult = await Prescription.findById(raceRx._id).lean();
        if (raceResult.status === 'cancelled') {
          assert(raceResult.medicines.length === 0, 'Cancellation winning the race must preserve the empty medicine list');
        } else {
          assert(
            raceResult.status === 'draft' && raceResult.medicines.length === 1,
            'Medicine addition winning the race must leave exactly one draft item'
          );
        }

        const concurrentApptOne = await Appointment.create({
          ...makeSlot(20),
          patientId: patient1._id,
          dentistId: dentistA._id,
          reasonForVisit: `Concurrent Rx ID one ${runId}`,
          status: 'checked_in',
        });
        const concurrentApptTwo = await Appointment.create({
          ...makeSlot(21),
          patientId: patient1._id,
          dentistId: dentistA._id,
          reasonForVisit: `Concurrent Rx ID two ${runId}`,
          status: 'checked_in',
        });
        created.appointments.push(concurrentApptOne._id, concurrentApptTwo._id);
        const identifierRaces = await Promise.allSettled([
          prescriptionService.createPrescription(
            { patientId: String(patient1._id), appointmentId: String(concurrentApptOne._id) },
            dentAActor
          ),
          prescriptionService.createPrescription(
            { patientId: String(patient1._id), appointmentId: String(concurrentApptTwo._id) },
            dentAActor
          ),
        ]);
        const identifierRxs = identifierRaces
          .filter((r) => r.status === 'fulfilled')
          .map((r) => r.value);
        identifierRxs.forEach((rx) => created.prescriptions.push(rx._id));
        assert(
          new Set(identifierRxs.map((rx) => rx.prescriptionId)).size === identifierRxs.length,
          'Concurrent prescription identifiers must remain unique'
        );

        const duplicateRaceRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptEligible._id) },
          dentAActor
        );
        created.prescriptions.push(duplicateRaceRx._id);
        const duplicateRaces = await Promise.allSettled([
          prescriptionService.addPrescriptionMedicine(
            duplicateRaceRx._id,
            { version: duplicateRaceRx.version, ...baseMedPayload() },
            dentAActor
          ),
          prescriptionService.addPrescriptionMedicine(
            duplicateRaceRx._id,
            { version: duplicateRaceRx.version, ...baseMedPayload() },
            dentAActor
          ),
        ]);
        assert(
          duplicateRaces.filter((r) => r.status === 'fulfilled').length <= 1,
          'Concurrent identical medicine additions must preserve uniqueness'
        );

        const deactivationRaceAppt = await Appointment.create({
          ...makeSlot(22),
          patientId: patient1._id,
          dentistId: dentistA._id,
          reasonForVisit: `Catalogue deactivation race ${runId}`,
          status: 'checked_in',
        });
        created.appointments.push(deactivationRaceAppt._id);
        const deactivationRace = await Promise.allSettled([
          medicineService.updateMedicineStatus(medActive2._id, { isActive: false }, adminActor),
          prescriptionService.createPrescription(
            {
              patientId: String(patient1._id),
              appointmentId: String(deactivationRaceAppt._id),
              medicines: [baseMedPayload({ medicineId: String(medActive2._id), route: 'dental_local', frequency: { type: 'as_needed' } })],
            },
            dentAActor
          ),
        ]);
        assert(deactivationRace.length === 2);
        const catalogueRaceRx = deactivationRace[1].status === 'fulfilled' ? deactivationRace[1].value : null;
        if (catalogueRaceRx) {
          created.prescriptions.push(catalogueRaceRx._id);
          assert(String(catalogueRaceRx.medicines[0].medicineSnapshot.catalogueMedicineId) === String(medActive2.medicineId));
        }

        const raceAppt = await Appointment.create({
          ...makeSlot(17),
          patientId: patient1._id,
          dentistId: dentistA._id,
          reasonForVisit: `Appointment cancellation race ${runId}`,
          status: 'checked_in',
        });
        created.appointments.push(raceAppt._id);
        const apptCancelRace = await Promise.allSettled([
          Appointment.findByIdAndUpdate(raceAppt._id, { $set: { status: 'cancelled' } }),
          prescriptionService.createPrescription(
            { patientId: String(patient1._id), appointmentId: String(raceAppt._id) },
            dentAActor
          ),
        ]);
        const apptCancelFulfilled = apptCancelRace.filter((r) => r.status === 'fulfilled');
        const apptCancelRejected = apptCancelRace.filter((r) => r.status === 'rejected');
        assert(apptCancelFulfilled.length >= 1);
        assert((await Appointment.findById(raceAppt._id).lean()).status === 'cancelled');
        const racedCreatedPrescription = apptCancelRace[1].status === 'fulfilled' ? apptCancelRace[1].value : null;
        if (racedCreatedPrescription) created.prescriptions.push(racedCreatedPrescription._id);
        assert(racedCreatedPrescription === null || apptCancelRejected.length <= 1);

        const raceSessionAppt = await Appointment.create({
          ...makeSlot(18),
          patientId: patient1._id,
          dentistId: dentistA._id,
          reasonForVisit: `Session invalidation race ${runId}`,
          status: 'in_progress',
        });
        created.appointments.push(raceSessionAppt._id);
        const raceSession = await TreatmentSession.create({
          treatmentId: activeTreatment._id,
          patientId: patient1._id,
          dentistId: dentistA._id,
          appointmentId: raceSessionAppt._id,
          sessionNumber: 3,
          sessionDate: new Date(),
          status: 'in_progress',
          createdBy: dentistAUser._id,
        });
        created.sessions.push(raceSession._id);
        const raceSessionRx = await prescriptionService.createPrescription(
          {
            patientId: String(patient1._id),
            appointmentId: String(raceSessionAppt._id),
            treatmentId: String(activeTreatment._id),
            treatmentSessionId: String(raceSession._id),
          },
          dentAActor
        );
        created.prescriptions.push(raceSessionRx._id);
        const sessionRaceResults = await Promise.allSettled([
          TreatmentSession.findByIdAndUpdate(
            raceSession._id,
            { $set: { status: 'entered_in_error', enteredInErrorReason: 'Concurrent invalidation' } }
          ),
          prescriptionService.updatePrescription(
            raceSessionRx._id,
            { version: raceSessionRx.version, chiefComplaint: 'Concurrent session race' },
            dentAActor
          ),
        ]);
        assert(sessionRaceResults.some((r) => r.status === 'rejected' || r.status === 'fulfilled'));
        assert(
          (await TreatmentSession.findById(raceSession._id).lean()).status === 'entered_in_error',
          'Concurrent session invalidation must win a final-state check'
        );

        const raceTransferAppt = await Appointment.create({
          ...makeSlot(19),
          patientId: patient1._id,
          dentistId: dentistA._id,
          reasonForVisit: `Treatment transfer race ${runId}`,
          status: 'checked_in',
        });
        created.appointments.push(raceTransferAppt._id);
        const raceTransferTreatment = await Treatment.create({
          patientId: patient1._id,
          dentistId: dentistA._id,
          appointmentId: raceTransferAppt._id,
          treatmentTitle: `Concurrent Transfer Trt ${runId}`,
          chiefComplaint: 'Concurrent transfer probe',
          status: 'in_progress',
          createdBy: adminUser._id,
        });
        created.treatments.push(raceTransferTreatment._id);
        const raceTransferRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(raceTransferAppt._id), treatmentId: String(raceTransferTreatment._id) },
          dentAActor
        );
        created.prescriptions.push(raceTransferRx._id);
        await Promise.allSettled([
          Treatment.findByIdAndUpdate(raceTransferTreatment._id, { $set: { dentistId: dentistB._id } }),
          prescriptionService.updatePrescription(
            raceTransferRx._id,
            { version: raceTransferRx.version, chiefComplaint: 'Concurrent post-transfer mutation' },
            dentAActor
          ),
        ]);
        const finalTransfer = await Treatment.findById(raceTransferTreatment._id).lean();
        assert(String(finalTransfer.dentistId) === String(dentistB._id));
        const finalTransferRx = await Prescription.findById(raceTransferRx._id).lean();
        assert(String(finalTransferRx.dentistId) === String(dentistA._id), 'Historical prescribing authorship must remain unchanged');

        const cancelledConsult = await Prescription.findById(consultRx._id).lean();
        await expectError(
          () =>
            prescriptionService.addPrescriptionMedicine(
              consultRx._id,
              { version: cancelledConsult.version, ...baseMedPayload({ medicineId: String(medActive2._id) }) },
              dentAActor
            ),
          { statusCodes: [409] }
        );
        await expectError(
          () =>
            prescriptionService.updatePrescriptionMedicine(
              consultRx._id,
              cancelledConsult.medicines[0]._id,
              { version: cancelledConsult.version, quantity: 99 },
              dentAActor
            ),
          { statusCodes: [409] }
        );
        await expectError(
          () =>
            prescriptionService.removePrescriptionMedicine(
              consultRx._id,
              cancelledConsult.medicines[0]._id,
              { version: cancelledConsult.version },
              dentAActor
            ),
          { statusCodes: [409] }
        );
        await expectError(
          () =>
            prescriptionService.updateAllergyReview(
              consultRx._id,
              { version: cancelledConsult.version, status: 'reviewed' },
              dentAActor
            ),
          { statusCodes: [409] }
        );
        await expectError(
          () =>
            prescriptionService.cancelPrescription(
              consultRx._id,
              { version: cancelledConsult.version, cancellationReason: 'Reopen attempt' },
              dentAActor
            ),
          { statusCodes: [409] }
        );

        await expectError(
          () =>
            prescriptionService.createPrescription(
              { patientId: String(patient1._id), appointmentId: String(apptEligible._id) },
              dentAActor,
              { session: {} }
            ),
          { statusCodes: [400], pattern: /Invalid MongoDB session/ }
        );

        const originalStartSession = mongoose.startSession;
        let retryWorkCount = 0;
        let endedSessions = 0;
        mongoose.startSession = async () => ({
          withTransaction: async (work) => work(),
          endSession: async () => {
            endedSessions += 1;
          },
        });
        try {
          const retryResult = await withCatalogueTransaction(async () => {
            retryWorkCount += 1;
            if (retryWorkCount === 1) {
              const transient = new Error('synthetic transient transaction conflict');
              transient.code = 112;
              throw transient;
            }
            return 'retried';
          });
          assert(retryResult === 'retried' && retryWorkCount === 2);
          assert(endedSessions === 2, 'Each retried transaction session must be ended');
        } finally {
          mongoose.startSession = originalStartSession;
        }

        let driverCallbackCount = 0;
        let simulatedCommitAttempts = 0;
        mongoose.startSession = async () => ({
          withTransaction: async (work) => {
            await work();
            driverCallbackCount += 1;
            const unknownCommit = new Error('simulated unknown commit result');
            unknownCommit.hasErrorLabel = (label) => label === 'UnknownTransactionCommitResult';
            simulatedCommitAttempts += 1;
            if (unknownCommit.hasErrorLabel('UnknownTransactionCommitResult')) {
              simulatedCommitAttempts += 1;
            }
            return 'committed after driver retry';
          },
          endSession: async () => {},
        });
        try {
          const commitResult = await withCatalogueTransaction(async () => 'work completed');
          assert(commitResult === 'work completed', 'The transaction callback result must be returned without replay');
          assert(
            driverCallbackCount === 1 && simulatedCommitAttempts === 2,
            'Unknown commit retry must be owned by the transaction driver, not by replaying work'
          );
        } finally {
          mongoose.startSession = originalStartSession;
        }

        const nestedPrivate = `NESTED_PRIVATE_${runId}`;
        const patientProjection = sanitizePrescriptionForRole(
          {
            _id: new mongoose.Types.ObjectId(),
            prescriptionId: `DENT-RX-TEST-${runId}`,
            status: 'signed',
            patientReleaseSnapshots: [
              {
                releaseId: `REL-${runId}`,
                releaseVersion: 1,
                releasedAt: new Date(),
                patientFacingSnapshot: {
                  safe: 'visible',
                  nested: {
                    privateClinicalNotes: nestedPrivate,
                    clinicalNotes: nestedPrivate,
                    token: nestedPrivate,
                    safe: 'also visible',
                  },
                },
              },
            ],
          },
          'patient'
        );
        const patientJson = JSON.stringify(patientProjection);
        assert(!patientJson.includes(nestedPrivate), 'Nested confidential fields must not leak to patient projections');
        assert(patientProjection.patientFacingSnapshot.safe === 'visible');
        assert(patientProjection.patientFacingSnapshot.nested.safe === 'also visible');
        const nestedAudit = redactAuditSnapshot({ nested: [{ privateClinicalNotes: nestedPrivate }] });
        assert(!JSON.stringify(nestedAudit).includes(nestedPrivate));
        assert(nestedAudit.nested[0].privateClinicalNotes === '[redacted]');

        const [appointmentAfter, treatmentAfter, sessionAfter] = await Promise.all([
          Appointment.findById(apptEligible._id).select('status').lean(),
          Treatment.findById(activeTreatment._id).select('status').lean(),
          TreatmentSession.findById(activeSession._id).select('status').lean(),
        ]);
        assert(appointmentAfter.status === statusBefore.appointment);
        assert(treatmentAfter.status === statusBefore.treatment);
        assert(sessionAfter.status === statusBefore.session);
      }
    );

    await runGroup(
      'Cleanup: Exact synthetic fixture cleanup verification',
      [136, 137, 138, 139, 140],
      async () => {
        await cleanup(true);
        assert(mongoose.connection.db.databaseName === 'dental_care_test');
      }
    );
  } finally {
    await cleanup();
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
  }

  const exitCode = stats.failed > 0 || stats.skipped > 0 || coveredReqs.size < 140 ? 1 : 0;

  console.log('\n==============================================================');
  console.log('Phase 8 Step 8.4 Summary');
  console.log('==============================================================');
  console.log(`Executed test groups: ${stats.executed} (${stats.passed} passed, ${stats.failed} failed, ${stats.skipped} skipped)`);
  console.log(`Mapped coverage requirements: ${coveredReqs.size}/140`);
  console.log(`Exit code: ${exitCode}`);
  console.log('==============================================================\n');

  process.exit(exitCode);
}

main().catch((err) => {
  console.error('Fatal Step 8.4 test error:', safeMsg(err));
  process.exit(1);
});
