const Prescription = require('../models/Prescription');
const Treatment = require('../models/Treatment');
const { PDF_DISPOSITIONS } = require('../utils/prescriptionConstants');
const { isPlainObject, isValidPrescriptionIdentifier } = require('../utils/prescriptionValidationUtils');
const { httpError, toPlain } = require('../utils/prescriptionServiceHelpers');
const {
  INELIGIBLE_TREATMENT_STATUSES,
  resolvePrescriptionActor,
  transformPrivateFields,
} = require('../utils/prescriptionAccessUtils');
const { buildPrescriptionFilterByIdentifier } = require('../utils/prescriptionDomainUtils');
const { renderPrescriptionPdfBuffer } = require('../utils/prescriptionPdfTemplate');

function buildPrescriptionPdfFilename(prescriptionId, { patientCopy = false } = {}) {
  const clean = String(prescriptionId || '')
    .trim()
    .toUpperCase();
  if (!/^DENT-RX-\d{6,}$/.test(clean)) {
    throw httpError('Prescription public identifier is invalid for PDF filename generation.', 409);
  }
  return patientCopy ? `patient-prescription-${clean}.pdf` : `prescription-${clean}.pdf`;
}

function validatePdfSnapshot(snapshot, { requireMedicines = true } = {}) {
  if (!isPlainObject(snapshot)) {
    throw httpError('Required prescription snapshot is missing or malformed.', 409);
  }
  if (!snapshot.prescriptionId || !/^DENT-RX-\d{6,}$/i.test(String(snapshot.prescriptionId).trim())) {
    throw httpError('Prescription snapshot is missing a valid prescriptionId.', 409);
  }
  if (!isPlainObject(snapshot.patientIdentity) || !snapshot.patientIdentity.fullName) {
    throw httpError('Prescription snapshot is missing required patient identity.', 409);
  }
  if (!isPlainObject(snapshot.dentistIdentity) || !snapshot.dentistIdentity.fullName) {
    throw httpError('Prescription snapshot is missing required dentist identity.', 409);
  }
  if (requireMedicines && (!Array.isArray(snapshot.medicines) || snapshot.medicines.length === 0)) {
    throw httpError('Prescription snapshot must include at least one medicine item.', 409);
  }
  if (requireMedicines) {
    for (let i = 0; i < snapshot.medicines.length; i += 1) {
      const item = snapshot.medicines[i];
      if (!isPlainObject(item) || !isPlainObject(item.medicineSnapshot) || !item.medicineSnapshot.medicineName) {
        throw httpError(`Prescription snapshot medicine[${i}] is missing historical medicine details.`, 409);
      }
      if (!isPlainObject(item.dose) || !item.route || !isPlainObject(item.frequency)) {
        throw httpError(`Prescription snapshot medicine[${i}] is missing required dose/route/frequency instructions.`, 409);
      }
    }
  }
}

function resolveClinicalStatusNotice(rx, replacementPublicId = null) {
  if (rx.status === 'superseded') {
    return {
      severity: 'warning',
      title: 'SUPERSEDED – HISTORICAL RECORD ONLY (NOT CURRENTLY VALID)',
      message: replacementPublicId
        ? `This prescription was superseded by ${replacementPublicId} and must not be dispensed as active.`
        : 'This prescription has been superseded by a newer replacement prescription and must not be dispensed as active.',
    };
  }
  if (rx.status === 'entered_in_error') {
    return {
      severity: 'error',
      title: 'ENTERED IN ERROR – NOT VALID',
      message:
        'This prescription record was marked as entered in error and is permanently invalid for clinical use.',
    };
  }
  return null;
}

function buildAllergyNotice(allergyReview) {
  if (!allergyReview || typeof allergyReview !== 'object') return null;
  if (allergyReview.status === 'reviewed') {
    return 'Clinician allergy review documented prior to signing (refer to clinical chart for patient allergy details).';
  }
  if (allergyReview.status === 'information_unavailable') {
    return 'Allergy review status: information unavailable at time of review.';
  }
  return 'Allergy review status: not reviewed.';
}

