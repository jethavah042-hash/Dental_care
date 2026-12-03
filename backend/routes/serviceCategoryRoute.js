const express = require('express');
const router = express.Router();
const { protect, authorizeRoles } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/serviceCategoryController');
const {
  identifierValidator,
  createCategoryValidator,
  updateCategoryValidator,
  statusValidator,
  listValidator,
} = require('../validators/serviceCategoryValidator');

// Public catalogue reads
router.get('/', listValidator, ctrl.listCategories);
router.get('/:id', identifierValidator, ctrl.getCategory);

// Protected administration
router.post('/', protect, authorizeRoles('admin', 'receptionist'), createCategoryValidator, ctrl.createCategory);
router.patch('/:id', protect, authorizeRoles('admin', 'receptionist'), updateCategoryValidator, ctrl.updateCategory);
router.patch('/:id/status', protect, authorizeRoles('admin'), statusValidator, ctrl.updateCategoryStatus);
router.delete('/:id', protect, authorizeRoles('admin'), identifierValidator, ctrl.deleteCategory);

module.exports = router;
