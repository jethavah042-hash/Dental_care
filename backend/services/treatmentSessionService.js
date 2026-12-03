const crypto = require('crypto');
const mongoose = require('mongoose');
const TreatmentSession = require('../models/TreatmentSession');
const Treatment = require('../models/Treatment');
const Appointment = require('../models/Appointment');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const DentalChart = require('../models/DentalChart');
const TreatmentAuditLog = require('../models/TreatmentAuditLog');
const { isValidFdiNumber, PERMANENT_TEETH, PRIMARY_TEETH } = require('../utils/toothNumbering');
const { SESSION_STATUSES, canTransitionSession } = require('../utils/treatmentStatusTransitions');

const SORT_FIELDS = ['sessionNumber', 'sessionDate', 'createdAt', 'updatedAt', 'status'];
const ELIGIBLE_TREATMENT_STATUSES = ['draft', 'planned', 'in_progress'];
const ELIGIBLE_APPOINTMENT_STATUSES = ['checked_in', 'in_progress', 'completed'];

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function assertObjectId(value, fieldName) {
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw httpError(`${fieldName} must be a valid MongoDB ObjectId.`);
  }
  return new mongoose.Types.ObjectId(String(value));
}

function assertActor(user) {
  if (!user) {
    throw httpError('Authenticated user context is required.', 401);
  }
  const id = user._id || user.userId || user.id;
  if (!mongoose.Types.ObjectId.isValid(id) || !user.role) {
    throw httpError('Authenticated user context is required.', 401);
  }
  return { _id: new mongoose.Types.ObjectId(String(id)), role: user.role };
}

function toPlain(value) {
  if (value && typeof value.toObject === 'function') {
    return value.toObject({ depopulate: true, flattenMaps: true });
  }
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function pickAllowed(input, allowedFields, label, controlFields = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(`${label} must be an object.`);
  }
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (key.startsWith('$')) {
      throw httpError(`Invalid field '${key}'.`);
    }
    if (controlFields.includes(key)) continue;
    if (!allowedFields.includes(key)) {
      throw httpError(`Field '${key}' cannot be supplied or modified here.`);
    }
    result[key] = value;
  }
  return result;
}

function checkExpectedVersion(doc, version) {
  if (version === undefined || version === null || version === '' || !Number.isInteger(Number(version)) || Number(version) < 0) {
    throw httpError('A valid non-negative session version is required for this operation.');
  }
  if (Number(version) !== doc.version) {
    throw httpError('Treatment session has changed since it was loaded. Refresh and retry.', 409);
  }
}

