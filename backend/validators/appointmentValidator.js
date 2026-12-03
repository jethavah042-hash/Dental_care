/**
 * validators/appointmentValidator.js
 * Express-validator chains for the Appointment Management module.
 */
const { body, param, query } = require("express-validator");
const mongoose = require("mongoose");

const isValidObjectId = (val) => mongoose.Types.ObjectId.isValid(val);
const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;

const ALLOWED_TYPES    = ["Consultation", "Follow-up", "Emergency"];
const ALLOWED_STATUSES = ["pending","confirmed","checked_in","in_progress","completed","cancelled","no_show"];
const SORT_FIELDS      = ["appointmentDate","startTime","status","appointmentType","createdAt","consultationFee"];

// Create Appointment
const validateCreateAppointment = [
  body("patientId").notEmpty().withMessage("patientId is required")
    .custom(isValidObjectId).withMessage("patientId must be a valid MongoDB ObjectId"),
  body("dentistId").notEmpty().withMessage("dentistId is required")
    .custom(isValidObjectId).withMessage("dentistId must be a valid MongoDB ObjectId"),
  body("dentalServiceId").optional().custom(isValidObjectId).withMessage("dentalServiceId must be a valid MongoDB ObjectId"),
  body("appointmentDate").notEmpty().withMessage("appointmentDate is required")
    .isISO8601().withMessage("appointmentDate must be a valid ISO 8601 date (YYYY-MM-DD)"),
  body("startTime").notEmpty().withMessage("startTime is required")
    .matches(timeRegex).withMessage("startTime must be in HH:mm (24-hour) format"),
  body("reasonForVisit").notEmpty().withMessage("reasonForVisit is required")
    .isLength({ min: 5, max: 500 }).withMessage("reasonForVisit must be 5-500 characters"),
  body("appointmentType").notEmpty().withMessage("appointmentType is required")
    .isIn(ALLOWED_TYPES).withMessage("appointmentType must be Consultation, Follow-up, or Emergency"),
  body("notes").optional().isLength({ max: 1000 }).withMessage("notes must not exceed 1000 characters"),
];

// Reschedule
const validateReschedule = [
  param("id").custom(isValidObjectId).withMessage("Appointment id must be a valid MongoDB ObjectId"),
  body("appointmentDate").notEmpty().withMessage("appointmentDate is required")
    .isISO8601().withMessage("appointmentDate must be a valid ISO 8601 date"),
  body("startTime").notEmpty().withMessage("startTime is required")
    .matches(timeRegex).withMessage("startTime must be in HH:mm format"),
];

// Cancel
const validateCancel = [
  param("id").custom(isValidObjectId).withMessage("Appointment id must be a valid MongoDB ObjectId"),
  body("cancellationReason").notEmpty().withMessage("cancellationReason is required")
    .isLength({ min: 5, max: 500 }).withMessage("cancellationReason must be 5-500 characters"),
];

// Status Update
const validateStatusUpdate = [
  param("id").custom(isValidObjectId).withMessage("Appointment id must be a valid MongoDB ObjectId"),
  body("status").notEmpty().withMessage("status is required")
    .isIn(ALLOWED_STATUSES).withMessage("Invalid status value"),
  body("notes").optional().isLength({ max: 1000 }).withMessage("notes must not exceed 1000 characters"),
];

// Get by ID (ObjectId or appointmentId string)
const validateAppointmentId = [
  param("id").custom((val) => {
    if (!isValidObjectId(val) && !/^DENT-APT-\d{6}$/.test(val)) {
      throw new Error("id must be a valid MongoDB ObjectId or DENT-APT-XXXXXX");
    }
    return true;
  }),
];

// Availability
const validateAvailability = [
  query("dentistId").notEmpty().withMessage("dentistId query param is required")
    .custom(isValidObjectId).withMessage("dentistId must be a valid MongoDB ObjectId"),
  query("date").notEmpty().withMessage("date query param is required")
    .isISO8601().withMessage("date must be a valid ISO 8601 date"),
];

// List / Search
const validateListQuery = [
  query("page").optional().isInt({ min: 1 }).withMessage("page must be a positive integer"),
  query("limit").optional().isInt({ min: 1, max: 100 }).withMessage("limit must be 1-100"),
  query("sortBy").optional().isIn(SORT_FIELDS).withMessage("Invalid sortBy field"),
  query("sortOrder").optional().isIn(["asc","desc"]).withMessage("sortOrder must be asc or desc"),
  query("status").optional().isIn(ALLOWED_STATUSES).withMessage("Invalid status filter"),
  query("appointmentType").optional().isIn(ALLOWED_TYPES).withMessage("Invalid appointmentType filter"),
  query("dentistId").optional().custom(isValidObjectId).withMessage("dentistId must be a valid MongoDB ObjectId"),
  query("patientId").optional().custom(isValidObjectId).withMessage("patientId must be a valid MongoDB ObjectId"),
  query("dateFrom").optional().isISO8601().withMessage("dateFrom must be a valid ISO 8601 date"),
  query("dateTo").optional().isISO8601().withMessage("dateTo must be a valid ISO 8601 date"),
];

// Stats
const validateStatsQuery = [
  query("startDate").optional().isISO8601().withMessage("startDate must be a valid ISO 8601 date"),
  query("endDate").optional().isISO8601().withMessage("endDate must be a valid ISO 8601 date"),
];

module.exports = {
  validateCreateAppointment,
  validateReschedule,
  validateCancel,
  validateStatusUpdate,
  validateAppointmentId,
  validateAvailability,
  validateListQuery,
  validateStatsQuery,
};
