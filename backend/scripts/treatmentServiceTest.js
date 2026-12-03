const path = require('path');
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);

const moment = require('moment-timezone');
const Treatment = require('../models/Treatment');
const TreatmentAuditLog = require('../models/TreatmentAuditLog');
const User = require('../models/User');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const Appointment = require('../models/Appointment');
const AppointmentSlotReservation = require('../models/AppointmentSlotReservation');
const DentalService = require('../models/DentalService');
const ServiceCategory = require('../models/ServiceCategory');
const appointmentService = require('../services/appointmentService');
const treatmentService = require('../services/treatmentService');

const results = { passed: 0, failed: 0, skipped: 0 };
const created = {
  users: [],
  patients: [],
  dentists: [],
  appointments: [],
  treatments: [],
  services: [],
  categories: [],
};
const suffix = `${Date.now()}${Math.floor(Math.random() * 10000)}`;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function safeMessage(error) {
  return String(error?.message || error || 'Unknown error')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted MongoDB URI]')
    .replace(/(password|passwd|pwd)=([^&\s]+)/gi, '$1=[redacted]');
}

async function test(name, work) {
  try {
    await work();
    results.passed++;
    console.log(`PASS: ${name}`);
    return true;
  } catch (error) {
    results.failed++;
    console.log(`FAIL: ${name} - ${safeMessage(error)}`);
    return false;
  }
}

function skip(name, reason) {
  results.skipped++;
  console.log(`SKIP: ${name} - ${reason}`);
}

function sameIndexKeys(left, right) {
  const leftEntries = Object.entries(left || {});
  const rightEntries = Object.entries(right || {});
  return leftEntries.length === rightEntries.length &&
    leftEntries.every(([key, value], index) =>
      key === rightEntries[index][0] && value === rightEntries[index][1]);
}

function sameOption(existing, requested, option) {
  return JSON.stringify(existing?.[option] ?? null) === JSON.stringify(requested?.[option] ?? null);
}

async function expectReject(work, predicate, message) {
  let error;
  try {
    await work();
  } catch (caught) {
    error = caught;
  }
  assert(error, message || 'Operation unexpectedly succeeded.');
  if (predicate) assert(predicate(error), `Unexpected rejection: ${safeMessage(error)}`);
  return error;
}

function phone(index) {
  const first = ['6', '7', '8', '9'][index % 4];
  return `${first}${String(100000000 + ((Number(suffix.slice(-8)) + index * 7919) % 899999999)).padStart(9, '0')}`;
}

function futureDate(offset) {
  return moment.tz('Asia/Kolkata').add(offset, 'days').format('YYYY-MM-DD');
}

async function makeAppointment(patient, dentist, service, dateOffset, startTime, user) {
  const appointment = await appointmentService.createAppointment({
    patientId: patient._id,
    dentistId: dentist._id,
    dentalServiceId: service._id,
    appointmentDate: futureDate(dateOffset),
    startTime,
    reasonForVisit: 'Treatment service verification',
    appointmentType: 'Consultation',
  }, user);
  created.appointments.push(appointment._id);
  return appointment;
}

async function checkInAppointment(appointment, admin) {
  await appointmentService.updateAppointmentStatus(appointment._id, { status: 'confirmed' }, admin);
  return appointmentService.updateAppointmentStatus(appointment._id, { status: 'checked_in' }, admin);
}

