const express = require('express');
const router = express.Router();

const { protect, authorizeRoles } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/dentalChartController');
const {
  patientIdParamValidator,
  toothParamValidator,
  createDentalChartValidator,
  updateDentalChartValidator,
  updateToothValidator,
  updateToothSurfaceValidator,
  chartHistoryQueryValidator,
  releaseDentalChartValidator,
} = require('../validators/dentalChartValidator');

router.use(protect);

// Static route before patient-scoped routes
router.get('/my', authorizeRoles('patient'), ctrl.getMyDentalChart);

router.post('/', authorizeRoles('dentist'), createDentalChartValidator, ctrl.createDentalChart);

router.get('/patient/:patientId', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), patientIdParamValidator, ctrl.getDentalChartByPatient);
router.patch('/patient/:patientId', authorizeRoles('dentist'), updateDentalChartValidator, ctrl.updateDentalChart);
router.get('/patient/:patientId/teeth/:toothNumber', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), toothParamValidator, ctrl.getToothDetails);
router.patch('/patient/:patientId/teeth/:toothNumber', authorizeRoles('dentist'), updateToothValidator, ctrl.updateTooth);
router.patch('/patient/:patientId/teeth/:toothNumber/surfaces/:surfaceCode', authorizeRoles('dentist'), updateToothSurfaceValidator, ctrl.updateToothSurface);
router.get('/patient/:patientId/history', authorizeRoles('admin', 'receptionist', 'dentist'), chartHistoryQueryValidator, ctrl.getDentalChartHistory);
router.post('/patient/:patientId/release', authorizeRoles('dentist'), releaseDentalChartValidator, ctrl.releaseDentalChart);

module.exports = router;
