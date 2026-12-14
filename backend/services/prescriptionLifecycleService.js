const crypto = require('crypto');
const mongoose = require('mongoose');
const Prescription = require('../models/Prescription');
const Patient = require('../models/Patient');
const medicineService = require('./medicineService');
const { validateEmbeddedMedicineItem } = require('../validators/prescriptionValidator');
const { AMENDMENT_TYPES, PRESCRIPTION_LIMITS } = require('../utils/prescriptionConstants');
const { normalizeWhitespace } = require('../utils/prescriptionNormalization');
const {
  canSignPrescription,
  canAmendPrescription,
  canSupersedePrescription,
  canInvalidatePrescription,
  canReleasePrescription,
} = require('../utils/prescriptionStatusTransitions');
const {
  isPlainObject,
  isValidObjectId,
  isBoundedString,
  isBoundedArray,
  hasDuplicateMedicineInstructions,
  findObjectAllowlistViolation,
} = require('../utils/prescriptionValidationUtils');
const {
  httpError,
  toPlain,
  withCatalogueTransaction,
} = require('../utils/prescriptionServiceHelpers');
const {
  resolvePrescriptionActor,
  validateClinicalEncounterForPrescription,
  authorizeDraftMutation,
  sanitizePrescriptionForRole,
  transformPrivateFields,
} = require('../utils/prescriptionAccessUtils');
const {
  DRAFT_EDITABLE_CLINICAL_FIELDS,
  SERVER_CONTROLLED_PRESCRIPTION_FIELDS,
  buildPrescriptionFilterByIdentifier,
  assertExpectedVersionMatch,
  validateClinicalHeaderInputs,
  applyClinicalHeaderFields,
  buildNormalizedMedicineItem,
  recordPrescriptionAudit,
  authorizeSignedLifecycleDentist,
} = require('../utils/prescriptionDomainUtils');

function normalizeCompositionForCompare(comp) {
  if (!Array.isArray(comp) || comp.length === 0) return [];
  return comp.map((c) => ({
    ingredientName: String(c?.ingredientName || '').trim(),
    strengthDescription: String(c?.strengthDescription || '').trim(),
  }));
}

function hasFormulationDrift(storedSnapshot, currentSnapshot) {
  const s = storedSnapshot || {};
  const c = currentSnapshot || {};
  const textKeys = ['medicineName', 'genericName', 'brandName', 'manufacturer', 'dosageForm', 'strength'];
  for (const key of textKeys) {
    if ((s[key] ?? '') !== (c[key] ?? '')) {
      return true;
    }
  }
  return (
    JSON.stringify(normalizeCompositionForCompare(s.composition)) !==
    JSON.stringify(normalizeCompositionForCompare(c.composition))
  );
}

function buildAuthoritativeSigningSnapshot(rx, patient, dentist, signedAt, nextSigningVersion) {
  const plainMedicines = (Array.isArray(rx.medicines) ? rx.medicines : []).map((m) =>
    transformPrivateFields(toPlain(m))
  );

  const snapshot = {
    prescriptionId: rx.prescriptionId,
    prescriptionDate: rx.prescriptionDate,
    patientIdentity: {
      patientId: patient.patientId,
      fullName: patient.fullName,
    },
    dentistIdentity: {
      dentistId: dentist.dentistId,
      fullName: dentist.fullName,
      ...(dentist.licenseNumber ? { licenseNumber: dentist.licenseNumber } : {}),
      ...(dentist.specialization ? { specialization: dentist.specialization } : {}),
    },
    medicines: plainMedicines,
    signedAt,
    signingVersion: nextSigningVersion,
  };

  const optionalClinicalFields = [
    'diagnosisSummary',
    'patientInstructions',
    'dietaryInstructions',
    'precautionInstructions',
    'followUpDate',
    'followUpInstructions',
  ];
  for (const field of optionalClinicalFields) {
    if (rx[field] !== undefined && rx[field] !== null && rx[field] !== '') {
      snapshot[field] = rx[field];
    }
  }

  return snapshot;
}