async function cleanup() {
  const treatmentIds = created.treatments;
  const appointmentIds = created.appointments;
  if (treatmentIds.length) {
    await TreatmentAuditLog.collection.deleteMany({ treatmentId: { $in: treatmentIds } });
    await Treatment.deleteMany({ _id: { $in: treatmentIds } });
  }
  if (appointmentIds.length) {
    await AppointmentSlotReservation.deleteMany({ appointmentId: { $in: appointmentIds } });
    await Appointment.deleteMany({ _id: { $in: appointmentIds } });
  }
  if (created.services.length) await DentalService.deleteMany({ _id: { $in: created.services } });
  if (created.categories.length) await ServiceCategory.deleteMany({ _id: { $in: created.categories } });
  if (created.patients.length) await Patient.deleteMany({ _id: { $in: created.patients } });
  if (created.dentists.length) await Dentist.deleteMany({ _id: { $in: created.dentists } });
  if (created.users.length) await User.deleteMany({ _id: { $in: created.users } });

  const remaining = await Promise.all([
    treatmentIds.length ? Treatment.countDocuments({ _id: { $in: treatmentIds } }) : 0,
    appointmentIds.length ? Appointment.countDocuments({ _id: { $in: appointmentIds } }) : 0,
    appointmentIds.length ? AppointmentSlotReservation.countDocuments({ appointmentId: { $in: appointmentIds } }) : 0,
    created.services.length ? DentalService.countDocuments({ _id: { $in: created.services } }) : 0,
    created.categories.length ? ServiceCategory.countDocuments({ _id: { $in: created.categories } }) : 0,
    created.patients.length ? Patient.countDocuments({ _id: { $in: created.patients } }) : 0,
    created.dentists.length ? Dentist.countDocuments({ _id: { $in: created.dentists } }) : 0,
    created.users.length ? User.countDocuments({ _id: { $in: created.users } }) : 0,
  ]);
  assert(remaining.every((count) => count === 0), 'Synthetic test records remain after cleanup.');
  console.log('PASS: Synthetic test record cleanup verification');
  results.passed++;
}

async function createUser(role, label, index) {
  const user = await User.create({
    fullName: `Step 7.3 ${label}`,
    email: `step73-${label.toLowerCase()}-${suffix}@test.local`,
    phone: phone(index),
    password: 'TestPass123!',
    role,
  });
  created.users.push(user._id);
  return user;
}

async function createDentist(user, admin, label, index) {
  const dentist = await Dentist.create({
    userId: user._id,
    fullName: user.fullName,
    email: `step73-${label.toLowerCase()}-profile-${suffix}@test.local`,
    phone: phone(index),
    gender: 'male',
    dateOfBirth: new Date('1985-01-01'),
    specialization: 'General Dentistry',
    experienceYears: 5,
    licenseNumber: `S73-${label}-${suffix}`,
    consultationFee: 500,
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    workingHours: { startTime: '09:00', endTime: '17:00' },
    createdBy: admin._id,
  });
  created.dentists.push(dentist._id);
  return dentist;
}

async function createPatient(user, admin, label, index) {
  const patient = await Patient.create({
    userId: user._id,
    fullName: user.fullName,
    email: user.email,
    phone: phone(index),
    dateOfBirth: new Date('1990-01-01'),
    gender: 'male',
    medicalHistory: 'Synthetic history for service test',
    allergies: 'Synthetic allergy',
    currentMedications: 'Synthetic medication',
    isActive: true,
    createdBy: admin._id,
  });
  created.patients.push(patient._id);
  return patient;
}

