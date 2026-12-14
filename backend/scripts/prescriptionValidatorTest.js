const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { validationResult } = require('express-validator');

const app = require('../app');
const { errorHandler } = require('../middleware/errorMiddleware');

const Medicine = require('../models/Medicine');
const Prescription = require('../models/Prescription');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');

const C = require('../utils/prescriptionConstants');
const N = require('../utils/prescriptionNormalization');
const T = require('../utils/prescriptionStatusTransitions');
const V = require('../utils/prescriptionValidationUtils');

const mcVal = require('../validators/medicineCategoryValidator');
const mVal = require('../validators/medicineValidator');
const pVal = require('../validators/prescriptionValidator');

const coveredRequirements = new Set();
const stats = { executed: 0, passed: 0, failed: 0, skipped: 0 };

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function markReqs(ids) {
  for (const id of ids) coveredRequirements.add(id);
}

async function runGroup(name, reqIds, fn) {
  stats.executed += 1;
  try {
    await fn();
    markReqs(reqIds);
    stats.passed += 1;
    console.log(`PASS: ${name} [reqs: ${reqIds.join(',')}]`);
  } catch (err) {
    stats.failed += 1;
    console.log(`FAIL: ${name} - ${err.message}`);
  }
}

/**
 * Isolated Express + Supertest harness (no production routes modified, no DB connection).
 * Mirrors controller checkValidation() + centralized errorHandler() integration.
 */
function buildValidationHarness() {
  const harness = express();
  harness.use(express.json({ limit: '1mb' }));

  const finish = (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors: V.formatValidationResult(errors),
      });
    }
    return res.status(200).json({ success: true });
  };

  // Medicine Categories
  harness.post('/categories', mcVal.createMedicineCategoryValidator, finish);
  harness.get('/categories', mcVal.listMedicineCategoriesQueryValidator, finish);
  harness.get('/categories/:id', mcVal.categoryIdentifierValidator, finish);
  harness.patch('/categories/:id', mcVal.updateMedicineCategoryValidator, finish);
  harness.patch('/categories/:id/status', mcVal.updateMedicineCategoryStatusValidator, finish);

  // Medicines
  harness.post('/medicines', mVal.createMedicineValidator, finish);
  harness.get('/medicines', mVal.listMedicinesQueryValidator, finish);
  harness.get('/medicines/:id', mVal.medicineIdentifierValidator, finish);
  harness.patch('/medicines/:id', mVal.updateMedicineValidator, finish);
  harness.patch('/medicines/:id/status', mVal.updateMedicineStatusValidator, finish);

  // Prescriptions & Operations
  harness.post('/prescriptions', pVal.createPrescriptionValidator, finish);
  harness.get('/prescriptions', pVal.listPrescriptionsQueryValidator, finish);
  harness.get('/prescriptions/patient/:patientId', pVal.patientIdentifierValidator, finish);
  harness.get('/prescriptions/dentist/:dentistId', pVal.dentistIdentifierValidator, finish);
  harness.get('/prescriptions/audit', pVal.prescriptionAuditQueryValidator, finish);
  harness.get('/prescriptions/:id/pdf', pVal.prescriptionIdentifierValidator, pVal.prescriptionPdfQueryValidator, finish);
  harness.get('/prescriptions/:id', pVal.prescriptionIdentifierValidator, finish);
  harness.patch('/prescriptions/:id', pVal.updatePrescriptionValidator, finish);
  harness.post('/prescriptions/:id/medicines', pVal.addPrescriptionMedicineValidator, finish);
  harness.patch('/prescriptions/:id/medicines/:medicineItemId', pVal.updatePrescriptionMedicineValidator, finish);
  harness.delete('/prescriptions/:id/medicines/:medicineItemId', pVal.removePrescriptionMedicineValidator, finish);
  harness.patch('/prescriptions/:id/allergy-review', pVal.updateAllergyReviewValidator, finish);
  harness.post('/prescriptions/:id/sign', pVal.signPrescriptionValidator, finish);
  harness.post('/prescriptions/:id/cancel', pVal.cancelPrescriptionValidator, finish);
  harness.post('/prescriptions/:id/replace', pVal.createReplacementPrescriptionValidator, finish);
  harness.post('/prescriptions/:id/invalidate', pVal.invalidatePrescriptionValidator, finish);
  harness.post('/prescriptions/:id/amendments', pVal.addPrescriptionAmendmentValidator, finish);
  harness.post('/prescriptions/:id/release', pVal.releasePrescriptionValidator, finish);

  harness.use(errorHandler);
  return harness;
}

const oid1 = new mongoose.Types.ObjectId().toString();
const oid2 = new mongoose.Types.ObjectId().toString();
const oid3 = new mongoose.Types.ObjectId().toString();
const oid4 = new mongoose.Types.ObjectId().toString();

