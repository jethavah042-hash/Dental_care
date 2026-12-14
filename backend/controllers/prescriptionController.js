const asyncHandler = require('express-async-handler');
const prescriptionService = require('../services/prescriptionService');
const prescriptionPdfService = require('../services/prescriptionPdfService');
const { parseStrictBooleanParam } = require('../utils/prescriptionValidationUtils');
const {
  checkValidation,
  formatPagination,
  actorFromReq,
} = require('../utils/prescriptionControllerHelpers');

// 1. POST /api/prescriptions
const createPrescription = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.createPrescription(req.body, actorFromReq(req));
  res.status(201).json({
    success: true,
    message: 'Prescription draft created successfully.',
    data: { prescription },
  });
});

// 2. GET /api/prescriptions
const getPrescriptions = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await prescriptionService.getPrescriptions(req.query, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Prescriptions retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 3. GET /api/prescriptions/stats
const getPrescriptionStats = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const stats = await prescriptionService.getPrescriptionStats(req.query, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Prescription statistics retrieved successfully.',
    data: { stats },
  });
});

// 4. GET /api/prescriptions/my
const getMyPrescriptions = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await prescriptionService.getMyPrescriptions(req.query, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Patient prescriptions retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 5. GET /api/prescriptions/patient/:patientId
const getPrescriptionsByPatient = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await prescriptionService.getPrescriptionsByPatient(
    req.params.patientId,
    req.query,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Patient prescriptions retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 6. GET /api/prescriptions/dentist/:dentistId
const getPrescriptionsByDentist = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await prescriptionService.getPrescriptionsByDentist(
    req.params.dentistId,
    req.query,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Dentist prescriptions retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 7. GET /api/prescriptions/:id
const getPrescriptionById = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const includePrivateNotes = parseStrictBooleanParam(req.query.includePrivateNotes) === true;
  const prescription = await prescriptionService.getPrescriptionById(
    req.params.id,
    actorFromReq(req),
    { includePrivateNotes }
  );
  res.status(200).json({
    success: true,
    message: 'Prescription retrieved successfully.',
    data: { prescription },
  });
});

// 8. PATCH /api/prescriptions/:id
const updatePrescription = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.updatePrescription(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Prescription draft updated successfully.',
    data: { prescription },
  });
});

// 9. POST /api/prescriptions/:id/medicines
const addPrescriptionMedicine = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.addPrescriptionMedicine(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(201).json({
    success: true,
    message: 'Medicine added to prescription draft successfully.',
    data: { prescription },
  });
});

// 10. PATCH /api/prescriptions/:id/medicines/:medicineItemId
const updatePrescriptionMedicine = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.updatePrescriptionMedicine(
    req.params.id,
    req.params.medicineItemId,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Prescription medicine instructions updated successfully.',
    data: { prescription },
  });
});

// 11. DELETE /api/prescriptions/:id/medicines/:medicineItemId
const removePrescriptionMedicine = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const version =
    req.query?.version !== undefined ? Number(String(req.query.version).trim()) : req.body.version;
  const prescription = await prescriptionService.removePrescriptionMedicine(
    req.params.id,
    req.params.medicineItemId,
    { version },
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Medicine removed from prescription draft successfully.',
    data: { prescription },
  });
});

// 12. PATCH /api/prescriptions/:id/allergy-review
const updateAllergyReview = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.updateAllergyReview(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Prescription allergy review updated successfully.',
    data: { prescription },
  });
});

// 13. PATCH /api/prescriptions/:id/cancel
const cancelPrescription = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.cancelPrescription(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Prescription draft cancelled successfully.',
    data: { prescription },
  });
});

// 14. GET /api/prescriptions/:id/audit-history
const getPrescriptionAuditHistory = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await prescriptionService.getPrescriptionAuditHistory(
    req.params.id,
    req.query,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Prescription audit history retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 15. POST /api/prescriptions/:id/sign
const signPrescription = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.signPrescription(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Prescription signed successfully.',
    data: { prescription },
  });
});

// 16. POST /api/prescriptions/:id/amendments
const addPrescriptionAmendment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.addPrescriptionAmendment(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(201).json({
    success: true,
    message: 'Prescription amendment appended successfully.',
    data: { prescription },
  });
});

// 17. POST /api/prescriptions/:id/replacements
const createReplacementPrescription = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.createReplacementPrescription(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(201).json({
    success: true,
    message: 'Replacement prescription draft created successfully.',
    data: { prescription },
  });
});

// 18. POST /api/prescriptions/:id/sign-replacement
const signReplacementPrescription = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.signReplacementPrescription(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Replacement prescription signed and original prescription superseded successfully.',
    data: { prescription },
  });
});

// 19. POST /api/prescriptions/:id/entered-in-error
const markPrescriptionEnteredInError = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.markPrescriptionEnteredInError(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Prescription marked as entered in error.',
    data: { prescription },
  });
});

// 20. POST /api/prescriptions/:id/release
const releasePrescription = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const prescription = await prescriptionService.releasePrescription(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Patient-facing prescription snapshot released successfully.',
    data: { prescription },
  });
});

function sendPdfBufferResponse(res, { buffer, filename, disposition }) {
  if (!res || res.writableEnded || res.destroyed || res.headersSent || res.req?.aborted) {
    return;
  }
  const safeFilename = String(filename || '').replace(/["\\\r\n]/g, '');
  const safeDisposition = disposition === 'inline' ? 'inline' : 'attachment';
  res.status(200);
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${safeDisposition}; filename="${safeFilename}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(buffer.length),
  });
  return res.send(buffer);
}

// 21. GET /api/prescriptions/:id/pdf
const generatePrescriptionPdf = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const pdfResult = await prescriptionPdfService.generatePrescriptionPdf(
    req.params.id,
    actorFromReq(req),
    { disposition: req.query.disposition }
  );
  return sendPdfBufferResponse(res, pdfResult);
});

// 22. GET /api/prescriptions/:id/patient-pdf
const generatePatientPrescriptionPdf = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const pdfResult = await prescriptionPdfService.generatePatientPrescriptionPdf(
    req.params.id,
    actorFromReq(req),
    { disposition: req.query.disposition }
  );
  return sendPdfBufferResponse(res, pdfResult);
});

module.exports = {
  createPrescription,
  getPrescriptions,
  getPrescriptionStats,
  getMyPrescriptions,
  getPrescriptionsByPatient,
  getPrescriptionsByDentist,
  getPrescriptionById,
  updatePrescription,
  addPrescriptionMedicine,
  updatePrescriptionMedicine,
  removePrescriptionMedicine,
  updateAllergyReview,
  cancelPrescription,
  getPrescriptionAuditHistory,
  signPrescription,
  addPrescriptionAmendment,
  createReplacementPrescription,
  signReplacementPrescription,
  markPrescriptionEnteredInError,
  releasePrescription,
  generatePrescriptionPdf,
  generatePatientPrescriptionPdf,
};
