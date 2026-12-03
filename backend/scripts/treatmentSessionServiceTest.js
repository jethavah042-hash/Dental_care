const path = require('path');
const crypto = require('crypto');
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);

const User = require('../models/User');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const Appointment = require('../models/Appointment');
const AppointmentSlotReservation = require('../models/AppointmentSlotReservation');
const DentalService = require('../models/DentalService');
const ServiceCategory = require('../models/ServiceCategory');
const Treatment = require('../models/Treatment');
const TreatmentSession = require('../models/TreatmentSession');
const DentalChart = require('../models/DentalChart');
const DentalChartRevision = require('../models/DentalChartRevision');
const TreatmentAuditLog = require('../models/TreatmentAuditLog');
const Counter = require('../models/Counter');

const treatmentService = require('../services/treatmentService');
const dentalChartService = require('../services/dentalChartService');
const treatmentSessionService = require('../services/treatmentSessionService');
const { ALL_FDI_NUMBERS, isValidFdiNumber } = require('../utils/toothNumbering');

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

function sameIndexKeys(left, right) {
  const leftEntries = Object.entries(left || {});
  const rightEntries = Object.entries(right || {});
  return (
    leftEntries.length === rightEntries.length &&
    leftEntries.every(([key, value], idx) => key === rightEntries[idx][0] && value === rightEntries[idx][1])
  );
}

function sameOption(existing, requested, option) {
  return JSON.stringify(existing?.[option] ?? null) === JSON.stringify(requested?.[option] ?? null);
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

async function expectReject(work, expectedStatus, message) {
  let error;
  try {
    await work();
  } catch (caught) {
    error = caught;
  }
  assert(error, message || 'Operation unexpectedly succeeded.');
  if (expectedStatus) {
    const allowed = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
    assert(
      allowed.includes(error.statusCode || error.status),
      `Expected status ${allowed.join('/')}, received ${error.statusCode || error.status || 'none'}: ${safeMessage(error)}`
    );
  }
  return error;
}

function requireFixtureArguments(label, index) {
  if (typeof label !== 'string' || !/^[a-z0-9][a-z0-9-]*$/i.test(label)) {
    throw new Error('A valid synthetic fixture label is required.');
  }
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new Error('A non-negative fixture index is required.');
  }
}

function uniqueToken() {
  return crypto.randomUUID().replace(/-/g, '');
}

