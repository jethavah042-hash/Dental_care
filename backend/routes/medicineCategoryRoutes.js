const express = require('express');
const router = express.Router();

const { protect, authorizeRoles } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/medicineCategoryController');
const {
  categoryIdentifierValidator,
  createMedicineCategoryValidator,
  updateMedicineCategoryValidator,
  updateMedicineCategoryStatusValidator,
  listMedicineCategoriesQueryValidator,
  activeMedicineCategoriesQueryValidator,
  medicineCategoryAuditQueryValidator,
  noQueryValidator,
} = require('../validators/medicineCategoryValidator');

router.use(protect);

// Static routes MUST be registered before parameterized /:id routes
router.get(
  '/active',
  authorizeRoles('admin', 'dentist'),
  activeMedicineCategoriesQueryValidator,
  ctrl.getActiveMedicineCategories
);
router.get(
  '/stats',
  authorizeRoles('admin'),
  noQueryValidator,
  ctrl.getMedicineCategoryStats
);

// Collection routes
router.post('/', authorizeRoles('admin'), createMedicineCategoryValidator, ctrl.createMedicineCategory);
router.get('/', authorizeRoles('admin', 'dentist'), listMedicineCategoriesQueryValidator, ctrl.getMedicineCategories);

// Dynamic /:id routes
router.get('/:id', authorizeRoles('admin', 'dentist'), categoryIdentifierValidator, noQueryValidator, ctrl.getMedicineCategoryById);
router.patch('/:id', authorizeRoles('admin'), updateMedicineCategoryValidator, ctrl.updateMedicineCategory);
router.patch('/:id/status', authorizeRoles('admin'), updateMedicineCategoryStatusValidator, ctrl.updateMedicineCategoryStatus);
router.get('/:id/audit-history', authorizeRoles('admin'), medicineCategoryAuditQueryValidator, ctrl.getMedicineCategoryAuditHistory);

module.exports = router;