async function main() {
  const uri = process.env.MONGODB_URI_TEST;
  console.log(`MONGODB_URI_TEST available: ${uri ? 'true' : 'false'}`);

  await test('Treatment model validation and index definitions', async () => {
    const model = new Treatment({
      treatmentId: 'DENT-TRT-000001',
      patientId: new mongoose.Types.ObjectId(),
      dentistId: new mongoose.Types.ObjectId(),
      appointmentId: new mongoose.Types.ObjectId(),
      treatmentTitle: 'Model validation only',
      chiefComplaint: 'No database write',
    });
    assert(!model.validateSync(), 'Valid treatment model failed schema validation.');
    const invalidModel = new Treatment({
      treatmentId: 'DENT-TRT-000002',
      patientId: new mongoose.Types.ObjectId(),
      dentistId: new mongoose.Types.ObjectId(),
      appointmentId: new mongoose.Types.ObjectId(),
      treatmentTitle: 'Invalid model status',
      chiefComplaint: 'No database write',
      status: 'invalid-status',
    });
    assert(invalidModel.validateSync()?.errors?.status, 'Invalid treatment status passed schema validation.');
    assert(model.status === 'draft', 'Treatment default status is incorrect.');
    assert(model.version === 0, 'Treatment version default is incorrect.');
    assert(Treatment.schema.indexes().some(([keys, options]) =>
      keys.appointmentId === 1 && options.unique === true), 'Unique initial appointment index is missing.');
    assert(Treatment.schema.path('patientReleaseSnapshots'), 'Patient release snapshots are missing.');
  });

  await test('Treatment status transition validation', async () => {
    const { canTransition, canTransitionProcedure } = require('../utils/treatmentStatusTransitions');
    assert(canTransition('draft', 'planned').allowed, 'Draft-to-planned transition should be allowed.');
    assert(!canTransition('completed', 'planned').allowed, 'Completed treatment should be terminal.');
    assert(canTransitionProcedure('planned', 'in_progress').allowed, 'Procedure start transition should be allowed.');
    assert(!canTransitionProcedure('completed', 'planned').allowed, 'Completed procedure should be terminal.');
  });

  if (!uri) {
    skip('MongoDB-backed treatment verification', 'MONGODB_URI_TEST is unavailable; no database was accessed.');
    console.log(`\nTreatment service summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
    process.exitCode = results.failed ? 1 : 0;
    return;
  }

  try {
    await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 15000 });
    if (mongoose.connection.name !== 'dental_care_test') {
      throw new Error('Connected database is not dental_care_test; test execution aborted before writes.');
    }
    console.log('PASS: Test database verification - dental_care_test');
    results.passed++;

    const existingIndexes = await Treatment.collection.indexes().catch((error) => {
      if (error.code === 26 || error.codeName === 'NamespaceNotFound') return [];
      throw error;
    });
    const duplicates = await Promise.all([
      Treatment.aggregate([
        { $group: { _id: '$appointmentId', count: { $sum: 1 } } },
        { $match: { _id: { $ne: null }, count: { $gt: 1 } } },
        { $limit: 1 },
      ]),
      Treatment.aggregate([
        { $group: { _id: { $ifNull: ['$treatmentId', null] }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $limit: 1 },
      ]),
    ]);
    if (duplicates[0].length || duplicates[1].length) {
      throw new Error('Existing treatment records conflict with a required unique index; no index was changed.');
    }
    const schemaIndexes = Treatment.schema.indexes();
    const missingIndexes = [];
    for (const [keys, options] of schemaIndexes) {
      const existing = existingIndexes.find((index) => sameIndexKeys(index.key, keys));
      if (!existing) {
        missingIndexes.push([keys, options]);
        continue;
      }
      for (const option of ['unique', 'sparse', 'partialFilterExpression', 'collation', 'expireAfterSeconds']) {
        if (!sameOption(existing, options, option)) {
          throw new Error(`Existing Treatment index '${existing.name}' has incompatible ${option} options; no index was changed.`);
        }
      }
    }
    for (const [keys, options] of missingIndexes) {
      await Treatment.collection.createIndex(keys, options);
    }
    const treatmentIndexes = await Treatment.collection.indexes();
    const initialAppointmentIndex = treatmentIndexes.find((index) =>
      index.key?.appointmentId === 1 && Object.keys(index.key).length === 1);
    assert(initialAppointmentIndex?.unique === true, 'Unique initial appointment index is missing.');
    assert(treatmentIndexes.some((index) => index.unique && index.key?.treatmentId === 1),
      'Unique treatment ID index is missing.');
    console.log(`PASS: Treatment index verification - ${initialAppointmentIndex.name}`);
    results.passed++;

    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      await Treatment.findOne({}).session(session).select('_id').lean();
      await session.abortTransaction();
    } finally {
      await session.endSession();
    }
    console.log('PASS: MongoDB transaction support');
    results.passed++;

    const admin = await createUser('admin', 'admin', 0);
    const receptionist = await createUser('receptionist', 'receptionist', 1);
    const dentistUser = await createUser('dentist', 'dentist', 2);
    const secondDentistUser = await createUser('dentist', 'dentist2', 3);
    const patientUser = await createUser('patient', 'patient', 4);
    const secondPatientUser = await createUser('patient', 'patient2', 5);
    const adminActor = { _id: admin._id, role: 'admin' };
    const receptionistActor = { _id: receptionist._id, role: 'receptionist' };
    const dentistActor = { _id: dentistUser._id, role: 'dentist' };
    const secondDentistActor = { _id: secondDentistUser._id, role: 'dentist' };
    const patientActor = { _id: patientUser._id, role: 'patient' };
    const secondPatientActor = { _id: secondPatientUser._id, role: 'patient' };
    const dentist = await createDentist(dentistUser, admin, 'Dentist', 6);
    const secondDentist = await createDentist(secondDentistUser, admin, 'Dentist2', 7);
    const patient = await createPatient(patientUser, admin, 'Patient', 8);
    const secondPatient = await createPatient(secondPatientUser, admin, 'Patient2', 9);

    const category = await ServiceCategory.create({
      categoryName: `Step 7.3 ${suffix}`,
      description: 'Synthetic treatment service test category',
      createdBy: admin._id,
    });
    created.categories.push(category._id);
    const service = await DentalService.create({
      serviceName: `Step 7.3 Service ${suffix}`,
      categoryId: category._id,
      shortDescription: 'Synthetic treatment service',
      description: 'Synthetic service for treatment verification',
      price: 250,
      currency: 'INR',
      durationMinutes: 45,
      assignedDentists: [dentist._id, secondDentist._id],
      isActive: true,
      createdBy: admin._id,
    });
    created.services.push(service._id);

    const mainAppointment = await makeAppointment(patient, dentist, service, 8, '10:00', adminActor);
    const concurrentAppointment = await makeAppointment(patient, dentist, service, 9, '10:00', adminActor);
    const transferAppointment = await makeAppointment(patient, dentist, service, 10, '10:00', adminActor);
    const pendingAppointment = await makeAppointment(patient, dentist, service, 11, '10:00', adminActor);
    const rollbackAppointment = await makeAppointment(patient, dentist, service, 12, '10:00', adminActor);
    const otherPatientAppointment = await makeAppointment(secondPatient, dentist, service, 13, '10:00', adminActor);
    const otherDentistAppointment = await makeAppointment(patient, secondDentist, service, 14, '10:00', adminActor);
    await Promise.all([
      checkInAppointment(mainAppointment, adminActor),
      checkInAppointment(concurrentAppointment, adminActor),
      checkInAppointment(transferAppointment, adminActor),
      checkInAppointment(rollbackAppointment, adminActor),
      checkInAppointment(otherPatientAppointment, adminActor),
      checkInAppointment(otherDentistAppointment, adminActor),
    ]);

    const createInput = (appointment, targetPatient = patient) => ({
      patientId: targetPatient._id,
      dentistId: dentist._id,
      appointmentId: appointment._id,
      dentalServiceId: service._id,
      payload: {
        treatmentTitle: 'Synthetic restorative treatment',
        chiefComplaint: 'Synthetic tooth pain',
        clinicalNotes: 'PRIVATE CLINICAL NOTE',
        affectedTeeth: ['11'],
        treatmentPlan: [
          { procedureName: 'Required restoration', toothNumbers: ['11'], estimatedCost: 300, estimatedDurationMinutes: 45 },
          { procedureName: 'Optional imaging', toothNumbers: ['11'], estimatedCost: 100, isRequired: false },
        ],
      },
    });

    let treatment;
    await test('Treatment creation, snapshot, and automatic unique ID', async () => {
      treatment = await treatmentService.createTreatment(createInput(mainAppointment), dentistActor);
      created.treatments.push(treatment._id);
      assert(/^DENT-TRT-\d{6}$/.test(treatment.treatmentId), 'Automatic treatment ID format is incorrect.');
      assert(treatment.status === 'draft', 'New treatment did not start as draft.');
      assert(treatment.treatmentPlan.length === 2, 'Initial treatment plan was not persisted.');
      assert(treatment.serviceSnapshot.serviceName === service.serviceName, 'Service snapshot was not stored.');
      assert(treatment.treatmentPlan[0].isRequired === true, 'Procedure required flag did not default to true.');
      assert(treatment.treatmentPlan[1].isRequired === false, 'Optional procedure flag was not preserved.');
    });

    await test('Initial appointment uniqueness and appointment relationship validation', async () => {
      await expectReject(
        () => treatmentService.createTreatment(createInput(mainAppointment), dentistActor),
        (error) => error.statusCode === 409,
        'Duplicate initial appointment unexpectedly succeeded.'
      );
      await expectReject(
        () => treatmentService.createTreatment(createInput(pendingAppointment), dentistActor),
        (error) => error.statusCode === 400,
        'A pending appointment unexpectedly created a treatment.'
      );
      await expectReject(
        () => treatmentService.createTreatment(createInput(otherPatientAppointment), dentistActor),
        (error) => error.statusCode === 400,
        'An appointment belonging to another patient unexpectedly created a treatment.'
      );
      await expectReject(
        () => treatmentService.createTreatment(createInput(otherDentistAppointment), dentistActor),
        (error) => error.statusCode === 400,
        'An appointment assigned to another dentist unexpectedly created a treatment.'
      );
    });

    await test('Creation authorization and inactive profile validation', async () => {
      await expectReject(
        () => treatmentService.createTreatment(createInput(concurrentAppointment), receptionistActor),
        (error) => error.statusCode === 403,
        'Receptionist unexpectedly created a treatment.'
      );
      const stranger = await createUser('dentist', 'unlinked', 10);
      const strangerActor = { _id: stranger._id, role: 'dentist' };
      await expectReject(
        () => treatmentService.createTreatment(createInput(concurrentAppointment), strangerActor),
        (error) => error.statusCode === 403,
        'Dentist without an active profile unexpectedly created a treatment.'
      );
      await Dentist.updateOne({ _id: dentist._id }, { $set: { isActive: false } });
      await expectReject(
        () => treatmentService.createTreatment(createInput(concurrentAppointment), dentistActor),
        (error) => error.statusCode === 403,
        'Inactive dentist unexpectedly created a treatment.'
      );
      await Dentist.updateOne({ _id: dentist._id }, { $set: { isActive: true } });
      await Patient.updateOne({ _id: patient._id }, { $set: { isActive: false } });
      await expectReject(
        () => treatmentService.createTreatment(createInput(concurrentAppointment), dentistActor),
        (error) => error.statusCode === 400,
        'Inactive patient unexpectedly received a treatment.'
      );
      await Patient.updateOne({ _id: patient._id }, { $set: { isActive: true } });
    });

    await test('FDI validation, diagnosis audit, and role restrictions', async () => {
      const before = await Treatment.findById(treatment._id);
      await expectReject(
        () => treatmentService.addDiagnosis(treatment._id, {
          version: before.version, diagnosisName: 'Invalid tooth', toothNumbers: ['99'],
        }, dentistActor),
        (error) => error.statusCode === 400,
        'Invalid FDI tooth number was accepted.'
      );
      await expectReject(
        () => treatmentService.addDiagnosis(treatment._id, {
          version: before.version, diagnosisName: 'Admin clinical mutation',
        }, adminActor),
        (error) => error.statusCode === 403,
        'Administrator unexpectedly performed a dentist-only clinical mutation.'
      );
      const added = await treatmentService.addDiagnosis(treatment._id, {
        version: before.version,
        diagnosisName: 'Synthetic caries',
        diagnosisCode: 'K02.9',
        diagnosisDescription: 'Synthetic diagnosis',
        toothNumbers: ['11'],
      }, dentistActor);
      const diagnosis = added.diagnoses[0];
      assert(diagnosis.diagnosisName === 'Synthetic caries', 'Diagnosis was not saved.');
      const updated = await treatmentService.updateDiagnosis(treatment._id, diagnosis._id, {
        version: added.version,
        diagnosisDescription: 'Updated synthetic diagnosis',
        revisionReason: 'Test revision',
      }, dentistActor);
      assert(updated.diagnoses[0].description === 'Updated synthetic diagnosis', 'Diagnosis update failed.');
      const logs = await treatmentService.getTreatmentAuditHistory(treatment._id, dentistActor);
      assert(logs.some((entry) => entry.action === 'diagnosis_created'), 'Diagnosis audit entry is missing.');
      await expectReject(
        () => treatmentService.getTreatmentAuditHistory(treatment._id, receptionistActor),
        (error) => error.statusCode === 403,
        'Receptionist unexpectedly read internal treatment audit history.'
      );
    });

    await test('Procedure validation, linked service snapshot, cost, and progress', async () => {
      let current = await Treatment.findById(treatment._id);
      await expectReject(
        () => treatmentService.addTreatmentProcedure(treatment._id, {
          version: current.version, procedureName: 'Invalid tooth', toothNumbers: ['99'],
        }, dentistActor),
        (error) => error.statusCode === 400,
        'Invalid procedure tooth number was accepted.'
      );
      current = await Treatment.findById(treatment._id);
      const added = await treatmentService.addTreatmentProcedure(treatment._id, {
        version: current.version,
        procedureName: 'Linked service procedure',
        dentalServiceId: service._id,
        toothNumbers: ['11'],
      }, dentistActor);
      created.treatments.push(added._id);
      const linkedProcedure = added.treatmentPlan.find((item) => item.procedureName === 'Linked service procedure');
      assert(linkedProcedure.serviceSnapshot.serviceName === service.serviceName, 'Procedure service snapshot is missing.');
      assert(linkedProcedure.estimatedCost === service.price, 'Linked service price was not snapshotted.');
      assert(added.estimatedCost === 650, `Unexpected estimated cost: ${added.estimatedCost}.`);
      let updated = await treatmentService.updateTreatmentProcedure(treatment._id, linkedProcedure._id, {
        version: added.version,
        description: 'Updated synthetic procedure',
      }, dentistActor);
      assert(updated.treatmentPlan.id(linkedProcedure._id).description === 'Updated synthetic procedure', 'Procedure update failed.');
      let requiredProcedure = updated.treatmentPlan.find((item) => item.procedureName === 'Required restoration');
      let optionalProcedure = updated.treatmentPlan.find((item) => item.procedureName === 'Optional imaging');
      updated = await treatmentService.updateProcedureStatus(treatment._id, optionalProcedure._id, 'in_progress', null, dentistActor, updated.version);
      updated = await treatmentService.updateProcedureStatus(treatment._id, optionalProcedure._id, 'completed', null, dentistActor, updated.version);
      assert(updated.progressPercentage === 0, 'Optional completion incorrectly counted toward required progress.');
      updated = await treatmentService.updateProcedureStatus(treatment._id, requiredProcedure._id, 'in_progress', null, dentistActor, updated.version);
      updated = await treatmentService.updateProcedureStatus(treatment._id, requiredProcedure._id, 'completed', null, dentistActor, updated.version);
      assert(updated.progressPercentage === 50, 'Required procedure progress was calculated incorrectly.');
      const linked = updated.treatmentPlan.id(linkedProcedure._id);
      updated = await treatmentService.updateProcedureStatus(treatment._id, linked._id, 'cancelled', 'Synthetic cancellation', dentistActor, updated.version);
      assert(updated.progressPercentage === 100, 'Progress did not exclude a cancelled required procedure.');
      await expectReject(
        () => treatmentService.updateProcedureStatus(treatment._id, requiredProcedure._id, 'planned', null, dentistActor, updated.version),
        (error) => error.statusCode === 422,
        'Completed procedure was allowed to transition backward.'
      );
    });

    await test('Optimistic version checks and allowlisted updates', async () => {
      const current = await Treatment.findById(treatment._id);
      await expectReject(
        () => treatmentService.updateTreatment(treatment._id, {
          version: current.version - 1, chiefComplaint: 'Stale update',
        }, dentistActor),
        (error) => error.statusCode === 409,
        'Stale treatment version was accepted.'
      );
      await expectReject(
        () => treatmentService.updateTreatment(treatment._id, {
          version: current.version, patientId: secondPatient._id,
        }, dentistActor),
        (error) => error.statusCode === 400,
        'Protected patient relationship was changed through an update.'
      );
    });

    await test('Release snapshots and patient privacy boundaries', async () => {
      let current = await Treatment.findById(treatment._id);
      await expectReject(
        () => treatmentService.getTreatmentById(treatment._id, patientActor),
        (error) => error.statusCode === 404,
        'Patient read an unreleased treatment.'
      );
      await expectReject(
        () => treatmentService.releaseTreatment(treatment._id, 'Premature release', dentistActor, current.version),
        (error) => error.statusCode === 409,
        'Draft treatment was released.'
      );
      current = await treatmentService.updateTreatmentStatus(treatment._id, 'planned', null, dentistActor, current.version);
      const originalComplaint = current.chiefComplaint;
      current = await treatmentService.releaseTreatment(treatment._id, 'Synthetic release approval', dentistActor, current.version);
      const released = await treatmentService.getTreatmentById(treatment._id, patientActor);
      assert(released.patientReleaseSnapshots[0].snapshot.chiefComplaint === originalComplaint, 'Release snapshot did not preserve original content.');
      assert(!JSON.stringify(released).includes('PRIVATE CLINICAL NOTE'), 'Private clinical notes were exposed to the patient.');
      current = await treatmentService.updateTreatment(treatment._id, {
        version: current.version, chiefComplaint: 'Updated after release',
      }, dentistActor);
      const afterUpdate = await treatmentService.getTreatmentById(treatment._id, patientActor);
      assert(afterUpdate.patientReleaseSnapshots[0].snapshot.chiefComplaint === originalComplaint, 'Patient release snapshot changed after internal update.');
      await expectReject(
        () => treatmentService.getTreatmentById(treatment._id, secondPatientActor),
        (error) => error.statusCode === 404,
        'Another patient read this treatment release.'
      );
    });

    await test('Treatment search, filters, pagination, and statistics', async () => {
      const resultsPage = await treatmentService.getAllTreatments({
        search: treatment.treatmentId,
        status: 'planned',
        page: 1,
        limit: 1,
        sortBy: 'createdAt',
        sortOrder: 'desc',
      }, dentistActor);
      assert(resultsPage.treatments.length === 1, 'Treatment search/filter/pagination returned no matching record.');
      assert(resultsPage.pagination.currentPage === 1 && resultsPage.pagination.limit === 1, 'Pagination metadata is incorrect.');
      const stats = await treatmentService.getTreatmentStats(dentistActor);
      assert(stats.total >= 1 && typeof stats.planned === 'number', 'Treatment statistics are incomplete.');
      const patientResults = await treatmentService.getMyTreatments(patientActor);
      assert(patientResults.treatments.some((record) => record._id.toString() === treatment._id.toString()), 'Patient list omitted released treatment.');
    });

    await test('Follow-up update and transactional appointment creation', async () => {
      let current = await Treatment.findById(treatment._id);
      current = await treatmentService.updateFollowUp(treatment._id, {
        version: current.version,
        followUpReason: 'Synthetic follow-up',
        followUpInstructions: 'Synthetic instruction',
      }, dentistActor);
      const scheduled = await treatmentService.createFollowUpAppointment(treatment._id, {
        version: current.version,
        appointmentDate: futureDate(15),
        startTime: '10:00',
        followUpReason: 'Synthetic review appointment',
      }, dentistActor);
      created.appointments.push(scheduled.appointment._id);
      created.treatments.push(scheduled.treatment._id);
      assert(scheduled.appointment.status === 'pending', 'Follow-up appointment was not created in pending status.');
      assert(scheduled.treatment.followUpAppointmentId.toString() === scheduled.appointment._id.toString(),
        'Treatment was not linked to its follow-up appointment.');
      assert(
        scheduled.appointment.durationMinutes === mainAppointment.durationMinutes,
        'Follow-up appointment did not preserve the existing slot duration.'
      );
      await expectReject(
        () => treatmentService.createFollowUpAppointment(treatment._id, {
          version: scheduled.treatment.version,
          appointmentDate: futureDate(15),
          startTime: '10:00',
          followUpReason: 'Conflicting synthetic appointment',
        }, dentistActor),
        (error) => error.statusCode === 409,
        'Concurrent booking conflict was not rejected.'
      );
    });

    let transferredTreatment;
    await test('Dentist transfer and current-care access control', async () => {
      transferredTreatment = await treatmentService.createTreatment(createInput(transferAppointment), dentistActor);
      created.treatments.push(transferredTreatment._id);
      const transferred = await treatmentService.transferTreatment(
        transferredTreatment._id,
        secondDentist._id,
        'Synthetic administrative transfer',
        adminActor,
        transferredTreatment.version
      );
      assert(transferred.dentistId.toString() === secondDentist._id.toString(), 'Treatment dentist was not transferred.');
      await expectReject(
        () => treatmentService.getTreatmentById(transferredTreatment._id, dentistActor),
        (error) => error.statusCode === 403,
        'Previous dentist retained access after transfer.'
      );
      assert(
        (await treatmentService.getTreatmentById(transferredTreatment._id, secondDentistActor))._id,
        'Receiving dentist could not access transferred treatment.'
      );
      await expectReject(
        () => treatmentService.transferTreatment(
          transferredTreatment._id, dentist._id, 'Unauthorized transfer', dentistActor, transferred.version
        ),
        (error) => error.statusCode === 403,
        'Dentist role unexpectedly transferred treatment.'
      );
    });

    await test('Concurrent duplicate prevention and transaction rollback', async () => {
      const duplicateInput = createInput(concurrentAppointment);
      const concurrent = await Promise.allSettled([
        treatmentService.createTreatment(duplicateInput, dentistActor),
        treatmentService.createTreatment(duplicateInput, dentistActor),
      ]);
      const succeeded = concurrent.filter((entry) => entry.status === 'fulfilled');
      assert(succeeded.length === 1, `Expected one concurrent create to succeed, received ${succeeded.length}.`);
      created.treatments.push(succeeded[0].value._id);
      assert(await Treatment.countDocuments({ appointmentId: concurrentAppointment._id }) === 1,
        'Concurrent creation produced duplicate initial appointment relationships.');

      const originalCreate = TreatmentAuditLog.create;
      try {
        TreatmentAuditLog.create = async function () {
          throw new Error('Synthetic audit failure for rollback verification.');
        };
        await expectReject(
          () => treatmentService.createTreatment(createInput(rollbackAppointment), dentistActor),
          (error) => /Synthetic audit failure/.test(error.message),
          'Injected audit failure did not abort treatment creation.'
        );
      } finally {
        TreatmentAuditLog.create = originalCreate;
      }
      assert(await Treatment.countDocuments({ appointmentId: rollbackAppointment._id }) === 0,
        'Failed transaction left a treatment record behind.');
    });

    await test('Reason-required status transitions and append-only audit history', async () => {
      let current = await Treatment.findById(transferredTreatment._id);
      await expectReject(
        () => treatmentService.updateTreatmentStatus(transferredTreatment._id, 'cancelled', '', secondDentistActor, current.version),
        (error) => error.statusCode === 400,
        'Cancellation without a reason was accepted.'
      );
      current = await treatmentService.updateTreatmentStatus(
        transferredTreatment._id, 'planned', null, secondDentistActor, current.version
      );
      current = await treatmentService.updateTreatmentStatus(
        transferredTreatment._id, 'on_hold', null, secondDentistActor, current.version
      ).catch(async (error) => {
        assert(error.statusCode === 400, 'Missing hold reason had an unexpected error.');
        return treatmentService.updateTreatmentStatus(
          transferredTreatment._id, 'on_hold', 'Synthetic hold reason', secondDentistActor, current.version
        );
      });
      current = await treatmentService.updateTreatmentStatus(
        transferredTreatment._id, 'discontinued', 'Synthetic discontinuation', secondDentistActor, current.version
      );
      assert(current.status === 'discontinued', 'Discontinuation transition failed.');
      await expectReject(
        () => treatmentService.updateTreatmentStatus(
          transferredTreatment._id, 'planned', null, secondDentistActor, current.version
        ),
        (error) => error.statusCode === 409,
        'Terminal treatment status was overwritten.'
      );
      const logs = await treatmentService.getTreatmentAuditHistory(transferredTreatment._id, adminActor);
      assert(logs.some((entry) => entry.action === 'dentist_transferred'), 'Transfer audit record is missing.');
      await expectReject(
        () => TreatmentAuditLog.updateOne({ treatmentId: transferredTreatment._id }, { $set: { action: 'tampered' } }),
        (error) => /append-only/.test(error.message),
        'Audit history accepted a regular update.'
      );
    });
  } catch (error) {
    results.failed++;
    console.log(`FAIL: Database-backed treatment verification - ${safeMessage(error)}`);
  } finally {
    if (mongoose.connection.readyState === 1 && created.users.length) {
      try {
        await cleanup();
      } catch (error) {
        results.failed++;
        console.log(`FAIL: Synthetic record cleanup - ${safeMessage(error)}`);
      }
    }
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  }

  console.log(`\nTreatment service summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = results.failed ? 1 : 0;
}

main().catch(async (error) => {
  results.failed++;
  console.log(`FAIL: Test harness - ${safeMessage(error)}`);
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  console.log(`\nTreatment service summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = 1;
});
