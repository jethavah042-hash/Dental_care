// Utility for validating allowed Treatment status transitions.
// The map defines for each current status the set of permissible next statuses.
// If a transition requires a reason (e.g., cancellation), the helper will
// indicate that a `reason` field must be supplied.

const STATUS_TRANSITIONS = {
  draft: ['planned', 'cancelled'],
  planned: ['in_progress', 'on_hold', 'cancelled'],
  in_progress: ['completed', 'on_hold', 'cancelled'],
  on_hold: ['in_progress', 'cancelled', 'discontinued'],
  completed: [], // terminal state – cannot transition further
  cancelled: [], // terminal state
  discontinued: [], // terminal state
};

// Statuses that *require* an explicit reason when moving into them.
const REASON_REQUIRED_FOR = {
  cancelled: true,
  discontinued: true,
  on_hold: true,
};

const PROCEDURE_TRANSITIONS = {
  planned: ['in_progress', 'deferred', 'cancelled'],
  in_progress: ['completed', 'deferred', 'cancelled'],
  deferred: ['planned', 'in_progress', 'cancelled'],
  completed: [],
  cancelled: [],
};

const PROCEDURE_REASON_REQUIRED_FOR = {
  deferred: true,
  cancelled: true,
};

const SESSION_STATUSES = [
  'draft',
  'in_progress',
  'completed',
  'cancelled',
  'entered_in_error',
];

// Status transitions permitted through updateSessionStatus.
// 'completed' is intentionally excluded because finalization must go through finalizeTreatmentSession.
const SESSION_STATUS_TRANSITIONS = {
  draft: ['in_progress', 'cancelled', 'entered_in_error'],
  in_progress: ['cancelled', 'entered_in_error'],
  completed: ['entered_in_error'],
  cancelled: [],
  entered_in_error: [],
};

const SESSION_REASON_REQUIRED_FOR = {
  cancelled: true,
  entered_in_error: true,
};

/**
 * Checks whether a transition from `fromStatus` to `toStatus` is allowed.
 * Returns an object `{ allowed: boolean, reasonRequired: boolean, message?: string }`.
 */
function canTransition(fromStatus, toStatus) {
  const allowedNext = STATUS_TRANSITIONS[fromStatus] || [];
  const allowed = allowedNext.includes(toStatus);
  const reasonRequired = REASON_REQUIRED_FOR[toStatus] || false;
  const message = allowed
    ? null
    : `Invalid transition from '${fromStatus}' to '${toStatus}'. Allowed: ${allowedNext.join(', ') || 'none'}.`;
  return { allowed, reasonRequired, message };
}

function canTransitionProcedure(fromStatus, toStatus) {
  const allowedNext = PROCEDURE_TRANSITIONS[fromStatus] || [];
  const allowed = allowedNext.includes(toStatus);
  return {
    allowed,
    reasonRequired: PROCEDURE_REASON_REQUIRED_FOR[toStatus] || false,
    message: allowed
      ? null
      : `Invalid procedure transition from '${fromStatus}' to '${toStatus}'. Allowed: ${allowedNext.join(', ') || 'none'}.`,
  };
}

function canTransitionSession(fromStatus, toStatus) {
  if (toStatus === 'completed') {
    return {
      allowed: false,
      reasonRequired: false,
      message: "Sessions must be finalized through finalizeTreatmentSession to reach 'completed' status.",
    };
  }
  const allowedNext = SESSION_STATUS_TRANSITIONS[fromStatus] || [];
  const allowed = allowedNext.includes(toStatus);
  return {
    allowed,
    reasonRequired: SESSION_REASON_REQUIRED_FOR[toStatus] || false,
    message: allowed
      ? null
      : `Invalid session transition from '${fromStatus}' to '${toStatus}'. Allowed: ${allowedNext.join(', ') || 'none'}.`,
  };
}

module.exports = {
  STATUS_TRANSITIONS,
  REASON_REQUIRED_FOR,
  canTransition,
  PROCEDURE_TRANSITIONS,
  canTransitionProcedure,
  SESSION_STATUSES,
  SESSION_STATUS_TRANSITIONS,
  SESSION_REASON_REQUIRED_FOR,
  canTransitionSession,
};
