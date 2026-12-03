const express = require('express');
const router = express.Router();

const { protect, authorizeRoles } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/treatmentSessionController');
const {
  sessionIdentifierValidator,
  treatmentIdentifierValidator,
  createSessionValidator,
  updateSessionValidator,
  updateSessionStatusValidator,
  finalizeSessionValidator,
  addAmendmentValidator,
  releaseSessionValidator,
  listSessionsQueryValidator,
} = require('../validators/treatmentSessionValidator');

router.use(protect);

// Specific sub-path before dynamic /:id routes
router.get(
  '/treatment/:treatmentId',
  authorizeRoles('admin', 'receptionist', 'dentist', 'patient'),
  treatmentIdentifierValidator,
  listSessionsQueryValidator,
  ctrl.getSessionsByTreatment
);

router.post('/', authorizeRoles('dentist'), createSessionValidator, ctrl.createTreatmentSession);
router.get('/:id', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), sessionIdentifierValidator, ctrl.getTreatmentSessionById);
router.patch('/:id', authorizeRoles('dentist'), updateSessionValidator, ctrl.updateTreatmentSession);
router.patch('/:id/status', authorizeRoles('dentist'), updateSessionStatusValidator, ctrl.updateSessionStatus);
router.post('/:id/finalize', authorizeRoles('dentist'), finalizeSessionValidator, ctrl.finalizeTreatmentSession);
router.post('/:id/amendments', authorizeRoles('dentist'), addAmendmentValidator, ctrl.addSessionAmendment);
router.post('/:id/release', authorizeRoles('dentist'), releaseSessionValidator, ctrl.releaseTreatmentSession);

module.exports = router;
