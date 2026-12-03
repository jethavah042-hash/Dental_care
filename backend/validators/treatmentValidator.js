const { body, param, query } = require('express-validator');
const mongoose = require('mongoose');
const { isValidFdiNumber } = require('../utils/toothNumbering');

const isValidObjectId = (value) => mongoose.Types.ObjectId.isValid(value);

const TREATMENT_STATUSES = ['draft', 'planned', 'in_progress', 'on_hold', 'completed', 'cancelled', 'discontinued'];
const PRIORITIES = ['routine', 'urgent', 'emergency'];
const PROCEDURE_STATUSES = ['planned', 'in_progress', 'completed', 'deferred', 'cancelled'];
const DIAGNOSIS_SEVERITIES = ['mild', 'moderate', 'severe', 'unspecified'];
const DIAGNOSIS_TYPES = ['provisional', 'confirmed', 'differential'];
const DIAGNOSIS_STATUSES = ['active', 'resolved', 'revised', 'entered_in_error'];

function hasUniqueNormalizedTeeth(arr) {
  if (!Array.isArray(arr)) return false;
  const normalized = arr.map((item) => (item == null ? '' : String(item).trim()));
  if (normalized.some((item) => !isValidFdiNumber(item))) return false;
  return new Set(normalized).size === normalized.length;
}

const treatmentIdParamValidator = [
  param('id').custom((value) => {
    if (!isValidObjectId(value) && !/^DENT-TRT-\d{6}$/i.test(String(value))) {
      throw new Error('Invalid treatment identifier');
    }
    return true;
  }),
];

const patientIdParamValidator = [
  param('patientId').custom(isValidObjectId).withMessage('Invalid patientId'),
];

const dentistIdParamValidator = [
  param('dentistId').custom(isValidObjectId).withMessage('Invalid dentistId'),
];

const diagnosisIdParamValidator = [
  param('diagnosisId').custom(isValidObjectId).withMessage('Invalid diagnosisId'),
];

const procedureIdParamValidator = [
  param('procedureId').custom(isValidObjectId).withMessage('Invalid procedureId'),
];

const createTreatmentValidator = [
  body('patientId').notEmpty().withMessage('patientId is required').custom(isValidObjectId).withMessage('Invalid patientId'),
  body('dentistId').notEmpty().withMessage('dentistId is required').custom(isValidObjectId).withMessage('Invalid dentistId'),
  body('appointmentId').notEmpty().withMessage('appointmentId is required').custom(isValidObjectId).withMessage('Invalid appointmentId'),
  body('dentalServiceId').optional().custom(isValidObjectId).withMessage('Invalid dentalServiceId'),
  body('treatmentTitle').isString().trim().isLength({ min: 1, max: 150 }).withMessage('treatmentTitle length must be 1-150'),
  body('chiefComplaint').isString().trim().isLength({ min: 1, max: 2000 }).withMessage('chiefComplaint length must be 1-2000'),
  body('symptoms').optional().isArray().withMessage('symptoms must be an array'),
  body('affectedTeeth')
    .optional()
    .isArray()
    .withMessage('affectedTeeth must be an array')
    .custom(hasUniqueNormalizedTeeth)
    .withMessage('affectedTeeth must contain unique valid FDI tooth numbers'),
  body('treatmentPlan')
    .optional()
    .isArray()
    .withMessage('treatmentPlan must be an array')
    .custom((plans) => {
      for (const p of plans) {
        if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
        if (!p.procedureName || typeof p.procedureName !== 'string' || !p.procedureName.trim()) return false;
        if (p.isRequired !== undefined && typeof p.isRequired !== 'boolean') return false;
        if (p.estimatedCost !== undefined && (!Number.isFinite(Number(p.estimatedCost)) || Number(p.estimatedCost) < 0)) return false;
        if (p.estimatedDurationMinutes !== undefined && (!Number.isFinite(Number(p.estimatedDurationMinutes)) || Number(p.estimatedDurationMinutes) < 0)) return false;
        if (p.dentalServiceId !== undefined && !isValidObjectId(p.dentalServiceId)) return false;
        if (p.toothNumbers !== undefined && !hasUniqueNormalizedTeeth(p.toothNumbers)) return false;
      }
      return true;
    })
    .withMessage('Invalid treatmentPlan entries'),
  body('priority').optional().isIn(PRIORITIES).withMessage('Invalid priority value'),
  body('plannedStartDate').optional().isISO8601().toDate().withMessage('plannedStartDate must be a valid date'),
  body('expectedCompletionDate').optional().isISO8601().toDate().withMessage('expectedCompletionDate must be a valid date'),
  body('followUpDate').optional().isISO8601().toDate().withMessage('followUpDate must be a valid date'),
  body('followUpReason').optional().isString().trim().isLength({ max: 500 }),
  body('followUpInstructions').optional().isString().isLength({ max: 2000 }),
  body('patientInstructions').optional().isString().isLength({ max: 5000 }),
  body('clinicalNotes').optional().isString().isLength({ max: 10000 }),
  ...['treatmentId', 'status', 'version', 'createdBy', 'updatedBy', 'patientReleaseSnapshots', 'releasedToPatientAt', 'progressPercentage', 'estimatedCost'].map((field) =>
    body(field).not().exists().withMessage(`${field} is server-controlled and cannot be supplied`)
  ),
];

