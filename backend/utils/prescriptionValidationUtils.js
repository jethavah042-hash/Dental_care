const mongoose = require('mongoose');
const {
  IDENTIFIER_PATTERNS,
  PRESCRIPTION_LIMITS,
  PAGINATION_LIMITS,
  SORT_ORDERS,
  PROHIBITED_PAYLOAD_KEYS,
} = require('./prescriptionConstants');
const { normalizeMedicineInstructionIdentity } = require('./prescriptionNormalization');

const PROHIBITED_KEY_SET = new Set(PROHIBITED_PAYLOAD_KEYS);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value instanceof Date || value instanceof RegExp || value instanceof mongoose.Types.ObjectId) return false;
  return true;
}

function isValidObjectId(value) {
  if (value instanceof mongoose.Types.ObjectId) return true;
  if (typeof value !== 'string') return false;
  return IDENTIFIER_PATTERNS.OBJECT_ID.test(value.trim());
}

function isMedicineCategoryBusinessId(value) {
  return typeof value === 'string' && IDENTIFIER_PATTERNS.MEDICINE_CATEGORY_ID.test(value.trim());
}

function isValidCategoryIdentifier(value) {
  return isValidObjectId(value) || isMedicineCategoryBusinessId(value);
}

function isMedicineBusinessId(value) {
  return typeof value === 'string' && IDENTIFIER_PATTERNS.MEDICINE_ID.test(value.trim());
}

function isValidMedicineIdentifier(value) {
  return isValidObjectId(value) || isMedicineBusinessId(value);
}

function isPrescriptionBusinessId(value) {
  return typeof value === 'string' && IDENTIFIER_PATTERNS.PRESCRIPTION_ID.test(value.trim());
}

function isValidPrescriptionIdentifier(value) {
  return isValidObjectId(value) || isPrescriptionBusinessId(value);
}

function isPositiveFiniteNumber(value, max = PRESCRIPTION_LIMITS.MAX_FINITE_NUMERIC) {
  return typeof value === 'number' && !Number.isNaN(value) && Number.isFinite(value) && value > 0 && value <= max;
}

function isNonNegativeSafeInteger(value, max = Number.MAX_SAFE_INTEGER) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function isPositiveSafeInteger(value, max = Number.MAX_SAFE_INTEGER) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
}

function isRealBoolean(value) {
  return typeof value === 'boolean';
}

function isValidSequenceOrder(value) {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= PRESCRIPTION_LIMITS.MIN_SEQUENCE_ORDER &&
    value <= PRESCRIPTION_LIMITS.MAX_SEQUENCE_ORDER
  );
}

function isValidExpectedVersion(value) {
  return isNonNegativeSafeInteger(value);
}

function isSafeString(value) {
  return typeof value === 'string' && !value.includes('\0');
}

function isBoundedString(value, { min = 0, max = 1000, allowEmpty = false } = {}) {
  if (!isSafeString(value)) return false;
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) return false;
  const effectiveMin = allowEmpty ? min : Math.max(1, min);
  return trimmed.length >= effectiveMin && trimmed.length <= max;
}

function isBoundedArray(value, { min = 0, max = 100 } = {}) {
  return Array.isArray(value) && value.length >= min && value.length <= max;
}

function parseStrictIsoDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!IDENTIFIER_PATTERNS.ISO_8601_DATE.test(trimmed)) return null;

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;

  // Reject nonexistent calendar dates like 2026-02-30 that JS Date rolls over
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (dateOnlyMatch) {
    const [, y, m, d] = dateOnlyMatch;
    const expectedMonth = Number(m) - 1;
    const expectedDay = Number(d);
    if (trimmed.length === 10) {
      if (parsed.getUTCFullYear() !== Number(y) || parsed.getUTCMonth() !== expectedMonth || parsed.getUTCDate() !== expectedDay) {
        return null;
      }
    } else if (!trimmed.includes('T')) {
      return null;
    }
  }

  return parsed;
}

function isValidIsoDateInput(value) {
  return parseStrictIsoDate(value) !== null;
}

function isValidDateOrder(startDate, endDate) {
  if (startDate === undefined || endDate === undefined) return true;
  const start = parseStrictIsoDate(startDate);
  const end = parseStrictIsoDate(endDate);
  if (!start || !end) return false;
  return end.getTime() >= start.getTime();
}

