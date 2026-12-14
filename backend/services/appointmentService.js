/**
 * services/appointmentService.js
 * --------------------------------
 * Business logic for the Appointment Management module.
 * Uses MongoDB Atlas transactions for atomic booking and rescheduling.
 * Timezone: Asia/Kolkata for slot generation; UTC for storage.
 */

const mongoose = require("mongoose");
const moment   = require("moment-timezone");

const Appointment             = require("../models/Appointment");
const AppointmentSlotReservation = require("../models/AppointmentSlotReservation");
const Dentist                 = require("../models/Dentist");
const Patient                 = require("../models/Patient");

const CLINIC_TZ    = "Asia/Kolkata";
const SLOT_MINUTES = parseInt(process.env.APPOINTMENT_SLOT_MINUTES, 10) || 30;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Converts a date string (YYYY-MM-DD) and time string (HH:mm) in the clinic
 * timezone to a UTC Date object.
 */
function toUTC(dateStr, timeStr) {
  return moment.tz(`${dateStr} ${timeStr}`, "YYYY-MM-DD HH:mm", CLINIC_TZ).utc().toDate();
}

/**
 * Returns the ISO weekday name (e.g. "Monday") for a local date string.
 */
function getDayName(dateStr) {
  return moment.tz(dateStr, "YYYY-MM-DD", CLINIC_TZ).format("dddd");
}

/**
 * Generates an array of available slot start times (HH:mm) for a dentist on
 * a given date, excluding already-booked slots.
 */
async function generateAvailableSlots(dentist, dateStr) {
  const dayName = getDayName(dateStr);
  if (!dentist.workingDays.includes(dayName)) return [];

  const { startTime, endTime } = dentist.workingHours;
  const slotStart = moment.tz(`${dateStr} ${startTime}`, "YYYY-MM-DD HH:mm", CLINIC_TZ);
  const slotEnd   = moment.tz(`${dateStr} ${endTime}`,   "YYYY-MM-DD HH:mm", CLINIC_TZ);
  const now       = moment.tz(CLINIC_TZ);

  const slots = [];
  const current = slotStart.clone();
  while (current.clone().add(SLOT_MINUTES, "minutes").isSameOrBefore(slotEnd)) {
    slots.push(current.clone());
    current.add(SLOT_MINUTES, "minutes");
  }

  // Filter past slots
  const futureSlots = slots.filter((s) => s.isAfter(now));

  // Find booked slots for the dentist on this date
  const dayStart = moment.tz(dateStr, "YYYY-MM-DD", CLINIC_TZ).startOf("day").utc().toDate();
  const dayEnd   = moment.tz(dateStr, "YYYY-MM-DD", CLINIC_TZ).endOf("day").utc().toDate();
  const booked   = await AppointmentSlotReservation.find({
    dentistId: dentist._id,
    slotStartAt: { $gte: dayStart, $lte: dayEnd },
  }).select("slotStartAt");
  const bookedUTCSet = new Set(booked.map((b) => b.slotStartAt.getTime()));

  return futureSlots
    .filter((s) => !bookedUTCSet.has(s.utc().toDate().getTime()))
    .map((s) => s.format("HH:mm"));
}

/**
 * Validates that a given dateStr + startTimeStr aligns with generated slots
 * and returns the UTC slot start and end Date objects.
 */
function computeSlotTimes(dateStr, startTimeStr) {
  const slotStartUTC = toUTC(dateStr, startTimeStr);
  const slotEndUTC   = new Date(slotStartUTC.getTime() + SLOT_MINUTES * 60 * 1000);
  return { slotStartUTC, slotEndUTC };
}

// ─── Status Transition Map ────────────────────────────────────────────────────
const ALLOWED_TRANSITIONS = {
  pending:    ["confirmed", "cancelled"],
  confirmed:  ["checked_in", "cancelled", "no_show"],
  checked_in: ["in_progress"],
  in_progress:["completed"],
  completed:  [],
  cancelled:  [],
  no_show:    [],
};

