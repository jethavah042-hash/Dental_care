const { body, param, query } = require('express-validator');
const mongoose = require('mongoose');
const { isValidFdiNumber } = require('../utils/toothNumbering');
const { SESSION_STATUSES } = require('../utils/treatmentStatusTransitions');

const isValidObjectId = (value) => mongoose.Types.ObjectId.isValid(value);

function hasUniqueNormalizedTeeth(arr) {
  if (!Array.isArray(arr)) return false;
  const normalized = arr.map((item) => (item == null ? '' : String(item).trim()));
  if (normalized.some((item) => !isValidFdiNumber(item))) return false;
  return new Set(normalized).size === normalized.length;
}

function hasUniqueObjectIds(arr) {
  if (!Array.isArray(arr)) return false;
  const strings = arr.map((id) => (id == null ? '' : String(id).trim()));
  if (strings.some((id) => !isValidObjectId(id))) return false;
  return new Set(strings).size === strings.length;
}

function validateProceduresPerformed(arr) {
  if (!Array.isArray(arr)) return false;
  for (const item of arr) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    if (item.procedureId !== undefined && !isValidObjectId(item.procedureId)) return false;
    if (
      item.procedureName !== undefined &&
      (typeof item.procedureName !== 'string' || !item.procedureName.trim() || item.procedureName.length > 200)
    ) {
      return false;
    }
    if (!item.procedureId && !item.procedureName) return false;
    if (item.toothNumbers !== undefined && !hasUniqueNormalizedTeeth(item.toothNumbers)) return false;
    if (item.durationMinutes !== undefined && (!Number.isFinite(Number(item.durationMinutes)) || Number(item.durationMinutes) < 0)) {
      return false;
    }
    if (item.cost !== undefined && (!Number.isFinite(Number(item.cost)) || Number(item.cost) < 0)) {
      return false;
    }
    if (item.observations !== undefined && (typeof item.observations !== 'string' || item.observations.length > 5000)) {
      return false;
    }
    if (item.clinicalOutcome !== undefined && (typeof item.clinicalOutcome !== 'string' || item.clinicalOutcome.length > 2000)) {
      return false;
    }
  }
  return true;
}

function validateMaterialsUsed(arr) {
  if (!Array.isArray(arr)) return false;
  for (const item of arr) {
    if (typeof item === 'string') {
      if (!item.trim() || item.length > 200) return false;
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 200) return false;
    if (item.quantity !== undefined && (typeof item.quantity !== 'string' || item.quantity.length > 100)) return false;
    if (item.notes !== undefined && (typeof item.notes !== 'string' || item.notes.length > 500)) return false;
  }
  return true;
}

const sessionIdentifierValidator = [
  param('id').custom((value) => {
    if (!isValidObjectId(value) && !/^DENT-SES-\d{6}$/i.test(String(value))) {
      throw new Error('id must be a valid MongoDB ObjectId or DENT-SES-XXXXXX');
    }
    return true;
  }),
];

const treatmentIdentifierValidator = [
  param('treatmentId').custom((value) => {
    if (!isValidObjectId(value) && !/^DENT-TRT-\d{6}$/i.test(String(value))) {
      throw new Error('treatmentId must be a valid MongoDB ObjectId or DENT-TRT-XXXXXX');
    }
    return true;
  }),
];

const forbiddenServerFieldsOnCreate = [
  'sessionId',
  'sessionNumber',
  'signedBy',
  'signedAt',
  'finalizedBy',
  'finalizedAt',
  'releasedToPatientAt',
  'patientReleaseSnapshots',
  'amendments',
  'completedProcedureIds',
  'cancellationReason',
  'cancelledBy',
  'cancelledAt',
  'enteredInErrorReason',
  'enteredInErrorBy',
  'enteredInErrorAt',
  'createdBy',
  'updatedBy',
  'version',
];

