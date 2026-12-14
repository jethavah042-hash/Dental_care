const { body, param, query } = require('express-validator');
const {
  DOSAGE_FORMS,
  SUPPORTED_ROUTES,
  PRESCRIPTION_LIMITS,
  PAGINATION_LIMITS,
  ALLOWED_SORT_FIELDS,
  AUDIT_ACTIONS,
  SORT_ORDERS,
} = require('../utils/prescriptionConstants');
const { normalizeDosageForm, normalizeAdministrationRoute } = require('../utils/prescriptionNormalization');
const {
  isPlainObject,
  isValidObjectId,
  isValidCategoryIdentifier,
  isValidMedicineIdentifier,
  isRealBoolean,
  isBoundedString,
  isBoundedArray,
  isValidIsoDateInput,
  isValidDateOrder,
  hasDuplicateNormalizedValues,
  parseStrictPositiveIntParam,
  parseStrictBooleanParam,
  validateSafeSearchQuery,
  findObjectAllowlistViolation,
  createBodyAllowlistValidator,
  createQueryAllowlistValidator,
  rejectDangerousQueryKeys,
  hasForbiddenIdentityDelimiter,
} = require('../utils/prescriptionValidationUtils');

const MEDICINE_SERVER_CONTROLLED_FIELDS = [
  '_id',
  'medicineId',
  'normalizedName',
  'normalizedGenericName',
  'catalogueIdentityKey',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  'deactivatedBy',
  'deactivatedAt',
  'lastReviewedBy',
  'lastReviewedAt',
  'catalogueGuardVersion',
];

const MEDICINE_EDITABLE_FIELDS = [
  'medicineName',
  'genericName',
  'brandName',
  'manufacturer',
  'categoryId',
  'description',
  'dosageForm',
  'customDosageFormDescription',
  'strength',
  'composition',
  'supportedRoutes',
  'otherRouteDescription',
  'generalInstructions',
  'precautions',
  'contraindicationNotes',
  'storageInstructions',
  'prescriptionRequired',
  'isControlledMedicine',
  'referenceSource',
];

function validateCompositionArray(composition) {
  if (!isBoundedArray(composition, { min: 0, max: PRESCRIPTION_LIMITS.MAX_COMPOSITION_INGREDIENTS })) {
    throw new Error(`composition must be an array of at most ${PRESCRIPTION_LIMITS.MAX_COMPOSITION_INGREDIENTS} ingredients.`);
  }
  for (let i = 0; i < composition.length; i += 1) {
    const item = composition[i];
    const allowlistErr = findObjectAllowlistViolation(item, {
      allowedFields: ['ingredientName', 'strengthDescription'],
      context: `composition[${i}]`,
    });
    if (allowlistErr) throw new Error(allowlistErr);

    if (
      !isBoundedString(item.ingredientName, {
        min: PRESCRIPTION_LIMITS.INGREDIENT_NAME_MIN,
        max: PRESCRIPTION_LIMITS.INGREDIENT_NAME_MAX,
      })
    ) {
      throw new Error(
        `composition[${i}].ingredientName must be ${PRESCRIPTION_LIMITS.INGREDIENT_NAME_MIN}-${PRESCRIPTION_LIMITS.INGREDIENT_NAME_MAX} characters.`
      );
    }
    if (
      !isBoundedString(item.strengthDescription, {
        min: PRESCRIPTION_LIMITS.INGREDIENT_STRENGTH_MIN,
        max: PRESCRIPTION_LIMITS.INGREDIENT_STRENGTH_MAX,
      })
    ) {
      throw new Error(
        `composition[${i}].strengthDescription must be ${PRESCRIPTION_LIMITS.INGREDIENT_STRENGTH_MIN}-${PRESCRIPTION_LIMITS.INGREDIENT_STRENGTH_MAX} characters.`
      );
    }
  }
  return true;
}

function validateSupportedRoutesArray(routes) {
  if (
    !isBoundedArray(routes, {
      min: PRESCRIPTION_LIMITS.MIN_SUPPORTED_ROUTES,
      max: PRESCRIPTION_LIMITS.MAX_SUPPORTED_ROUTES,
    })
  ) {
    throw new Error(
      `supportedRoutes must contain between ${PRESCRIPTION_LIMITS.MIN_SUPPORTED_ROUTES} and ${PRESCRIPTION_LIMITS.MAX_SUPPORTED_ROUTES} routes.`
    );
  }
  for (let i = 0; i < routes.length; i += 1) {
    if (typeof routes[i] !== 'string' || !SUPPORTED_ROUTES.includes(normalizeAdministrationRoute(routes[i]))) {
      throw new Error(`supportedRoutes[${i}] must be one of: ${SUPPORTED_ROUTES.join(', ')}.`);
    }
  }
  if (hasDuplicateNormalizedValues(routes, normalizeAdministrationRoute)) {
    throw new Error('supportedRoutes cannot contain duplicate routes.');
  }
  return true;
}