async function verifyAndBuildSigningState(rx, verifiedActor, session) {
  const { patient } = await validateClinicalEncounterForPrescription(
    {
      patientId: rx.patientId,
      appointmentId: rx.appointmentId,
      treatmentId: rx.treatmentId,
      treatmentSessionId: rx.treatmentSessionId,
      diagnosisIds: rx.diagnosisIds,
    },
    verifiedActor.dentist,
    session
  );

  if (!Array.isArray(rx.medicines) || rx.medicines.length === 0) {
    throw httpError('Cannot sign an empty prescription without at least one verified medicine item.', 409);
  }

  if (
    !rx.allergyReview ||
    rx.allergyReview.status !== 'reviewed' ||
    !rx.allergyReview.reviewedBy ||
    !rx.allergyReview.reviewedAt
  ) {
    throw httpError(
      'Prescription cannot be signed until clinical allergy review status is explicitly marked reviewed.',
      409
    );
  }

  // Sequential verification inside MongoDB transaction against live catalogue & formulation drift
  for (let i = 0; i < rx.medicines.length; i += 1) {
    const item = rx.medicines[i];
    const resolved = await medicineService.resolveMedicineForPrescription(item.medicineId, {
      actor: verifiedActor,
      session,
      route: item.route,
    });
    if (hasFormulationDrift(item.medicineSnapshot, resolved.medicineSnapshot)) {
      throw httpError(
        `Medicine catalogue formulation changed since draft capture for '${item.medicineSnapshot?.medicineName || item.medicineId}'. Refresh the draft medicine item before signing.`,
        409
      );
    }
  }

  if (hasDuplicateMedicineInstructions(rx.medicines)) {
    throw httpError('Duplicate identical medicine instructions are not permitted when signing.', 409);
  }

  const signedAt = new Date();
  const nextSigningVersion = rx.version + 1;
  const signingSnapshot = buildAuthoritativeSigningSnapshot(
    rx,
    patient,
    verifiedActor.dentist,
    signedAt,
    nextSigningVersion
  );

  rx.status = 'signed';
  rx.signedBy = verifiedActor._id;
  rx.signedAt = signedAt;
  rx.signingVersion = nextSigningVersion;
  rx.signingSnapshot = signingSnapshot;
  rx.updatedBy = verifiedActor._id;

  return { patient, signedAt, nextSigningVersion };
}

function validateSignPayload(payload, allowSupersessionReason = false) {
  if (!isPlainObject(payload)) {
    throw httpError('Signing payload must be a plain JSON object.', 400);
  }
  const allowedFields = allowSupersessionReason
    ? ['version', 'originalVersion', 'confirmClinicalReview', 'supersessionReason']
    : ['version', 'confirmClinicalReview'];
  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields,
    serverControlledFields: SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter(
      (f) => f !== 'version' && !(allowSupersessionReason && f === 'supersessionReason')
    ).concat(['patientIdentity', 'dentistIdentity', 'performedBy', 'patientId']),
    context: allowSupersessionReason ? 'signReplacementPrescription payload' : 'signPrescription payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (payload.confirmClinicalReview !== undefined && payload.confirmClinicalReview !== true) {
    throw httpError('confirmClinicalReview must be boolean true when provided.', 400);
  }
  if (allowSupersessionReason) {
    if (
      typeof payload.originalVersion !== 'number' ||
      !Number.isSafeInteger(payload.originalVersion) ||
      payload.originalVersion < 0
    ) {
      throw httpError(
        'originalVersion must be a non-negative integer when signing a replacement prescription.',
        400
      );
    }
    if (
      payload.supersessionReason !== undefined &&
      !isBoundedString(payload.supersessionReason, { min: 1, max: PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX })
    ) {
      throw httpError(
        `supersessionReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX} characters.`,
        400
      );
    }
  }
}

/**
 * 15. Clinically sign an authorized draft prescription with immutable signing snapshot generation.
 */
async function signPrescription(identifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);
  validateSignPayload(payload, false);

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (rx.replacesPrescriptionId) {
      throw httpError(
        'Replacement drafts must be signed via signReplacementPrescription to supersede the original prescription atomically.',
        409
      );
    }
    if (!canSignPrescription(rx.status).allowed) {
      throw httpError(canSignPrescription(rx.status).message, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeDraftMutation(rx, verifiedActor, session);

    const prevPlain = sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: false });
    await verifyAndBuildSigningState(rx, verifiedActor, session);
    await rx.save({ session });

    const nextPlain = sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: false });
    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: rx._id,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'sign',
        actor: verifiedActor,
        changedFields: ['status', 'signedBy', 'signedAt', 'signingVersion', 'signingSnapshot'],
        previousValues: { status: prevPlain.status, signingVersion: prevPlain.signingVersion },
        newValues: {
          status: nextPlain.status,
          signedBy: nextPlain.signedBy,
          signedAt: nextPlain.signedAt,
          signingVersion: nextPlain.signingVersion,
        },
      },
      session
    );

    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: true });
  }, options.session);
}

/**
 * 16. Append an immutable clinical or administrative amendment to a signed prescription.
 */