const TERMINAL_STATUSES = ["completed", "cancelled", "no_show"];

function validateTransition(from, to) {
  const allowed = ALLOWED_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    const err = new Error(`Cannot transition from '${from}' to '${to}'. Allowed: [${allowed.join(", ")}]`);
    err.statusCode = 422;
    throw err;
  }
}

// ─── Build role-based query filter ───────────────────────────────────────────
async function buildRoleFilter(user) {
  if (user.role === "admin" || user.role === "receptionist") return {};
  if (user.role === "dentist") {
    const dentist = await Dentist.findOne({ userId: user._id });
    if (!dentist) {
      const err = new Error("Dentist profile not found for your account.");
      err.statusCode = 404; throw err;
    }
    return { dentistId: dentist._id };
  }
  if (user.role === "patient") {
    const patient = await Patient.findOne({ userId: user._id });
    if (!patient) {
      const err = new Error("Patient profile not found for your account. Please contact reception to register your profile.");
      err.statusCode = 404; throw err;
    }
    return { patientId: patient._id };
  }
  const err = new Error("Access denied."); err.statusCode = 403; throw err;
}

// ─── CREATE APPOINTMENT ───────────────────────────────────────────────────────
async function createAppointment(body, user, options = {}) {
  const { patientId, dentistId, appointmentDate, startTime, reasonForVisit, appointmentType, notes } = body;
  let session = options.session;
  const ownsSession = !session;

  // 1. Resolve patient (patients can only book for themselves)
  let patient;
  let patientQuery;
  if (user.role === "patient") {
    patientQuery = Patient.findOne({ userId: user._id, _id: patientId });
  } else {
    patientQuery = Patient.findById(patientId);
  }
  if (session) patientQuery = patientQuery.session(session);
  patient = await patientQuery;
  if (user.role !== "patient") {
    if (!patient) { const err = new Error("Patient not found."); err.statusCode = 404; throw err; }
  }
  if (user.role === "patient" && !patient) {
    const err = new Error("You can only book appointments for your own patient profile.");
    err.statusCode = 403; throw err;
  }
  if (!patient.isActive) {
    const err = new Error("Patient account is inactive."); err.statusCode = 400; throw err;
  }

  // 2. Resolve dentist
  let dentistQuery = Dentist.findById(dentistId);
  if (session) dentistQuery = dentistQuery.session(session);
  const dentist = await dentistQuery;
  if (!dentist) { const err = new Error("Dentist not found."); err.statusCode = 404; throw err; }
  if (!dentist.isActive) {
    const err = new Error("Dentist is currently inactive."); err.statusCode = 400; throw err;
  }

  // 3. Validate date/time (service handling inserted before)
  // If a dental service is specified, validate it and fetch details
  let service = null;
  if (body.dentalServiceId) {
    const DentalService = require('../models/DentalService');
    let serviceQuery = DentalService.findById(body.dentalServiceId);
    if (session) serviceQuery = serviceQuery.session(session);
    service = await serviceQuery;
    if (!service) {
      const err = new Error('Dental service not found.');
      err.statusCode = 404; throw err;
    }
    if (!service.isActive) {
      const err = new Error('Selected dental service is inactive.');
      err.statusCode = 400; throw err;
    }
    // Verify service category is active
    const ServiceCategory = require('../models/ServiceCategory');
    let categoryQuery = ServiceCategory.findById(service.categoryId);
    if (session) categoryQuery = categoryQuery.session(session);
    const category = await categoryQuery;
    if (!category || !category.isActive) {
      const err = new Error('The category of the selected service is inactive.');
      err.statusCode = 400; throw err;
    }
    // Verify dentist is assigned to this service
    if (!service.assignedDentists.some((assignedId) => String(assignedId) === String(dentist._id))) {
      const err = new Error('The selected dentist does not provide the chosen service.');
      err.statusCode = 400; throw err;
    }
  }
  // 3. Validate date/time
  const dayName = getDayName(appointmentDate);
  if (!dentist.workingDays.includes(dayName)) {
    const err = new Error(`Dentist does not work on ${dayName}.`); err.statusCode = 400; throw err;
  }

  const slotStartLocal = moment.tz(`${appointmentDate} ${startTime}`, "YYYY-MM-DD HH:mm", CLINIC_TZ);
  if (slotStartLocal.isSameOrBefore(moment.tz(CLINIC_TZ))) {
    const err = new Error("Appointment date and time must be in the future."); err.statusCode = 400; throw err;
  }

  // Validate alignment with working hours
  const workStart = moment.tz(`${appointmentDate} ${dentist.workingHours.startTime}`, "YYYY-MM-DD HH:mm", CLINIC_TZ);
  const workEnd   = moment.tz(`${appointmentDate} ${dentist.workingHours.endTime}`,   "YYYY-MM-DD HH:mm", CLINIC_TZ);
  if (slotStartLocal.isBefore(workStart) || slotStartLocal.clone().add(SLOT_MINUTES,"minutes").isAfter(workEnd)) {
    const err = new Error(`Appointment must be within working hours ${dentist.workingHours.startTime} - ${dentist.workingHours.endTime}.`);
    err.statusCode = 400; throw err;
  }

  // Validate slot alignment
  const diffMinutes = slotStartLocal.diff(workStart, "minutes");
  if (diffMinutes % SLOT_MINUTES !== 0) {
    const err = new Error(`Start time must align to ${SLOT_MINUTES}-minute slot boundaries starting from ${dentist.workingHours.startTime}.`);
    err.statusCode = 400; throw err;
  }

  const { slotStartUTC, slotEndUTC } = computeSlotTimes(appointmentDate, startTime);

  // 4. Determine booking source
  const bookingSource = user.role === "admin"
    ? "Admin"
    : user.role === "receptionist"
      ? "Receptionist"
      : user.role === "dentist"
        ? "Dentist"
        : "Patient";

  // 5. Transaction: create appointment + reservation atomically
  if (!session) session = await mongoose.startSession();
  let appointment;
  let bookingService = service;
  try {
    if (ownsSession) session.startTransaction();

    // Write to both service-state documents so booking and deactivation
    // transactions conflict rather than committing against stale availability.
    if (body.dentalServiceId) {
      const DentalService = require('../models/DentalService');
      const ServiceCategory = require('../models/ServiceCategory');
      const currentService = await DentalService.findOneAndUpdate(
        { _id: body.dentalServiceId, isActive: true },
        { $inc: { bookingGuardVersion: 1 } },
        { returnDocument: 'after', session }
      );
      if (!currentService || !currentService.isActive) {
        const err = new Error('Selected dental service is inactive or no longer available.');
        err.statusCode = 400; throw err;
      }
      const currentCategory = await ServiceCategory.findOneAndUpdate(
        { _id: currentService.categoryId, isActive: true },
        { $inc: { bookingGuardVersion: 1 } },
        { returnDocument: 'after', session }
      );
      if (!currentCategory || !currentCategory.isActive) {
        const err = new Error('The category of the selected service is inactive.');
        err.statusCode = 400; throw err;
      }
      if (!currentService.assignedDentists.some((assignedId) => String(assignedId) === String(dentist._id))) {
        const err = new Error('The selected dentist does not provide the chosen service.');
        err.statusCode = 400; throw err;
      }
      bookingService = currentService;
    }

    // Create appointment (pre-validate generates appointmentId)
    const apptDoc = new Appointment({
      patientId: patient._id,
      dentistId: dentist._id,
      appointmentDate: moment.tz(appointmentDate, "YYYY-MM-DD", CLINIC_TZ).startOf("day").utc().toDate(),
      startTime: slotStartUTC,
      endTime: slotEndUTC,
      durationMinutes: SLOT_MINUTES,
      reasonForVisit,
      appointmentType,
      status: "pending",
      bookingSource,
      bookedBy: user._id,
      consultationFee: bookingService ? bookingService.price : dentist.consultationFee,
      dentalServiceId: bookingService ? bookingService._id : undefined,
      serviceSnapshot: bookingService ? {
        serviceName: bookingService.serviceName,
        price: bookingService.price,
        currency: bookingService.currency,
        durationMinutes: bookingService.durationMinutes,
      } : undefined,
      notes: notes || null,
    });
    apptDoc.$session(session);
    await apptDoc.validate();
    const [saved] = await Appointment.create([apptDoc.toObject()], { session });

    // Create slot reservations (dentist + patient)
    await AppointmentSlotReservation.create(
      [
        { appointmentId: saved._id, dentistId: dentist._id, patientId: patient._id, slotStartAt: slotStartUTC, slotEndAt: slotEndUTC },
      ],
      { session }
    );

    if (ownsSession) await session.commitTransaction();
    appointment = saved;
  } catch (err) {
    if (ownsSession) await session.abortTransaction();
    if (err.code === 11000) {
      const conflict = new Error("The selected time slot is already booked. Please choose another slot.");
      conflict.statusCode = 409; throw conflict;
    }
    if (err.hasErrorLabel?.('TransientTransactionError') || err.code === 112) {
      const conflict = new Error("Service availability changed during booking. Please retry.");
      conflict.statusCode = 409; throw conflict;
    }
    throw err;
  } finally {
    if (ownsSession) await session.endSession();
  }

  return appointment;
}