const medicineIdentifierValidator = [
  param('id')
    .custom((_, { req }) => rejectDangerousQueryKeys(req))
    .bail()
    .custom((value) => isValidMedicineIdentifier(value))
    .withMessage('id must be a valid MongoDB ObjectId or MED-XXXXXX identifier.'),
];

const commonMedicineFieldRules = [
  body('medicineName')
    .optional()
    .custom((value) => {
      if (hasForbiddenIdentityDelimiter(value)) {
        throw new Error("medicineName cannot contain the reserved '|' delimiter character.");
      }
      return isBoundedString(value, {
        min: PRESCRIPTION_LIMITS.MEDICINE_NAME_MIN,
        max: PRESCRIPTION_LIMITS.MEDICINE_NAME_MAX,
      });
    })
    .withMessage(
      `medicineName must be a string with ${PRESCRIPTION_LIMITS.MEDICINE_NAME_MIN}-${PRESCRIPTION_LIMITS.MEDICINE_NAME_MAX} non-empty characters.`
    ),
  body('genericName')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.GENERIC_NAME_MAX, allowEmpty: true }))
    .withMessage(`genericName must be a string up to ${PRESCRIPTION_LIMITS.GENERIC_NAME_MAX} characters.`),
  body('brandName')
    .optional()
    .custom((value) => {
      if (hasForbiddenIdentityDelimiter(value)) {
        throw new Error("brandName cannot contain the reserved '|' delimiter character.");
      }
      return isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.BRAND_NAME_MAX, allowEmpty: true });
    })
    .withMessage(`brandName must be a string up to ${PRESCRIPTION_LIMITS.BRAND_NAME_MAX} characters.`),
  body('manufacturer')
    .optional()
    .custom((value) => {
      if (hasForbiddenIdentityDelimiter(value)) {
        throw new Error("manufacturer cannot contain the reserved '|' delimiter character.");
      }
      return isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.MANUFACTURER_MAX, allowEmpty: true });
    })
    .withMessage(`manufacturer must be a string up to ${PRESCRIPTION_LIMITS.MANUFACTURER_MAX} characters.`),
  body('categoryId')
    .optional()
    .custom((value) => isValidObjectId(value))
    .withMessage('categoryId must be a valid MongoDB ObjectId.'),
  body('description')
    .optional()
    .custom((value) =>
      isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.MEDICINE_DESCRIPTION_MAX, allowEmpty: true })
    )
    .withMessage(`description must be a string up to ${PRESCRIPTION_LIMITS.MEDICINE_DESCRIPTION_MAX} characters.`),
  body('dosageForm')
    .optional()
    .custom((value) => typeof value === 'string' && DOSAGE_FORMS.includes(normalizeDosageForm(value)))
    .withMessage(`dosageForm must be one of: ${DOSAGE_FORMS.join(', ')}.`),
  body('customDosageFormDescription')
    .optional()
    .custom((value) => {
      if (hasForbiddenIdentityDelimiter(value)) {
        throw new Error("customDosageFormDescription cannot contain the reserved '|' delimiter character.");
      }
      return isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.CUSTOM_DOSAGE_FORM_DESC_MAX, allowEmpty: true });
    })
    .withMessage(
      `customDosageFormDescription must be a string up to ${PRESCRIPTION_LIMITS.CUSTOM_DOSAGE_FORM_DESC_MAX} characters.`
    ),
  body('strength')
    .optional()
    .custom((value) => {
      if (hasForbiddenIdentityDelimiter(value)) {
        throw new Error("strength cannot contain the reserved '|' delimiter character.");
      }
      return isBoundedString(value, { min: PRESCRIPTION_LIMITS.STRENGTH_MIN, max: PRESCRIPTION_LIMITS.STRENGTH_MAX });
    })
    .withMessage(
      `strength must be a non-empty string up to ${PRESCRIPTION_LIMITS.STRENGTH_MAX} characters.`
    ),
  body('composition').optional().custom(validateCompositionArray),
  body('supportedRoutes').optional().custom(validateSupportedRoutesArray),
  body('otherRouteDescription')
    .optional()
    .custom((value) =>
      isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.OTHER_ROUTE_DESC_MAX, allowEmpty: true })
    )
    .withMessage(`otherRouteDescription must be a string up to ${PRESCRIPTION_LIMITS.OTHER_ROUTE_DESC_MAX} characters.`),
  body('generalInstructions')
    .optional()
    .custom((value) =>
      isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX, allowEmpty: true })
    )
    .withMessage(
      `generalInstructions must be a string up to ${PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX} characters.`
    ),
  body('precautions')
    .optional()
    .custom((value) =>
      isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX, allowEmpty: true })
    )
    .withMessage(`precautions must be a string up to ${PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX} characters.`),
  body('contraindicationNotes')
    .optional()
    .custom((value) =>
      isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX, allowEmpty: true })
    )
    .withMessage(
      `contraindicationNotes must be a string up to ${PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX} characters.`
    ),
  body('storageInstructions')
    .optional()
    .custom((value) =>
      isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.STORAGE_INSTRUCTIONS_MAX, allowEmpty: true })
    )
    .withMessage(
      `storageInstructions must be a string up to ${PRESCRIPTION_LIMITS.STORAGE_INSTRUCTIONS_MAX} characters.`
    ),
  body('prescriptionRequired')
    .optional()
    .custom((value) => isRealBoolean(value))
    .withMessage('prescriptionRequired must be a boolean.'),
  body('isControlledMedicine')
    .optional()
    .custom((value) => isRealBoolean(value))
    .withMessage('isControlledMedicine must be a boolean.'),
  body('referenceSource')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.REFERENCE_SOURCE_MAX, allowEmpty: true }))
    .withMessage(`referenceSource must be a string up to ${PRESCRIPTION_LIMITS.REFERENCE_SOURCE_MAX} characters.`),
];

