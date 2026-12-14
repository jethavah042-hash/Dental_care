/**
 * Pure, deterministic normalization helpers for Prescription Management.
 *
 * Clinical preservation rules:
 * - Never converts or equates clinical units (e.g., mg vs g, ml vs l, mcg vs ug).
 * - Never alters or simplifies strength expressions into unitless values.
 * - Never strips meaningful punctuation or brand/manufacturer distinctions.
 * - Never merges distinct formulations or distinct prescribed medication schedules.
 *
 * Catalogue Identity Limitation (from Step 8.1 Medicine.js inspection):
 * - Existing persisted Medicine.catalogueIdentityKey concatenates normalized
 *   name/brand/manufacturer/formIdentity/strength using '|'.
 * - While preserved in buildModelCatalogueIdentityKey() for schema compatibility,
 *   validator/service comparison helpers use collision-proof JSON array encoding
 *   via normalizeCatalogueIdentity() so literal '|' inside text cannot collide.
 */

function normalizeWhitespace(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ');
}

function normalizeDisplayText(value) {
  return normalizeWhitespace(value);
}

function normalizeComparisonText(value) {
  return normalizeWhitespace(value).toLowerCase();
}

function normalizeCategoryName(value) {
  return normalizeComparisonText(value);
}

function normalizeMedicineName(value) {
  return normalizeComparisonText(value);
}

function normalizeGenericName(value) {
  return normalizeComparisonText(value);
}

function normalizeBrandName(value) {
  return normalizeComparisonText(value);
}

function normalizeManufacturer(value) {
  return normalizeComparisonText(value);
}

/**
 * Preserves case and exact unit symbols while normalizing surrounding/internal spacing.
 */
function preserveStrengthDisplay(value) {
  return normalizeWhitespace(value);
}

/**
 * Lowercase spacing-normalized comparison key for strength.
 * Preserves unit symbols (e.g., '500 mg' stays distinct from '0.5 g' and '500 mcg').
 */
function normalizeStrength(value) {
  return normalizeComparisonText(value);
}

function normalizeEnumToken(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeDosageForm(value) {
  return normalizeEnumToken(value);
}

function normalizeAdministrationRoute(value) {
  return normalizeEnumToken(value);
}

function normalizeFrequencyType(value) {
  return normalizeEnumToken(value);
}

function normalizeDurationUnit(value) {
  return normalizeEnumToken(value);
}

function normalizeQuantityUnit(value) {
  return normalizeEnumToken(value);
}

function normalizeFoodTiming(value) {
  return normalizeEnumToken(value);
}

/**
 * Collision-proof serialized identity tuple matching Medicine catalogue formulation uniqueness.
 */
function normalizeCatalogueIdentity(fields = {}) {
  const dosageForm = normalizeDosageForm(fields.dosageForm);
  const customForm =
    dosageForm === 'other' ? normalizeComparisonText(fields.customDosageFormDescription || '') : '';

  return JSON.stringify([
    normalizeMedicineName(fields.medicineName),
    normalizeBrandName(fields.brandName || ''),
    normalizeManufacturer(fields.manufacturer || ''),
    dosageForm,
    customForm,
    normalizeStrength(fields.strength),
  ]);
}

/**
 * Mirrors Medicine.js schema `catalogueIdentityKey` formatting ('|'-delimited) for schema compatibility.
 * See header note on literal '|' separator limitation.
 */
function buildModelCatalogueIdentityKey(fields = {}) {
  const dosageForm = normalizeDosageForm(fields.dosageForm);
  const formIdentity =
    dosageForm === 'other'
      ? `other:${normalizeComparisonText(fields.customDosageFormDescription || '')}`
      : dosageForm;

  return [
    normalizeMedicineName(fields.medicineName),
    normalizeBrandName(fields.brandName || ''),
    normalizeManufacturer(fields.manufacturer || ''),
    formIdentity,
    normalizeStrength(fields.strength),
  ].join('|');
}

/**
 * Collision-proof comparison key matching Prescription.js `buildMedicineInstructionSignature`.
 * Allows the same medicineId when dose, route, frequency, duration, foodTiming, or instructions differ.
 */
function normalizeMedicineInstructionIdentity(item = {}) {
  return JSON.stringify({
    medicineId: item.medicineId != null ? String(item.medicineId).trim() : '',
    doseAmount: item.dose?.amount ?? null,
    doseUnit: normalizeComparisonText(item.dose?.unit),
    doseInstr: normalizeComparisonText(item.dose?.instructions),
    route: normalizeAdministrationRoute(item.route),
    routeInstr: normalizeComparisonText(item.routeInstructions),
    freqType: normalizeFrequencyType(item.frequency?.type),
    timesPerDay: item.frequency?.timesPerDay ?? null,
    intervalHours: item.frequency?.intervalHours ?? null,
    freqInstr: normalizeComparisonText(item.frequency?.instructions),
    durVal: item.duration?.value ?? null,
    durUnit: normalizeDurationUnit(item.duration?.unit),
    durInstr: normalizeComparisonText(item.duration?.instructions),
    foodTiming: normalizeFoodTiming(item.foodTiming),
    foodTimingInstr: normalizeComparisonText(item.foodTimingInstructions),
    specialInstr: normalizeComparisonText(item.specialInstructions),
    prnInstr: normalizeComparisonText(item.asNeededInstructions),
  });
}

module.exports = {
  normalizeWhitespace,
  normalizeDisplayText,
  normalizeComparisonText,
  normalizeCategoryName,
  normalizeMedicineName,
  normalizeGenericName,
  normalizeBrandName,
  normalizeManufacturer,
  preserveStrengthDisplay,
  normalizeStrength,
  normalizeDosageForm,
  normalizeAdministrationRoute,
  normalizeFrequencyType,
  normalizeDurationUnit,
  normalizeQuantityUnit,
  normalizeFoodTiming,
  normalizeCatalogueIdentity,
  buildModelCatalogueIdentityKey,
  normalizeMedicineInstructionIdentity,
};
