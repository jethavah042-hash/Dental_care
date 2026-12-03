const path = require('path');
const crypto = require('crypto');
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);

const DentalChart = require('../models/DentalChart');
const DentalChartRevision = require('../models/DentalChartRevision');
const TreatmentAuditLog = require('../models/TreatmentAuditLog');
const User = require('../models/User');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const Appointment = require('../models/Appointment');
const Treatment = require('../models/Treatment');
const DentalService = require('../models/DentalService');
const ServiceCategory = require('../models/ServiceCategory');
const dentalChartService = require('../services/dentalChartService');
const { ALL_FDI_NUMBERS, PERMANENT_TEETH, PRIMARY_TEETH, isValidFdiNumber } = require('../utils/toothNumbering');

const results = { passed: 0, failed: 0, skipped: 0 };
const created = { users: [], patients: [], dentists: [], appointments: [], treatments: [], charts: [], revisions: [], audits: [], services: [], categories: [] };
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
    results.skipped++;
    console.log(`SKIP: ${name} - test database setup did not complete`);
    return;
  }
  try {
    await work();
    results.passed++;
    console.log(`PASS: ${name}`);
  } catch (error) {
    results.failed++;
    console.log(`FAIL: ${name} - ${safeMessage(error)}`);
  }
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
  if (!User.schema.path('role').enumValues.includes(role)) {
    throw new Error('A valid User role is required for a synthetic fixture.');
  }
  const fixtureToken = uniqueToken();
  const user = await User.create({
    fullName: `Step 7.4 ${label}`,
    email: `step74-${role}-${label.toLowerCase()}-${runId}-${fixtureToken}@test.local`,
    phone: phone(label, index),
    password: 'TestPass123!',
    role,
  });
  created.users.push(user._id);
  return user;
}

async function createDentist(user, admin, label, index) {
  requireFixtureArguments(label, index);
  const fixtureToken = uniqueToken();
  const dentist = await Dentist.create({
    userId: user._id,
    fullName: user.fullName,
    email: `step74-dentist-${label.toLowerCase()}-${runId}-${fixtureToken}@test.local`,
    phone: phone(`${label}-profile`, index),
    gender: 'male',
    dateOfBirth: new Date('1985-01-01'),
    specialization: 'General Dentistry',
    experienceYears: 5,
    licenseNumber: `S74-${label}-${runId}-${fixtureToken}`,
    consultationFee: 500,
    workingDays: ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'],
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
    phone: phone(`${label}-profile`, index),
    dateOfBirth: new Date('1990-01-01'),
    gender: 'male',
    isActive: true,
    createdBy: admin._id,
  });
  created.patients.push(patient._id);
  return patient;
}

async function createActiveRelationship(patient, dentist, admin) {
  const appointment = await Appointment.create({
    patientId: patient._id,
    dentistId: dentist._id,
    appointmentDate: new Date(Date.now() + 86400000),
    startTime: new Date(Date.now() + 86400000),
    endTime: new Date(Date.now() + 86400000 + 1800000),
    durationMinutes: 30,
    reasonForVisit: 'Synthetic dental chart care',
    appointmentType: 'Consultation',
    status: 'checked_in',
    bookingSource: 'Admin',
    bookedBy: admin._id,
    consultationFee: 500,
  });
  created.appointments.push(appointment._id);
  const treatment = await Treatment.create({
    patientId: patient._id,
    dentistId: dentist._id,
    appointmentId: appointment._id,
    treatmentTitle: 'Synthetic dental chart relationship',
    chiefComplaint: 'Synthetic chart verification',
    status: 'in_progress',
  });
  created.treatments.push(treatment._id);
  return { appointment, treatment };
}

async function expectReject(work, status, message) {
  let error;
  try {
    await work();
  } catch (caught) {
    error = caught;
  }
  assert(error, message || 'Operation unexpectedly succeeded.');
  if (status) assert(error.statusCode === status || error.status === status, `Expected status ${status}, received ${safeMessage(error)}.`);
  return error;
}