const commonClinicalFieldValidators = [
  body('sessionTitle').optional().isString().trim().isLength({ min: 1, max: 150 }).withMessage('sessionTitle must be 1-150 characters'),
  body('sessionDate').optional().isISO8601().toDate().withMessage('sessionDate must be a valid ISO 8601 date'),
  body('chiefComplaint').optional().isString().trim().isLength({ max: 2000 }).withMessage('chiefComplaint cannot exceed 2000 characters'),
  body('procedureIds')
    .optional()
    .isArray()
    .withMessage('procedureIds must be an array')
    .custom(hasUniqueObjectIds)
    .withMessage('procedureIds must contain unique valid ObjectIds'),
  body('treatedTeeth')
    .optional()
    .isArray()
    .withMessage('treatedTeeth must be an array')
    .custom(hasUniqueNormalizedTeeth)
    .withMessage('treatedTeeth must contain unique valid FDI tooth identifiers'),
  body('proceduresPerformed')
    .optional()
    .isArray()
    .withMessage('proceduresPerformed must be an array')
    .custom(validateProceduresPerformed)
    .withMessage('Invalid proceduresPerformed entry'),
  body('materialsUsed')
    .optional()
    .isArray()
    .withMessage('materialsUsed must be an array')
    .custom(validateMaterialsUsed)
    .withMessage('Invalid materialsUsed entry'),
  body('observations').optional().isString().isLength({ max: 10000 }).withMessage('observations cannot exceed 10000 characters'),
  body('clinicalObservations').optional().isString().isLength({ max: 10000 }).withMessage('clinicalObservations cannot exceed 10000 characters'),
  body('clinicalFindings').optional().isString().isLength({ max: 10000 }).withMessage('clinicalFindings cannot exceed 10000 characters'),
  body('clinicalNotes').optional().isString().isLength({ max: 10000 }).withMessage('clinicalNotes cannot exceed 10000 characters'),
  body('privateClinicalNotes').optional().isString().isLength({ max: 10000 }).withMessage('privateClinicalNotes cannot exceed 10000 characters'),
  body('patientInstructions').optional().isString().isLength({ max: 5000 }).withMessage('patientInstructions cannot exceed 5000 characters'),
  body('sessionOutcome').optional().isString().isLength({ max: 5000 }).withMessage('sessionOutcome cannot exceed 5000 characters'),
  body('patientResponse').optional().isString().isLength({ max: 5000 }).withMessage('patientResponse cannot exceed 5000 characters'),
  body('complications').optional().isString().isLength({ max: 5000 }).withMessage('complications cannot exceed 5000 characters'),
  body('durationMinutes').optional().isFloat({ min: 0 }).withMessage('durationMinutes cannot be negative'),
  body('estimatedSessionCost').optional().isFloat({ min: 0 }).withMessage('estimatedSessionCost cannot be negative'),
  body('followUpRequired').optional().isBoolean().withMessage('followUpRequired must be a boolean'),
  body('followUpDate').optional().isISO8601().toDate().withMessage('followUpDate must be a valid ISO 8601 date'),
  body('followUpReason').optional().isString().trim().isLength({ max: 500 }).withMessage('followUpReason cannot exceed 500 characters'),
  body('followUpInstructions').optional().isString().trim().isLength({ max: 2000 }).withMessage('followUpInstructions cannot exceed 2000 characters'),
];

const createSessionValidator = [
  body('treatmentId').notEmpty().withMessage('treatmentId is required').custom(isValidObjectId).withMessage('Invalid treatmentId'),
  body('appointmentId').notEmpty().withMessage('appointmentId is required').custom(isValidObjectId).withMessage('Invalid appointmentId'),
  body('patientId').optional().custom(isValidObjectId).withMessage('Invalid patientId'),
  body('dentistId').optional().custom(isValidObjectId).withMessage('Invalid dentistId'),
  body('status').optional().isIn(['draft', 'in_progress']).withMessage('New sessions may only start in draft or in_progress status'),
  ...forbiddenServerFieldsOnCreate.map((field) =>
    body(field).not().exists().withMessage(`${field} is server-controlled and cannot be supplied`)
  ),
  ...commonClinicalFieldValidators,
];