function sampleMedicineItem(overrides = {}) {
  return {
    medicineId: oid3,
    dose: { amount: 1, unit: 'capsule', instructions: 'Take one capsule by mouth' },
    route: 'oral',
    frequency: { type: 'scheduled', timesPerDay: 3, instructions: 'Every 8 hours' },
    duration: { value: 5, unit: 'days' },
    quantity: 15,
    quantityUnit: 'capsule',
    foodTiming: 'after_food',
    startDate: '2026-12-03',
    endDate: '2026-12-08',
    specialInstructions: 'Complete full duration unless dentist advises otherwise',
    precautions: 'Report rash immediately',
    sequenceOrder: 1,
    ...overrides,
  };
}

async function expectPass(agent, method, path, payload) {
  const req = agent[method](path);
  const res = payload !== undefined ? await req.send(payload) : await req;
  assert(
    res.status === 200,
    `${method.toUpperCase()} ${path} expected 200, got ${res.status}: ${JSON.stringify(res.body)}`
  );
  return res;
}

async function expectFail400(agent, method, path, payload, msgPattern) {
  const req = agent[method](path);
  if (typeof payload === 'string') {
    req.set('Content-Type', 'application/json');
  }
  const res = payload !== undefined ? await req.send(payload) : await req;
  assert(
    res.status === 400,
    `${method.toUpperCase()} ${path} expected 400, got ${res.status}: ${JSON.stringify(res.body)}`
  );
  const combined = `${res.body?.message || ''} ${(res.body?.errors || []).map((e) => e.msg).join(' ')}`;
  if (msgPattern) {
    assert(msgPattern.test(combined), `${method.toUpperCase()} ${path} error mismatch '${combined}'`);
  }
  return res;
}

