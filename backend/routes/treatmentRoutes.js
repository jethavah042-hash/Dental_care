const express = require('express');
const router = express.Router();

const { protect, authorizeRoles } = require('../middleware/authMiddleware');
const ctrl = require('../controllers/treatmentController');
const {
  treatmentIdParamValidator,
  patientIdParamValidator,
  dentistIdParamValidator,
  createTreatmentValidator,
  listTreatmentsQueryValidator,
  updateTreatmentValidator,
  updateTreatmentStatusValidator,
  addDiagnosisValidator,
  updateDiagnosisValidator,
  addProcedureValidator,
  updateProcedureValidator,
  updateProcedureStatusValidator,
  updateFollowUpValidator,
  createFollowUpAppointmentValidator,
  transferTreatmentValidator,
  releaseTreatmentValidator,
} = require('../validators/treatmentValidator');

router.use(protect);

// Static routes MUST be registered before dynamic /:id routes
router.get('/stats', authorizeRoles('admin', 'receptionist', 'dentist'), ctrl.getTreatmentStats);
router.get('/my', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), listTreatmentsQueryValidator, ctrl.getMyTreatments);
router.get('/patient/:patientId', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), patientIdParamValidator, listTreatmentsQueryValidator, ctrl.getTreatmentsByPatient);
router.get('/dentist/:dentistId', authorizeRoles('admin', 'receptionist', 'dentist'), dentistIdParamValidator, listTreatmentsQueryValidator, ctrl.getTreatmentsByDentist);

// Collection routes
router.post('/', authorizeRoles('dentist'), createTreatmentValidator, ctrl.createTreatment);
router.get('/', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), listTreatmentsQueryValidator, ctrl.getAllTreatments);

// Dynamic /:id routes
router.get('/:id', authorizeRoles('admin', 'receptionist', 'dentist', 'patient'), treatmentIdParamValidator, ctrl.getTreatmentById);
router.patch('/:id', authorizeRoles('dentist'), updateTreatmentValidator, ctrl.updateTreatment);
router.patch('/:id/status', authorizeRoles('dentist'), updateTreatmentStatusValidator, ctrl.updateTreatmentStatus);
router.post('/:id/diagnoses', authorizeRoles('dentist'), addDiagnosisValidator, ctrl.addDiagnosis);
router.patch('/:id/diagnoses/:diagnosisId', authorizeRoles('dentist'), updateDiagnosisValidator, ctrl.updateDiagnosis);
router.post('/:id/procedures', authorizeRoles('dentist'), addProcedureValidator, ctrl.addTreatmentProcedure);
router.patch('/:id/procedures/:procedureId', authorizeRoles('dentist'), updateProcedureValidator, ctrl.updateTreatmentProcedure);
router.patch('/:id/procedures/:procedureId/status', authorizeRoles('dentist'), updateProcedureStatusValidator, ctrl.updateProcedureStatus);
router.patch('/:id/follow-up', authorizeRoles('dentist'), updateFollowUpValidator, ctrl.updateFollowUp);
router.post('/:id/follow-up-appointments', authorizeRoles('admin', 'dentist'), createFollowUpAppointmentValidator, ctrl.createFollowUpAppointment);
router.patch('/:id/transfer', authorizeRoles('admin'), transferTreatmentValidator, ctrl.transferTreatment);
router.post('/:id/release', authorizeRoles('dentist'), releaseTreatmentValidator, ctrl.releaseTreatment);
router.get('/:id/audit-history', authorizeRoles('admin', 'dentist'), treatmentIdParamValidator, ctrl.getTreatmentAuditHistory);

module.exports = router;
