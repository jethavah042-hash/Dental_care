/**
 * routes/appointmentRoute.js
 * --------------------------
 * Appointment Management routes.
 * Static routes are declared BEFORE dynamic /:id routes.
 */

const express = require("express");
const router  = express.Router();

const { protect, authorizeRoles } = require("../middleware/authMiddleware");
const ctrl = require("../controllers/appointmentController");
const {
  validateCreateAppointment,
  validateReschedule,
  validateCancel,
  validateStatusUpdate,
  validateAppointmentId,
  validateAvailability,
  validateListQuery,
  validateStatsQuery,
} = require("../validators/appointmentValidator");

// ─── Static routes (MUST be before /:id) ─────────────────────────────────────

// GET /api/appointments/availability?dentistId=&date=
router.get("/availability",
  protect,
  authorizeRoles("admin","receptionist","dentist","patient"),
  validateAvailability,
  ctrl.getAvailability
);

// GET /api/appointments/stats
router.get("/stats",
  protect,
  authorizeRoles("admin","receptionist","dentist"),
  validateStatsQuery,
  ctrl.getStats
);

// GET /api/appointments/today
router.get("/today",
  protect,
  authorizeRoles("admin","receptionist","dentist"),
  ctrl.getTodayAppointments
);

// GET /api/appointments/upcoming
router.get("/upcoming",
  protect,
  authorizeRoles("admin","receptionist","dentist","patient"),
  ctrl.getUpcomingAppointments
);

// GET /api/appointments/my
router.get("/my",
  protect,
  authorizeRoles("admin","receptionist","dentist","patient"),
  validateListQuery,
  ctrl.getMyAppointments
);

// ─── Collection routes ────────────────────────────────────────────────────────

// POST /api/appointments
router.post("/",
  protect,
  authorizeRoles("admin","receptionist","patient"),
  validateCreateAppointment,
  ctrl.createAppointment
);

// GET /api/appointments
router.get("/",
  protect,
  authorizeRoles("admin","receptionist","dentist","patient"),
  validateListQuery,
  ctrl.listAppointments
);

// ─── Dynamic /:id routes ──────────────────────────────────────────────────────

// GET /api/appointments/:id
router.get("/:id",
  protect,
  authorizeRoles("admin","receptionist","dentist","patient"),
  validateAppointmentId,
  ctrl.getAppointmentById
);

// PATCH /api/appointments/:id/reschedule
router.patch("/:id/reschedule",
  protect,
  authorizeRoles("admin","receptionist","patient"),
  validateReschedule,
  ctrl.rescheduleAppointment
);

// PATCH /api/appointments/:id/cancel
router.patch("/:id/cancel",
  protect,
  authorizeRoles("admin","receptionist","patient"),
  validateCancel,
  ctrl.cancelAppointment
);

// PATCH /api/appointments/:id/status
router.patch("/:id/status",
  protect,
  authorizeRoles("admin","receptionist","dentist"),
  validateStatusUpdate,
  ctrl.updateStatus
);

module.exports = router;