// ─── LIST APPOINTMENTS ────────────────────────────────────────────────────────
async function listAppointments(queryParams, user) {
  const {
    page = 1, limit = 10, sortBy = "appointmentDate", sortOrder = "asc",
    status, appointmentType, dentistId, patientId, dateFrom, dateTo, search,
  } = queryParams;

  const skip = (parseInt(page) - 1) * parseInt(limit);
  const lim  = Math.min(parseInt(limit), 100);
  const sort  = { [sortBy]: sortOrder === "desc" ? -1 : 1 };

  const roleFilter = await buildRoleFilter(user);
  const filter = { ...roleFilter };

  if (status) filter.status = status;
  if (appointmentType) filter.appointmentType = appointmentType;
  if (dentistId && (user.role === "admin" || user.role === "receptionist")) filter.dentistId = dentistId;
  if (patientId && (user.role === "admin" || user.role === "receptionist")) filter.patientId = patientId;

  if (dateFrom || dateTo) {
    filter.appointmentDate = {};
    if (dateFrom) filter.appointmentDate.$gte = moment.tz(dateFrom, "YYYY-MM-DD", CLINIC_TZ).startOf("day").utc().toDate();
    if (dateTo)   filter.appointmentDate.$lte = moment.tz(dateTo,   "YYYY-MM-DD", CLINIC_TZ).endOf("day").utc().toDate();
  }

  if (search) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.appointmentId = { $regex: escaped, $options: "i" };
  }

  const [appointments, total] = await Promise.all([
    Appointment.find(filter)
      .populate("patientId", "fullName patientId phone")
      .populate("dentistId", "fullName dentistId specialization")
      .sort(sort)
      .skip(skip)
      .limit(lim)
      .lean(),
    Appointment.countDocuments(filter),
  ]);

  return {
    appointments,
    pagination: {
      currentPage: parseInt(page),
      totalPages: Math.ceil(total / lim),
      totalAppointments: total,
      limit: lim,
    },
  };
}

