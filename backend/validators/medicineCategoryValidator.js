const { body, param, query } = require('express-validator');
const {
  PRESCRIPTION_LIMITS,
  PAGINATION_LIMITS,
  ALLOWED_SORT_FIELDS,
  AUDIT_ACTIONS,
  SORT_ORDERS,
} = require('../utils/prescriptionConstants');
const { normalizeCategoryName } = require('../utils/prescriptionNormalization');
const {
  isValidCategoryIdentifier,
  isNonNegativeSafeInteger,
  isRealBoolean,
  isBoundedString,
  isValidIsoDateInput,
  isValidDateOrder,
  parseStrictPositiveIntParam,
  parseStrictBooleanParam,
  validateSafeSearchQuery,
  createBodyAllowlistValidator,
  createQueryAllowlistValidator,
  rejectDangerousQueryKeys,
} = require('../utils/prescriptionValidationUtils');

const CATEGORY_SERVER_CONTROLLED_FIELDS = [
  '_id',
  'categoryId',
  'normalizedName',
  'slug',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  'deactivatedAt',
  'deactivatedBy',
  'catalogueGuardVersion',
];

const CATEGORY_EDITABLE_FIELDS = ['categoryName', 'description', 'displayOrder'];

const categoryIdentifierValidator = [
  param('id')
    .custom((_, { req }) => rejectDangerousQueryKeys(req))
    .bail()
    .custom((value) => isValidCategoryIdentifier(value))
    .withMessage('id must be a valid MongoDB ObjectId or MED-CAT-XXXXXX identifier.'),
];

const categoryFieldRules = [
  body('categoryName')
    .optional()
    .custom((value) => {
      if (!isBoundedString(value, { min: PRESCRIPTION_LIMITS.CATEGORY_NAME_MIN, max: PRESCRIPTION_LIMITS.CATEGORY_NAME_MAX })) {
        return false;
      }
      const normalized = normalizeCategoryName(value);
      return (
        normalized.length >= PRESCRIPTION_LIMITS.CATEGORY_NAME_MIN &&
        normalized.length <= PRESCRIPTION_LIMITS.CATEGORY_NAME_MAX
      );
    })
    .withMessage(
      `categoryName must be a string with ${PRESCRIPTION_LIMITS.CATEGORY_NAME_MIN}-${PRESCRIPTION_LIMITS.CATEGORY_NAME_MAX} non-empty characters.`
    ),
  body('description')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.CATEGORY_DESCRIPTION_MAX, allowEmpty: true }))
    .withMessage(`description must be a string up to ${PRESCRIPTION_LIMITS.CATEGORY_DESCRIPTION_MAX} characters.`),
  body('displayOrder')
    .optional()
    .custom((value) => isNonNegativeSafeInteger(value))
    .withMessage('displayOrder must be a non-negative integer.'),
];

const createMedicineCategoryValidator = [
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: CATEGORY_EDITABLE_FIELDS,
      serverControlledFields: [...CATEGORY_SERVER_CONTROLLED_FIELDS, 'isActive', 'deactivationReason'],
      context: 'createMedicineCategory request body',
    })
  ),
  body('categoryName')
    .exists({ values: 'undefined' })
    .withMessage('categoryName is required.'),
  ...categoryFieldRules,
];

const updateMedicineCategoryValidator = [
  ...categoryIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: CATEGORY_EDITABLE_FIELDS,
      serverControlledFields: [...CATEGORY_SERVER_CONTROLLED_FIELDS, 'isActive', 'deactivationReason'],
      requireAtLeastOne: true,
      requireAtLeastOneOf: CATEGORY_EDITABLE_FIELDS,
      context: 'updateMedicineCategory request body',
    })
  ),
  ...categoryFieldRules,
];

const updateMedicineCategoryStatusValidator = [
  ...categoryIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['isActive', 'deactivationReason'],
      serverControlledFields: [...CATEGORY_SERVER_CONTROLLED_FIELDS, ...CATEGORY_EDITABLE_FIELDS],
      context: 'updateMedicineCategoryStatus request body',
    })
  ),
  body('isActive')
    .custom((value) => isRealBoolean(value))
    .withMessage('isActive must be a boolean.'),
  body('deactivationReason')
    .optional()
    .custom((value, { req }) => {
      if (req.body && req.body.isActive === true) {
        throw new Error('deactivationReason is only permitted when deactivating a category.');
      }
      if (!isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.DEACTIVATION_REASON_MAX })) {
        throw new Error(
          `deactivationReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.DEACTIVATION_REASON_MAX} characters.`
        );
      }
      return true;
    }),
];