function isCounterUpsertConflict(error) {
  if (!error) return false;
  if (error.code === 11000 && /counters/i.test(error.message || '')) return true;
  return false;
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTransaction(work) {
  const maxAttempts = 5;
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
      if ((isCounterUpsertConflict(error) || error.code === 112 || error.hasErrorLabel?.('TransientTransactionError')) && attempt < maxAttempts) {
        await sleep(20 + crypto.randomInt(0, 40));
        continue;
      }
      if (error.name === 'VersionError') {
        throw httpError('Treatment session was modified by another request. Refresh and retry.', 409);
      }
      if (error.code === 11000) {
        if (error.keyPattern?.appointmentId) {
          throw httpError('A treatment session already exists for this appointment.', 409);
        }
        if (error.keyPattern?.treatmentId && error.keyPattern?.sessionNumber) {
          throw httpError('Treatment session number conflict occurred. Please retry.', 409);
        }
        if (error.keyPattern?.sessionId) {
          throw httpError('Treatment session identifier conflict occurred. Please retry.', 409);
        }
        throw httpError('A duplicate treatment session conflicts with a unique constraint.', 409);
      }
      if (error.code === 112 || error.hasErrorLabel?.('TransientTransactionError')) {
        throw httpError('Treatment session changed concurrently. Please retry.', 409);
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }
}

async function resolveDentist(actor, session) {
  if (actor.role !== 'dentist') {
    throw httpError('Only an authenticated dentist can perform this clinical action.', 403);
  }
  let query = Dentist.findOne({ userId: actor._id, isActive: true });
  if (session) query = query.session(session);
  const dentist = await query;
  if (!dentist) {
    throw httpError('Active dentist profile not found for this account.', 403);
  }
  return dentist;
}

async function resolvePatient(actor, session) {
  if (actor.role !== 'patient') {
    throw httpError('Patient account required.', 403);
  }
  let query = Patient.findOne({ userId: actor._id, isActive: true });
  if (session) query = query.session(session);
  const patient = await query;
  if (!patient) {
    throw httpError('Active patient profile not found for this account.', 403);
  }
  return patient;
}

async function loadTreatment(identifier, session) {
  let query;
  if (mongoose.Types.ObjectId.isValid(identifier)) {
    query = Treatment.findById(identifier);
  } else {
    query = Treatment.findOne({ treatmentId: String(identifier).trim() });
  }
  if (session) query = query.session(session);
  const treatment = await query;
  if (!treatment) {
    throw httpError('Treatment not found.', 404);
  }
  return treatment;
}

async function loadSession(identifier, session) {
  let query;
  if (mongoose.Types.ObjectId.isValid(identifier)) {
    query = TreatmentSession.findById(identifier);
  } else {
    query = TreatmentSession.findOne({ sessionId: String(identifier).trim() });
  }
  if (session) query = query.session(session);
  const doc = await query;
  if (!doc) {
    throw httpError('Treatment session not found.', 404);
  }
  return doc;
}

async function requireTreatingDentist(treatment, actor, session) {
  const dentist = await resolveDentist(actor, session);
  if (String(dentist._id) !== String(treatment.dentistId)) {
    throw httpError('Access denied: treatment is not part of your current clinical care.', 403);
  }
  return dentist;
}

function normalizeTeethList(teeth, fieldName = 'treatedTeeth', chartDentition = null) {
  if (teeth === undefined) return undefined;
  if (!Array.isArray(teeth)) {
    throw httpError(`${fieldName} must be an array.`);
  }
  const normalized = [];
  const seen = new Set();
  for (const raw of teeth) {
    if (raw === undefined || raw === null) {
      throw httpError(`${fieldName} contains an invalid tooth identifier.`);
    }
    const tooth = String(raw).trim();
    if (!isValidFdiNumber(tooth)) {
      throw httpError(`Invalid FDI tooth identifier '${tooth}' in ${fieldName}.`);
    }
    if (seen.has(tooth)) {
      throw httpError(`Duplicate normalized FDI tooth identifier '${tooth}' in ${fieldName}.`);
    }
    if (chartDentition === 'permanent' && !PERMANENT_TEETH.includes(tooth)) {
      throw httpError(`Tooth '${tooth}' is incompatible with the patient's permanent dental chart.`);
    }
    if (chartDentition === 'primary' && !PRIMARY_TEETH.includes(tooth)) {
      throw httpError(`Tooth '${tooth}' is incompatible with the patient's primary dental chart.`);
    }
    seen.add(tooth);
    normalized.push(tooth);
  }
  return normalized;
}

function validateProcedureReferences(procedureIds, treatment) {
  if (procedureIds === undefined) return undefined;
  if (!Array.isArray(procedureIds)) {
    throw httpError('procedureIds must be an array.');
  }
  const seen = new Set();
  const normalized = [];
  for (const rawId of procedureIds) {
    const objId = assertObjectId(rawId, 'procedureId');
    const key = String(objId);
    if (seen.has(key)) {
      throw httpError(`Duplicate procedure reference '${key}'.`);
    }
    const embedded = treatment.treatmentPlan.id(objId);
    if (!embedded) {
      throw httpError(`Procedure '${key}' does not belong to this treatment.`);
    }
    if (embedded.status === 'cancelled') {
      throw httpError(`Cancelled procedure '${key}' cannot be referenced in a session.`);
    }
    seen.add(key);
    normalized.push(objId);
  }
  return normalized;
}

function validateProceduresPerformed(entries, treatment, chartDentition = null) {
  if (entries === undefined) return undefined;
  if (!Array.isArray(entries)) {
    throw httpError('proceduresPerformed must be an array.');
  }
  return entries.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw httpError(`proceduresPerformed[${idx}] must be an object.`);
    }
    const clean = pickAllowed(
      entry,
      ['procedureId', 'procedureName', 'toothNumbers', 'observations', 'durationMinutes', 'cost', 'clinicalOutcome'],
      `proceduresPerformed[${idx}]`
    );
    let procedureName = clean.procedureName;
    if (clean.procedureId !== undefined) {
      const procId = assertObjectId(clean.procedureId, `proceduresPerformed[${idx}].procedureId`);
      const embedded = treatment.treatmentPlan.id(procId);
      if (!embedded) {
        throw httpError(`Procedure '${procId}' in proceduresPerformed does not belong to this treatment.`);
      }
      if (embedded.status === 'cancelled') {
        throw httpError(`Cancelled procedure '${procId}' cannot be recorded in proceduresPerformed.`);
      }
      clean.procedureId = procId;
      if (!procedureName) {
        procedureName = embedded.procedureName;
      }
    }
    if (typeof procedureName !== 'string' || !procedureName.trim()) {
      throw httpError(`proceduresPerformed[${idx}].procedureName is required.`);
    }
    if (procedureName.trim().length > 200) {
      throw httpError(`proceduresPerformed[${idx}].procedureName cannot exceed 200 characters.`);
    }
    clean.procedureName = procedureName.trim();

    if (clean.toothNumbers !== undefined) {
      clean.toothNumbers = normalizeTeethList(clean.toothNumbers, `proceduresPerformed[${idx}].toothNumbers`, chartDentition);
    }
    if (clean.durationMinutes !== undefined) {
      const dur = Number(clean.durationMinutes);
      if (!Number.isFinite(dur) || dur < 0) {
        throw httpError(`proceduresPerformed[${idx}].durationMinutes must be a non-negative number.`);
      }
      clean.durationMinutes = dur;
    }
    if (clean.cost !== undefined) {
      const cost = Number(clean.cost);
      if (!Number.isFinite(cost) || cost < 0) {
        throw httpError(`proceduresPerformed[${idx}].cost must be a non-negative number.`);
      }
      clean.cost = cost;
    }
    if (clean.observations !== undefined && (typeof clean.observations !== 'string' || clean.observations.length > 5000)) {
      throw httpError(`proceduresPerformed[${idx}].observations must be a string up to 5000 characters.`);
    }
    if (clean.clinicalOutcome !== undefined && (typeof clean.clinicalOutcome !== 'string' || clean.clinicalOutcome.length > 2000)) {
      throw httpError(`proceduresPerformed[${idx}].clinicalOutcome must be a string up to 2000 characters.`);
    }
    return clean;
  });
}

function validateMaterials(materialsUsed) {
  if (materialsUsed === undefined) return undefined;
  if (!Array.isArray(materialsUsed)) {
    throw httpError('materialsUsed must be an array.');
  }
  return materialsUsed.map((item, idx) => {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > 200) {
        throw httpError(`materialsUsed[${idx}] must be 1-200 characters.`);
      }
      return trimmed;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw httpError(`materialsUsed[${idx}] must be a string or material object.`);
    }
    const clean = pickAllowed(item, ['name', 'quantity', 'notes'], `materialsUsed[${idx}]`);
    if (typeof clean.name !== 'string' || !clean.name.trim() || clean.name.trim().length > 200) {
      throw httpError(`materialsUsed[${idx}].name is required and must be 1-200 characters.`);
    }
    clean.name = clean.name.trim();
    if (clean.quantity !== undefined && (typeof clean.quantity !== 'string' || clean.quantity.length > 100)) {
      throw httpError(`materialsUsed[${idx}].quantity must be a string up to 100 characters.`);
    }
    if (clean.notes !== undefined && (typeof clean.notes !== 'string' || clean.notes.length > 500)) {
      throw httpError(`materialsUsed[${idx}].notes must be a string up to 500 characters.`);
    }
    return clean;
  });
}