// ─── GET AVAILABILITY ─────────────────────────────────────────────────────────
async function getAvailableSlots(dentistId, dateStr) {
  const dentist = await Dentist.findById(dentistId);
  if (!dentist) { const err = new Error("Dentist not found."); err.statusCode = 404; throw err; }
  if (!dentist.isActive) { const err = new Error("Dentist is inactive."); err.statusCode = 400; throw err; }
  const slots = await generateAvailableSlots(dentist, dateStr);
  return { dentistId, date: dateStr, dayName: getDayName(dateStr), slots, slotDurationMinutes: SLOT_MINUTES };
}

// ─── GET APPOINTMENT BY ID ────────────────────────────────────────────────────
async function getAppointmentById(id, user) {
  const filter = mongoose.Types.ObjectId.isValid(id) ? { _id: id } : { appointmentId: id };
  const apt = await Appointment.findOne(filter)
    .populate("patientId", "fullName patientId phone gender")
    .populate("dentistId", "fullName dentistId specialization consultationFee")
    .populate("bookedBy", "fullName email role")
    .lean();
  if (!apt) { const err = new Error("Appointment not found."); err.statusCode = 404; throw err; }

  // Record-level authorization
  if (user.role === "patient") {
    const patient = await Patient.findOne({ userId: user._id });
    if (!patient || String(apt.patientId._id) !== String(patient._id)) {
      const err = new Error("Access denied."); err.statusCode = 403; throw err;
    }
  } else if (user.role === "dentist") {
    const dentist = await Dentist.findOne({ userId: user._id });
    if (!dentist || String(apt.dentistId._id) !== String(dentist._id)) {
      const err = new Error("Access denied."); err.statusCode = 403; throw err;
    }
  }
  return apt;
}