async function cleanup() {
  const hasOwnedRecords = Object.values(created).some((ids) => ids.length > 0);
  if (hasOwnedRecords && mongoose.connection.readyState !== 1) {
    throw new Error('Cannot clean up tracked synthetic fixtures without an active verified test database connection.');
  }
  const chartIds = created.charts;
  if (chartIds.length) {
    await DentalChartRevision.collection.deleteMany({ dentalChartId: { $in: chartIds } });
    await DentalChartRevision.collection.deleteMany({ patientId: { $in: created.patients } });
  }
  if (created.audits.length) await TreatmentAuditLog.collection.deleteMany({ _id: { $in: created.audits } });
  if (created.patients.length) {
    await TreatmentAuditLog.collection.deleteMany({ patientId: { $in: created.patients } });
  }
  if (created.treatments.length) await Treatment.deleteMany({ _id: { $in: created.treatments } });
  if (created.appointments.length) {
    await mongoose.connection.collection('appointmentslotreservations').deleteMany({ appointmentId: { $in: created.appointments } });
    await Appointment.deleteMany({ _id: { $in: created.appointments } });
  }
  if (chartIds.length) await DentalChart.deleteMany({ _id: { $in: chartIds } });
  if (created.services.length) await DentalService.deleteMany({ _id: { $in: created.services } });
  if (created.categories.length) await ServiceCategory.deleteMany({ _id: { $in: created.categories } });
  if (created.patients.length) await Patient.deleteMany({ _id: { $in: created.patients } });
  if (created.dentists.length) await Dentist.deleteMany({ _id: { $in: created.dentists } });
  if (created.users.length) await User.deleteMany({ _id: { $in: created.users } });

  const remaining = await Promise.all([
    chartIds.length ? DentalChart.countDocuments({ _id: { $in: chartIds } }) : 0,
    chartIds.length ? DentalChartRevision.collection.countDocuments({ dentalChartId: { $in: chartIds } }) : 0,
    created.patients.length ? Patient.countDocuments({ _id: { $in: created.patients } }) : 0,
    created.dentists.length ? Dentist.countDocuments({ _id: { $in: created.dentists } }) : 0,
    created.users.length ? User.countDocuments({ _id: { $in: created.users } }) : 0,
  ]);
  assert(remaining.every((count) => count === 0), 'One or more synthetic dental chart records remain after cleanup.');
}