const createMedicineValidator = [
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: MEDICINE_EDITABLE_FIELDS,
      serverControlledFields: [...MEDICINE_SERVER_CONTROLLED_FIELDS, 'isActive', 'deactivationReason'],
      context: 'createMedicine request body',
    })
  ),
  body('medicineName').exists({ values: 'undefined' }).withMessage('medicineName is required.'),
  body('categoryId').exists({ values: 'undefined' }).withMessage('categoryId is required.'),
  body('dosageForm').exists({ values: 'undefined' }).withMessage('dosageForm is required.'),
  body('strength').exists({ values: 'undefined' }).withMessage('strength is required.'),
  body('supportedRoutes').exists({ values: 'undefined' }).withMessage('supportedRoutes is required.'),
  ...commonMedicineFieldRules,
  body('customDosageFormDescription').custom((_, { req }) => {
    if (normalizeDosageForm(req.body?.dosageForm) === 'other') {
      if (
        !isBoundedString(req.body?.customDosageFormDescription, {
          min: 1,
          max: PRESCRIPTION_LIMITS.CUSTOM_DOSAGE_FORM_DESC_MAX,
        })
      ) {
        throw new Error('customDosageFormDescription is required when dosageForm is other.');
      }
    }
    return true;
  }),
  body('otherRouteDescription').custom((_, { req }) => {
    const routes = Array.isArray(req.body?.supportedRoutes)
      ? req.body.supportedRoutes.map(normalizeAdministrationRoute)
      : [];
    if (routes.includes('other')) {
      if (
        !isBoundedString(req.body?.otherRouteDescription, {
          min: 1,
          max: PRESCRIPTION_LIMITS.OTHER_ROUTE_DESC_MAX,
        })
      ) {
        throw new Error('otherRouteDescription is required when supportedRoutes includes other.');
      }
    }
    return true;
  }),
];

const updateMedicineValidator = [
  ...medicineIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: MEDICINE_EDITABLE_FIELDS,
      serverControlledFields: [...MEDICINE_SERVER_CONTROLLED_FIELDS, 'isActive', 'deactivationReason'],
      requireAtLeastOne: true,
      requireAtLeastOneOf: MEDICINE_EDITABLE_FIELDS,
      context: 'updateMedicine request body',
    })
  ),
  ...commonMedicineFieldRules,
  // Partial-update conditional checks when both fields or explicit clears are supplied;
  // final merged-document checks against persisted record state are deferred to Step 8.3 service.
  body().custom((_, { req }) => {
    const bodyObj = req.body;
    if (!isPlainObject(bodyObj)) return false;
    if (
      normalizeDosageForm(bodyObj.dosageForm) === 'other' &&
      Object.prototype.hasOwnProperty.call(bodyObj, 'customDosageFormDescription') &&
      !isBoundedString(bodyObj.customDosageFormDescription, { min: 1, max: PRESCRIPTION_LIMITS.CUSTOM_DOSAGE_FORM_DESC_MAX })
    ) {
      throw new Error('customDosageFormDescription cannot be empty when dosageForm is other.');
    }
    const routes = Array.isArray(bodyObj.supportedRoutes)
      ? bodyObj.supportedRoutes.map(normalizeAdministrationRoute)
      : [];
    if (
      routes.includes('other') &&
      Object.prototype.hasOwnProperty.call(bodyObj, 'otherRouteDescription') &&
      !isBoundedString(bodyObj.otherRouteDescription, { min: 1, max: PRESCRIPTION_LIMITS.OTHER_ROUTE_DESC_MAX })
    ) {
      throw new Error('otherRouteDescription cannot be empty when supportedRoutes includes other.');
    }
    return true;
  }),
];