// ─── RESCHEDULE ───────────────────────────────────────────────────────────────
async function rescheduleAppointment(id, body, user) {
  const { appointmentDate, startTime } = body;
  const apt = await Appointment.findById(id);
  if (!apt) { const err = new Error("Appointment not found."); err.statusCode = 404; throw err; }

  if (!["pending", "confirmed"].includes(apt.status)) {
    const err = new Error(`Cannot reschedule a ${apt.status} appointment.`); err.statusCode = 400; throw err;
  }

  // Authorization
  if (user.role === "patient") {
    const patient = await Patient.findOne({ userId: user._id });
    if (!patient || String(apt.patientId) !== String(patient._id)) {
      const err = new Error("Access denied."); err.statusCode = 403; throw err;
    }
    if (apt.startTime <= new Date()) {
      const err = new Error("Cannot reschedule a past appointment."); err.statusCode = 400; throw err;
    }
  }

  const dentist = await Dentist.findById(apt.dentistId);
  if (!dentist || !dentist.isActive) {
    const err = new Error("Dentist is inactive."); err.statusCode = 400; throw err;
  }

  const dayName = getDayName(appointmentDate);
  if (!dentist.workingDays.includes(dayName)) {
    const err = new Error(`Dentist does not work on ${dayName}.`); err.statusCode = 400; throw err;
  }

  const newSlotStart = moment.tz(`${appointmentDate} ${startTime}`, "YYYY-MM-DD HH:mm", CLINIC_TZ);
  if (newSlotStart.isSameOrBefore(moment.tz(CLINIC_TZ))) {
    const err = new Error("New appointment time must be in the future."); err.statusCode = 400; throw err;
  }

  const workStart = moment.tz(`${appointmentDate} ${dentist.workingHours.startTime}`, "YYYY-MM-DD HH:mm", CLINIC_TZ);
  const workEnd   = moment.tz(`${appointmentDate} ${dentist.workingHours.endTime}`,   "YYYY-MM-DD HH:mm", CLINIC_TZ);
  if (newSlotStart.isBefore(workStart) || newSlotStart.clone().add(SLOT_MINUTES,"minutes").isAfter(workEnd)) {
    const err = new Error("New time is outside dentist working hours."); err.statusCode = 400; throw err;
  }

  const diffMinutes = newSlotStart.diff(workStart, "minutes");
  if (diffMinutes % SLOT_MINUTES !== 0) {
    const err = new Error(`Start time must align to ${SLOT_MINUTES}-minute slot boundaries.`); err.statusCode = 400; throw err;
  }

  const { slotStartUTC: newStartUTC, slotEndUTC: newEndUTC } = computeSlotTimes(appointmentDate, startTime);

  const session = await mongoose.startSession();
  let updated;
  try {
    session.startTransaction();

    if (apt.dentalServiceId) {
      const DentalService = require('../models/DentalService');
      const ServiceCategory = require('../models/ServiceCategory');
      const currentService = await DentalService.findById(apt.dentalServiceId).session(session);
      if (!currentService || !currentService.isActive) {
        const err = new Error('The linked dental service is inactive or no longer available.');
        err.statusCode = 400; throw err;
      }
      const currentCategory = await ServiceCategory.findById(currentService.categoryId).session(session);
      if (!currentCategory || !currentCategory.isActive) {
        const err = new Error('The category of the linked dental service is inactive.');
        err.statusCode = 400; throw err;
      }
      if (!currentService.assignedDentists.some((assignedId) => String(assignedId) === String(dentist._id))) {
        const err = new Error('The dentist no longer provides the linked dental service.');
        err.statusCode = 400; throw err;
      }
    }

    // Create new reservation first (will fail with 11000 if conflict)
    const patient = await Patient.findById(apt.patientId);
    await AppointmentSlotReservation.create(
      [{ appointmentId: apt._id, dentistId: apt.dentistId, patientId: apt.patientId, slotStartAt: newStartUTC, slotEndAt: newEndUTC }],
      { session }
    );

    // Update appointment
    updated = await Appointment.findByIdAndUpdate(
      apt._id,
      {
        $set: { appointmentDate: moment.tz(appointmentDate, "YYYY-MM-DD", CLINIC_TZ).startOf("day").utc().toDate(), startTime: newStartUTC, endTime: newEndUTC },
        $push: { rescheduleHistory: { previousDate: apt.appointmentDate, previousStartTime: apt.startTime, previousEndTime: apt.endTime, changedBy: user._id } },
      },
      { returnDocument: 'after', session }
    );

    // Release old reservation
    await AppointmentSlotReservation.deleteOne({ appointmentId: apt._id, slotStartAt: apt.startTime }, { session });

    await session.commitTransaction();
  } catch (err) {
    await session.abortTransaction();
    if (err.code === 11000) {
      const conflict = new Error("The new time slot is already booked."); conflict.statusCode = 409; throw conflict;
    }
    throw err;
  } finally {
    session.endSession();
  }
  return updated;
}

