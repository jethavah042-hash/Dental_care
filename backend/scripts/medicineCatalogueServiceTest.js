require('dotenv').config();
require('../config/dns');

const crypto = require('crypto');
const mongoose = require('mongoose');

const User = require('../models/User');
const Dentist = require('../models/Dentist');
const Patient = require('../models/Patient');
const Appointment = require('../models/Appointment');
const Counter = require('../models/Counter');
const MedicineCategory = require('../models/MedicineCategory');
const Medicine = require('../models/Medicine');
const Prescription = require('../models/Prescription');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');

const categoryService = require('../services/medicineCategoryService');
const medicineService = require('../services/medicineService');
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
  categories: [],
  medicines: [],
  prescriptions: [],
  auditLogs: [],
};
const manifest = createFixtureManifest('step83', runId, created);

let databaseReady = false;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function markReqs(ids) {
  for (const id of ids) coveredReqs.add(id);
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
    markReqs(reqIds);
    stats.passed += 1;
    console.log(`PASS: ${name} [reqs: ${reqIds.join(',')}]`);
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
      `${label}: expected statusCode in [${statusCodes.join(',')}], got ${caught.statusCode} ('${safeMsg(caught)}')`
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
  for (const item of list) {
    if (!item) continue;
    const hex = String(item);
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

  const catOids = uniqueOids(created.categories);
  const medOids = uniqueOids(created.medicines);
  const rxOids = uniqueOids(created.prescriptions);
  const apptOids = uniqueOids(created.appointments);
  const patOids = uniqueOids(created.patients);
  const denOids = uniqueOids(created.dentists);
  const usrOids = uniqueOids(created.users);
  const extraAuditOids = uniqueOids(created.auditLogs);

  const auditOr = [];
  if (extraAuditOids.length) auditOr.push({ _id: { $in: extraAuditOids } });
  if (catOids.length || medOids.length) auditOr.push({ entityId: { $in: [...catOids, ...medOids] } });
  if (rxOids.length) auditOr.push({ prescriptionId: { $in: rxOids } });
  if (usrOids.length) auditOr.push({ performedBy: { $in: usrOids } });

  // Delete dependent children before parent fixtures
  if (auditOr.length) await PrescriptionAuditLog.collection.deleteMany({ $or: auditOr });
  if (rxOids.length) await Prescription.collection.deleteMany({ _id: { $in: rxOids } });
  if (medOids.length) await Medicine.deleteMany({ _id: { $in: medOids } });
  if (catOids.length) await MedicineCategory.deleteMany({ _id: { $in: catOids } });
  if (apptOids.length) await Appointment.deleteMany({ _id: { $in: apptOids } });
  if (patOids.length) await Patient.deleteMany({ _id: { $in: patOids } });
  if (denOids.length) await Dentist.deleteMany({ _id: { $in: denOids } });
  if (usrOids.length) await User.deleteMany({ _id: { $in: usrOids } });

  const remaining = await Promise.all([
    auditOr.length ? PrescriptionAuditLog.collection.countDocuments({ $or: auditOr }) : 0,
    rxOids.length ? Prescription.countDocuments({ _id: { $in: rxOids } }) : 0,
    medOids.length ? Medicine.countDocuments({ _id: { $in: medOids } }) : 0,
    catOids.length ? MedicineCategory.countDocuments({ _id: { $in: catOids } }) : 0,
    apptOids.length ? Appointment.countDocuments({ _id: { $in: apptOids } }) : 0,
    patOids.length ? Patient.countDocuments({ _id: { $in: patOids } }) : 0,
    denOids.length ? Dentist.countDocuments({ _id: { $in: denOids } }) : 0,
    usrOids.length ? User.countDocuments({ _id: { $in: usrOids } }) : 0,
  ]);
  assert(remaining.every((c) => c === 0), `Remaining synthetic Step 8.3 fixtures detected: ${JSON.stringify(remaining)}`);
  manifest.remove();
}

async function main() {
  console.log('\n=== Dental Care Phase 8 Step 8.3 – Medicine & Category Services Verification ===');
  const testUri = process.env.MONGODB_URI_TEST;
  console.log('MONGODB_URI_TEST available:', Boolean(testUri));
  if (!testUri) throw new Error('MONGODB_URI_TEST environment variable is required.');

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
      await mdl.createCollection().catch(() => {});
      await mdl.syncIndexes();
    }
    databaseReady = true;

    // Seed isolated synthetic Step 8.3 actors & clinical fixtures
    const adminUser = await User.create({
      fullName: 'Step83 Admin',
      email: `s83-adm-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'admin',
      isActive: true,
    });
    created.users.push(adminUser._id);

    const dentistUser = await User.create({
      fullName: 'Step83 Dentist',
      email: `s83-den-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'dentist',
      isActive: true,
    });
    created.users.push(dentistUser._id);

    const inactiveUser = await User.create({
      fullName: 'Step83 Inactive User',
      email: `s83-inact-u-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'dentist',
      isActive: false,
    });
    created.users.push(inactiveUser._id);

    const dentistInactiveProfUser = await User.create({
      fullName: 'Step83 Inactive Profile Den',
      email: `s83-inact-d-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'dentist',
      isActive: true,
    });
    created.users.push(dentistInactiveProfUser._id);

    const receptionistUser = await User.create({
      fullName: 'Step83 Receptionist',
      email: `s83-rec-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'receptionist',
      isActive: true,
    });
    created.users.push(receptionistUser._id);

    const patientUser = await User.create({
      fullName: 'Step83 Patient',
      email: `s83-pat-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'patient',
      isActive: true,
    });
    created.users.push(patientUser._id);

    const dentistProfile = await Dentist.create({
      userId: dentistUser._id,
      fullName: dentistUser.fullName,
      email: `s83-dprof-${runId}@test.local`,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1983-06-10'),
      specialization: 'Endodontics',
      experienceYears: 8,
      licenseNumber: `S83-LIC-${runId}`,
      consultationFee: 700,
      workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      isActive: true,
      createdBy: adminUser._id,
    });
    created.dentists.push(dentistProfile._id);

    const inactiveDentistProfile = await Dentist.create({
      userId: dentistInactiveProfUser._id,
      fullName: dentistInactiveProfUser.fullName,
      email: `s83-dprof-inact-${runId}@test.local`,
      phone: phone(),
      gender: 'female',
      dateOfBirth: new Date('1987-01-15'),
      specialization: 'Periodontics',
      experienceYears: 5,
      licenseNumber: `S83-LIC2-${runId}`,
      consultationFee: 600,
      workingDays: ['Monday', 'Tuesday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      isActive: false,
      createdBy: adminUser._id,
    });
    created.dentists.push(inactiveDentistProfile._id);

    const patient = await Patient.create({
      userId: patientUser._id,
      fullName: patientUser.fullName,
      email: patientUser.email,
      phone: phone(),
      gender: 'female',
      dateOfBirth: new Date('1995-03-14'),
      createdBy: adminUser._id,
    });
    created.patients.push(patient._id);

    const apptDate = new Date();
    apptDate.setUTCHours(0, 0, 0, 0);
    apptDate.setUTCDate(apptDate.getUTCDate() + 3);
    const apptStart = new Date(apptDate.getTime() + 11 * 3600 * 1000);
    const apptEnd = new Date(apptStart.getTime() + 30 * 60 * 1000);
    const appt = await Appointment.create({
      patientId: patient._id,
      dentistId: dentistProfile._id,
      appointmentDate: apptDate,
      startTime: apptStart,
      endTime: apptEnd,
      durationMinutes: 30,
      reasonForVisit: `Step 8.3 clinical fixture ${runId}`,
      appointmentType: 'Consultation',
      status: 'checked_in',
      bookingSource: 'Admin',
      bookedBy: adminUser._id,
      consultationFee: 700,
    });
    created.appointments.push(appt._id);

    const adminActor = { _id: adminUser._id, role: 'admin' };
    const dentistActor = { _id: dentistUser._id, role: 'dentist' };

    let cat1;
    let cat2;
    let med1;
    let med2;
    let medOther;

    // ── GROUP A: Medicine Category Management (Reqs 1-20) ──────────────────────
    await runGroup(
      'Group A: MedicineCategory creation, retrieval, update, status lifecycle, deactivation conflict & stats',
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
      async () => {
        const frozenInput = Object.freeze({
          categoryName: `  Oral  +  Antibiotics  ${runId.slice(0, 6)} `,
          description: 'Antibiotic agents',
          displayOrder: 2,
        });
        cat1 = await categoryService.createMedicineCategory(frozenInput, adminActor);
        created.categories.push(cat1._id);
        assert(/^MED-CAT-\d{6,}$/.test(cat1.categoryId));
        assert(frozenInput.categoryName.startsWith('  Oral'), 'Input must not be mutated');
        assert(cat1.categoryName === `Oral + Antibiotics ${runId.slice(0, 6)}`);
        assert(cat1.slug.startsWith('oral-antibiotics'));

        // Slug collision with distinct punctuation
        cat2 = await categoryService.createMedicineCategory(
          { categoryName: `Oral & Antibiotics ${runId.slice(0, 6)}`, displayOrder: 4 },
          adminActor
        );
        created.categories.push(cat2._id);
        assert(cat2.slug !== cat1.slug, 'Expected collision-disambiguated slug');

        // Reject missing name & duplicate normalized name
        await expectError(() => categoryService.createMedicineCategory({ description: 'No name' }, adminActor), { statusCodes: [400] });
        await expectError(
          () => categoryService.createMedicineCategory({ categoryName: `ORAL + ANTIBIOTICS ${runId.slice(0, 6).toUpperCase()}` }, adminActor),
          { statusCodes: [409] }
        );

        // Retrieval by ObjectId and MED-CAT-*, invalid & missing
        const byOid = await categoryService.getMedicineCategoryById(String(cat1._id), adminActor);
        const byPub = await categoryService.getMedicineCategoryById(cat1.categoryId, dentistActor);
        assert(String(byOid._id) === String(byPub._id));
        await expectError(() => categoryService.getMedicineCategoryById('not-an-id', adminActor), { statusCodes: [400] });
        await expectError(() => categoryService.getMedicineCategoryById(new mongoose.Types.ObjectId().toString(), adminActor), { statusCodes: [404] });

        // Update, empty rejection, immutable categoryId rejection, rename duplicate rejection & no-op check
        await expectError(() => categoryService.updateMedicineCategory(cat1._id, {}, adminActor), { statusCodes: [400] });
        await expectError(() => categoryService.updateMedicineCategory(cat1._id, { categoryId: 'MED-CAT-999999' }, adminActor), { statusCodes: [400] });
        await expectError(() => categoryService.updateMedicineCategory(cat2._id, { categoryName: cat1.categoryName }, adminActor), { statusCodes: [409] });

        const updatedCat2 = await categoryService.updateMedicineCategory(cat2._id, { description: 'Updated cat2 desc', displayOrder: 1 }, adminActor);
        assert(updatedCat2.description === 'Updated cat2 desc' && updatedCat2.displayOrder === 1);
        await categoryService.updateMedicineCategory(cat2._id, { description: 'Updated cat2 desc' }, adminActor); // no-op allowed without error

        // Status deactivation, reactivation & repeated idempotency
        const deactCat2 = await categoryService.updateMedicineCategoryStatus(cat2._id, { isActive: false, deactivationReason: 'Temporary hold' }, adminActor);
        assert(deactCat2.isActive === false);
        await categoryService.updateMedicineCategoryStatus(cat2._id, { isActive: false, deactivationReason: 'Repeat' }, adminActor); // idempotent no-op
        const reactCat2 = await categoryService.updateMedicineCategoryStatus(cat2._id, { isActive: true }, adminActor);
        assert(reactCat2.isActive === true && reactCat2.deactivationReason === undefined);

        // Stats (dynamic + active medicine deactivation conflict tested again in Group B & Group F)
        const catStats = await categoryService.getMedicineCategoryStats(adminActor);
        assert(catStats.totalCategories >= 2 && catStats.activeCategories >= 2);

        // Active dropdown list
        const activeList = await categoryService.getActiveMedicineCategories({ search: runId.slice(0, 6) }, dentistActor);
        assert(activeList.categories.some((c) => String(c._id) === String(cat1._id)));
      }
    );

    // ── GROUP B: Medicine Management & Delimiter Protection (Reqs 21-45) ────────
    await runGroup(
      'Group B: Medicine creation, formulation identity, delimiter guard, partial updates & category reassignment',
      [21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45],
      async () => {
        med1 = await medicineService.createMedicine(
          {
            medicineName: `S83Amox-${runId}`,
            genericName: `Amoxicillin-${runId}`,
            brandName: `BrandX-${runId}`,
            manufacturer: 'DentalPharm',
            categoryId: cat1.categoryId, // resolves public MED-CAT-* too
            dosageForm: 'capsule',
            strength: '500 mg',
            composition: [{ ingredientName: 'Amoxicillin', strengthDescription: '500 mg' }],
            supportedRoutes: ['oral'],
            precautions: 'Monitor for hypersensitivity',
            prescriptionRequired: true,
            isControlledMedicine: false,
          },
          adminActor
        );
        created.medicines.push(med1._id);
        assert(/^MED-\d{6,}$/.test(med1.medicineId));
        assert(String(med1.categoryId) === String(cat1._id));

        // Same name, different strength ACCEPTED (including unit distinction)
        med2 = await medicineService.createMedicine(
          {
            medicineName: `S83Amox-${runId}`,
            genericName: `Amoxicillin-${runId}`,
            brandName: `BrandX-${runId}`,
            manufacturer: 'DentalPharm',
            categoryId: cat1._id,
            dosageForm: 'tablet',
            strength: '250 mg',
            supportedRoutes: ['oral'],
          },
          adminActor
        );
        created.medicines.push(med2._id);

        // Brand variation & 'other' custom form/route
        medOther = await medicineService.createMedicine(
          {
            medicineName: `S83Chlorhex-${runId}`,
            genericName: `Chlorhexidine-${runId}`,
            brandName: `PerioRinse-${runId}`,
            manufacturer: 'OralBio',
            categoryId: cat2._id,
            dosageForm: 'other',
            customDosageFormDescription: 'Subgingival biodegradable chip',
            strength: '2.5 mg',
            supportedRoutes: ['dental_local', 'other'],
            otherRouteDescription: 'Periodontal pocket placement',
            isControlledMedicine: true,
          },
          adminActor
        );
        created.medicines.push(medOther._id);

        // Deactivate cat2 only allowed if no active medicines remain -> conflict 409 on active medOther!
        await expectError(
          () => categoryService.updateMedicineCategoryStatus(cat2._id, { isActive: false, deactivationReason: 'Try while active med exists' }, adminActor),
          { statusCodes: [409], pattern: /active medicines/i }
        );

        // Deactivate catTemp to test inactive category rejection
        const catInactive = await categoryService.createMedicineCategory({ categoryName: `InactiveCat-${runId}` }, adminActor);
        created.categories.push(catInactive._id);
        await categoryService.updateMedicineCategoryStatus(catInactive._id, { isActive: false }, adminActor);

        await expectError(
          () => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: new mongoose.Types.ObjectId().toString(), dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['oral'] }, adminActor),
          { statusCodes: [404] }
        );
        await expectError(
          () => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: catInactive._id, dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['oral'] }, adminActor),
          { statusCodes: [409] }
        );

        // Validation errors: missing fields, invalid form, custom descriptions, duplicate routes, invalid composition, '|' delimiter collision guard
        await expectError(() => medicineService.createMedicine({ categoryId: cat1._id, dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['oral'] }, adminActor), { statusCodes: [400] });
        await expectError(() => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', supportedRoutes: ['oral'] }, adminActor), { statusCodes: [400] });
        await expectError(() => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: cat1._id, dosageForm: 'invalid', strength: '10 mg', supportedRoutes: ['oral'] }, adminActor), { statusCodes: [400] });
        await expectError(() => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: cat1._id, dosageForm: 'other', strength: '10 mg', supportedRoutes: ['oral'] }, adminActor), { statusCodes: [400] });
        await expectError(() => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['iv'] }, adminActor), { statusCodes: [400] });
        await expectError(() => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['oral', 'ORAL'] }, adminActor), { statusCodes: [400] });
        await expectError(() => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['other'] }, adminActor), { statusCodes: [400] });
        await expectError(() => medicineService.createMedicine({ medicineName: `X-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['oral'], composition: [{ badKey: 1 }] }, adminActor), { statusCodes: [400] });

        // Exact normalized duplicate rejected (409) & delimiter '|' rejected (400)
        await expectError(
          () =>
            medicineService.createMedicine(
              {
                medicineName: `  s83amox-${runId.toUpperCase()} `,
                brandName: `brandx-${runId}`,
                manufacturer: 'DENTALPHARM',
                categoryId: cat1._id,
                dosageForm: 'capsule',
                strength: '500   MG',
                supportedRoutes: ['oral'],
              },
              adminActor
            ),
          { statusCodes: [409] }
        );
        await expectError(
          () =>
            medicineService.createMedicine(
              {
                medicineName: `PipeTest-${runId}`,
                brandName: 'Brand|Collision',
                categoryId: cat1._id,
                dosageForm: 'tablet',
                strength: '10 mg',
                supportedRoutes: ['oral'],
              },
              adminActor
            ),
          { statusCodes: [400], pattern: /delimiter/i }
        );

        // Retrieve, partial update, category reassignment & immutable medicineId check
        const gotMed = await medicineService.getMedicineById(med1.medicineId, dentistActor);
        assert(String(gotMed._id) === String(med1._id));
        await expectError(() => medicineService.updateMedicine(med1._id, { dosageForm: 'other' }, adminActor), { statusCodes: [400] });
        await expectError(() => medicineService.updateMedicine(med1._id, { medicineId: 'MED-999999' }, adminActor), { statusCodes: [400] });

        const reassigned = await medicineService.updateMedicine(
          medOther._id,
          { categoryId: cat1._id, precautions: 'Keep dry before placement' },
          adminActor
        );
        assert(String(reassigned.categoryId) === String(cat1._id));
        medOther = reassigned;
        // Now cat2 has zero active medicines and can be deactivated safely!
        const deactCat2Again = await categoryService.updateMedicineCategoryStatus(cat2._id, { isActive: false }, adminActor);
        assert(deactCat2Again.isActive === false);
        await categoryService.updateMedicineCategoryStatus(cat2._id, { isActive: true }, adminActor);
      }
    );

    // ── GROUP C: Lifecycle & Historical Prescription Snapshot Protection (Reqs 46-55) ──
    await runGroup(
      'Group C: Medicine deactivation/reactivation, category-inactive guard & signed Prescription snapshot immutability',
      [46, 47, 48, 49, 50, 51, 52, 53, 54, 55],
      async () => {
        // Resolve verified medicine snapshot inside dentist session & create synthetic signed Prescription
        const resolved = await medicineService.resolveMedicineForPrescription(med1._id, { actor: dentistActor, route: 'oral' });
        const signedAt = new Date();
        const rx = await Prescription.create({
          patientId: patient._id,
          dentistId: dentistProfile._id,
          appointmentId: appt._id,
          createdBy: dentistUser._id,
          medicines: [
            {
              medicineId: resolved.medicine._id,
              medicineSnapshot: resolved.medicineSnapshot,
              dose: { amount: 1, unit: 'capsule' },
              route: 'oral',
              frequency: { type: 'scheduled', timesPerDay: 3 },
              duration: { value: 5, unit: 'days' },
              quantity: 15,
              quantityUnit: 'capsule',
            },
          ],
        });
        created.prescriptions.push(rx._id);

        rx.status = 'signed';
        rx.signedBy = dentistUser._id;
        rx.signedAt = signedAt;
        rx.signingVersion = rx.version + 1;
        rx.signingSnapshot = {
          prescriptionId: rx.prescriptionId,
          prescriptionDate: rx.prescriptionDate,
          patientIdentity: { patientId: patient.patientId, fullName: patient.fullName },
          dentistIdentity: { dentistId: dentistProfile.dentistId, fullName: dentistProfile.fullName },
          medicines: rx.medicines.map((m) => m.toObject()),
          signedAt,
          signingVersion: rx.signingVersion,
        };
        await rx.save();
        // Updating & deactivating med1 MUST preserve historical signed Prescription snapshot!
        const updatedMed1 = await medicineService.updateMedicine(med1.medicineId, { brandName: `UpdatedBrand-${runId}`, precautions: 'Updated catalogue precaution' }, adminActor);
        const deactMed1 = await medicineService.updateMedicineStatus(med1._id, { isActive: false, deactivationReason: 'Discontinued brand' }, adminActor);
        assert(deactMed1.isActive === false);

        // Reactivate under inactive category rejected without auto-reactivating category
        const catOff = await categoryService.createMedicineCategory({ categoryName: `OffCat-${runId}` }, adminActor);
        created.categories.push(catOff._id);
        const medUnderOff = await medicineService.createMedicine(
          { medicineName: `OffMed-${runId}`, categoryId: catOff._id, dosageForm: 'tablet', strength: '100 mg', supportedRoutes: ['oral'] },
          adminActor
        );
        created.medicines.push(medUnderOff._id);
        await medicineService.updateMedicineStatus(medUnderOff._id, { isActive: false }, adminActor);
        await categoryService.updateMedicineCategoryStatus(catOff._id, { isActive: false }, adminActor);

        await expectError(() => medicineService.updateMedicineStatus(medUnderOff._id, { isActive: true }, adminActor), { statusCodes: [409] });
        const offCatReloaded = await categoryService.getMedicineCategoryById(catOff._id, adminActor);
        assert(offCatReloaded.isActive === false, 'Category must never auto-reactivate');

        // Verify dentist cannot view inactive medicine or inactive category
        await expectError(() => medicineService.getMedicineById(med1._id, dentistActor), { statusCodes: [404] });
        const dentistActive = await medicineService.getActiveMedicines({ search: runId }, dentistActor);
        assert(!dentistActive.medicines.some((m) => String(m._id) === String(med1._id)));

        // Reactivate med1 cleanly & verify Prescription snapshot stayed untouched throughout!
        const reactMed1 = await medicineService.updateMedicineStatus(med1._id, { isActive: true }, adminActor);
        assert(reactMed1.isActive === true);

        const rxReloaded = await Prescription.findById(rx._id).lean();
        assert(rxReloaded.medicines[0].medicineSnapshot.brandName === `BrandX-${runId}`, 'Historical snapshot must never mutate');

        // Confirm zero destructive delete methods are exported
        assert(typeof categoryService.deleteMedicineCategory === 'undefined');
        assert(typeof medicineService.deleteMedicine === 'undefined');
      }
    );

    // ── GROUP D: Search, Filters, Pagination, Totals & Statistics (Reqs 56-70) ──
    await runGroup(
      'Group D: Search, regex escaping, filters, pagination totals before/after role filtering & stats',
      [56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70],
      async () => {
        const catSearch = await categoryService.getMedicineCategories({ search: `Oral + Antibiotics ${runId.slice(0, 6)}` }, adminActor);
        assert(catSearch.categories.length === 1); // proves '+' regex metacharacter escaped cleanly!

        // Medicine search across name, generic, brand + regex metacharacter safety
        const byMedName = await medicineService.getMedicines({ search: `S83Amox-${runId}` }, dentistActor);
        assert(byMedName.medicines.length === 2);
        const byGeneric = await medicineService.getMedicines({ search: `Chlorhexidine-${runId}` }, dentistActor);
        assert(byGeneric.medicines.length === 1);
        const byBrand = await medicineService.getMedicines({ search: `UpdatedBrand-${runId}` }, adminActor);
        assert(byBrand.medicines.length === 1);

        // Filters & accurate role-based pagination totals (inactive category hides medicine from Dentist total!)
        const catSub = await categoryService.createMedicineCategory({ categoryName: `SubCat-${runId}` }, adminActor);
        created.categories.push(catSub._id);
        const medSub = await medicineService.createMedicine(
          { medicineName: `SubMed-${runId}`, categoryId: catSub._id, dosageForm: 'gel', strength: '1 %', supportedRoutes: ['topical'] },
          adminActor
        );
        created.medicines.push(medSub._id);
        await medicineService.updateMedicine(medSub._id, { categoryId: catSub._id }, adminActor);
        // Move medSub inactive temporarily OR deactivate catSub via reassign? Let's create a catHidden via direct inactive status:
        const catVis = await categoryService.createMedicineCategory({ categoryName: `VisCat-${runId}` }, adminActor);
        created.categories.push(catVis._id);
        const medVis = await medicineService.createMedicine(
          { medicineName: `FilterTag-${runId} Vis`, categoryId: catVis._id, dosageForm: 'mouthwash', strength: '0.2 %', supportedRoutes: ['rinse'], prescriptionRequired: false, isControlledMedicine: false },
          adminActor
        );
        created.medicines.push(medVis._id);
        const medInact = await medicineService.createMedicine(
          { medicineName: `FilterTag-${runId} Inact`, categoryId: catVis._id, dosageForm: 'mouthwash', strength: '0.1 %', supportedRoutes: ['rinse'], prescriptionRequired: true },
          adminActor
        );
        created.medicines.push(medInact._id);
        await medicineService.updateMedicineStatus(medInact._id, { isActive: false }, adminActor);

        const adminAllTag = await medicineService.getMedicines({ search: `FilterTag-${runId}` }, adminActor);
        const dentistTag = await medicineService.getMedicines({ search: `FilterTag-${runId}` }, dentistActor);
        assert(adminAllTag.pagination.totalRecords === 2 && dentistTag.pagination.totalRecords === 1, 'Pagination totals must reflect role filter in DB');

        const byCatList = await medicineService.getMedicinesByCategory(catVis.categoryId, { dosageForm: 'mouthwash', route: 'rinse', prescriptionRequired: false }, dentistActor);
        assert(byCatList.medicines.length === 1 && String(byCatList.medicines[0]._id) === String(medVis._id));

        const ctrlOnly = await medicineService.getMedicines({ search: runId, isControlledMedicine: true, sortBy: 'medicineId', sortOrder: 'desc' }, adminActor);
        assert(ctrlOnly.medicines.every((m) => m.isControlledMedicine === true));

        // Pagination limit > 100 rejected, empty search returns []
        await expectError(() => medicineService.getMedicines({ limit: 101 }, adminActor), { statusCodes: [400] });
        const empty = await medicineService.getMedicines({ search: `NO_MATCH_${runId}_XYZ` }, dentistActor);
        assert(empty.medicines.length === 0 && empty.pagination.totalRecords === 0);

        // Statistics
        const medStats = await medicineService.getMedicineStats(adminActor);
        assert(medStats.totalMedicines >= 4 && medStats.controlledMedicines >= 1 && Boolean(medStats.classificationNotice));
      }
    );

    // ── GROUP E: Authorization & Security (Reqs 71-85) ─────────────────────────
    await runGroup(
      'Group E: RBAC enforcement, inactive accounts/profiles, forged roles, NoSQL/prototype injection & field leaks',
      [71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85],
      async () => {
        await expectError(() => categoryService.createMedicineCategory({ categoryName: `DentFail-${runId}` }, dentistActor), { statusCodes: [403] });
        await expectError(
          () => medicineService.createMedicine({ medicineName: `DentFail-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', strength: '1 mg', supportedRoutes: ['oral'] }, dentistActor),
          { statusCodes: [403] }
        );
        await expectError(() => medicineService.getMedicines({ isActive: false }, dentistActor), { statusCodes: [403] });
        await expectError(() => categoryService.getMedicineCategories({}, { _id: receptionistUser._id, role: 'receptionist' }), { statusCodes: [403] });
        await expectError(() => medicineService.getActiveMedicines({}, { _id: patientUser._id, role: 'patient' }), { statusCodes: [403] });
        await expectError(() => medicineService.getActiveMedicines({}, { _id: inactiveUser._id, role: 'dentist' }), { statusCodes: [403] });
        await expectError(() => medicineService.getActiveMedicines({}, { _id: dentistInactiveProfUser._id, role: 'dentist' }), { statusCodes: [403] });
        // Forged role: dentist User claiming to be 'admin'
        await expectError(() => categoryService.createMedicineCategory({ categoryName: `Forged-${runId}` }, { _id: dentistUser._id, role: 'admin' }), { statusCodes: [403] });
        // NoSQL operator & prototype pollution & server-controlled fields
        await expectError(() => medicineService.getMedicines({ search: { $ne: '' } }, adminActor), { statusCodes: [400] });
        await expectError(
          () => categoryService.createMedicineCategory(JSON.parse('{"categoryName":"Sec","__proto__":{"x":1}}'), adminActor),
          { statusCodes: [400] }
        );
        await expectError(
          () => medicineService.createMedicine({ medicineName: `Srv-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', strength: '1 mg', supportedRoutes: ['oral'], catalogueGuardVersion: 99 }, adminActor),
          { statusCodes: [400] }
        );
        // Ensure catalogueGuardVersion / normalizedName never leaked in returned DTO
        assert(!Object.prototype.hasOwnProperty.call(med1, 'catalogueGuardVersion'));
        assert(!Object.prototype.hasOwnProperty.call(cat1, 'normalizedName'));
      }
    );

    // ── GROUP F: Audit, Rollback, Concurrent Races & Prescription Helper (Reqs 86-100) ──
    await runGroup(
      'Group F: Atomic audit logs, Counter rollback, concurrent ID/duplicate/category races & resolveMedicineForPrescription',
      [86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99],
      async () => {
        const catAudit = await categoryService.getMedicineCategoryAuditHistory(cat2._id, {}, adminActor);
        assert(catAudit.auditLogs.some((a) => a.action === 'create') && catAudit.auditLogs.some((a) => a.action === 'update'));
        assert(catAudit.auditLogs.some((a) => a.action === 'deactivate') && catAudit.auditLogs.some((a) => a.action === 'activate'));
        assert(catAudit.auditLogs.every((a) => a.entityType === 'MedicineCategory' && !a.prescriptionId));

        const medAudit = await medicineService.getMedicineAuditHistory(med1._id, {}, adminActor);
        assert(medAudit.auditLogs.some((a) => a.action === 'create') && medAudit.auditLogs.some((a) => a.action === 'update'));
        assert(medAudit.auditLogs.some((a) => a.action === 'deactivate') && medAudit.auditLogs.some((a) => a.action === 'activate'));

        // Audit failure rolls back BOTH parent mutation AND Counter increment!
        const origAuditCreate = PrescriptionAuditLog.create;
        const beforeCatSeq = (await Counter.findById('medicineCategoryId').lean())?.seq || 0;
        const beforeMedSeq = (await Counter.findById('medicineId').lean())?.seq || 0;
        PrescriptionAuditLog.create = async () => {
          throw new Error('Simulated audit failure');
        };
        try {
          await expectError(() => categoryService.createMedicineCategory({ categoryName: `RollbackCat-${runId}` }, adminActor), { pattern: /Simulated audit failure/ });
          await expectError(
            () => medicineService.createMedicine({ medicineName: `RollbackMed-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['oral'] }, adminActor),
            { pattern: /Simulated audit failure/ }
          );
        } finally {
          PrescriptionAuditLog.create = origAuditCreate;
        }
        assert((await MedicineCategory.countDocuments({ normalizedName: `rollbackcat-${runId.toLowerCase()}` })) === 0);
        assert((await Medicine.countDocuments({ medicineName: `RollbackMed-${runId}` })) === 0);
        assert(((await Counter.findById('medicineCategoryId').lean())?.seq || 0) === beforeCatSeq, 'Category counter must roll back');
        assert(((await Counter.findById('medicineId').lean())?.seq || 0) === beforeMedSeq, 'Medicine counter must roll back');

        // Concurrent identifier allocation & concurrent duplicate conflict
        const concCats = await Promise.all(
          [1, 2, 3].map((n) => categoryService.createMedicineCategory({ categoryName: `ConcCat-${n}-${runId}` }, adminActor))
        );
        created.categories.push(...concCats.map((c) => c._id));
        assert(new Set(concCats.map((c) => c.categoryId)).size === 3);

        const dupRace = await Promise.allSettled([
          categoryService.createMedicineCategory({ categoryName: `DupRace-${runId}` }, adminActor),
          categoryService.createMedicineCategory({ categoryName: `DUPRACE-${runId}` }, adminActor),
        ]);
        const won = dupRace.filter((r) => r.status === 'fulfilled');
        const lost = dupRace.filter((r) => r.status === 'rejected');
        for (const w of won) created.categories.push(w.value._id);
        assert(won.length === 1 && lost.length === 1 && lost[0].reason.statusCode === 409, 'Concurrent duplicate must yield 1 win + 1 409 conflict');

        // Concurrent category deactivation vs medicine creation MUST preserve active invariant!
        const raceCat = await categoryService.createMedicineCategory({ categoryName: `GuardRace-${runId}` }, adminActor);
        created.categories.push(raceCat._id);
        const [deactOutcome, medOutcome] = await Promise.allSettled([
          categoryService.updateMedicineCategoryStatus(raceCat._id, { isActive: false }, adminActor),
          medicineService.createMedicine(
            { medicineName: `GuardMed-${runId}`, categoryId: raceCat._id, dosageForm: 'capsule', strength: '50 mg', supportedRoutes: ['oral'] },
            adminActor
          ),
        ]);
        if (medOutcome.status === 'fulfilled') created.medicines.push(medOutcome.value._id);
        assert(
          !(deactOutcome.status === 'fulfilled' && medOutcome.status === 'fulfilled'),
          'Concurrent category deactivation and active medicine creation cannot both succeed'
        );
        const finalRaceCat = await MedicineCategory.findById(raceCat._id).lean();
        const activeMedsInRaceCat = await Medicine.countDocuments({ categoryId: raceCat._id, isActive: true });
        assert(finalRaceCat.isActive || activeMedsInRaceCat === 0, 'Active medicine cannot exist under inactive category');

        // External transaction session + resolveMedicineForPrescription validation
        await expectError(() => medicineService.resolveMedicineForPrescription(med1._id, { actor: dentistActor, session: {} }), { statusCodes: [400] });
        await expectError(() => medicineService.resolveMedicineForPrescription(med1._id, { actor: dentistActor, route: 'injectable' }), { statusCodes: [400], pattern: /not supported/i });

        const extSession = await mongoose.startSession();
        let resolvedSnap;
        try {
          await extSession.withTransaction(async () => {
            resolvedSnap = await medicineService.resolveMedicineForPrescription(med1.medicineId, {
              actor: dentistActor,
              session: extSession,
              route: 'oral',
            });
          });
        } finally {
          await extSession.endSession();
        }
        assert(resolvedSnap.medicineSnapshot.catalogueMedicineId === med1.medicineId && resolvedSnap.medicineSnapshot.capturedAt instanceof Date);

        // Concurrent medicine reactivation vs category deactivation MUST preserve invariant
        const actRaceCat = await categoryService.createMedicineCategory({ categoryName: `ActRace-${runId}` }, adminActor);
        created.categories.push(actRaceCat._id);
        const actRaceMed = await medicineService.createMedicine(
          { medicineName: `ActMed-${runId}`, categoryId: actRaceCat._id, dosageForm: 'tablet', strength: '25 mg', supportedRoutes: ['oral'] },
          adminActor
        );
        created.medicines.push(actRaceMed._id);
        await medicineService.updateMedicineStatus(actRaceMed._id, { isActive: false }, adminActor);
        const [catOffRes, medOnRes] = await Promise.allSettled([
          categoryService.updateMedicineCategoryStatus(actRaceCat._id, { isActive: false }, adminActor),
          medicineService.updateMedicineStatus(actRaceMed._id, { isActive: true }, adminActor),
        ]);
        assert(!(catOffRes.status === 'fulfilled' && medOnRes.status === 'fulfilled'), 'Concurrent reactivation and category deactivation cannot both commit active/inactive conflict');
        const finalActCat = await MedicineCategory.findById(actRaceCat._id).lean();
        const finalActMed = await Medicine.findById(actRaceMed._id).lean();
        assert(finalActCat.isActive || !finalActMed.isActive, 'Reactivated medicine cannot exist under inactive category');

        // Concurrent category reassignment vs target category deactivation MUST preserve invariant
        const srcCat = await categoryService.createMedicineCategory({ categoryName: `SrcReassign-${runId}` }, adminActor);
        const dstCat = await categoryService.createMedicineCategory({ categoryName: `DstReassign-${runId}` }, adminActor);
        created.categories.push(srcCat._id, dstCat._id);
        const moveMed = await medicineService.createMedicine(
          { medicineName: `MoveMed-${runId}`, categoryId: srcCat._id, dosageForm: 'tablet', strength: '15 mg', supportedRoutes: ['oral'] },
          adminActor
        );
        created.medicines.push(moveMed._id);
        const [dstOffRes, moveRes] = await Promise.allSettled([
          categoryService.updateMedicineCategoryStatus(dstCat._id, { isActive: false }, adminActor),
          medicineService.updateMedicine(moveMed._id, { categoryId: dstCat._id }, adminActor),
        ]);
        assert(!(dstOffRes.status === 'fulfilled' && moveRes.status === 'fulfilled'), 'Concurrent target category deactivation and reassignment cannot both commit');
        const finalDstCat = await MedicineCategory.findById(dstCat._id).lean();
        const finalMoveMed = await Medicine.findById(moveMed._id).lean();
        assert(finalDstCat.isActive || String(finalMoveMed.categoryId) !== String(dstCat._id));

        // Concurrent resolveMedicineForPrescription inside tx vs updateMedicineStatus(deactivate) serialize cleanly
        const selRaceMed = await medicineService.createMedicine(
          { medicineName: `SelRace-${runId}`, categoryId: cat1._id, dosageForm: 'tablet', strength: '30 mg', supportedRoutes: ['oral'] },
          adminActor
        );
        created.medicines.push(selRaceMed._id);
        const raceSess = await mongoose.startSession();
        let selCommit = false;
        let deactCommit = false;
        try {
          const [r1, r2] = await Promise.allSettled([
            raceSess.withTransaction(async () => {
              await medicineService.resolveMedicineForPrescription(selRaceMed._id, {
                actor: dentistActor,
                session: raceSess,
                route: 'oral',
              });
            }),
            medicineService.updateMedicineStatus(selRaceMed._id, { isActive: false }, adminActor),
          ]);
          selCommit = r1.status === 'fulfilled';
          deactCommit = r2.status === 'fulfilled';
          assert(selCommit || deactCommit, 'At least one serialized operation should succeed');
        } finally {
          await raceSess.endSession();
        }
      }
    );

    await runGroup('Cleanup: Exact synthetic fixture cleanup verification', [100], cleanup);
  } finally {
    await cleanup();
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
  }

  console.log('\n==============================================================');
  console.log('Phase 8 Step 8.3 Summary');
  console.log('==============================================================');
  console.log(`Executed test groups: ${stats.executed} (${stats.passed} passed, ${stats.failed} failed, ${stats.skipped} skipped)`);
  console.log(`Mapped coverage requirements: ${coveredReqs.size}/100`);
  console.log(`Exit code: ${stats.failed > 0 || coveredReqs.size !== 100 ? 1 : 0}`);
  console.log('==============================================================\n');

  process.exit(stats.failed > 0 || coveredReqs.size !== 100 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal Step 8.3 test error:', safeMsg(err));
  process.exit(1);
});
