const asyncHandler = require('express-async-handler');
const categoryService = require('../services/medicineCategoryService');
const {
  checkValidation,
  formatPagination,
  actorFromReq,
} = require('../utils/prescriptionControllerHelpers');

// 1. POST /api/medicine-categories
const createMedicineCategory = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const category = await categoryService.createMedicineCategory(req.body, actorFromReq(req));
  res.status(201).json({
    success: true,
    message: 'Medicine category created successfully.',
    data: { category },
  });
});

// 2. GET /api/medicine-categories
const getMedicineCategories = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await categoryService.getMedicineCategories(req.query, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Medicine categories retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 3. GET /api/medicine-categories/active
const getActiveMedicineCategories = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await categoryService.getActiveMedicineCategories(req.query, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Active medicine categories retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

// 4. GET /api/medicine-categories/stats
const getMedicineCategoryStats = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const stats = await categoryService.getMedicineCategoryStats(actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Medicine category statistics retrieved successfully.',
    data: { stats },
  });
});

// 5. GET /api/medicine-categories/:id
const getMedicineCategoryById = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const category = await categoryService.getMedicineCategoryById(req.params.id, actorFromReq(req));
  res.status(200).json({
    success: true,
    message: 'Medicine category retrieved successfully.',
    data: { category },
  });
});

// 6. PATCH /api/medicine-categories/:id
const updateMedicineCategory = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const category = await categoryService.updateMedicineCategory(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Medicine category updated successfully.',
    data: { category },
  });
});

// 7. PATCH /api/medicine-categories/:id/status
const updateMedicineCategoryStatus = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const category = await categoryService.updateMedicineCategoryStatus(
    req.params.id,
    req.body,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: `Medicine category ${req.body.isActive ? 'activated' : 'deactivated'} successfully.`,
    data: { category },
  });
});

// 8. GET /api/medicine-categories/:id/audit-history
const getMedicineCategoryAuditHistory = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await categoryService.getMedicineCategoryAuditHistory(
    req.params.id,
    req.query,
    actorFromReq(req)
  );
  res.status(200).json({
    success: true,
    message: 'Medicine category audit history retrieved successfully.',
    data: result,
    pagination: formatPagination(result.pagination),
  });
});

module.exports = {
  createMedicineCategory,
  getMedicineCategories,
  getActiveMedicineCategories,
  getMedicineCategoryStats,
  getMedicineCategoryById,
  updateMedicineCategory,
  updateMedicineCategoryStatus,
  getMedicineCategoryAuditHistory,
};