function hasDuplicateNormalizedValues(arr, normalizer = (v) => String(v).trim().toLowerCase()) {
  if (!Array.isArray(arr)) return false;
  const seen = new Set();
  for (const item of arr) {
    const key = normalizer(item);
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

function hasDuplicateObjectIds(arr) {
  if (!Array.isArray(arr)) return false;
  const seen = new Set();
  for (const item of arr) {
    if (!isValidObjectId(item)) return true;
    const hex = String(item).trim().toLowerCase();
    if (seen.has(hex)) return true;
    seen.add(hex);
  }
  return false;
}

function hasDuplicateMedicineInstructions(medicines) {
  if (!Array.isArray(medicines)) return false;
  const seen = new Set();
  for (const item of medicines) {
    if (!isPlainObject(item)) return false;
    const sig = normalizeMedicineInstructionIdentity(item);
    if (seen.has(sig)) return true;
    seen.add(sig);
  }
  return false;
}

function parseStrictPositiveIntParam(raw, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= min && raw <= max ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function parseStrictBooleanParam(raw) {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return null;
}

function validatePaginationParams(query = {}, { defaultLimit = PAGINATION_LIMITS.DEFAULT_PRESCRIPTION_LIMIT } = {}) {
  if (!isPlainObject(query)) {
    return { valid: false, message: 'Query parameters must be an object.' };
  }
  let page = PAGINATION_LIMITS.DEFAULT_PAGE;
  if (query.page !== undefined) {
    page = parseStrictPositiveIntParam(query.page, { min: 1 });
    if (page === null) {
      return { valid: false, message: 'page must be a positive integer.' };
    }
  }
  let limit = defaultLimit;
  if (query.limit !== undefined) {
    limit = parseStrictPositiveIntParam(query.limit, { min: 1, max: PAGINATION_LIMITS.MAX_LIMIT });
    if (limit === null) {
      return { valid: false, message: `limit must be an integer between 1 and ${PAGINATION_LIMITS.MAX_LIMIT}.` };
    }
  }
  return { valid: true, page, limit, skip: (page - 1) * limit };
}

function validateSortParams(
  query = {},
  allowedSortFields = [],
  { defaultSortBy = 'createdAt', defaultSortOrder = 'desc' } = {}
) {
  const sortBy = query.sortBy === undefined ? defaultSortBy : query.sortBy;
  const sortOrder = query.sortOrder === undefined ? defaultSortOrder : query.sortOrder;

  if (typeof sortBy !== 'string' || !allowedSortFields.includes(sortBy)) {
    return { valid: false, message: `sortBy must be one of: ${allowedSortFields.join(', ')}.` };
  }
  if (typeof sortOrder !== 'string' || !SORT_ORDERS.includes(sortOrder)) {
    return { valid: false, message: 'sortOrder must be asc or desc.' };
  }
  return { valid: true, sortBy, sortOrder };
}

function validateSafeSearchQuery(search, maxLen = PAGINATION_LIMITS.MAX_SEARCH_LENGTH) {
  if (search === undefined) return { valid: true, value: undefined };
  if (!isSafeString(search)) {
    return { valid: false, message: 'search must be a valid string without null bytes.' };
  }
  const trimmed = search.trim();
  if (trimmed.length > maxLen) {
    return { valid: false, message: `search cannot exceed ${maxLen} characters.` };
  }
  return { valid: true, value: trimmed };
}

/**
 * Recursively inspects plain objects/arrays without mutating them for NoSQL operators,
 * prototype pollution keys, null-byte keys/strings, unsafe dotted keys, and excessive depth.
 */
function findPayloadSecurityIssue(value, depth = 0) {
  if (depth > PRESCRIPTION_LIMITS.MAX_PAYLOAD_DEPTH) {
    return 'Excessive object nesting depth.';
  }
  if (typeof value === 'string') {
    if (value.includes('\0')) return 'Null byte detected in string value.';
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  if (value instanceof Date || value instanceof mongoose.Types.ObjectId) return null;

  if (Array.isArray(value)) {
    for (const item of value) {
      const err = findPayloadSecurityIssue(item, depth + 1);
      if (err) return err;
    }
    return null;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return 'Prohibited or unsafe object prototype detected.';
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (key.includes('\0') || key.startsWith('$') || PROHIBITED_KEY_SET.has(key) || key.includes('.')) {
      return `Prohibited or unsafe key '${key}' detected.`;
    }
    const err = findPayloadSecurityIssue(value[key], depth + 1);
    if (err) return err;
  }
  return null;
}

function findObjectAllowlistViolation(
  obj,
  { allowedFields = [], serverControlledFields = [], context = 'request payload' } = {}
) {
  if (!isPlainObject(obj)) {
    return `${context} must be a JSON object.`;
  }
  const secIssue = findPayloadSecurityIssue(obj);
  if (secIssue) return secIssue;

  const allowedSet = allowedFields instanceof Set ? allowedFields : new Set(allowedFields);
  const serverSet = serverControlledFields instanceof Set ? serverControlledFields : new Set(serverControlledFields);

  for (const key of Object.getOwnPropertyNames(obj)) {
    if (serverSet.has(key)) {
      return `${key} is server-controlled and cannot be supplied.`;
    }
    if (!allowedSet.has(key)) {
      return `Unsupported or unknown field '${key}' in ${context}.`;
    }
  }
  return null;
}

function rejectDangerousQueryKeys(req) {
  const secIssue = findPayloadSecurityIssue(req.query) || findPayloadSecurityIssue(req.params);
  if (secIssue) {
    throw new Error(secIssue);
  }
  const rawUrl = typeof req?.originalUrl === 'string' ? req.originalUrl : '';
  const qIdx = rawUrl.indexOf('?');
  if (qIdx !== -1) {
    const pairs = rawUrl.slice(qIdx + 1).split('&').filter(Boolean);
    for (const pair of pairs) {
      const eqIdx = pair.indexOf('=');
      const rawKey = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
      let decodedKey = rawKey;
      try {
        decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      } catch {
        throw new Error('Malformed query parameter encoding.');
      }
      const baseKey = decodedKey.split('[')[0];
      if (
        decodedKey.includes('\0') ||
        baseKey.startsWith('$') ||
        PROHIBITED_KEY_SET.has(baseKey) ||
        decodedKey.includes('.')
      ) {
        throw new Error(`Prohibited or unsafe key '${decodedKey}' detected.`);
      }
    }
  }
  return true;
}

function createBodyAllowlistValidator({
  allowedFields = [],
  serverControlledFields = [],
  requireAtLeastOne = false,
  requireAtLeastOneOf = null,
  context = 'request body',
} = {}) {
  const allowedSet = new Set(allowedFields);
  const serverSet = new Set(serverControlledFields);

  return (value, { req }) => {
    const body = req?.body;
    const violation = findObjectAllowlistViolation(body, {
      allowedFields: allowedSet,
      serverControlledFields: serverSet,
      context,
    });
    if (violation) {
      throw new Error(violation);
    }

    const keys = Object.keys(body);
    if (keys.length === 0) {
      throw new Error(`${context} cannot be empty.`);
    }

    if (requireAtLeastOne) {
      const checkKeys = Array.isArray(requireAtLeastOneOf) ? requireAtLeastOneOf : allowedFields;
      const hasAny = checkKeys.some((k) => Object.prototype.hasOwnProperty.call(body, k));
      if (!hasAny) {
        throw new Error(`At least one editable field is required in ${context}.`);
      }
    }
    return true;
  };
}

function createQueryAllowlistValidator(allowedQueryKeys = []) {
  const allowedSet = new Set(allowedQueryKeys);
  return (_, { req }) => {
    const query = req?.query || {};
    if (!isPlainObject(query)) {
      throw new Error('Query parameters must form a flat object.');
    }
    const secIssue = findPayloadSecurityIssue(query);
    if (secIssue) throw new Error(secIssue);

    for (const key of Object.getOwnPropertyNames(query)) {
      if (!allowedSet.has(key)) {
        throw new Error(`Unsupported query parameter '${key}'.`);
      }
      if (isPlainObject(query[key]) || Array.isArray(query[key])) {
        throw new Error(`Query parameter '${key}' must be a scalar value.`);
      }
    }
    return true;
  };
}

function formatValidationResult(errors) {
  if (!errors || typeof errors.formatWith !== 'function') return [];
  return errors
    .formatWith((err) => ({
      type: err.type || 'field',
      path: err.path || '',
      location: err.location || 'body',
      msg: err.msg,
    }))
    .array();
}

function hasForbiddenIdentityDelimiter(value) {
  return typeof value === 'string' && value.includes('|');
}

module.exports = {
  isPlainObject,
  isValidObjectId,
  isMedicineCategoryBusinessId,
  isValidCategoryIdentifier,
  isMedicineBusinessId,
  isValidMedicineIdentifier,
  isPrescriptionBusinessId,
  isValidPrescriptionIdentifier,
  isPositiveFiniteNumber,
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
  isRealBoolean,
  isValidSequenceOrder,
  isValidExpectedVersion,
  isSafeString,
  isBoundedString,
  isBoundedArray,
  parseStrictIsoDate,
  isValidIsoDateInput,
  isValidDateOrder,
  hasDuplicateNormalizedValues,
  hasDuplicateObjectIds,
  hasDuplicateMedicineInstructions,
  parseStrictPositiveIntParam,
  parseStrictBooleanParam,
  validatePaginationParams,
  validateSortParams,
  validateSafeSearchQuery,
  findPayloadSecurityIssue,
  findObjectAllowlistViolation,
  rejectDangerousQueryKeys,
  createBodyAllowlistValidator,
  createQueryAllowlistValidator,
  formatValidationResult,
  hasForbiddenIdentityDelimiter,
};