function buildClinicalPdfData(rx, replacementPublicId = null) {
  const snap = transformPrivateFields(toPlain(rx.signingSnapshot));
  validatePdfSnapshot(snap, { requireMedicines: true });

  const amendments = Array.isArray(rx.amendments)
    ? rx.amendments.map((a) => ({
        amendmentId: a.amendmentId,
        amendmentType: a.amendmentType,
        clarificationText: a.clarificationText,
        authoredAt: a.authoredAt,
        originalSigningVersion: a.originalSigningVersion,
      }))
    : [];

  return {
    audience: 'clinical',
    documentLabel: 'Authorized Clinical Prescription',
    prescriptionId: snap.prescriptionId,
    prescriptionDate: snap.prescriptionDate || rx.prescriptionDate,
    signedAt: snap.signedAt || rx.signedAt,
    signingVersion: snap.signingVersion ?? rx.signingVersion,
    status: rx.status,
    statusNotice: resolveClinicalStatusNotice(rx, replacementPublicId),
    replacementPrescriptionRef: replacementPublicId || (rx.supersededByPrescriptionId ? String(rx.supersededByPrescriptionId) : null),
    patientIdentity: snap.patientIdentity,
    dentistIdentity: snap.dentistIdentity,
    diagnosisSummary: snap.diagnosisSummary,
    allergyNotice: buildAllergyNotice(rx.allergyReview),
    medicines: snap.medicines,
    patientInstructions: snap.patientInstructions,
    dietaryInstructions: snap.dietaryInstructions,
    precautionInstructions: snap.precautionInstructions,
    followUpDate: snap.followUpDate,
    followUpInstructions: snap.followUpInstructions,
    amendments,
    noticeOnly: false,
    generatedAt: new Date(),
  };
}

function buildPatientPdfData(rx) {
  const releases = Array.isArray(rx.patientReleaseSnapshots) ? rx.patientReleaseSnapshots : [];
  if (releases.length === 0) {
    throw httpError('Released prescription not found.', 404);
  }
  const latestRelease = releases[releases.length - 1];
  const snap = transformPrivateFields(toPlain(latestRelease.patientFacingSnapshot));

  if (rx.status === 'entered_in_error' || rx.status === 'superseded') {
    const isErr = rx.status === 'entered_in_error';
    validatePdfSnapshot(snap, { requireMedicines: false });
    return {
      audience: 'patient',
      documentLabel: 'Patient Prescription Validity Notice',
      prescriptionId: rx.prescriptionId,
      prescriptionDate: snap.prescriptionDate || rx.prescriptionDate,
      signedAt: snap.signedAt || rx.signedAt,
      signingVersion: snap.signingVersion ?? latestRelease.sourceSigningVersion ?? rx.signingVersion,
      releaseVersion: latestRelease.releaseVersion,
      status: rx.status,
      noticeOnly: true,
      statusNotice: isErr
        ? {
            severity: 'error',
            title: 'ENTERED IN ERROR – NOT VALID (DO NOT USE)',
            message:
              'This prescription has been marked as entered in error and is no longer valid. Do not dispense or take medications from this record. Please contact Dental Care clinic if clarification is needed.',
          }
        : {
            severity: 'warning',
            title: 'SUPERSEDED – NO LONGER CURRENTLY VALID',
            message:
              'This prescription has been superseded by an updated clinical order and should not be used as your current prescription. Check your released prescriptions or contact Dental Care clinic.',
          },
      patientIdentity: snap.patientIdentity,
      dentistIdentity: snap.dentistIdentity,
      medicines: [],
      amendments: [],
      generatedAt: new Date(),
    };
  }

  if (rx.status !== 'signed') {
    throw httpError(`Prescription status '${rx.status}' cannot be exported as a patient prescription PDF.`, 409);
  }

  validatePdfSnapshot(snap, { requireMedicines: true });

  const patientFacingAmendments = Array.isArray(snap.patientFacingAmendments)
    ? snap.patientFacingAmendments.map((a) => ({
        amendmentId: a.amendmentId,
        amendmentType: a.amendmentType,
        clarificationText: a.clarificationText,
        authoredAt: a.authoredAt,
      }))
    : [];

  return {
    audience: 'patient',
    documentLabel: 'Patient Prescription Copy',
    prescriptionId: snap.prescriptionId,
    prescriptionDate: snap.prescriptionDate || rx.prescriptionDate,
    signedAt: snap.signedAt || rx.signedAt,
    signingVersion: snap.signingVersion ?? latestRelease.sourceSigningVersion ?? rx.signingVersion,
    releaseVersion: latestRelease.releaseVersion,
    status: rx.status,
    statusNotice: null,
    patientIdentity: snap.patientIdentity,
    dentistIdentity: snap.dentistIdentity,
    diagnosisSummary: snap.diagnosisSummary,
    allergyNotice: null,
    medicines: snap.medicines,
    patientInstructions: snap.patientInstructions,
    dietaryInstructions: snap.dietaryInstructions,
    precautionInstructions: snap.precautionInstructions,
    followUpDate: snap.followUpDate,
    followUpInstructions: snap.followUpInstructions,
    amendments: patientFacingAmendments,
    noticeOnly: false,
    generatedAt: new Date(),
  };
}

/**
 * 1. Authorize caller and resolve immutable snapshot payload required for PDF rendering.
 */
