const { body, param, query } = require('express-validator');
const {
  PRESCRIPTION_STATUSES,
  SUPPORTED_ROUTES,
  FREQUENCY_TYPES,
  DURATION_UNITS,
  QUANTITY_UNITS,
  FOOD_TIMING_VALUES,
  ALLERGY_REVIEW_STATUSES,
  AMENDMENT_TYPES,
  AUDIT_ENTITY_TYPES,
  AUDIT_ACTIONS,
  PDF_DISPOSITIONS,
  PRESCRIPTION_LIMITS,
  PAGINATION_LIMITS,
  ALLOWED_SORT_FIELDS,
  SORT_ORDERS,
} = require('../utils/prescriptionConstants');
const {
  normalizeAdministrationRoute,
  normalizeFrequencyType,
  normalizeDurationUnit,
  normalizeQuantityUnit,
  normalizeFoodTiming,
} = require('../utils/prescriptionNormalization');
const {
  isPlainObject,
  isValidObjectId,
  isValidPrescriptionIdentifier,
  isPositiveFiniteNumber,
  isRealBoolean,
  isValidSequenceOrder,
  isValidExpectedVersion,
  isBoundedString,
  isBoundedArray,
  isValidIsoDateInput,
  isValidDateOrder,
  hasDuplicateObjectIds,
  hasDuplicateMedicineInstructions,
  parseStrictPositiveIntParam,
  parseStrictBooleanParam,
  validateSafeSearchQuery,
  findObjectAllowlistViolation,
  createBodyAllowlistValidator,
  createQueryAllowlistValidator,
  rejectDangerousQueryKeys,
} = require('../utils/prescriptionValidationUtils');

const PRESCRIPTION_SERVER_CONTROLLED_FIELDS = [
  '_id',
  'prescriptionId',
  'prescriptionDate',
  'dentistId',
  'status',
  'allergyReview',
  'signedBy',
  'signedAt',
  'signingVersion',
  'signingSnapshot',
  'cancellationReason',
  'cancelledBy',
  'cancelledAt',
  'supersessionReason',
  'supersededByPrescriptionId',
  'supersededAt',
  'supersededBy',
  'replacesPrescriptionId',
  'enteredInErrorReason',
  'enteredInErrorBy',
  'enteredInErrorAt',
  'amendments',
  'patientReleaseSnapshots',
  'releasedToPatientAt',
  'lastReleasedBy',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  'version',
];

const DRAFT_EDITABLE_CLINICAL_FIELDS = [
  'prescriptionTitle',
  'chiefComplaint',
  'diagnosisSummary',
  'diagnosisIds',
  'patientInstructions',
  'dietaryInstructions',
  'precautionInstructions',
  'followUpDate',
  'followUpInstructions',
  'privateClinicalNotes',
];

const PRESCRIPTION_CREATE_FIELDS = [
  'patientId',
  'appointmentId',
  'treatmentId',
  'treatmentSessionId',
  ...DRAFT_EDITABLE_CLINICAL_FIELDS,
  'medicines',
];

const MEDICINE_ITEM_ALLOWED_FIELDS = [
  'medicineId',
  'dose',
  'route',
  'routeInstructions',
  'frequency',
  'duration',
  'quantity',
  'quantityUnit',
  'foodTiming',
  'foodTimingInstructions',
  'startDate',
  'endDate',
  'specialInstructions',
  'precautions',
  'asNeededInstructions',
  'maximumUseInstructions',
  'sequenceOrder',
];

const MEDICINE_ITEM_FORBIDDEN_FIELDS = [
  '_id',
  'medicineSnapshot',
  'capturedAt',
  'catalogueMedicineId',
  'medicineName',
  'genericName',
  'brandName',
  'manufacturer',
  'categoryName',
  'dosageForm',
  'strength',
  'composition',
];

function validateDoseObject(dose, label = 'dose') {
  const err = findObjectAllowlistViolation(dose, {
    allowedFields: ['amount', 'unit', 'instructions'],
    context: label,
  });
  if (err) throw new Error(err);

  const hasAmount = dose.amount !== undefined;
  const hasUnit = dose.unit !== undefined;
  const hasInstructions = dose.instructions !== undefined;

  if (hasAmount && !isPositiveFiniteNumber(dose.amount, PRESCRIPTION_LIMITS.MAX_FINITE_NUMERIC)) {
    throw new Error(`${label}.amount must be a positive finite number.`);
  }
  if (hasUnit && !isBoundedString(dose.unit, { min: 1, max: PRESCRIPTION_LIMITS.DOSE_UNIT_MAX })) {
    throw new Error(`${label}.unit must be a non-empty string up to ${PRESCRIPTION_LIMITS.DOSE_UNIT_MAX} characters.`);
  }
  if (hasAmount && !hasUnit) {
    throw new Error(`${label}.unit is required when ${label}.amount is provided.`);
  }
  if (
    hasInstructions &&
    !isBoundedString(dose.instructions, {
      min: hasAmount ? 0 : 1,
      max: PRESCRIPTION_LIMITS.DOSE_INSTRUCTIONS_MAX,
      allowEmpty: hasAmount,
    })
  ) {
    throw new Error(
      `${label}.instructions must be a valid string up to ${PRESCRIPTION_LIMITS.DOSE_INSTRUCTIONS_MAX} characters.`
    );
  }
  if (!hasAmount && (!hasInstructions || !String(dose.instructions).trim())) {
    throw new Error(`${label} must provide either a positive amount + unit or explicit instructions.`);
  }
}