function phone(label, index) {
  requireFixtureArguments(label, index);
  let value;
  do {
    value = `${crypto.randomInt(6, 10)}${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  } while (usedPhones.has(value));
  usedPhones.add(value);
  return value;
}

async function createUser(role, label, index) {
  requireFixtureArguments(label, index);
  const token = uniqueToken();
  const user = await User.create({
    fullName: `Step 7.5 ${label}`,
    email: `step75-${role}-${label.toLowerCase()}-${runId}-${token}@test.local`,
    phone: phone(label, index),
    password: 'TestPass123!',
    role,
  });
  created.users.push(user._id);
  return user;
}

async function createDentist(user, admin, label, index) {
  requireFixtureArguments(label, index);
  const token = uniqueToken();
  const dentist = await Dentist.create({
    userId: user._id,
    fullName: user.fullName,
    email: `step75-dentist-${label.toLowerCase()}-${runId}-${token}@test.local`,
    phone: phone(`${label}-prof`, index),
    gender: 'male',
    dateOfBirth: new Date('1985-05-10'),
    specialization: 'Endodontics',
    experienceYears: 6,
    licenseNumber: `S75-${label}-${runId}-${token}`,
    consultationFee: 600,
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    workingHours: { startTime: '09:00', endTime: '17:00' },
    createdBy: admin._id,
  });
  created.dentists.push(dentist._id);
  return dentist;
}

async function createPatient(user, admin, label, index) {
  requireFixtureArguments(label, index);
  const patient = await Patient.create({
    userId: user._id,
    fullName: user.fullName,
    email: user.email,
    phone: phone(`${label}-prof`, index),
    dateOfBirth: new Date('1992-08-15'),
    gender: 'female',
    isActive: true,
    createdBy: admin._id,
  });
  created.patients.push(patient._id);
  return patient;
}

async function createSyntheticAppointment(patient, dentist, admin, service, dayOffset, status = 'checked_in', type = 'Consultation') {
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
    reasonForVisit: 'Synthetic step 7.5 clinical visit',
    appointmentType: type,
    status,
    bookingSource: 'Admin',
    bookedBy: admin._id,
    consultationFee: service ? service.price : 600,
  });
  created.appointments.push(appt._id);
  return appt;
}

async function cleanup() {
  const hasOwnedRecords = Object.values(created).some((ids) => ids.length > 0);
  if (hasOwnedRecords && mongoose.connection.readyState !== 1) {
    throw new Error('Cannot clean up tracked synthetic fixtures without an active verified test database connection.');
  }

  if (created.treatments.length) {
    const treatmentCounterKeys = created.treatments.map((id) => `treatmentSessionNumber_${id.toString()}`);
    await Counter.deleteMany({ _id: { $in: treatmentCounterKeys } });
    await TreatmentAuditLog.collection.deleteMany({ treatmentId: { $in: created.treatments } });
    await TreatmentSession.deleteMany({ treatmentId: { $in: created.treatments } });
  }
  if (created.sessions.length) {
    await TreatmentAuditLog.collection.deleteMany({ entityId: { $in: created.sessions } });
    await TreatmentSession.deleteMany({ _id: { $in: created.sessions } });
  }
  if (created.charts.length) {
    await DentalChartRevision.collection.deleteMany({ dentalChartId: { $in: created.charts } });
    await TreatmentAuditLog.collection.deleteMany({ dentalChartId: { $in: created.charts } });
    await DentalChart.deleteMany({ _id: { $in: created.charts } });
  }
  if (created.patients.length) {
    await TreatmentAuditLog.collection.deleteMany({ patientId: { $in: created.patients } });
  }
  if (created.treatments.length) {
    await Treatment.deleteMany({ _id: { $in: created.treatments } });
  }
  if (created.appointments.length) {
    await AppointmentSlotReservation.deleteMany({ appointmentId: { $in: created.appointments } });
    await Appointment.deleteMany({ _id: { $in: created.appointments } });
  }
  if (created.services.length) await DentalService.deleteMany({ _id: { $in: created.services } });
  if (created.categories.length) await ServiceCategory.deleteMany({ _id: { $in: created.categories } });
  if (created.patients.length) await Patient.deleteMany({ _id: { $in: created.patients } });
  if (created.dentists.length) await Dentist.deleteMany({ _id: { $in: created.dentists } });
  if (created.users.length) await User.deleteMany({ _id: { $in: created.users } });

  const remaining = await Promise.all([
    created.sessions.length ? TreatmentSession.countDocuments({ _id: { $in: created.sessions } }) : 0,
    created.treatments.length ? Treatment.countDocuments({ _id: { $in: created.treatments } }) : 0,
    created.charts.length ? DentalChart.countDocuments({ _id: { $in: created.charts } }) : 0,
    created.appointments.length ? Appointment.countDocuments({ _id: { $in: created.appointments } }) : 0,
    created.patients.length ? Patient.countDocuments({ _id: { $in: created.patients } }) : 0,
    created.dentists.length ? Dentist.countDocuments({ _id: { $in: created.dentists } }) : 0,
    created.users.length ? User.countDocuments({ _id: { $in: created.users } }) : 0,
  ]);
  assert(remaining.every((count) => count === 0), 'One or more synthetic Step 7.5 records remain after cleanup.');
}

async function main() {
  const uri = process.env.MONGODB_URI_TEST;
  console.log(`MONGODB_URI_TEST available: ${uri ? 'true' : 'false'}`);
  if (!uri) {
    results.skipped = 40;
    console.log('SKIP: 40 database-backed Treatment Session scenarios - MONGODB_URI_TEST is unavailable');
    console.log('\nTreatment Session summary: 0 passed, 0 failed, 40 skipped');
    process.exitCode = 0;
    return;
  }

  let admin, receptionist, dentistUser, secondDentistUser, patientUser, secondPatientUser;
  let adminActor, receptionistActor, dentistActor, secondDentistActor, patientActor, secondPatientActor;
  let dentist, secondDentist, patient, secondPatient, category, service;
  let mainAppt, followUpAppt, pendingAppt, unrelatedAppt, concurrentAppt1, concurrentAppt2, secondTreatmentAppt, rollbackAppt, transferAppt, cancelAppt;
  let mainTreatment, concurrentTreatment, secondTreatment, transferTreatment, chart;
  let session1, session2, emptyTreatment, cancelSession, errorTestSession;

  try {
    await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 15000 });
    if (mongoose.connection.name !== 'dental_care_test') {
      throw new Error(`Wrong test database '${mongoose.connection.name}'. Expected 'dental_care_test'.`);
    }
    console.log(`Database verification: ${mongoose.connection.name}`);

    // Verify existing indexes and create any missing TreatmentSession indexes safely
    const existingIndexes = await TreatmentSession.collection.indexes().catch((error) => {
      if (error.code === 26 || error.codeName === 'NamespaceNotFound') return [];
      throw error;
    });
    const duplicateConflicts = await Promise.all([
      TreatmentSession.aggregate([
        { $group: { _id: '$appointmentId', count: { $sum: 1 } } },
        { $match: { _id: { $ne: null }, count: { $gt: 1 } } },
        { $limit: 1 },
      ]),
      TreatmentSession.aggregate([
        { $group: { _id: { treatmentId: '$treatmentId', sessionNumber: '$sessionNumber' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $limit: 1 },
      ]),
    ]);
    assert(duplicateConflicts[0].length === 0 && duplicateConflicts[1].length === 0, 'Existing TreatmentSession records conflict with unique indexes.');

    for (const [keys, options] of TreatmentSession.schema.indexes()) {
      const existing = existingIndexes.find((idx) => sameIndexKeys(idx.key, keys));
      if (!existing) {
        await TreatmentSession.collection.createIndex(keys, options);
      } else {
        for (const opt of ['unique', 'sparse', 'partialFilterExpression']) {
          if (!sameOption(existing, options, opt)) {
            throw new Error(`Existing TreatmentSession index '${existing.name}' has incompatible '${opt}' option.`);
          }
        }
      }
    }

    // Verify counter consistency with existing records
    const maxExistingGlobal = await TreatmentSession.findOne({}).sort({ sessionId: -1 }).select('sessionId').lean();
    if (maxExistingGlobal?.sessionId) {
      const parsedSeq = parseInt(String(maxExistingGlobal.sessionId).replace('DENT-SES-', ''), 10) || 0;
      const globalCounter = await Counter.findById('treatmentSessionId').lean();
      assert(!globalCounter || globalCounter.seq >= parsedSeq, 'Global treatmentSessionId counter lags behind existing sessionId records.');
    }
    console.log('Treatment Session index & counter consistency verified');

    // Verify MongoDB transaction support
    const txSession = await mongoose.startSession();
    try {
      await txSession.withTransaction(async () => {
        await TreatmentSession.findOne({}).session(txSession).select('_id').lean();
      });
    } finally {
      await txSession.endSession();
    }
    console.log('MongoDB transaction support verified');

    // Setup synthetic actors and baseline clinical entities
    admin = await createUser('admin', 'Admin', 0);
    receptionist = await createUser('receptionist', 'Receptionist', 1);
    dentistUser = await createUser('dentist', 'Dentist', 2);
    secondDentistUser = await createUser('dentist', 'Dentist2', 3);
    patientUser = await createUser('patient', 'Patient', 4);
    secondPatientUser = await createUser('patient', 'Patient2', 5);

    adminActor = { _id: admin._id, role: 'admin' };
    receptionistActor = { _id: receptionist._id, role: 'receptionist' };
    dentistActor = { _id: dentistUser._id, role: 'dentist' };
    secondDentistActor = { _id: secondDentistUser._id, role: 'dentist' };
    patientActor = { _id: patientUser._id, role: 'patient' };
    secondPatientActor = { _id: secondPatientUser._id, role: 'patient' };

    dentist = await createDentist(dentistUser, admin, 'Dentist', 6);
    secondDentist = await createDentist(secondDentistUser, admin, 'Dentist2', 7);
    patient = await createPatient(patientUser, admin, 'Patient', 8);
    secondPatient = await createPatient(secondPatientUser, admin, 'Patient2', 9);

    category = await ServiceCategory.create({
      categoryName: `Step 7.5 Cat ${runId}`,
      description: 'Synthetic Step 7.5 category',
      createdBy: admin._id,
    });
    created.categories.push(category._id);

    service = await DentalService.create({
      serviceName: `Step 7.5 Root Canal ${runId}`,
      categoryId: category._id,
      shortDescription: 'Synthetic RCT service',
      description: 'Synthetic root canal service for Step 7.5 tests',
      price: 3500,
      currency: 'INR',
      durationMinutes: 45,
      assignedDentists: [dentist._id, secondDentist._id],
      isActive: true,
      createdBy: admin._id,
    });
    created.services.push(service._id);

    mainAppt = await createSyntheticAppointment(patient, dentist, admin, service, 2, 'checked_in', 'Consultation');
    followUpAppt = await createSyntheticAppointment(patient, dentist, admin, service, 4, 'in_progress', 'Follow-up');
    pendingAppt = await createSyntheticAppointment(patient, dentist, admin, service, 6, 'pending', 'Follow-up');
    unrelatedAppt = await createSyntheticAppointment(patient, dentist, admin, service, 8, 'checked_in', 'Consultation');
    concurrentAppt1 = await createSyntheticAppointment(patient, dentist, admin, service, 10, 'checked_in', 'Consultation');
    concurrentAppt2 = await createSyntheticAppointment(patient, dentist, admin, service, 12, 'checked_in', 'Follow-up');
    secondTreatmentAppt = await createSyntheticAppointment(patient, dentist, admin, service, 14, 'checked_in', 'Consultation');
    const emptyAppt = await createSyntheticAppointment(patient, dentist, admin, service, 16, 'checked_in', 'Consultation');
    rollbackAppt = await createSyntheticAppointment(patient, dentist, admin, service, 18, 'checked_in', 'Consultation');
    cancelAppt = await createSyntheticAppointment(patient, dentist, admin, service, 20, 'checked_in', 'Follow-up');
    transferAppt = await createSyntheticAppointment(secondPatient, dentist, admin, service, 22, 'checked_in', 'Consultation');

    mainTreatment = await treatmentService.createTreatment({
      patientId: patient._id,
      dentistId: dentist._id,
      appointmentId: mainAppt._id,
      dentalServiceId: service._id,
      payload: {
        treatmentTitle: 'Synthetic RCT Treatment',
        chiefComplaint: 'Severe molar sensitivity',
        affectedTeeth: ['16', '26'],
        treatmentPlan: [
          { procedureName: 'Access opening', toothNumbers: ['16'], estimatedCost: 1500, estimatedDurationMinutes: 30, isRequired: true },
          { procedureName: 'Obturation', toothNumbers: ['16'], estimatedCost: 2000, estimatedDurationMinutes: 45, isRequired: true },
          { procedureName: 'Optional radiograph', toothNumbers: ['16'], estimatedCost: 500, estimatedDurationMinutes: 15, isRequired: false },
        ],
      },
    }, dentistActor);
    created.treatments.push(mainTreatment._id);
    // Link followUpAppt and rollback/cancel tests through Treatment followUpAppointmentId as needed
    mainTreatment = await treatmentService.updateTreatmentStatus(mainTreatment._id, 'planned', null, dentistActor, mainTreatment.version);
    await Treatment.updateOne({ _id: mainTreatment._id }, { $set: { followUpAppointmentId: followUpAppt._id } });
    mainTreatment = await Treatment.findById(mainTreatment._id);

    concurrentTreatment = await treatmentService.createTreatment({
      patientId: patient._id,
      dentistId: dentist._id,
      appointmentId: concurrentAppt1._id,
      dentalServiceId: service._id,
      payload: { treatmentTitle: 'Concurrent Session Test Treatment', chiefComplaint: 'Toothache', affectedTeeth: ['11'] },
    }, dentistActor);
    created.treatments.push(concurrentTreatment._id);
    await Treatment.updateOne({ _id: concurrentTreatment._id }, { $set: { followUpAppointmentId: concurrentAppt2._id } });

    secondTreatment = await treatmentService.createTreatment({
      patientId: patient._id,
      dentistId: dentist._id,
      appointmentId: secondTreatmentAppt._id,
      dentalServiceId: service._id,
      payload: {
        treatmentTitle: 'Second Treatment Independent Numbering',
        chiefComplaint: 'Caries check',
        affectedTeeth: ['21'],
        treatmentPlan: [{ procedureName: 'Filling', toothNumbers: ['21'], estimatedCost: 800, isRequired: true }],
      },
    }, dentistActor);
    created.treatments.push(secondTreatment._id);

    emptyTreatment = await treatmentService.createTreatment({
      patientId: patient._id,
      dentistId: dentist._id,
      appointmentId: emptyAppt._id,
      dentalServiceId: service._id,
      payload: { treatmentTitle: 'Empty Session Treatment', chiefComplaint: 'Routine check' },
    }, dentistActor);
    created.treatments.push(emptyTreatment._id);

    transferTreatment = await treatmentService.createTreatment({
      patientId: secondPatient._id,
      dentistId: dentist._id,
      appointmentId: transferAppt._id,
      dentalServiceId: service._id,
      payload: { treatmentTitle: 'Transfer Test Treatment', chiefComplaint: 'Sensitivity', affectedTeeth: ['36'] },
    }, dentistActor);
    created.treatments.push(transferTreatment._id);

    // Create permanent DentalChart for patient (used for FDI dentition compatibility & Chart non-mutation assertion)
    chart = await dentalChartService.createDentalChart({
      patientId: patient._id,
      dentitionType: 'permanent',
      teeth: [{ toothNumber: '16', presenceStatus: 'present', conditions: ['caries'] }],
      generalFindings: 'Initial baseline chart',
      changeReason: 'Step 7.5 baseline chart',
    }, dentistActor);
    created.charts.push(chart._id);

    databaseReady = true;
  } catch (setupError) {
    results.failed += 1;
    console.log(`FAIL: Treatment Session test setup - ${safeMessage(setupError)}`);
  }

  try {
    await test('1. Valid treatment session creation', async () => {
      const proc1 = mainTreatment.treatmentPlan[0]._id;
      session1 = await treatmentSessionService.createTreatmentSession({
        treatmentId: mainTreatment._id,
        patientId: patient._id,
        dentistId: dentist._id,
        appointmentId: mainAppt._id,
        sessionTitle: 'Visit 1 - Access Opening',
        sessionDate: new Date(),
        chiefComplaint: 'Throbbing pain in upper right molar',
        procedureIds: [proc1],
        treatedTeeth: ['16'],
        proceduresPerformed: [{ procedureId: proc1, toothNumbers: ['16'], observations: 'Canal located', durationMinutes: 30, cost: 1500 }],
        materialsUsed: [{ name: 'Lidocaine 2%', quantity: '1.8ml' }],
        clinicalObservations: 'Deep carious lesion exposing pulp.',
        clinicalFindings: 'Pulpitis noted on tooth 16.',
        clinicalNotes: 'PRIVATE SESSION CLINICAL NOTE',
        privateClinicalNotes: 'TOP SECRET PRIVATE STAFF NOTE',
        durationMinutes: 30,
        estimatedSessionCost: 1500,
        patientInstructions: 'Avoid chewing on right side.',
      }, dentistActor);
      created.sessions.push(session1._id);
      assert(session1 && session1._id, 'Session was not persisted.');
      assert(session1.status === 'draft', 'New session did not default to draft.');
      assert(session1.currency === 'INR', 'Currency did not default to INR.');
    });

    await test('2. Automatic unique session ID generation', async () => {
      assert(session1.sessionId && /^DENT-SES-\d{6}$/.test(session1.sessionId), `Unexpected sessionId format: ${session1.sessionId}`);
    });

    await test('3. Treatment-specific sequential numbering', async () => {
      session2 = await treatmentSessionService.createTreatmentSession({
        treatmentId: mainTreatment._id,
        appointmentId: followUpAppt._id,
        sessionTitle: 'Visit 2 - Follow-up Obturation',
        sessionDate: new Date(Date.now() + 60000),
        procedureIds: [mainTreatment.treatmentPlan[1]._id],
        treatedTeeth: ['16'],
        clinicalFindings: 'Canals dry and asymptomatic.',
        durationMinutes: 45,
        estimatedSessionCost: 2000,
      }, dentistActor);
      created.sessions.push(session2._id);
      assert(session1.sessionNumber === 1 && session2.sessionNumber === 2, `Expected 1 and 2, received ${session1.sessionNumber} and ${session2.sessionNumber}`);
      assert(session1.sessionId !== session2.sessionId, 'Global sessionId was not unique.');

      const otherTreatmentSession = await treatmentSessionService.createTreatmentSession({
        treatmentId: secondTreatment._id,
        appointmentId: secondTreatmentAppt._id,
        sessionTitle: 'Independent Treatment Session 1',
        sessionDate: new Date(),
        treatedTeeth: ['21'],
        clinicalFindings: 'Class III caries',
      }, dentistActor);
      created.sessions.push(otherTreatmentSession._id);
      assert(otherTreatmentSession.sessionNumber === 1, `Expected independent sessionNumber 1 for second treatment, got ${otherTreatmentSession.sessionNumber}`);
    });

    await test('4. Invalid treatment rejection', async () => {
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: new mongoose.Types.ObjectId(),
        appointmentId: unrelatedAppt._id,
      }, dentistActor), 404);
    });

    await test('5. Invalid patient rejection', async () => {
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        patientId: secondPatient._id,
        appointmentId: emptyTreatment.appointmentId,
      }, dentistActor), 400);
    });

    await test('6. Invalid dentist rejection', async () => {
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        appointmentId: emptyTreatment.appointmentId,
      }, { _id: new mongoose.Types.ObjectId(), role: 'dentist' }), 403);

      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        appointmentId: emptyTreatment.appointmentId,
      }, secondDentistActor), 403);

      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        dentistId: secondDentist._id,
        appointmentId: emptyTreatment.appointmentId,
      }, dentistActor), 400);
    });

    await test('7. Invalid appointment rejection', async () => {
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        appointmentId: new mongoose.Types.ObjectId(),
      }, dentistActor), 404);

      await Treatment.updateOne({ _id: mainTreatment._id }, { $set: { followUpAppointmentId: pendingAppt._id } });
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: mainTreatment._id,
        appointmentId: pendingAppt._id,
      }, dentistActor), 400);
      await Treatment.updateOne({ _id: mainTreatment._id }, { $set: { followUpAppointmentId: followUpAppt._id } });
    });

    await test('8. Inactive patient or dentist rejection', async () => {
      await Dentist.updateOne({ _id: dentist._id }, { $set: { isActive: false } });
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        appointmentId: emptyTreatment.appointmentId,
      }, dentistActor), 403);
      await Dentist.updateOne({ _id: dentist._id }, { $set: { isActive: true } });

      await Patient.updateOne({ _id: patient._id }, { $set: { isActive: false } });
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        appointmentId: emptyTreatment.appointmentId,
      }, dentistActor), 400);
      await Patient.updateOne({ _id: patient._id }, { $set: { isActive: true } });
    });

    await test('9. Treatment and appointment relationship mismatch', async () => {
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        appointmentId: unrelatedAppt._id,
      }, dentistActor), 400);
    });

    await test('10. Duplicate appointment session prevention', async () => {
      await expectReject(() => treatmentSessionService.createTreatmentSession({
        treatmentId: mainTreatment._id,
        appointmentId: mainAppt._id,
      }, dentistActor), 409);
    });

    await test('11. Concurrent session number allocation', async () => {
      const outcomes = await Promise.allSettled([
        treatmentSessionService.createTreatmentSession({
          treatmentId: concurrentTreatment._id,
          appointmentId: concurrentAppt1._id,
          sessionDate: new Date(),
          clinicalFindings: 'Concurrent session A',
        }, dentistActor),
        treatmentSessionService.createTreatmentSession({
          treatmentId: concurrentTreatment._id,
          appointmentId: concurrentAppt2._id,
          sessionDate: new Date(Date.now() + 1000),
          clinicalFindings: 'Concurrent session B',
        }, dentistActor),
      ]);
      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled').map((o) => o.value);
      for (const doc of fulfilled) created.sessions.push(doc._id);
      assert(fulfilled.length === 2, `Expected both concurrent sessions to succeed safely; succeeded=${fulfilled.length}, errors=${outcomes.filter(o => o.status === 'rejected').map(o => safeMessage(o.reason)).join('; ')}`);
      const numbers = fulfilled.map((d) => d.sessionNumber).sort((a, b) => a - b);
      assert(numbers[0] === 1 && numbers[1] === 2, `Expected sequential numbers [1,2], got ${JSON.stringify(numbers)}`);
      assert(fulfilled[0].sessionId !== fulfilled[1].sessionId, 'Concurrent sessions received duplicate global sessionIds.');
    });

    await test('12. Valid FDI tooth validation', async () => {
      assert(ALL_FDI_NUMBERS.length === 52 && ALL_FDI_NUMBERS.every(isValidFdiNumber), 'All 52 FDI identifiers must be valid.');
      const updated = await treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        treatedTeeth: [' 16 ', '26'],
      }, dentistActor);
      session1 = updated;
      assert(session1.treatedTeeth[0] === '16' && session1.treatedTeeth[1] === '26', 'Normalized FDI tooth IDs were not saved.');
    });

    await test('13. Invalid FDI tooth rejection', async () => {
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        treatedTeeth: ['99'],
      }, dentistActor), 400);

      // Primary tooth '51' incompatible with patient's permanent DentalChart
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        treatedTeeth: ['51'],
      }, dentistActor), 400);
    });

    await test('14. Duplicate normalized tooth rejection', async () => {
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        treatedTeeth: [' 16 ', '16'],
      }, dentistActor), 400);
    });

    await test('15. Valid embedded procedure references', async () => {
      const updated = await treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        procedureIds: [mainTreatment.treatmentPlan[0]._id, mainTreatment.treatmentPlan[2]._id],
      }, dentistActor);
      session1 = updated;
      assert(session1.procedureIds.length === 2, 'Embedded treatment procedure IDs were not stored.');
    });

    await test('16. Invalid or unrelated procedure rejection', async () => {
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        procedureIds: [secondTreatment.treatmentPlan[0]._id],
      }, dentistActor), 400);

      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        procedureIds: [new mongoose.Types.ObjectId()],
      }, dentistActor), 400);

      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        procedureIds: [mainTreatment.treatmentPlan[0]._id, mainTreatment.treatmentPlan[0]._id],
      }, dentistActor), 400);
    });

    await test('17. Authorized session retrieval', async () => {
      const fetchedByDentist = await treatmentSessionService.getTreatmentSessionById(session1.sessionId, dentistActor);
      assert(fetchedByDentist.sessionId === session1.sessionId, 'Dentist could not retrieve session by sessionId.');
      const list = await treatmentSessionService.getSessionsByTreatment(mainTreatment.treatmentId, dentistActor);
      assert(list.sessions.length === 2, `Expected 2 sessions, found ${list.sessions.length}`);
    });

    await test('18. Empty session list handling', async () => {
      const emptyList = await treatmentSessionService.getSessionsByTreatment(emptyTreatment._id, dentistActor);
      assert(Array.isArray(emptyList.sessions) && emptyList.sessions.length === 0 && emptyList.total === 0, 'Empty session list was not returned safely.');
    });

    await test('19. Pagination and filtering', async () => {
      const page1 = await treatmentSessionService.getSessionsByTreatment(mainTreatment._id, dentistActor, {
        page: 1,
        limit: 1,
        status: 'draft',
        sortBy: 'sessionNumber',
        sortOrder: 'desc',
      });
      assert(page1.sessions.length === 1 && page1.sessions[0].sessionNumber === 2, 'Pagination/sorting returned incorrect page.');
      assert(page1.pagination.totalPages === 2 && page1.pagination.totalSessions === 2, 'Pagination metadata is incorrect.');
    });

    await test('20. Valid draft session update', async () => {
      const prevVersion = session1.version;
      session1 = await treatmentSessionService.updateTreatmentSession(session1._id, {
        version: prevVersion,
        observations: 'Updated pulp chamber observations.',
      }, dentistActor);
      assert(session1.version === prevVersion + 1 && session1.observations === 'Updated pulp chamber observations.', 'Draft session update failed.');
    });

    await test('21. Unauthorized dentist access rejection', async () => {
      await expectReject(() => treatmentSessionService.getTreatmentSessionById(session1._id, secondDentistActor), 403);
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        observations: 'Hijacked update',
      }, secondDentistActor), 403);

      // Transfer test & historical authorship preservation
      const preTransferSession = await treatmentSessionService.createTreatmentSession({
        treatmentId: transferTreatment._id,
        appointmentId: transferAppt._id,
        sessionDate: new Date(),
        clinicalFindings: 'Pre-transfer findings',
      }, dentistActor);
      created.sessions.push(preTransferSession._id);
      await treatmentService.transferTreatment(transferTreatment._id, secondDentist._id, 'Care handover', adminActor, transferTreatment.version);
      await expectReject(() => treatmentSessionService.getTreatmentSessionById(preTransferSession._id, dentistActor), 403);
      const receivingView = await treatmentSessionService.getTreatmentSessionById(preTransferSession._id, secondDentistActor);
      assert(String(receivingView.dentistId) === String(dentist._id), 'Historical authorship dentistId was overwritten on transfer.');
      assert(String(receivingView.createdBy) === String(dentistUser._id), 'Historical createdBy authorship was lost.');
    });

    await test('22. Admin clinical modification restriction', async () => {
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        observations: 'Admin clinical edit',
      }, adminActor), 403);
      const adminView = await treatmentSessionService.getTreatmentSessionById(session1._id, adminActor);
      assert(!adminView.clinicalNotes && !adminView.privateClinicalNotes && !adminView.clinicalFindings, 'Admin view leaked private clinical details.');
    });

    await test('23. Receptionist clinical modification restriction', async () => {
      await expectReject(() => treatmentSessionService.updateSessionStatus(session1._id, 'in_progress', null, receptionistActor, session1.version), 403);
      const recView = await treatmentSessionService.getTreatmentSessionById(session1._id, receptionistActor);
      assert(!recView.clinicalNotes && !recView.clinicalFindings && !recView.observations, 'Receptionist view leaked clinical findings.');
    });

    await test('24. Patient ownership restriction', async () => {
      await expectReject(() => treatmentSessionService.getTreatmentSessionById(session1._id, secondPatientActor), 403);
      await expectReject(() => treatmentSessionService.getSessionsByTreatment(mainTreatment._id, secondPatientActor), 403);
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        patientInstructions: 'Patient tampering',
      }, patientActor), 403);
    });

    await test('25. Valid status transitions', async () => {
      session1 = await treatmentSessionService.updateSessionStatus(session1._id, 'in_progress', null, dentistActor, session1.version);
      assert(session1.status === 'in_progress', 'draft -> in_progress failed.');
    });

    await test('26. Invalid status transition rejection', async () => {
      await expectReject(() => treatmentSessionService.updateSessionStatus(session1._id, 'completed', null, dentistActor, session1.version), 422);
    });

    await test('27. Cancellation reason validation', async () => {
      await Treatment.updateOne({ _id: emptyTreatment._id }, { $set: { followUpAppointmentId: cancelAppt._id } });
      cancelSession = await treatmentSessionService.createTreatmentSession({
        treatmentId: emptyTreatment._id,
        appointmentId: cancelAppt._id,
        sessionDate: new Date(),
        clinicalFindings: 'Cancellation test session',
      }, dentistActor);
      created.sessions.push(cancelSession._id);

      await expectReject(() => treatmentSessionService.updateSessionStatus(cancelSession._id, 'cancelled', '', dentistActor, cancelSession.version), 400);
      cancelSession = await treatmentSessionService.updateSessionStatus(cancelSession._id, 'cancelled', 'Patient rescheduled', dentistActor, cancelSession.version);
      assert(cancelSession.status === 'cancelled' && cancelSession.cancellationReason === 'Patient rescheduled', 'Cancellation metadata missing.');
      await expectReject(() => treatmentSessionService.updateSessionStatus(cancelSession._id, 'in_progress', null, dentistActor, cancelSession.version), 422);
    });

    await test('28. Valid session finalization', async () => {
      const chartBefore = await DentalChart.findById(chart._id).lean();
      session1 = await treatmentSessionService.finalizeTreatmentSession(session1._id, {
        version: session1.version,
        sessionOutcome: 'Access opening completed smoothly.',
        completedProcedureIds: [mainTreatment.treatmentPlan[0]._id],
        completeAppointment: false,
      }, dentistActor);
      assert(session1.status === 'completed' && session1.signedBy && session1.signedAt, 'Finalization did not set completed/signed metadata.');
      const chartAfter = await DentalChart.findById(chart._id).lean();
      assert(chartAfter.version === chartBefore.version, 'Session finalization unexpectedly modified DentalChart.');
    });

    await test('29. Duplicate finalization prevention', async () => {
      await expectReject(() => treatmentSessionService.finalizeTreatmentSession(session1._id, {
        version: session1.version,
        sessionOutcome: 'Duplicate finalize attempt',
      }, dentistActor), 409);
    });

    await test('30. Finalized record immutability', async () => {
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session1._id, {
        version: session1.version,
        clinicalFindings: 'Overwrite finalized clinical findings',
      }, dentistActor), 409);
      await expectReject(() => treatmentSessionService.updateSessionStatus(session1._id, 'draft', null, dentistActor, session1.version), 422);
    });

    await test('31. Clinical amendment creation and immutability', async () => {
      const originalOutcome = session1.sessionOutcome;
      session1 = await treatmentSessionService.addSessionAmendment(session1._id, {
        version: session1.version,
        reason: 'Clarify canal length measurement',
        clinicalInformation: 'Distobuccal canal working length verified at 19.5mm.',
      }, dentistActor);
      assert(session1.amendments.length === 1, 'Amendment was not appended.');
      assert(session1.sessionOutcome === originalOutcome, 'Finalized clinical outcome was overwritten during amendment.');
      assert(session1.amendments[0].amendmentId.startsWith('AMD-'), 'Unique amendmentId was not generated.');

      // Direct schema-level immutability check
      const loadedDoc = await TreatmentSession.findById(session1._id);
      loadedDoc.amendments[0].clinicalInformation = 'Tampered amendment';
      await expectReject(() => loadedDoc.save(), null, 'Existing amendment accepted mutation on save.');
    });

    await test('32. Explicit procedure completion and progress calculation', async () => {
      const refreshedTreatment = await Treatment.findById(mainTreatment._id);
      const proc1 = refreshedTreatment.treatmentPlan[0];
      const proc2 = refreshedTreatment.treatmentPlan[1];
      const proc3 = refreshedTreatment.treatmentPlan[2];
      assert(proc1.status === 'completed', 'Explicitly completed procedure was not marked completed.');
      assert(proc2.status === 'planned' && proc3.status === 'planned', 'Uncompleted procedures were automatically completed.');
      assert(refreshedTreatment.progressPercentage === 50, `Expected progressPercentage 50, got ${refreshedTreatment.progressPercentage}`);
      assert(refreshedTreatment.status !== 'completed', 'Treatment status was automatically completed.');
    });

    await test('33. Session cost and duration validation', async () => {
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session2._id, {
        version: session2.version,
        estimatedSessionCost: -50,
      }, dentistActor), 400);
      await expectReject(() => treatmentSessionService.updateTreatmentSession(session2._id, {
        version: session2.version,
        durationMinutes: -10,
      }, dentistActor), 400);
    });

    await test('34. Explicit appointment completion and rollback', async () => {
      // Finalize session2 WITH completeAppointment: true
      session2 = await treatmentSessionService.finalizeTreatmentSession(session2._id, {
        version: session2.version,
        sessionOutcome: 'Obturation completed.',
        completeAppointment: true,
      }, dentistActor);
      const apptAfter = await Appointment.findById(followUpAppt._id).lean();
      assert(apptAfter.status === 'completed' && apptAfter.completedAt, 'Explicit appointment completion failed.');

      // Verify rollback when appointment completion fails inside finalization
      const rollbackApptDoc = await createSyntheticAppointment(patient, dentist, admin, service, 26, 'checked_in', 'Follow-up');
      await Treatment.updateOne({ _id: secondTreatment._id }, { $set: { followUpAppointmentId: rollbackApptDoc._id } });
      errorTestSession = await treatmentSessionService.createTreatmentSession({
        treatmentId: secondTreatment._id,
        appointmentId: rollbackApptDoc._id,
        sessionDate: new Date(),
        clinicalFindings: 'Rollback appointment finalization check',
      }, dentistActor);
      created.sessions.push(errorTestSession._id);
      await Appointment.updateOne({ _id: rollbackApptDoc._id }, { $set: { status: 'cancelled' } });
      await expectReject(() => treatmentSessionService.finalizeTreatmentSession(errorTestSession._id, {
        version: errorTestSession.version,
        sessionOutcome: 'Should fail and roll back',
        completeAppointment: true,
      }, dentistActor), 422);
      const sessionAfterRollback = await TreatmentSession.findById(errorTestSession._id).lean();
      assert(sessionAfterRollback.status === 'draft', 'Session finalization did not roll back when appointment completion failed.');
    });

    await test('35. Follow-up information validation', async () => {
      await expectReject(() => treatmentSessionService.updateTreatmentSession(errorTestSession._id, {
        version: errorTestSession.version,
        followUpRequired: false,
        followUpDate: new Date(Date.now() + 86400000),
      }, dentistActor), 400);

      await expectReject(() => treatmentSessionService.updateTreatmentSession(errorTestSession._id, {
        version: errorTestSession.version,
        followUpRequired: true,
        followUpDate: new Date(Date.now() - 10 * 86400000),
        followUpReason: 'Past date check',
      }, dentistActor), 400);

      errorTestSession = await treatmentSessionService.updateTreatmentSession(errorTestSession._id, {
        version: errorTestSession.version,
        followUpRequired: true,
        followUpDate: new Date(Date.now() + 5 * 86400000),
        followUpReason: 'Crown preparation review',
        followUpInstructions: 'Return in 5 days.',
      }, dentistActor);
      assert(errorTestSession.followUpRequired === true && errorTestSession.followUpReason === 'Crown preparation review', 'Valid follow-up fields were not persisted.');
    });

    await test('36. Immutable patient release snapshots', async () => {
      session1 = await treatmentSessionService.releaseTreatmentSession(session1._id, {
        version: session1.version,
        releaseReason: 'Patient requested visit summary',
      }, dentistActor);
      const firstSnapshot = session1.patientReleaseSnapshots[0].snapshot;
      session1 = await treatmentSessionService.addSessionAmendment(session1._id, {
        version: session1.version,
        reason: 'Post-release internal clarification',
        clinicalInformation: 'Radiograph archived.',
      }, dentistActor);
      const patientView = await treatmentSessionService.getTreatmentSessionById(session1._id, patientActor);
      assert(patientView.snapshot.amendments.length === firstSnapshot.amendments.length, 'Post-release amendment altered historical release snapshot.');

      // Test safe patient-facing behavior when released session is marked entered_in_error
      session2 = await treatmentSessionService.releaseTreatmentSession(session2._id, {
        version: session2.version,
        releaseReason: 'Release before error discovery',
      }, dentistActor);
      session2 = await treatmentSessionService.updateSessionStatus(session2._id, 'entered_in_error', 'Recorded under wrong visit chart', dentistActor, session2.version);
      const invalidatedView = await treatmentSessionService.getTreatmentSessionById(session2._id, patientActor);
      assert(invalidatedView.status === 'entered_in_error' && invalidatedView.invalidated === true && invalidatedView.snapshot === null, 'Entered-in-error released session did not return safe invalidated state.');
      assert(!JSON.stringify(invalidatedView).includes('Recorded under wrong visit chart'), 'Staff enteredInErrorReason leaked to patient.');
    });

    await test('37. Unreleased session restrictions and clinical privacy', async () => {
      await expectReject(() => treatmentSessionService.getTreatmentSessionById(errorTestSession._id, patientActor), 404);
      const patientList = await treatmentSessionService.getSessionsByTreatment(mainTreatment._id, patientActor);
      assert(patientList.sessions.every((s) => s.releasedAt), 'Patient list included an unreleased session.');
      const serialized = JSON.stringify(patientList);
      assert(!serialized.includes('PRIVATE SESSION CLINICAL NOTE') && !serialized.includes('TOP SECRET PRIVATE STAFF NOTE'), 'Private clinical notes leaked to patient.');
    });

    await test('38. Audit creation and transaction rollback', async () => {
      await Treatment.updateOne({ _id: mainTreatment._id }, { $set: { followUpAppointmentId: rollbackAppt._id } });
      const originalAuditCreate = TreatmentAuditLog.create;
      try {
        TreatmentAuditLog.create = async function () {
          throw new Error('Synthetic audit failure for session rollback test');
        };
        await expectReject(() => treatmentSessionService.createTreatmentSession({
          treatmentId: mainTreatment._id,
          appointmentId: rollbackAppt._id,
          sessionDate: new Date(),
          clinicalFindings: 'Must roll back',
        }, dentistActor), null, 'Audit failure did not abort transaction.');
      } finally {
        TreatmentAuditLog.create = originalAuditCreate;
      }
      assert(await TreatmentSession.countDocuments({ appointmentId: rollbackAppt._id }) === 0, 'Aborted session creation persisted in database.');
    });

    await test('39. Optimistic concurrency and concurrent update safety', async () => {
      const staleVersion = errorTestSession.version - 1;
      await expectReject(() => treatmentSessionService.updateTreatmentSession(errorTestSession._id, {
        version: staleVersion,
        observations: 'Stale version write',
      }, dentistActor), 409);

      const currentVersion = errorTestSession.version;
      const concurrent = await Promise.allSettled([
        treatmentSessionService.updateTreatmentSession(errorTestSession._id, { version: currentVersion, observations: 'Concurrent A' }, dentistActor),
        treatmentSessionService.updateTreatmentSession(errorTestSession._id, { version: currentVersion, observations: 'Concurrent B' }, dentistActor),
      ]);
      const wins = concurrent.filter((c) => c.status === 'fulfilled');
      const conflicts = concurrent.filter((c) => c.status === 'rejected' && (c.reason?.statusCode === 409));
      assert(wins.length === 1 && conflicts.length === 1, `Expected 1 win and 1 409 conflict, got ${wins.length} wins / ${conflicts.length} conflicts.`);
    });
  } finally {
    await test('40. Synthetic-record cleanup verification, including partial setup failure', async () => {
      await cleanup();
    }, mongoose.connection.readyState === 1);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  console.log(`\nTreatment Session summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = results.failed ? 1 : 0;
}

main().catch(async (error) => {
  results.failed += 1;
  console.log(`FAIL: Treatment Session test harness - ${safeMessage(error)}`);
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  console.log(`\nTreatment Session summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = 1;
});
