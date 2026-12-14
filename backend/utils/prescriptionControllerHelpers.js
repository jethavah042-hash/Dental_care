const { validationResult } = require('express-validator');

function checkValidation(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({
      success: false,
      message: 'Validation failed',
      errors: errors.array(),
    });
    return false;
  }
  return true;
}

function formatPagination(pagination = {}) {
  return {
    page: pagination.page ?? 1,
    limit: pagination.limit ?? 20,
    total: pagination.totalRecords ?? 0,
    totalPages: pagination.totalPages ?? 0,
  };
}

function actorFromReq(req) {
  return {
    _id: req.user._id,
    role: req.user.role,
  };
}

module.exports = {
  checkValidation,
  formatPagination,
  actorFromReq,
};