async function addPrescriptionAmendment(identifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);

  if (!isPlainObject(payload)) {
    throw httpError('Amendment payload must be a plain JSON object.', 400);
  }
  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: [
      'version',
      'amendmentType',
      'reason',
      'clarificationText',
      'relatedPrescriptionId',
      'isPatientFacing',
      'patientFacingText',
    ],
    serverControlledFields: SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter((f) => f !== 'version').concat([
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
    ]),
    context: 'addPrescriptionAmendment payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (typeof payload.amendmentType !== 'string' || !AMENDMENT_TYPES.includes(payload.amendmentType)) {
    throw httpError(`amendmentType must be one of: ${AMENDMENT_TYPES.join(', ')}.`, 400);
  }
  if (!isBoundedString(payload.reason, { min: 1, max: PRESCRIPTION_LIMITS.AMENDMENT_REASON_MAX })) {
    throw httpError(`reason is required and cannot exceed ${PRESCRIPTION_LIMITS.AMENDMENT_REASON_MAX} characters.`, 400);
  }
  if (!isBoundedString(payload.clarificationText, { min: 1, max: PRESCRIPTION_LIMITS.AMENDMENT_CLARIFICATION_MAX })) {
    throw httpError(
      `clarificationText is required and cannot exceed ${PRESCRIPTION_LIMITS.AMENDMENT_CLARIFICATION_MAX} characters.`,
      400
    );
  }
  if (payload.relatedPrescriptionId !== undefined && !isValidObjectId(payload.relatedPrescriptionId)) {
    throw httpError('relatedPrescriptionId must be a valid MongoDB ObjectId.', 400);
  }
  if (payload.amendmentType === 'replacement_reference' && !payload.relatedPrescriptionId) {
    throw httpError('relatedPrescriptionId is required when amendmentType is replacement_reference.', 400);
  }
  if (payload.isPatientFacing !== undefined && typeof payload.isPatientFacing !== 'boolean') {
    throw httpError('isPatientFacing must be a boolean when provided.', 400);
  }
  if (
    payload.patientFacingText !== undefined &&
    !isBoundedString(payload.patientFacingText, {
      min: 0,
      max: PRESCRIPTION_LIMITS.AMENDMENT_CLARIFICATION_MAX,
      allowEmpty: true,
    })
  ) {
    throw httpError(
      `patientFacingText must be a string up to ${PRESCRIPTION_LIMITS.AMENDMENT_CLARIFICATION_MAX} characters.`,
      400
    );
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (!canAmendPrescription(rx.status).allowed) {
      throw httpError(canAmendPrescription(rx.status).message, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeSignedLifecycleDentist(rx, verifiedActor, session);

    if ((rx.amendments || []).length >= PRESCRIPTION_LIMITS.MAX_AMENDMENTS) {
      throw httpError(`A prescription cannot exceed ${PRESCRIPTION_LIMITS.MAX_AMENDMENTS} amendments.`, 400);
    }

    if (payload.relatedPrescriptionId !== undefined) {
      if (String(payload.relatedPrescriptionId) === String(rx._id)) {
        throw httpError('Amendment relatedPrescriptionId cannot self-reference this prescription.', 400);
      }
      const relatedRx = await Prescription.findById(payload.relatedPrescriptionId)
        .select('patientId status')
        .session(session)
        .lean();
      if (!relatedRx) {
        throw httpError('Referenced relatedPrescriptionId was not found.', 404);
      }
      if (String(relatedRx.patientId) !== String(rx.patientId)) {
        throw httpError('Amendment relatedPrescriptionId must belong to the same patient.', 400);
      }
    }

    const cleanReason = normalizeWhitespace(payload.reason);
    const cleanClarification = normalizeWhitespace(payload.clarificationText);
    const cleanPatientFacingText =
      payload.patientFacingText !== undefined ? normalizeWhitespace(payload.patientFacingText) : undefined;
    const isPatientFacing = payload.isPatientFacing === true;

    const newAmendment = {
      amendmentId: `AMD-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`,
      amendmentType: payload.amendmentType,
      reason: cleanReason,
      clarificationText: cleanClarification,
      authoredBy: verifiedActor._id,
      authoredAt: new Date(),
      originalSigningVersion: rx.signingVersion,
      ...(payload.relatedPrescriptionId
        ? { relatedPrescriptionId: new mongoose.Types.ObjectId(String(payload.relatedPrescriptionId)) }
        : {}),
      isPatientFacing,
      ...(cleanPatientFacingText ? { patientFacingText: cleanPatientFacingText } : {}),
    };

    rx.amendments.push(newAmendment);
    rx.updatedBy = verifiedActor._id;
    await rx.save({ session });

    await recordPrescriptionAudit(
      {
        entityType: 'PrescriptionAmendment',
        entityId: rx._id,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'amend',
        actor: verifiedActor,
        reason: cleanReason,
        changedFields: ['amendments'],
        newValues: newAmendment,
      },
      session
    );

    const isAuthor = String(rx.dentistId) === String(verifiedActor.dentist._id);
    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: isAuthor });
  }, options.session);
}

