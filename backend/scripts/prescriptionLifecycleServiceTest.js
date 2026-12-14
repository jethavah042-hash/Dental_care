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
const prescriptionLifecycleService = require('../services/prescriptionLifecycleService');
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

const manifest = createFixtureManifest('step85', runId, created);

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
  assert(remaining.every((c) => c === 0), `Remaining synthetic Step 8.5 fixtures: ${JSON.stringify(remaining)}`);
  manifest.remove();
}

async function main() {
  console.log('\n=== Dental Care Phase 8 Step 8.5 – Prescription Signing, Amendments, Replacement & Release Verification ===');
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

    const initialCounterSeq = (await Counter.findById('prescriptionId').lean())?.seq || 0;

    // Seed isolated users & clinical entities
    const adminUser = await User.create({ fullName: 'S85 Admin', email: `s85-adm-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'admin', isActive: true });
    const dentistAUser = await User.create({ fullName: 'S85 Dentist A', email: `s85-denA-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const dentistBUser = await User.create({ fullName: 'S85 Dentist B', email: `s85-denB-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const dentistCUser = await User.create({ fullName: 'S85 Dentist C', email: `s85-denC-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const receptionistUser = await User.create({ fullName: 'S85 Receptionist', email: `s85-rec-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'receptionist', isActive: true });
    const patient1User = await User.create({ fullName: 'S85 Patient One', email: `s85-pat1-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'patient', isActive: true });
    const patient2User = await User.create({ fullName: 'S85 Patient Two', email: `s85-pat2-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'patient', isActive: true });
    const inactiveDentistUser = await User.create({ fullName: 'S85 Inactive Den', email: `s85-inactden-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: false });
    created.users.push(
      adminUser._id,
      dentistAUser._id,
      dentistBUser._id,
      dentistCUser._id,
      receptionistUser._id,
      patient1User._id,
      patient2User._id,
      inactiveDentistUser._id
    );

    const makeDen = (user, licSuffix, isActive = true) => ({
      userId: user._id,
      fullName: user.fullName,
      email: `s85-prof-${licSuffix}-${runId}@test.local`,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1984-03-10'),
      specialization: 'Endodontics',
      experienceYears: 9,
      licenseNumber: `S85-LIC-${licSuffix}-${runId}`,
      consultationFee: 600,
      workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      isActive,
      createdBy: adminUser._id,
    });

    const dentistA = await Dentist.create(makeDen(dentistAUser, 'A', true));
    const dentistB = await Dentist.create(makeDen(dentistBUser, 'B', true));
    const dentistC = await Dentist.create(makeDen(dentistCUser, 'C', true));
    const inactiveDentist = await Dentist.create(makeDen(inactiveDentistUser, 'INACT', false));
    created.dentists.push(dentistA._id, dentistB._id, dentistC._id, inactiveDentist._id);

    const patient1 = await Patient.create({ userId: patient1User._id, fullName: patient1User.fullName, email: patient1User.email, phone: phone(), gender: 'female', dateOfBirth: new Date('1994-06-15'), isActive: true, createdBy: adminUser._id });
    const patient2 = await Patient.create({ userId: patient2User._id, fullName: patient2User.fullName, email: patient2User.email, phone: phone(), gender: 'male', dateOfBirth: new Date('1991-09-20'), isActive: true, createdBy: adminUser._id });
    created.patients.push(patient1._id, patient2._id);

    const day0 = new Date();
    day0.setUTCHours(0, 0, 0, 0);
    day0.setUTCDate(day0.getUTCDate() + 5);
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

    const apptA = await Appointment.create({ ...makeSlot(9), patientId: patient1._id, dentistId: dentistA._id, reasonForVisit: `S85 Appt A ${runId}`, status: 'checked_in' });
    const apptB = await Appointment.create({ ...makeSlot(10), patientId: patient1._id, dentistId: dentistA._id, reasonForVisit: `S85 Appt B ${runId}`, status: 'in_progress' });
    const apptTransfer = await Appointment.create({ ...makeSlot(11), patientId: patient1._id, dentistId: dentistA._id, reasonForVisit: `S85 Transfer ${runId}`, status: 'in_progress' });
    const apptPat2 = await Appointment.create({ ...makeSlot(12), patientId: patient2._id, dentistId: dentistB._id, reasonForVisit: `S85 Pat2 ${runId}`, status: 'checked_in' });
    created.appointments.push(apptA._id, apptB._id, apptTransfer._id, apptPat2._id);

    const trtMain = await Treatment.create({
      patientId: patient1._id,
      dentistId: dentistA._id,
      appointmentId: apptB._id,
      treatmentTitle: `S85 Root Canal ${runId}`,
      chiefComplaint: 'Apical periodontitis',
      status: 'in_progress',
      diagnoses: [{ diagnosisName: 'Symptomatic apical periodontitis', severity: 'severe', diagnosisType: 'confirmed', status: 'active' }],
      createdBy: dentistAUser._id,
    });
    const trtTransfer = await Treatment.create({
      patientId: patient1._id,
      dentistId: dentistA._id,
      appointmentId: apptTransfer._id,
      treatmentTitle: `S85 Transferable Trt ${runId}`,
      chiefComplaint: 'Post-op care',
      status: 'in_progress',
      createdBy: adminUser._id,
    });
    created.treatments.push(trtMain._id, trtTransfer._id);

    const sesMain = await TreatmentSession.create({
      treatmentId: trtMain._id,
      patientId: patient1._id,
      dentistId: dentistA._id,
      appointmentId: apptB._id,
      sessionNumber: 1,
      sessionDate: new Date(),
      status: 'in_progress',
      createdBy: dentistAUser._id,
    });
    created.sessions.push(sesMain._id);

    const adminActor = { _id: adminUser._id, role: 'admin' };
    const dentAActor = { _id: dentistAUser._id, role: 'dentist' };
    const dentBActor = { _id: dentistBUser._id, role: 'dentist' };
    const dentCActor = { _id: dentistCUser._id, role: 'dentist' };
    const recActor = { _id: receptionistUser._id, role: 'receptionist' };
    const pat1Actor = { _id: patient1User._id, role: 'patient' };
    const pat2Actor = { _id: patient2User._id, role: 'patient' };

    const catMain = await categoryService.createMedicineCategory({ categoryName: `S85Cat-${runId}` }, adminActor);
    const catToDisable = await categoryService.createMedicineCategory({ categoryName: `S85DisCat-${runId}` }, adminActor);
    created.categories.push(catMain._id, catToDisable._id);

    const medAmox = await medicineService.createMedicine(
      {
        medicineName: `S85Amoxicillin-${runId}`,
        genericName: 'Amoxicillin',
        brandName: `Amox-${runId}`,
        manufacturer: 'DentPharm',
        categoryId: catMain._id,
        dosageForm: 'capsule',
        strength: '500 mg',
        composition: [{ ingredientName: 'Amoxicillin trihydrate', strengthDescription: '500 mg' }],
        supportedRoutes: ['oral'],
      },
      adminActor
    );
    const medDrift = await medicineService.createMedicine(
      {
        medicineName: `S85Ketorol-${runId}`,
        genericName: 'Ketorolac',
        brandName: `Keto-${runId}`,
        categoryId: catMain._id,
        dosageForm: 'tablet',
        strength: '10 mg',
        supportedRoutes: ['oral'],
      },
      adminActor
    );
    const medCatDeact = await medicineService.createMedicine(
      {
        medicineName: `S85DeactCatMed-${runId}`,
        genericName: 'Metronidazole',
        categoryId: catToDisable._id,
        dosageForm: 'tablet',
        strength: '400 mg',
        supportedRoutes: ['oral'],
      },
      adminActor
    );
    created.medicines.push(medAmox._id, medDrift._id, medCatDeact._id);

    const medPayload = (med = medAmox, overrides = {}) => ({
      medicineId: String(med._id),
      dose: { amount: 1, unit: 'capsule', instructions: 'Swallow whole with water' },
      route: 'oral',
      frequency: { type: 'scheduled', timesPerDay: 3, instructions: 'Every 8 hours' },
      duration: { value: 5, unit: 'days' },
      quantity: 15,
      quantityUnit: 'capsule',
      foodTiming: 'after_food',
      ...overrides,
    });

    const clinicalSecret = `PRIVATE_NOTE_S85_${runId}`;
    const allergySecret = `ALLERGY_CLINICAL_S85_${runId}`;

    let primarySignedRx;
    let secondarySignedRx;

    // ── GROUP A (1..20): Signing Preconditions, Formulation Drift & Snapshot Generation ──
    await runGroup(
      'Group A: Draft signing readiness, allergy policy, formulation drift detection & immutable signingSnapshot',
      Array.from({ length: 20 }, (_, i) => 1 + i),
      async () => {
        const emptyDraft = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptA._id), prescriptionTitle: `Empty ${runId}` },
          dentAActor
        );
        created.prescriptions.push(emptyDraft._id);
        await expectError(
          () => prescriptionLifecycleService.signPrescription(emptyDraft._id, { version: emptyDraft.version }, dentAActor),
          { statusCodes: [409] }
        );

        let unreviewedRx = await prescriptionService.createPrescription(
          {
            patientId: String(patient1._id),
            appointmentId: String(apptB._id),
            treatmentId: String(trtMain._id),
            treatmentSessionId: String(sesMain._id),
            diagnosisIds: [String(trtMain.diagnoses[0]._id)],
            prescriptionTitle: `Primary Endo Rx ${runId}`,
            diagnosisSummary: 'Acute apical abscess managed via RCT',
            patientInstructions: 'Complete entire antibiotic course',
            dietaryInstructions: 'Soft diet for 48 hours',
            precautionInstructions: 'Avoid chewing on right molar',
            followUpDate: '2026-12-28',
            followUpInstructions: 'Return if swelling increases',
            privateClinicalNotes: clinicalSecret,
            medicines: [medPayload(medAmox)],
          },
          dentAActor
        );
        created.prescriptions.push(unreviewedRx._id);

        // Both not_reviewed AND information_unavailable must BLOCK signing
        await expectError(
          () => prescriptionLifecycleService.signPrescription(unreviewedRx._id, { version: unreviewedRx.version }, dentAActor),
          { statusCodes: [409] }
        );
        unreviewedRx = await prescriptionService.updateAllergyReview(
          unreviewedRx._id,
          { version: unreviewedRx.version, status: 'information_unavailable', clinicalNotes: allergySecret },
          dentAActor
        );
        await expectError(
          () => prescriptionLifecycleService.signPrescription(unreviewedRx._id, { version: unreviewedRx.version }, dentAActor),
          { statusCodes: [409] }
        );

        await expectError(
          () => prescriptionLifecycleService.signPrescription(unreviewedRx._id, { version: unreviewedRx.version, confirmClinicalReview: false }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionLifecycleService.signPrescription(unreviewedRx._id, { version: unreviewedRx.version, status: 'signed' }, dentAActor),
          { statusCodes: [400] }
        );

        // Mark allergy reviewed -> now eligible to sign
        unreviewedRx = await prescriptionService.updateAllergyReview(
          unreviewedRx._id,
          { version: unreviewedRx.version, status: 'reviewed', clinicalNotes: allergySecret },
          dentAActor
        );

        primarySignedRx = await prescriptionLifecycleService.signPrescription(
          unreviewedRx._id,
          { version: unreviewedRx.version, confirmClinicalReview: true },
          dentAActor
        );
        assert(primarySignedRx.status === 'signed');
        assert(String(primarySignedRx.signedBy) === String(dentistAUser._id) && primarySignedRx.signedAt);
        assert(primarySignedRx.signingVersion === unreviewedRx.version + 1);
        assert(primarySignedRx.version === primarySignedRx.signingVersion);
        assert(primarySignedRx.signingSnapshot.prescriptionId === primarySignedRx.prescriptionId);
        assert(primarySignedRx.signingSnapshot.patientIdentity.patientId === patient1.patientId);
        assert(primarySignedRx.signingSnapshot.dentistIdentity.licenseNumber === dentistA.licenseNumber);
        assert(primarySignedRx.signingSnapshot.medicines.length === 1);
        assert(!JSON.stringify(primarySignedRx.signingSnapshot).includes(clinicalSecret));
        assert(!JSON.stringify(primarySignedRx.signingSnapshot).includes(allergySecret));

        // Cannot re-sign already signed Rx or cancelled Rx
        await expectError(
          () => prescriptionLifecycleService.signPrescription(primarySignedRx._id, { version: primarySignedRx.version }, dentAActor),
          { statusCodes: [409] }
        );
        const cancelledDraft = await prescriptionService.cancelPrescription(
          emptyDraft._id,
          { version: emptyDraft.version, cancellationReason: 'Abandoned empty draft' },
          dentAActor
        );
        await expectError(
          () => prescriptionLifecycleService.signPrescription(cancelledDraft._id, { version: cancelledDraft.version }, dentAActor),
          { statusCodes: [409] }
        );

        // Formulation drift & deactivated category checks before signing
        let driftRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptA._id), medicines: [medPayload(medDrift, { dose: { amount: 1, unit: 'tablet' }, quantity: 6, quantityUnit: 'tablet' })] },
          dentAActor
        );
        created.prescriptions.push(driftRx._id);
        driftRx = await prescriptionService.updateAllergyReview(driftRx._id, { version: driftRx.version, status: 'reviewed' }, dentAActor);
        await medicineService.updateMedicine(medDrift._id, { strength: '20 mg' }, adminActor);
        await expectError(
          () => prescriptionLifecycleService.signPrescription(driftRx._id, { version: driftRx.version }, dentAActor),
          { statusCodes: [409], pattern: /formulation changed/i }
        );

        let disCatRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptA._id), medicines: [medPayload(medCatDeact, { dose: { amount: 1, unit: 'tablet' }, quantity: 9, quantityUnit: 'tablet' })] },
          dentAActor
        );
        created.prescriptions.push(disCatRx._id);
        disCatRx = await prescriptionService.updateAllergyReview(disCatRx._id, { version: disCatRx.version, status: 'reviewed' }, dentAActor);
        await medicineService.updateMedicineStatus(medCatDeact._id, { isActive: false }, adminActor);
        await expectError(
          () => prescriptionLifecycleService.signPrescription(disCatRx._id, { version: disCatRx.version }, dentAActor),
          { statusCodes: [409] }
        );

        // Encounter cancellation before signing blocks signPrescription
        const apptToCancel = await Appointment.create({ ...makeSlot(14), patientId: patient1._id, dentistId: dentistA._id, reasonForVisit: `Cancel pre-sign ${runId}`, status: 'checked_in' });
        created.appointments.push(apptToCancel._id);
        let cancelEncRx = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptToCancel._id), medicines: [medPayload(medAmox)] },
          dentAActor
        );
        created.prescriptions.push(cancelEncRx._id);
        cancelEncRx = await prescriptionService.updateAllergyReview(cancelEncRx._id, { version: cancelEncRx.version, status: 'reviewed' }, dentAActor);
        await Appointment.findByIdAndUpdate(apptToCancel._id, { $set: { status: 'cancelled' } });
        await expectError(
          () => prescriptionLifecycleService.signPrescription(cancelEncRx._id, { version: cancelEncRx.version }, dentAActor),
          { statusCodes: [409] }
        );

        // Inactive patient blocks signing
        let inactPatDraft = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptA._id), medicines: [medPayload(medAmox)] },
          dentAActor
        );
        created.prescriptions.push(inactPatDraft._id);
        inactPatDraft = await prescriptionService.updateAllergyReview(inactPatDraft._id, { version: inactPatDraft.version, status: 'reviewed' }, dentAActor);
        await Patient.findByIdAndUpdate(patient1._id, { $set: { isActive: false } });
        try {
          await expectError(
            () => prescriptionLifecycleService.signPrescription(inactPatDraft._id, { version: inactPatDraft.version }, dentAActor),
            { statusCodes: [400, 409] }
          );
        } finally {
          await Patient.findByIdAndUpdate(patient1._id, { $set: { isActive: true } });
        }
      }
    );

    // ── GROUP B (21..40): Post-Signing Immutability, Signing Rollback & Concurrency Races ──
    await runGroup(
      'Group B: Signed snapshot immutability, post-sign mutation guards, audit rollback & concurrent races',
      Array.from({ length: 20 }, (_, i) => 21 + i),
      async () => {
        // Post-sign catalogue strength update must NOT alter signingSnapshot
        await medicineService.updateMedicine(medAmox._id, { strength: '500 mg (scored)' }, adminActor);
        const reloadedPrimary = await Prescription.findById(primarySignedRx._id).lean();
        assert(reloadedPrimary.signingSnapshot.medicines[0].medicineSnapshot.strength === '500 mg');

        // Step 8.4 mutations must all reject signed prescription
        await expectError(() => prescriptionService.updatePrescription(primarySignedRx._id, { version: primarySignedRx.version, diagnosisSummary: 'Tamper' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionService.addPrescriptionMedicine(primarySignedRx._id, { version: primarySignedRx.version, ...medPayload(medAmox) }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionService.updateAllergyReview(primarySignedRx._id, { version: primarySignedRx.version, status: 'not_reviewed' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionService.cancelPrescription(primarySignedRx._id, { version: primarySignedRx.version, cancellationReason: 'Post-sign cancel' }, dentAActor), { statusCodes: [409] });

        // Audit failure rollback on signPrescription
        let rollbackSignDraft = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptA._id), medicines: [medPayload(medAmox)] },
          dentAActor
        );
        created.prescriptions.push(rollbackSignDraft._id);
        rollbackSignDraft = await prescriptionService.updateAllergyReview(rollbackSignDraft._id, { version: rollbackSignDraft.version, status: 'reviewed' }, dentAActor);

        const signAuditOrig = PrescriptionAuditLog.create;
        PrescriptionAuditLog.create = async () => {
          throw new Error('Simulated Step 8.5 sign audit failure');
        };
        try {
          await expectError(
            () => prescriptionLifecycleService.signPrescription(rollbackSignDraft._id, { version: rollbackSignDraft.version }, dentAActor),
            { pattern: /Simulated Step 8\.5 sign audit failure/ }
          );
        } finally {
          PrescriptionAuditLog.create = signAuditOrig;
        }
        const afterSignRollback = await Prescription.findById(rollbackSignDraft._id).lean();
        assert(afterSignRollback.status === 'draft' && !afterSignRollback.signingSnapshot);
        assert((await PrescriptionAuditLog.countDocuments({ prescriptionId: rollbackSignDraft._id, action: 'sign' })) === 0);

        // Concurrent edit vs sign race on same draft/version
        const raceDraft = await prescriptionService.updatePrescription(
          rollbackSignDraft._id,
          { version: afterSignRollback.version, diagnosisSummary: 'Pre-race diagnosis' },
          dentAActor
        );
        const editVsSign = await Promise.allSettled([
          prescriptionService.updatePrescription(raceDraft._id, { version: raceDraft.version, patientInstructions: 'Edited concurrently' }, dentAActor),
          prescriptionLifecycleService.signPrescription(raceDraft._id, { version: raceDraft.version }, dentAActor),
        ]);
        assert(editVsSign.filter((r) => r.status === 'fulfilled').length === 1);

        // Clean secondary signed Rx for amendment/invalidation tests
        let readyDraft = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptA._id), prescriptionTitle: `Secondary Rx ${runId}`, medicines: [medPayload(medAmox)] },
          dentAActor
        );
        created.prescriptions.push(readyDraft._id);
        readyDraft = await prescriptionService.updateAllergyReview(readyDraft._id, { version: readyDraft.version, status: 'reviewed' }, dentAActor);

        // Concurrent double-sign race
        const doubleSign = await Promise.allSettled([
          prescriptionLifecycleService.signPrescription(readyDraft._id, { version: readyDraft.version }, dentAActor),
          prescriptionLifecycleService.signPrescription(readyDraft._id, { version: readyDraft.version }, dentAActor),
        ]);
        assert(doubleSign.filter((r) => r.status === 'fulfilled').length === 1);
        secondarySignedRx = doubleSign.find((r) => r.status === 'fulfilled').value;
        assert(secondarySignedRx.status === 'signed');

        // Sign stale version check
        await expectError(
          () => prescriptionLifecycleService.signPrescription(secondarySignedRx._id, { version: 0 }, dentAActor),
          { statusCodes: [409] }
        );
      }
    );

    // ── GROUP C (41..60): Append-Only Amendments, Privacy Default & Audit ──
    await runGroup(
      'Group C: Append-only amendments, isPatientFacing privacy flag, validation & audit rollback',
      Array.from({ length: 20 }, (_, i) => 41 + i),
      async () => {
        const snapBeforeAmend = JSON.stringify((await Prescription.findById(primarySignedRx._id).lean()).signingSnapshot);
        const medBeforeAmend = JSON.stringify((await Prescription.findById(primarySignedRx._id).lean()).medicines);

        // Internal-only amendment (default isPatientFacing: false)
        const afterInternalAmend = await prescriptionLifecycleService.addPrescriptionAmendment(
          primarySignedRx._id,
          {
            version: primarySignedRx.version,
            amendmentType: 'clarification',
            reason: 'Internal pharmacy call verification note',
            clarificationText: `INTERNAL_AMEND_${runId}: Confirm renal clearance if extended`,
          },
          dentAActor
        );
        assert(afterInternalAmend.amendments.length === 1);
        assert(/^AMD-/.test(afterInternalAmend.amendments[0].amendmentId));
        assert(afterInternalAmend.amendments[0].isPatientFacing === false);
        assert(afterInternalAmend.amendments[0].originalSigningVersion === primarySignedRx.signingVersion);

        const reloadedAfterAmend = await Prescription.findById(primarySignedRx._id).lean();
        assert(JSON.stringify(reloadedAfterAmend.signingSnapshot) === snapBeforeAmend);
        assert(JSON.stringify(reloadedAfterAmend.medicines) === medBeforeAmend);

        // Validation guards on amendments
        await expectError(
          () => prescriptionLifecycleService.addPrescriptionAmendment(primarySignedRx._id, { version: afterInternalAmend.version, amendmentType: 'invalid_type', reason: 'X', clarificationText: 'Y' }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionLifecycleService.addPrescriptionAmendment(primarySignedRx._id, { version: afterInternalAmend.version, amendmentType: 'replacement_reference', reason: 'Ref', clarificationText: 'Missing ref' }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionLifecycleService.addPrescriptionAmendment(primarySignedRx._id, { version: afterInternalAmend.version, amendmentType: 'replacement_reference', reason: 'Self', clarificationText: 'Self', relatedPrescriptionId: String(primarySignedRx._id) }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionLifecycleService.addPrescriptionAmendment(primarySignedRx._id, { version: afterInternalAmend.version, amendmentType: 'clarification', reason: 'Note', clarificationText: 'Try tamper', medicines: [] }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionLifecycleService.addPrescriptionAmendment(primarySignedRx._id, { version: afterInternalAmend.version, amendmentType: 'clarification', reason: 'Spoof', clarificationText: 'Spoof', authoredBy: String(adminUser._id) }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionLifecycleService.addPrescriptionAmendment(primarySignedRx._id, { version: 0, amendmentType: 'clarification', reason: 'Stale', clarificationText: 'Stale' }, dentAActor),
          { statusCodes: [409] }
        );

        // Audit failure rollback on amendment
        const origAudit = PrescriptionAuditLog.create;
        PrescriptionAuditLog.create = async () => {
          throw new Error('Simulated amendment audit failure');
        };
        try {
          await expectError(
            () => prescriptionLifecycleService.addPrescriptionAmendment(primarySignedRx._id, { version: afterInternalAmend.version, amendmentType: 'administrative_correction', reason: 'Rollback', clarificationText: 'Rollback' }, dentAActor),
            { pattern: /Simulated amendment audit failure/ }
          );
        } finally {
          PrescriptionAuditLog.create = origAudit;
        }
        assert((await Prescription.findById(primarySignedRx._id).lean()).amendments.length === 1);

        primarySignedRx = afterInternalAmend;
      }
    );

    // ── GROUP D (61..80): Replacement Workflow & Atomic Supersession ────────
    await runGroup(
      'Group D: Replacement prescription creation, atomic sign-and-supersede, duplicate prevention & races',
      Array.from({ length: 20 }, (_, i) => 61 + i),
      async () => {
        // Release secondarySignedRx BEFORE superseding so we verify patient supersession notice later
        secondarySignedRx = await prescriptionLifecycleService.releasePrescription(
          secondarySignedRx._id,
          { version: secondarySignedRx.version, releaseReason: 'Initial release before supersession' },
          dentAActor
        );

        let replacementDraft = await prescriptionLifecycleService.createReplacementPrescription(
          secondarySignedRx._id,
          {
            version: secondarySignedRx.version,
            supersessionReason: 'Switching dosage frequency for better tolerance',
            patientInstructions: 'Updated guidance on replacement Rx',
          },
          dentAActor
        );
        created.prescriptions.push(replacementDraft._id);
        assert(replacementDraft.status === 'draft');
        assert(String(replacementDraft.replacesPrescriptionId) === String(secondarySignedRx._id));
        assert(replacementDraft.allergyReview.status === 'not_reviewed', 'Replacement draft must require fresh allergy confirmation');
        // Original MUST stay signed until replacement is signed!
        assert((await Prescription.findById(secondarySignedRx._id).lean()).status === 'signed');

        // Duplicate active replacement draft blocked
        await expectError(
          () => prescriptionLifecycleService.createReplacementPrescription(secondarySignedRx._id, { version: secondarySignedRx.version, supersessionReason: 'Duplicate' }, dentAActor),
          { statusCodes: [409] }
        );

        // Replacement draft CANNOT use plain signPrescription
        replacementDraft = await prescriptionService.updateAllergyReview(replacementDraft._id, { version: replacementDraft.version, status: 'reviewed' }, dentAActor);
        await expectError(
          () => prescriptionLifecycleService.signPrescription(replacementDraft._id, { version: replacementDraft.version }, dentAActor),
          { statusCodes: [409] }
        );

        await expectError(
          () => prescriptionLifecycleService.signReplacementPrescription(replacementDraft._id, { version: replacementDraft.version }, dentAActor),
          { statusCodes: [400], pattern: /originalVersion/i }
        );

        // Audit failure rollback on signReplacementPrescription leaves replacement=draft & original=signed
        const origAudit = PrescriptionAuditLog.create;
        PrescriptionAuditLog.create = async () => {
          throw new Error('Simulated replacement sign audit failure');
        };
        try {
          await expectError(
            () => prescriptionLifecycleService.signReplacementPrescription(
              replacementDraft._id,
              { version: replacementDraft.version, originalVersion: secondarySignedRx.version },
              dentAActor
            ),
            { pattern: /Simulated replacement sign audit failure/ }
          );
        } finally {
          PrescriptionAuditLog.create = origAudit;
        }
        assert((await Prescription.findById(replacementDraft._id).lean()).status === 'draft');
        assert((await Prescription.findById(secondarySignedRx._id).lean()).status === 'signed');

        // Atomic signReplacementPrescription signs new AND supersedes original
        const signedReplacement = await prescriptionLifecycleService.signReplacementPrescription(
          replacementDraft._id,
          { version: replacementDraft.version, originalVersion: secondarySignedRx.version, confirmClinicalReview: true },
          dentAActor
        );
        assert(signedReplacement.status === 'signed');
        assert(signedReplacement.supersededPrescription.status === 'superseded');
        assert(String(signedReplacement.supersededPrescription.supersededByPrescriptionId) === String(signedReplacement._id));

        const origAfterSup = await Prescription.findById(secondarySignedRx._id).lean();
        assert(origAfterSup.status === 'superseded' && String(origAfterSup.supersededByPrescriptionId) === String(signedReplacement._id));

        // Both 'sign' and 'supersede' audit logs committed atomically
        assert((await PrescriptionAuditLog.countDocuments({ prescriptionId: signedReplacement._id, action: 'sign' })) === 1);
        assert((await PrescriptionAuditLog.countDocuments({ prescriptionId: secondarySignedRx._id, action: 'supersede' })) === 1);

        // Superseded original blocks amendment, release, enter_in_error, and further replacement
        await expectError(() => prescriptionLifecycleService.addPrescriptionAmendment(origAfterSup._id, { version: origAfterSup.version, amendmentType: 'clarification', reason: 'X', clarificationText: 'Y' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionLifecycleService.releasePrescription(origAfterSup._id, { version: origAfterSup.version, releaseReason: 'X' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionLifecycleService.markPrescriptionEnteredInError(origAfterSup._id, { version: origAfterSup.version, enteredInErrorReason: 'X' }, dentAActor), { statusCodes: [409] });

        // Patient view of previously released superseded Rx shows supersession notice without supersessionReason
        const patSupView = await prescriptionService.getPrescriptionById(origAfterSup.prescriptionId, pat1Actor);
        assert(patSupView.superseded === true && patSupView.notice.includes('superseded'));
        assert(!JSON.stringify(patSupView).includes('Switching dosage frequency'));

        // Valid replacement_reference amendment pointing to replacement
        const refAmend = await prescriptionLifecycleService.addPrescriptionAmendment(
          primarySignedRx._id,
          {
            version: primarySignedRx.version,
            amendmentType: 'replacement_reference',
            reason: 'Cross-reference newer patient regimen',
            clarificationText: `Patient now has updated prescription ${signedReplacement.prescriptionId}`,
            relatedPrescriptionId: String(signedReplacement._id),
          },
          dentAActor
        );
        primarySignedRx = refAmend;
      }
    );

    // ── GROUP E (81..100): Entered-In-Error Invalidation ────────────────────
    await runGroup(
      'Group E: Entered-in-error invalidation, snapshot preservation, terminal guards & patient invalidation notice',
      Array.from({ length: 20 }, (_, i) => 81 + i),
      async () => {
        let errTargetDraft = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptA._id), prescriptionTitle: `Err Target ${runId}`, medicines: [medPayload(medAmox)] },
          dentAActor
        );
        created.prescriptions.push(errTargetDraft._id);

        // Cannot mark draft entered_in_error
        await expectError(
          () => prescriptionLifecycleService.markPrescriptionEnteredInError(errTargetDraft._id, { version: errTargetDraft.version, enteredInErrorReason: 'Draft error' }, dentAActor),
          { statusCodes: [409] }
        );

        errTargetDraft = await prescriptionService.updateAllergyReview(errTargetDraft._id, { version: errTargetDraft.version, status: 'reviewed' }, dentAActor);
        let errTargetSigned = await prescriptionLifecycleService.signPrescription(errTargetDraft._id, { version: errTargetDraft.version }, dentAActor);
        errTargetSigned = await prescriptionLifecycleService.releasePrescription(
          errTargetSigned._id,
          { version: errTargetSigned.version, releaseReason: 'Released before discovery of wrong charting' },
          dentAActor
        );

        const internalErrReason = `ENTERED_IN_ERROR_INTERNAL_${runId}`;
        await expectError(
          () => prescriptionLifecycleService.markPrescriptionEnteredInError(errTargetSigned._id, { version: errTargetSigned.version, enteredInErrorReason: '   ' }, dentAActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => prescriptionLifecycleService.markPrescriptionEnteredInError(errTargetSigned._id, { version: 0, enteredInErrorReason: internalErrReason }, dentAActor),
          { statusCodes: [409] }
        );

        const invalidated = await prescriptionLifecycleService.markPrescriptionEnteredInError(
          errTargetSigned._id,
          { version: errTargetSigned.version, enteredInErrorReason: internalErrReason },
          dentAActor
        );
        assert(invalidated.status === 'entered_in_error');
        assert(String(invalidated.enteredInErrorBy) === String(dentistAUser._id) && invalidated.enteredInErrorAt);
        assert(invalidated.signingSnapshot.medicines.length === 1, 'Historical signingSnapshot must be preserved');

        // All lifecycle mutations rejected on entered_in_error
        await expectError(() => prescriptionLifecycleService.markPrescriptionEnteredInError(invalidated._id, { version: invalidated.version, enteredInErrorReason: 'Twice' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionLifecycleService.addPrescriptionAmendment(invalidated._id, { version: invalidated.version, amendmentType: 'clarification', reason: 'X', clarificationText: 'Y' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionLifecycleService.createReplacementPrescription(invalidated._id, { version: invalidated.version, supersessionReason: 'Replace invalid' }, dentAActor), { statusCodes: [409] });
        await expectError(() => prescriptionLifecycleService.releasePrescription(invalidated._id, { version: invalidated.version, releaseReason: 'Release invalid' }, dentAActor), { statusCodes: [409] });

        // Owning patient receives clear invalidation notice WITHOUT leaking enteredInErrorReason
        const patErrView = await prescriptionService.getPrescriptionById(invalidated.prescriptionId, pat1Actor);
        assert(patErrView.invalidated === true && patErrView.notice.includes('entered in error'));
        assert(!JSON.stringify(patErrView).includes(internalErrReason));
      }
    );

    // ── GROUP F (101..120): Patient Release Snapshots, Redaction & Repeat-Release Guards ──
    await runGroup(
      'Group F: Patient release snapshots, repeat-release conflict, isPatientFacing amendment re-release & redaction',
      Array.from({ length: 20 }, (_, i) => 101 + i),
      async () => {
        // Unreleased signed primarySignedRx still hidden (404) from owning patient
        await expectError(() => prescriptionService.getPrescriptionById(primarySignedRx._id, pat1Actor), { statusCodes: [404] });

        const release1 = await prescriptionLifecycleService.releasePrescription(
          primarySignedRx._id,
          { version: primarySignedRx.version, releaseReason: 'Post-visit portal release' },
          dentAActor
        );
        assert(release1.patientReleaseSnapshots.length === 1);
        assert(release1.patientReleaseSnapshots[0].releaseVersion === 1);
        assert(release1.patientReleaseSnapshots[0].sourceAmendmentVersion === 0);
        assert(release1.patientReleaseSnapshots[0].patientFacingSnapshot.patientFacingAmendments.length === 0);

        const patView1 = await prescriptionService.getPrescriptionById(primarySignedRx.prescriptionId, pat1Actor);
        assert(patView1.latestReleaseVersion === 1);
        assert(!JSON.stringify(patView1).includes(clinicalSecret));
        assert(!JSON.stringify(patView1).includes(allergySecret));
        assert(!JSON.stringify(patView1).includes(`INTERNAL_AMEND_${runId}`));

        // Repeat release with NO new signingVersion or patient-facing amendment MUST FAIL 409
        await expectError(
          () => prescriptionLifecycleService.releasePrescription(primarySignedRx._id, { version: release1.version, releaseReason: 'Duplicate release' }, dentAActor),
          { statusCodes: [409] }
        );

        // Adding another INTERNAL amendment (isPatientFacing: false) MUST still block repeat release (409)
        const withInternal2 = await prescriptionLifecycleService.addPrescriptionAmendment(
          primarySignedRx._id,
          {
            version: release1.version,
            amendmentType: 'administrative_correction',
            reason: 'Internal insurance code check',
            clarificationText: `INTERNAL_ONLY_2_${runId}`,
            isPatientFacing: false,
          },
          dentAActor
        );
        await expectError(
          () => prescriptionLifecycleService.releasePrescription(primarySignedRx._id, { version: withInternal2.version, releaseReason: 'Still nothing patient-facing' }, dentAActor),
          { statusCodes: [409] }
        );

        // Adding PATIENT-FACING amendment enables release v2!
        const patFacingNote = `PATIENT_FACING_CLARIFICATION_${runId}: Take capsules after breakfast, lunch, and dinner.`;
        const patAmendInternalReason = `INTERNAL_WHY_PAT_AMEND_${runId}`;
        const withPatientFacingAmend = await prescriptionLifecycleService.addPrescriptionAmendment(
          primarySignedRx._id,
          {
            version: withInternal2.version,
            amendmentType: 'clarification',
            reason: patAmendInternalReason,
            clarificationText: 'Patient-facing dosing clarification',
            isPatientFacing: true,
            patientFacingText: patFacingNote,
          },
          dentAActor
        );
        const release2 = await prescriptionLifecycleService.releasePrescription(
          primarySignedRx._id,
          { version: withPatientFacingAmend.version, releaseReason: 'Updated dosing clarification shared with patient' },
          dentAActor
        );
        assert(release2.patientReleaseSnapshots.length === 2);
        assert(release2.patientReleaseSnapshots[1].releaseVersion === 2);
        assert(release2.patientReleaseSnapshots[1].sourceAmendmentVersion === 1);

        const patView2 = await prescriptionService.getPrescriptionById(primarySignedRx.prescriptionId, pat1Actor);
        assert(patView2.latestReleaseVersion === 2);
        assert(patView2.patientFacingSnapshot.patientFacingAmendments.length === 1);
        assert(patView2.patientFacingSnapshot.patientFacingAmendments[0].clarificationText === patFacingNote);
        assert(!JSON.stringify(patView2).includes(patAmendInternalReason));
        assert(!JSON.stringify(patView2).includes(`INTERNAL_ONLY_2_${runId}`));

        primarySignedRx = release2;
      }
    );

    // ── GROUP G (121..140): Role Matrix, Treatment Transfer & Session Boundary ─
    await runGroup(
      'Group G: RBAC enforcement across all 6 operations, treatment transfer lifecycle & external sessions',
      Array.from({ length: 20 }, (_, i) => 121 + i),
      async () => {
        let transferRxDraft = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptTransfer._id), treatmentId: String(trtTransfer._id), medicines: [medPayload(medAmox)] },
          dentAActor
        );
        created.prescriptions.push(transferRxDraft._id);
        transferRxDraft = await prescriptionService.updateAllergyReview(transferRxDraft._id, { version: transferRxDraft.version, status: 'reviewed' }, dentAActor);

        // Sign BEFORE transfer
        let transferSigned = await prescriptionLifecycleService.signPrescription(transferRxDraft._id, { version: transferRxDraft.version }, dentAActor);

        // Pre-transfer draft created before treatment transfer (stays draft for unauthorized sign probes)
        let preTransferDraft = await prescriptionService.createPrescription(
          { patientId: String(patient1._id), appointmentId: String(apptTransfer._id), treatmentId: String(trtTransfer._id), medicines: [medPayload(medAmox)] },
          dentAActor
        );
        created.prescriptions.push(preTransferDraft._id);
        preTransferDraft = await prescriptionService.updateAllergyReview(preTransferDraft._id, { version: preTransferDraft.version, status: 'reviewed' }, dentAActor);

        // Role rejections across lifecycle methods (Admin, Rec, Patient, Forged, Inactive Dentist, Dentist B pre-transfer)
        for (const unauthorizedActor of [adminActor, recActor, pat1Actor, pat2Actor, { _id: dentistAUser._id, role: 'admin' }, { _id: inactiveDentistUser._id, role: 'dentist' }, dentBActor]) {
          await expectError(() => prescriptionLifecycleService.signPrescription(preTransferDraft._id, { version: preTransferDraft.version }, unauthorizedActor), { statusCodes: [403] });
          await expectError(() => prescriptionLifecycleService.addPrescriptionAmendment(transferSigned._id, { version: transferSigned.version, amendmentType: 'clarification', reason: 'Unauth', clarificationText: 'Unauth' }, unauthorizedActor), { statusCodes: [403] });
          await expectError(() => prescriptionLifecycleService.createReplacementPrescription(transferSigned._id, { version: transferSigned.version, supersessionReason: 'Unauth' }, unauthorizedActor), { statusCodes: [403] });
          await expectError(() => prescriptionLifecycleService.markPrescriptionEnteredInError(transferSigned._id, { version: transferSigned.version, enteredInErrorReason: 'Unauth' }, unauthorizedActor), { statusCodes: [403] });
          await expectError(() => prescriptionLifecycleService.releasePrescription(transferSigned._id, { version: transferSigned.version, releaseReason: 'Unauth' }, unauthorizedActor), { statusCodes: [403] });
        }

        // Transfer active Treatment from Dentist A -> Dentist B
        await Treatment.findByIdAndUpdate(trtTransfer._id, { $set: { dentistId: dentistB._id } });

        // Neither displaced Dentist A nor Dentist B may sign Dentist A's pre-transfer draft
        await expectError(() => prescriptionLifecycleService.signPrescription(preTransferDraft._id, { version: preTransferDraft.version }, dentAActor), { statusCodes: [403] });
        await expectError(() => prescriptionLifecycleService.signPrescription(preTransferDraft._id, { version: preTransferDraft.version }, dentBActor), { statusCodes: [403] });

        // Transferred responsible Dentist B CAN release, amend, and create replacement for signed transferred Rx; Dentist C stays 403!
        await expectError(() => prescriptionLifecycleService.releasePrescription(transferSigned._id, { version: transferSigned.version, releaseReason: 'Unrelated C' }, dentCActor), { statusCodes: [403] });
        transferSigned = await prescriptionLifecycleService.releasePrescription(
          transferSigned._id,
          { version: transferSigned.version, releaseReason: 'Released by covering Dentist B after transfer' },
          dentBActor
        );
        assert(String(transferSigned.dentistId) === String(dentistA._id), 'Historical authorship must stay Dentist A');

        const amendedByB = await prescriptionLifecycleService.addPrescriptionAmendment(
          transferSigned._id,
          { version: transferSigned.version, amendmentType: 'clarification', reason: 'Post-transfer note', clarificationText: 'Reviewed by Dentist B', isPatientFacing: true },
          dentBActor
        );
        assert(amendedByB.amendments.length === 1 && String(amendedByB.amendments[0].authoredBy) === String(dentistBUser._id));

        // External active session test (caller-supplied transaction)
        const extSession = await mongoose.startSession();
        let extReplacement;
        try {
          await extSession.withTransaction(async () => {
            extReplacement = await prescriptionLifecycleService.createReplacementPrescription(
              amendedByB._id,
              { version: amendedByB.version, supersessionReason: 'Transfer handoff replacement inside external session' },
              dentBActor,
              { session: extSession }
            );
          });
        } finally {
          await extSession.endSession();
        }
        created.prescriptions.push(extReplacement._id);
        assert(String(extReplacement.dentistId) === String(dentistB._id));
        assert(!extReplacement.appointmentId && String(extReplacement.treatmentId) === String(trtTransfer._id));

        const extReviewed = await prescriptionService.updateAllergyReview(
          extReplacement._id,
          { version: extReplacement.version, status: 'reviewed' },
          dentBActor
        );
        for (const unauthSignRep of [adminActor, recActor, pat1Actor, dentAActor, dentCActor]) {
          await expectError(
            () => prescriptionLifecycleService.signReplacementPrescription(
              extReviewed._id,
              { version: extReviewed.version, originalVersion: amendedByB.version },
              unauthSignRep
            ),
            { statusCodes: [403] }
          );
        }
        const signedExtReplacement = await prescriptionLifecycleService.signReplacementPrescription(
          extReviewed._id,
          { version: extReviewed.version, originalVersion: amendedByB.version, confirmClinicalReview: true },
          dentBActor
        );
        assert(signedExtReplacement.status === 'signed' && signedExtReplacement.supersededPrescription.status === 'superseded');

        await expectError(
          () => prescriptionLifecycleService.signPrescription(preTransferDraft._id, { version: preTransferDraft.version }, dentBActor, { session: extSession }),
          { statusCodes: [400], pattern: /Invalid MongoDB session/i }
        );
      }
    );

    // ── GROUP H (141..155): Security, Model Guards, Exports & Status Preservation ─
    await runGroup(
      'Group H: Security rejections, model direct-update/bulkWrite guards, audit redaction & encounter status preservation',
      Array.from({ length: 15 }, (_, i) => 141 + i),
      async () => {
        // Export parity check
        assert(Object.keys(prescriptionLifecycleService).length === 6);
        assert(Object.keys(prescriptionService).length === 20);

        // Public DENT-RX-* identifier resolution on release & audit lookup
        const auditAll = await prescriptionService.getPrescriptionAuditHistory(primarySignedRx.prescriptionId, { page: 1, limit: 50 }, adminActor);
        assert(auditAll.auditLogs.some((a) => a.action === 'sign'));
        assert(auditAll.auditLogs.some((a) => a.action === 'amend'));
        assert(auditAll.auditLogs.some((a) => a.action === 'release'));
        assert(!JSON.stringify(auditAll).includes(clinicalSecret));
        assert(!JSON.stringify(auditAll).includes(allergySecret));

        // Invalid / non-existent IDs across lifecycle
        await expectError(() => prescriptionLifecycleService.signPrescription('bad-id', { version: 0 }, dentAActor), { statusCodes: [400] });
        await expectError(() => prescriptionLifecycleService.releasePrescription('DENT-RX-999999999999', { version: 0, releaseReason: 'Missing' }, dentAActor), { statusCodes: [404] });

        // Prototype pollution rejection
        await expectError(
          () => prescriptionLifecycleService.releasePrescription(primarySignedRx._id, JSON.parse('{"version":0,"releaseReason":"X","__proto__":{"p":1}}'), dentAActor),
          { statusCodes: [400] }
        );

        // Model bypass guards (findOneAndUpdate & bulkWrite blocked on lifecycle fields)
        await expectError(
          () => Prescription.findOneAndUpdate({ _id: primarySignedRx._id }, { $set: { status: 'draft' } }),
          { pattern: /cannot be mutated via direct query updates/i }
        );
        await expectError(
          () => Prescription.bulkWrite([{ updateOne: { filter: { _id: primarySignedRx._id }, update: { $push: { amendments: { reason: 'Bypass' } } } } }]),
          { pattern: /cannot be mutated via bulkWrite/i }
        );

        // Verify linked clinical workflow statuses remained untouched throughout Step 8.5
        const [apptCheck, trtCheck, sesCheck] = await Promise.all([
          Appointment.findById(apptB._id).select('status').lean(),
          Treatment.findById(trtMain._id).select('status').lean(),
          TreatmentSession.findById(sesMain._id).select('status').lean(),
        ]);
        assert(apptCheck.status === 'in_progress' && trtCheck.status === 'in_progress' && sesCheck.status === 'in_progress');
      }
    );

    // ── CLEANUP (156..160): Exact Residue Removal & Counter Continuity ──────
    await runGroup(
      'Cleanup: Exact synthetic fixture cleanup verification & counter preservation',
      [156, 157, 158, 159, 160],
      async () => {
        await cleanup(true);
        assert(mongoose.connection.db.databaseName === 'dental_care_test');
        const finalCounterSeq = (await Counter.findById('prescriptionId').lean())?.seq || 0;
        assert(finalCounterSeq >= initialCounterSeq, 'Shared Counter sequence must never be reset or decremented');
      }
    );
  } finally {
    await cleanup();
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
  }

  const exitCode = stats.failed > 0 || stats.skipped > 0 || coveredReqs.size < 160 ? 1 : 0;

  console.log('\n==============================================================');
  console.log('Phase 8 Step 8.5 Summary');
  console.log('==============================================================');
  console.log(`Executed test groups: ${stats.executed} (${stats.passed} passed, ${stats.failed} failed, ${stats.skipped} skipped)`);
  console.log(`Mapped coverage requirements: ${coveredReqs.size}/160`);
  console.log(`Exit code: ${exitCode}`);
  console.log('==============================================================\n');

  process.exit(exitCode);
}

main().catch((err) => {
  console.error('Fatal Step 8.5 test error:', safeMsg(err));
  process.exit(1);
});
