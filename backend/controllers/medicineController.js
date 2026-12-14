const asyncHandler = require('express-async-handler');
const medicineService = require('../services/medicineService');
const {
  checkValidation,
  formatPagination,
  actorFromReq,
} = require('../utils/prescriptionControllerHelpers');

// 1. POST /api/medicines
const createMedicine = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const medicine = await medicineService.createMedicine(req.body, actorFromReq(req));
  res.status(201).json({
    success: true,
    message: 'Medicine created successfully.',
    data: { medicine },
  });
});

// 2. GET /api/medicines
const getMedicines = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await medicineService.getMedicines(req.query, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Medicines retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 3. GET /api/medicines/active
const getActiveMedicines = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await medicineService.getActiveMedicines(req.query, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Active medicines retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 4. GET /api/medicines/stats
const getMedicineStats = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const stats = await medicineService.getMedicineStats(actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Medicine statistics retrieved successfully.',
    data: { stats },
  });
});

// 5. GET /api/medicines/category/:categoryId
const getMedicinesByCategory = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await medicineService.getMedicinesByCategory(
    req.params.categoryId,
    req.query,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Category medicines retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 6. GET /api/medicines/:id
const getMedicineById = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const medicine = await medicineService.getMedicineById(req.params.id, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Medicine retrieved successfully.',
    data: { medicine },
  });
});

// 7. PATCH /api/medicines/:id
const updateMedicine = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const medicine = await medicineService.updateMedicine(req.params.id, req.body, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Medicine updated successfully.',
    data: { medicine },
  });
});

// 8. PATCH /api/medicines/:id/status
const updateMedicineStatus = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const medicine = await medicineService.updateMedicineStatus(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: `Medicine ${req.body.isActive ? 'activated' : 'deactivated'} successfully.`,
    data: { medicine },
  });
});

// 9. GET /api/medicines/:id/audit-history
const getMedicineAuditHistory = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await medicineService.getMedicineAuditHistory(
    req.params.id,
    req.query,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Medicine audit history retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

module.exports = {
  createMedicine,
  getMedicines,
  getActiveMedicines,
  getMedicineStats,
  getMedicinesByCategory,
  getMedicineById,
  updateMedicine,
  updateMedicineStatus,
  getMedicineAuditHistory,
};