const listTreatmentsQueryValidator = [
  query('page').optional().isInt({ min: 1 }).toInt().withMessage('page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt().withMessage('limit must be 1-100'),
  query('status').optional().isIn(TREATMENT_STATUSES).withMessage('Invalid treatment status filter'),
  query('priority').optional().isIn(PRIORITIES).withMessage('Invalid priority filter'),
  query('patientId').optional().custom(isValidObjectId).withMessage('Invalid patientId filter'),
  query('dentistId').optional().custom(isValidObjectId).withMessage('Invalid dentistId filter'),
  query('appointmentId').optional().custom(isValidObjectId).withMessage('Invalid appointmentId filter'),
  query('dentalServiceId').optional().custom(isValidObjectId).withMessage('Invalid dentalServiceId filter'),
  query('search').optional().isString().trim(),
  query('dateFrom').optional().isISO8601().withMessage('dateFrom must be a valid ISO 8601 date'),
  query('dateTo').optional().isISO8601().withMessage('dateTo must be a valid ISO 8601 date'),
  query('sortBy').optional().isIn(['createdAt', 'updatedAt', 'treatmentId', 'status', 'priority', 'plannedStartDate']).withMessage('Invalid sortBy field'),
  query('sortOrder').optional().isIn(['asc', 'desc']).withMessage('sortOrder must be asc or desc'),
];

const updateTreatmentValidator = [
  ...treatmentIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('treatmentTitle').optional().isString().trim().isLength({ min: 1, max: 150 }),
  body('chiefComplaint').optional().isString().trim().isLength({ min: 1, max: 2000 }),
  body('symptoms').optional().isArray(),
  body('affectedTeeth').optional().isArray().custom(hasUniqueNormalizedTeeth).withMessage('affectedTeeth must contain unique valid FDI tooth numbers'),
  body('priority').optional().isIn(PRIORITIES),
  body('plannedStartDate').optional().isISO8601().toDate(),
  body('actualStartDate').optional().isISO8601().toDate(),
  body('expectedCompletionDate').optional().isISO8601().toDate(),
  body('followUpDate').optional().isISO8601().toDate(),
  body('followUpReason').optional().isString().trim().isLength({ max: 500 }),
  body('followUpInstructions').optional().isString().isLength({ max: 2000 }),
  body('patientInstructions').optional().isString().isLength({ max: 5000 }),
  body('clinicalNotes').optional().isString().isLength({ max: 10000 }),
  ...['treatmentId', 'patientId', 'dentistId', 'appointmentId', 'status', 'createdBy', 'updatedBy', 'patientReleaseSnapshots'].map((field) =>
    body(field).not().exists().withMessage(`${field} cannot be modified here`)
  ),
];

const updateTreatmentStatusValidator = [
  ...treatmentIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('status').notEmpty().isIn(TREATMENT_STATUSES).withMessage('Invalid treatment status'),
  body('reason')
    .if(body('status').isIn(['cancelled', 'discontinued', 'on_hold']))
    .isString()
    .trim()
    .isLength({ min: 1, max: 500 })
    .withMessage('A reason is required for cancelled, discontinued, or on_hold status'),
];

const addDiagnosisValidator = [
  ...treatmentIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body().custom((val) => Boolean((val.diagnosisTitle && String(val.diagnosisTitle).trim()) || (val.diagnosisName && String(val.diagnosisName).trim())))
    .withMessage('diagnosisTitle or diagnosisName is required'),
  body('toothNumbers').optional().isArray().custom(hasUniqueNormalizedTeeth).withMessage('toothNumbers must contain unique valid FDI numbers'),
  body('affectedTeeth').optional().isArray().custom(hasUniqueNormalizedTeeth).withMessage('affectedTeeth must contain unique valid FDI numbers'),
  body('severity').optional().isIn(DIAGNOSIS_SEVERITIES),
  body('diagnosisType').optional().isIn(DIAGNOSIS_TYPES),
];

const updateDiagnosisValidator = [
  ...treatmentIdParamValidator,
  ...diagnosisIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('toothNumbers').optional().isArray().custom(hasUniqueNormalizedTeeth).withMessage('toothNumbers must contain unique valid FDI numbers'),
  body('affectedTeeth').optional().isArray().custom(hasUniqueNormalizedTeeth).withMessage('affectedTeeth must contain unique valid FDI numbers'),
  body('severity').optional().isIn(DIAGNOSIS_SEVERITIES),
  body('diagnosisType').optional().isIn(DIAGNOSIS_TYPES),
  body('status').optional().isIn(DIAGNOSIS_STATUSES),
];

const addProcedureValidator = [
  ...treatmentIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('procedureName').isString().trim().isLength({ min: 1, max: 200 }).withMessage('procedureName is required'),
  body('dentalServiceId').optional().custom(isValidObjectId).withMessage('Invalid dentalServiceId'),
  body('toothNumbers').optional().isArray().custom(hasUniqueNormalizedTeeth).withMessage('toothNumbers must contain unique valid FDI numbers'),
  body('estimatedCost').optional().isFloat({ min: 0 }).withMessage('estimatedCost must be non-negative'),
  body('estimatedDurationMinutes').optional().isFloat({ min: 0 }).withMessage('estimatedDurationMinutes must be non-negative'),
  body('isRequired').optional().isBoolean().withMessage('isRequired must be a boolean'),
];

const updateProcedureValidator = [
  ...treatmentIdParamValidator,
  ...procedureIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('procedureName').optional().isString().trim().isLength({ min: 1, max: 200 }),
  body('dentalServiceId').optional().custom(isValidObjectId).withMessage('Invalid dentalServiceId'),
  body('toothNumbers').optional().isArray().custom(hasUniqueNormalizedTeeth).withMessage('toothNumbers must contain unique valid FDI numbers'),
  body('estimatedCost').optional().isFloat({ min: 0 }),
  body('estimatedDurationMinutes').optional().isFloat({ min: 0 }),
  body('isRequired').optional().isBoolean(),
];

const updateProcedureStatusValidator = [
  ...treatmentIdParamValidator,
  ...procedureIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('status').notEmpty().isIn(PROCEDURE_STATUSES).withMessage('Invalid procedure status'),
  body('reason')
    .if(body('status').isIn(['deferred', 'cancelled']))
    .isString()
    .trim()
    .isLength({ min: 1, max: 500 })
    .withMessage('A reason is required when deferring or cancelling a procedure'),
];

const updateFollowUpValidator = [
  ...treatmentIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('followUpDate').optional().isISO8601().toDate().withMessage('followUpDate must be a valid date'),
  body('followUpReason').optional().isString().trim().isLength({ min: 1, max: 500 }),
  body('followUpInstructions').optional().isString().isLength({ max: 2000 }),
];

const createFollowUpAppointmentValidator = [
  ...treatmentIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('appointmentDate').notEmpty().isISO8601().withMessage('appointmentDate must be a valid ISO 8601 date'),
  body('startTime').notEmpty().matches(/^([01]\d|2[0-3]):([0-5]\d)$/).withMessage('startTime must be in HH:mm format'),
  body('reasonForVisit').optional().isString().trim().isLength({ min: 3, max: 500 }),
  body('followUpReason').optional().isString().trim().isLength({ min: 1, max: 500 }),
  body('followUpInstructions').optional().isString().isLength({ max: 2000 }),
  body('notes').optional().isString().isLength({ max: 1000 }),
];

const transferTreatmentValidator = [
  ...treatmentIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('newDentistId').notEmpty().custom(isValidObjectId).withMessage('newDentistId must be a valid MongoDB ObjectId'),
  body('transferReason').isString().trim().isLength({ min: 1, max: 500 }).withMessage('transferReason is required'),
];

const releaseTreatmentValidator = [
  ...treatmentIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('releaseReason').isString().trim().isLength({ min: 1, max: 500 }).withMessage('releaseReason is required'),
];

const treatmentValidator = [...createTreatmentValidator];
Object.assign(treatmentValidator, {
  treatmentIdParamValidator,
  patientIdParamValidator,
  dentistIdParamValidator,
  diagnosisIdParamValidator,
  procedureIdParamValidator,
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
});

module.exports = treatmentValidator;