// ─── CANCEL APPOINTMENT ───────────────────────────────────────────────────────
async function cancelAppointment(id, body, user) {
  const { cancellationReason } = body;
  const apt = await Appointment.findById(id);
  if (!apt) { const err = new Error("Appointment not found."); err.statusCode = 404; throw err; }

  if (TERMINAL_STATUSES.includes(apt.status)) {
    const err = new Error(`Cannot cancel a ${apt.status} appointment.`); err.statusCode = 400; throw err;
  }

  // Record-level auth
  if (user.role === "patient") {
    const patient = await Patient.findOne({ userId: user._id });
    if (!patient || String(apt.patientId) !== String(patient._id)) {
      const err = new Error("Access denied."); err.statusCode = 403; throw err;
    }
    if (!["pending","confirmed"].includes(apt.status)) {
      const err = new Error("Patients can only cancel pending or confirmed appointments."); err.statusCode = 400; throw err;
    }
    if (apt.startTime <= new Date()) {
      const err = new Error("Cannot cancel a past appointment."); err.statusCode = 400; throw err;
    }
  } else if (user.role === "dentist") {
    const err = new Error("Dentists cannot cancel appointments."); err.statusCode = 403; throw err;
  }

  const session = await mongoose.startSession();
  let updated;
  try {
    session.startTransaction();
    updated = await Appointment.findByIdAndUpdate(
      apt._id,
      { $set: { status: "cancelled", cancellationReason, cancelledBy: user._id, cancelledAt: new Date() } },
      { returnDocument: 'after', session }
    );
    await AppointmentSlotReservation.deleteOne({ appointmentId: apt._id }, { session });
    await session.commitTransaction();
  } catch (err) {
    await session.abortTransaction(); throw err;
  } finally {
    session.endSession();
  }
  return updated;
}

