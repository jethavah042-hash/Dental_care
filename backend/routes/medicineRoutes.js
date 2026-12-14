const express = require('express');
const router = express.Router();

const { protect, authorizeRoles } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/medicineController');
const {
  medicineIdentifierValidator,
  medicineCategoryParamValidator,
  createMedicineValidator,
  updateMedicineValidator,
  updateMedicineStatusValidator,
  listMedicinesQueryValidator,
  medicineAuditQueryValidator,
  noQueryValidator,
} = require('../validators/medicineValidator');

router.use(protect);

// Static & specific prefix routes MUST be registered before parameterized /:id routes
router.get('/active', authorizeRoles('admin', 'dentist'), listMedicinesQueryValidator, ctrl.getActiveMedicines);
router.get('/stats', authorizeRoles('admin'), noQueryValidator, ctrl.getMedicineStats);
router.get(
  '/category/:categoryId',
  authorizeRoles('admin', 'dentist'),
  medicineCategoryParamValidator,
  listMedicinesQueryValidator,
  ctrl.getMedicinesByCategory
);

// Collection routes
router.post('/', authorizeRoles('admin'), createMedicineValidator, ctrl.createMedicine);
router.get('/', authorizeRoles('admin', 'dentist'), listMedicinesQueryValidator, ctrl.getMedicines);

// Dynamic /:id routes (resolveMedicineForPrescription is strictly internal; never exposed)
router.get('/:id', authorizeRoles('admin', 'dentist'), medicineIdentifierValidator, noQueryValidator, ctrl.getMedicineById);
router.patch('/:id', authorizeRoles('admin'), updateMedicineValidator, ctrl.updateMedicine);
router.patch('/:id/status', authorizeRoles('admin'), updateMedicineStatusValidator, ctrl.updateMedicineStatus);
router.get('/:id/audit-history', authorizeRoles('admin'), medicineAuditQueryValidator, ctrl.getMedicineAuditHistory);

module.exports = router;
