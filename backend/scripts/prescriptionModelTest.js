const path = require('path');
const crypto = require('crypto');
process.env.NODE_ENV = 'test';
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

const User = require('../models/User');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const Appointment = require('../models/Appointment');
const Counter = require('../models/Counter');
const MedicineCategory = require('../models/MedicineCategory');
const Medicine = require('../models/Medicine');
const Prescription = require('../models/Prescription');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');
const app = require('../app');
const { createFixtureManifest } = require('./_fixtureManifest');

const runId = crypto.randomUUID();
const usedPhones = new Set();
const results = { passed: 0, failed: 0, skipped: 0 };
const coveredRequirements = new Set();
let databaseReady = false;

const created = {
  users: [],
  dentists: [],
  patients: [],
  appointments: [],
  categories: [],
  medicines: [],
  prescriptions: [],
  audits: [],
};
const manifest = createFixtureManifest('step81', runId.slice(0, 12), created);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function markRequirements(ids) {
  for (const id of ids) coveredRequirements.add(id);
}

function safeMessage(error) {
  return String(error?.message || error || 'Unknown error')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted MongoDB URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]')
    .replace(/(password|passwd|pwd)=([^&\s]+)/gi, '$1=[redacted]');
}

async function test(name, requirementIds, work, allowWithoutDatabase = false) {
  if (!databaseReady && !allowWithoutDatabase) {
    results.skipped += 1;
    console.log(`SKIP: ${name} - test database setup did not complete`);
    return;
  }
  try {
    await work();
    if (databaseReady) manifest.persist();
    markRequirements(requirementIds);
    results.passed += 1;
    console.log(`PASS: ${name} [reqs: ${requirementIds.join(',')}]`);
  } catch (error) {
    if (databaseReady) manifest.persist();
    results.failed += 1;
    console.log(`FAIL: ${name} - ${safeMessage(error)}`);
  }
}

async function expectValidationReject(work, expectedPattern, label) {
  let caught = null;
  try {
    await work();
  } catch (err) {
    caught = err;
  }
  assert(caught !== null, `${label}: expected error was not thrown`);
  if (expectedPattern) {
    assert(
      expectedPattern.test(caught.message) || expectedPattern.test(caught.name),
      `${label}: unexpected error '${safeMessage(caught)}'`
    );
  }
  return caught;
}