function validateNumericAndFollowUp(data, existingSession = {}) {
  if (data.durationMinutes !== undefined) {
    const dur = Number(data.durationMinutes);
    if (!Number.isFinite(dur) || dur < 0) {
      throw httpError('durationMinutes must be a non-negative number.');
    }
    data.durationMinutes = dur;
  }
  if (data.estimatedSessionCost !== undefined) {
    const cost = Number(data.estimatedSessionCost);
    if (!Number.isFinite(cost) || cost < 0) {
      throw httpError('estimatedSessionCost must be a non-negative number.');
    }
    data.estimatedSessionCost = cost;
  }

  let effectiveSessionDate = existingSession.sessionDate ? new Date(existingSession.sessionDate) : undefined;
  if (data.sessionDate !== undefined) {
    const parsedSessionDate = new Date(data.sessionDate);
    if (Number.isNaN(parsedSessionDate.getTime())) {
      throw httpError('sessionDate is invalid.');
    }
    data.sessionDate = parsedSessionDate;
    effectiveSessionDate = parsedSessionDate;
  }

  if (data.followUpRequired !== undefined && typeof data.followUpRequired !== 'boolean') {
    throw httpError('followUpRequired must be a boolean.');
  }

  const effectiveFollowUpRequired =
    data.followUpRequired !== undefined ? data.followUpRequired : Boolean(existingSession.followUpRequired);

  if (data.followUpDate !== undefined && data.followUpDate !== null) {
    const parsedFollowUpDate = new Date(data.followUpDate);
    if (Number.isNaN(parsedFollowUpDate.getTime())) {
      throw httpError('followUpDate is invalid.');
    }
    if (!effectiveFollowUpRequired) {
      throw httpError('followUpRequired must be true when followUpDate is provided.');
    }
    if (effectiveSessionDate && parsedFollowUpDate < effectiveSessionDate) {
      throw httpError('followUpDate cannot be earlier than sessionDate.');
    }
    data.followUpDate = parsedFollowUpDate;
  }

  if (data.followUpReason !== undefined) {
    if (typeof data.followUpReason !== 'string') {
      throw httpError('followUpReason must be a string.');
    }
    data.followUpReason = data.followUpReason.trim();
    if (data.followUpReason.length > 500) {
      throw httpError('followUpReason cannot exceed 500 characters.');
    }
    if (effectiveFollowUpRequired && !data.followUpReason && !data.followUpDate && !existingSession.followUpDate) {
      throw httpError('followUpReason cannot be empty when follow-up is required.');
    }
  }

  if (data.followUpInstructions !== undefined) {
    if (typeof data.followUpInstructions !== 'string' || data.followUpInstructions.length > 2000) {
      throw httpError('followUpInstructions must be a string up to 2000 characters.');
    }
    data.followUpInstructions = data.followUpInstructions.trim();
  }

  if (data.followUpRequired === true) {
    const hasDate = Boolean(data.followUpDate || existingSession.followUpDate);
    const hasReason = Boolean(data.followUpReason || existingSession.followUpReason);
    if (!hasDate && !hasReason) {
      throw httpError('followUpDate or followUpReason is required when followUpRequired is true.');
    }
  }
}

function validateTextFields(data) {
  const limits = {
    sessionTitle: 150,
    chiefComplaint: 2000,
    clinicalNotes: 10000,
    privateClinicalNotes: 10000,
    observations: 10000,
    clinicalObservations: 10000,
    clinicalFindings: 10000,
    patientInstructions: 5000,
    sessionOutcome: 5000,
    patientResponse: 5000,
    complications: 5000,
  };
  for (const [field, maxLen] of Object.entries(limits)) {
    if (data[field] !== undefined) {
      if (typeof data[field] !== 'string') {
        throw httpError(`${field} must be a string.`);
      }
      if (data[field].length > maxLen) {
        throw httpError(`${field} cannot exceed ${maxLen} characters.`);
      }
    }
  }
}

function calculateTreatmentTotals(treatment) {
  const procedures = treatment.treatmentPlan || [];
  const billable = procedures.filter((procedure) => procedure.status !== 'cancelled');
  treatment.estimatedCost = billable.reduce(
    (total, procedure) => total + (Number(procedure.estimatedCost) || 0),
    0
  );
  const required = billable.filter((procedure) => procedure.isRequired !== false);
  const completed = required.filter((procedure) => procedure.status === 'completed').length;
  treatment.progressPercentage = required.length
    ? Math.max(0, Math.min(100, Math.round((completed / required.length) * 100)))
    : 0;
}

async function audit(session, sessionDoc, actor, action, options = {}) {
  const entry = {
    treatmentId: options.treatmentId || sessionDoc.treatmentId,
    patientId: options.patientId || sessionDoc.patientId,
    entityType: options.entityType || 'Session',
    entityId: options.entityId || sessionDoc._id,
    action,
    changedFields: options.changedFields || [],
    previousValues: options.previousValues ?? null,
    newValues: options.newValues ?? null,
    reason: options.reason || undefined,
    performedBy: actor._id,
    performedAt: new Date(),
  };
  await TreatmentAuditLog.create([entry], { session });
}

function buildPatientSnapshot(sessionDoc) {
  const plain = toPlain(sessionDoc);
  return {
    sessionId: plain.sessionId,
    sessionNumber: plain.sessionNumber,
    sessionTitle: plain.sessionTitle,
    sessionDate: plain.sessionDate,
    status: plain.status,
    chiefComplaint: plain.chiefComplaint,
    treatedTeeth: [...(plain.treatedTeeth || [])],
    proceduresPerformed: (plain.proceduresPerformed || []).map((proc) => ({
      procedureName: proc.procedureName,
      toothNumbers: [...(proc.toothNumbers || [])],
      observations: proc.observations,
      durationMinutes: proc.durationMinutes,
      cost: proc.cost,
      clinicalOutcome: proc.clinicalOutcome,
    })),
    observations: plain.observations,
    clinicalObservations: plain.clinicalObservations,
    clinicalFindings: plain.clinicalFindings,
    materialsUsed: toPlain(plain.materialsUsed || []),
    durationMinutes: plain.durationMinutes,
    estimatedSessionCost: plain.estimatedSessionCost,
    currency: plain.currency || 'INR',
    patientInstructions: plain.patientInstructions,
    sessionOutcome: plain.sessionOutcome,
    followUpRequired: Boolean(plain.followUpRequired),
    followUpDate: plain.followUpDate,
    followUpReason: plain.followUpReason,
    followUpInstructions: plain.followUpInstructions,
    finalizedAt: plain.finalizedAt || plain.signedAt,
    amendments: (plain.amendments || []).map((amd) => ({
      amendmentId: amd.amendmentId,
      reason: amd.reason,
      clinicalInformation: amd.clinicalInformation,
      amendedAt: amd.amendedAt,
    })),
  };
}

