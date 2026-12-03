/**
 * controllers/appointmentController.js
 * Express request/response handlers for Appointment Management.
 * Uses express-async-handler to automatically forward errors to errorMiddleware.
 */

const asyncHandler = require("express-async-handler");
const { validationResult } = require("express-validator");
const appointmentService = require("../services/appointmentService");

// Helper to extract and return validation errors
const checkValidation = (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ success: false, message: "Validation failed", errors: errors.array() });
    return false;
  }
  return true;
};

// POST /api/appointments
const createAppointment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const appointment = await appointmentService.createAppointment(req.body, req.user);
  res.status(201).json({ success: true, message: "Appointment created successfully.", data: { appointment } });
});

// GET /api/appointments
const listAppointments = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await appointmentService.listAppointments(req.query, req.user);
  res.status(200).json({ success: true, data: result });
});

// GET /api/appointments/availability
const getAvailability = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const { dentistId, date } = req.query;
  const result = await appointmentService.getAvailableSlots(dentistId, date);
  res.status(200).json({ success: true, data: result });
});

// GET /api/appointments/stats
const getStats = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const stats = await appointmentService.getStats(req.user, req.query);
  res.status(200).json({ success: true, data: { stats } });
});

// GET /api/appointments/today
const getTodayAppointments = asyncHandler(async (req, res) => {
  const appointments = await appointmentService.getTodayAppointments(req.user);
  res.status(200).json({ success: true, data: { appointments, count: appointments.length } });
});

// GET /api/appointments/upcoming
const getUpcomingAppointments = asyncHandler(async (req, res) => {
  const appointments = await appointmentService.getUpcomingAppointments(req.user);
  res.status(200).json({ success: true, data: { appointments, count: appointments.length } });
});

// GET /api/appointments/my
const getMyAppointments = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const result = await appointmentService.getMyAppointments(req.user, req.query);
  res.status(200).json({ success: true, data: result });
});

// GET /api/appointments/:id
const getAppointmentById = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const appointment = await appointmentService.getAppointmentById(req.params.id, req.user);
  res.status(200).json({ success: true, data: { appointment } });
});

// PATCH /api/appointments/:id/reschedule
const rescheduleAppointment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const appointment = await appointmentService.rescheduleAppointment(req.params.id, req.body, req.user);
  res.status(200).json({ success: true, message: "Appointment rescheduled successfully.", data: { appointment } });
});

// PATCH /api/appointments/:id/cancel
const cancelAppointment = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const appointment = await appointmentService.cancelAppointment(req.params.id, req.body, req.user);
  res.status(200).json({ success: true, message: "Appointment cancelled successfully.", data: { appointment } });
});

// PATCH /api/appointments/:id/status
const updateStatus = asyncHandler(async (req, res) => {
  if (!checkValidation(req, res)) return;
  const appointment = await appointmentService.updateAppointmentStatus(req.params.id, req.body, req.user);
  res.status(200).json({ success: true, message: "Appointment status updated.", data: { appointment } });
});

module.exports = {
  createAppointment,
  listAppointments,
  getAvailability,
  getStats,
  getTodayAppointments,
  getUpcomingAppointments,
  getMyAppointments,
  getAppointmentById,
  rescheduleAppointment,
  cancelAppointment,
  updateStatus,
};
