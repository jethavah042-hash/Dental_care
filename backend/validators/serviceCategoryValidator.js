const { body, param, query } = require('express-validator');

const identifierValidator = [
  param('id').custom((value) => (
    /^[a-f\d]{24}$/i.test(value) ||
    /^DENT-CAT-\d{6}$/i.test(value) ||
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(value)
  )).withMessage('Invalid service category identifier'),
];

const createCategoryValidator = [
  body('categoryName').isString().trim().isLength({ min: 2, max: 100 }).withMessage('categoryName must be 2-100 characters'),
  body('description').optional().isString().trim().isLength({ max: 1000 }),
  body('imageUrl').optional().isURL(),
  body('displayOrder').optional().isInt({ min: 0 }).toInt(),
  body('isActive').optional().isBoolean().toBoolean(),
];

const updateCategoryValidator = [
  ...identifierValidator,
  body('categoryName').optional().isString().trim().isLength({ min: 2, max: 100 }),
  body('description').optional().isString().trim().isLength({ max: 1000 }),
  body('imageUrl').optional().isURL(),
  body('displayOrder').optional().isInt({ min: 0 }).toInt(),
  body('isActive').optional().isBoolean().toBoolean(),
];

const statusValidator = [
  ...identifierValidator,
  body('isActive').isBoolean().withMessage('isActive must be boolean').toBoolean(),
];

const listValidator = [
  query('page').optional().isInt({ min: 1 }).toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
  query('search').optional().isString().trim(),
  query('isActive').optional().isBoolean().toBoolean(),
  query('sortBy').optional().isIn(['categoryName', 'displayOrder', 'createdAt', 'categoryId']),
  query('sortOrder').optional().isIn(['asc', 'desc']),
];

module.exports = {
  identifierValidator,
  createCategoryValidator,
  updateCategoryValidator,
  statusValidator,
  listValidator,
};