// ─── UPDATE STATUS ────────────────────────────────────────────────────────────
async function updateAppointmentStatus(id, body, user) {
  const { status, notes } = body;
  const apt = await Appointment.findById(id);
  if (!apt) { const err = new Error("Appointment not found."); err.statusCode = 404; throw err; }

  validateTransition(apt.status, status);

  // Role restrictions
  if (user.role === "dentist") {
    const dentist = await Dentist.findOne({ userId: user._id });
    if (!dentist || String(apt.dentistId) !== String(dentist._id)) {
      const err = new Error("You can only update appointments assigned to you."); err.statusCode = 403; throw err;
    }
    if (!["in_progress","completed"].includes(status) && !["checked_in","in_progress"].includes(apt.status)) {
      const err = new Error("Dentists can only start or complete consultations."); err.statusCode = 403; throw err;
    }
  } else if (user.role === "patient") {
    const err = new Error("Patients cannot update appointment status directly."); err.statusCode = 403; throw err;
  }

  const tsMap = { confirmed: "confirmedAt", checked_in: "checkedInAt", in_progress: "startedAt", completed: "completedAt" };
  const updateSet = { status };
  if (notes) updateSet.notes = notes;
  if (tsMap[status]) updateSet[tsMap[status]] = new Date();

  // For no_show or cancel release reservation
  const session = await mongoose.startSession();
  let updated;
  try {
    session.startTransaction();
    updated = await Appointment.findByIdAndUpdate(apt._id, { $set: updateSet }, { returnDocument: 'after', session });
    if (["no_show"].includes(status)) {
      await AppointmentSlotReservation.deleteOne({ appointmentId: apt._id }, { session });
    }
    await session.commitTransaction();
  } catch (err) {
    await session.abortTransaction(); throw err;
  } finally {
    session.endSession();
  }
  return updated;
}

// ─── TODAY'S APPOINTMENTS ─────────────────────────────────────────────────────
async function getTodayAppointments(user) {
  const todayStart = moment.tz(CLINIC_TZ).startOf("day").utc().toDate();
  const todayEnd   = moment.tz(CLINIC_TZ).endOf("day").utc().toDate();
  const roleFilter = await buildRoleFilter(user);
  return Appointment.find({ ...roleFilter, appointmentDate: { $gte: todayStart, $lte: todayEnd } })
    .populate("patientId", "fullName patientId phone")
    .populate("dentistId", "fullName dentistId specialization")
    .sort({ startTime: 1 })
    .lean();
}

// ─── UPCOMING APPOINTMENTS ────────────────────────────────────────────────────
async function getUpcomingAppointments(user) {
  const now = new Date();
  const roleFilter = await buildRoleFilter(user);
  return Appointment.find({ ...roleFilter, startTime: { $gt: now }, status: { $in: ["pending","confirmed","checked_in"] } })
    .populate("patientId", "fullName patientId phone")
    .populate("dentistId", "fullName dentistId specialization")
    .sort({ startTime: 1 })
    .limit(50)
    .lean();
}

// ─── MY APPOINTMENTS ──────────────────────────────────────────────────────────
async function getMyAppointments(user, queryParams) {
  return listAppointments(queryParams, user);
}