function validateFrequencyObject(frequency, itemObj, label = 'frequency') {
  const err = findObjectAllowlistViolation(frequency, {
    allowedFields: ['type', 'timesPerDay', 'intervalHours', 'instructions'],
    context: label,
  });
  if (err) throw new Error(err);

  const freqType = normalizeFrequencyType(frequency.type);
  if (!FREQUENCY_TYPES.includes(freqType)) {
    throw new Error(`${label}.type must be one of: ${FREQUENCY_TYPES.join(', ')}.`);
  }

  const hasTimesPerDay = frequency.timesPerDay !== undefined;
  const hasIntervalHours = frequency.intervalHours !== undefined;
  const hasInstr =
    frequency.instructions !== undefined &&
    isBoundedString(frequency.instructions, { min: 1, max: PRESCRIPTION_LIMITS.FREQUENCY_INSTRUCTIONS_MAX });

  if (
    frequency.instructions !== undefined &&
    !isBoundedString(frequency.instructions, {
      min: 0,
      max: PRESCRIPTION_LIMITS.FREQUENCY_INSTRUCTIONS_MAX,
      allowEmpty: true,
    })
  ) {
    throw new Error(
      `${label}.instructions must be a string up to ${PRESCRIPTION_LIMITS.FREQUENCY_INSTRUCTIONS_MAX} characters.`
    );
  }
  if (
    hasTimesPerDay &&
    (typeof frequency.timesPerDay !== 'number' ||
      !Number.isSafeInteger(frequency.timesPerDay) ||
      frequency.timesPerDay < 1 ||
      frequency.timesPerDay > PRESCRIPTION_LIMITS.MAX_TIMES_PER_DAY)
  ) {
    throw new Error(
      `${label}.timesPerDay must be an integer between 1 and ${PRESCRIPTION_LIMITS.MAX_TIMES_PER_DAY}.`
    );
  }
  if (
    hasIntervalHours &&
    !isPositiveFiniteNumber(frequency.intervalHours, PRESCRIPTION_LIMITS.MAX_INTERVAL_HOURS)
  ) {
    throw new Error(
      `${label}.intervalHours must be a positive finite number up to ${PRESCRIPTION_LIMITS.MAX_INTERVAL_HOURS}.`
    );
  }

  if (freqType === 'scheduled') {
    if (hasIntervalHours) {
      throw new Error(`${label}.intervalHours cannot be supplied for scheduled frequency.`);
    }
    if (!hasTimesPerDay && !hasInstr) {
      throw new Error(`${label} of type scheduled requires timesPerDay or explicit instructions.`);
    }
  } else if (freqType === 'interval') {
    if (hasTimesPerDay) {
      throw new Error(`${label}.timesPerDay cannot be supplied for interval frequency.`);
    }
    if (!hasIntervalHours) {
      throw new Error(`${label}.intervalHours is required for interval frequency.`);
    }
  } else if (freqType === 'as_needed') {
    if (hasTimesPerDay || hasIntervalHours) {
      throw new Error(`${label} of type as_needed must not include timesPerDay or intervalHours.`);
    }
    const hasPrnInstr =
      itemObj?.asNeededInstructions !== undefined &&
      isBoundedString(itemObj.asNeededInstructions, { min: 1, max: PRESCRIPTION_LIMITS.PRN_INSTRUCTIONS_MAX });
    if (!hasInstr && !hasPrnInstr) {
      throw new Error(`${label} of type as_needed requires frequency instructions or asNeededInstructions.`);
    }
  } else if (freqType === 'custom') {
    if (!hasInstr) {
      throw new Error(`${label}.instructions is required when frequency.type is custom.`);
    }
  }
}

function validateDurationObject(duration, label = 'duration') {
  const err = findObjectAllowlistViolation(duration, {
    allowedFields: ['value', 'unit', 'instructions'],
    context: label,
  });
  if (err) throw new Error(err);

  const unit = normalizeDurationUnit(duration.unit);
  if (!DURATION_UNITS.includes(unit)) {
    throw new Error(`${label}.unit must be one of: ${DURATION_UNITS.join(', ')}.`);
  }

  if (
    duration.value !== undefined &&
    !isPositiveFiniteNumber(duration.value, PRESCRIPTION_LIMITS.MAX_DURATION_VALUE)
  ) {
    throw new Error(
      `${label}.value must be a positive finite number up to ${PRESCRIPTION_LIMITS.MAX_DURATION_VALUE}.`
    );
  }
  if (
    duration.instructions !== undefined &&
    !isBoundedString(duration.instructions, {
      min: 0,
      max: PRESCRIPTION_LIMITS.DURATION_INSTRUCTIONS_MAX,
      allowEmpty: true,
    })
  ) {
    throw new Error(
      `${label}.instructions must be a string up to ${PRESCRIPTION_LIMITS.DURATION_INSTRUCTIONS_MAX} characters.`
    );
  }

  if (unit === 'custom') {
    if (!isBoundedString(duration.instructions, { min: 1, max: PRESCRIPTION_LIMITS.DURATION_INSTRUCTIONS_MAX })) {
      throw new Error(`${label}.instructions is required when duration.unit is custom.`);
    }
  } else if (duration.value === undefined) {
    throw new Error(`${label}.value is required for numeric duration units.`);
  }
}