/**
 * 17. Create a draft replacement prescription referencing an existing signed prescription without
 * prematurely superseding the active signed prescription until signing completes.
 */
async function createReplacementPrescription(originalIdentifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(originalIdentifier);

  if (!isPlainObject(payload)) {
    throw httpError('Replacement prescription payload must be a plain JSON object.', 400);
  }
  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: [
      'version',
      'supersessionReason',
      'appointmentId',
      'treatmentId',
      'treatmentSessionId',
      ...DRAFT_EDITABLE_CLINICAL_FIELDS,
      'medicines',
    ],
    serverControlledFields: SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter(
      (f) => f !== 'version' && f !== 'supersessionReason'
    ).concat(['patientId']),
    context: 'createReplacementPrescription payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (!isBoundedString(payload.supersessionReason, { min: 1, max: PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX })) {
    throw httpError(
      `supersessionReason is required and cannot exceed ${PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX} characters.`,
      400
    );
  }
  for (const encField of ['appointmentId', 'treatmentId', 'treatmentSessionId']) {
    if (payload[encField] !== undefined && !isValidObjectId(payload[encField])) {
      throw httpError(`${encField} must be a valid MongoDB ObjectId.`, 400);
    }
  }
  validateClinicalHeaderInputs(payload);

  if (payload.medicines !== undefined) {
    if (!isBoundedArray(payload.medicines, { min: 0, max: PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES })) {
      throw httpError(
        `medicines must be an array of at most ${PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES} items.`,
        400
      );
    }
    for (let i = 0; i < payload.medicines.length; i += 1) {
      try {
        validateEmbeddedMedicineItem(payload.medicines[i], { partial: false, label: `medicines[${i}]` });
      } catch (err) {
        throw httpError(err.message, 400);
      }
    }
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const original = await Prescription.findOne(idFilter).session(session);
    if (!original) throw httpError('Original prescription not found.', 404);

    if (!canSupersedePrescription(original.status).allowed) {
      throw httpError(canSupersedePrescription(original.status).message, 409);
    }
    assertExpectedVersionMatch(original, payload.version);

    await authorizeSignedLifecycleDentist(original, verifiedActor, session);

    const existingActiveReplacement = await Prescription.findOne({
      replacesPrescriptionId: original._id,
      status: { $in: ['draft', 'signed'] },
    })
      .select('_id prescriptionId status')
      .session(session)
      .lean();
    if (existingActiveReplacement) {
      throw httpError(
        `An active replacement prescription (${existingActiveReplacement.prescriptionId}, status '${existingActiveReplacement.status}') already exists for this prescription.`,
        409
      );
    }

    const hasExplicitEncounter =
      payload.appointmentId !== undefined ||
      payload.treatmentId !== undefined ||
      payload.treatmentSessionId !== undefined;
    const isTransferredCare =
      String(original.dentistId) !== String(verifiedActor.dentist._id) && Boolean(original.treatmentId);
    const appointmentId = hasExplicitEncounter
      ? payload.appointmentId
        ? new mongoose.Types.ObjectId(String(payload.appointmentId))
        : undefined
      : isTransferredCare
        ? undefined
        : original.appointmentId;
    const treatmentId = hasExplicitEncounter
      ? payload.treatmentId
        ? new mongoose.Types.ObjectId(String(payload.treatmentId))
        : undefined
      : original.treatmentId;
    const treatmentSessionId = hasExplicitEncounter
      ? payload.treatmentSessionId
        ? new mongoose.Types.ObjectId(String(payload.treatmentSessionId))
        : undefined
      : isTransferredCare
        ? undefined
        : original.treatmentSessionId;

    const effectiveDiagnosisIds =
      payload.diagnosisIds !== undefined
        ? payload.diagnosisIds
        : !hasExplicitEncounter && original.diagnosisIds
          ? original.diagnosisIds.map((id) => String(id))
          : undefined;

    await validateClinicalEncounterForPrescription(
      {
        patientId: original.patientId,
        appointmentId,
        treatmentId,
        treatmentSessionId,
        diagnosisIds: effectiveDiagnosisIds,
      },
      verifiedActor.dentist,
      session
    );

    const sourceMedicines =
      payload.medicines !== undefined
        ? payload.medicines
        : (original.medicines || []).map((item) => {
            const p = toPlain(item);
            return {
              medicineId: String(p.medicineId),
              dose: p.dose,
              route: p.route,
              ...(p.routeInstructions !== undefined ? { routeInstructions: p.routeInstructions } : {}),
              frequency: p.frequency,
              ...(p.duration !== undefined ? { duration: p.duration } : {}),
              ...(p.quantity !== undefined ? { quantity: p.quantity } : {}),
              ...(p.quantityUnit !== undefined ? { quantityUnit: p.quantityUnit } : {}),
              ...(p.foodTiming !== undefined ? { foodTiming: p.foodTiming } : {}),
              ...(p.foodTimingInstructions !== undefined
                ? { foodTimingInstructions: p.foodTimingInstructions }
                : {}),
              ...(p.startDate ? { startDate: new Date(p.startDate).toISOString() } : {}),
              ...(p.endDate ? { endDate: new Date(p.endDate).toISOString() } : {}),
              ...(p.specialInstructions !== undefined ? { specialInstructions: p.specialInstructions } : {}),
              ...(p.precautions !== undefined ? { precautions: p.precautions } : {}),
              ...(p.asNeededInstructions !== undefined ? { asNeededInstructions: p.asNeededInstructions } : {}),
              ...(p.maximumUseInstructions !== undefined
                ? { maximumUseInstructions: p.maximumUseInstructions }
                : {}),
              ...(p.sequenceOrder !== undefined ? { sequenceOrder: p.sequenceOrder } : {}),
            };
          });

    const builtMedicines = [];
    for (let i = 0; i < sourceMedicines.length; i += 1) {
      const rawItem = sourceMedicines[i];
      const resolved = await medicineService.resolveMedicineForPrescription(rawItem.medicineId, {
        actor,
        session,
        route: rawItem.route,
      });
      builtMedicines.push(buildNormalizedMedicineItem(rawItem, resolved.medicineSnapshot));
    }
    if (hasDuplicateMedicineInstructions(builtMedicines)) {
      throw httpError('Duplicate identical medicine instructions are not permitted in the replacement prescription.', 400);
    }

    const cleanReason = normalizeWhitespace(payload.supersessionReason);
    const replacementDoc = new Prescription({
      patientId: original.patientId,
      dentistId: verifiedActor.dentist._id,
      ...(appointmentId ? { appointmentId } : {}),
      ...(treatmentId ? { treatmentId } : {}),
      ...(treatmentSessionId ? { treatmentSessionId } : {}),
      prescriptionDate: new Date(),
      allergyReview: { status: 'not_reviewed' },
      medicines: builtMedicines,
      status: 'draft',
      replacesPrescriptionId: original._id,
      supersessionReason: cleanReason,
      createdBy: verifiedActor._id,
      updatedBy: verifiedActor._id,
    });

    const inheritedHeader = {
      prescriptionTitle: original.prescriptionTitle,
      chiefComplaint: original.chiefComplaint,
      diagnosisSummary: original.diagnosisSummary,
      ...(effectiveDiagnosisIds !== undefined ? { diagnosisIds: effectiveDiagnosisIds } : {}),
      patientInstructions: original.patientInstructions,
      dietaryInstructions: original.dietaryInstructions,
      precautionInstructions: original.precautionInstructions,
      ...(original.followUpDate ? { followUpDate: new Date(original.followUpDate).toISOString() } : {}),
      followUpInstructions: original.followUpInstructions,
    };
    const mergedClinicalPayload = {};
    for (const field of DRAFT_EDITABLE_CLINICAL_FIELDS) {
      if (field === 'privateClinicalNotes') {
        if (payload.privateClinicalNotes !== undefined) {
          mergedClinicalPayload.privateClinicalNotes = payload.privateClinicalNotes;
        }
        continue;
      }
      if (payload[field] !== undefined) {
        mergedClinicalPayload[field] = payload[field];
      } else if (inheritedHeader[field] !== undefined) {
        mergedClinicalPayload[field] = inheritedHeader[field];
      }
    }
    applyClinicalHeaderFields(replacementDoc, mergedClinicalPayload);

    await replacementDoc.save({ session });

    const createdPlain = sanitizePrescriptionForRole(replacementDoc, 'dentist', { isAuthoringDentist: true });
    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: replacementDoc._id,
        prescriptionId: replacementDoc._id,
        patientId: replacementDoc.patientId,
        action: 'create',
        actor: verifiedActor,
        reason: cleanReason,
        changedFields: ['replacesPrescriptionId', 'status', 'medicines'],
        newValues: createdPlain,
      },
      session
    );

    return createdPlain;
  }, options.session);
}

