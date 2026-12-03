const asyncHandler = require('express-async-handler');
const { validationResult } = require('express-validator');
const treatmentSessionService = require('../services/treatmentSessionService');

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
    total: pagination.totalSessions ?? 0,
    totalPages: pagination.totalPages ?? 0,
  };
}

function sanitizeSessionResponse(sessionDoc) {
  if (!sessionDoc) return sessionDoc;
  const plain = typeof sessionDoc.toObject === 'function'
    ? sessionDoc.toObject({ depopulate: true, flattenMaps: true })
    : { ...sessionDoc };
  delete plain.privateClinicalNotes;
  return plain;
}

// 1. POST /api/treatment-sessions
const createTreatmentSession = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const session = await treatmentSessionService.createTreatmentSession(req.body, req.user);
  res.status(201).json({
    success: true,
    message: 'Treatment session created successfully.',
    data: { session: sanitizeSessionResponse(session) },
  });
});

// 2. GET /api/treatment-sessions/treatment/:treatmentId
const getSessionsByTreatment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await treatmentSessionService.getSessionsByTreatment(req.params.treatmentId, req.user, req.query);
  res.status(200).json({
    success: true,
    message: 'Treatment sessions retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 3. GET /api/treatment-sessions/:id
const getTreatmentSessionById = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const session = await treatmentSessionService.getTreatmentSessionById(req.params.id, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment session retrieved successfully.',
    data: { session },
  });
});

// 4. PATCH /api/treatment-sessions/:id
const updateTreatmentSession = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const session = await treatmentSessionService.updateTreatmentSession(req.params.id, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment session updated successfully.',
    data: { session: sanitizeSessionResponse(session) },
  });
});

// 5. PATCH /api/treatment-sessions/:id/status
const updateSessionStatus = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { status, reason, version } = req.body;
  const session = await treatmentSessionService.updateSessionStatus(req.params.id, status, reason, req.user, version);
  res.status(200).json({
    success: true,
    message: 'Treatment session status updated successfully.',
    data: { session: sanitizeSessionResponse(session) },
  });
});

// 6. POST /api/treatment-sessions/:id/finalize
const finalizeTreatmentSession = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const session = await treatmentSessionService.finalizeTreatmentSession(req.params.id, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Treatment session finalized successfully.',
    data: { session: sanitizeSessionResponse(session) },
  });
});

// 7. POST /api/treatment-sessions/:id/amendments
const addSessionAmendment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const session = await treatmentSessionService.addSessionAmendment(req.params.id, req.body, req.user);
  res.status(201).json({
    success: true,
    message: 'Clinical amendment appended successfully.',
    data: { session: sanitizeSessionResponse(session) },
  });
});

// 8. POST /api/treatment-sessions/:id/release
const releaseTreatmentSession = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const session = await treatmentSessionService.releaseTreatmentSession(req.params.id, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Patient-facing treatment session released successfully.',
    data: { session: sanitizeSessionResponse(session) },
  });
});

module.exports = {
  createTreatmentSession,
  getSessionsByTreatment,
  getTreatmentSessionById,
  updateTreatmentSession,
  updateSessionStatus,
  finalizeTreatmentSession,
  addSessionAmendment,
  releaseTreatmentSession,
};
