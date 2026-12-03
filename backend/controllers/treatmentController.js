const asyncHandler = require('express-async-handler');
const { validationResult } = require('express-validator');
const treatmentService = require('../services/treatmentService');

function checkValidation(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ success: false, message: 'Validation failed', errors: errors.array() });
    return false;
  }
  return true;
}

function formatPagination(pagination = {}) {
  return {
    page: pagination.currentPage || 1,
    limit: pagination.limit || 20,
    total: pagination.totalTreatments ?? 0,
    totalPages: pagination.totalPages ?? 0,
  };
}

function sanitizeResponse(treatment, role) {
  const plain = treatment && typeof treatment.toObject === 'function'
    ? treatment.toObject({ depopulate: true, flattenMaps: true })
    : { ...treatment };
  if (role !== 'dentist') {
    delete plain.clinicalNotes;
  }
  return plain;
}

// 1. POST /api/treatments
const createTreatment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { patientId, dentistId, appointmentId, dentalServiceId, payload, ...clinicalFields } = req.body;
  const serviceInput =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? { patientId, dentistId, appointmentId, dentalServiceId, payload }
      : { patientId, dentistId, appointmentId, dentalServiceId, payload: clinicalFields };
  const treatment = await treatmentService.createTreatment(serviceInput, req.user);
  res.status(201).json({
    success: true,
    message: 'Treatment created successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 2. GET /api/treatments
const getAllTreatments = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await treatmentService.getAllTreatments(req.query, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatments retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 3. GET /api/treatments/stats
const getTreatmentStats = asyncHandler(async (req, res) => {
  const stats = await treatmentService.getTreatmentStats(req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment statistics retrieved successfully.',
    data: { stats },
  });
});

// 4. GET /api/treatments/my
const getMyTreatments = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await treatmentService.getMyTreatments(req.user, req.query);
  res.status(200).json({
    success: true,
    message: 'My treatments retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 5. GET /api/treatments/patient/:patientId
const getTreatmentsByPatient = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await treatmentService.getTreatmentsByPatient(req.params.patientId, req.user, req.query);
  res.status(200).json({
    success: true,
    message: 'Patient treatments retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 6. GET /api/treatments/dentist/:dentistId
const getTreatmentsByDentist = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await treatmentService.getTreatmentsByDentist(req.params.dentistId, req.user, req.query);
  res.status(200).json({
    success: true,
    message: 'Dentist treatments retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 7. GET /api/treatments/:id
const getTreatmentById = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const treatment = await treatmentService.getTreatmentById(req.params.id, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment retrieved successfully.',
    data: { treatment },
  });
});

// 8. PATCH /api/treatments/:id
const updateTreatment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const treatment = await treatmentService.updateTreatment(req.params.id, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment updated successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 9. PATCH /api/treatments/:id/status
const updateTreatmentStatus = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { status, reason, version } = req.body;
  const treatment = await treatmentService.updateTreatmentStatus(req.params.id, status, reason, req.user, version);
  res.status(200).json({
    success: true,
    message: 'Treatment status updated successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 10. POST /api/treatments/:id/diagnoses
const addDiagnosis = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const treatment = await treatmentService.addDiagnosis(req.params.id, req.body, req.user);
  res.status(201).json({
    success: true,
    message: 'Diagnosis added successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 11. PATCH /api/treatments/:id/diagnoses/:diagnosisId
const updateDiagnosis = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const treatment = await treatmentService.updateDiagnosis(req.params.id, req.params.diagnosisId, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Diagnosis updated successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 12. POST /api/treatments/:id/procedures
const addTreatmentProcedure = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const treatment = await treatmentService.addTreatmentProcedure(req.params.id, req.body, req.user);
  res.status(201).json({
    success: true,
    message: 'Treatment procedure added successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 13. PATCH /api/treatments/:id/procedures/:procedureId
const updateTreatmentProcedure = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const treatment = await treatmentService.updateTreatmentProcedure(req.params.id, req.params.procedureId, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment procedure updated successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 14. PATCH /api/treatments/:id/procedures/:procedureId/status
const updateProcedureStatus = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { status, reason, version } = req.body;
  const treatment = await treatmentService.updateProcedureStatus(req.params.id, req.params.procedureId, status, reason, req.user, version);
  res.status(200).json({
    success: true,
    message: 'Procedure status updated successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 15. PATCH /api/treatments/:id/follow-up
const updateFollowUp = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const treatment = await treatmentService.updateFollowUp(req.params.id, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment follow-up updated successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 16. POST /api/treatments/:id/follow-up-appointments
const createFollowUpAppointment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await treatmentService.createFollowUpAppointment(req.params.id, req.body, req.user);
  res.status(201).json({
    success: true,
    message: 'Follow-up appointment created successfully.',
    data: {
      treatment: sanitizeResponse(result.treatment, req.user.role),
      appointment: result.appointment,
    },
  });
});

// 17. PATCH /api/treatments/:id/transfer
const transferTreatment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { newDentistId, transferReason, version } = req.body;
  const treatment = await treatmentService.transferTreatment(req.params.id, newDentistId, transferReason, req.user, version);
  res.status(200).json({
    success: true,
    message: 'Treatment transferred successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 18. POST /api/treatments/:id/release
const releaseTreatment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { releaseReason, version } = req.body;
  const treatment = await treatmentService.releaseTreatment(req.params.id, releaseReason, req.user, version);
  res.status(200).json({
    success: true,
    message: 'Patient-facing treatment information released successfully.',
    data: { treatment: sanitizeResponse(treatment, req.user.role) },
  });
});

// 19. GET /api/treatments/:id/audit-history
const getTreatmentAuditHistory = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const auditHistory = await treatmentService.getTreatmentAuditHistory(req.params.id, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment audit history retrieved successfully.',
    data: { auditHistory, count: auditHistory.length },
  });
});

module.exports = {
  createTreatment,
  getAllTreatments,
  getTreatmentStats,
  getMyTreatments,
  getTreatmentsByPatient,
  getTreatmentsByDentist,
  getTreatmentById,
  updateTreatment,
  updateTreatmentStatus,
  addDiagnosis,
  updateDiagnosis,
  addTreatmentProcedure,
  updateTreatmentProcedure,
  updateProcedureStatus,
  updateFollowUp,
  createFollowUpAppointment,
  transferTreatment,
  releaseTreatment,
  getTreatmentAuditHistory,
};
