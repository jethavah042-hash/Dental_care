const { body, param, query } = require('express-validator');
const mongoose = require('mongoose');
const { isValidFdiNumber, PERMANENT_TEETH, PRIMARY_TEETH } = require('../utils/toothNumbering');

const presenceStatuses = ['unknown', 'present', 'missing', 'unerupted', 'partially_erupted', 'extracted', 'implant'];
const conditions = ['healthy', 'caries', 'filled', 'fractured', 'sensitive', 'root_canal_treated', 'crowned', 'impacted', 'mobile', 'discolored', 'calculus', 'other'];
const surfaces = ['M', 'D', 'B', 'L', 'P', 'O', 'I', 'F'];
const posteriorPermanentTeeth = ['14', '15', '16', '17', '18', '24', '25', '26', '27', '28', '34', '35', '36', '37', '38', '44', '45', '46', '47', '48'];
const anteriorTeeth = new Set([
  ...PERMANENT_TEETH.filter((t) => !posteriorPermanentTeeth.includes(t)),
  '51', '52', '53', '61', '62', '63', '71', '72', '73', '81', '82', '83',
]);

function normalizeSurface(value) {
  if (typeof value !== 'string') return null;
  const aliases = { mesial: 'M', distal: 'D', buccal: 'B', lingual: 'L', palatal: 'P', occlusal: 'O', incisal: 'I', facial: 'F' };
  const key = value.trim().toLowerCase();
  return key.length === 1 ? key.toUpperCase() : (aliases[key] || null);
}

function validateTeethArray(teeth) {
  if (!Array.isArray(teeth)) return false;
  const seen = new Set();
  for (const tooth of teeth) {
    if (!tooth || typeof tooth !== 'object' || Array.isArray(tooth)) return false;
    const toothNumber = tooth.toothNumber == null ? null : String(tooth.toothNumber).trim();
    if (!isValidFdiNumber(toothNumber) || seen.has(toothNumber)) return false;
    seen.add(toothNumber);
    if (tooth.presenceStatus !== undefined && !presenceStatuses.includes(String(tooth.presenceStatus).trim().toLowerCase())) return false;
    if (tooth.conditions !== undefined) {
      if (!Array.isArray(tooth.conditions)) return false;
      const normalized = tooth.conditions.map((value) => String(value).trim().toLowerCase());
      if (normalized.some((value) => !conditions.includes(value)) || new Set(normalized).size !== normalized.length) return false;
      if (normalized.includes('healthy') && normalized.some((value) => ['caries', 'fractured', 'sensitive', 'impacted', 'mobile', 'discolored', 'calculus', 'root_canal_treated', 'crowned'].includes(value))) return false;
    }
    if (tooth.surfaces !== undefined) {
      if (!Array.isArray(tooth.surfaces)) return false;
      const seenSurfaces = new Set();
      for (const surface of tooth.surfaces) {
        if (!surface || typeof surface !== 'object' || Array.isArray(surface)) return false;
        const code = normalizeSurface(surface.surfaceCode);
        if (!code || !surfaces.includes(code) || seenSurfaces.has(code)) return false;
        seenSurfaces.add(code);
        if (surface.conditions !== undefined) {
          if (!Array.isArray(surface.conditions)) return false;
          const surfaceConditions = surface.conditions.map((value) => String(value).trim().toLowerCase());
          if (surfaceConditions.some((value) => !conditions.includes(value)) || new Set(surfaceConditions).size !== surfaceConditions.length) return false;
        }
        if (code === 'I' && !anteriorTeeth.has(toothNumber)) return false;
        if (code === 'O' && !posteriorPermanentTeeth.includes(toothNumber)) return false;
      }
    }
  }
  return true;
}

const patientIdParamValidator = [
  param('patientId').custom((value) => mongoose.Types.ObjectId.isValid(value)).withMessage('Invalid patientId'),
];

const toothParamValidator = [
  ...patientIdParamValidator,
  param('toothNumber').custom((value) => isValidFdiNumber(value)).withMessage('Invalid FDI toothNumber'),
];

const surfaceParamValidator = [
  ...toothParamValidator,
  param('surfaceCode').custom((value) => Boolean(normalizeSurface(value))).withMessage('Invalid dental surfaceCode'),
];

