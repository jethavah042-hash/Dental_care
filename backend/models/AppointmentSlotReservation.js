const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Appointment Slot Reservation Schema
 * Used to ensure atomic reservation of a time slot for a dentist and patient.
 * The reservation is kept for the lifetime of the appointment and released on
 * cancellation, reschedule or no-show.
 */
const appointmentSlotReservationSchema = new Schema(
  {
    appointmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true,
      index: true,
    },
    dentistId: {
      type: Schema.Types.ObjectId,
      ref: 'Dentist',
      required: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
      required: true,
    },
    slotStartAt: {
      type: Date,
      required: true,
    },
    slotEndAt: {
      type: Date,
      required: true,
    },
  },
  { timestamps: true }
);

// Unique index to prevent dentist double‑booking on the same slot
appointmentSlotReservationSchema.index(
  { dentistId: 1, slotStartAt: 1 },
  { unique: true, name: 'uniqueDentistSlot' }
);

// Unique index to prevent patient double‑booking on the same slot
appointmentSlotReservationSchema.index(
  { patientId: 1, slotStartAt: 1 },
  { unique: true, name: 'uniquePatientSlot' }
);

module.exports = mongoose.model('AppointmentSlotReservation', appointmentSlotReservationSchema);