// ─── STATISTICS ───────────────────────────────────────────────────────────────
async function getStats(user, queryParams) {
  const { startDate, endDate } = queryParams;
  const roleFilter = await buildRoleFilter(user);

  // Role guard: patients cannot access stats
  if (user.role === "patient") {
    const err = new Error("Patients cannot access appointment statistics."); err.statusCode = 403; throw err;
  }

  const matchBase = { ...roleFilter };
  if (startDate || endDate) {
    matchBase.appointmentDate = {};
    if (startDate) matchBase.appointmentDate.$gte = moment.tz(startDate, "YYYY-MM-DD", CLINIC_TZ).startOf("day").utc().toDate();
    if (endDate)   matchBase.appointmentDate.$lte = moment.tz(endDate,   "YYYY-MM-DD", CLINIC_TZ).endOf("day").utc().toDate();

    // Enforce max 365-day window for daily stats
    if (startDate && endDate) {
      const diff = moment(endDate).diff(moment(startDate), "days");
      if (diff > 365) {
        const err = new Error("Date range for statistics cannot exceed 365 days."); err.statusCode = 400; throw err;
      }
    }
  }

  const todayStart = moment.tz(CLINIC_TZ).startOf("day").utc().toDate();
  const todayEnd   = moment.tz(CLINIC_TZ).endOf("day").utc().toDate();

  // Last 30 days for daily breakdown
  const thirtyDaysAgo = moment.tz(CLINIC_TZ).subtract(29, "days").startOf("day").utc().toDate();

  const [statusCounts, dentistCounts, typeCounts, dailyCounts, todayCount, upcomingCount] = await Promise.all([
    Appointment.aggregate([
      { $match: matchBase },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    Appointment.aggregate([
      { $match: matchBase },
      { $group: { _id: "$dentistId", count: { $sum: 1 } } },
      { $lookup: { from: "dentists", localField: "_id", foreignField: "_id", as: "dentist" } },
      { $unwind: { path: "$dentist", preserveNullAndEmpty: true } },
      { $project: { dentistName: { $ifNull: ["$dentist.fullName","Unknown"] }, dentistId: { $ifNull: ["$dentist.dentistId",""] }, count: 1 } },
      { $sort: { count: -1 } },
    ]),
    Appointment.aggregate([
      { $match: matchBase },
      { $group: { _id: "$appointmentType", count: { $sum: 1 } } },
    ]),
    Appointment.aggregate([
      { $match: { ...matchBase, appointmentDate: { $gte: startDate ? matchBase.appointmentDate.$gte : thirtyDaysAgo, $lte: todayEnd } } },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$appointmentDate", timezone: CLINIC_TZ } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
    Appointment.countDocuments({ ...matchBase, appointmentDate: { $gte: todayStart, $lte: todayEnd } }),
    Appointment.countDocuments({ ...matchBase, startTime: { $gt: new Date() }, status: { $in: ["pending","confirmed","checked_in"] } }),
  ]);

  const statusMap = {};
  for (const s of statusCounts) statusMap[s._id] = s.count;
  const total = Object.values(statusMap).reduce((a,b) => a+b, 0);

  return {
    totalAppointments: total,
    todayAppointments: todayCount,
    upcomingAppointments: upcomingCount,
    byStatus: {
      pending:    statusMap.pending    || 0,
      confirmed:  statusMap.confirmed  || 0,
      checked_in: statusMap.checked_in || 0,
      in_progress:statusMap.in_progress|| 0,
      completed:  statusMap.completed  || 0,
      cancelled:  statusMap.cancelled  || 0,
      no_show:    statusMap.no_show    || 0,
    },
    byDentist: dentistCounts.map((d) => ({ dentistId: d.dentistId, name: d.dentistName, count: d.count })),
    byType: typeCounts.reduce((acc,t) => { acc[t._id] = t.count; return acc; }, {}),
    dailyCounts: dailyCounts.map((d) => ({ date: d._id, count: d.count })),
  };
}

module.exports = {
  createAppointment,
  listAppointments,
  getAvailableSlots,
  getAppointmentById,
  rescheduleAppointment,
  cancelAppointment,
  updateAppointmentStatus,
  getTodayAppointments,
  getUpcomingAppointments,
  getMyAppointments,
  getStats,
};
