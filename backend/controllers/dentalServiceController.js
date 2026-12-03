const asyncHandler = require('express-async-handler');
const { validationResult } = require('express-validator');
const service = require('../services/dentalServiceService');

function validate(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ success: false, message: 'Validation failed', errors: errors.array() });
    return false;
  }
  return true;
}

exports.createDentalService = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const dentalService = await service.createDentalService(req.body, req.user._id);
  res.status(201).json({ success: true, message: 'Dental service created successfully.', data: { dentalService } });
});

exports.listDentalServices = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const result = await service.listDentalServices(req.query, false);
  res.json({ success: true, data: result });
});

exports.getCatalogue = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const result = await service.listDentalServices(req.query, true);
  res.json({ success: true, data: result });
});

exports.getFeaturedServices = asyncHandler(async (req, res) => {
  const result = await service.listDentalServices({ ...req.query, featured: 'true' }, true);
  res.json({ success: true, data: result });
});

exports.getServiceStats = asyncHandler(async (req, res) => {
  const stats = await service.getStats();
  res.json({ success: true, data: { stats } });
});

exports.getServicesByCategory = asyncHandler(async (req, res) => {
  const result = await service.listDentalServices({ ...req.query, categoryId: req.params.categoryId }, true);
  res.json({ success: true, data: result });
});

exports.getServicesByDentist = asyncHandler(async (req, res) => {
  const result = await service.listDentalServices({ ...req.query, dentistId: req.params.dentistId }, true);
  res.json({ success: true, data: result });
});

exports.getDentalService = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const dentalService = await service.getDentalService(req.params.id);
  res.json({ success: true, data: { dentalService } });
});

exports.updateDentalService = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const dentalService = await service.updateDentalService(req.params.id, req.body, req.user._id);
  res.json({ success: true, message: 'Dental service updated successfully.', data: { dentalService } });
});

exports.updateServiceStatus = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const dentalService = await service.updateDentalServiceStatus(req.params.id, req.body.isActive, req.user._id);
  res.json({
    success: true,
    message: `Dental service ${req.body.isActive ? 'activated' : 'deactivated'} successfully.`,
    data: { dentalService },
  });
});

exports.updateFeaturedStatus = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const dentalService = await service.updateFeatured(req.params.id, req.body.isFeatured, req.user._id);
  res.json({ success: true, message: 'Dental service featured status updated.', data: { dentalService } });
});

exports.updateDentistAssignments = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const dentalService = await service.updateDentistAssignments(req.params.id, req.body.assignedDentists, req.user._id);
  res.json({ success: true, message: 'Dental service dentist assignments updated.', data: { dentalService } });
});

exports.deleteDentalService = asyncHandler(async (req, res) => {
  if (!validate(req, res)) return;
  const dentalService = await service.deactivateDentalService(req.params.id, req.user._id);
  res.json({ success: true, message: 'Dental service deactivated successfully.', data: { dentalService } });
});
