const path = require('path');
const dns = require('dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
dns.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1']);
process.env.NODE_ENV = 'test';

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);

const ServiceCategory = require('../models/ServiceCategory');
const DentalService = require('../models/DentalService');
const User = require('../models/User');
const Dentist = require('../models/Dentist');
const Patient = require('../models/Patient');
const Appointment = require('../models/Appointment');
const AppointmentSlotReservation = require('../models/AppointmentSlotReservation');
const categoryService = require('../services/serviceCategoryService');
const dentalService = require('../services/dentalServiceService');
const appointmentService = require('../services/appointmentService');
const { authorizeRoles } = require('../middleware/authMiddleware');

const results = { passed: 0, failed: 0, skipped: 0 };
const createdIds = {};

function pass(name, detail = '') {
  results.passed++;
  console.log(`PASS: ${name}${detail ? ` - ${detail}` : ''}`);
}

function fail(name, error) {
  results.failed++;
  console.log(`FAIL: ${name} - ${error?.message || String(error)}`);
}

function skip(name, reason) {
  results.skipped++;
  console.log(`SKIP: ${name} - ${reason}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function cleanup() {
  const deletions = [];
  let ownedAppointmentIds = [];
  if (createdIds.patient && createdIds.service) {
    const appointments = await Appointment.find({
      patientId: createdIds.patient,
      dentalServiceId: createdIds.service,
    }).select('_id').lean();
    ownedAppointmentIds = appointments.map((appointment) => appointment._id);
    if (ownedAppointmentIds.length) {
      deletions.push(
        AppointmentSlotReservation.deleteMany({ appointmentId: { $in: ownedAppointmentIds } }),
        Appointment.deleteMany({ _id: { $in: ownedAppointmentIds } })
      );
    }
  }
  if (createdIds.patient) deletions.push(Patient.deleteOne({ _id: createdIds.patient }));
  if (createdIds.dentist) deletions.push(Dentist.deleteOne({ _id: createdIds.dentist }));
  if (createdIds.users?.length) deletions.push(User.deleteMany({ _id: { $in: createdIds.users } }));
  if (createdIds.service) deletions.push(DentalService.deleteOne({ _id: createdIds.service }));
  if (createdIds.category) deletions.push(ServiceCategory.deleteOne({ _id: createdIds.category }));
  if (deletions.length) await Promise.all(deletions);

  const [remainingAppointments, remainingReservations, remainingPatient, remainingDentist, remainingUsers, remainingService, remainingCategory] = await Promise.all([
    ownedAppointmentIds.length ? Appointment.countDocuments({ _id: { $in: ownedAppointmentIds } }) : 0,
    ownedAppointmentIds.length ? AppointmentSlotReservation.countDocuments({ appointmentId: { $in: ownedAppointmentIds } }) : 0,
    createdIds.patient ? Patient.countDocuments({ _id: createdIds.patient }) : 0,
    createdIds.dentist ? Dentist.countDocuments({ _id: createdIds.dentist }) : 0,
    createdIds.users?.length ? User.countDocuments({ _id: { $in: createdIds.users } }) : 0,
    createdIds.service ? DentalService.countDocuments({ _id: createdIds.service }) : 0,
    createdIds.category ? ServiceCategory.countDocuments({ _id: createdIds.category }) : 0,
  ]);
  assert(
    [remainingAppointments, remainingReservations, remainingPatient, remainingDentist, remainingUsers, remainingService, remainingCategory]
      .every((count) => count === 0),
    'One or more synthetic Phase 6 test records were not cleaned up'
  );
  pass('Synthetic test record cleanup verification');
}

async function run() {
  const uri = process.env.MONGODB_URI_TEST;
  if (!uri) {
    skip('Database tests', 'MONGODB_URI_TEST is not set');
  }

  // Model validation tests do not write data.
  try {
    const dummy = new mongoose.Types.ObjectId();
    const category = new ServiceCategory({
      categoryName: 'Phase 6 Model Validation',
      isActive: true,
    });
    assert(category.categoryName === 'Phase 6 Model Validation', 'Category model fields were not applied');
    assert(ServiceCategory.schema.path('categoryId') && ServiceCategory.schema.path('slug'), 'Category unique identifiers are missing');
    pass('Category model shape validation');

    const service = new DentalService({
      serviceName: 'Phase 6 Model Service',
      categoryId: dummy,
      shortDescription: 'Model validation only',
      description: 'Model validation only',
      price: 1500,
      durationMinutes: 45,
    });
    assert(service.serviceName === 'Phase 6 Model Service', 'DentalService model fields were not applied');
    assert(service.price === 1500 && service.durationMinutes === 45, 'DentalService pricing/duration fields were not applied');
    assert(DentalService.schema.path('serviceId') && DentalService.schema.path('slug'), 'DentalService unique identifiers are missing');
    pass('DentalService model shape validation');

    const appointment = new Appointment({
      patientId: dummy,
      dentistId: dummy,
      appointmentDate: new Date(Date.now() + 86400000),
      startTime: new Date(Date.now() + 86400000),
      endTime: new Date(Date.now() + 86400000 + 30 * 60000),
      durationMinutes: 30,
      reasonForVisit: 'Phase 6 integration validation',
      appointmentType: 'Consultation',
      bookingSource: 'Admin',
      bookedBy: dummy,
      consultationFee: 1500,
      dentalServiceId: dummy,
      serviceSnapshot: {
        serviceName: 'Phase 6 Model Service',
        price: 1500,
        currency: 'INR',
        durationMinutes: 45,
      },
    });
    assert(appointment.serviceSnapshot.serviceName === 'Phase 6 Model Service', 'Historical service snapshot was not preserved');
    assert(appointment.durationMinutes === 30, 'Existing 30-minute appointment slot duration was changed');
    pass('Appointment service snapshot and slot-duration integration');
  } catch (error) {
    fail('Model validation tests', error);
  }

  // Authorization middleware tests do not touch the database.
  try {
    let nextCalled = false;
    const allowed = authorizeRoles('admin', 'receptionist');
    allowed({ user: { role: 'admin' } }, {}, () => { nextCalled = true; });
    assert(nextCalled, 'Admin role was denied');

    let deniedStatus;
    allowed({ user: { role: 'patient' } }, {
      status(code) { deniedStatus = code; return this; },
      json() {},
    }, () => {});
    assert(deniedStatus === 403, 'Unauthorized role was not denied');
    pass('Role-based authorization');
  } catch (error) {
    fail('Role-based authorization', error);
  }

  if (!uri) {
    console.log(`\nPhase 6 summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
    process.exit(results.failed ? 1 : 0);
  }

  try {
    await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
    if (mongoose.connection.name !== 'dental_care_test') {
      throw new Error(`Wrong test database: expected dental_care_test, connected to ${mongoose.connection.name}`);
    }
    pass('Test database verification', mongoose.connection.name);

    await Promise.all([
      ServiceCategory.init(),
      DentalService.init(),
      Appointment.init(),
      AppointmentSlotReservation.init(),
      Patient.init(),
    ]);
    pass('Model index initialization');

    const categoryIndexes = await ServiceCategory.collection.indexes();
    const serviceIndexes = await DentalService.collection.indexes();
    const appointmentIndexes = await Appointment.collection.indexes();
    const reservationIndexes = await AppointmentSlotReservation.collection.indexes();
    const patientIndexes = await Patient.collection.indexes();
    const categoryNameIndex = categoryIndexes.find((index) => index.name.includes('categoryName'));
    const serviceIdIndex = serviceIndexes.find((index) => index.name.includes('serviceId'));
    const serviceSlugIndex = serviceIndexes.find((index) => index.name.includes('slug'));
    const appointmentIdIndex = appointmentIndexes.find((index) => index.key.appointmentId === 1);
    const dentistSlotIndex = reservationIndexes.find((index) => index.key.dentistId === 1 && index.key.slotStartAt === 1);
    const patientSlotIndex = reservationIndexes.find((index) => index.key.patientId === 1 && index.key.slotStartAt === 1);
    const patientIdentifierIndex = patientIndexes.find((index) => index.key.patientId === 1);
    assert(categoryNameIndex || categoryIndexes.some((index) => index.key.categoryName), 'Category name unique index is missing');
    assert(serviceIdIndex || serviceIndexes.some((index) => index.key.serviceId), 'Dental service ID unique index is missing');
    assert(serviceSlugIndex || serviceIndexes.some((index) => index.key.slug), 'Dental service slug unique index is missing');
    assert(appointmentIdIndex?.unique === true, 'Appointment ID unique index is missing or not unique');
    assert(dentistSlotIndex?.unique === true, 'Dentist double-booking unique index is missing');
    assert(patientSlotIndex?.unique === true, 'Patient double-booking unique index is missing');
    assert(patientIdentifierIndex?.unique === true, 'Patient identifier unique index is missing');
    assert(appointmentIdIndex.name === 'appointmentId_1', 'Appointment ID index does not reuse the existing database index name');
    pass('Required unique indexes');

    const transactionSession = await mongoose.startSession();
    try {
      transactionSession.startTransaction();
      await DentalService.findOne({}).session(transactionSession).select('_id').lean();
      await transactionSession.abortTransaction();
      pass('MongoDB transaction support');
    } catch (error) {
      fail('MongoDB transaction support', error);
      throw error;
    } finally {
      transactionSession.endSession();
    }

    createdIds.users = [];
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const admin = await User.create({
      fullName: 'Phase 6 Admin',
      email: `phase6-admin-${suffix}@test.local`,
      phone: `9${String(Date.now()).slice(-9)}`,
      password: 'TestPass123!',
      role: 'admin',
    });
    createdIds.users.push(admin._id);

    const dentistUser = await User.create({
      fullName: 'Phase 6 Dentist',
      email: `phase6-dentist-${suffix}@test.local`,
      phone: `8${String(Date.now()).slice(-9)}`,
      password: 'TestPass123!',
      role: 'dentist',
    });
    createdIds.users.push(dentistUser._id);

    const patientUser = await User.create({
      fullName: 'Phase 6 Patient',
      email: `phase6-patient-${suffix}@test.local`,
      phone: `7${String(Date.now()).slice(-9)}`,
      password: 'TestPass123!',
      role: 'patient',
    });
    createdIds.users.push(patientUser._id);

    const dentist = await Dentist.create({
      userId: dentistUser._id,
      fullName: 'Phase 6 Dentist',
      email: `phase6-dentist-profile-${suffix}@test.local`,
      phone: `8${String(Date.now()).slice(-9)}`,
      gender: 'male',
      dateOfBirth: new Date('1985-01-01'),
      specialization: 'General Dentistry',
      experienceYears: 5,
      licenseNumber: `PH6-${suffix}`,
      consultationFee: 500,
      workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      createdBy: admin._id,
    });
    createdIds.dentist = dentist._id;

    const patient = await Patient.create({
      userId: patientUser._id,
      fullName: 'Phase 6 Patient',
      phone: `7${String(Date.now()).slice(-9)}`,
      dateOfBirth: new Date('1990-01-01'),
      gender: 'male',
      isActive: true,
      createdBy: admin._id,
    });
    createdIds.patient = patient._id;

    const category = await categoryService.createCategory({
      categoryName: `Phase 6 Category ${suffix}`,
      description: 'Isolated Phase 6 test category',
      isActive: true,
    }, admin._id);
    createdIds.category = category._id;
    pass('Service category create');
    assert(/^DENT-CAT-\d{6}$/.test(category.categoryId), 'Category ID format is invalid');
    pass('Automatic category unique ID generation');

    const updatedCategory = await categoryService.updateCategory(category._id, {
      description: 'Updated by Phase 6 database test',
      displayOrder: 25,
    }, admin._id);
    assert(updatedCategory.description === 'Updated by Phase 6 database test', 'Category update failed');
    pass('Service category update');

    const inactiveCategory = await categoryService.updateCategoryStatus(category._id, false, admin._id);
    assert(inactiveCategory.isActive === false, 'Category deactivation failed');
    await categoryService.updateCategoryStatus(category._id, true, admin._id);
    pass('Service category active/inactive handling');

    const service = await dentalService.createDentalService({
      serviceName: `Phase 6 Service ${suffix}`,
      categoryId: category._id,
      shortDescription: 'Isolated Phase 6 test service',
      description: 'Isolated Phase 6 test service used only for verification',
      price: 1500,
      currency: 'INR',
      durationMinutes: 45,
      assignedDentists: [dentist._id],
      isActive: true,
      isFeatured: true,
    }, admin._id);
    createdIds.service = service._id;
    pass('Dental service create and dentist assignment');
    assert(/^DENT-SRV-\d{6}$/.test(service.serviceId), 'Dental service ID format is invalid');
    pass('Automatic dental service unique ID generation');

    const negativePrice = new DentalService({
      serviceName: 'Negative Price Validation',
      categoryId: category._id,
      shortDescription: 'Invalid test',
      description: 'Invalid test',
      price: -1,
      durationMinutes: 30,
    });
    const validationError = negativePrice.validateSync();
    assert(validationError?.errors?.price, 'Negative dental service price was not rejected');
    pass('Dental service pricing validation');

    const filtered = await dentalService.listDentalServices({
      search: suffix,
      categoryId: String(category._id),
      dentistId: String(dentist._id),
      isActive: 'true',
      featured: 'true',
      sortBy: 'displayOrder',
      sortOrder: 'asc',
      page: 1,
      limit: 10,
    }, true);
    assert(filtered.services.length === 1 && filtered.pagination.totalServices >= 1, 'Search/filter/sort/pagination verification failed');
    pass('Service search, filtering, sorting, and pagination');

    const catalogue = await dentalService.listDentalServices({ search: suffix, limit: 10 }, true);
    assert(catalogue.services.length === 1, 'Public catalogue did not return the created active service');
    pass('Public service catalogue');

    const inactiveService = await dentalService.updateDentalServiceStatus(service._id, false, admin._id);
    assert(inactiveService.isActive === false, 'Dental service was not deactivated');
    pass('Dental service active/inactive status');

    await dentalService.updateDentalServiceStatus(service._id, true, admin._id);
    pass('Dental service reactivation');

    const duplicateCategory = categoryService.createCategory({ categoryName: category.categoryName }, admin._id);
    await duplicateCategory.then(() => { throw new Error('Duplicate category unexpectedly succeeded'); }).catch((error) => {
      if (!/already exists/.test(error.message)) throw error;
    });
    pass('Duplicate category prevention');

    const duplicateService = dentalService.createDentalService({
      serviceName: service.serviceName,
      categoryId: category._id,
      shortDescription: 'Duplicate',
      description: 'Duplicate service',
      price: 1500,
      durationMinutes: 45,
    }, admin._id);
    await duplicateService.then(() => { throw new Error('Duplicate service unexpectedly succeeded'); }).catch((error) => {
      if (!/already exists/.test(error.message)) throw error;
    });
    pass('Duplicate service prevention');

    const stats = await dentalService.getStats();
    assert(typeof stats.totalServices === 'number', 'Service statistics are invalid');
    pass('Service statistics');

    await dentalService.updateFeatured(service._id, false, admin._id);
    await dentalService.updateDentistAssignments(service._id, [dentist._id], admin._id);
    pass('Featured and dentist assignment updates');

    let categoryDeleteBlocked = false;
    try {
      await categoryService.deleteCategory(category._id);
    } catch (error) {
      categoryDeleteBlocked = error.statusCode === 409;
    }
    assert(categoryDeleteBlocked, 'Category deletion did not block linked dental services');
    pass('Category linked-service delete protection');

    const rollbackSession = await mongoose.startSession();
    const rollbackName = `Phase 6 Rollback ${suffix}`;
    try {
      rollbackSession.startTransaction();
      await ServiceCategory.create([{
        categoryName: rollbackName,
        description: 'Transaction rollback test',
        isActive: true,
        createdBy: admin._id,
      }], { session: rollbackSession });
      await rollbackSession.abortTransaction();
      const rolledBack = await ServiceCategory.exists({ categoryName: rollbackName });
      assert(!rolledBack, 'Transaction rollback left a synthetic category behind');
      pass('Transaction rollback');
    } finally {
      rollbackSession.endSession();
    }

    const [authCount, patientCount, dentistCount, appointmentCount] = await Promise.all([
      User.countDocuments({}),
      Patient.countDocuments({}),
      Dentist.countDocuments({}),
      Appointment.countDocuments({}),
    ]);
    assert([authCount, patientCount, dentistCount, appointmentCount].every((count) => typeof count === 'number'), 'Regression model counts failed');
    pass('Authentication, patient, dentist, and appointment regression model access');

    let deactivationBlocked = false;
    try {
      await dentalService.updateDentalServiceStatus(service._id, true, admin._id);
      const date = new Date();
      date.setDate(date.getDate() + 7);
      const appointmentDate = date.toISOString().slice(0, 10);
      const raceResults = await Promise.allSettled([
        appointmentService.createAppointment({
          patientId: patient._id,
          dentistId: dentist._id,
          dentalServiceId: service._id,
          appointmentDate,
          startTime: '10:00',
          reasonForVisit: 'Phase 6 concurrent booking/deactivation test',
          appointmentType: 'Consultation',
        }, { role: 'admin', _id: admin._id }),
        dentalService.updateDentalServiceStatus(service._id, false, admin._id),
      ]);

      const bookingResult = raceResults[0];
      const deactivationResult = raceResults[1];
      if (bookingResult.status === 'fulfilled') {
        createdIds.appointment = bookingResult.value._id;
      } else {
        const error = bookingResult.reason;
        if (![400, 409].includes(error.statusCode) && !error.hasErrorLabel?.('TransientTransactionError') && error.code !== 112) {
          throw error;
        }
      }

      if (deactivationResult.status === 'rejected') {
        const error = deactivationResult.reason;
        if (!error.hasErrorLabel?.('TransientTransactionError') && error.code !== 112) throw error;
      }

      let inactiveService = await DentalService.findById(service._id);
      if (inactiveService.isActive) {
        inactiveService = await dentalService.updateDentalServiceStatus(service._id, false, admin._id);
      }

      const racedAppointments = await Appointment.find({
        patientId: patient._id,
        dentalServiceId: service._id,
      }).select('createdAt').lean();
      assert(
        racedAppointments.every((appointment) => appointment.createdAt <= inactiveService.updatedAt),
        'An appointment committed after its service was deactivated'
      );

      try {
        await appointmentService.createAppointment({
          patientId: patient._id,
          dentistId: dentist._id,
          dentalServiceId: service._id,
          appointmentDate,
          startTime: '10:30',
          reasonForVisit: 'Phase 6 inactive service booking test',
          appointmentType: 'Consultation',
        }, { role: 'admin', _id: admin._id });
      } catch (error) {
        deactivationBlocked = error.statusCode === 400 && /inactive/.test(error.message);
      }
    } catch (error) {
      throw error;
    }
    assert(deactivationBlocked, 'Appointment booking did not reject a deactivated service');
    pass('Concurrent appointment booking and service deactivation safety');
  } catch (error) {
    fail('Database-backed Phase 6 tests', error);
  } finally {
    await cleanup().catch((error) => fail('Phase 6 cleanup', error));
  }

  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  console.log(`\nPhase 6 summary: ${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped`);
  process.exit(results.failed ? 1 : 0);
}

run().catch(async (error) => {
  await cleanup().catch(() => {});
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  console.log(`\nPhase 6 summary: ${results.passed} passed, ${results.failed + 1} failed, ${results.skipped} skipped`);
  console.log(`FAIL: Unexpected Phase 6 test error - ${error.message}`);
  process.exit(1);
});
