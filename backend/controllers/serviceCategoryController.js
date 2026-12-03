const asyncHandler = require('express-async-handler');
const { validationResult } = require('express-validator');
const service = require('../services/serviceCategoryService');

function validate(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ success: false, message: 'Validation failed', errors: errors.array() });
    return false;
  }
  return true;
}

exports.createCategory = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const category = await service.createCategory(req.body, req.user._id);
  res.status(201).json({ success: true, message: 'Service category created successfully.', data: { category } });
});

exports.listCategories = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const result = await service.listCategories(req.query);
  res.json({ success: true, data: result });
});

exports.getCategory = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const category = await service.getCategory(req.params.id);
  res.json({ success: true, data: { category } });
});

exports.updateCategory = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const category = await service.updateCategory(req.params.id, req.body, req.user._id);
  res.json({ success: true, message: 'Service category updated successfully.', data: { category } });
});

exports.updateCategoryStatus = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const category = await service.updateCategoryStatus(req.params.id, req.body.isActive, req.user._id);
  res.json({
    success: true,
    message: `Service category ${req.body.isActive ? 'activated' : 'deactivated'} successfully.`,
    data: { category },
  });
});

exports.deleteCategory = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const result = await service.deleteCategory(req.params.id);
  res.json({ success: true, message: 'Service category deleted successfully.', data: result });
});