const updateSessionValidator = [
  ...sessionIdentifierValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  ...['treatmentId', 'patientId', 'dentistId', 'appointmentId', 'status', ...forbiddenServerFieldsOnCreate.filter((f) => f !== 'version')].map((field) =>
    body(field).not().exists().withMessage(`${field} cannot be modified through session update`)
  ),
  ...commonClinicalFieldValidators,
];

const updateSessionStatusValidator = [
  ...sessionIdentifierValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('status')
    .notEmpty()
    .withMessage('status is required')
    .isIn(['draft', 'in_progress', 'cancelled', 'entered_in_error'])
    .withMessage('Invalid target status for status update'),
  body('reason')
    .if(body('status').isIn(['cancelled', 'entered_in_error']))
    .isString()
    .trim()
    .isLength({ min: 1, max: 500 })
    .withMessage('A reason (1-500 characters) is required for cancelled or entered_in_error status'),
];

const finalizeSessionValidator = [
  ...sessionIdentifierValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('sessionOutcome').optional().isString().trim().isLength({ min: 1, max: 5000 }).withMessage('sessionOutcome must be 1-5000 characters'),
  body('completedProcedureIds')
    .optional()
    .isArray()
    .withMessage('completedProcedureIds must be an array')
    .custom(hasUniqueObjectIds)
    .withMessage('completedProcedureIds must contain unique valid ObjectIds'),
  body('completeAppointment').optional().isBoolean().withMessage('completeAppointment must be a boolean'),
  ...['signedBy', 'signedAt', 'finalizedBy', 'finalizedAt', 'status', 'sessionId', 'sessionNumber', 'amendments', 'patientReleaseSnapshots'].map((field) =>
    body(field).not().exists().withMessage(`${field} is server-controlled and cannot be supplied`)
  ),
  ...commonClinicalFieldValidators,
];

const addAmendmentValidator = [
  ...sessionIdentifierValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('reason').isString().trim().isLength({ min: 1, max: 1000 }).withMessage('Amendment reason (1-1000 characters) is required'),
  body('clinicalInformation').isString().trim().isLength({ min: 1, max: 10000 }).withMessage('clinicalInformation (1-10000 characters) is required'),
  ...['amendmentId', 'amendedBy', 'amendedByUserId', 'amendedAt', 'amendments'].map((field) =>
    body(field).not().exists().withMessage(`${field} is server-controlled and cannot be supplied`)
  ),
];

const releaseSessionValidator = [
  ...sessionIdentifierValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('releaseReason').isString().trim().isLength({ min: 1, max: 500 }).withMessage('releaseReason (1-500 characters) is required'),
];

const listSessionsQueryValidator = [
  query('page').optional().isInt({ min: 1 }).toInt().withMessage('page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt().withMessage('limit must be 1-100'),
  query('status').optional().isIn(SESSION_STATUSES).withMessage('Invalid status filter'),
  query('dateFrom').optional().isISO8601().withMessage('dateFrom must be a valid ISO 8601 date'),
  query('dateTo').optional().isISO8601().withMessage('dateTo must be a valid ISO 8601 date'),
  query('sortBy').optional().isIn(['sessionNumber', 'sessionDate', 'createdAt', 'updatedAt', 'status']).withMessage('Invalid sortBy field'),
  query('sortOrder').optional().isIn(['asc', 'desc']).withMessage('sortOrder must be asc or desc'),
];

const treatmentSessionValidator = [...createSessionValidator];
Object.assign(treatmentSessionValidator, {
  sessionIdentifierValidator,
  treatmentIdentifierValidator,
  createSessionValidator,
  updateSessionValidator,
  updateSessionStatusValidator,
  finalizeSessionValidator,
  addAmendmentValidator,
  releaseSessionValidator,
  listSessionsQueryValidator,
});

module.exports = treatmentSessionValidator;
