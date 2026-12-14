/**
 * Phase 1-6 Migration Regression Verification under Mongoose 9.13.3 + MongoDB Driver 7.9.1.
 * Runs exclusively against MONGODB_URI_TEST (dental_care_test) with exact synthetic cleanup.
 */
const http = require('http');
const path = require('path');
const crypto = require('crypto');

process.env.NODE_ENV = 'test';
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

const request = require('supertest');
const app = require('../app');
const User = require('../models/User');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const Appointment = require('../models/Appointment');
const AppointmentSlotReservation = require('../models/AppointmentSlotReservation');
const ServiceCategory = require('../models/ServiceCategory');
const DentalService = require('../models/DentalService');
const Counter = require('../models/Counter');
const { createFixtureManifest } = require('./_fixtureManifest');

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg || 'Assertion failed');
};

const safeMsg = (err) =>
  String(err && err.message ? err.message : err)
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]');

const usedPhones = new Set();
function phone() {
  let p;
  do {
    p = `${crypto.randomInt(6, 10)}${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  } while (usedPhones.has(p));
  usedPhones.add(p);
  return p;
}

async function main() {
  console.log('\n=== Phase 1-6 Mongoose 9.13.3 / Driver 7.9.1 Safe Migration Regression ===');
  const runId = crypto.randomUUID().slice(0, 10);
  const created = {
    users: [],
    patients: [],
    dentists: [],
    appointments: [],
    reservations: [],
    categories: [],
    services: [],
  };
  const manifest = createFixtureManifest('migration', runId, created);

  let server;
  let agent;
  const stats = { executed: 0, passed: 0, failed: 0 };

  const runCheck = async (label, fn) => {
    stats.executed += 1;
    try {
      await fn();
      manifest.persist();
      stats.passed += 1;
      console.log(`PASS: ${label}`);
    } catch (err) {
      manifest.persist();
      stats.failed += 1;
      console.error(`FAIL: ${label} - ${safeMsg(err)}`);
    }
  };

  const cleanup = async (throwIfDisconnected = false) => {
    manifest.persist();
    if (mongoose.connection.readyState !== 1) {
      if (throwIfDisconnected) {
        throw new Error('Cleanup cannot verify deletion while MongoDB connection is not open.');
      }
      return;
    }
    if (mongoose.connection.db.databaseName !== 'dental_care_test') return;
    if (created.appointments.length) {
      await AppointmentSlotReservation.deleteMany({ appointmentId: { $in: created.appointments } });
      await Appointment.deleteMany({ _id: { $in: created.appointments } });
    }
    if (created.services.length) await DentalService.deleteMany({ _id: { $in: created.services } });
    if (created.categories.length) await ServiceCategory.deleteMany({ _id: { $in: created.categories } });
    if (created.patients.length) await Patient.deleteMany({ _id: { $in: created.patients } });
    if (created.dentists.length) await Dentist.deleteMany({ _id: { $in: created.dentists } });
    if (created.users.length) await User.deleteMany({ _id: { $in: created.users } });
  };

  try {
    const uri = process.env.MONGODB_URI_TEST;
    if (!uri) throw new Error('MONGODB_URI_TEST is required.');
    await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
    assert(mongoose.connection.name === 'dental_care_test', `Expected dental_care_test, got ${mongoose.connection.name}`);
    console.log(`Database verified: ${mongoose.connection.name}`);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    agent = request(`http://127.0.0.1:${server.address().port}`);

    const initialCounters = {
      pat: (await Counter.findById('patientId').lean())?.seq || 0,
      doc: (await Counter.findById('dentistId').lean())?.seq || 0,
      apt: (await Counter.findById('appointmentId').lean())?.seq || 0,
    };

    let adminToken;
    let patientToken;
    let dentistToken;
    let adminUserId;
    let dentistUser;
    let patientUser;
    let patientProf;
    let dentistProf;
    let svcCategory;
    let dentalSvc;

    await runCheck('1. Health & root endpoint + startup verification under Mongoose 9.13.3', async () => {
      const rootRes = await agent.get('/');
      assert(rootRes.status === 200 && rootRes.body.success === true);
      const healthRes = await agent.get('/api/health');
      assert(healthRes.status === 200 && healthRes.body.success === true);
    });

    await runCheck('2. Auth registration, User.pre(save) async bcrypt, login, /me & password change', async () => {
      const patEmail = `m9-pat-${runId}@test.local`;
      const regRes = await agent.post('/api/auth/register').send({
        fullName: 'Migration Patient',
        email: patEmail,
        phone: phone(),
        password: 'M9Password123!',
        role: 'admin', // escalation attempt must be ignored
      });
      assert(regRes.status === 201 && regRes.body.success === true, `Register failed: ${regRes.status}`);
      const userId = regRes.body.data?.user?.id || regRes.body.data?.user?._id;
      assert(userId, 'Registered user ID missing');
      created.users.push(userId);
      const dbUser = await User.findById(userId).select('+password').lean();
      assert(dbUser.role === 'patient', `Role escalation allowed! got ${dbUser.role}`);
      assert(dbUser.password && dbUser.password.startsWith('$2'), 'Async pre(save) bcrypt hash missing');
      delete dbUser.password;
      patientUser = dbUser;

      const initLogin = await agent.post('/api/auth/login').send({ email: patEmail, password: 'M9Password123!' });
      assert(initLogin.status === 200 && initLogin.body.data?.token, `Initial login failed: ${initLogin.status}`);
      patientToken = initLogin.body.data.token;

      const dupRes = await agent.post('/api/auth/register').send({
        fullName: 'Dup User',
        email: patEmail,
        phone: phone(),
        password: 'M9Password123!',
      });
      assert(dupRes.status === 409 || dupRes.status === 400);

      const meRes = await agent.get('/api/auth/me').set('Authorization', `Bearer ${patientToken}`);
      assert(meRes.status === 200 && !meRes.body.data?.user?.password);

      const pwRes = await agent
        .patch('/api/auth/change-password')
        .set('Authorization', `Bearer ${patientToken}`)
        .send({ currentPassword: 'M9Password123!', newPassword: 'M9Password456!' });
      assert(pwRes.status === 200, `Change password failed: ${pwRes.status}`);

      const loginRes = await agent
        .post('/api/auth/login')
        .send({ email: patEmail, password: 'M9Password456!' });
      assert(loginRes.status === 200 && loginRes.body.data?.token, `Relogin failed: ${loginRes.status}`);
      patientToken = loginRes.body.data.token;
    });

    await runCheck('3. Admin + Dentist provisioning & returnDocument:after Counter hooks (Patient, Dentist, ServiceCategory, DentalService)', async () => {
      const adm = await User.create({
        fullName: 'Migration Admin',
        email: `m9-adm-${runId}@test.local`,
        phone: phone(),
        password: 'M9Password123!',
        role: 'admin',
        isActive: true,
      });
      const denU = await User.create({
        fullName: 'Migration Dentist',
        email: `m9-den-${runId}@test.local`,
        phone: phone(),
        password: 'M9Password123!',
        role: 'dentist',
        isActive: true,
      });
      created.users.push(adm._id, denU._id);
      adminUserId = adm._id;
      dentistUser = denU;

      const admLogin = await agent.post('/api/auth/login').send({ email: adm.email, password: 'M9Password123!' });
      assert(admLogin.status === 200 && admLogin.body.data?.token);
      adminToken = admLogin.body.data.token;

      const denLogin = await agent.post('/api/auth/login').send({ email: denU.email, password: 'M9Password123!' });
      assert(denLogin.status === 200 && denLogin.body.data?.token);
      dentistToken = denLogin.body.data.token;

      // Patient creation via API / model async pre-validate hook
      const patRes = await agent
        .post('/api/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          userId: String(patientUser._id),
          fullName: 'Migration Patient Profile',
          email: `m9-patp-${runId}@test.local`,
          phone: phone(),
          gender: 'female',
          dateOfBirth: '1994-07-10',
        });
      assert(patRes.status === 201, `Expected 201 patient create, got ${patRes.status}`);
      patientProf = patRes.body.data?.patient;
      assert(/^DENT-PAT-\d{6,}$/.test(patientProf.patientId));
      created.patients.push(patientProf._id);

      // Dentist creation via API
      const denRes = await agent
        .post('/api/dentists')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          userId: String(dentistUser._id),
          fullName: dentistUser.fullName,
          email: `m9-denp-${runId}@test.local`,
          phone: phone(),
          gender: 'male',
          dateOfBirth: '1981-02-15',
          specialization: 'General Dentistry',
          experienceYears: 9,
          licenseNumber: `M9-LIC-${runId}`,
          consultationFee: 500,
          workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
          workingHours: { startTime: '09:00', endTime: '18:00' },
        });
      assert(denRes.status === 201, `Expected 201 dentist create, got ${denRes.status}`);
      dentistProf = denRes.body.data?.dentist;
      assert(/^DENT-DOC-\d{6,}$/.test(dentistProf.dentistId));
      created.dentists.push(dentistProf._id);

      svcCategory = await ServiceCategory.create({
        categoryName: `M9 Cat ${runId}`,
        createdBy: adminUserId,
      });
      created.categories.push(svcCategory._id);
      assert(/^DENT-CAT-\d{6,}$/.test(svcCategory.categoryId));

      dentalSvc = await DentalService.create({
        serviceName: `M9 Checkup ${runId}`,
        categoryId: svcCategory._id,
        shortDescription: 'Synthetic dental checkup for migration test',
        description: 'Synthetic dental service fixture for Mongoose 9 migration verification',
        price: 500,
        durationMinutes: 30,
        assignedDentists: [dentistProf._id],
        createdBy: adminUserId,
      });
      created.services.push(dentalSvc._id);
      assert(/^DENT-SRV-\d{6,}$/.test(dentalSvc.serviceId));
    });

    await runCheck('4. Concurrent appointment slot booking, double-book 409 guard & cancellation lifecycle', async () => {
      const targetDay = new Date();
      targetDay.setUTCDate(targetDay.getUTCDate() + 14);
      const dateStr = targetDay.toISOString().slice(0, 10);

      const makeBooking = () =>
        agent
          .post('/api/appointments')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({
            patientId: String(patientProf._id),
            dentistId: String(dentistProf._id),
            dentalServiceId: String(dentalSvc._id),
            appointmentDate: dateStr,
            startTime: '10:00',
            appointmentType: 'Consultation',
            reasonForVisit: `M9 Slot ${runId}`,
          });

      const [r1, r2] = await Promise.all([makeBooking(), makeBooking()]);
      const statuses = [r1.status, r2.status].sort();
      assert(statuses[0] === 201 && statuses[1] === 409, `Expected [201,409], got ${JSON.stringify(statuses)}`);
      const winner = r1.status === 201 ? r1.body.data?.appointment : r2.body.data?.appointment;
      created.appointments.push(winner._id);
      assert(/^DENT-APT-\d{6,}$/.test(winner.appointmentId));

      // Cancel winner cleanly and verify slot reservation released
      const cancelRes = await agent
        .patch(`/api/appointments/${winner._id}/cancel`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ cancellationReason: 'M9 test cancel verification' });
      assert(cancelRes.status === 200 && cancelRes.body.data?.appointment?.status === 'cancelled');

      const rebookRes = await agent
        .post('/api/appointments')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          patientId: String(patientProf._id),
          dentistId: String(dentistProf._id),
          dentalServiceId: String(dentalSvc._id),
          appointmentDate: dateStr,
          startTime: '10:00',
          appointmentType: 'Consultation',
          reasonForVisit: `M9 Rebook ${runId}`,
        });
      assert(rebookRes.status === 201, `Rebooking freed slot failed with ${rebookRes.status}`);
      created.appointments.push(rebookRes.body.data?.appointment?._id);
    });

    await runCheck('5. Mongoose 9 CastError/ValidationError sanitization & URI/Bearer redaction', async () => {
      const badIdRes = await agent
        .get('/api/appointments/not-a-valid-id')
        .set('Authorization', `Bearer ${adminToken}`);
      assert(badIdRes.status === 400 && badIdRes.body.success === false);
      assert(!JSON.stringify(badIdRes.body).includes('mongodb'));

      const patBadRes = await agent
        .post('/api/patients')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ fullName: '123' });
      assert(patBadRes.status === 400 && patBadRes.body.success === false);

      const patGetRes = await agent.get(`/api/patients/${patientProf._id}`).set('Authorization', `Bearer ${adminToken}`);
      assert(patGetRes.status === 200 && String(patGetRes.body.data?.patient?._id) === String(patientProf._id));
      const patAptsRes = await agent.get('/api/appointments/my').set('Authorization', `Bearer ${patientToken}`);
      assert(patAptsRes.status === 200);
      const dentMeRes = await agent.get('/api/appointments/my').set('Authorization', `Bearer ${dentistToken}`);
      assert(dentMeRes.status === 200);
    });

    await runCheck('6. Exact cleanup & Counter monotonic preservation check', async () => {
      await cleanup(true);
      const [leftUsers, leftPatients, leftDentists, leftApts, leftCats, leftServices] = await Promise.all([
        User.countDocuments({ _id: { $in: created.users } }),
        Patient.countDocuments({ _id: { $in: created.patients } }),
        Dentist.countDocuments({ _id: { $in: created.dentists } }),
        Appointment.countDocuments({ _id: { $in: created.appointments } }),
        ServiceCategory.countDocuments({ _id: { $in: created.categories } }),
        DentalService.countDocuments({ _id: { $in: created.services } }),
      ]);
      assert(
        leftUsers === 0 && leftPatients === 0 && leftDentists === 0 && leftApts === 0 && leftCats === 0 && leftServices === 0,
        'Leftover Phase 1-6 fixtures found'
      );
      manifest.remove();
      assert(((await Counter.findById('patientId').lean())?.seq || 0) >= initialCounters.pat);
      assert(((await Counter.findById('dentistId').lean())?.seq || 0) >= initialCounters.doc);
      assert(((await Counter.findById('appointmentId').lean())?.seq || 0) >= initialCounters.apt);
    });
  } finally {
    await cleanup();
    if (mongoose.connection.readyState === 1) await mongoose.disconnect();
    if (server && server.listening) await new Promise((resolve) => server.close(resolve));
  }

  const exitCode = stats.failed > 0 ? 1 : 0;
  console.log('\n==============================================================');
  console.log(`Phase 1-6 Migration Regression Summary: ${stats.passed}/${stats.executed} passed, ${stats.failed} failed`);
  console.log(`Exit code: ${exitCode}`);
  console.log('==============================================================\n');
  process.exit(exitCode);
}

main().catch((err) => {
  console.error('Fatal Phase 1-6 migration regression error:', safeMsg(err));
  process.exit(1);
});
