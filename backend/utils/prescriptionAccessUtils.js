const mongoose = require('mongoose');
const User = require('../models/User');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const Appointment = require('../models/Appointment');
const Treatment = require('../models/Treatment');
const TreatmentSession = require('../models/TreatmentSession');
const Prescription = require('../models/Prescription');
const { isValidObjectId } = require('./prescriptionValidationUtils');
const { httpError, toPlain } = require('./prescriptionServiceHelpers');

const PRIVATE_SNAPSHOT_FIELDS = new Set([
  'privateClinicalNotes',
  'clinicalNotes',
  'password',
  'token',
  'jwt',
  'refreshToken',
  'cancellationReason',
  'enteredInErrorReason',
  'supersessionReason',
]);

function transformPrivateFields(value, redact = false) {
  if (Array.isArray(value)) {
    return value.map((entry) => transformPrivateFields(entry, redact));
  }
  if (!value || typeof value !== 'object' || value instanceof Date || value._bsontype) {
    return value;
  }

  const result = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    if (PRIVATE_SNAPSHOT_FIELDS.has(key)) {
      if (redact) result[key] = '[redacted]';
      continue;
    }
    result[key] = transformPrivateFields(nestedValue, redact);
  }
  return result;
}

/**
 * Eligible clinical encounter statuses derived from existing Phase 5/7 lifecycle models:
 * - Appointment: 'checked_in' | 'in_progress' | 'completed' (rejects pending, confirmed, cancelled, no_show)
 * - Treatment: any non-terminal-aborted state (rejects cancelled, discontinued)
 * - TreatmentSession: 'draft' | 'in_progress' | 'completed' (rejects cancelled, entered_in_error)
 */
const ELIGIBLE_APPOINTMENT_STATUSES = new Set(['checked_in', 'in_progress', 'completed']);
const INELIGIBLE_TREATMENT_STATUSES = new Set(['cancelled', 'discontinued']);
const INELIGIBLE_SESSION_STATUSES = new Set(['cancelled', 'entered_in_error']);

/**
 * Resolves and verifies an authenticated User and role-linked Dentist/Patient profile from DB.
 * Rejects forged caller roles, inactive User accounts, and inactive/missing clinical profiles.
 */
async function resolvePrescriptionActor(actorInput, { allowedRoles = [] } = {}, session) {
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
    throw httpError('Actor role does not match verified database account role.', 403);
  }
  if (allowedRoles.length > 0 && !allowedRoles.includes(dbUser.role)) {
    throw httpError('You are not authorized to perform this prescription operation.', 403);
  }

  let dentist = null;
  let patient = null;

  if (dbUser.role === 'dentist') {
    let q = Dentist.findOne({ userId: dbUser._id }).select('_id userId dentistId fullName licenseNumber specialization isActive');
    if (session) q = q.session(session);
    dentist = await q;
    if (!dentist || dentist.isActive !== true) {
      throw httpError('An active dentist profile linked to your account is required.', 403);
    }
  } else if (dbUser.role === 'patient') {
    let q = Patient.findOne({ userId: dbUser._id }).select('_id userId patientId fullName isActive');
    if (session) q = q.session(session);
    patient = await q;
    if (!patient || patient.isActive !== true) {
      throw httpError('An active patient profile linked to your account is required.', 403);
    }
  }

  return {
    _id: dbUser._id,
    role: dbUser.role,
    user: dbUser,
    dentist,
    patient,
  };
}

/**
 * Validates Patient + Appointment + Treatment + TreatmentSession ownership, eligibility, and cross-consistency.
 */
