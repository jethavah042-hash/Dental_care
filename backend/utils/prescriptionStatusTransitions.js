const { PRESCRIPTION_STATUSES, TERMINAL_PRESCRIPTION_STATUSES } = require('./prescriptionConstants');

/**
 * Structural status transition map mirroring Prescription.js `ALLOWED_STATUS_TRANSITIONS`.
 * These helpers perform status-level checks only; actor authorization, patient/dentist
 * ownership, expected version, and clinical readiness belong to future services.
 */
const PRESCRIPTION_STATUS_TRANSITIONS = Object.freeze({
  draft: Object.freeze(['signed', 'cancelled']),
  signed: Object.freeze(['superseded', 'entered_in_error']),
  cancelled: Object.freeze([]),
  superseded: Object.freeze([]),
  entered_in_error: Object.freeze([]),
});

const TERMINAL_STATUS_SET = new Set(TERMINAL_PRESCRIPTION_STATUSES);

const PRESCRIPTION_REASON_REQUIRED_FOR = Object.freeze({
  cancelled: true,
  superseded: true,
  entered_in_error: true,
});

const DEDICATED_TRANSITION_OPERATIONS = Object.freeze({
  signed: 'signPrescription',
  cancelled: 'cancelPrescription',
  superseded: 'createReplacementPrescription',
  entered_in_error: 'invalidatePrescription',
});

function isValidPrescriptionStatus(status) {
  return typeof status === 'string' && PRESCRIPTION_STATUSES.includes(status);
}

function getAllowedPrescriptionTransitions(fromStatus) {
  if (!isValidPrescriptionStatus(fromStatus)) return [];
  return [...(PRESCRIPTION_STATUS_TRANSITIONS[fromStatus] || [])];
}

function isTerminalPrescriptionStatus(status) {
  return typeof status === 'string' && TERMINAL_STATUS_SET.has(status);
}

function isEditablePrescriptionStatus(status) {
  return status === 'draft';
}

function isSignedPrescriptionStatus(status) {
  return status === 'signed';
}

function requiresPrescriptionTransitionReason(toStatus) {
  return Boolean(typeof toStatus === 'string' && PRESCRIPTION_REASON_REQUIRED_FOR[toStatus]);
}

function canTransitionPrescription(fromStatus, toStatus) {
  if (!isValidPrescriptionStatus(fromStatus)) {
    return {
      allowed: false,
      reasonRequired: false,
      dedicatedOperation: null,
      message: `Invalid current prescription status '${String(fromStatus)}'.`,
    };
  }
  if (!isValidPrescriptionStatus(toStatus)) {
    return {
      allowed: false,
      reasonRequired: false,
      dedicatedOperation: null,
      message: `Invalid target prescription status '${String(toStatus)}'.`,
    };
  }

  const allowedNext = PRESCRIPTION_STATUS_TRANSITIONS[fromStatus] || [];
  const allowed = allowedNext.includes(toStatus);
  const reasonRequired = requiresPrescriptionTransitionReason(toStatus);
  const dedicatedOperation = allowed ? DEDICATED_TRANSITION_OPERATIONS[toStatus] || null : null;

  return {
    allowed,
    reasonRequired,
    dedicatedOperation,
    message: allowed
      ? null
      : `Invalid prescription status transition from '${fromStatus}' to '${toStatus}'. Allowed: ${allowedNext.join(', ') || 'none'}.`,
  };
}

/**
 * Blocks generic/arbitrary status updates that attempt to bypass dedicated signing,
 * cancellation, replacement, or invalidation workflows.
 */
function canApplyGenericStatusUpdate() {
  return {
    allowed: false,
    message: 'Prescription status cannot be changed via generic updates; use dedicated sign, cancel, supersede, or invalidate operations.',
  };
}

function canSignPrescription(status) {
  const allowed = status === 'draft';
  return {
    allowed,
    requiresClinicalVerification: true,
    message: allowed ? null : `Only draft prescriptions can be signed (current status: '${String(status)}').`,
  };
}

function canCancelPrescription(status) {
  const allowed = status === 'draft';
  return {
    allowed,
    reasonRequired: true,
    message: allowed
      ? null
      : `Only draft prescriptions can be cancelled via cancellation workflow (current status: '${String(status)}').`,
  };
}

function canSupersedePrescription(status) {
  const allowed = status === 'signed';
  return {
    allowed,
    reasonRequired: true,
    requiresReplacementLink: true,
    message: allowed
      ? null
      : `Only signed prescriptions can be superseded by a replacement prescription (current status: '${String(status)}').`,
  };
}

function canInvalidatePrescription(status) {
  const allowed = status === 'signed';
  return {
    allowed,
    reasonRequired: true,
    message: allowed
      ? null
      : `Only signed prescriptions can be marked entered_in_error (current status: '${String(status)}').`,
  };
}

function canAmendPrescription(status) {
  const allowed = status === 'signed';
  return {
    allowed,
    reasonRequired: true,
    message: allowed
      ? null
      : `Only signed prescriptions can receive append-only amendments (current status: '${String(status)}').`,
  };
}

/**
 * Patient release is a dedicated operation on signed prescriptions — never a prescription status.
 */
function canReleasePrescription(status) {
  const allowed = status === 'signed';
  return {
    allowed,
    reasonRequired: true,
    isSeparateOperationNotStatus: true,
    message: allowed
      ? null
      : `Only signed prescriptions can be released to a patient (current status: '${String(status)}').`,
  };
}

module.exports = {
  PRESCRIPTION_STATUS_TRANSITIONS,
  PRESCRIPTION_REASON_REQUIRED_FOR,
  DEDICATED_TRANSITION_OPERATIONS,
  isValidPrescriptionStatus,
  getAllowedPrescriptionTransitions,
  isTerminalPrescriptionStatus,
  isEditablePrescriptionStatus,
  isSignedPrescriptionStatus,
  requiresPrescriptionTransitionReason,
  canTransitionPrescription,
  canApplyGenericStatusUpdate,
  canSignPrescription,
  canCancelPrescription,
  canSupersedePrescription,
  canInvalidatePrescription,
  canAmendPrescription,
  canReleasePrescription,
};