function validateEmbeddedMedicineItem(item, { partial = false, label = 'medicine item', extraAllowedFields = [] } = {}) {
  const err = findObjectAllowlistViolation(item, {
    allowedFields: [...MEDICINE_ITEM_ALLOWED_FIELDS, ...extraAllowedFields],
    serverControlledFields: MEDICINE_ITEM_FORBIDDEN_FIELDS,
    context: label,
  });
  if (err) throw new Error(err);

  if (!partial) {
    if (!item.medicineId) throw new Error(`${label}.medicineId is required.`);
    if (!item.dose) throw new Error(`${label}.dose is required.`);
    if (!item.route) throw new Error(`${label}.route is required.`);
    if (!item.frequency) throw new Error(`${label}.frequency is required.`);
  }

  if (item.medicineId !== undefined && !isValidObjectId(item.medicineId)) {
    throw new Error(`${label}.medicineId must be a valid MongoDB ObjectId.`);
  }

  if (item.dose !== undefined) {
    validateDoseObject(item.dose, `${label}.dose`);
  }

  if (item.route !== undefined) {
    const route = normalizeAdministrationRoute(item.route);
    if (!SUPPORTED_ROUTES.includes(route)) {
      throw new Error(`${label}.route must be one of: ${SUPPORTED_ROUTES.join(', ')}.`);
    }
    if (
      route === 'other' &&
      (!partial || Object.prototype.hasOwnProperty.call(item, 'routeInstructions')) &&
      !isBoundedString(item.routeInstructions, { min: 1, max: PRESCRIPTION_LIMITS.ROUTE_INSTRUCTIONS_MAX })
    ) {
      throw new Error(`${label}.routeInstructions is required when route is other.`);
    }
  }
  if (
    item.routeInstructions !== undefined &&
    !isBoundedString(item.routeInstructions, {
      min: 0,
      max: PRESCRIPTION_LIMITS.ROUTE_INSTRUCTIONS_MAX,
      allowEmpty: true,
    })
  ) {
    throw new Error(
      `${label}.routeInstructions must be a string up to ${PRESCRIPTION_LIMITS.ROUTE_INSTRUCTIONS_MAX} characters.`
    );
  }

  if (item.frequency !== undefined) {
    validateFrequencyObject(item.frequency, item, `${label}.frequency`);
  }

  if (item.duration !== undefined) {
    validateDurationObject(item.duration, `${label}.duration`);
  }

  if (
    item.quantity !== undefined &&
    !isPositiveFiniteNumber(item.quantity, PRESCRIPTION_LIMITS.MAX_FINITE_NUMERIC)
  ) {
    throw new Error(`${label}.quantity must be a positive finite number.`);
  }
  if (item.quantityUnit !== undefined) {
    const qUnit = normalizeQuantityUnit(item.quantityUnit);
    if (!QUANTITY_UNITS.includes(qUnit)) {
      throw new Error(`${label}.quantityUnit must be one of: ${QUANTITY_UNITS.join(', ')}.`);
    }
  }
  if (!partial) {
    if (item.quantity !== undefined && item.quantityUnit === undefined) {
      throw new Error(`${label}.quantityUnit is required when quantity is supplied.`);
    }
    if (item.quantityUnit !== undefined && item.quantity === undefined) {
      throw new Error(`${label}.quantity is required when quantityUnit is supplied.`);
    }
  } else if (
    (item.quantity !== undefined && Object.prototype.hasOwnProperty.call(item, 'quantityUnit') && item.quantityUnit === undefined) ||
    (item.quantityUnit !== undefined && Object.prototype.hasOwnProperty.call(item, 'quantity') && item.quantity === undefined)
  ) {
    throw new Error(`${label}.quantity and ${label}.quantityUnit must both remain present.`);
  }

  if (item.foodTiming !== undefined) {
    const foodTiming = normalizeFoodTiming(item.foodTiming);
    if (!FOOD_TIMING_VALUES.includes(foodTiming)) {
      throw new Error(`${label}.foodTiming must be one of: ${FOOD_TIMING_VALUES.join(', ')}.`);
    }
    if (
      foodTiming === 'custom' &&
      (!partial || Object.prototype.hasOwnProperty.call(item, 'foodTimingInstructions')) &&
      !isBoundedString(item.foodTimingInstructions, { min: 1, max: PRESCRIPTION_LIMITS.FOOD_TIMING_INSTRUCTIONS_MAX })
    ) {
      throw new Error(`${label}.foodTimingInstructions is required when foodTiming is custom.`);
    }
  }
  if (
    item.foodTimingInstructions !== undefined &&
    !isBoundedString(item.foodTimingInstructions, {
      min: 0,
      max: PRESCRIPTION_LIMITS.FOOD_TIMING_INSTRUCTIONS_MAX,
      allowEmpty: true,
    })
  ) {
    throw new Error(
      `${label}.foodTimingInstructions must be a string up to ${PRESCRIPTION_LIMITS.FOOD_TIMING_INSTRUCTIONS_MAX} characters.`
    );
  }

  if (item.startDate !== undefined && !isValidIsoDateInput(item.startDate)) {
    throw new Error(`${label}.startDate must be a valid ISO 8601 date.`);
  }
  if (item.endDate !== undefined && !isValidIsoDateInput(item.endDate)) {
    throw new Error(`${label}.endDate must be a valid ISO 8601 date.`);
  }
  if (item.startDate !== undefined && item.endDate !== undefined && !isValidDateOrder(item.startDate, item.endDate)) {
    throw new Error(`${label}.endDate cannot precede ${label}.startDate.`);
  }

  const textBounds = [
    ['specialInstructions', PRESCRIPTION_LIMITS.MEDICINE_ITEM_SPECIAL_INSTR_MAX],
    ['precautions', PRESCRIPTION_LIMITS.MEDICINE_ITEM_PRECAUTIONS_MAX],
    ['asNeededInstructions', PRESCRIPTION_LIMITS.PRN_INSTRUCTIONS_MAX],
    ['maximumUseInstructions', PRESCRIPTION_LIMITS.MAX_USE_INSTRUCTIONS_MAX],
  ];
  for (const [field, maxLen] of textBounds) {
    if (item[field] !== undefined && !isBoundedString(item[field], { min: 0, max: maxLen, allowEmpty: true })) {
      throw new Error(`${label}.${field} must be a string up to ${maxLen} characters.`);
    }
  }

  if (item.sequenceOrder !== undefined && !isValidSequenceOrder(item.sequenceOrder)) {
    throw new Error(
      `${label}.sequenceOrder must be an integer between ${PRESCRIPTION_LIMITS.MIN_SEQUENCE_ORDER} and ${PRESCRIPTION_LIMITS.MAX_SEQUENCE_ORDER}.`
    );
  }
}