async function validateClinicalEncounterForPrescription(
  { patientId, appointmentId, treatmentId, treatmentSessionId, diagnosisIds },
  dentist,
  session
) {
  if (!appointmentId && !treatmentId && !treatmentSessionId) {
    throw httpError(
      'At least one clinical encounter reference (appointmentId, treatmentId, or treatmentSessionId) is required.',
      400
    );
  }

  let patQuery = Patient.findById(patientId).select('_id patientId fullName isActive');
  if (session) patQuery = patQuery.session(session);
  const patient = await patQuery;
  if (!patient) throw httpError('Patient not found.', 404);
  if (patient.isActive !== true) throw httpError('Patient account is inactive.', 409);

  let appointment = null;
  let treatment = null;
  let treatmentSession = null;

  if (appointmentId) {
    let q = Appointment.findById(appointmentId);
    if (session) q = q.session(session);
    appointment = await q;
    if (!appointment) throw httpError('Referenced appointment not found.', 404);
    if (String(appointment.patientId) !== String(patient._id)) {
      throw httpError('Appointment does not belong to the selected patient.', 400);
    }
    if (String(appointment.dentistId) !== String(dentist._id)) {
      throw httpError('Access denied: appointment belongs to a different dentist.', 403);
    }
    if (!ELIGIBLE_APPOINTMENT_STATUSES.has(appointment.status)) {
      throw httpError(
        `Appointment in '${appointment.status}' status cannot establish prescribing authorization.`,
        409
      );
    }
    if (session) {
      appointment = await Appointment.findOneAndUpdate(
        {
          _id: appointment._id,
          patientId: patient._id,
          dentistId: dentist._id,
          status: { $in: Array.from(ELIGIBLE_APPOINTMENT_STATUSES) },
        },
        { $inc: { prescriptionGuardVersion: 1 } },
        { returnDocument: 'after', session }
      );
      if (!appointment) {
        throw httpError('Appointment eligibility changed concurrently. Refresh and retry.', 409);
      }
    }
  }

  if (treatmentId) {
    let q = Treatment.findById(treatmentId);
    if (session) q = q.session(session);
    treatment = await q;
    if (!treatment) throw httpError('Referenced treatment not found.', 404);
    if (String(treatment.patientId) !== String(patient._id)) {
      throw httpError('Treatment does not belong to the selected patient.', 400);
    }
    if (String(treatment.dentistId) !== String(dentist._id)) {
      throw httpError('Access denied: only the current treating dentist may prescribe for this treatment.', 403);
    }
    if (INELIGIBLE_TREATMENT_STATUSES.has(treatment.status)) {
      throw httpError(`Treatment in '${treatment.status}' status cannot accept new prescriptions.`, 409);
    }
    if (session) {
      treatment = await Treatment.findOneAndUpdate(
        {
          _id: treatment._id,
          patientId: patient._id,
          dentistId: dentist._id,
          status: { $nin: Array.from(INELIGIBLE_TREATMENT_STATUSES) },
        },
        { $inc: { prescriptionGuardVersion: 1 } },
        { returnDocument: 'after', session }
      );
      if (!treatment) {
        throw httpError('Treatment authorization or status changed concurrently. Refresh and retry.', 409);
      }
    }
  }

  if (treatmentSessionId) {
    let q = TreatmentSession.findById(treatmentSessionId);
    if (session) q = q.session(session);
    treatmentSession = await q;
    if (!treatmentSession) throw httpError('Referenced treatment session not found.', 404);
    if (String(treatmentSession.patientId) !== String(patient._id)) {
      throw httpError('Treatment session does not belong to the selected patient.', 400);
    }
    if (String(treatmentSession.dentistId) !== String(dentist._id)) {
      throw httpError('Access denied: treatment session belongs to a different dentist.', 403);
    }
    if (INELIGIBLE_SESSION_STATUSES.has(treatmentSession.status)) {
      throw httpError(`Treatment session in '${treatmentSession.status}' status is ineligible for prescribing.`, 409);
    }
    if (session) {
      treatmentSession = await TreatmentSession.findOneAndUpdate(
        {
          _id: treatmentSession._id,
          patientId: patient._id,
          dentistId: dentist._id,
          status: { $nin: Array.from(INELIGIBLE_SESSION_STATUSES) },
        },
        { $inc: { prescriptionGuardVersion: 1 } },
        { returnDocument: 'after', session }
      );
      if (!treatmentSession) {
        throw httpError('Treatment session state changed concurrently. Refresh and retry.', 409);
      }
    }
  }

  // Cross-reference consistency checks
  if (treatmentSession) {
    if (treatment && String(treatmentSession.treatmentId) !== String(treatment._id)) {
      throw httpError('Treatment session does not belong to the supplied treatment.', 400);
    }
    if (appointment && String(treatmentSession.appointmentId) !== String(appointment._id)) {
      throw httpError('Treatment session does not match the supplied appointment.', 400);
    }
    if (!treatment) {
      let q = Treatment.findById(treatmentSession.treatmentId);
      if (session) q = q.session(session);
      treatment = await q;
      if (!treatment) throw httpError('Parent treatment for session not found.', 404);
      if (String(treatment.dentistId) !== String(dentist._id)) {
        throw httpError('Access denied: parent treatment has been transferred to another dentist.', 403);
      }
      if (INELIGIBLE_TREATMENT_STATUSES.has(treatment.status)) {
        throw httpError(`Parent treatment is '${treatment.status}' and cannot accept prescriptions.`, 409);
      }
      if (session) {
        treatment = await Treatment.findOneAndUpdate(
          {
            _id: treatment._id,
            patientId: patient._id,
            dentistId: dentist._id,
            status: { $nin: Array.from(INELIGIBLE_TREATMENT_STATUSES) },
          },
          { $inc: { prescriptionGuardVersion: 1 } },
          { returnDocument: 'after', session }
        );
        if (!treatment) {
          throw httpError('Parent treatment authorization or status changed concurrently. Refresh and retry.', 409);
        }
      }
    }
  }

  if (treatment && appointment && !treatmentSession) {
    const isInitialAppt = String(treatment.appointmentId) === String(appointment._id);
    const isFollowUpAppt =
      Boolean(treatment.followUpAppointmentId) &&
      String(treatment.followUpAppointmentId) === String(appointment._id);
    if (!isInitialAppt && !isFollowUpAppt) {
      throw httpError('Supplied appointment is not linked to the selected treatment.', 400);
    }
  }

  // Consultation-only guard against stale appointment when its linked treatment was transferred away
  if (!treatment && appointment) {
    let linkedQ = Treatment.findOne({ appointmentId: appointment._id }).select('dentistId status');
    if (session) linkedQ = linkedQ.session(session);
    const linkedTreatment = await linkedQ;
    if (linkedTreatment && String(linkedTreatment.dentistId) !== String(dentist._id)) {
      throw httpError(
        'Access denied: treatment initiated from this appointment was transferred to another dentist.',
        403
      );
    }
  }

  if (Array.isArray(diagnosisIds) && diagnosisIds.length > 0) {
    if (!treatment) {
      throw httpError('diagnosisIds require an active treatment context (treatmentId or treatmentSessionId).', 400);
    }
    for (const dxId of diagnosisIds) {
      const dx = treatment.diagnoses.id(dxId);
      if (!dx) {
        throw httpError(`Diagnosis '${String(dxId)}' does not exist in the linked treatment.`, 400);
      }
      if (dx.status === 'entered_in_error') {
        throw httpError(`Diagnosis '${String(dxId)}' is marked entered_in_error and cannot be linked.`, 400);
      }
    }
  }

  return { patient, appointment, treatment, treatmentSession };
}

