const mongoose = require('mongoose');
const { Schema } = mongoose;
const Counter = require('./Counter');

/**
 * Appointment Schema
 * Stores all appointment related information.
 * Uses UTC timestamps internally.
 */
const appointmentSchema = new Schema(
  {
    appointmentId: {
      type: String,
      unique: true,
      required: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
      required: true,
      index: true,
    },
    dentistId: {
      type: Schema.Types.ObjectId,
      ref: 'Dentist',
      required: true,
      index: true,
    },
    appointmentDate: {
      // Date part only (YYYY-MM-DD) stored as Date at 00:00 UTC
      type: Date,
      required: true,
    },
    startTime: {
      // UTC DateTime for start of appointment (full ISO string)
      type: Date,
      required: true,
    },
    endTime: {
      type: Date,
      required: true,
    },
    durationMinutes: {
      type: Number,
      required: true,
    },
    reasonForVisit: { type: String, required: true },
    appointmentType: {
      type: String,
      enum: ['Consultation', 'Follow-up', 'Emergency'],
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show'],
      default: 'pending',
    },
    bookingSource: {
      type: String,
      enum: ['Patient', 'Admin', 'Receptionist', 'Dentist'],
      required: true,
    },
    bookedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    consultationFee: { type: Number, required: true },
    notes: { type: String },
    cancellationReason: { type: String },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
    cancelledAt: { type: Date },
    dentalServiceId: { type: Schema.Types.ObjectId, ref: 'DentalService' },
    serviceSnapshot: {
      serviceName: { type: String },
      price: { type: Number },
      currency: { type: String, default: 'INR' },
      durationMinutes: { type: Number },
    },
    rescheduleHistory: [
      {
        previousDate: Date,
        previousStartTime: Date,
        previousEndTime: Date,
        changedAt: { type: Date, default: Date.now },
        changedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      },
    ],
    confirmedAt: { type: Date },
    checkedInAt: { type: Date },
    startedAt: { type: Date },
    completedAt: { type: Date },
    prescriptionGuardVersion: { type: Number, default: 0, select: false },
  },
  { timestamps: true }
);

// Indexes for fast lookup
appointmentSchema.index({ patientId: 1, startTime: 1 }, { name: 'patientStartIdx' });
appointmentSchema.index({ dentistId: 1, startTime: 1 }, { name: 'dentistStartIdx' });
appointmentSchema.index({ appointmentDate: 1 }, { name: 'dateIdx' });
appointmentSchema.index({ status: 1 }, { name: 'statusIdx' });

/**
 * Pre‑save hook to generate sequential appointmentId if not set.
 */
appointmentSchema.pre('validate', async function () {
  if (!this.appointmentId) {
    let counterQuery = Counter.findOneAndUpdate(
      { _id: 'appointmentId' },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
    );
    if (this.$session()) counterQuery = counterQuery.session(this.$session());
    const counter = await counterQuery;
    this.appointmentId = `DENT-APT-${String(counter.seq).padStart(6, '0')}`;
  }
});

module.exports = mongoose.model('Appointment', appointmentSchema);
