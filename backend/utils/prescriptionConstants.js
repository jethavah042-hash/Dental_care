const Medicine = require('../models/Medicine');
const Prescription = require('../models/Prescription');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');

function deepFreeze(value) {
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  if (value instanceof RegExp || value instanceof Set || value instanceof Map) {
    return Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

/**
 * Authoritative enum constants cloned and deeply frozen directly from Step 8.1 Mongoose models.
 */
const PRESCRIPTION_STATUSES = deepFreeze([...Prescription.PRESCRIPTION_STATUSES]);
const DOSAGE_FORMS = deepFreeze([...Medicine.DOSAGE_FORMS]);
const SUPPORTED_ROUTES = deepFreeze([...Medicine.SUPPORTED_ROUTES]);
const FREQUENCY_TYPES = deepFreeze([...Prescription.FREQUENCY_TYPES]);
const DURATION_UNITS = deepFreeze([...Prescription.DURATION_UNITS]);
const QUANTITY_UNITS = deepFreeze([...Prescription.QUANTITY_UNITS]);
const FOOD_TIMING_VALUES = deepFreeze([...Prescription.FOOD_TIMINGS]);
const ALLERGY_REVIEW_STATUSES = deepFreeze([...Prescription.ALLERGY_REVIEW_STATUSES]);
const AMENDMENT_TYPES = deepFreeze([...Prescription.AMENDMENT_TYPES]);
const AUDIT_ENTITY_TYPES = deepFreeze([...PrescriptionAuditLog.AUDIT_ENTITY_TYPES]);
const AUDIT_ACTIONS = deepFreeze([...PrescriptionAuditLog.AUDIT_ACTIONS]);
const ACTOR_ROLES = deepFreeze([...PrescriptionAuditLog.ACTOR_ROLES]);

const TERMINAL_PRESCRIPTION_STATUSES = deepFreeze(['cancelled', 'superseded', 'entered_in_error']);
const PDF_DISPOSITIONS = deepFreeze(['inline', 'attachment']);
const SORT_ORDERS = deepFreeze(['asc', 'desc']);

/**
 * Regex patterns for MongoDB ObjectIds and clinic business identifiers.
 * `\d{6,}` preserves >6 digit sequential IDs generated after 999,999 records without truncation.
 */
const IDENTIFIER_PATTERNS = deepFreeze({
  OBJECT_ID: /^[a-f\d]{24}$/i,
  MEDICINE_CATEGORY_ID: /^MED-CAT-\d{6,}$/i,
  MEDICINE_ID: /^MED-\d{6,}$/i,
  PRESCRIPTION_ID: /^DENT-RX-\d{6,}$/i,
  ISO_8601_DATE: /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/,
});

/**
 * Structural schema limits derived directly from Step 8.1 Mongoose schemas.
 * IMPORTANT: Technical upper bounds exist solely for schema integrity and abuse prevention;
 * they do NOT represent clinical dosage limits or recommended treatment durations.
 */
const PRESCRIPTION_LIMITS = deepFreeze({
  MAX_PRESCRIPTION_MEDICINES: 50,
  MAX_COMPOSITION_INGREDIENTS: 20,
  MIN_SUPPORTED_ROUTES: 1,
  MAX_SUPPORTED_ROUTES: SUPPORTED_ROUTES.length,
  MAX_DIAGNOSIS_IDS: 30,
  MAX_AMENDMENTS: 100,
  MAX_RELEASE_SNAPSHOTS: 100,
  MAX_AUDIT_CHANGED_FIELDS: 100,
  MIN_SEQUENCE_ORDER: 1,
  MAX_SEQUENCE_ORDER: 1000,
  MAX_TIMES_PER_DAY: 48,
  MAX_INTERVAL_HOURS: 720,
  MAX_DURATION_VALUE: 36500,
  MAX_FINITE_NUMERIC: 1000000,
  MAX_PAYLOAD_DEPTH: 20,

  CATEGORY_NAME_MIN: 2,
  CATEGORY_NAME_MAX: 100,
  CATEGORY_DESCRIPTION_MAX: 1000,
  DEACTIVATION_REASON_MAX: 500,

  MEDICINE_NAME_MIN: 2,
  MEDICINE_NAME_MAX: 200,
  GENERIC_NAME_MAX: 200,
  BRAND_NAME_MAX: 200,
  MANUFACTURER_MAX: 200,
  MEDICINE_DESCRIPTION_MAX: 2000,
  CUSTOM_DOSAGE_FORM_DESC_MAX: 200,
  STRENGTH_MIN: 1,
  STRENGTH_MAX: 120,
  INGREDIENT_NAME_MIN: 1,
  INGREDIENT_NAME_MAX: 150,
  INGREDIENT_STRENGTH_MIN: 1,
  INGREDIENT_STRENGTH_MAX: 100,
  OTHER_ROUTE_DESC_MAX: 200,
  MEDICINE_REFERENCE_NOTES_MAX: 2000,
  STORAGE_INSTRUCTIONS_MAX: 500,
  REFERENCE_SOURCE_MAX: 300,

  PRESCRIPTION_TITLE_MAX: 150,
  CHIEF_COMPLAINT_MAX: 2000,
  DIAGNOSIS_SUMMARY_MAX: 2000,
  PATIENT_INSTRUCTIONS_MAX: 5000,
  DIETARY_INSTRUCTIONS_MAX: 2000,
  PRECAUTION_INSTRUCTIONS_MAX: 2000,
  FOLLOW_UP_INSTRUCTIONS_MAX: 2000,
  PRIVATE_CLINICAL_NOTES_MAX: 10000,
  ALLERGY_NOTES_MAX: 2000,

  DOSE_UNIT_MAX: 50,
  DOSE_INSTRUCTIONS_MAX: 500,
  ROUTE_INSTRUCTIONS_MAX: 500,
  FREQUENCY_INSTRUCTIONS_MAX: 500,
  DURATION_INSTRUCTIONS_MAX: 500,
  FOOD_TIMING_INSTRUCTIONS_MAX: 500,
  MEDICINE_ITEM_SPECIAL_INSTR_MAX: 1000,
  MEDICINE_ITEM_PRECAUTIONS_MAX: 1000,
  PRN_INSTRUCTIONS_MAX: 1000,
  MAX_USE_INSTRUCTIONS_MAX: 500,

  TRANSITION_REASON_MAX: 500,
  RELEASE_REASON_MAX: 500,
  AMENDMENT_REASON_MAX: 1000,
  AMENDMENT_CLARIFICATION_MAX: 5000,
});

const PAGINATION_LIMITS = deepFreeze({
  DEFAULT_PAGE: 1,
  DEFAULT_CATALOGUE_LIMIT: 10,
  DEFAULT_PRESCRIPTION_LIMIT: 20,
  MAX_LIMIT: 100,
  MAX_SEARCH_LENGTH: 100,
});

const ALLOWED_SORT_FIELDS = deepFreeze({
  MEDICINE_CATEGORY: ['categoryName', 'displayOrder', 'createdAt', 'updatedAt', 'categoryId'],
  MEDICINE: ['medicineName', 'genericName', 'dosageForm', 'medicineId', 'createdAt', 'updatedAt'],
  PRESCRIPTION: ['prescriptionDate', 'createdAt', 'updatedAt', 'prescriptionId', 'status'],
  AUDIT_LOG: ['performedAt', 'createdAt'],
});

const PROHIBITED_PAYLOAD_KEYS = deepFreeze(['__proto__', 'constructor', 'prototype']);

module.exports = {
  PRESCRIPTION_STATUSES,
  TERMINAL_PRESCRIPTION_STATUSES,
  DOSAGE_FORMS,
  SUPPORTED_ROUTES,
  FREQUENCY_TYPES,
  DURATION_UNITS,
  QUANTITY_UNITS,
  FOOD_TIMINGS: FOOD_TIMING_VALUES,
  FOOD_TIMING_VALUES,
  ALLERGY_REVIEW_STATUSES,
  AMENDMENT_TYPES,
  AUDIT_ENTITY_TYPES,
  AUDIT_ACTIONS,
  ACTOR_ROLES,
  PDF_DISPOSITIONS,
  SORT_ORDERS,
  IDENTIFIER_PATTERNS,
  PRESCRIPTION_LIMITS,
  PAGINATION_LIMITS,
  ALLOWED_SORT_FIELDS,
  PROHIBITED_PAYLOAD_KEYS,
};
