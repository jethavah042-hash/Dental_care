const asyncHandler = require('express-async-handler');
const { validationResult } = require('express-validator');
const dentalChartService = require('../services/dentalChartService');

function checkValidation(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ success: false, message: 'Validation failed', errors: errors.array() });
    return false;
  }
  return true;
}

function sanitizeChartResponse(chart) {
  if (!chart) return chart;
  const plain = typeof chart.toObject === 'function' ? chart.toObject({ depopulate: true }) : { ...chart };
  delete plain.privateClinicalNotes;
  return plain;
}

// 1. POST /api/dental-charts
const createDentalChart = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const chart = await dentalChartService.createDentalChart(req.body, req.user);
  res.status(201).json({
    success: true,
    message: 'Dental chart created successfully.',
    data: { chart: sanitizeChartResponse(chart) },
  });
});

// 2. GET /api/dental-charts/my
const getMyDentalChart = asyncHandler(async (req, res) => {
  const result = await dentalChartService.getMyDentalChart(req.user);
  res.status(200).json({
    success: true,
    message: 'Dental chart retrieved successfully.',
    data: result,
  });
});

// 3. GET /api/dental-charts/patient/:patientId
const getDentalChartByPatient = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const chart = await dentalChartService.getDentalChartByPatient(req.params.patientId, req.user);
  if (req.user.role === 'patient') {
    res.status(200).json({
      success: true,
      message: 'Dental chart retrieved successfully.',
      data: chart,
    });
    return;
  }
  res.status(200).json({
    success: true,
    message: 'Dental chart retrieved successfully.',
    data: { chart: sanitizeChartResponse(chart) },
  });
});

// 4. PATCH /api/dental-charts/patient/:patientId
const updateDentalChart = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const chart = await dentalChartService.updateDentalChart(req.params.patientId, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Dental chart updated successfully.',
    data: { chart: sanitizeChartResponse(chart) },
  });
});

// 5. GET /api/dental-charts/patient/:patientId/teeth/:toothNumber
const getToothDetails = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const tooth = await dentalChartService.getToothDetails(req.params.patientId, req.params.toothNumber, req.user);
  res.status(200).json({
    success: true,
    message: 'Tooth details retrieved successfully.',
    data: { tooth },
  });
});

// 6. PATCH /api/dental-charts/patient/:patientId/teeth/:toothNumber
const updateTooth = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { version, ...toothUpdate } = req.body;
  const chart = await dentalChartService.updateTooth(
    req.params.patientId,
    req.params.toothNumber,
    toothUpdate,
    version,
    req.user
  );
  res.status(200).json({
    success: true,
    message: 'Tooth findings updated successfully.',
    data: { chart: sanitizeChartResponse(chart) },
  });
});

// 7. PATCH /api/dental-charts/patient/:patientId/teeth/:toothNumber/surfaces/:surfaceCode
const updateToothSurface = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { version, ...surfaceUpdate } = req.body;
  const chart = await dentalChartService.updateToothSurface(
    req.params.patientId,
    req.params.toothNumber,
    req.params.surfaceCode,
    surfaceUpdate,
    version,
    req.user
  );
  res.status(200).json({
    success: true,
    message: 'Tooth surface findings updated successfully.',
    data: { chart: sanitizeChartResponse(chart) },
  });
});

// 8. GET /api/dental-charts/patient/:patientId/history
const getDentalChartHistory = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await dentalChartService.getDentalChartHistory(req.params.patientId, req.user, req.query);
  res.status(200).json({
    success: true,
    message: 'Dental chart revision history retrieved successfully.',
    data: result,
    pagination: result.pagination,
  });
});

// 9. POST /api/dental-charts/patient/:patientId/release
const releaseDentalChart = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const chart = await dentalChartService.releaseDentalChart(req.params.patientId, req.body, req.user);
  res.status(200).json({
    success: true,
    message: 'Patient-facing dental chart released successfully.',
    data: { chart: sanitizeChartResponse(chart) },
  });
});

module.exports = {
  createDentalChart,
  getMyDentalChart,
  getDentalChartByPatient,
  updateDentalChart,
  getToothDetails,
  updateTooth,
  updateToothSurface,
  getDentalChartHistory,
  releaseDentalChart,
};