const commonClinicalFieldValidators = [
  body('prescriptionTitle')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.PRESCRIPTION_TITLE_MAX, allowEmpty: true }))
    .withMessage(`prescriptionTitle must be a string up to ${PRESCRIPTION_LIMITS.PRESCRIPTION_TITLE_MAX} characters.`),
  body('chiefComplaint')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.CHIEF_COMPLAINT_MAX, allowEmpty: true }))
    .withMessage(`chiefComplaint must be a string up to ${PRESCRIPTION_LIMITS.CHIEF_COMPLAINT_MAX} characters.`),
  body('diagnosisSummary')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.DIAGNOSIS_SUMMARY_MAX, allowEmpty: true }))
    .withMessage(`diagnosisSummary must be a string up to ${PRESCRIPTION_LIMITS.DIAGNOSIS_SUMMARY_MAX} characters.`),
  body('diagnosisIds')
    .optional()
    .custom((value) => {
      if (!isBoundedArray(value, { min: 0, max: PRESCRIPTION_LIMITS.MAX_DIAGNOSIS_IDS })) {
        throw new Error(`diagnosisIds must be an array of at most ${PRESCRIPTION_LIMITS.MAX_DIAGNOSIS_IDS} identifiers.`);
      }
      if (hasDuplicateObjectIds(value)) {
        throw new Error('diagnosisIds must contain unique valid MongoDB ObjectIds.');
      }
      return true;
    }),
  body('patientInstructions')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.PATIENT_INSTRUCTIONS_MAX, allowEmpty: true }))
    .withMessage(`patientInstructions must be a string up to ${PRESCRIPTION_LIMITS.PATIENT_INSTRUCTIONS_MAX} characters.`),
  body('dietaryInstructions')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.DIETARY_INSTRUCTIONS_MAX, allowEmpty: true }))
    .withMessage(`dietaryInstructions must be a string up to ${PRESCRIPTION_LIMITS.DIETARY_INSTRUCTIONS_MAX} characters.`),
  body('precautionInstructions')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.PRECAUTION_INSTRUCTIONS_MAX, allowEmpty: true }))
    .withMessage(`precautionInstructions must be a string up to ${PRESCRIPTION_LIMITS.PRECAUTION_INSTRUCTIONS_MAX} characters.`),
  body('followUpDate')
    .optional()
    .custom((value) => isValidIsoDateInput(value))
    .withMessage('followUpDate must be a valid ISO 8601 date.'),
  body('followUpInstructions')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.FOLLOW_UP_INSTRUCTIONS_MAX, allowEmpty: true }))
    .withMessage(`followUpInstructions must be a string up to ${PRESCRIPTION_LIMITS.FOLLOW_UP_INSTRUCTIONS_MAX} characters.`),
  body('privateClinicalNotes')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.PRIVATE_CLINICAL_NOTES_MAX, allowEmpty: true }))
    .withMessage(`privateClinicalNotes must be a string up to ${PRESCRIPTION_LIMITS.PRIVATE_CLINICAL_NOTES_MAX} characters.`),
];

const encounterReferenceValidators = [
  body('appointmentId').optional().custom(isValidObjectId).withMessage('appointmentId must be a valid MongoDB ObjectId.'),
  body('treatmentId').optional().custom(isValidObjectId).withMessage('treatmentId must be a valid MongoDB ObjectId.'),
  body('treatmentSessionId')
    .optional()
    .custom(isValidObjectId)
    .withMessage('treatmentSessionId must be a valid MongoDB ObjectId.'),
];