async function main() {
  console.log('\n=== Dental Care Phase 8 Step 8.2 – Prescription Utilities & Validators Verification ===');
  assert(mongoose.connection.readyState === 0, 'Expected ReadyState=0 at start of offline Step 8.2 suite');

  const harness = buildValidationHarness();
  const agent = request(harness);

  // ── GROUP A: Constants & Normalization (Reqs 1-15) ──────────────────────────
  await runGroup('Group A1: Constants match Step 8.1 model enums and are deeply frozen', [1, 2], async () => {
    assert(JSON.stringify(C.PRESCRIPTION_STATUSES) === JSON.stringify(Prescription.PRESCRIPTION_STATUSES));
    assert(JSON.stringify(C.DOSAGE_FORMS) === JSON.stringify(Medicine.DOSAGE_FORMS));
    assert(JSON.stringify(C.SUPPORTED_ROUTES) === JSON.stringify(Medicine.SUPPORTED_ROUTES));
    assert(JSON.stringify(C.FREQUENCY_TYPES) === JSON.stringify(Prescription.FREQUENCY_TYPES));
    assert(JSON.stringify(C.DURATION_UNITS) === JSON.stringify(Prescription.DURATION_UNITS));
    assert(JSON.stringify(C.QUANTITY_UNITS) === JSON.stringify(Prescription.QUANTITY_UNITS));
    assert(JSON.stringify(C.FOOD_TIMING_VALUES) === JSON.stringify(Prescription.FOOD_TIMINGS));
    assert(JSON.stringify(C.ALLERGY_REVIEW_STATUSES) === JSON.stringify(Prescription.ALLERGY_REVIEW_STATUSES));
    assert(JSON.stringify(C.AMENDMENT_TYPES) === JSON.stringify(Prescription.AMENDMENT_TYPES));
    assert(JSON.stringify(C.AUDIT_ENTITY_TYPES) === JSON.stringify(PrescriptionAuditLog.AUDIT_ENTITY_TYPES));
    assert(JSON.stringify(C.AUDIT_ACTIONS) === JSON.stringify(PrescriptionAuditLog.AUDIT_ACTIONS));
    assert(JSON.stringify(C.ACTOR_ROLES) === JSON.stringify(PrescriptionAuditLog.ACTOR_ROLES));

    assert(Object.isFrozen(C.PRESCRIPTION_STATUSES) && Object.isFrozen(C.PRESCRIPTION_LIMITS));
    assert(Object.isFrozen(C.IDENTIFIER_PATTERNS) && Object.isFrozen(C.ALLOWED_SORT_FIELDS));
    try {
      C.PRESCRIPTION_STATUSES.push('tampered');
    } catch (_) {
      // strict or silent reject expected
    }
    assert(!C.PRESCRIPTION_STATUSES.includes('tampered'), 'Constants array must reject mutation');
    const prevMax = C.PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES;
    C.PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES = 9999;
    assert(C.PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES === prevMax, 'Constants limit object must reject mutation');
  });

  await runGroup(
    'Group A2: Pure normalization preserves clinical units, strength display, and distinct formulations',
    [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    async () => {
      assert(N.normalizeWhitespace('  hello   world\t ') === 'hello world');
      assert(N.normalizeCategoryName('  Oral  +  Care ') === 'oral + care');
      assert(N.normalizeMedicineName('  Amoxicillin-Clavulanate  ') === 'amoxicillin-clavulanate');
      assert(N.normalizeGenericName('  Amoxicillin  Trihydrate ') === 'amoxicillin trihydrate');
      assert(N.normalizeBrandName('  Brand-X  ') === 'brand-x');
      assert(N.normalizeManufacturer('  ClinicPharma Pvt. ') === 'clinicpharma pvt.');
      assert(N.preserveStrengthDisplay('  500   mg / 125   mg  ') === '500 mg / 125 mg');
      assert(N.normalizeStrength('500 mg') !== N.normalizeStrength('0.5 g'), 'Never auto-convert mg to g');
      assert(N.normalizeStrength('500 mcg') !== N.normalizeStrength('500 mg'), 'Preserve distinct clinical unit symbols');
      assert(N.normalizeDosageForm('  CAPSULE ') === 'capsule');
      assert(N.normalizeAdministrationRoute('  DENTAL_LOCAL ') === 'dental_local');
      assert(N.normalizeFrequencyType(' SCHEDULED ') === 'scheduled');
      assert(N.normalizeDurationUnit(' DAYS ') === 'days');
      assert(N.normalizeFoodTiming(' AFTER_FOOD ') === 'after_food');

      // Collision-proof catalogue identity even when literal '|' appears inside strings
      const catA = N.normalizeCatalogueIdentity({
        medicineName: 'Med',
        brandName: 'A|B',
        manufacturer: '',
        dosageForm: 'tablet',
        strength: '500 mg',
      });
      const catB = N.normalizeCatalogueIdentity({
        medicineName: 'Med',
        brandName: 'A',
        manufacturer: 'B',
        dosageForm: 'tablet',
        strength: '500 mg',
      });
      assert(catA !== catB, 'Collision-proof identity must distinguish literal pipe boundaries');

      const sig1 = N.normalizeMedicineInstructionIdentity(sampleMedicineItem());
      const sig2 = N.normalizeMedicineInstructionIdentity(
        sampleMedicineItem({
          route: '  ORAL ',
          dose: { amount: 1, unit: ' CAPSULE ', instructions: 'Take   one capsule by mouth ' },
          frequency: { type: 'SCHEDULED', timesPerDay: 3, instructions: ' every   8 hours' },
        })
      );
      const sigDiff = N.normalizeMedicineInstructionIdentity(
        sampleMedicineItem({ frequency: { type: 'interval', intervalHours: 12, instructions: 'Every 12 hours' } })
      );
      assert(sig1 === sig2, 'Normalized instruction identity should match equivalent formatting');
      assert(sig1 !== sigDiff, 'Distinct medication schedule must produce distinct identity');
    }
  );

  // ── GROUP B: Status Transitions (Reqs 16-30) ────────────────────────────────
  await runGroup('Group B1: Prescription status lifecycle, terminal checks & dedicated operations', [16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30], async () => {
    for (const s of ['draft', 'signed', 'cancelled', 'superseded', 'entered_in_error']) {
      assert(T.isValidPrescriptionStatus(s), `Expected valid status ${s}`);
    }
    assert(!T.isValidPrescriptionStatus('released'), 'released must not be treated as a prescription status');
    assert(!T.isValidPrescriptionStatus('completed'), 'completed is not a prescription status');
    assert(!T.isValidPrescriptionStatus(null));

    assert(T.canTransitionPrescription('draft', 'signed').allowed === true);
    assert(T.canTransitionPrescription('draft', 'cancelled').allowed === true);
    assert(T.canTransitionPrescription('draft', 'cancelled').reasonRequired === true);
    assert(T.canTransitionPrescription('signed', 'superseded').allowed === true);
    assert(T.canTransitionPrescription('signed', 'superseded').reasonRequired === true);
    assert(T.canTransitionPrescription('signed', 'entered_in_error').allowed === true);
    assert(T.canTransitionPrescription('signed', 'entered_in_error').reasonRequired === true);

    assert(T.canTransitionPrescription('signed', 'draft').allowed === false);
    assert(T.canTransitionPrescription('cancelled', 'signed').allowed === false);
    assert(T.canTransitionPrescription('superseded', 'draft').allowed === false);
    assert(T.canTransitionPrescription('entered_in_error', 'signed').allowed === false);
    assert(T.canTransitionPrescription('draft', 'superseded').allowed === false);

    assert(T.isTerminalPrescriptionStatus('cancelled') && T.isTerminalPrescriptionStatus('superseded') && T.isTerminalPrescriptionStatus('entered_in_error'));
    assert(!T.isTerminalPrescriptionStatus('draft') && !T.isTerminalPrescriptionStatus('signed'));
    assert(T.isEditablePrescriptionStatus('draft') && !T.isEditablePrescriptionStatus('signed'));
    assert(T.isSignedPrescriptionStatus('signed') && !T.isSignedPrescriptionStatus('draft'));
    assert(T.requiresPrescriptionTransitionReason('cancelled') && T.requiresPrescriptionTransitionReason('superseded') && T.requiresPrescriptionTransitionReason('entered_in_error'));
    assert(!T.requiresPrescriptionTransitionReason('signed'));

    assert(T.canApplyGenericStatusUpdate().allowed === false);
    assert(T.canSignPrescription('draft').allowed === true && T.canSignPrescription('signed').allowed === false);
    assert(T.canCancelPrescription('draft').allowed === true && T.canCancelPrescription('signed').allowed === false);
    assert(T.canSupersedePrescription('signed').allowed === true && T.canSupersedePrescription('draft').allowed === false);
    assert(T.canInvalidatePrescription('signed').allowed === true && T.canInvalidatePrescription('draft').allowed === false);
    assert(T.canAmendPrescription('signed').allowed === true && T.canAmendPrescription('draft').allowed === false);
    const rel = T.canReleasePrescription('signed');
    assert(rel.allowed === true && rel.isSeparateOperationNotStatus === true);
    assert(T.canReleasePrescription('draft').allowed === false);
  });

  // ── GROUP C: Medicine Category Validation (Reqs 31-40) ──────────────────────
  await runGroup('Group C1: MedicineCategory creation, identifier, update, status & list query', [31, 32, 33, 34, 35, 36, 37, 38, 39, 40], async () => {
    await expectPass(agent, 'post', '/categories', { categoryName: 'Analgesics', description: 'Pain management', displayOrder: 1 });
    await expectFail400(agent, 'post', '/categories', { description: 'No name' }, /categoryName is required/i);
    await expectFail400(agent, 'post', '/categories', { categoryName: '   A   ' }, /2-100/i);
    await expectFail400(agent, 'post', '/categories', { categoryName: 'Valid', displayOrder: -1 }, /non-negative integer/i);
    await expectFail400(agent, 'post', '/categories', { categoryName: 'Valid', displayOrder: 1.5 }, /non-negative integer/i);
    await expectFail400(agent, 'post', '/categories', { categoryName: 'Valid', displayOrder: '1' }, /non-negative integer/i);
    await expectFail400(agent, 'post', '/categories', { categoryName: 'X'.repeat(101) }, /2-100/i);

    // Server-controlled / unknown rejection on create
    for (const badField of ['_id', 'categoryId', 'normalizedName', 'slug', 'createdBy', 'updatedBy', 'createdAt', 'deactivatedAt']) {
      await expectFail400(agent, 'post', '/categories', { categoryName: 'Analgesics', [badField]: oid1 }, /server-controlled/i);
    }
    await expectFail400(agent, 'post', '/categories', { categoryName: 'Analgesics', extraBogus: 1 }, /Unsupported or unknown/i);

    // Identifier checks
    await expectPass(agent, 'get', `/categories/${oid1}`);
    await expectPass(agent, 'get', '/categories/MED-CAT-000001');
    await expectPass(agent, 'get', '/categories/MED-CAT-1000000');
    await expectFail400(agent, 'get', '/categories/bad-id', undefined, /MED-CAT-XXXXXX/i);

    // Updates (empty body rejected, partial ok, immutable categoryId/createdBy rejected)
    await expectFail400(agent, 'patch', `/categories/${oid1}`, {}, /empty/i);
    await expectFail400(agent, 'patch', `/categories/${oid1}`, { categoryId: 'MED-CAT-000002' }, /server-controlled/i);
    await expectPass(agent, 'patch', `/categories/${oid1}`, { displayOrder: 5 });

    // Status & list query
    await expectPass(agent, 'patch', `/categories/${oid1}/status`, { isActive: false, deactivationReason: 'Replaced by new group' });
    await expectFail400(agent, 'patch', `/categories/${oid1}/status`, { isActive: 'false' }, /boolean/i);
    await expectFail400(agent, 'patch', `/categories/${oid1}/status`, { isActive: false, deactivatedBy: oid1 }, /server-controlled/i);
    await expectPass(agent, 'get', '/categories?page=1&limit=10&isActive=true&sortBy=displayOrder&sortOrder=asc&search=analgesic');
  });

  // ── GROUP D: Medicine Validation (Reqs 41-55) ───────────────────────────────
  await runGroup('Group D1: Medicine creation, formulation rules, composition, routes, update & server fields', [41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55], async () => {
    const validMed = () => ({
      medicineName: 'Amoxicillin Trihydrate',
      genericName: 'Amoxicillin',
      brandName: 'MoxDent',
      manufacturer: 'ClinicPharma',
      categoryId: oid1,
      dosageForm: 'capsule',
      strength: '500 mg',
      composition: [{ ingredientName: 'Amoxicillin', strengthDescription: '500 mg' }],
      supportedRoutes: ['oral'],
      prescriptionRequired: true,
      isControlledMedicine: false,
    });

    await expectPass(agent, 'post', '/medicines', validMed());
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), medicineName: undefined }, /medicineName is required/i);
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), categoryId: undefined }, /categoryId is required/i);
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), categoryId: 'bad-id' }, /ObjectId/i);
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), strength: undefined }, /strength is required/i);
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), dosageForm: 'suppository' }, /dosageForm must be one of/i);
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), dosageForm: 'other' }, /customDosageFormDescription is required/i);
    await expectPass(agent, 'post', '/medicines', { ...validMed(), dosageForm: 'other', customDosageFormDescription: 'Medicated strip' });

    await expectFail400(agent, 'post', '/medicines', { ...validMed(), supportedRoutes: ['intravenous'] }, /supportedRoutes/i);
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), supportedRoutes: ['oral', ' ORAL '] }, /duplicate/i);
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), supportedRoutes: ['other'] }, /otherRouteDescription is required/i);
    await expectPass(agent, 'post', '/medicines', { ...validMed(), supportedRoutes: ['oral', 'other'], otherRouteDescription: 'Periodontal pocket irrigation' });

    // Composition limits, nested unknown fields & type confusion
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), composition: { ingredientName: 'A', strengthDescription: '1 mg' } }, /array/i);
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), composition: [{ ingredientName: 'A', strengthDescription: '1 mg', extra: true }] }, /Unsupported or unknown field/i);
    const overComp = Array.from({ length: 21 }, (_, idx) => ({ ingredientName: `Ing${idx}`, strengthDescription: '10 mg' }));
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), composition: overComp }, /at most 20/i);

    // Boolean strictness & server-controlled rejection
    await expectFail400(agent, 'post', '/medicines', { ...validMed(), isControlledMedicine: 'true' }, /boolean/i);
    for (const srv of ['_id', 'medicineId', 'normalizedName', 'normalizedGenericName', 'catalogueIdentityKey', 'createdBy', 'lastReviewedBy', 'lastReviewedAt']) {
      await expectFail400(agent, 'post', '/medicines', { ...validMed(), [srv]: 'tamper' }, /server-controlled/i);
    }

    // Partial update & status/list
    await expectPass(agent, 'get', '/medicines/MED-000001');
    await expectFail400(agent, 'patch', `/medicines/${oid2}`, {}, /empty/i);
    await expectPass(agent, 'patch', `/medicines/${oid2}`, { precautions: 'Take with water' });
    await expectFail400(agent, 'patch', `/medicines/${oid2}`, { dosageForm: 'other', customDosageFormDescription: '' }, /cannot be empty/i);
    await expectPass(agent, 'patch', `/medicines/${oid2}/status`, { isActive: true });
    await expectPass(agent, 'get', '/medicines?dosageForm=capsule&route=oral&prescriptionRequired=true&isControlledMedicine=false');
  });

  // ── GROUP E: Prescription Draft Validation (Reqs 56-70) ─────────────────────
  await runGroup('Group E1: Prescription draft creation, encounter contexts, limits & draft update', [56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70], async () => {
    const baseDraft = () => ({
      patientId: oid1,
      appointmentId: oid2,
      prescriptionTitle: 'Post-extraction analgesia',
      diagnosisSummary: 'Acute localized pain',
      medicines: [sampleMedicineItem()],
    });

    await expectPass(agent, 'post', '/prescriptions', baseDraft());
    await expectPass(agent, 'post', '/prescriptions', { patientId: oid1, treatmentId: oid2, diagnosisIds: [oid3, oid4], medicines: [] });
    await expectPass(agent, 'post', '/prescriptions', { patientId: oid1, treatmentSessionId: oid2 });

    await expectFail400(agent, 'post', '/prescriptions', { appointmentId: oid2 }, /patientId is required/i);
    await expectFail400(agent, 'post', '/prescriptions', { patientId: 'bad', appointmentId: oid2 }, /ObjectId/i);
    await expectFail400(agent, 'post', '/prescriptions', { patientId: oid1, prescriptionTitle: 'No encounter' }, /At least one encounter/i);
    await expectFail400(agent, 'post', '/prescriptions', { patientId: oid1, appointmentId: 'bad' }, /appointmentId must be a valid/i);
    await expectFail400(agent, 'post', '/prescriptions', { patientId: oid1, appointmentId: oid2, diagnosisIds: [oid3] }, /treatmentId or treatmentSessionId/i);
    await expectFail400(agent, 'post', '/prescriptions', { patientId: oid1, treatmentId: oid2, diagnosisIds: [oid3, oid3] }, /unique valid MongoDB ObjectIds/i);
    const tooManyDx = Array.from({ length: 31 }, () => new mongoose.Types.ObjectId().toString());
    await expectFail400(agent, 'post', '/prescriptions', { patientId: oid1, treatmentId: oid2, diagnosisIds: tooManyDx }, /at most 30/i);

    const fiftyOneMeds = Array.from({ length: 51 }, (_, idx) =>
      sampleMedicineItem({ sequenceOrder: idx + 1, frequency: { type: 'custom', instructions: `Slot ${idx + 1}` } })
    );
    await expectFail400(agent, 'post', '/prescriptions', { ...baseDraft(), medicines: fiftyOneMeds }, /at most 50/i);
    await expectFail400(agent, 'post', '/prescriptions', { ...baseDraft(), medicines: {} }, /array/i);

    await expectFail400(agent, 'post', '/prescriptions', { ...baseDraft(), status: 'signed' }, /server-controlled/i);
    await expectFail400(agent, 'post', '/prescriptions', { ...baseDraft(), dentistId: oid4 }, /server-controlled/i);
    await expectFail400(agent, 'patch', `/prescriptions/${oid1}`, { version: 0 }, /At least one editable field/i);
    await expectPass(agent, 'patch', `/prescriptions/${oid1}`, { version: 0, diagnosisSummary: 'Updated summary' });
    await expectFail400(agent, 'patch', `/prescriptions/${oid1}`, { version: '0', diagnosisSummary: 'Updated summary' }, /non-negative integer/i);
  });

  // ── GROUP F: Embedded Prescription Medicine Validation (Reqs 71-90) ─────────
  await runGroup('Group F1: Embedded medicine dose, snapshot, route, frequency, duration, quantity, food & dates', [71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90], async () => {
    const addPath = `/prescriptions/${oid1}/medicines`;
    await expectPass(agent, 'post', addPath, { version: 0, ...sampleMedicineItem() });
    await expectPass(agent, 'post', addPath, {
      version: 0,
      ...sampleMedicineItem({ dose: { instructions: 'Apply thin film to affected gingiva' }, route: 'topical', frequency: { type: 'interval', intervalHours: 12 } }),
    });

    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ medicineId: undefined }) }, /medicineId is required/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ medicineId: 'bad' }) }, /ObjectId/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ medicineSnapshot: { medicineName: 'Spoofed' } }) }, /server-controlled/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ dose: { amount: -1, unit: 'mg' } }) }, /positive finite number/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ dose: { amount: null, unit: 'mg' } }) }, /positive finite/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ dose: { amount: 1 } }) }, /dose\.unit is required/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ dose: { amount: '1', unit: 'capsule' } }) }, /positive finite/i);

    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ route: 'subcutaneous' }) }, /route must be one of/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ frequency: { type: 'scheduled', timesPerDay: 2, intervalHours: 12 } }) }, /intervalHours cannot be supplied/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ frequency: { type: 'as_needed' } }) }, /requires frequency instructions or asNeededInstructions/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ duration: { unit: 'days', value: -2 } }) }, /positive finite/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ duration: { unit: 'custom' } }) }, /duration\.instructions is required/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ quantity: 0, quantityUnit: 'capsule' }) }, /positive finite/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ quantity: 10, quantityUnit: undefined }) }, /quantityUnit is required/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ foodTiming: 'midnight' }) }, /foodTiming must be one of/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ foodTiming: 'custom' }) }, /foodTimingInstructions is required/i);
    await expectFail400(agent, 'post', addPath, { version: 0, ...sampleMedicineItem({ startDate: '2026-12-10', endDate: '2026-12-05' }) }, /cannot precede/i);

    // Partial update & remove medicine item
    await expectPass(agent, 'patch', `/prescriptions/${oid1}/medicines/${oid2}`, { version: 1, quantity: 20 });
    await expectFail400(agent, 'patch', `/prescriptions/${oid1}/medicines/${oid2}`, { version: 1 }, /At least one medicine instruction field/i);
    await expectPass(agent, 'delete', `/prescriptions/${oid1}/medicines/${oid2}`, { version: 1 });
  });

  // ── GROUP G: Clinical Operations (Reqs 91-105) ──────────────────────────────
  await runGroup('Group G1: Allergy review, sign, cancel, supersede/replace, invalidate, amend & release', [91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105], async () => {
    await expectPass(agent, 'patch', `/prescriptions/${oid1}/allergy-review`, { version: 0, status: 'reviewed', clinicalNotes: 'NKDA per patient chart' });
    await expectFail400(agent, 'patch', `/prescriptions/${oid1}/allergy-review`, { version: 0, status: 'clear' }, /status must be one of/i);
    await expectFail400(agent, 'patch', `/prescriptions/${oid1}/allergy-review`, { version: 0, status: 'reviewed', reviewedBy: oid2 }, /server-controlled/i);

    await expectPass(agent, 'post', `/prescriptions/${oid1}/sign`, { version: 1, confirmClinicalReview: true });
    await expectFail400(agent, 'post', `/prescriptions/${oid1}/sign`, {}, /version is required/i);
    await expectFail400(agent, 'post', `/prescriptions/${oid1}/sign`, { version: -1 }, /non-negative integer/i);
    await expectFail400(agent, 'post', `/prescriptions/${oid1}/sign`, { version: 1, signedBy: oid2 }, /server-controlled/i);

    await expectPass(agent, 'post', `/prescriptions/${oid1}/cancel`, { version: 1, cancellationReason: 'Patient procedure postponed' });
    await expectFail400(agent, 'post', `/prescriptions/${oid1}/cancel`, { version: 1, cancellationReason: '   ' }, /non-empty string/i);

    await expectPass(agent, 'post', `/prescriptions/${oid1}/replace`, {
      version: 2,
      supersessionReason: 'Adjusted antibiotic regimen after culture result',
      appointmentId: oid2,
      medicines: [sampleMedicineItem({ quantity: 21 })],
    });
    await expectFail400(
      agent,
      'post',
      `/prescriptions/${oid1}/replace`,
      { version: 2, supersessionReason: 'Updated', supersededByPrescriptionId: oid3 },
      /server-controlled/i
    );

    await expectPass(agent, 'post', `/prescriptions/${oid1}/invalidate`, { version: 2, enteredInErrorReason: 'Selected wrong patient profile' });

    await expectPass(agent, 'post', `/prescriptions/${oid1}/amendments`, {
      version: 2,
      amendmentType: 'clarification',
      reason: 'Clarified fluid guidance',
      clarificationText: 'Ensure adequate hydration throughout therapy.',
    });
    await expectFail400(
      agent,
      'post',
      `/prescriptions/${oid1}/amendments`,
      {
        version: 2,
        amendmentType: 'replacement_reference',
        reason: 'Linked replacement',
        clarificationText: 'See replacement',
      },
      /relatedPrescriptionId is required/i
    );
    await expectFail400(
      agent,
      'post',
      `/prescriptions/${oid1}/amendments`,
      {
        version: 2,
        amendmentType: 'clarification',
        reason: 'Attempted dosage change',
        clarificationText: 'Change dose',
        medicines: [sampleMedicineItem()],
      },
      /server-controlled/i
    );

    await expectPass(agent, 'post', `/prescriptions/${oid1}/release`, { version: 2, releaseReason: 'Patient requested digital copy' });
    await expectFail400(agent, 'post', `/prescriptions/${oid1}/release`, { version: 2, releaseReason: '' }, /non-empty string/i);
    await expectFail400(
      agent,
      'post',
      `/prescriptions/${oid1}/release`,
      { version: 2, releaseReason: 'Valid', patientFacingSnapshot: {} },
      /server-controlled/i
    );
  });

  // ── GROUP H: Query, Security, Privacy, Immutability & Regression (Reqs 106-120) ──
  await runGroup(
    'Group H1: Query pagination/filtering, security payloads, duplicate medicines, error privacy & regression',
    [106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120],
    async () => {
      await expectPass(agent, 'get', `/prescriptions?page=1&limit=20&status=signed&patientId=${oid1}&released=true&fromDate=2026-01-01&toDate=2026-12-31&sortBy=prescriptionDate&sortOrder=desc`);
      await expectFail400(agent, 'get', '/prescriptions?page=0', undefined, /positive integer/i);
      await expectFail400(agent, 'get', '/prescriptions?limit=101', undefined, /between 1 and 100/i);
      await expectFail400(agent, 'get', '/prescriptions?sortBy=privateClinicalNotes', undefined, /sortBy must be one of/i);
      await expectFail400(agent, 'get', '/prescriptions?fromDate=2026-12-10&toDate=2026-12-01', undefined, /cannot precede/i);

      // NoSQL operator, prototype pollution, null-byte, nested unknown & dotted key attacks
      await expectFail400(agent, 'get', '/prescriptions?status[$ne]=draft', undefined, /Prohibited|Scalar|Unsupported/i);
      await expectFail400(
        agent,
        'post',
        '/categories',
        '{"categoryName":"Analgesics","__proto__":{"polluted":true}}',
        undefined
      );
      await expectFail400(agent, 'post', '/categories', { categoryName: 'Analgesics\0Injected' }, /Null byte/i);
      await expectFail400(agent, 'post', '/categories', { 'categoryName.nested': 'X' }, /Prohibited or unsafe key/i);
      await expectFail400(
        agent,
        'post',
        '/prescriptions',
        { patientId: oid1, appointmentId: oid2, medicines: [sampleMedicineItem({ unexpectedNested: 'bad' })] },
        /Unsupported or unknown field/i
      );

      // Duplicate exact medicine instructions rejected vs distinct schedule allowed
      await expectFail400(
        agent,
        'post',
        '/prescriptions',
        {
          patientId: oid1,
          appointmentId: oid2,
          medicines: [sampleMedicineItem(), sampleMedicineItem()],
        },
        /Duplicate identical medicine instructions/i
      );
      await expectPass(agent, 'post', '/prescriptions', {
        patientId: oid1,
        appointmentId: oid2,
        medicines: [
          sampleMedicineItem({ sequenceOrder: 1 }),
          sampleMedicineItem({
            sequenceOrder: 2,
            dose: { amount: 2, unit: 'capsule', instructions: 'Take two capsules at night' },
            frequency: { type: 'custom', instructions: 'Single bedtime dose' },
          }),
        ],
      });

      // Audit & PDF queries (including unsafe filePath rejection)
      await expectPass(agent, 'get', '/prescriptions/audit?page=1&limit=10&action=sign&entityType=Prescription&sortOrder=desc');
      await expectPass(agent, 'get', `/prescriptions/${oid1}/pdf?releaseVersion=1&disposition=inline`);
      await expectFail400(agent, 'get', `/prescriptions/${oid1}/pdf?filePath=../../etc/passwd`, undefined, /Unsupported query parameter/i);
      await expectFail400(agent, 'get', `/prescriptions/${oid1}/pdf?filename=rx.pdf`, undefined, /Unsupported query parameter/i);

      // Error response privacy: never echo sensitive clinical text in error responses
      const secretNote = `SECRET_NOTE_${crypto.randomBytes(4).toString('hex')}`;
      const errRes = await expectFail400(agent, 'post', '/prescriptions', {
        patientId: oid1,
        appointmentId: oid2,
        privateClinicalNotes: secretNote,
        status: 'signed',
      });
      assert(!JSON.stringify(errRes.body).includes(secretNote), 'Validation error must never echo privateClinicalNotes');

      // Pure helpers never mutate original input objects
      const origInput = Object.freeze({
        patientId: oid1,
        dose: Object.freeze({ amount: 1, unit: ' tablet ', instructions: ' After  food ' }),
        route: ' ORAL ',
        frequency: Object.freeze({ type: 'SCHEDULED', timesPerDay: 2 }),
      });
      const sig = N.normalizeMedicineInstructionIdentity(origInput);
      assert(typeof sig === 'string' && origInput.route === ' ORAL ' && origInput.dose.unit === ' tablet ');
      assert(V.findPayloadSecurityIssue(origInput) === null);

      // Existing model/route regression & zero DB connection check
      const mountedRouters = app._router.stack.filter((layer) => layer.name === 'router');
      assert(mountedRouters.length === 13, `Expected 13 mounted routers, got ${mountedRouters.length}`);
      assert(mongoose.connection.readyState === 0, 'Mongoose ReadyState must remain 0 throughout offline Step 8.2 tests');
    }
  );

  // Supertest prototype pollution JSON raw header helper fix check: verify raw JSON with __proto__ fails on body
  const protoRes = await request(harness)
    .post('/categories')
    .set('Content-Type', 'application/json')
    .send('{"categoryName":"Analgesics","__proto__":{"isAdmin":true}}');
  assert(protoRes.status === 400, 'Raw JSON __proto__ payload must be rejected with 400');

  const expectedCount = 120;
  for (let i = 1; i <= expectedCount; i += 1) {
    assert(coveredRequirements.has(i), `Coverage requirement ${i} was not mapped/covered`);
  }

  console.log('\n==============================================================');
  console.log('Phase 8 Step 8.2 Summary');
  console.log('==============================================================');
  console.log(`Executed test groups: ${stats.executed} (${stats.passed} passed, ${stats.failed} failed, ${stats.skipped} skipped)`);
  console.log(`Mapped coverage requirements: ${coveredRequirements.size}/${expectedCount}`);
  console.log(`Mongoose ReadyState: ${mongoose.connection.readyState}`);
  console.log(`Exit code: ${stats.failed > 0 ? 1 : 0}`);
  console.log('==============================================================\n');

  process.exit(stats.failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal Step 8.2 test error:', err.message);
  process.exit(1);
});
