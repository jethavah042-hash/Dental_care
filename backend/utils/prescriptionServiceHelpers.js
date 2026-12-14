const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const Dentist = require('../models/Dentist');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');
const { isValidObjectId, sanitizeError } = (() => ({
  isValidObjectId: require('./prescriptionValidationUtils').isValidObjectId,
  sanitizeError: (msg) =>
    String(msg || 'Internal Server Error')
      .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted]')
      .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]'),
}))();

function httpError(message, statusCode = 400) {
  const err = new Error(sanitizeError(message));
  err.statusCode = statusCode;
  return err;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toPlain(doc) {
  if (!doc) return doc;
  if (typeof doc.toObject === 'function') {
    return doc.toObject({ depopulate: true });
  }
  return JSON.parse(JSON.stringify(doc));
}

function isCounterUpsertConflict(error) {
  return Boolean(error && error.code === 11000 && /counters/i.test(error.message || ''));
}

function isRetryableTransactionError(error) {
  if (!error) return false;
  return Boolean(
    isCounterUpsertConflict(error) ||
      error.code === 112 ||
      (typeof error.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'))
  );
}

function assertValidExternalSession(session, { requireActiveTransaction = true } = {}) {
  if (
    !session ||
    typeof session !== 'object' ||
    typeof session.inTransaction !== 'function' ||
    typeof session.startTransaction !== 'function' ||
    session.hasEnded === true
  ) {
    throw httpError('Invalid MongoDB session supplied.', 400);
  }
  if (requireActiveTransaction && !session.inTransaction()) {
    throw httpError('External MongoDB session must already be inside an active transaction.', 400);
  }
  return session;
}

function mapMongoWriteError(error) {
  if (error?.statusCode) return error;

  if (error?.name === 'ValidationError') {
    const msgs = Object.values(error.errors || {})
      .map((item) => item?.message)
      .filter(Boolean);
    return httpError(msgs.length ? msgs.join('; ') : 'Validation failed.', 400);
  }
  if (error?.name === 'CastError') {
    return httpError(`Invalid identifier for field '${error.path || 'id'}'.`, 400);
  }
  if (error?.name === 'VersionError') {
    return httpError('Record has changed concurrently. Refresh and retry.', 409);
  }
  if (error?.code === 11000) {
    const keyNames = Object.keys(error.keyPattern || {});
    if (keyNames.includes('normalizedName') || keyNames.includes('slug')) {
      return httpError('A medicine category with this name already exists.', 409);
    }
    if (keyNames.includes('catalogueIdentityKey')) {
      return httpError('A medicine with this exact normalized formulation already exists.', 409);
    }
    if (keyNames.includes('categoryId') || keyNames.includes('medicineId')) {
      return httpError('Catalogue identifier conflict occurred. Please retry.', 409);
    }
    if (keyNames.includes('prescriptionId') || keyNames.includes('replacesPrescriptionId')) {
      return httpError('Concurrent prescription lifecycle conflict. Please retry.', 409);
    }
    return httpError('A duplicate record conflicts with a unique database constraint.', 409);
  }
  if (
    error?.code === 112 ||
    (typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'))
  ) {
    return httpError('Concurrent catalogue modification conflict. Please retry.', 409);
  }
  return error;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes work within a snapshot transaction (with bounded retry for transient write conflicts
 * or counter initialization races), OR attaches directly to a validated external transaction session
 * without starting nested transactions.
 */
async function withCatalogueTransaction(work, externalSession) {
  if (externalSession !== undefined) {
    assertValidExternalSession(externalSession, { requireActiveTransaction: true });
    try {
      return await work(externalSession);
    } catch (error) {
      throw mapMongoWriteError(error);
    }
  }

  const maxAttempts = 8;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(
        async () => {
          result = await work(session);
        },
        {
          readPreference: 'primary',
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        }
      );
      return result;
    } catch (error) {
      if (isRetryableTransactionError(error) && attempt < maxAttempts) {
        await sleep(25 + crypto.randomInt(0, 60));
        continue;
      }
      throw mapMongoWriteError(error);
    } finally {
      await session.endSession();
    }
  }
}

/**
 * Authorizes a service caller exclusively from database User and Dentist records.
 * Rejects forged actor roles, inactive Users, and inactive/missing Dentist profiles.
 */
async function resolveCatalogueActor(actorInput, { allowedRoles = ['admin'] } = {}, session) {
  if (!actorInput || typeof actorInput !== 'object') {
    throw httpError('Authenticated user context is required.', 401);
  }
  const actorIdRaw = actorInput._id || actorInput.userId || actorInput.id;
  if (!isValidObjectId(actorIdRaw)) {
    throw httpError('Authenticated user identifier is missing or invalid.', 401);
  }
  const actorId = new mongoose.Types.ObjectId(String(actorIdRaw));

  let userQuery = User.findById(actorId).select('_id role isActive fullName');
  if (session) userQuery = userQuery.session(session);
  const dbUser = await userQuery;
  if (!dbUser) {
    throw httpError('Authenticated user account not found.', 401);
  }
  if (dbUser.isActive !== true) {
    throw httpError('Authenticated user account is inactive.', 403);
  }
  if (actorInput.role !== undefined && String(actorInput.role) !== String(dbUser.role)) {
    throw httpError('Actor role does not match verified account role.', 403);
  }
  if (!allowedRoles.includes(dbUser.role)) {
    throw httpError('You are not authorized to access or manage the medicine catalogue.', 403);
  }

  let dbDentist = null;
  if (dbUser.role === 'dentist') {
    let dentistQuery = Dentist.findOne({ userId: dbUser._id }).select('_id userId dentistId fullName isActive');
    if (session) dentistQuery = dentistQuery.session(session);
    dbDentist = await dentistQuery;
    if (!dbDentist || dbDentist.isActive !== true) {
      throw httpError('An active dentist profile linked to your account is required.', 403);
    }
  }

  return {
    _id: dbUser._id,
    role: dbUser.role,
    user: dbUser,
    dentist: dbDentist,
  };
}

function sanitizeAuditSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const copy = {};
  const blocked = new Set([
    'catalogueGuardVersion',
    '__v',
    'password',
    'token',
    'jwt',
    'refreshToken',
  ]);
  for (const [k, v] of Object.entries(snapshot)) {
    if (!blocked.has(k)) {
      copy[k] = v;
    }
  }
  return copy;
}

async function recordCatalogueAudit(
  { entityType, entityId, action, actor, changedFields = [], previousValues, newValues, reason, correlationId },
  session
) {
  const doc = {
    entityType,
    entityId,
    action,
    performedBy: actor._id,
    performedByRole: actor.role,
    performedAt: new Date(),
    changedFields: Array.isArray(changedFields) ? changedFields.slice(0, 100) : [],
  };
  if (previousValues !== undefined) doc.previousValues = sanitizeAuditSnapshot(previousValues);
  if (newValues !== undefined) doc.newValues = sanitizeAuditSnapshot(newValues);
  if (reason) doc.reason = String(reason).trim().slice(0, 1000);
  if (correlationId) doc.correlationId = String(correlationId).trim().slice(0, 128);

  const created = await PrescriptionAuditLog.create([doc], session ? { session } : {});
  return created[0];
}

function computeFieldDiff(beforePlain, afterPlain, candidateFields) {
  const changedFields = [];
  const previousValues = {};
  const newValues = {};
  for (const field of candidateFields) {
    const prevVal = beforePlain[field];
    const nextVal = afterPlain[field];
    if (JSON.stringify(prevVal ?? null) !== JSON.stringify(nextVal ?? null)) {
      changedFields.push(field);
      previousValues[field] = prevVal === undefined ? null : prevVal;
      newValues[field] = nextVal === undefined ? null : nextVal;
    }
  }
  return { changedFields, previousValues, newValues };
}

module.exports = {
  httpError,
  escapeRegex,
  toPlain,
  assertValidExternalSession,
  withCatalogueTransaction,
  resolveCatalogueActor,
  recordCatalogueAudit,
  computeFieldDiff,
  sanitizeAuditSnapshot,
};