function validateMedicinesArrayOnBody(medicines) {
  if (!isBoundedArray(medicines, { min: 0, max: PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES })) {
    throw new Error(`medicines must be an array of at most ${PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES} items.`);
  }
  for (let i = 0; i < medicines.length; i += 1) {
    validateEmbeddedMedicineItem(medicines[i], { partial: false, label: `medicines[${i}]` });
  }
  if (hasDuplicateMedicineInstructions(medicines)) {
    throw new Error('Duplicate identical medicine instructions are not permitted in the same prescription.');
  }
  return true;
}

function validateVersionField(field = 'version') {
  return body(field)
    .exists({ values: 'undefined' })
    .withMessage(`${field} is required.`)
    .bail()
    .custom((value) => isValidExpectedVersion(value))
    .withMessage(`${field} must be a non-negative integer.`);
}

// ─── Parameter Identifier Validators ──────────────────────────────────────────

const prescriptionIdentifierValidator = [
  param('id')
    .custom((_, { req }) => rejectDangerousQueryKeys(req))
    .bail()
    .custom((value) => isValidPrescriptionIdentifier(value))
    .withMessage('id must be a valid MongoDB ObjectId or DENT-RX-XXXXXX identifier.'),
];

const patientIdentifierValidator = [
  param('patientId')
    .custom((_, { req }) => rejectDangerousQueryKeys(req))
    .bail()
    .custom(
      (value) =>
        isValidObjectId(value) ||
        (typeof value === 'string' && /^DENT-PAT-\d{6,}$/i.test(value.trim()))
    )
    .withMessage('patientId must be a valid MongoDB ObjectId or DENT-PAT-XXXXXX identifier.'),
];

const dentistIdentifierValidator = [
  param('dentistId')
    .custom((_, { req }) => rejectDangerousQueryKeys(req))
    .bail()
    .custom(
      (value) =>
        isValidObjectId(value) ||
        (typeof value === 'string' && /^DENT-DOC-\d{6,}$/i.test(value.trim()))
    )
    .withMessage('dentistId must be a valid MongoDB ObjectId or DENT-DOC-XXXXXX identifier.'),
];

const prescriptionMedicineIdentifierValidator = [
  param('medicineItemId')
    .custom((_, { req }) => rejectDangerousQueryKeys(req))
    .bail()
    .custom((value) => isValidObjectId(value))
    .withMessage('medicineItemId must be a valid MongoDB ObjectId.'),
];

// ─── Operation-Specific Prescription Body Validators ──────────────────────────

const createPrescriptionValidator = [
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: PRESCRIPTION_CREATE_FIELDS,
      serverControlledFields: PRESCRIPTION_SERVER_CONTROLLED_FIELDS,
      context: 'createPrescription request body',
    })
  ),
  body('patientId')
    .exists({ values: 'undefined' })
    .withMessage('patientId is required.')
    .bail()
    .custom(isValidObjectId)
    .withMessage('patientId must be a valid MongoDB ObjectId.'),
  ...encounterReferenceValidators,
  body().custom((_, { req }) => {
    const b = req.body;
    if (!isPlainObject(b)) return false;
    if (!b.appointmentId && !b.treatmentId && !b.treatmentSessionId) {
      throw new Error('At least one encounter reference (appointmentId, treatmentId, or treatmentSessionId) is required.');
    }
    if (Array.isArray(b.diagnosisIds) && b.diagnosisIds.length > 0 && !b.treatmentId && !b.treatmentSessionId) {
      throw new Error('diagnosisIds require treatmentId or treatmentSessionId encounter context.');
    }
    return true;
  }),
  ...commonClinicalFieldValidators,
  body('medicines').optional().custom(validateMedicinesArrayOnBody),
];

function serverFieldsExcluding(allowedFields = [], extraForbidden = []) {
  const excluded = new Set(allowedFields);
  return [...PRESCRIPTION_SERVER_CONTROLLED_FIELDS.filter((f) => !excluded.has(f)), ...extraForbidden];
}

const updatePrescriptionValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['version', ...DRAFT_EDITABLE_CLINICAL_FIELDS],
      serverControlledFields: serverFieldsExcluding(
        ['version'],
        ['patientId', 'appointmentId', 'treatmentId', 'treatmentSessionId', 'medicines']
      ),
      requireAtLeastOne: true,
      requireAtLeastOneOf: DRAFT_EDITABLE_CLINICAL_FIELDS,
      context: 'updatePrescription request body',
    })
  ),
  validateVersionField('version'),
  ...commonClinicalFieldValidators,
];

const addPrescriptionMedicineValidator = [
  ...prescriptionIdentifierValidator,
  body().custom((value, { req }) => {
    const bodyObj = req?.body;
    validateEmbeddedMedicineItem(bodyObj, {
      partial: false,
      label: 'prescription medicine payload',
      extraAllowedFields: ['version'],
    });
    return true;
  }),
  validateVersionField('version'),
];

const updatePrescriptionMedicineValidator = [
  ...prescriptionIdentifierValidator,
  ...prescriptionMedicineIdentifierValidator,
  body().custom((value, { req }) => {
    const bodyObj = req?.body;
    validateEmbeddedMedicineItem(bodyObj, {
      partial: true,
      label: 'updatePrescriptionMedicine payload',
      extraAllowedFields: ['version'],
    });
    const hasEditable = MEDICINE_ITEM_ALLOWED_FIELDS.some((field) =>
      Object.prototype.hasOwnProperty.call(bodyObj, field)
    );
    if (!hasEditable) {
      throw new Error('At least one medicine instruction field is required for update.');
    }
    return true;
  }),
  validateVersionField('version'),
];