function sanitizeSession(sessionDoc, role) {
  const plain = toPlain(sessionDoc);
  delete plain.privateClinicalNotes;

  if (role === 'patient') {
    const releases = plain.patientReleaseSnapshots || [];
    if (!releases.length) return null;
    const latest = releases[releases.length - 1];
    if (plain.status === 'entered_in_error') {
      return {
        _id: plain._id,
        sessionId: plain.sessionId,
        treatmentId: plain.treatmentId,
        sessionNumber: plain.sessionNumber,
        status: 'entered_in_error',
        invalidated: true,
        invalidatedAt: plain.enteredInErrorAt || plain.updatedAt,
        notice: 'This clinical session record was marked entered in error and is no longer clinically valid.',
        releasedAt: latest.releasedAt,
        snapshot: null,
        patientReleaseSnapshots: [],
      };
    }
    return {
      _id: plain._id,
      sessionId: plain.sessionId,
      treatmentId: plain.treatmentId,
      sessionNumber: plain.sessionNumber,
      status: latest.snapshot?.status || plain.status,
      invalidated: false,
      releasedAt: latest.releasedAt,
      snapshot: latest.snapshot,
      patientReleaseSnapshots: releases.map((release) => ({
        releasedAt: release.releasedAt,
        version: release.version,
        snapshot: release.snapshot,
      })),
    };
  }

  if (role === 'admin' || role === 'receptionist') {
    return {
      _id: plain._id,
      sessionId: plain.sessionId,
      treatmentId: plain.treatmentId,
      patientId: plain.patientId,
      dentistId: plain.dentistId,
      appointmentId: plain.appointmentId,
      sessionNumber: plain.sessionNumber,
      sessionTitle: plain.sessionTitle,
      sessionDate: plain.sessionDate,
      status: plain.status,
      durationMinutes: plain.durationMinutes,
      estimatedSessionCost: plain.estimatedSessionCost,
      currency: plain.currency || 'INR',
      followUpRequired: plain.followUpRequired,
      followUpDate: plain.followUpDate,
      signedAt: plain.signedAt,
      finalizedAt: plain.finalizedAt,
      releasedToPatientAt: plain.releasedToPatientAt,
      version: plain.version,
      createdAt: plain.createdAt,
      updatedAt: plain.updatedAt,
    };
  }

  // Clinical dentist projection (notes excluded if non-treating; caller verified treating dentist)
  return plain;
}