function phone() {
  let value;
  do {
    value = `${crypto.randomInt(6, 10)}${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  } while (usedPhones.has(value));
  usedPhones.add(value);
  return value;
}

function toObjectIds(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    const id = raw instanceof mongoose.Types.ObjectId ? raw : new mongoose.Types.ObjectId(String(raw));
    const hex = id.toString();
    if (!seen.has(hex)) {
      seen.add(hex);
      out.push(id);
    }
  }
  return out;
}

function buildValidMedicineItem(medicineId, overrides = {}) {
  return {
    medicineId,
    medicineSnapshot: {
      catalogueMedicineId: 'MED-000001',
      medicineName: 'Amoxicillin Trihydrate',
      genericName: 'Amoxicillin',
      brandName: `SynthBrand-${runId.slice(0, 8)}`,
      manufacturer: 'SynthPharma',
      categoryName: 'Antibiotics',
      dosageForm: 'capsule',
      strength: '500 mg',
      composition: [{ ingredientName: 'Amoxicillin', strengthDescription: '500 mg' }],
      capturedAt: new Date(),
    },
    dose: { amount: 1, unit: 'capsule', instructions: 'Take one capsule by mouth' },
    route: 'oral',
    frequency: { type: 'scheduled', timesPerDay: 3, instructions: 'Every 8 hours' },
    duration: { value: 5, unit: 'days' },
    quantity: 15,
    quantityUnit: 'capsule',
    foodTiming: 'after_food',
    specialInstructions: 'Complete prescribed schedule unless dentist advises otherwise',
    precautions: 'Discontinue immediately if rash develops',
    sequenceOrder: 1,
    ...overrides,
  };
}

async function cleanup() {
  manifest.persist();
  const hasOwned = Object.values(created).some((arr) => arr.length > 0);
  if (hasOwned && mongoose.connection.readyState !== 1) {
    throw new Error('Cleanup cannot clean up synthetic records without verified DB connection.');
  }

  const auditIds = toObjectIds(created.audits);
  const rxIds = toObjectIds(created.prescriptions);
  const medIds = toObjectIds(created.medicines);
  const catIds = toObjectIds(created.categories);
  const apptIds = toObjectIds(created.appointments);
  const patIds = toObjectIds(created.patients);
  const denIds = toObjectIds(created.dentists);
  const usrIds = toObjectIds(created.users);

  // Delete dependent children before parents; raw collection delete only for append-only audit logs
  const auditOr = [];
  if (auditIds.length) auditOr.push({ _id: { $in: auditIds } });
  if (rxIds.length) auditOr.push({ prescriptionId: { $in: rxIds } });
  if (medIds.length) auditOr.push({ entityId: { $in: medIds } });
  if (catIds.length) auditOr.push({ entityId: { $in: catIds } });
  if (patIds.length) auditOr.push({ patientId: { $in: patIds } });
  if (auditOr.length) {
    await PrescriptionAuditLog.collection.deleteMany({ $or: auditOr });
  }

  if (rxIds.length) await Prescription.deleteMany({ _id: { $in: rxIds } });
  if (medIds.length) await Medicine.deleteMany({ _id: { $in: medIds } });
  if (catIds.length) await MedicineCategory.deleteMany({ _id: { $in: catIds } });
  if (apptIds.length) await Appointment.deleteMany({ _id: { $in: apptIds } });
  if (patIds.length) await Patient.deleteMany({ _id: { $in: patIds } });
  if (denIds.length) await Dentist.deleteMany({ _id: { $in: denIds } });
  if (usrIds.length) await User.deleteMany({ _id: { $in: usrIds } });

  const remaining = await Promise.all([
    auditOr.length ? PrescriptionAuditLog.collection.countDocuments({ $or: auditOr }) : 0,
    rxIds.length ? Prescription.countDocuments({ _id: { $in: rxIds } }) : 0,
    medIds.length ? Medicine.countDocuments({ _id: { $in: medIds } }) : 0,
    catIds.length ? MedicineCategory.countDocuments({ _id: { $in: catIds } }) : 0,
    apptIds.length ? Appointment.countDocuments({ _id: { $in: apptIds } }) : 0,
    patIds.length ? Patient.countDocuments({ _id: { $in: patIds } }) : 0,
    denIds.length ? Dentist.countDocuments({ _id: { $in: denIds } }) : 0,
    usrIds.length ? User.countDocuments({ _id: { $in: usrIds } }) : 0,
  ]);
  assert(
    remaining.every((c) => c === 0),
    `Synthetic fixtures remain after cleanup: ${JSON.stringify(remaining)}`
  );
  manifest.remove();
}

async function runOfflineTests() {
  const oid1 = new mongoose.Types.ObjectId();
  const oid2 = new mongoose.Types.ObjectId();
  const oid3 = new mongoose.Types.ObjectId();

  await test(
    'Offline 1: Existing model compatibility, 13 routers mounted (10 Phase 1-7 + 3 Phase 8), offline ReadyState=0, Counter reuse',
    [69],
    async () => {
      assert(mongoose.connection.readyState === 0, 'Expected zero DB connection on model/app import');
      const routers = app._router.stack.filter((l) => l.name === 'router');
      assert(routers.length === 13, `Expected 13 mounted routers, got ${routers.length}`);
      assert(Counter.modelName === 'Counter', 'Counter model must remain intact');
      assert(MedicineCategory.collection.collectionName === 'medicinecategories');
      assert(Medicine.collection.collectionName === 'medicines');
      assert(Prescription.collection.collectionName === 'prescriptions');
      assert(PrescriptionAuditLog.collection.collectionName === 'prescriptionauditlogs');
    },
    true
  );

  await test(
    'Offline 2: MedicineCategory schema rules (missing name, negative/float displayOrder, missing createdBy)',
    [3, 7, 8, 10],
    async () => {
      const cat = new MedicineCategory({
        categoryId: 'MED-CAT-000001',
        categoryName: 'Analgesics',
        normalizedName: 'analgesics',
        slug: 'analgesics',
        createdBy: oid1,
      });
      assert(cat.isActive === true, 'Expected default isActive=true');

      await expectValidationReject(
        () => new MedicineCategory({ categoryId: 'MED-CAT-000001', createdBy: oid1 }).validate(),
        /Category name is required/i,
        'Missing categoryName'
      );
      await expectValidationReject(
        () =>
          new MedicineCategory({
            categoryId: 'MED-CAT-000001',
            categoryName: 'Valid Cat',
            normalizedName: 'valid cat',
            slug: 'valid-cat',
            displayOrder: -1,
            createdBy: oid1,
          }).validate(),
        /displayOrder/i,
        'Negative displayOrder'
      );
      await expectValidationReject(
        () =>
          new MedicineCategory({
            categoryId: 'MED-CAT-000001',
            categoryName: 'Valid Cat',
            normalizedName: 'valid cat',
            slug: 'valid-cat',
            displayOrder: 1.5,
            createdBy: oid1,
          }).validate(),
        /displayOrder/i,
        'Non-integer displayOrder'
      );
      await expectValidationReject(
        () =>
          new MedicineCategory({
            categoryId: 'MED-CAT-000001',
            categoryName: 'Valid Cat',
            normalizedName: 'valid cat',
            slug: 'valid-cat',
          }).validate(),
        /createdBy is required/i,
        'Missing createdBy'
      );
    },
    true
  );

  await test(
    'Offline 3: Medicine schema validation (name, categoryId, ObjectId, strength, dosageForm, other, routes, composition)',
    [13, 14, 15, 16, 17, 18, 19, 20, 21, 22],
    async () => {
      const baseMed = () => ({
        medicineId: 'MED-000001',
        medicineName: 'Amoxicillin',
        normalizedName: 'amoxicillin',
        catalogueIdentityKey: 'amoxicillin|||capsule|500 mg',
        categoryId: oid1,
        dosageForm: 'capsule',
        strength: '500 mg',
        supportedRoutes: ['oral'],
        composition: [{ ingredientName: 'Amoxicillin', strengthDescription: '500 mg' }],
        createdBy: oid2,
      });
      await new Medicine(baseMed()).validate();

      await expectValidationReject(
        () => new Medicine({ ...baseMed(), medicineName: undefined }).validate(),
        /medicineName is required/i,
        'Missing medicineName'
      );
      await expectValidationReject(
        () => new Medicine({ ...baseMed(), categoryId: undefined }).validate(),
        /categoryId is required/i,
        'Missing categoryId'
      );
      await expectValidationReject(
        () => new Medicine({ ...baseMed(), categoryId: 'bad-id' }).validate(),
        /Cast to ObjectId/i,
        'Invalid categoryId ObjectId'
      );
      await expectValidationReject(
        () => new Medicine({ ...baseMed(), strength: undefined }).validate(),
        /strength is required/i,
        'Missing strength'
      );
      await expectValidationReject(
        () => new Medicine({ ...baseMed(), dosageForm: 'invalid_form' }).validate(),
        /dosageForm/i,
        'Invalid dosageForm'
      );
      await expectValidationReject(
        () => new Medicine({ ...baseMed(), dosageForm: 'other' }).validate(),
        /customDosageFormDescription/i,
        'dosageForm=other without description'
      );
      await new Medicine({
        ...baseMed(),
        dosageForm: 'other',
        customDosageFormDescription: 'Medicated dental strip',
        catalogueIdentityKey: 'amoxicillin|||other:medicated dental strip|500 mg',
      }).validate();

      await expectValidationReject(
        () => new Medicine({ ...baseMed(), supportedRoutes: ['subcutaneous_bad'] }).validate(),
        /route/i,
        'Invalid route'
      );
      await expectValidationReject(
        () => new Medicine({ ...baseMed(), supportedRoutes: ['oral', 'oral'] }).validate(),
        /duplicate routes/i,
        'Duplicate routes'
      );
      await expectValidationReject(
        () =>
          new Medicine({
            ...baseMed(),
            composition: [{ ingredientName: 'Amoxicillin' }],
          }).validate(),
        /strengthDescription/i,
        'Invalid embedded ingredient'
      );
    },
    true
  );

  await test(
    'Offline 4: Prescription schema validation (patient, dentist, encounter, status, medicines, dose, route, freq, duration, qty, dates, dupes, strict)',
    [28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 50],
    async () => {
      const baseRx = () => ({
        prescriptionId: 'DENT-RX-000001',
        patientId: oid1,
        dentistId: oid2,
        appointmentId: oid3,
        createdBy: oid2,
      });

      const emptyDraft = new Prescription(baseRx());
      assert(emptyDraft.status === 'draft' && emptyDraft.medicines.length === 0, 'Expected draft + empty medicines');

      await expectValidationReject(
        () => new Prescription({ ...baseRx(), patientId: undefined }).validate(),
        /patientId is required/i,
        'Missing patientId'
      );
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), dentistId: undefined }).validate(),
        /dentistId is required/i,
        'Missing dentistId'
      );
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), appointmentId: undefined }).validate(),
        /encounter reference/i,
        'Missing all encounter refs'
      );
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), appointmentId: 'not-oid' }).validate(),
        /Cast to ObjectId/i,
        'Invalid encounter ObjectId'
      );
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), status: 'invalid_state' }).validate(),
        /status/i,
        'Invalid prescription status'
      );

      // Valid embedded item
      await new Prescription({ ...baseRx(), medicines: [buildValidMedicineItem(oid3)] }).validate();

      // Missing medicineId / snapshot
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), medicines: [buildValidMedicineItem(undefined)] }).validate(),
        /medicineId is required/i,
        'Missing medicineId'
      );
      const noSnap = buildValidMedicineItem(oid3);
      delete noSnap.medicineSnapshot;
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), medicines: [noSnap] }).validate(),
        /medicineSnapshot is required/i,
        'Missing medicineSnapshot'
      );

      // Invalid dose structure & numeric dose
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), medicines: [buildValidMedicineItem(oid3, { dose: {} })] }).validate(),
        /dose/i,
        'Empty dose object'
      );
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { dose: { amount: 0, unit: 'tablet' } })],
          }).validate(),
        /dose\.amount/i,
        'Zero numeric dose'
      );
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { dose: { amount: -2, unit: 'tablet' } })],
          }).validate(),
        /dose\.amount/i,
        'Negative numeric dose'
      );

      // Invalid route
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), medicines: [buildValidMedicineItem(oid3, { route: 'inhale_bad' })] }).validate(),
        /route/i,
        'Invalid route'
      );

      // Invalid frequency structures
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { frequency: { type: 'scheduled', intervalHours: 6 } })],
          }).validate(),
        /intervalHours/i,
        'Contradictory scheduled + intervalHours'
      );
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { frequency: { type: 'interval' } })],
          }).validate(),
        /intervalHours/i,
        'Interval without intervalHours'
      );

      // Invalid duration
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { duration: { value: -5, unit: 'days' } })],
          }).validate(),
        /duration\.value/i,
        'Negative duration'
      );
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { duration: { unit: 'custom' } })],
          }).validate(),
        /duration\.instructions/i,
        'Custom duration missing instructions'
      );

      // Quantity & quantityUnit conditional checks
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { quantity: 0, quantityUnit: 'tablet' })],
          }).validate(),
        /quantity/i,
        'Non-positive quantity'
      );
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { quantity: 10, quantityUnit: undefined })],
          }).validate(),
        /quantityUnit/i,
        'Quantity without quantityUnit'
      );

      // Date ordering
      const d1 = new Date('2026-12-10T00:00:00Z');
      const d2 = new Date('2026-12-09T00:00:00Z');
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { startDate: d1, endDate: d2 })],
          }).validate(),
        /endDate/i,
        'endDate earlier than startDate'
      );

      // Duplicate subdoc _id & exact duplicate instructions vs distinct schedules
      const subId = new mongoose.Types.ObjectId();
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [
              buildValidMedicineItem(oid3, { _id: subId, sequenceOrder: 1 }),
              buildValidMedicineItem(oid3, { _id: subId, sequenceOrder: 2, dose: { amount: 2, unit: 'capsule' } }),
            ],
          }).validate(),
        /Duplicate embedded medicine identifier/i,
        'Duplicate embedded medicine _id'
      );

      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            medicines: [buildValidMedicineItem(oid3, { sequenceOrder: 1 }), buildValidMedicineItem(oid3, { sequenceOrder: 2 })],
          }).validate(),
        /Duplicate identical medicine instructions/i,
        'Exact duplicate medicine instructions'
      );

      // Distinct schedules for same medicineId MUST succeed
      await new Prescription({
        ...baseRx(),
        medicines: [
          buildValidMedicineItem(oid3, {
            sequenceOrder: 1,
            dose: { amount: 1, unit: 'capsule' },
            frequency: { type: 'scheduled', timesPerDay: 1, instructions: 'Morning loading dose' },
          }),
          buildValidMedicineItem(oid3, {
            sequenceOrder: 2,
            dose: { amount: 1, unit: 'capsule' },
            frequency: { type: 'scheduled', timesPerDay: 1, instructions: 'Bedtime maintenance dose' },
          }),
        ],
      }).validate();

      // Array max size (50) and strict: 'throw' rejection
      const fiftyOne = Array.from({ length: 51 }, (_, idx) =>
        buildValidMedicineItem(oid3, {
          sequenceOrder: idx + 1,
          frequency: { type: 'custom', instructions: `Schedule slot ${idx + 1}` },
        })
      );
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), medicines: fiftyOne }).validate(),
        /50 medicine items/i,
        'Exceed >50 medicines'
      );

      await expectValidationReject(
        () => new Prescription({ ...baseRx(), unexpectedClinicalField: 'not_allowed' }).validate(),
        /strict mode|StrictModeError/i,
        'Unexpected schema field'
      );
    },
    true
  );

  await test(
    'Offline 5: Signing metadata, status reasons, self-reference, amendment & release schema checks',
    [51, 52, 55, 57, 59, 60],
    async () => {
      const baseRx = () => ({
        prescriptionId: 'DENT-RX-000001',
        patientId: oid1,
        dentistId: oid2,
        appointmentId: oid3,
        createdBy: oid2,
      });

      // Signed requires metadata + >=1 medicine
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            status: 'signed',
            medicines: [buildValidMedicineItem(oid3)],
          }).validate(),
        /signingSnapshot|signedBy|signedAt/i,
        'Signed without signing metadata'
      );
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            status: 'signed',
            medicines: [],
            signedBy: oid2,
            signedAt: new Date(),
            signingVersion: 1,
            signingSnapshot: {
              prescriptionId: 'DENT-RX-000001',
              prescriptionDate: new Date(),
              patientIdentity: { patientId: 'DENT-PAT-000001' },
              dentistIdentity: { dentistId: 'DENT-DOC-000001' },
              medicines: [buildValidMedicineItem(oid3)],
              signedAt: new Date(),
              signingVersion: 1,
            },
          }).validate(),
        /at least one valid medicine/i,
        'Signed with 0 medicines'
      );

      // Cancellation / supersession / error reasons
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), status: 'cancelled' }).validate(),
        /cancellationReason/i,
        'Cancelled without reason'
      );
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), status: 'entered_in_error' }).validate(),
        /enteredInErrorReason/i,
        'Entered in error without reason'
      );
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), status: 'superseded' }).validate(),
        /supersessionReason|supersededByPrescriptionId/i,
        'Superseded without reason/target'
      );

      // Self-referencing replacement rejected
      const selfId = new mongoose.Types.ObjectId();
      await expectValidationReject(
        () => new Prescription({ ...baseRx(), _id: selfId, replacesPrescriptionId: selfId }).validate(),
        /replace itself/i,
        'Self-referencing replacesPrescriptionId'
      );

      // Release snapshot rejects restricted fields
      await expectValidationReject(
        () =>
          new Prescription({
            ...baseRx(),
            patientReleaseSnapshots: [
              {
                releaseId: 'REL-001',
                releaseVersion: 1,
                releasedBy: oid2,
                releaseReason: 'Shared with patient',
                sourceSigningVersion: 1,
                patientFacingSnapshot: { privateClinicalNotes: 'LEAKED' },
              },
            ],
          }).validate(),
        /sanitized object excluding restricted fields/i,
        'Release snapshot containing privateClinicalNotes'
      );

      // Valid amendment structure check
      await new Prescription({
        ...baseRx(),
        amendments: [
          {
            amendmentId: 'AMD-001',
            amendmentType: 'clarification',
            reason: 'Clarified hydration guidance',
            clarificationText: 'Drink adequate water with antibiotic course',
            authoredBy: oid2,
            originalSigningVersion: 1,
          },
        ],
      }).validate();
    },
    true
  );

  await test(
    'Offline 6: PrescriptionAuditLog schema rules (entityType, action, actor, conditional prescriptionId/patientId)',
    [63, 64],
    async () => {
      await new PrescriptionAuditLog({
        entityType: 'Medicine',
        entityId: oid1,
        action: 'create',
        performedBy: oid2,
        performedByRole: 'admin',
      }).validate();

      await expectValidationReject(
        () =>
          new PrescriptionAuditLog({
            entityType: 'InvalidEntity',
            entityId: oid1,
            action: 'create',
            performedBy: oid2,
            performedByRole: 'admin',
          }).validate(),
        /entityType/i,
        'Invalid audit entityType'
      );
      await expectValidationReject(
        () =>
          new PrescriptionAuditLog({
            entityType: 'Medicine',
            entityId: oid1,
            action: 'bad_action',
            performedBy: oid2,
            performedByRole: 'admin',
          }).validate(),
        /action/i,
        'Invalid audit action'
      );
      await expectValidationReject(
        () =>
          new PrescriptionAuditLog({
            entityType: 'Prescription',
            entityId: oid1,
            action: 'create',
            performedByRole: 'dentist',
          }).validate(),
        /performedBy|prescriptionId|patientId/i,
        'Missing audit actor/refs'
      );
    },
    true
  );
}

async function runDatabaseTests() {
  const uri = process.env.MONGODB_URI_TEST;
  console.log(`MONGODB_URI_TEST available: ${uri ? 'true' : 'false'}`);
  if (!uri) {
    results.skipped += 7;
    console.log('SKIP: Database integration groups - MONGODB_URI_TEST is not set');
    return;
  }

  try {
    await mongoose.connect(uri, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 15000,
    });

    const dbName = mongoose.connection.name;
    console.log(`Database verification: ${dbName}`);
    assert(dbName === 'dental_care_test', `Refusing to run against '${dbName}'; expected 'dental_care_test'.`);

    // Create collections & sync Phase 8 indexes strictly after dental_care_test verification
    const existingNames = new Set(
      (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name)
    );
    for (const mdl of [MedicineCategory, Medicine, Prescription, PrescriptionAuditLog]) {
      const colName = mdl.collection.collectionName;
      if (!existingNames.has(colName)) {
        await mdl.createCollection();
      }
      await mdl.syncIndexes();
    }

    // Verify duplicate index count check
    for (const mdl of [MedicineCategory, Medicine, Prescription, PrescriptionAuditLog]) {
      assert(typeof mdl.modelName === 'string' && mdl.schema.indexes().length > 0);
    }

    databaseReady = true;

    // Seed isolated synthetic fixtures for this run
    const adminUser = await User.create({
      fullName: 'Step81 Admin',
      email: `s81-adm-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'admin',
    });
    created.users.push(adminUser._id);

    const dentistUser = await User.create({
      fullName: 'Step81 Dentist',
      email: `s81-den-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'dentist',
    });
    created.users.push(dentistUser._id);

    const patientUser = await User.create({
      fullName: 'Step81 Patient',
      email: `s81-pat-${runId}@test.local`,
      phone: phone(),
      password: 'TestPass123!',
      role: 'patient',
    });
    created.users.push(patientUser._id);

    const dentist = await Dentist.create({
      userId: dentistUser._id,
      fullName: dentistUser.fullName,
      email: `s81-doc-${runId}@test.local`,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1984-04-12'),
      specialization: 'Oral Surgery',
      experienceYears: 7,
      licenseNumber: `S81-LIC-${runId}`,
      consultationFee: 600,
      workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      createdBy: adminUser._id,
    });
    created.dentists.push(dentist._id);

    const patient = await Patient.create({
      userId: patientUser._id,
      fullName: patientUser.fullName,
      email: patientUser.email,
      phone: phone(),
      gender: 'female',
      dateOfBirth: new Date('1994-09-21'),
      createdBy: adminUser._id,
    });
    created.patients.push(patient._id);

    const apptDate = new Date();
    apptDate.setUTCHours(0, 0, 0, 0);
    apptDate.setUTCDate(apptDate.getUTCDate() + 2);
    const apptStart = new Date(apptDate.getTime() + 10 * 3600 * 1000);
    const apptEnd = new Date(apptStart.getTime() + 30 * 60 * 1000);
    const appt = await Appointment.create({
      patientId: patient._id,
      dentistId: dentist._id,
      appointmentDate: apptDate,
      startTime: apptStart,
      endTime: apptEnd,
      durationMinutes: 30,
      reasonForVisit: `Step 8.1 consultation ${runId}`,
      appointmentType: 'Consultation',
      status: 'checked_in',
      bookingSource: 'Admin',
      bookedBy: adminUser._id,
      consultationFee: 600,
    });
    created.appointments.push(appt._id);

    let cat1;
    let med1;

    await test(
      'DB 1: MedicineCategory creation, MED-CAT ID generation, normalization, case-insensitive duplicate, slug collision & immutable categoryId',
      [1, 2, 4, 5, 6, 9],
      async () => {
        cat1 = await MedicineCategory.create({
          categoryName: `  Oral   +   Care  ${runId.slice(0, 8)}  `,
          description: 'Synthetic dental category',
          createdBy: adminUser._id,
        });
        created.categories.push(cat1._id);
        assert(/^MED-CAT-\d{6,}$/.test(cat1.categoryId), `Bad categoryId: ${cat1.categoryId}`);
        assert(cat1.normalizedName === `oral + care ${runId.slice(0, 8)}`, `Bad normalizedName: ${cat1.normalizedName}`);

        // Case-insensitive whitespace duplicate rejected
        await expectValidationReject(
          () =>
            MedicineCategory.create({
              categoryName: `ORAL + CARE ${runId.slice(0, 8).toUpperCase()}`,
              createdBy: adminUser._id,
            }),
          /E11000|duplicate/i,
          'Case-insensitive duplicate category'
        );

        // Distinct punctuation producing same slugify base succeeds via collision disambiguator
        const cat2 = await MedicineCategory.create({
          categoryName: `Oral & Care ${runId.slice(0, 8)}`,
          createdBy: adminUser._id,
        });
        created.categories.push(cat2._id);
        assert(cat2.slug !== cat1.slug, 'Expected unique disambiguated slug');

        // categoryId immutability on save (strict: 'throw' + immutable: true rejects modification)
        const originalId = cat1.categoryId;
        cat1.categoryId = 'MED-CAT-999999';
        await expectValidationReject(() => cat1.save(), /immutable/i, 'Immutable categoryId mutation');
        const reloaded = await MedicineCategory.findById(cat1._id);
        assert(reloaded.categoryId === originalId, 'categoryId must remain immutable');
      }
    );

    await test(
      'DB 2: Medicine creation, MED ID generation, catalogueIdentityKey duplicate vs distinct strength/form, immutable medicineId',
      [11, 12, 23, 24, 25],
      async () => {
        med1 = await Medicine.create({
          medicineName: `SynthAmox ${runId.slice(0, 8)}`,
          genericName: 'Amoxicillin',
          brandName: 'BrandA',
          manufacturer: 'PharmaOne',
          categoryId: cat1._id,
          dosageForm: 'capsule',
          strength: '500 mg',
          supportedRoutes: ['oral'],
          createdBy: adminUser._id,
        });
        created.medicines.push(med1._id);
        assert(/^MED-\d{6,}$/.test(med1.medicineId), `Bad medicineId: ${med1.medicineId}`);
        assert(med1.isActive === true);

        // Exact normalized duplicate rejected
        await expectValidationReject(
          () =>
            Medicine.create({
              medicineName: `  SYNTHAMOX   ${runId.slice(0, 8).toUpperCase()} `,
              brandName: 'branda',
              manufacturer: 'PHARMAONE',
              categoryId: cat1._id,
              dosageForm: 'capsule',
              strength: '500   MG',
              supportedRoutes: ['oral'],
              createdBy: adminUser._id,
            }),
          /E11000|duplicate/i,
          'Normalized duplicate medicine formulation'
        );

        // Same medicineName with different strength ACCEPTED
        const med2 = await Medicine.create({
          medicineName: `SynthAmox ${runId.slice(0, 8)}`,
          genericName: 'Amoxicillin',
          brandName: 'BrandA',
          manufacturer: 'PharmaOne',
          categoryId: cat1._id,
          dosageForm: 'capsule',
          strength: '250 mg',
          supportedRoutes: ['oral'],
          createdBy: adminUser._id,
        });
        created.medicines.push(med2._id);
        assert(med2.medicineId !== med1.medicineId);

        // medicineId immutability on save (strict: 'throw' + immutable: true rejects modification)
        const origMedId = med1.medicineId;
        med1.medicineId = 'MED-999999';
        await expectValidationReject(() => med1.save(), /immutable/i, 'Immutable medicineId mutation');
        const reloaded = await Medicine.findById(med1._id);
        assert(reloaded.medicineId === origMedId, 'medicineId must remain immutable');
      }
    );

    let signedRx;

    await test(
      'DB 3: Prescription draft, DENT-RX ID generation, privateClinicalNotes select:false, signing, immutability, amendments & release snapshots',
      [26, 27, 49, 53, 54, 56, 58],
      async () => {
        const draft = await Prescription.create({
          patientId: patient._id,
          dentistId: dentist._id,
          appointmentId: appt._id,
          prescriptionTitle: 'Post-extraction analgesia',
          diagnosisSummary: 'Acute localized pain',
          privateClinicalNotes: 'CONFIDENTIAL DENTIST NOTE',
          medicines: [buildValidMedicineItem(med1._id)],
          createdBy: dentistUser._id,
        });
        created.prescriptions.push(draft._id);
        assert(/^DENT-RX-\d{6,}$/.test(draft.prescriptionId), `Bad prescriptionId: ${draft.prescriptionId}`);

        // privateClinicalNotes excluded by default
        const defaultFetched = await Prescription.findById(draft._id);
        assert(defaultFetched.privateClinicalNotes === undefined, 'privateClinicalNotes must be excluded by default');
        const privilegedFetched = await Prescription.findById(draft._id).select('+privateClinicalNotes');
        assert(privilegedFetched.privateClinicalNotes === 'CONFIDENTIAL DENTIST NOTE');

        // Sign prescription cleanly
        const loaded = await Prescription.findById(draft._id);
        const signedAt = new Date();
        loaded.status = 'signed';
        loaded.signedBy = dentistUser._id;
        loaded.signedAt = signedAt;
        loaded.signingVersion = loaded.version + 1;
        loaded.signingSnapshot = {
          prescriptionId: loaded.prescriptionId,
          prescriptionDate: loaded.prescriptionDate,
          patientIdentity: { patientId: patient.patientId, fullName: patient.fullName },
          dentistIdentity: { dentistId: dentist.dentistId, fullName: dentist.fullName, licenseNumber: dentist.licenseNumber },
          medicines: loaded.medicines.map((m) => m.toObject()),
          diagnosisSummary: loaded.diagnosisSummary,
          signedAt,
          signingVersion: loaded.signingVersion,
        };
        await loaded.save();

        // Attempt to mutate clinical content / medicines on signed doc -> REJECTED
        const signedDoc1 = await Prescription.findById(draft._id);
        signedDoc1.diagnosisSummary = 'Tampered after signing';
        await expectValidationReject(() => signedDoc1.save(), /immutable/i, 'Signed clinical field mutation');

        // Attempt to mutate signing metadata / snapshot on signed doc -> REJECTED
        const signedDoc2 = await Prescription.findById(draft._id);
        signedDoc2.signingSnapshot.diagnosisSummary = 'Tampered snapshot';
        await expectValidationReject(() => signedDoc2.save(), /immutable/i, 'Signed snapshot mutation');

        // Append valid amendment -> SUCCEEDS, then mutating existing amendment -> REJECTED
        const signedDoc3 = await Prescription.findById(draft._id);
        signedDoc3.amendments.push({
          amendmentId: `AMD-${runId.slice(0, 8)}`,
          amendmentType: 'clarification',
          reason: 'Clarified fluid intake',
          clarificationText: 'Hydrate well during course',
          authoredBy: dentistUser._id,
          authoredAt: new Date(),
          originalSigningVersion: signedDoc3.signingVersion,
        });
        await signedDoc3.save();

        const signedDoc4 = await Prescription.findById(draft._id);
        signedDoc4.amendments[0].clarificationText = 'Rewritten amendment';
        await expectValidationReject(() => signedDoc4.save(), /immutable|append-only/i, 'Existing amendment mutation');

        // Append valid release snapshot -> SUCCEEDS, then mutating existing release snapshot -> REJECTED
        const signedDoc5 = await Prescription.findById(draft._id);
        signedDoc5.patientReleaseSnapshots.push({
          releaseId: `REL-${runId.slice(0, 8)}`,
          releaseVersion: 1,
          releasedBy: dentistUser._id,
          releasedAt: new Date(),
          releaseReason: 'Released signed prescription to patient',
          sourceSigningVersion: signedDoc5.signingVersion,
          sourceAmendmentVersion: 1,
          patientFacingSnapshot: {
            prescriptionId: signedDoc5.prescriptionId,
            dentistName: dentist.fullName,
            medicines: signedDoc5.signingSnapshot.medicines,
          },
        });
        signedDoc5.releasedToPatientAt = new Date();
        signedDoc5.lastReleasedBy = dentistUser._id;
        await signedDoc5.save();
        signedRx = signedDoc5;

        const signedDoc6 = await Prescription.findById(draft._id);
        signedDoc6.patientReleaseSnapshots[0].releaseReason = 'Tampered release';
        await expectValidationReject(() => signedDoc6.save(), /immutable|append-only/i, 'Existing release snapshot mutation');
      }
    );

    await test(
      'DB 4: PrescriptionAuditLog append-only & query/bulkWrite immutability guards across Prescription and PrescriptionAuditLog',
      [61, 62, 65, 66],
      async () => {
        const catAudit = await PrescriptionAuditLog.create({
          entityType: 'MedicineCategory',
          entityId: cat1._id,
          action: 'create',
          performedBy: adminUser._id,
          performedByRole: 'admin',
          newValues: { categoryId: cat1.categoryId },
        });
        created.audits.push(catAudit._id);

        const rxAudit = await PrescriptionAuditLog.create({
          entityType: 'Prescription',
          entityId: signedRx._id,
          prescriptionId: signedRx._id,
          patientId: patient._id,
          action: 'sign',
          performedBy: dentistUser._id,
          performedByRole: 'dentist',
          changedFields: ['status', 'signedBy', 'signedAt'],
          reason: 'Clinical signing completed',
        });
        created.audits.push(rxAudit._id);

        // Audit save/query/delete/bulkWrite blocked
        const fetchedAudit = await PrescriptionAuditLog.findById(rxAudit._id);
        fetchedAudit.reason = 'Tampered audit';
        await expectValidationReject(() => fetchedAudit.save(), /append-only/i, 'Audit document save update');
        await expectValidationReject(
          () => PrescriptionAuditLog.updateOne({ _id: rxAudit._id }, { $set: { reason: 'x' } }),
          /append-only/i,
          'Audit updateOne'
        );
        await expectValidationReject(
          () => PrescriptionAuditLog.deleteOne({ _id: rxAudit._id }),
          /append-only/i,
          'Audit deleteOne'
        );
        await expectValidationReject(
          () => PrescriptionAuditLog.bulkWrite([{ deleteMany: { filter: { _id: rxAudit._id } } }]),
          /append-only/i,
          'Audit bulkWrite deleteMany'
        );

        // Prescription direct query, pipeline & bulkWrite guards blocked
        await expectValidationReject(
          () => Prescription.updateOne({ _id: signedRx._id }, { $set: { 'medicines.0.route': 'topical' } }),
          /Protected Prescription/i,
          'Prescription dotted updateOne'
        );
        await expectValidationReject(
          () => Prescription.findOneAndUpdate({ _id: signedRx._id }, { $unset: { signedAt: 1 } }),
          /Protected Prescription/i,
          'Prescription $unset findOneAndUpdate'
        );
        await expectValidationReject(
          () => Prescription.replaceOne({ _id: signedRx._id }, { status: 'draft' }),
          /Protected Prescription/i,
          'Prescription replaceOne'
        );
        await expectValidationReject(
          () => Prescription.updateOne({ _id: signedRx._id }, [{ $replaceRoot: { newRoot: { _id: signedRx._id } } }], { updatePipeline: true }),
          /Protected Prescription/i,
          'Prescription pipeline $replaceRoot'
        );
        await expectValidationReject(
          () => Prescription.bulkWrite([{ updateOne: { filter: { _id: signedRx._id }, update: { $set: { status: 'draft' } } } }]),
          /Protected Prescription/i,
          'Prescription bulkWrite updateOne'
        );
      }
    );

    await test(
      'DB 5: Concurrent unique identifier allocation & transaction rollback of Counter + document',
      [67, 68],
      async () => {
        // Concurrent category creations produce distinct unique MED-CAT IDs
        const concurrentCats = await Promise.all(
          Array.from({ length: 4 }, (_, i) =>
            MedicineCategory.create({
              categoryName: `Concurrent Cat ${i} ${runId.slice(0, 8)}`,
              createdBy: adminUser._id,
            })
          )
        );
        for (const c of concurrentCats) created.categories.push(c._id);
        const ids = concurrentCats.map((c) => c.categoryId);
        assert(new Set(ids).size === 4, `Duplicate concurrent categoryIds generated: ${ids.join(', ')}`);

        // Transaction rollback must abort BOTH Counter increment and MedicineCategory insert
        const counterBefore = await Counter.findById('medicineCategoryId').lean();
        const session = await mongoose.startSession();
        let rolledBackCatId = null;
        try {
          session.startTransaction();
          const txDoc = new MedicineCategory({
            categoryName: `Rollback Cat ${runId.slice(0, 8)}`,
            createdBy: adminUser._id,
          });
          txDoc.$session(session);
          await txDoc.save({ session });
          rolledBackCatId = txDoc._id;
          await session.abortTransaction();
        } finally {
          await session.endSession();
        }

        const counterAfter = await Counter.findById('medicineCategoryId').lean();
        assert(
          (await MedicineCategory.countDocuments({ _id: rolledBackCatId })) === 0,
          'Rolled-back MedicineCategory persisted unexpectedly'
        );
        assert(
          counterAfter?.seq === counterBefore?.seq,
          `Counter did not roll back (${counterBefore?.seq} -> ${counterAfter?.seq})`
        );
      }
    );
  } catch (err) {
    results.failed += 1;
    console.log(`FAIL: Database verification setup - ${safeMessage(err)}`);
  } finally {
    await test(
      'Cleanup: Exact synthetic fixture cleanup verification',
      [70],
      async () => {
        await cleanup();
      },
      databaseReady
    );
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

async function main() {
  console.log('\n=== Dental Care Phase 8 Step 8.1 – Prescription Models Verification ===');
  await runOfflineTests();
  await runDatabaseTests();

  const totalGroups = results.passed + results.failed + results.skipped;
  console.log('\n==============================================================');
  console.log('Phase 8 Step 8.1 Summary');
  console.log('==============================================================');
  console.log(`Executed test groups: ${totalGroups} (${results.passed} passed, ${results.failed} failed, ${results.skipped} skipped)`);
  console.log(`Mapped coverage requirements: ${coveredRequirements.size}/70`);
  const ok = results.failed === 0 && results.skipped === 0 && coveredRequirements.size === 70;
  console.log(`Exit code: ${ok ? 0 : 1}`);
  console.log('==============================================================\n');
  process.exitCode = ok ? 0 : 1;
}

main().catch(async (error) => {
  console.error(`FATAL: ${safeMessage(error)}`);
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  process.exitCode = 1;
});