const removePrescriptionMedicineValidator = [
  ...prescriptionIdentifierValidator,
  ...prescriptionMedicineIdentifierValidator,
  query().custom(createQueryAllowlistValidator(['version'])),
  body().custom((value, { req }) => {
    const queryVersion = req.query?.version;
    const bodyProvided =
      req.body !== undefined &&
      req.body !== null &&
      typeof req.body === 'object' &&
      !Array.isArray(req.body) &&
      Object.keys(req.body).length > 0;
    const bodyVersion = req.body?.version;

    if (queryVersion !== undefined && bodyVersion !== undefined) {
      throw new Error('Provide expected version in either query string (?version=) or request body, not both.');
    }

    if (bodyProvided) {
      const checkBody = createBodyAllowlistValidator({
        allowedFields: ['version'],
        serverControlledFields: serverFieldsExcluding(['version'], MEDICINE_ITEM_FORBIDDEN_FIELDS),
        context: 'removePrescriptionMedicine request body',
      });
      checkBody(req.body, { req });
    }

    if (queryVersion !== undefined) {
      if (typeof queryVersion !== 'string' || !/^(?:0|[1-9]\d*)$/.test(queryVersion.trim())) {
        throw new Error('version query parameter must be a non-negative integer.');
      }
      const parsed = Number(queryVersion.trim());
      if (!isValidExpectedVersion(parsed)) {
        throw new Error('version query parameter must be a non-negative integer.');
      }
      return true;
    }

    if (bodyVersion === undefined) {
      throw new Error('version is required (via request body or ?version= query parameter).');
    }
    if (!isValidExpectedVersion(bodyVersion)) {
      throw new Error('version must be a non-negative integer.');
    }
    return true;
  }),
];

const updateAllergyReviewValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['version', 'status', 'clinicalNotes'],
      serverControlledFields: serverFieldsExcluding(
        ['version', 'allergyReview', 'status'],
        ['reviewedBy', 'reviewedAt']
      ),
      context: 'updateAllergyReview request body',
    })
  ),
  validateVersionField('version'),
  body('status')
    .exists({ values: 'undefined' })
    .withMessage('allergy review status is required.')
    .bail()
    .custom((value) => typeof value === 'string' && ALLERGY_REVIEW_STATUSES.includes(value))
    .withMessage(`status must be one of: ${ALLERGY_REVIEW_STATUSES.join(', ')}.`),
  body('clinicalNotes')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.ALLERGY_NOTES_MAX, allowEmpty: true }))
    .withMessage(`clinicalNotes must be a string up to ${PRESCRIPTION_LIMITS.ALLERGY_NOTES_MAX} characters.`),
];

const signPrescriptionValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['version', 'confirmClinicalReview'],
      serverControlledFields: serverFieldsExcluding(
        ['version'],
        ['patientIdentity', 'dentistIdentity', 'performedBy']
      ),
      context: 'signPrescription request body',
    })
  ),
  validateVersionField('version'),
  body('confirmClinicalReview')
    .optional()
    .custom((value) => isRealBoolean(value) && value === true)
    .withMessage('confirmClinicalReview must be boolean true when provided.'),
];

const signReplacementPrescriptionValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['version', 'originalVersion', 'confirmClinicalReview', 'supersessionReason'],
      serverControlledFields: serverFieldsExcluding(
        ['version', 'supersessionReason'],
        ['patientIdentity', 'dentistIdentity', 'performedBy']
      ),
      context: 'signReplacementPrescription request body',
    })
  ),
  validateVersionField('version'),
  validateVersionField('originalVersion'),
  body('confirmClinicalReview')
    .optional()
    .custom((value) => isRealBoolean(value) && value === true)
    .withMessage('confirmClinicalReview must be boolean true when provided.'),
  body('supersessionReason')
    .optional()
    .custom((value) => isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX }))
    .withMessage(
      `supersessionReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX} characters.`
    ),
];

const cancelPrescriptionValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['version', 'cancellationReason'],
      serverControlledFields: serverFieldsExcluding(['version', 'cancellationReason']),
      context: 'cancelPrescription request body',
    })
  ),
  validateVersionField('version'),
  body('cancellationReason')
    .exists({ values: 'undefined' })
    .withMessage('cancellationReason is required.')
    .bail()
    .custom((value) => isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX }))
    .withMessage(
      `cancellationReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX} characters.`
    ),
];

const createReplacementPrescriptionValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: [
        'version',
        'supersessionReason',
        'appointmentId',
        'treatmentId',
        'treatmentSessionId',
        ...DRAFT_EDITABLE_CLINICAL_FIELDS,
        'medicines',
      ],
      serverControlledFields: serverFieldsExcluding(['version', 'supersessionReason'], ['patientId']),
      context: 'createReplacementPrescription request body',
    })
  ),
  validateVersionField('version'),
  body('supersessionReason')
    .exists({ values: 'undefined' })
    .withMessage('supersessionReason is required.')
    .bail()
    .custom((value) => isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX }))
    .withMessage(
      `supersessionReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX} characters.`
    ),
  ...encounterReferenceValidators,
  ...commonClinicalFieldValidators,
  body('medicines').optional().custom(validateMedicinesArrayOnBody),
];

const invalidatePrescriptionValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['version', 'enteredInErrorReason'],
      serverControlledFields: serverFieldsExcluding(['version', 'enteredInErrorReason']),
      context: 'invalidatePrescription request body',
    })
  ),
  validateVersionField('version'),
  body('enteredInErrorReason')
    .exists({ values: 'undefined' })
    .withMessage('enteredInErrorReason is required.')
    .bail()
    .custom((value) => isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX }))
    .withMessage(
      `enteredInErrorReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX} characters.`
    ),
];

const addPrescriptionAmendmentValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: [
        'version',
        'amendmentType',
        'reason',
        'clarificationText',
        'relatedPrescriptionId',
        'isPatientFacing',
        'patientFacingText',
      ],
      serverControlledFields: serverFieldsExcluding(
        ['version'],
        [
          'amendmentId',
          'authoredBy',
          'authoredAt',
          'originalSigningVersion',
          'medicines',
          'dose',
          'route',
          'frequency',
          'duration',
          'quantity',
        ]
      ),
      context: 'addPrescriptionAmendment request body',
    })
  ),
  validateVersionField('version'),
  body('amendmentType')
    .exists({ values: 'undefined' })
    .withMessage('amendmentType is required.')
    .bail()
    .custom((value) => typeof value === 'string' && AMENDMENT_TYPES.includes(value))
    .withMessage(`amendmentType must be one of: ${AMENDMENT_TYPES.join(', ')}.`),
  body('reason')
    .exists({ values: 'undefined' })
    .withMessage('reason is required.')
    .bail()
    .custom((value) => isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.AMENDMENT_REASON_MAX }))
    .withMessage(`reason must be a non-empty string up to ${PRESCRIPTION_LIMITS.AMENDMENT_REASON_MAX} characters.`),
  body('clarificationText')
    .exists({ values: 'undefined' })
    .withMessage('clarificationText is required.')
    .bail()
    .custom((value) => isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.AMENDMENT_CLARIFICATION_MAX }))
    .withMessage(
      `clarificationText must be a non-empty string up to ${PRESCRIPTION_LIMITS.AMENDMENT_CLARIFICATION_MAX} characters.`
    ),
  body('relatedPrescriptionId')
    .optional()
    .custom((value) => isValidObjectId(value))
    .withMessage('relatedPrescriptionId must be a valid MongoDB ObjectId.'),
  body('isPatientFacing')
    .optional()
    .custom((value) => isRealBoolean(value))
    .withMessage('isPatientFacing must be a boolean.'),
  body('patientFacingText')
    .optional()
    .custom((value) => isBoundedString(value, { min: 0, max: PRESCRIPTION_LIMITS.AMENDMENT_CLARIFICATION_MAX, allowEmpty: true }))
    .withMessage(
      `patientFacingText must be a string up to ${PRESCRIPTION_LIMITS.AMENDMENT_CLARIFICATION_MAX} characters.`
    ),
  body().custom((_, { req }) => {
    if (req.body?.amendmentType === 'replacement_reference' && !req.body?.relatedPrescriptionId) {
      throw new Error('relatedPrescriptionId is required when amendmentType is replacement_reference.');
    }
    return true;
  }),
];

const releasePrescriptionValidator = [
  ...prescriptionIdentifierValidator,
  body().custom(
    createBodyAllowlistValidator({
      allowedFields: ['version', 'releaseReason'],
      serverControlledFields: serverFieldsExcluding(
        ['version'],
        [
          'releaseId',
          'releaseVersion',
          'releasedBy',
          'releasedAt',
          'sourceSigningVersion',
          'sourceAmendmentVersion',
          'patientFacingSnapshot',
        ]
      ),
      context: 'releasePrescription request body',
    })
  ),
  validateVersionField('version'),
  body('releaseReason')
    .exists({ values: 'undefined' })
    .withMessage('releaseReason is required.')
    .bail()
    .custom((value) => isBoundedString(value, { min: 1, max: PRESCRIPTION_LIMITS.RELEASE_REASON_MAX }))
    .withMessage(`releaseReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.RELEASE_REASON_MAX} characters.`),
];

// ─── Query Validators (Search, Pagination, Audit & Future PDF) ─────────────────

const sharedDateRangeQueryValidators = [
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
];