/**
 * 18. Atomically sign a replacement prescription draft and mark the replaced signed prescription
 * as superseded inside the same transaction.
 */
async function signReplacementPrescription(replacementIdentifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(replacementIdentifier);
  validateSignPayload(payload, true);

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const replacement = await Prescription.findOne(idFilter).session(session);
    if (!replacement) throw httpError('Replacement prescription not found.', 404);

    if (!replacement.replacesPrescriptionId) {
      throw httpError(
        'This prescription is not a replacement draft. Use signPrescription instead.',
        409
      );
    }
    if (!canSignPrescription(replacement.status).allowed) {
      throw httpError(canSignPrescription(replacement.status).message, 409);
    }
    assertExpectedVersionMatch(replacement, payload.version);

    await authorizeDraftMutation(replacement, verifiedActor, session);

    const original = await Prescription.findById(replacement.replacesPrescriptionId).session(session);
    if (!original) throw httpError('Original prescription targeted for replacement was not found.', 404);

    if (String(original.patientId) !== String(replacement.patientId)) {
      throw httpError('Replacement and original prescriptions must belong to the same patient.', 409);
    }
    if (!canSupersedePrescription(original.status).allowed) {
      throw httpError(
        `Original prescription '${original.prescriptionId}' is '${original.status}' and can no longer be superseded.`,
        409
      );
    }
    if (original.supersededByPrescriptionId) {
      throw httpError('Original prescription has already been superseded.', 409);
    }
    assertExpectedVersionMatch(original, payload.originalVersion);

    await authorizeSignedLifecycleDentist(original, verifiedActor, session);

    const reason = normalizeWhitespace(payload.supersessionReason || replacement.supersessionReason || '');
    if (!reason) {
      throw httpError('A valid non-empty supersessionReason is required to sign a replacement prescription.', 400);
    }

    const repPrev = sanitizePrescriptionForRole(replacement, 'dentist', { isAuthoringDentist: false });
    const origPrev = sanitizePrescriptionForRole(original, 'dentist', { isAuthoringDentist: false });

    const { signedAt } = await verifyAndBuildSigningState(replacement, verifiedActor, session);
    replacement.supersessionReason = reason;
    await replacement.save({ session });

    original.status = 'superseded';
    original.supersessionReason = reason;
    original.supersededByPrescriptionId = replacement._id;
    original.supersededAt = signedAt;
    original.supersededBy = verifiedActor._id;
    original.updatedBy = verifiedActor._id;
    await original.save({ session });

    const repNext = sanitizePrescriptionForRole(replacement, 'dentist', { isAuthoringDentist: false });
    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: replacement._id,
        prescriptionId: replacement._id,
        patientId: replacement.patientId,
        action: 'sign',
        actor: verifiedActor,
        reason,
        changedFields: ['status', 'signedBy', 'signedAt', 'signingVersion', 'signingSnapshot'],
        previousValues: { status: repPrev.status, signingVersion: repPrev.signingVersion },
        newValues: {
          status: repNext.status,
          signedBy: repNext.signedBy,
          signedAt: repNext.signedAt,
          signingVersion: repNext.signingVersion,
          replacesPrescriptionId: replacement.replacesPrescriptionId,
        },
      },
      session
    );

    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: original._id,
        prescriptionId: original._id,
        patientId: original.patientId,
        action: 'supersede',
        actor: verifiedActor,
        reason,
        changedFields: [
          'status',
          'supersessionReason',
          'supersededByPrescriptionId',
          'supersededAt',
          'supersededBy',
        ],
        previousValues: { status: origPrev.status },
        newValues: {
          status: original.status,
          supersededByPrescriptionId: original.supersededByPrescriptionId,
          supersededAt: original.supersededAt,
        },
      },
      session
    );

    const result = sanitizePrescriptionForRole(replacement, 'dentist', { isAuthoringDentist: true });
    result.supersededPrescription = {
      _id: original._id,
      prescriptionId: original.prescriptionId,
      status: original.status,
      version: original.version,
      supersededByPrescriptionId: original.supersededByPrescriptionId,
      supersededAt: original.supersededAt,
    };
    return result;
  }, options.session);
}

