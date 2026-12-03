const express = require('express');
const router = express.Router();
const { protect, authorizeRoles } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/dentalServiceController');
const {
  identifierValidator,
  createDentalServiceValidator,
  updateDentalServiceValidator,
  statusValidator,
  featuredValidator,
  assignmentsValidator,
  listValidator,
} = require('../validators/dentalServiceValidator');

// Public catalogue
router.get('/catalogue', listValidator, ctrl.getCatalogue);
router.get('/featured', ctrl.getFeaturedServices);
router.get('/category/:categoryId', ctrl.getServicesByCategory);
router.get('/dentist/:dentistId', ctrl.getServicesByDentist);

// Protected list and administration
router.use(protect);

router.get('/stats', authorizeRoles('admin', 'receptionist'), ctrl.getServiceStats);

router.post('/', authorizeRoles('admin', 'receptionist'), createDentalServiceValidator, ctrl.createDentalService);
router.get('/', authorizeRoles('admin', 'receptionist', 'dentist'), listValidator, ctrl.listDentalServices);

router.get('/slug/:id', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), identifierValidator, ctrl.getDentalService);
router.get('/:id', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), identifierValidator, ctrl.getDentalService);
router.patch('/:id', authorizeRoles('admin', 'receptionist'), updateDentalServiceValidator, ctrl.updateDentalService);
router.patch('/:id/status', authorizeRoles('admin', 'receptionist'), statusValidator, ctrl.updateServiceStatus);
router.patch('/:id/featured', authorizeRoles('admin'), featuredValidator, ctrl.updateFeaturedStatus);
router.patch('/:id/dentists', authorizeRoles('admin', 'receptionist'), assignmentsValidator, ctrl.updateDentistAssignments);
router.delete('/:id', authorizeRoles('admin'), identifierValidator, ctrl.deleteDentalService);

module.exports = router;