const listPrescriptionsQueryValidator = [
  query().custom(
    createQueryAllowlistValidator([
      'page',
      'limit',
      'search',
      'status',
      'patientId',
      'dentistId',
      'appointmentId',
      'treatmentId',
      'treatmentSessionId',
      'fromDate',
      'toDate',
      'released',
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
  query('status')
    .optional()
    .custom((value) => typeof value === 'string' && PRESCRIPTION_STATUSES.includes(value))
    .withMessage(`status must be one of: ${PRESCRIPTION_STATUSES.join(', ')}.`),
  query('patientId').optional().custom(isValidObjectId).withMessage('patientId filter must be a valid MongoDB ObjectId.'),
  query('dentistId').optional().custom(isValidObjectId).withMessage('dentistId filter must be a valid MongoDB ObjectId.'),
  query('appointmentId')
    .optional()
    .custom(isValidObjectId)
    .withMessage('appointmentId filter must be a valid MongoDB ObjectId.'),
  query('treatmentId')
    .optional()
    .custom(isValidObjectId)
    .withMessage('treatmentId filter must be a valid MongoDB ObjectId.'),
  query('treatmentSessionId')
    .optional()
    .custom(isValidObjectId)
    .withMessage('treatmentSessionId filter must be a valid MongoDB ObjectId.'),
  ...sharedDateRangeQueryValidators,
  query('released')
    .optional()
    .custom((value) => parseStrictBooleanParam(value) !== null)
    .withMessage('released filter must be true or false.'),
  query('sortBy')
    .optional()
    .custom((value) => typeof value === 'string' && ALLOWED_SORT_FIELDS.PRESCRIPTION.includes(value))
    .withMessage(`sortBy must be one of: ${ALLOWED_SORT_FIELDS.PRESCRIPTION.join(', ')}.`),
  query('sortOrder')
    .optional()
    .custom((value) => typeof value === 'string' && SORT_ORDERS.includes(value))
    .withMessage('sortOrder must be asc or desc.'),
];

const prescriptionAuditQueryValidator = [
  query().custom((val, { req }) => {
    rejectDangerousQueryKeys(req);
    return createQueryAllowlistValidator([
      'page',
      'limit',
      'action',
      'entityType',
      'fromDate',
      'toDate',
      'sortOrder',
    ])(val, { req });
  }),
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
  query('entityType')
    .optional()
    .custom((value) => typeof value === 'string' && AUDIT_ENTITY_TYPES.includes(value))
    .withMessage(`entityType must be one of: ${AUDIT_ENTITY_TYPES.join(', ')}.`),
  ...sharedDateRangeQueryValidators,
  query('sortOrder')
    .optional()
    .custom((value) => typeof value === 'string' && SORT_ORDERS.includes(value))
    .withMessage('sortOrder must be asc or desc.'),
];

const prescriptionPdfQueryValidator = [
  query().custom((val, { req }) => {
    rejectDangerousQueryKeys(req);
    return createQueryAllowlistValidator(['releaseVersion', 'disposition'])(val, { req });
  }),
  query('releaseVersion')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1 }) !== null)
    .withMessage('releaseVersion must be a positive integer.'),
  query('disposition')
    .optional()
    .custom((value) => typeof value === 'string' && PDF_DISPOSITIONS.includes(value))
    .withMessage(`disposition must be one of: ${PDF_DISPOSITIONS.join(', ')}.`),
];

const prescriptionStatsQueryValidator = [
  query().custom(createQueryAllowlistValidator(['fromDate', 'toDate'])),
  ...sharedDateRangeQueryValidators,
];

const myPrescriptionsQueryValidator = [
  query().custom(
    createQueryAllowlistValidator(['page', 'limit', 'status', 'fromDate', 'toDate', 'sortBy', 'sortOrder'])
  ),
  query('page')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1 }) !== null)
    .withMessage('page must be a positive integer.'),
  query('limit')
    .optional()
    .custom((value) => parseStrictPositiveIntParam(value, { min: 1, max: PAGINATION_LIMITS.MAX_LIMIT }) !== null)
    .withMessage(`limit must be an integer between 1 and ${PAGINATION_LIMITS.MAX_LIMIT}.`),
  query('status')
    .optional()
    .custom((value) => typeof value === 'string' && PRESCRIPTION_STATUSES.includes(value))
    .withMessage(`status must be one of: ${PRESCRIPTION_STATUSES.join(', ')}.`),
  ...sharedDateRangeQueryValidators,
  query('sortBy')
    .optional()
    .custom((value) => typeof value === 'string' && ALLOWED_SORT_FIELDS.PRESCRIPTION.includes(value))
    .withMessage(`sortBy must be one of: ${ALLOWED_SORT_FIELDS.PRESCRIPTION.join(', ')}.`),
  query('sortOrder')
    .optional()
    .custom((value) => typeof value === 'string' && SORT_ORDERS.includes(value))
    .withMessage('sortOrder must be asc or desc.'),
];

const prescriptionDetailQueryValidator = [
  ...prescriptionIdentifierValidator,
  query().custom(createQueryAllowlistValidator(['includePrivateNotes'])),
  query('includePrivateNotes')
    .optional()
    .custom((value) => parseStrictBooleanParam(value) !== null)
    .withMessage('includePrivateNotes must be true or false.'),
];

module.exports = {
  prescriptionIdentifierValidator,
  patientIdentifierValidator,
  dentistIdentifierValidator,
  prescriptionMedicineIdentifierValidator,
  createPrescriptionValidator,
  updatePrescriptionValidator,
  addPrescriptionMedicineValidator,
  updatePrescriptionMedicineValidator,
  removePrescriptionMedicineValidator,
  updateAllergyReviewValidator,
  signPrescriptionValidator,
  signReplacementPrescriptionValidator,
  cancelPrescriptionValidator,
  createReplacementPrescriptionValidator,
  invalidatePrescriptionValidator,
  addPrescriptionAmendmentValidator,
  releasePrescriptionValidator,
  listPrescriptionsQueryValidator,
  myPrescriptionsQueryValidator,
  prescriptionStatsQueryValidator,
  prescriptionDetailQueryValidator,
  prescriptionAuditQueryValidator,
  prescriptionPdfQueryValidator,
  validateEmbeddedMedicineItem,
};