/**
 * 19. Mark an erroneously signed prescription as entered_in_error while preserving its signing history.
 */
async function markPrescriptionEnteredInError(identifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);

  if (!isPlainObject(payload)) {
    throw httpError('Entered-in-error payload must be a plain JSON object.', 400);
  }
  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: ['version', 'enteredInErrorReason'],
    serverControlledFields: SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter(
      (f) => f !== 'version' && f !== 'enteredInErrorReason'
    ),
    context: 'markPrescriptionEnteredInError payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (!isBoundedString(payload.enteredInErrorReason, { min: 1, max: PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX })) {
    throw httpError(
      `enteredInErrorReason is required and cannot exceed ${PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX} characters.`,
      400
    );
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (!canInvalidatePrescription(rx.status).allowed) {
      throw httpError(canInvalidatePrescription(rx.status).message, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeSignedLifecycleDentist(rx, verifiedActor, session);

    const cleanReason = normalizeWhitespace(payload.enteredInErrorReason);
    const prevStatus = rx.status;
    rx.status = 'entered_in_error';
    rx.enteredInErrorReason = cleanReason;
    rx.enteredInErrorBy = verifiedActor._id;
    rx.enteredInErrorAt = new Date();
    rx.updatedBy = verifiedActor._id;
    await rx.save({ session });

    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: rx._id,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'enter_in_error',
        actor: verifiedActor,
        reason: cleanReason,
        changedFields: ['status', 'enteredInErrorReason', 'enteredInErrorBy', 'enteredInErrorAt'],
        previousValues: { status: prevStatus },
        newValues: {
          status: rx.status,
          enteredInErrorBy: rx.enteredInErrorBy,
          enteredInErrorAt: rx.enteredInErrorAt,
        },
      },
      session
    );

    const isAuthor = String(rx.dentistId) === String(verifiedActor.dentist._id);
    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: isAuthor });
  }, options.session);
}