/**
 * Re-evaluates author ownership AND active clinical authorization prior to any draft mutation.
 * Preserves historical dentistId; blocks mutations if treatment was transferred to another dentist.
 */
async function authorizeDraftMutation(prescription, actor, session) {
  if (actor.role !== 'dentist' || !actor.dentist) {
    throw httpError('Only an authorized dentist can modify clinical prescriptions.', 403);
  }
  if (String(prescription.dentistId) !== String(actor.dentist._id)) {
    throw httpError('Access denied: only the prescribing dentist may modify this prescription.', 403);
  }

  return validateClinicalEncounterForPrescription(
    {
      patientId: prescription.patientId,
      appointmentId: prescription.appointmentId,
      treatmentId: prescription.treatmentId,
      treatmentSessionId: prescription.treatmentSessionId,
      diagnosisIds: prescription.diagnosisIds,
    },
    actor.dentist,
    session
  );
}

async function dentistHasClinicalCareForPatient(dentistId, patientId) {
  const [hasTreatment, hasSession, hasAppt, hasRx] = await Promise.all([
    Treatment.exists({ patientId, dentistId, status: { $nin: Array.from(INELIGIBLE_TREATMENT_STATUSES) } }),
    TreatmentSession.exists({ patientId, dentistId, status: { $nin: Array.from(INELIGIBLE_SESSION_STATUSES) } }),
    Appointment.exists({ patientId, dentistId, status: { $in: Array.from(ELIGIBLE_APPOINTMENT_STATUSES) } }),
    Prescription.exists({ patientId, dentistId }),
  ]);
  return Boolean(hasTreatment || hasSession || hasAppt || hasRx);
}