async function getAuthorizedPrescriptionPdfData(identifier, actor, options = {}) {
  const audience = options?.audience === 'patient' ? 'patient' : 'clinical';
  if (!isValidPrescriptionIdentifier(identifier)) {
    throw httpError('Invalid prescription identifier. Expected ObjectId or DENT-RX-XXXXXX.', 400);
  }
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);

  const allowedRoles = audience === 'patient' ? ['patient'] : ['dentist'];
  const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles });

  // Exclude privateClinicalNotes and raw secrets unconditionally
  const rx = await Prescription.findOne(idFilter).select('-privateClinicalNotes -__v').lean();
  if (!rx) {
    throw httpError('Prescription not found.', 404);
  }

  if (audience === 'patient') {
    if (String(rx.patientId) !== String(verifiedActor.patient._id)) {
      throw httpError('Access denied: you may only download your own released prescription PDFs.', 403);
    }
    return buildPatientPdfData(rx);
  }

  // Clinical Dentist authorization (authoring dentist OR active transferred treatment dentist)
  const isAuthor = String(rx.dentistId) === String(verifiedActor.dentist._id);
  if (!isAuthor) {
    let transferredCareOk = false;
    if (rx.status !== 'draft' && rx.treatmentId) {
      const trt = await Treatment.findById(rx.treatmentId).select('dentistId status').lean();
      if (
        trt &&
        String(trt.dentistId) === String(verifiedActor.dentist._id) &&
        !INELIGIBLE_TREATMENT_STATUSES.has(trt.status)
      ) {
        transferredCareOk = true;
      }
    }
    if (!transferredCareOk) {
      throw httpError('Access denied: prescription PDF is outside your authorized clinical care.', 403);
    }
  }

  if (rx.status === 'draft') {
    throw httpError('Draft prescriptions cannot be exported as clinical PDFs before signing.', 409);
  }
  if (rx.status === 'cancelled') {
    throw httpError('Cancelled prescriptions cannot be exported as clinical PDFs.', 409);
  }
  if (!['signed', 'superseded', 'entered_in_error'].includes(rx.status)) {
    throw httpError(`Unsupported prescription status '${rx.status}' for PDF export.`, 409);
  }

  let replacementPublicId = null;
  if (rx.status === 'superseded' && rx.supersededByPrescriptionId) {
    const repDoc = await Prescription.findById(rx.supersededByPrescriptionId)
      .select('prescriptionId')
      .lean();
    replacementPublicId = repDoc?.prescriptionId || null;
  }

  return buildClinicalPdfData(rx, replacementPublicId);
}

/**
 * 2. Generate authorized clinical Dentist prescription PDF buffer and response metadata.
 */
async function generatePrescriptionPdf(identifier, actor, options = {}) {
  const disposition =
    typeof options?.disposition === 'string' && PDF_DISPOSITIONS.includes(options.disposition)
      ? options.disposition
      : 'attachment';

  const pdfData = await getAuthorizedPrescriptionPdfData(identifier, actor, { audience: 'clinical' });
  const filename = buildPrescriptionPdfFilename(pdfData.prescriptionId, { patientCopy: false });
  const buffer = await renderPrescriptionPdfBuffer(pdfData);

  return {
    buffer,
    filename,
    disposition,
    prescriptionId: pdfData.prescriptionId,
    metadata: {
      audience: pdfData.audience,
      status: pdfData.status,
      signingVersion: pdfData.signingVersion,
      generatedAt: pdfData.generatedAt,
    },
  };
}

/**
 * 3. Generate authorized Patient-facing prescription PDF buffer from latest explicit release snapshot.
 */
async function generatePatientPrescriptionPdf(identifier, actor, options = {}) {
  const disposition =
    typeof options?.disposition === 'string' && PDF_DISPOSITIONS.includes(options.disposition)
      ? options.disposition
      : 'attachment';

  const pdfData = await getAuthorizedPrescriptionPdfData(identifier, actor, { audience: 'patient' });
  const filename = buildPrescriptionPdfFilename(pdfData.prescriptionId, { patientCopy: true });
  const buffer = await renderPrescriptionPdfBuffer(pdfData);

  return {
    buffer,
    filename,
    disposition,
    prescriptionId: pdfData.prescriptionId,
    metadata: {
      audience: pdfData.audience,
      status: pdfData.status,
      signingVersion: pdfData.signingVersion,
      releaseVersion: pdfData.releaseVersion,
      noticeOnly: Boolean(pdfData.noticeOnly),
      generatedAt: pdfData.generatedAt,
    },
  };
}

module.exports = {
  getAuthorizedPrescriptionPdfData,
  generatePrescriptionPdf,
  generatePatientPrescriptionPdf,
  buildPrescriptionPdfFilename,
  validatePdfSnapshot,
};
