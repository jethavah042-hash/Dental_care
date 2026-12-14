const express = require('express');
const router = express.Router();

const { protect, authorizeRoles } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/prescriptionController');
const {
  prescriptionIdentifierValidator,
  patientIdentifierValidator,
  dentistIdentifierValidator,
  createPrescriptionValidator,
  updatePrescriptionValidator,
  addPrescriptionMedicineValidator,
  updatePrescriptionMedicineValidator,
  removePrescriptionMedicineValidator,
  updateAllergyReviewValidator,
  signPrescriptionValidator,
  signReplacementPrescriptionValidator,
  cancelPrescriptionValidator,
  createReplacementPrescriptionValidator,
  invalidatePrescriptionValidator,
  addPrescriptionAmendmentValidator,
  releasePrescriptionValidator,
  listPrescriptionsQueryValidator,
  myPrescriptionsQueryValidator,
  prescriptionStatsQueryValidator,
  prescriptionDetailQueryValidator,
  prescriptionAuditQueryValidator,
} = require('../validators/prescriptionValidator');
const {
  clinicalPrescriptionPdfValidator,
  patientPrescriptionPdfValidator,
} = require('../validators/prescriptionPdfValidator');

router.use(protect);

// Static & sub-resource routes MUST be registered before parameterized /:id routes
router.get('/stats', authorizeRoles('admin', 'dentist'), prescriptionStatsQueryValidator, ctrl.getPrescriptionStats);
router.get('/my', authorizeRoles('patient'), myPrescriptionsQueryValidator, ctrl.getMyPrescriptions);
router.get(
  '/patient/:patientId',
  authorizeRoles('admin', 'receptionist', 'dentist', 'patient'),
  patientIdentifierValidator,
  listPrescriptionsQueryValidator,
  ctrl.getPrescriptionsByPatient
);
router.get(
  '/dentist/:dentistId',
  authorizeRoles('admin', 'receptionist', 'dentist'),
  dentistIdentifierValidator,
  listPrescriptionsQueryValidator,
  ctrl.getPrescriptionsByDentist
);

// Collection routes
router.post('/', authorizeRoles('dentist'), createPrescriptionValidator, ctrl.createPrescription);
router.get('/', authorizeRoles('admin', 'receptionist', 'dentist'), listPrescriptionsQueryValidator, ctrl.getPrescriptions);

// Dynamic /:id routes (generic status mutation & physical deletion intentionally excluded)
router.get('/:id', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), prescriptionDetailQueryValidator, ctrl.getPrescriptionById);
router.patch('/:id', authorizeRoles('dentist'), updatePrescriptionValidator, ctrl.updatePrescription);

router.post('/:id/medicines', authorizeRoles('dentist'), addPrescriptionMedicineValidator, ctrl.addPrescriptionMedicine);
router.patch(
  '/:id/medicines/:medicineItemId',
  authorizeRoles('dentist'),
  updatePrescriptionMedicineValidator,
  ctrl.updatePrescriptionMedicine
);
router.delete(
  '/:id/medicines/:medicineItemId',
  authorizeRoles('dentist'),
  removePrescriptionMedicineValidator,
  ctrl.removePrescriptionMedicine
);

router.patch('/:id/allergy-review', authorizeRoles('dentist'), updateAllergyReviewValidator, ctrl.updateAllergyReview);
router.patch('/:id/cancel', authorizeRoles('dentist'), cancelPrescriptionValidator, ctrl.cancelPrescription);
router.get(
  '/:id/audit-history',
  authorizeRoles('admin', 'dentist'),
  prescriptionIdentifierValidator,
  prescriptionAuditQueryValidator,
  ctrl.getPrescriptionAuditHistory
);

router.post('/:id/sign', authorizeRoles('dentist'), signPrescriptionValidator, ctrl.signPrescription);
router.post('/:id/amendments', authorizeRoles('dentist'), addPrescriptionAmendmentValidator, ctrl.addPrescriptionAmendment);
router.post('/:id/replacements', authorizeRoles('dentist'), createReplacementPrescriptionValidator, ctrl.createReplacementPrescription);
router.post(
  '/:id/sign-replacement',
  authorizeRoles('dentist'),
  signReplacementPrescriptionValidator,
  ctrl.signReplacementPrescription
);
router.post(
  '/:id/entered-in-error',
  authorizeRoles('dentist'),
  invalidatePrescriptionValidator,
  ctrl.markPrescriptionEnteredInError
);
router.post('/:id/release', authorizeRoles('dentist'), releasePrescriptionValidator, ctrl.releasePrescription);
router.get('/:id/pdf', authorizeRoles('dentist'), clinicalPrescriptionPdfValidator, ctrl.generatePrescriptionPdf);
router.get('/:id/patient-pdf', authorizeRoles('patient'), patientPrescriptionPdfValidator, ctrl.generatePatientPrescriptionPdf);

module.exports = router;