const listMedicineCategoriesQueryValidator = [
  query().custom(createQueryAllowlistValidator(['page', 'limit', 'search', 'isActive', 'sortBy', 'sortOrder'])),
  query('page')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1 }) !== null)
    .withMessage('page must be a positive integer.'),
  query('limit')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1, max: PAGINATION_LIMITS.MAX_LIMIT }) !== null)
    .withMessage(`limit must be an integer between 1 and ${PAGINATION_LIMITS.MAX_LIMIT}.`),
  query('search')
    .optional()
    .custom((value) => {
      const check = validateSafeSearchQuery(value);
      if (!check.valid) throw new Error(check.message);
      return true;
    }),
  query('isActive')
    .optional()
    .custom((value) => parseStrictBooleanParam(value) !== null)
    .withMessage('isActive must be true or false.'),
  query('sortBy')
    .optional()
    .custom((value) => typeof value === 'string' && ALLOWED_SORT_FIELDS.MEDICINE_CATEGORY.includes(value))
    .withMessage(`sortBy must be one of: ${ALLOWED_SORT_FIELDS.MEDICINE_CATEGORY.join(', ')}.`),
  query('sortOrder')
    .optional()
    .custom((value) => typeof value === 'string' && SORT_ORDERS.includes(value))
    .withMessage('sortOrder must be asc or desc.'),
];

const noQueryValidator = [query().custom(createQueryAllowlistValidator([]))];

const activeMedicineCategoriesQueryValidator = [
  query().custom(createQueryAllowlistValidator(['page', 'limit', 'search'])),
  query('page')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1 }) !== null)
    .withMessage('page must be a positive integer.'),
  query('limit')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1, max: PAGINATION_LIMITS.MAX_LIMIT }) !== null)
    .withMessage(`limit must be an integer between 1 and ${PAGINATION_LIMITS.MAX_LIMIT}.`),
  query('search')
    .optional()
    .custom((value) => {
      const check = validateSafeSearchQuery(value);
      if (!check.valid) throw new Error(check.message);
      return true;
    }),
];

const medicineCategoryAuditQueryValidator = [
  ...categoryIdentifierValidator,
  query().custom(createQueryAllowlistValidator(['page', 'limit', 'action', 'fromDate', 'toDate', 'sortOrder'])),
  query('page')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1 }) !== null)
    .withMessage('page must be a positive integer.'),
  query('limit')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1, max: PAGINATION_LIMITS.MAX_LIMIT }) !== null)
    .withMessage(`limit must be an integer between 1 and ${PAGINATION_LIMITS.MAX_LIMIT}.`),
  query('action')
    .optional()
    .custom((value) => typeof value === 'string' && AUDIT_ACTIONS.includes(value))
    .withMessage(`action must be one of: ${AUDIT_ACTIONS.join(', ')}.`),
  query('fromDate').optional().custom(isValidIsoDateInput).withMessage('fromDate must be a valid ISO 8601 date.'),
  query('toDate').optional().custom(isValidIsoDateInput).withMessage('toDate must be a valid ISO 8601 date.'),
  query().custom((_, { req }) => {
    if (req.query?.fromDate !== undefined && req.query?.toDate !== undefined) {
      if (!isValidDateOrder(req.query.fromDate, req.query.toDate)) {
        throw new Error('toDate cannot precede fromDate.');
      }
    }
    return true;
  }),
  query('sortOrder')
    .optional()
    .custom((value) => typeof value === 'string' && SORT_ORDERS.includes(value))
    .withMessage('sortOrder must be asc or desc.'),
];

module.exports = {
  categoryIdentifierValidator,
  createMedicineCategoryValidator,
  updateMedicineCategoryValidator,
  updateMedicineCategoryStatusValidator,
  listMedicineCategoriesQueryValidator,
  activeMedicineCategoriesQueryValidator,
  medicineCategoryAuditQueryValidator,
  noQueryValidator,
};