const createDentalChartValidator = [
  body('patientId').notEmpty().withMessage('patientId is required').custom((value) => mongoose.Types.ObjectId.isValid(value)).withMessage('Invalid patientId'),
  body('dentitionType').optional().isIn(['permanent', 'primary', 'mixed', 'unknown']).withMessage('Invalid dentitionType'),
  body('teeth').optional().custom(validateTeethArray).withMessage('Invalid tooth records, duplicate tooth numbers, conditions, or surfaces'),
  body('changeReason').optional().isString().trim().isLength({ min: 1, max: 500 }).withMessage('changeReason must be 1-500 characters'),
  body('generalFindings').optional().isString().isLength({ max: 10000 }).withMessage('generalFindings is too long'),
  body('clinicalObservations').optional().isString().isLength({ max: 10000 }).withMessage('clinicalObservations is too long'),
  body('privateClinicalNotes').optional().isString().isLength({ max: 10000 }).withMessage('privateClinicalNotes is too long'),
  ...['chartId', 'version', 'patientReleaseSnapshots', 'releasedToPatientAt', 'createdBy', 'updatedBy'].map((field) =>
    body(field).not().exists().withMessage(`${field} is server-controlled and cannot be supplied`)
  ),
];

const updateDentalChartValidator = [
  ...patientIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('dentitionType').optional().isIn(['permanent', 'primary', 'mixed', 'unknown']).withMessage('Invalid dentitionType'),
  body('teeth').optional().custom(validateTeethArray).withMessage('Invalid tooth records, duplicate tooth numbers, conditions, or surfaces'),
  body('changeReason').optional().isString().trim().isLength({ min: 1, max: 500 }).withMessage('changeReason must be 1-500 characters'),
  body('generalFindings').optional().isString().isLength({ max: 10000 }),
  body('clinicalObservations').optional().isString().isLength({ max: 10000 }),
  body('privateClinicalNotes').optional().isString().isLength({ max: 10000 }),
  ...['patientId', 'chartId', 'patientReleaseSnapshots', 'releasedToPatientAt', 'createdBy', 'updatedBy'].map((field) =>
    body(field).not().exists().withMessage(`${field} cannot be modified here`)
  ),
];

const updateToothValidator = [
  ...toothParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('presenceStatus').optional().custom((value) => presenceStatuses.includes(String(value).trim().toLowerCase())).withMessage('Invalid presenceStatus'),
  body('conditions').optional().isArray().withMessage('conditions must be an array'),
  body('observations').optional().isString().isLength({ max: 10000 }),
  body('clinicalObservations').optional().isString().isLength({ max: 10000 }),
  body('changeReason').optional().isString().trim().isLength({ min: 1, max: 500 }),
];

const updateToothSurfaceValidator = [
  ...surfaceParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('conditions').optional().isArray().withMessage('conditions must be an array'),
  body('observations').optional().isString().isLength({ max: 10000 }),
  body('changeReason').optional().isString().trim().isLength({ min: 1, max: 500 }),
];

const chartHistoryQueryValidator = [
  ...patientIdParamValidator,
  query('page').optional().isInt({ min: 1 }).toInt().withMessage('page must be a positive integer'),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt().withMessage('limit must be 1-100'),
  query('sortOrder').optional().isIn(['asc', 'desc']).withMessage('sortOrder must be asc or desc'),
];

const releaseDentalChartValidator = [
  ...patientIdParamValidator,
  body('version').notEmpty().withMessage('version is required').isInt({ min: 0 }).withMessage('version must be a non-negative integer'),
  body('releaseReason').isString().trim().isLength({ min: 1, max: 500 }).withMessage('releaseReason must be 1-500 characters'),
];

const dentalChartValidator = [...createDentalChartValidator];
Object.assign(dentalChartValidator, {
  patientIdParamValidator,
  toothParamValidator,
  surfaceParamValidator,
  createDentalChartValidator,
  updateDentalChartValidator,
  updateToothValidator,
  updateToothSurfaceValidator,
  chartHistoryQueryValidator,
  releaseDentalChartValidator,
});

module.exports = dentalChartValidator;