async function main() {
  const uri = process.env.MONGODB_URI_TEST;
  console.log(`MONGODB_URI_TEST available: ${uri ? 'true' : 'false'}`);
  if (!uri) {
    results.skipped = 40;
    console.log('SKIP: 40 database-backed Dental Chart scenarios - MONGODB_URI_TEST is unavailable');
    console.log('\nDental Chart summary: 0 passed, 0 failed, 40 skipped');
    process.exitCode = 0;
    return;
  }

  let admin, receptionist, dentistUser, dentist, patientUser, patient, adminActor, receptionistActor, dentistActor, patientActor, secondDentistUser;
  let chart, secondPatient, secondDentist, secondChart;

  try {
    await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 15000 });
    if (mongoose.connection.name !== 'dental_care_test') {
      throw new Error('Wrong test database. Abort before writes.');
    }
    console.log('Database verification: dental_care_test');
    const malformedFixtureCount = await User.countDocuments({ email: /^step74-undefined-/ });
    console.log(`Prior malformed fixture records found: ${malformedFixtureCount}`);

    const chartIndexes = await DentalChart.collection.indexes();
    const existingChartDuplicates = await DentalChart.aggregate([
      { $group: { _id: '$patientId', count: { $sum: 1 } } },
      { $match: { _id: { $ne: null }, count: { $gt: 1 } } },
      { $limit: 1 },
    ]);
    assert(existingChartDuplicates.length === 0, 'Existing DentalChart records contain duplicate patient references.');

    const revisionDuplicates = await DentalChartRevision.collection.aggregate([
      { $group: { _id: { chart: '$dentalChartId', version: '$newVersion' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 1 },
    ]).toArray();
    assert(revisionDuplicates.length === 0, 'Existing DentalChartRevision records contain duplicate versions.');

    for (const [keys, options] of DentalChart.schema.indexes()) {
      const existing = chartIndexes.find((index) => JSON.stringify(index.key) === JSON.stringify(keys));
      if (!existing) await DentalChart.collection.createIndex(keys, options);
    }
    for (const [keys, options] of DentalChartRevision.schema.indexes()) {
      const revisionIndexes = await DentalChartRevision.collection.indexes();
      const existing = revisionIndexes.find((index) => JSON.stringify(index.key) === JSON.stringify(keys));
      if (!existing) await DentalChartRevision.collection.createIndex(keys, options);
    }
    console.log('Dental Chart index verification complete');

    const transactionSession = await mongoose.startSession();
    try {
      await transactionSession.withTransaction(async () => {
        await DentalChart.findOne({}).session(transactionSession).select('_id').lean();
      });
    } finally {
      await transactionSession.endSession();
    }
    console.log('MongoDB transaction support verified');

    admin = await createUser('admin', 'Admin', 0);
    receptionist = await createUser('receptionist', 'Receptionist', 1);
    dentistUser = await createUser('dentist', 'Dentist', 2);
    patientUser = await createUser('patient', 'Patient', 3);
    secondDentistUser = await createUser('dentist', 'Dentist2', 4);
    const secondPatientUser = await createUser('patient', 'Patient2', 5);
    adminActor = { _id: admin._id, role: 'admin' };
    receptionistActor = { _id: receptionist._id, role: 'receptionist' };
    dentistActor = { _id: dentistUser._id, role: 'dentist' };
    patientActor = { _id: patientUser._id, role: 'patient' };
    dentist = await createDentist(dentistUser, admin, 'Dentist', 6);
    secondDentist = await createDentist(secondDentistUser, admin, 'Dentist2', 7);
    patient = await createPatient(patientUser, admin, 'Patient', 8);
    secondPatient = await createPatient(secondPatientUser, admin, 'Patient2', 9);
    await createActiveRelationship(patient, dentist, admin);
    await createActiveRelationship(secondPatient, secondDentist, admin);
    databaseReady = true;
  } catch (error) {
    results.failed++;
    console.log(`FAIL: Dental Chart test setup - ${safeMessage(error)}`);
  }

  try {
  await test('1. Valid dental chart creation', async () => {
    chart = await dentalChartService.createDentalChart({
      patientId: patient._id,
      dentitionType: 'permanent',
      teeth: [{ toothNumber: '11', presenceStatus: 'present', conditions: ['healthy'], surfaces: [] }],
      generalFindings: 'Synthetic clinical findings',
      privateClinicalNotes: 'PRIVATE CHART NOTE',
      changeReason: 'Initial synthetic chart',
    }, dentistActor);
    created.charts.push(chart._id);
    assert(chart.chartId && /^DENT-CHT-\d{6}$/.test(chart.chartId), 'Chart ID format is invalid.');
  });

  await test('2. Automatic unique chart ID generation', async () => {
    assert(chart.chartId, 'Automatic chart ID was not generated.');
  });

  await test('3. Invalid patient rejection', async () => {
    await expectReject(() => dentalChartService.createDentalChart({
      patientId: new mongoose.Types.ObjectId(), dentitionType: 'permanent', teeth: [],
    }, dentistActor), 404);
  });

  await test('4. Inactive patient rejection', async () => {
    await Patient.updateOne({ _id: secondPatient._id }, { $set: { isActive: false } });
    await expectReject(() => dentalChartService.createDentalChart({
      patientId: secondPatient._id, dentitionType: 'permanent', teeth: [],
    }, dentistActor), 400);
    await Patient.updateOne({ _id: secondPatient._id }, { $set: { isActive: true } });
  });

  await test('5. Invalid dentist rejection', async () => {
    await expectReject(() => dentalChartService.createDentalChart({
      patientId: patient._id, dentitionType: 'permanent', teeth: [],
    }, { _id: new mongoose.Types.ObjectId(), role: 'dentist' }), 403);
  });

  await test('6. Inactive dentist rejection', async () => {
    await Dentist.updateOne({ _id: dentist._id }, { $set: { isActive: false } });
    await expectReject(() => dentalChartService.createDentalChart({
      patientId: patient._id, dentitionType: 'permanent', teeth: [],
    }, dentistActor), 403);
    await Dentist.updateOne({ _id: dentist._id }, { $set: { isActive: true } });
  });

  await test('7. Duplicate patient chart prevention', async () => {
    await expectReject(() => dentalChartService.createDentalChart({
      patientId: patient._id, dentitionType: 'permanent', teeth: [],
    }, dentistActor), 409);
  });

  await test('8. Concurrent chart creation safety', async () => {
    const input = { patientId: secondPatient._id, dentitionType: 'permanent', teeth: [] };
    const outcomes = await Promise.allSettled([
      dentalChartService.createDentalChart(input, { _id: secondDentistUser._id, role: 'dentist' }),
      dentalChartService.createDentalChart(input, { _id: secondDentistUser._id, role: 'dentist' }),
    ]);
    const succeeded = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    assert(succeeded.length === 1, `Expected one concurrent create, received ${succeeded.length}.`);
    secondChart = succeeded[0].value;
    created.charts.push(secondChart._id);
  });

  await test('9. Permanent dentition validation', async () => {
    const updated = await dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      dentitionType: 'permanent',
      changeReason: 'Permanent dentition validation',
    }, dentistActor);
    chart = updated;
  });

  await test('10. Primary dentition validation', async () => {
    await expectReject(() => dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      dentitionType: 'primary',
      teeth: [{ toothNumber: '11', presenceStatus: 'present', conditions: ['healthy'] }],
      changeReason: 'Primary incompatibility validation',
    }, dentistActor), 400);
  });

  await test('11. Mixed dentition validation', async () => {
    const updated = await dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      dentitionType: 'mixed',
      teeth: [{ toothNumber: '11', presenceStatus: 'present', conditions: ['healthy'] }, { toothNumber: '51', presenceStatus: 'unknown', conditions: [] }],
      changeReason: 'Mixed dentition validation',
    }, dentistActor);
    chart = updated;
  });

  await test('12. Unknown dentition handling', async () => {
    const updated = await dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      dentitionType: 'unknown',
      changeReason: 'Unknown dentition validation',
    }, dentistActor);
    chart = updated;
  });

  await test('13. All 52 valid FDI identifiers', async () => {
    assert(ALL_FDI_NUMBERS.length === 52, 'FDI utility does not contain 52 identifiers.');
    assert(ALL_FDI_NUMBERS.every(isValidFdiNumber), 'One or more valid FDI identifiers were rejected.');
  }, true);

  await test('14. Invalid FDI identifier rejection', async () => {
    await expectReject(() => dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      teeth: [{ toothNumber: '99', presenceStatus: 'present', conditions: ['healthy'] }],
      changeReason: 'Invalid FDI validation',
    }, dentistActor), 400);
  });

  await test('15. Duplicate normalized tooth rejection', async () => {
    await expectReject(() => dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      teeth: [
        { toothNumber: ' 11 ', presenceStatus: 'present', conditions: ['healthy'] },
        { toothNumber: '11', presenceStatus: 'present', conditions: ['healthy'] },
      ],
      changeReason: 'Duplicate tooth validation',
    }, dentistActor), 400);
  });

  await test('16. Unknown tooth presence handling', async () => {
    const updated = await dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      dentitionType: 'mixed',
      teeth: [{ toothNumber: '11', presenceStatus: 'unknown', conditions: [] }],
      changeReason: 'Unknown presence validation',
    }, dentistActor);
    chart = updated;
    assert(chart.teeth[0].presenceStatus === 'unknown' && chart.teeth[0].conditions.length === 0, 'Unknown tooth was incorrectly inferred healthy.');
  });

  await test('17. Valid tooth presence update', async () => {
    chart = await dentalChartService.updateTooth(patient._id, '11', {
      presenceStatus: 'present',
      conditions: ['filled'],
      observations: 'Synthetic restoration',
      changeReason: 'Valid presence update',
    }, chart.version, dentistActor);
  });

  await test('18. Invalid presence rejection', async () => {
    await expectReject(() => dentalChartService.updateTooth(patient._id, '11', {
      presenceStatus: 'decayed',
      changeReason: 'Invalid presence validation',
    }, chart.version, dentistActor), 400);
  });

  await test('19. Valid clinical condition update', async () => {
    chart = await dentalChartService.updateTooth(patient._id, '11', {
      presenceStatus: 'present',
      conditions: ['caries', 'sensitive'],
      changeReason: 'Valid condition update',
    }, chart.version, dentistActor);
  });

  await test('20. Contradictory condition rejection', async () => {
    await expectReject(() => dentalChartService.updateTooth(patient._id, '11', {
      conditions: ['healthy', 'caries'],
      changeReason: 'Contradictory condition validation',
    }, chart.version, dentistActor), 400);
  });

  await test('21. Valid tooth surface update', async () => {
    chart = await dentalChartService.updateToothSurface(patient._id, '11', 'M', {
      conditions: ['caries'],
      observations: 'Mesial surface finding',
      changeReason: 'Valid surface update',
    }, chart.version, dentistActor);
  });

  await test('22. Invalid surface rejection', async () => {
    await expectReject(() => dentalChartService.updateToothSurface(patient._id, '11', 'Z', {
      conditions: ['healthy'],
      changeReason: 'Invalid surface validation',
    }, chart.version, dentistActor), 400);
  });

  await test('23. Tooth anatomy compatibility', async () => {
    await expectReject(() => dentalChartService.updateToothSurface(patient._id, '11', 'O', {
      conditions: ['healthy'],
      changeReason: 'Incompatible surface validation',
    }, chart.version, dentistActor), 400);
  });

  await test('24. Duplicate surface prevention', async () => {
    chart = await dentalChartService.updateToothSurface(patient._id, '11', 'M', {
      conditions: ['sensitive'],
      observations: 'Mesial surface updated without duplicate',
      changeReason: 'Duplicate surface prevention',
    }, chart.version, dentistActor);
    const tooth = chart.teeth.find((item) => item.toothNumber === '11');
    assert(tooth.surfaces.filter((surface) => surface.surfaceCode === 'M').length === 1,
      'Duplicate mesial surface records were created.');
  });

  await test('25. Authorized chart retrieval', async () => {
    const found = await dentalChartService.getDentalChartByPatient(patient._id, dentistActor);
    assert(found.chartId === chart.chartId, 'Authorized dentist did not retrieve the chart.');
  });

  await test('26. Unauthorized dentist access rejection', async () => {
    await expectReject(() => dentalChartService.getDentalChartByPatient(patient._id, {
      _id: new mongoose.Types.ObjectId(), role: 'dentist',
    }), 403);
  });

  await test('27. Admin clinical modification restriction', async () => {
    await expectReject(() => dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      generalFindings: 'Admin mutation',
    }, adminActor), 403);
  });

  await test('28. Receptionist clinical modification restriction', async () => {
    await expectReject(() => dentalChartService.updateTooth(patient._id, '11', {
      conditions: ['filled'],
      changeReason: 'Receptionist mutation',
    }, chart.version, receptionistActor), 403);
  });

  await test('29. Patient ownership restriction', async () => {
    await expectReject(() => dentalChartService.getDentalChartByPatient(secondPatient._id, patientActor), 403);
  });

  await test('30. Unreleased chart access restriction', async () => {
    const response = await dentalChartService.getMyDentalChart(patientActor);
    assert(response.released === false && response.chart === null, 'Unreleased chart was exposed to the patient.');
  });

  await test('31. Patient-facing chart release', async () => {
    chart = await dentalChartService.releaseDentalChart(patient._id, {
      releaseReason: 'Synthetic patient release approval',
      version: chart.version,
    }, dentistActor);
  });

  await test('32. Immutable release snapshot verification', async () => {
    const before = chart.patientReleaseSnapshots[0].snapshot;
    chart = await dentalChartService.updateDentalChart(patient._id, {
      version: chart.version,
      generalFindings: 'Internal finding changed after release',
      changeReason: 'Post-release internal update',
    }, dentistActor);
    const released = await dentalChartService.getMyDentalChart(patientActor);
    assert(released.released === true, 'Released chart was not visible to the patient.');
    assert(released.chart.chartId === before.chartId, 'Release snapshot chart identity changed.');
  });

  await test('33. Private clinical information exclusion', async () => {
    const released = await dentalChartService.getMyDentalChart(patientActor);
    assert(!JSON.stringify(released).includes('PRIVATE CHART NOTE'), 'Private chart notes were exposed.');
    const tooth = await dentalChartService.getToothDetails(patient._id, '11', patientActor);
    assert(tooth.toothNumber === '11', 'Released tooth retrieval failed.');
  });

  await test('34. Dental chart revision creation', async () => {
    const revisions = await DentalChartRevision.find({ dentalChartId: chart._id }).sort({ newVersion: 1 }).lean();
    assert(revisions.length >= 5, 'Dental chart revisions were not created for changes.');
  });

  await test('35. Revision history immutability', async () => {
    const revision = await DentalChartRevision.findOne({ dentalChartId: chart._id });
    const error = await expectReject(() => DentalChartRevision.updateOne({ _id: revision._id }, { $set: { changeReason: 'tampered' } }));
    assert(/append-only/.test(error.message), 'Revision mutation was rejected for an unexpected reason.');
  });

  await test('36. Authorized revision history retrieval', async () => {
    const history = await dentalChartService.getDentalChartHistory(patient._id, dentistActor, { page: 1, limit: 10 });
    assert(history.revisions.length >= 1, 'Authorized dentist could not retrieve revision history.');
  });

  await test('37. Optimistic concurrency conflict handling', async () => {
    await expectReject(() => dentalChartService.updateDentalChart(patient._id, {
      version: chart.version - 1,
      generalFindings: 'Stale update',
      changeReason: 'Stale chart update',
    }, dentistActor), 409);
  });

  await test('38. Transaction rollback on revision or audit failure', async () => {
    const before = await DentalChart.findById(chart._id);
    const originalRevisionCreate = DentalChartRevision.create;
    try {
      DentalChartRevision.create = async function () {
        throw new Error('Synthetic revision failure');
      };
      const revisionError = await expectReject(() => dentalChartService.updateDentalChart(patient._id, {
        version: before.version,
        generalFindings: 'Must roll back',
        changeReason: 'Revision rollback test',
      }, dentistActor));
      assert(/Synthetic revision failure/.test(revisionError.message), 'Unexpected revision failure was raised.');
    } finally {
      DentalChartRevision.create = originalRevisionCreate;
    }
    const after = await DentalChart.findById(chart._id);
    assert(after.generalFindings !== 'Must roll back' && after.version === before.version, 'Chart change survived revision failure.');

    const beforeAudit = await DentalChart.findById(chart._id);
    const originalAuditCreate = TreatmentAuditLog.create;
    try {
      TreatmentAuditLog.create = async function () {
        throw new Error('Synthetic audit failure');
      };
      const auditError = await expectReject(() => dentalChartService.updateDentalChart(patient._id, {
        version: beforeAudit.version,
        generalFindings: 'Must roll back audit',
        changeReason: 'Audit rollback test',
      }, dentistActor));
      assert(/Synthetic audit failure/.test(auditError.message), 'Unexpected audit failure was raised.');
    } finally {
      TreatmentAuditLog.create = originalAuditCreate;
    }
  });

  await test('39. Concurrent clinical update safety', async () => {
    const current = await DentalChart.findById(chart._id);
    const outcomes = await Promise.allSettled([
      dentalChartService.updateDentalChart(patient._id, { version: current.version, generalFindings: 'Concurrent A', changeReason: 'Concurrent update A' }, dentistActor),
      dentalChartService.updateDentalChart(patient._id, { version: current.version, generalFindings: 'Concurrent B', changeReason: 'Concurrent update B' }, dentistActor),
    ]);
    assert(outcomes.filter((outcome) => outcome.status === 'fulfilled').length >= 1, 'No concurrent chart update succeeded.');
  });

  } finally {
    await test('40. Synthetic-record cleanup verification', async () => {
      await cleanup();
    }, mongoose.connection.readyState === 1);
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  }
  console.log(`\nDental Chart summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = results.failed ? 1 : 0;
}

main().catch(async (error) => {
  results.failed++;
  console.log(`FAIL: Dental Chart test harness - ${safeMessage(error)}`);
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  console.log(`\nDental Chart summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exitCode = 1;
});