function sanitizePrescriptionForRole(doc, role, { isAuthoringDentist = false } = {}) {
  const plain = toPlain(doc);
  if (!plain) return null;

  if (role === 'patient') {
    const releases = Array.isArray(plain.patientReleaseSnapshots) ? plain.patientReleaseSnapshots : [];
    if (releases.length === 0) return null;
    const latest = releases[releases.length - 1];

    if (plain.status === 'entered_in_error' || plain.status === 'superseded') {
      return {
        _id: plain._id,
        prescriptionId: plain.prescriptionId,
        prescriptionDate: plain.prescriptionDate,
        status: plain.status,
        invalidated: plain.status === 'entered_in_error',
        superseded: plain.status === 'superseded',
        supersededByPrescriptionId: plain.supersededByPrescriptionId,
        notice:
          plain.status === 'entered_in_error'
            ? 'This prescription was invalidated as entered in error and must not be used.'
            : 'This prescription has been superseded by a newer replacement prescription.',
        releasedToPatientAt: plain.releasedToPatientAt || latest.releasedAt,
        latestReleaseVersion: latest.releaseVersion,
        patientReleaseSnapshots: releases.map((r) => ({
          releaseId: r.releaseId,
          releaseVersion: r.releaseVersion,
          releasedAt: r.releasedAt,
          patientFacingSnapshot: transformPrivateFields(r.patientFacingSnapshot),
        })),
      };
    }

    return {
      _id: plain._id,
      prescriptionId: plain.prescriptionId,
      prescriptionDate: plain.prescriptionDate,
      status: plain.status,
      invalidated: false,
      superseded: false,
      releasedToPatientAt: plain.releasedToPatientAt || latest.releasedAt,
      latestReleaseVersion: latest.releaseVersion,
      patientFacingSnapshot: transformPrivateFields(latest.patientFacingSnapshot),
      patientReleaseSnapshots: releases.map((r) => ({
        releaseId: r.releaseId,
        releaseVersion: r.releaseVersion,
        releasedAt: r.releasedAt,
        patientFacingSnapshot: transformPrivateFields(r.patientFacingSnapshot),
      })),
    };
  }

  if (role === 'receptionist') {
    return {
      _id: plain._id,
      prescriptionId: plain.prescriptionId,
      patientId: plain.patientId,
      dentistId: plain.dentistId,
      appointmentId: plain.appointmentId,
      treatmentId: plain.treatmentId,
      treatmentSessionId: plain.treatmentSessionId,
      prescriptionDate: plain.prescriptionDate,
      prescriptionTitle: plain.prescriptionTitle,
      status: plain.status,
      signedAt: plain.signedAt,
      releasedToPatientAt: plain.releasedToPatientAt,
      version: plain.version,
      createdAt: plain.createdAt,
      updatedAt: plain.updatedAt,
    };
  }

  if (role === 'admin') {
    return {
      _id: plain._id,
      prescriptionId: plain.prescriptionId,
      patientId: plain.patientId,
      dentistId: plain.dentistId,
      appointmentId: plain.appointmentId,
      treatmentId: plain.treatmentId,
      treatmentSessionId: plain.treatmentSessionId,
      prescriptionDate: plain.prescriptionDate,
      prescriptionTitle: plain.prescriptionTitle,
      status: plain.status,
      allergyReviewStatus: plain.allergyReview?.status || 'not_reviewed',
      medicineCount: Array.isArray(plain.medicines) ? plain.medicines.length : 0,
      amendmentCount: Array.isArray(plain.amendments) ? plain.amendments.length : 0,
      releaseCount: Array.isArray(plain.patientReleaseSnapshots) ? plain.patientReleaseSnapshots.length : 0,
      signedAt: plain.signedAt,
      signingVersion: plain.signingVersion,
      releasedToPatientAt: plain.releasedToPatientAt,
      replacesPrescriptionId: plain.replacesPrescriptionId,
      supersededByPrescriptionId: plain.supersededByPrescriptionId,
      cancelledAt: plain.cancelledAt,
      enteredInErrorAt: plain.enteredInErrorAt,
      createdBy: plain.createdBy,
      updatedBy: plain.updatedBy,
      version: plain.version,
      createdAt: plain.createdAt,
      updatedAt: plain.updatedAt,
    };
  }

  // Clinical dentist view: preserve full clinical fields, strip privateClinicalNotes unless authoring dentist explicitly selected it
  if (!isAuthoringDentist) {
    delete plain.privateClinicalNotes;
  }
  return plain;
}

function redactAuditSnapshot(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  return transformPrivateFields(obj, true);
}

module.exports = {
  ELIGIBLE_APPOINTMENT_STATUSES,
  INELIGIBLE_TREATMENT_STATUSES,
  INELIGIBLE_SESSION_STATUSES,
  resolvePrescriptionActor,
  validateClinicalEncounterForPrescription,
  authorizeDraftMutation,
  dentistHasClinicalCareForPatient,
  transformPrivateFields,
  sanitizePrescriptionForRole,
  redactAuditSnapshot,
};