const treatmentSessionService = {
  /**
   * 1. Create a new Treatment Session inside a MongoDB transaction.
   */
  async createTreatmentSession(input, user) {
    const actor = assertActor(user);
    return withTransaction(async (session) => {
      const dentist = await resolveDentist(actor, session);

      const allowedFields = [
        'treatmentId', 'patientId', 'dentistId', 'appointmentId', 'sessionTitle',
        'sessionDate', 'status', 'chiefComplaint', 'procedureIds', 'treatedTeeth',
        'proceduresPerformed', 'clinicalNotes', 'privateClinicalNotes', 'observations',
        'clinicalObservations', 'clinicalExamination', 'clinicalFindings', 'materialsUsed',
        'patientResponse', 'complications', 'durationMinutes', 'estimatedSessionCost',
        'patientInstructions', 'sessionOutcome', 'followUpRequired', 'followUpDate',
        'followUpReason', 'followUpInstructions',
      ];
      const data = pickAllowed(input, allowedFields, 'TreatmentSession');

      const treatmentId = assertObjectId(data.treatmentId, 'treatmentId');
      const appointmentId = assertObjectId(data.appointmentId, 'appointmentId');
      if (data.patientId !== undefined) assertObjectId(data.patientId, 'patientId');
      if (data.dentistId !== undefined) assertObjectId(data.dentistId, 'dentistId');

      if (data.status !== undefined && !['draft', 'in_progress'].includes(data.status)) {
        throw httpError("New treatment sessions may only start in 'draft' or 'in_progress' status.");
      }

      const treatment = await Treatment.findById(treatmentId).session(session);
      if (!treatment) throw httpError('Treatment not found.', 404);

      if (!ELIGIBLE_TREATMENT_STATUSES.includes(treatment.status)) {
        throw httpError(`Cannot create a session for a treatment in '${treatment.status}' status.`, 409);
      }

      if (String(dentist._id) !== String(treatment.dentistId)) {
        throw httpError('Access denied: only the treating dentist may create sessions for this treatment.', 403);
      }
      if (data.dentistId !== undefined && String(data.dentistId) !== String(treatment.dentistId)) {
        throw httpError('dentistId does not match the treating dentist on the treatment.', 400);
      }
      if (data.patientId !== undefined && String(data.patientId) !== String(treatment.patientId)) {
        throw httpError('patientId does not match the patient on the treatment.', 400);
      }

      const patient = await Patient.findById(treatment.patientId).session(session);
      if (!patient) throw httpError('Patient not found.', 404);
      if (!patient.isActive) throw httpError('Patient is inactive.', 400);

      const appointment = await Appointment.findById(appointmentId).session(session);
      if (!appointment) throw httpError('Appointment not found.', 404);
      if (String(appointment.patientId) !== String(treatment.patientId)) {
        throw httpError('Appointment patient mismatch with treatment.', 400);
      }
      if (String(appointment.dentistId) !== String(treatment.dentistId)) {
        throw httpError('Appointment dentist mismatch with treatment.', 400);
      }

      const isInitialAppointment = String(appointment._id) === String(treatment.appointmentId);
      const isLinkedFollowUp =
        Boolean(treatment.followUpAppointmentId) &&
        String(appointment._id) === String(treatment.followUpAppointmentId);
      if (!isInitialAppointment && !isLinkedFollowUp) {
        throw httpError('Appointment is not linked to this treatment as its initial or follow-up appointment.', 400);
      }

      if (!ELIGIBLE_APPOINTMENT_STATUSES.includes(appointment.status)) {
        throw httpError(`Appointment status '${appointment.status}' is not eligible for clinical session creation.`, 400);
      }

      if (await TreatmentSession.exists({ appointmentId: appointment._id }).session(session)) {
        throw httpError('A treatment session already exists for this appointment.', 409);
      }

      const dentalChart = await DentalChart.findOne({ patientId: treatment.patientId })
        .select('dentitionType')
        .session(session)
        .lean();
      const chartDentition = dentalChart?.dentitionType || null;

      validateTextFields(data);
      validateNumericAndFollowUp(data);

      const procedureIds = validateProcedureReferences(data.procedureIds, treatment) || [];
      const treatedTeeth = normalizeTeethList(data.treatedTeeth, 'treatedTeeth', chartDentition) || [];
      const proceduresPerformed = validateProceduresPerformed(data.proceduresPerformed, treatment, chartDentition) || [];
      const materialsUsed = validateMaterials(data.materialsUsed) || [];

      const sessionDoc = new TreatmentSession({
        treatmentId: treatment._id,
        patientId: treatment.patientId,
        dentistId: dentist._id,
        appointmentId: appointment._id,
        sessionTitle: data.sessionTitle ? data.sessionTitle.trim() : undefined,
        sessionDate: data.sessionDate || new Date(),
        status: data.status || 'draft',
        chiefComplaint: data.chiefComplaint ? data.chiefComplaint.trim() : undefined,
        procedureIds,
        treatedTeeth,
        proceduresPerformed,
        clinicalNotes: data.clinicalNotes,
        privateClinicalNotes: data.privateClinicalNotes,
        observations: data.observations,
        clinicalObservations: data.clinicalObservations,
        clinicalExamination: data.clinicalExamination,
        clinicalFindings: data.clinicalFindings,
        materialsUsed,
        patientResponse: data.patientResponse,
        complications: data.complications,
        durationMinutes: data.durationMinutes,
        estimatedSessionCost: data.estimatedSessionCost ?? 0,
        currency: treatment.currency || 'INR',
        patientInstructions: data.patientInstructions,
        sessionOutcome: data.sessionOutcome,
        followUpRequired: data.followUpRequired ?? false,
        followUpDate: data.followUpDate,
        followUpReason: data.followUpReason,
        followUpInstructions: data.followUpInstructions,
        createdBy: actor._id,
        updatedBy: actor._id,
        version: 0,
      });

      sessionDoc.$session(session);
      await sessionDoc.save({ session });

      const createdPlain = toPlain(sessionDoc);
      delete createdPlain.privateClinicalNotes;

      await audit(session, sessionDoc, actor, 'session_created', {
        entityType: 'Session',
        changedFields: Object.keys(createdPlain),
        newValues: createdPlain,
      });

      return sessionDoc;
    });
  },

  /**
   * 2. Retrieve sessions belonging to a treatment with pagination, sorting, filtering, and RBAC projection.
   */
  async getSessionsByTreatment(treatmentIdentifier, user, options = {}) {
    const actor = assertActor(user);
    const treatment = await loadTreatment(treatmentIdentifier);

    if (actor.role === 'dentist') {
      await requireTreatingDentist(treatment, actor);
    } else if (actor.role === 'patient') {
      const patient = await resolvePatient(actor);
      if (String(patient._id) !== String(treatment.patientId)) {
        throw httpError('Access denied.', 403);
      }
    } else if (!['admin', 'receptionist'].includes(actor.role)) {
      throw httpError('Access denied.', 403);
    }

    const filter = { treatmentId: treatment._id };

    if (actor.role === 'patient') {
      filter['patientReleaseSnapshots.0'] = { $exists: true };
    }

    if (options.status !== undefined) {
      if (!SESSION_STATUSES.includes(options.status)) {
        throw httpError('Invalid session status filter.');
      }
      filter.status = options.status;
    }

    if (options.dateFrom || options.dateTo) {
      filter.sessionDate = {};
      if (options.dateFrom) {
        const from = new Date(options.dateFrom);
        if (Number.isNaN(from.getTime())) throw httpError('dateFrom is invalid.');
        filter.sessionDate.$gte = from;
      }
      if (options.dateTo) {
        const to = new Date(options.dateTo);
        if (Number.isNaN(to.getTime())) throw httpError('dateTo is invalid.');
        filter.sessionDate.$lte = to;
      }
    }

    const page = Math.max(1, parseInt(options.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(options.limit, 10) || 20));
    const sortBy = SORT_FIELDS.includes(options.sortBy) ? options.sortBy : 'sessionNumber';
    const sortOrder = options.sortOrder === 'desc' ? -1 : 1;

    const docs = await TreatmentSession.find(filter)
      .select('-privateClinicalNotes')
      .sort({ [sortBy]: sortOrder, _id: sortOrder })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    const total = await TreatmentSession.countDocuments(filter);
    const sessions = docs
      .map((doc) => sanitizeSession(doc, actor.role))
      .filter(Boolean);

    return {
      sessions,
      results: sessions,
      pagination: {
        currentPage: page,
        totalPages: Math.ceil(total / limit),
        totalSessions: total,
        limit,
      },
      total,
      page,
      limit,
    };
  },

  /**
   * 3. Retrieve a single treatment session by MongoDB _id or sessionId.
   */
  async getTreatmentSessionById(identifier, user) {
    const actor = assertActor(user);
    const sessionDoc = await loadSession(identifier);

    if (actor.role === 'dentist') {
      const treatment = await loadTreatment(sessionDoc.treatmentId);
      await requireTreatingDentist(treatment, actor);
      return sanitizeSession(sessionDoc, 'dentist');
    }

    if (actor.role === 'patient') {
      const patient = await resolvePatient(actor);
      if (String(patient._id) !== String(sessionDoc.patientId)) {
        throw httpError('Access denied.', 403);
      }
      if (!(sessionDoc.patientReleaseSnapshots || []).length) {
        throw httpError('Released treatment session not found.', 404);
      }
      return sanitizeSession(sessionDoc, 'patient');
    }

    if (actor.role === 'admin' || actor.role === 'receptionist') {
      return sanitizeSession(sessionDoc, actor.role);
    }

    throw httpError('Access denied.', 403);
  },

  /**
   * 4. Update mutable fields of a draft or in-progress treatment session.
   */
  async updateTreatmentSession(identifier, updates, user) {
    const actor = assertActor(user);
    return withTransaction(async (session) => {
      const sessionDoc = await loadSession(identifier, session);
      const treatment = await loadTreatment(sessionDoc.treatmentId, session);
      await requireTreatingDentist(treatment, actor, session);

      if (!['draft', 'in_progress'].includes(sessionDoc.status)) {
        throw httpError(`A ${sessionDoc.status} session cannot be modified directly.`, 409);
      }

      checkExpectedVersion(sessionDoc, updates?.version);

      const allowedFields = [
        'sessionTitle', 'sessionDate', 'chiefComplaint', 'procedureIds', 'treatedTeeth',
        'proceduresPerformed', 'clinicalNotes', 'privateClinicalNotes', 'observations',
        'clinicalObservations', 'clinicalExamination', 'clinicalFindings', 'materialsUsed',
        'patientResponse', 'complications', 'durationMinutes', 'estimatedSessionCost',
        'patientInstructions', 'sessionOutcome', 'followUpRequired', 'followUpDate',
        'followUpReason', 'followUpInstructions',
      ];
      const data = pickAllowed(updates, allowedFields, 'TreatmentSession update', ['version']);
      const changedFields = Object.keys(data);
      if (!changedFields.length) {
        throw httpError('No valid fields provided for update.');
      }

      const dentalChart = await DentalChart.findOne({ patientId: sessionDoc.patientId })
        .select('dentitionType')
        .session(session)
        .lean();
      const chartDentition = dentalChart?.dentitionType || null;

      validateTextFields(data);
      validateNumericAndFollowUp(data, sessionDoc);
      if (data.procedureIds !== undefined) {
        data.procedureIds = validateProcedureReferences(data.procedureIds, treatment);
      }
      if (data.treatedTeeth !== undefined) {
        data.treatedTeeth = normalizeTeethList(data.treatedTeeth, 'treatedTeeth', chartDentition);
      }
      if (data.proceduresPerformed !== undefined) {
        data.proceduresPerformed = validateProceduresPerformed(data.proceduresPerformed, treatment, chartDentition);
      }
      if (data.materialsUsed !== undefined) {
        data.materialsUsed = validateMaterials(data.materialsUsed);
      }

      const previousValues = {};
      const newValues = {};
      for (const field of changedFields) {
        if (field !== 'privateClinicalNotes') {
          previousValues[field] = toPlain(sessionDoc[field]);
          newValues[field] = toPlain(data[field]);
        } else {
          previousValues[field] = '[redacted]';
          newValues[field] = '[updated]';
        }
        sessionDoc[field] = typeof data[field] === 'string' && ['sessionTitle', 'chiefComplaint'].includes(field)
          ? data[field].trim()
          : data[field];
      }

      sessionDoc.updatedBy = actor._id;
      sessionDoc.version += 1;
      await sessionDoc.save({ session });

      await audit(session, sessionDoc, actor, 'session_updated', {
        entityType: 'Session',
        changedFields,
        previousValues,
        newValues,
      });

      return sessionDoc;
    });
  },

  /**
   * 5. Update session lifecycle status (draft -> in_progress, cancellation, entered_in_error).
   */
  async updateSessionStatus(identifier, newStatusOrInput, reasonArg, userArg, expectedVersionArg) {
    let newStatus = newStatusOrInput;
    let reason = reasonArg;
    let user = userArg;
    let expectedVersion = expectedVersionArg;

    if (newStatusOrInput && typeof newStatusOrInput === 'object' && !Array.isArray(newStatusOrInput)) {
      newStatus = newStatusOrInput.status;
      reason = newStatusOrInput.reason;
      expectedVersion = newStatusOrInput.version;
      user = reasonArg;
    }

    const actor = assertActor(user);
    if (!SESSION_STATUSES.includes(newStatus)) {
      throw httpError('Invalid treatment session status.');
    }

    return withTransaction(async (session) => {
      const sessionDoc = await loadSession(identifier, session);
      const treatment = await loadTreatment(sessionDoc.treatmentId, session);
      await requireTreatingDentist(treatment, actor, session);

      checkExpectedVersion(sessionDoc, expectedVersion);

      const transition = canTransitionSession(sessionDoc.status, newStatus);
      if (!transition.allowed) {
        throw httpError(transition.message, 422);
      }

      const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
      if (transition.reasonRequired && !trimmedReason) {
        throw httpError(`A reason is required when transitioning session status to '${newStatus}'.`);
      }

      const previousStatus = sessionDoc.status;
      sessionDoc.status = newStatus;
      if (newStatus === 'cancelled') {
        sessionDoc.cancellationReason = trimmedReason;
        sessionDoc.cancelledBy = actor._id;
        sessionDoc.cancelledAt = new Date();
      } else if (newStatus === 'entered_in_error') {
        sessionDoc.enteredInErrorReason = trimmedReason;
        sessionDoc.enteredInErrorBy = actor._id;
        sessionDoc.enteredInErrorAt = new Date();
      }
      sessionDoc.updatedBy = actor._id;
      sessionDoc.version += 1;
      await sessionDoc.save({ session });

      const auditAction =
        newStatus === 'cancelled'
          ? 'session_cancelled'
          : newStatus === 'entered_in_error'
            ? 'session_entered_in_error'
            : 'session_status_changed';

      await audit(session, sessionDoc, actor, auditAction, {
        entityType: 'Session',
        changedFields: ['status'],
        previousValues: { status: previousStatus },
        newValues: { status: newStatus },
        reason: trimmedReason || undefined,
      });

      return sessionDoc;
    });
  },

  /**
   * 6. Finalize and clinically sign a session, optionally completing explicit procedures and appointment.
   */
  async finalizeTreatmentSession(identifier, input = {}, user) {
    const actor = assertActor(user);
    return withTransaction(async (session) => {
      const sessionDoc = await loadSession(identifier, session);
      const treatment = await loadTreatment(sessionDoc.treatmentId, session);
      const dentist = await requireTreatingDentist(treatment, actor, session);

      if (sessionDoc.status === 'completed' || sessionDoc.signedAt || sessionDoc.finalizedAt) {
        throw httpError('Treatment session has already been finalized.', 409);
      }
      if (!['draft', 'in_progress'].includes(sessionDoc.status)) {
        throw httpError(`Cannot finalize a session in '${sessionDoc.status}' status.`, 409);
      }

      checkExpectedVersion(sessionDoc, input?.version);

      const allowedFields = [
        'sessionTitle', 'sessionDate', 'chiefComplaint', 'procedureIds', 'treatedTeeth',
        'proceduresPerformed', 'completedProcedureIds', 'procedureOutcomes', 'clinicalNotes',
        'privateClinicalNotes', 'observations', 'clinicalObservations', 'clinicalExamination',
        'clinicalFindings', 'materialsUsed', 'patientResponse', 'complications',
        'durationMinutes', 'estimatedSessionCost', 'patientInstructions', 'sessionOutcome',
        'followUpRequired', 'followUpDate', 'followUpReason', 'followUpInstructions',
        'completeAppointment',
      ];
      const data = pickAllowed(input, allowedFields, 'Session finalization', ['version']);

      const dentalChart = await DentalChart.findOne({ patientId: sessionDoc.patientId })
        .select('dentitionType')
        .session(session)
        .lean();
      const chartDentition = dentalChart?.dentitionType || null;

      validateTextFields(data);
      validateNumericAndFollowUp(data, sessionDoc);
      if (data.procedureIds !== undefined) {
        data.procedureIds = validateProcedureReferences(data.procedureIds, treatment);
      }
      if (data.treatedTeeth !== undefined) {
        data.treatedTeeth = normalizeTeethList(data.treatedTeeth, 'treatedTeeth', chartDentition);
      }
      if (data.proceduresPerformed !== undefined) {
        data.proceduresPerformed = validateProceduresPerformed(data.proceduresPerformed, treatment, chartDentition);
      }
      if (data.materialsUsed !== undefined) {
        data.materialsUsed = validateMaterials(data.materialsUsed);
      }

      // Apply clinical fields before checking required clinical substance
      for (const field of [
        'sessionTitle', 'sessionDate', 'chiefComplaint', 'procedureIds', 'treatedTeeth',
        'proceduresPerformed', 'clinicalNotes', 'privateClinicalNotes', 'observations',
        'clinicalObservations', 'clinicalExamination', 'clinicalFindings', 'materialsUsed',
        'patientResponse', 'complications', 'durationMinutes', 'estimatedSessionCost',
        'patientInstructions', 'sessionOutcome', 'followUpRequired', 'followUpDate',
        'followUpReason', 'followUpInstructions',
      ]) {
        if (data[field] !== undefined) {
          sessionDoc[field] = data[field];
        }
      }

      if (typeof sessionDoc.sessionOutcome !== 'string' || !sessionDoc.sessionOutcome.trim()) {
        throw httpError('sessionOutcome is required to finalize a treatment session.');
      }

      const hasClinicalSubstance =
        (sessionDoc.procedureIds && sessionDoc.procedureIds.length > 0) ||
        (sessionDoc.proceduresPerformed && sessionDoc.proceduresPerformed.length > 0) ||
        Boolean(sessionDoc.clinicalFindings?.trim()) ||
        Boolean(sessionDoc.observations?.trim()) ||
        Boolean(sessionDoc.clinicalObservations?.trim()) ||
        Boolean(sessionDoc.clinicalNotes?.trim());

      if (!hasClinicalSubstance) {
        throw httpError('Clinical findings, observations, notes, or procedures are required before finalizing a session.');
      }

      // Explicit procedure completion (only when explicitly requested)
      const now = new Date();
      let completedIds = [];
      if (data.completedProcedureIds !== undefined) {
        if (!Array.isArray(data.completedProcedureIds)) {
          throw httpError('completedProcedureIds must be an array.');
        }
        const seenCompleted = new Set();
        const referencedSet = new Set((sessionDoc.procedureIds || []).map(String));

        for (const rawProcId of data.completedProcedureIds) {
          const procId = assertObjectId(rawProcId, 'completedProcedureId');
          const key = String(procId);
          if (seenCompleted.has(key)) {
            throw httpError(`Duplicate completedProcedureId '${key}'.`);
          }
          seenCompleted.add(key);

          const embedded = treatment.treatmentPlan.id(procId);
          if (!embedded) {
            throw httpError(`Procedure '${key}' does not belong to this treatment.`);
          }
          if (referencedSet.size > 0 && !referencedSet.has(key)) {
            throw httpError(`Procedure '${key}' is not linked to this session's procedureIds.`);
          }
          if (embedded.status === 'cancelled') {
            throw httpError(`Cancelled procedure '${key}' cannot be marked completed.`);
          }
          if (embedded.status === 'completed') {
            throw httpError(`Procedure '${key}' is already completed.`, 409);
          }

          const previousProcStatus = embedded.status;
          embedded.status = 'completed';
          embedded.completedAt = now;
          embedded.completedBy = dentist._id;
          if (data.procedureOutcomes && typeof data.procedureOutcomes === 'object' && typeof data.procedureOutcomes[key] === 'string') {
            embedded.clinicalOutcome = data.procedureOutcomes[key].trim();
          }
          completedIds.push(procId);

          await audit(session, sessionDoc, actor, 'procedure_completed', {
            entityType: 'Procedure',
            entityId: embedded._id,
            changedFields: ['status', 'completedAt', 'completedBy'],
            previousValues: { status: previousProcStatus },
            newValues: { status: 'completed', completedAt: now, completedBy: dentist._id },
          });
        }

        if (completedIds.length > 0) {
          calculateTreatmentTotals(treatment);
          treatment.updatedBy = actor._id;
          treatment.version += 1;
          await treatment.save({ session });
        }
      }

      // Explicit appointment completion (only when explicitly requested)
      if (data.completeAppointment === true) {
        const appointment = await Appointment.findById(sessionDoc.appointmentId).session(session);
        if (!appointment) {
          throw httpError('Associated appointment not found.', 404);
        }
        if (!['checked_in', 'in_progress'].includes(appointment.status)) {
          throw httpError(`Associated appointment in '${appointment.status}' status cannot be completed during session finalization.`, 422);
        }
        appointment.status = 'completed';
        if (!appointment.startedAt) appointment.startedAt = now;
        appointment.completedAt = now;
        await appointment.save({ session });
      }

      const previousStatus = sessionDoc.status;
      sessionDoc.completedProcedureIds = completedIds;
      sessionDoc.status = 'completed';
      sessionDoc.signedBy = dentist._id;
      sessionDoc.signedAt = now;
      sessionDoc.finalizedBy = dentist._id;
      sessionDoc.finalizedAt = now;
      sessionDoc.updatedBy = actor._id;
      sessionDoc.version += 1;

      await sessionDoc.save({ session });

      await audit(session, sessionDoc, actor, 'session_finalized', {
        entityType: 'Session',
        changedFields: ['status', 'signedBy', 'signedAt', 'finalizedBy', 'finalizedAt', 'completedProcedureIds'],
        previousValues: { status: previousStatus },
        newValues: {
          status: 'completed',
          signedBy: dentist._id,
          signedAt: now,
          completedProcedureIds: completedIds,
        },
      });

      return sessionDoc;
    });
  },

  /**
   * 7. Append an immutable clinical amendment to a finalized treatment session.
   */
  async addSessionAmendment(identifier, amendmentInput, user) {
    const actor = assertActor(user);
    return withTransaction(async (session) => {
      const sessionDoc = await loadSession(identifier, session);
      const treatment = await loadTreatment(sessionDoc.treatmentId, session);
      const dentist = await requireTreatingDentist(treatment, actor, session);

      if (sessionDoc.status !== 'completed' || !(sessionDoc.signedAt || sessionDoc.finalizedAt)) {
        throw httpError('Clinical amendments may only be appended to finalized treatment sessions.', 409);
      }

      checkExpectedVersion(sessionDoc, amendmentInput?.version);

      const allowed = ['reason', 'amendmentReason', 'clinicalInformation', 'notes', 'correctedFields', 'originalReferences'];
      const data = pickAllowed(amendmentInput, allowed, 'Session amendment', ['version']);

      const reason = typeof (data.reason ?? data.amendmentReason) === 'string'
        ? String(data.reason ?? data.amendmentReason).trim()
        : '';
      const clinicalInformation = typeof (data.clinicalInformation ?? data.notes) === 'string'
        ? String(data.clinicalInformation ?? data.notes).trim()
        : '';

      if (!reason || reason.length > 1000) {
        throw httpError('An amendment reason (1-1000 characters) is required.');
      }
      if (!clinicalInformation || clinicalInformation.length > 10000) {
        throw httpError('Clinical amendment information (1-10000 characters) is required.');
      }

      const amendmentEntry = {
        amendmentId: `AMD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        reason,
        clinicalInformation,
        correctedFields: data.correctedFields && typeof data.correctedFields === 'object' ? toPlain(data.correctedFields) : undefined,
        originalReferences: data.originalReferences && typeof data.originalReferences === 'object'
          ? toPlain(data.originalReferences)
          : {
              sessionVersion: sessionDoc.version,
              signedAt: sessionDoc.signedAt,
              signedBy: sessionDoc.signedBy,
            },
        amendedBy: dentist._id,
        amendedByUserId: actor._id,
        amendedAt: new Date(),
      };

      sessionDoc.amendments.push(amendmentEntry);
      sessionDoc.updatedBy = actor._id;
      sessionDoc.version += 1;
      await sessionDoc.save({ session });

      await audit(session, sessionDoc, actor, 'session_amended', {
        entityType: 'Session',
        changedFields: ['amendments'],
        previousValues: null,
        newValues: amendmentEntry,
        reason,
      });

      return sessionDoc;
    });
  },

  /**
   * 8. Release an immutable patient-facing snapshot of a finalized treatment session.
   */
  async releaseTreatmentSession(identifier, input, user) {
    const actor = assertActor(user);
    return withTransaction(async (session) => {
      const sessionDoc = await loadSession(identifier, session);
      const treatment = await loadTreatment(sessionDoc.treatmentId, session);
      await requireTreatingDentist(treatment, actor, session);

      if (sessionDoc.status !== 'completed' || !(sessionDoc.signedAt || sessionDoc.finalizedAt)) {
        throw httpError('Only finalized treatment sessions may be released to the patient.', 409);
      }

      const payload = typeof input === 'string' ? { releaseReason: input } : input;
      const data = pickAllowed(payload, ['releaseReason', 'version'], 'Session release', ['version']);
      checkExpectedVersion(sessionDoc, payload?.version);

      const releaseReason = typeof data.releaseReason === 'string' ? data.releaseReason.trim() : '';
      if (!releaseReason || releaseReason.length > 500) {
        throw httpError('A releaseReason (1-500 characters) is required.');
      }

      const releasedAt = new Date();
      const snapshot = buildPatientSnapshot(sessionDoc);
      const releaseEntry = {
        releasedAt,
        releasedBy: actor._id,
        releaseReason,
        version: sessionDoc.version + 1,
        snapshot,
      };

      sessionDoc.patientReleaseSnapshots.push(releaseEntry);
      sessionDoc.releasedToPatientAt = releasedAt;
      sessionDoc.updatedBy = actor._id;
      sessionDoc.version += 1;
      await sessionDoc.save({ session });

      await audit(session, sessionDoc, actor, 'session_released', {
        entityType: 'Session',
        changedFields: ['patientReleaseSnapshots', 'releasedToPatientAt'],
        previousValues: null,
        newValues: {
          releasedAt,
          releasedBy: actor._id,
          releaseReason,
          snapshotFields: Object.keys(snapshot),
        },
        reason: releaseReason,
      });

      return sessionDoc;
    });
  },
};

module.exports = treatmentSessionService;
