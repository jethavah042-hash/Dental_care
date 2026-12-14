const mongoose = require('mongoose');
const { Schema } = mongoose;
const Counter = require('./Counter');

/**
 * Treatment Schema
 * Represents a clinical treatment record for a patient.
 */
const treatmentSchema = new Schema(
  {
    treatmentId: { type: String, unique: true, required: true },
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
    dentistId: { type: Schema.Types.ObjectId, ref: 'Dentist', required: true, index: true },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', required: true },
    dentalServiceId: { type: Schema.Types.ObjectId, ref: 'DentalService' },
    serviceSnapshot: {
      serviceId: String,
      serviceName: String,
      categoryName: String,
      price: Number,
      currency: { type: String, default: 'INR' },
      estimatedDurationMinutes: Number,
      capturedAt: { type: Date, default: Date.now },
    },
    treatmentTitle: { type: String, required: true, maxlength: 150 },
    chiefComplaint: { type: String, required: true, maxlength: 2000 },
    symptoms: [{ type: String }],
    medicalHistorySnapshot: {
      allergies: [{ type: String }],
      conditions: [{ type: String }],
      medications: [{ type: String }],
      remarks: String,
    },
    clinicalExamination: {}, // flexible sub‑document, validated in service layer
    diagnoses: [
      {
        diagnosisName: { type: String, required: true },
        diagnosisCode: String,
        codingSystem: String,
        description: String,
        toothNumbers: [{ type: String }],
        severity: { type: String, enum: ['mild', 'moderate', 'severe', 'unspecified'] },
        diagnosisType: { type: String, enum: ['provisional', 'confirmed', 'differential'] },
        diagnosedBy: { type: Schema.Types.ObjectId, ref: 'Dentist' },
        diagnosedAt: { type: Date, default: Date.now },
        clinicalFindings: String,
        status: { type: String, enum: ['active', 'resolved', 'revised', 'entered_in_error'] },
        revisionReason: String,
      },
    ],
    affectedTeeth: [{ type: String }], // validated against FDI numbers
    treatmentPlan: [
      {
        procedureName: { type: String, required: true },
        dentalServiceId: { type: Schema.Types.ObjectId, ref: 'DentalService' },
        serviceSnapshot: {}, // will store snapshot of linked DentalService
        toothNumbers: [{ type: String }],
        description: String,
        sequenceOrder: Number,
        estimatedCost: { type: Number, min: 0 },
        estimatedDurationMinutes: Number,
        priority: { type: String, enum: ['routine', 'urgent', 'emergency'] },
        isRequired: { type: Boolean, default: true },
        status: { type: String, enum: ['planned', 'in_progress', 'completed', 'deferred', 'cancelled'], default: 'planned' },
        plannedDate: Date,
        completedAt: Date,
        completedBy: { type: Schema.Types.ObjectId, ref: 'Dentist' },
        clinicalOutcome: String,
        cancellationReason: String,
      },
    ],
    priority: { type: String, enum: ['routine', 'urgent', 'emergency'], default: 'routine' },
    status: {
      type: String,
      enum: ['draft', 'planned', 'in_progress', 'on_hold', 'completed', 'cancelled', 'discontinued'],
      default: 'draft',
    },
    estimatedCost: { type: Number, min: 0, default: 0 },
    currency: { type: String, default: 'INR' },
    progressPercentage: { type: Number, min: 0, max: 100, default: 0 },
    plannedStartDate: Date,
    actualStartDate: Date,
    expectedCompletionDate: Date,
    completedAt: Date,
    followUpDate: Date,
    followUpReason: { type: String, trim: true, maxlength: 500 },
    followUpInstructions: String,
    followUpAppointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment' },
    patientInstructions: String,
    clinicalNotes: String, // restricted field, not exposed to non‑clinical roles
    outcome: String,
    discontinuationReason: String,
    cancellationReason: String,
    releasedToPatientAt: Date,
    patientReleaseSnapshots: [
      {
        releasedAt: { type: Date, required: true },
        releasedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        releaseReason: { type: String, required: true, maxlength: 500 },
        version: { type: Number, required: true },
        snapshot: { type: Schema.Types.Mixed, required: true },
      },
    ],
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    version: { type: Number, default: 0 }, // optimistic concurrency token
    prescriptionGuardVersion: { type: Number, default: 0, select: false },
  },
  { timestamps: true, optimisticConcurrency: true }
);

// Indexes
// Compound indexes for common queries
treatmentSchema.index({ patientId: 1, createdAt: -1 }, { name: 'patientCreatedIdx' });
treatmentSchema.index({ dentistId: 1, status: 1, createdAt: -1 }, { name: 'dentistStatusIdx' });
treatmentSchema.index({ appointmentId: 1 }, { unique: true, name: 'uniqueInitialAppointmentTreatment' });

 treatmentSchema.pre('validate', async function () {
  if (!this.treatmentId) {
    let counterQuery = Counter.findOneAndUpdate(
      { _id: 'treatmentId' },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
    );
    if (this.$session()) counterQuery = counterQuery.session(this.$session());
    const counter = await counterQuery;
    this.treatmentId = `DENT-TRT-${String(counter.seq).padStart(6, '0')}`;
  }
});

module.exports = mongoose.model('Treatment', treatmentSchema);