const updateMedicineStatusValidator = [
  ...medicineIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['isActive', 'deactivationReason'],
      serverControlledFields: [...MEDICINE_SERVER_CONTROLLED_FIELDS, ...MEDICINE_EDITABLE_FIELDS],
      context: 'updateMedicineStatus request body',
    })
  ),
  body('isActive')
    .custom((value) => isRealBoolean(value))
    .withMessage('isActive must be a boolean.'),
  body('deactivationReason')
    .optional()
    .custom((value, { req }) => {
      if (req.body && req.body.isActive === true) {
        throw new Error('deactivationReason is only permitted when deactivating a medicine.');
      }
      if (!isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.DEACTIVATION_REASON_MAX })) {
        throw new Error(
          `deactivationReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.DEACTIVATION_REASON_MAX} characters.`
        );
      }
      return true;
    }),
];

const listMedicinesQueryValidator = [
  query().custom(
    createQueryAllowlistValidator([
      'page',
      'limit',
      'search',
      'categoryId',
      'dosageForm',
      'route',
      'isActive',
      'prescriptionRequired',
      'isControlledMedicine',
      'sortBy',
      'sortOrder',
    ])
  ),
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
  query('categoryId')
    .optional()
    .custom((value) => isValidObjectId(value))
    .withMessage('categoryId filter must be a valid MongoDB ObjectId.'),
  query('dosageForm')
    .optional()
    .custom((value) => typeof value === 'string' && DOSAGE_FORMS.includes(normalizeDosageForm(value)))
    .withMessage(`dosageForm must be one of: ${DOSAGE_FORMS.join(', ')}.`),
  query('route')
    .optional()
    .custom((value) => typeof value === 'string' && SUPPORTED_ROUTES.includes(normalizeAdministrationRoute(value)))
    .withMessage(`route must be one of: ${SUPPORTED_ROUTES.join(', ')}.`),
  query('isActive')
    .optional()
    .custom((value) => parseStrictBooleanParam(value) !== null)
    .withMessage('isActive filter must be true or false.'),
  query('prescriptionRequired')
    .optional()
    .custom((value) => parseStrictBooleanParam(value) !== null)
    .withMessage('prescriptionRequired filter must be true or false.'),
  query('isControlledMedicine')
    .optional()
    .custom((value) => parseStrictBooleanParam(value) !== null)
    .withMessage('isControlledMedicine filter must be true or false.'),
  query('sortBy')
    .optional()
    .custom((value) => typeof value === 'string' && ALLOWED_SORT_FIELDS.MEDICINE.includes(value))
    .withMessage(`sortBy must be one of: ${ALLOWED_SORT_FIELDS.MEDICINE.join(', ')}.`),
  query('sortOrder')
    .optional()
    .custom((value) => typeof value === 'string' && SORT_ORDERS.includes(value))
    .withMessage('sortOrder must be asc or desc.'),
];

const medicineCategoryParamValidator = [
  param('categoryId')
    .custom((_, { req }) => rejectDangerousQueryKeys(req))
    .bail()
    .custom((value) => isValidCategoryIdentifier(value))
    .withMessage('categoryId must be a valid MongoDB ObjectId or MED-CAT-XXXXXX identifier.'),
];

const medicineAuditQueryValidator = [
  ...medicineIdentifierValidator,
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

const noQueryValidator = [query().custom(createQueryAllowlistValidator([]))];

module.exports = {
  medicineIdentifierValidator,
  medicineCategoryParamValidator,
  createMedicineValidator,
  updateMedicineValidator,
  updateMedicineStatusValidator,
  listMedicinesQueryValidator,
  medicineAuditQueryValidator,
  noQueryValidator,
};
