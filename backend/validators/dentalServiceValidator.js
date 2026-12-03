const { body, param, query } = require('express-validator');

const identifierValidator = [
  param('id').custom((value) => (
    /^[a-f\d]{24}$/i.test(value) ||
    /^DENT-SRV-\d{6}$/i.test(value) ||
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(value)
  )).withMessage('Invalid dental service identifier'),
];

const createDentalServiceValidator = [
  body('serviceName').isString().trim().isLength({ min: 2, max: 150 }).withMessage('serviceName must be 2-150 characters'),
  body('categoryId').isMongoId().withMessage('categoryId must be a valid MongoDB ObjectId'),
  body('shortDescription').isString().trim().isLength({ min: 1, max: 250 }),
  body('description').isString().trim().isLength({ min: 1, max: 3000 }),
  body('price').isFloat({ min: 0 }).withMessage('price must be non-negative'),
  body('currency').optional().isString().trim().isLength({ min: 3, max: 3 }),
  body('durationMinutes').isInt({ min: 1 }).withMessage('durationMinutes must be a positive integer'),
  body('assignedDentists').optional().isArray(),
  body('assignedDentists.*').optional().isMongoId(),
  body('benefits').optional().isArray(),
  body('precautions').optional().isArray(),
  body('aftercareInstructions').optional().isArray(),
  body('imageUrl').optional().isURL(),
  body('isActive').optional().isBoolean().toBoolean(),
  body('isFeatured').optional().isBoolean().toBoolean(),
  body('displayOrder').optional().isInt({ min: 0 }).toInt(),
];

const updateDentalServiceValidator = [
  ...identifierValidator,
  body('serviceName').optional().isString().trim().isLength({ min: 2, max: 150 }),
  body('categoryId').optional().isMongoId(),
  body('shortDescription').optional().isString().trim().isLength({ min: 1, max: 250 }),
  body('description').optional().isString().trim().isLength({ min: 1, max: 3000 }),
  body('price').optional().isFloat({ min: 0 }),
  body('currency').optional().isString().trim().isLength({ min: 3, max: 3 }),
  body('durationMinutes').optional().isInt({ min: 1 }),
  body('assignedDentists').optional().isArray(),
  body('assignedDentists.*').optional().isMongoId(),
  body('benefits').optional().isArray(),
  body('precautions').optional().isArray(),
  body('aftercareInstructions').optional().isArray(),
  body('imageUrl').optional().isURL(),
  body('isActive').optional().isBoolean().toBoolean(),
  body('isFeatured').optional().isBoolean().toBoolean(),
  body('displayOrder').optional().isInt({ min: 0 }).toInt(),
];

const statusValidator = [
  ...identifierValidator,
  body('isActive').isBoolean().withMessage('isActive must be boolean').toBoolean(),
];

const featuredValidator = [
  ...identifierValidator,
  body('isFeatured').isBoolean().withMessage('isFeatured must be boolean').toBoolean(),
];

const assignmentsValidator = [
  ...identifierValidator,
  body('assignedDentists').isArray().withMessage('assignedDentists must be an array'),
  body('assignedDentists.*').isMongoId().withMessage('Each assigned dentist must be a valid MongoDB ObjectId'),
];

const listValidator = [
  query('page').optional().isInt({ min: 1 }).toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
  query('search').optional().isString().trim(),
  query('categoryId').optional().isMongoId(),
  query('dentistId').optional().isMongoId(),
  query('isActive').optional().isBoolean().toBoolean(),
  query('featured').optional().isBoolean().toBoolean(),
  query('minPrice').optional().isFloat({ min: 0 }).toFloat(),
  query('maxPrice').optional().isFloat({ min: 0 }).toFloat(),
  query('sortBy').optional().isIn(['serviceName', 'price', 'durationMinutes', 'displayOrder', 'createdAt', 'serviceId']),
  query('sortOrder').optional().isIn(['asc', 'desc']),
];

module.exports = {
  identifierValidator,
  createDentalServiceValidator,
  updateDentalServiceValidator,
  statusValidator,
  featuredValidator,
  assignmentsValidator,
  listValidator,
};