/**
 * 20. Explicitly publish a sanitized patient-facing release snapshot from a signed prescription.
 */
async function releasePrescription(identifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);

  if (!isPlainObject(payload)) {
    throw httpError('Release payload must be a plain JSON object.', 400);
  }
  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: ['version', 'releaseReason'],
    serverControlledFields: SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter((f) => f !== 'version').concat([
      'releaseId',
      'releaseVersion',
      'releasedBy',
      'releasedAt',
      'sourceSigningVersion',
      'sourceAmendmentVersion',
      'patientFacingSnapshot',
    ]),
    context: 'releasePrescription payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (!isBoundedString(payload.releaseReason, { min: 1, max: PRESCRIPTION_LIMITS.RELEASE_REASON_MAX })) {
    throw httpError(
      `releaseReason is required and cannot exceed ${PRESCRIPTION_LIMITS.RELEASE_REASON_MAX} characters.`,
      400
    );
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (!canReleasePrescription(rx.status).allowed) {
      throw httpError(canReleasePrescription(rx.status).message, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeSignedLifecycleDentist(rx, verifiedActor, session);

    const patient = await Patient.findById(rx.patientId).select('isActive').session(session).lean();
    if (!patient || !patient.isActive) {
      throw httpError('Cannot release prescription to an inactive patient.', 409);
    }

    const existingReleases = Array.isArray(rx.patientReleaseSnapshots) ? rx.patientReleaseSnapshots : [];
    if (existingReleases.length >= PRESCRIPTION_LIMITS.MAX_RELEASE_SNAPSHOTS) {
      throw httpError(
        `A prescription cannot exceed ${PRESCRIPTION_LIMITS.MAX_RELEASE_SNAPSHOTS} patient releases.`,
        400
      );
    }

    const patientFacingAmendments = (rx.amendments || []).filter((a) => a.isPatientFacing === true);
    const currentSourceAmendmentVersion = patientFacingAmendments.length;
    if (existingReleases.length > 0) {
      const latestRelease = existingReleases[existingReleases.length - 1];
      if (
        latestRelease.sourceSigningVersion === rx.signingVersion &&
        (latestRelease.sourceAmendmentVersion ?? 0) === currentSourceAmendmentVersion
      ) {
        throw httpError(
          'Prescription already has an active release for the current signed snapshot and patient-facing amendments.',
          409
        );
      }
    }

    const baseSnap = toPlain(rx.signingSnapshot) || {};
    const safeMedicines = (Array.isArray(baseSnap.medicines) ? baseSnap.medicines : []).map((m) =>
      transformPrivateFields({
        _id: m._id,
        medicineId: m.medicineId,
        medicineSnapshot: m.medicineSnapshot,
        dose: m.dose,
        route: m.route,
        ...(m.routeInstructions !== undefined ? { routeInstructions: m.routeInstructions } : {}),
        frequency: m.frequency,
        ...(m.duration !== undefined ? { duration: m.duration } : {}),
        ...(m.quantity !== undefined ? { quantity: m.quantity } : {}),
        ...(m.quantityUnit !== undefined ? { quantityUnit: m.quantityUnit } : {}),
        ...(m.foodTiming !== undefined ? { foodTiming: m.foodTiming } : {}),
        ...(m.foodTimingInstructions !== undefined
          ? { foodTimingInstructions: m.foodTimingInstructions }
          : {}),
        ...(m.startDate ? { startDate: m.startDate } : {}),
        ...(m.endDate ? { endDate: m.endDate } : {}),
        ...(m.specialInstructions !== undefined ? { specialInstructions: m.specialInstructions } : {}),
        ...(m.precautions !== undefined ? { precautions: m.precautions } : {}),
        ...(m.asNeededInstructions !== undefined ? { asNeededInstructions: m.asNeededInstructions } : {}),
        ...(m.maximumUseInstructions !== undefined
          ? { maximumUseInstructions: m.maximumUseInstructions }
          : {}),
        ...(m.sequenceOrder !== undefined ? { sequenceOrder: m.sequenceOrder } : {}),
      })
    );

    const patientFacingSnapshot = transformPrivateFields({
      prescriptionId: baseSnap.prescriptionId || rx.prescriptionId,
      prescriptionDate: baseSnap.prescriptionDate || rx.prescriptionDate,
      ...(rx.prescriptionTitle ? { prescriptionTitle: rx.prescriptionTitle } : {}),
      patientIdentity: baseSnap.patientIdentity,
      dentistIdentity: baseSnap.dentistIdentity,
      medicines: safeMedicines,
      ...(baseSnap.diagnosisSummary ? { diagnosisSummary: baseSnap.diagnosisSummary } : {}),
      ...(baseSnap.patientInstructions ? { patientInstructions: baseSnap.patientInstructions } : {}),
      ...(baseSnap.dietaryInstructions ? { dietaryInstructions: baseSnap.dietaryInstructions } : {}),
      ...(baseSnap.precautionInstructions ? { precautionInstructions: baseSnap.precautionInstructions } : {}),
      ...(baseSnap.followUpDate ? { followUpDate: baseSnap.followUpDate } : {}),
      ...(baseSnap.followUpInstructions ? { followUpInstructions: baseSnap.followUpInstructions } : {}),
      signedAt: baseSnap.signedAt || rx.signedAt,
      signingVersion: baseSnap.signingVersion ?? rx.signingVersion,
      patientFacingAmendments: patientFacingAmendments.map((a) => ({
        amendmentId: a.amendmentId,
        amendmentType: a.amendmentType,
        clarificationText: a.patientFacingText || a.clarificationText,
        authoredAt: a.authoredAt,
        originalSigningVersion: a.originalSigningVersion,
        ...(a.relatedPrescriptionId ? { relatedPrescriptionId: a.relatedPrescriptionId } : {}),
      })),
    });

    const releasedAt = new Date();
    const cleanReason = normalizeWhitespace(payload.releaseReason);
    const releaseEntry = {
      releaseId: `REL-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`,
      releaseVersion: existingReleases.length + 1,
      releasedBy: verifiedActor._id,
      releasedAt,
      releaseReason: cleanReason,
      sourceSigningVersion: rx.signingVersion,
      sourceAmendmentVersion: currentSourceAmendmentVersion,
      patientFacingSnapshot,
    };

    rx.patientReleaseSnapshots.push(releaseEntry);
    rx.releasedToPatientAt = releasedAt;
    rx.lastReleasedBy = verifiedActor._id;
    rx.updatedBy = verifiedActor._id;
    await rx.save({ session });

    await recordPrescriptionAudit(
      {
        entityType: 'PrescriptionRelease',
        entityId: rx._id,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'release',
        actor: verifiedActor,
        reason: cleanReason,
        changedFields: ['patientReleaseSnapshots', 'releasedToPatientAt', 'lastReleasedBy'],
        newValues: {
          releaseId: releaseEntry.releaseId,
          releaseVersion: releaseEntry.releaseVersion,
          sourceSigningVersion: releaseEntry.sourceSigningVersion,
          sourceAmendmentVersion: releaseEntry.sourceAmendmentVersion,
        },
      },
      session
    );

    const isAuthor = String(rx.dentistId) === String(verifiedActor.dentist._id);
    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: isAuthor });
  }, options.session);
}

module.exports = {
  signPrescription,
  addPrescriptionAmendment,
  createReplacementPrescription,
  signReplacementPrescription,
  markPrescriptionEnteredInError,
  releasePrescription,
};
