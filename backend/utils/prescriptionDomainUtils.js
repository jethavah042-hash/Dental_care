const mongoose = require('mongoose');
const Treatment = require('../models/Treatment');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');
const { PRESCRIPTION_LIMITS } = require('./prescriptionConstants');
const {
  normalizeWhitespace,
  normalizeAdministrationRoute,
  normalizeFrequencyType,
  normalizeDurationUnit,
  normalizeQuantityUnit,
  normalizeFoodTiming,
} = require('./prescriptionNormalization');
const {
  isValidObjectId,
  isValidPrescriptionIdentifier,
  isBoundedString,
  isBoundedArray,
  isValidExpectedVersion,
  hasDuplicateObjectIds,
  parseStrictIsoDate,
} = require('./prescriptionValidationUtils');
const { httpError } = require('./prescriptionServiceHelpers');
const {
  INELIGIBLE_TREATMENT_STATUSES,
  redactAuditSnapshot,
} = require('./prescriptionAccessUtils');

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

const CREATE_PRESCRIPTION_ALLOWED_FIELDS = [
  'patientId',
  'appointmentId',
  'treatmentId',
  'treatmentSessionId',
  ...DRAFT_EDITABLE_CLINICAL_FIELDS,
  'medicines',
];

const SERVER_CONTROLLED_PRESCRIPTION_FIELDS = [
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

function buildPrescriptionFilterByIdentifier(identifier) {
  if (!isValidPrescriptionIdentifier(identifier)) {
    throw httpError('Invalid prescription identifier. Expected ObjectId or DENT-RX-XXXXXX.', 400);
  }
  const trimmed = String(identifier).trim();
  if (isValidObjectId(trimmed)) {
    return { _id: new mongoose.Types.ObjectId(trimmed) };
  }
  return { prescriptionId: trimmed.toUpperCase() };
}

function assertExpectedVersionMatch(prescription, expectedVersion) {
  if (!isValidExpectedVersion(expectedVersion)) {
    throw httpError('A valid non-negative integer version is required.', 400);
  }
  if (Number(expectedVersion) !== prescription.version) {
    throw httpError('Prescription has changed since it was loaded. Refresh and retry.', 409);
  }
}

function validateClinicalHeaderInputs(payload) {
  const bounds = [
    ['prescriptionTitle', PRESCRIPTION_LIMITS.PRESCRIPTION_TITLE_MAX],
    ['chiefComplaint', PRESCRIPTION_LIMITS.CHIEF_COMPLAINT_MAX],
    ['diagnosisSummary', PRESCRIPTION_LIMITS.DIAGNOSIS_SUMMARY_MAX],
    ['patientInstructions', PRESCRIPTION_LIMITS.PATIENT_INSTRUCTIONS_MAX],
    ['dietaryInstructions', PRESCRIPTION_LIMITS.DIETARY_INSTRUCTIONS_MAX],
    ['precautionInstructions', PRESCRIPTION_LIMITS.PRECAUTION_INSTRUCTIONS_MAX],
    ['followUpInstructions', PRESCRIPTION_LIMITS.FOLLOW_UP_INSTRUCTIONS_MAX],
    ['privateClinicalNotes', PRESCRIPTION_LIMITS.PRIVATE_CLINICAL_NOTES_MAX],
  ];
  for (const [field, maxLen] of bounds) {
    if (
      payload[field] !== undefined &&
      !isBoundedString(payload[field], { min: 0, max: maxLen, allowEmpty: true })
    ) {
      throw httpError(`${field} must be a string up to ${maxLen} characters.`, 400);
    }
  }

  if (payload.diagnosisIds !== undefined) {
    if (!isBoundedArray(payload.diagnosisIds, { min: 0, max: PRESCRIPTION_LIMITS.MAX_DIAGNOSIS_IDS })) {
      throw httpError(
        `diagnosisIds must be an array of at most ${PRESCRIPTION_LIMITS.MAX_DIAGNOSIS_IDS} identifiers.`,
        400
      );
    }
    if (hasDuplicateObjectIds(payload.diagnosisIds)) {
      throw httpError('diagnosisIds must contain unique valid MongoDB ObjectIds.', 400);
    }
  }

  if (payload.followUpDate !== undefined && !parseStrictIsoDate(payload.followUpDate)) {
    throw httpError('followUpDate must be a valid ISO 8601 date.', 400);
  }
}

function applyClinicalHeaderFields(target, payload) {
  const textFields = [
    'prescriptionTitle',
    'chiefComplaint',
    'diagnosisSummary',
    'patientInstructions',
    'dietaryInstructions',
    'precautionInstructions',
    'followUpInstructions',
    'privateClinicalNotes',
  ];
  for (const field of textFields) {
    if (payload[field] !== undefined) {
      const cleaned = normalizeWhitespace(payload[field]);
      target[field] = cleaned || undefined;
    }
  }
  if (payload.diagnosisIds !== undefined) {
    target.diagnosisIds = payload.diagnosisIds.map((id) => new mongoose.Types.ObjectId(String(id)));
  }
  if (payload.followUpDate !== undefined) {
    target.followUpDate = parseStrictIsoDate(payload.followUpDate);
  }
}

function buildNormalizedMedicineItem(itemPayload, verifiedSnapshot, existingId = null) {
  const route = normalizeAdministrationRoute(itemPayload.route);
  const freqType = normalizeFrequencyType(itemPayload.frequency.type);

  const built = {
    _id: existingId || new mongoose.Types.ObjectId(),
    medicineId: new mongoose.Types.ObjectId(String(itemPayload.medicineId)),
    medicineSnapshot: verifiedSnapshot,
    dose: {
      ...(itemPayload.dose.amount !== undefined ? { amount: itemPayload.dose.amount } : {}),
      ...(itemPayload.dose.unit !== undefined
        ? { unit: normalizeWhitespace(itemPayload.dose.unit) }
        : {}),
      ...(itemPayload.dose.instructions !== undefined
        ? { instructions: normalizeWhitespace(itemPayload.dose.instructions) }
        : {}),
    },
    route,
    ...(route === 'other' || itemPayload.routeInstructions !== undefined
      ? { routeInstructions: itemPayload.routeInstructions ? normalizeWhitespace(itemPayload.routeInstructions) : undefined }
      : {}),
    frequency: {
      type: freqType,
      ...(itemPayload.frequency.timesPerDay !== undefined
        ? { timesPerDay: itemPayload.frequency.timesPerDay }
        : {}),
      ...(itemPayload.frequency.intervalHours !== undefined
        ? { intervalHours: itemPayload.frequency.intervalHours }
        : {}),
      ...(itemPayload.frequency.instructions !== undefined
        ? { instructions: normalizeWhitespace(itemPayload.frequency.instructions) }
        : {}),
    },
  };

  if (itemPayload.duration !== undefined) {
    built.duration = {
      unit: normalizeDurationUnit(itemPayload.duration.unit),
      ...(itemPayload.duration.value !== undefined ? { value: itemPayload.duration.value } : {}),
      ...(itemPayload.duration.instructions !== undefined
        ? { instructions: normalizeWhitespace(itemPayload.duration.instructions) }
        : {}),
    };
  }
  if (itemPayload.quantity !== undefined) {
    built.quantity = itemPayload.quantity;
    built.quantityUnit = normalizeQuantityUnit(itemPayload.quantityUnit);
  }
  if (itemPayload.foodTiming !== undefined) {
    built.foodTiming = normalizeFoodTiming(itemPayload.foodTiming);
  }
  if (itemPayload.foodTimingInstructions !== undefined) {
    built.foodTimingInstructions = normalizeWhitespace(itemPayload.foodTimingInstructions);
  }
  if (itemPayload.startDate !== undefined) {
    built.startDate = parseStrictIsoDate(itemPayload.startDate);
  }
  if (itemPayload.endDate !== undefined) {
    built.endDate = parseStrictIsoDate(itemPayload.endDate);
  }
  if (itemPayload.specialInstructions !== undefined) {
    built.specialInstructions = normalizeWhitespace(itemPayload.specialInstructions);
  }
  if (itemPayload.precautions !== undefined) {
    built.precautions = normalizeWhitespace(itemPayload.precautions);
  }
  if (itemPayload.asNeededInstructions !== undefined) {
    built.asNeededInstructions = normalizeWhitespace(itemPayload.asNeededInstructions);
  }
  if (itemPayload.maximumUseInstructions !== undefined) {
    built.maximumUseInstructions = normalizeWhitespace(itemPayload.maximumUseInstructions);
  }
  if (itemPayload.sequenceOrder !== undefined) {
    built.sequenceOrder = itemPayload.sequenceOrder;
  }

  return built;
}

async function recordPrescriptionAudit(
  {
    entityType = 'Prescription',
    entityId,
    prescriptionId,
    patientId,
    action,
    actor,
    changedFields = [],
    previousValues,
    newValues,
    reason,
  },
  session
) {
  const doc = {
    entityType,
    entityId,
    prescriptionId,
    patientId,
    action,
    performedBy: actor._id,
    performedByRole: actor.role,
    performedAt: new Date(),
    changedFields: Array.isArray(changedFields) ? changedFields.slice(0, 100) : [],
  };
  if (previousValues !== undefined) doc.previousValues = redactAuditSnapshot(previousValues);
  if (newValues !== undefined) doc.newValues = redactAuditSnapshot(newValues);
  if (reason) doc.reason = String(reason).trim().slice(0, 1000);

  const created = await PrescriptionAuditLog.create([doc], session ? { session } : {});
  return created[0];
}

/**
 * Authorizes a dentist for post-signing clinical lifecycle operations
 * (authoring dentist OR current responsible dentist of an active linked Treatment).
 */
async function authorizeSignedLifecycleDentist(prescription, verifiedActor, session) {
  if (verifiedActor.role !== 'dentist' || !verifiedActor.dentist) {
    throw httpError('Only an authorized dentist can perform prescription lifecycle actions.', 403);
  }
  if (String(prescription.dentistId) === String(verifiedActor.dentist._id)) {
    return true;
  }
  if (prescription.treatmentId) {
    const trt = await Treatment.findOneAndUpdate(
      {
        _id: prescription.treatmentId,
        dentistId: verifiedActor.dentist._id,
        status: { $nin: Array.from(INELIGIBLE_TREATMENT_STATUSES) },
      },
      { $inc: { prescriptionGuardVersion: 1 } },
      { returnDocument: 'after', ...(session ? { session } : {}) }
    ).select('dentistId status');
    if (trt) {
      return true;
    }
  }
  throw httpError(
    'Access denied: only the prescribing dentist or active responsible treatment dentist may perform this operation.',
    403
  );
}

module.exports = {
  DRAFT_EDITABLE_CLINICAL_FIELDS,
  CREATE_PRESCRIPTION_ALLOWED_FIELDS,
  SERVER_CONTROLLED_PRESCRIPTION_FIELDS,
  buildPrescriptionFilterByIdentifier,
  assertExpectedVersionMatch,
  validateClinicalHeaderInputs,
  applyClinicalHeaderFields,
  buildNormalizedMedicineItem,
  recordPrescriptionAudit,
  authorizeSignedLifecycleDentist,
};
