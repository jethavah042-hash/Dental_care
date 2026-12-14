
const mongoose = require('mongoose');
const { Schema } = mongoose;
const Counter = require('./Counter');

/**
 * Treatment Session Schema
 */
const treatmentSessionSchema = new Schema(
  {
    sessionId: {
      type: String,
      required: true,
      immutable: true,
    },

    treatmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Treatment',
      required: true,
      index: true,
      immutable: true,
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

    appointmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true,
    },

    sessionNumber: {
      type: Number,
      required: true,
      min: 1,
      immutable: true,
      validate: {
        validator: Number.isSafeInteger,
        message: 'Session number must be a positive integer',
      },
    },

    sessionTitle: {
      type: String,
      trim: true,
      maxlength: 150,
    },

    sessionDate: {
      type: Date,
      required: true,
    },

    chiefComplaint: {
      type: String,
      trim: true,
      maxlength: 2000,
    },

    procedureIds: [
      {
        type: Schema.Types.ObjectId,
      },
    ],

    completedProcedureIds: [
      {
        type: Schema.Types.ObjectId,
      },
    ],

    treatedTeeth: [{ type: String }],

    proceduresPerformed: [
      {
        procedureId: { type: Schema.Types.ObjectId },
        procedureName: { type: String, trim: true, maxlength: 200 },
        toothNumbers: [String],
        observations: { type: String, maxlength: 5000 },
        durationMinutes: { type: Number, min: 0 },
        cost: { type: Number, min: 0 },
        clinicalOutcome: { type: String, maxlength: 2000 },
        markedCompleted: { type: Boolean, default: false },
      },
    ],

    clinicalNotes: {
      type: String,
      maxlength: 10000,
    },
    privateClinicalNotes: {
      type: String,
      maxlength: 10000,
      select: false,
    },
    observations: {
      type: String,
      maxlength: 10000,
    },
    clinicalObservations: {
      type: String,
      maxlength: 10000,
    },
    clinicalExamination: {
      type: Schema.Types.Mixed,
    },
    clinicalFindings: {
      type: String,
      maxlength: 10000,
    },
    materialsUsed: [
      {
        type: Schema.Types.Mixed,
      },
    ],
    patientResponse: {
      type: String,
      maxlength: 5000,
    },
    complications: {
      type: String,
      maxlength: 5000,
    },
    durationMinutes: {
      type: Number,
      min: 0,
    },
    estimatedSessionCost: {
      type: Number,
      min: 0,
      default: 0,
    },
    currency: {
      type: String,
      default: 'INR',
      trim: true,
      maxlength: 10,
    },
    patientInstructions: {
      type: String,
      maxlength: 5000,
    },
    sessionOutcome: {
      type: String,
      maxlength: 5000,
    },

    followUpRequired: {
      type: Boolean,
      default: false,
    },

    followUpDate: Date,
    followUpReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    followUpInstructions: {
      type: String,
      trim: true,
      maxlength: 2000,
    },

    status: {
      type: String,
      enum: [
        'draft',
        'in_progress',
        'completed',
        'cancelled',
        'entered_in_error',
      ],
      default: 'draft',
    },

    signedBy: {
      type: Schema.Types.ObjectId,
      ref: 'Dentist',
    },

    signedAt: Date,

    finalizedBy: {
      type: Schema.Types.ObjectId,
      ref: 'Dentist',
    },

    finalizedAt: Date,

    cancellationReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    cancelledBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    cancelledAt: Date,

    enteredInErrorReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    enteredInErrorBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    enteredInErrorAt: Date,

    amendments: [
      {
        amendmentId: { type: String, required: true },
        reason: { type: String, required: true, trim: true, maxlength: 1000 },
        clinicalInformation: { type: String, required: true, trim: true, maxlength: 10000 },
        correctedFields: { type: Schema.Types.Mixed },
        originalReferences: { type: Schema.Types.Mixed },
        amendedBy: { type: Schema.Types.ObjectId, ref: 'Dentist', required: true },
        amendedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        amendedAt: { type: Date, required: true, default: Date.now },
      },
    ],

    patientReleaseSnapshots: [
      {
        releasedAt: { type: Date, required: true },
        releasedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        releaseReason: { type: String, required: true, trim: true, maxlength: 500 },
        version: { type: Number, required: true },
        snapshot: { type: Schema.Types.Mixed, required: true },
      },
    ],

    releasedToPatientAt: Date,

    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },

    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },

    version: {
      type: Number,
      default: 0,
    },

    prescriptionGuardVersion: {
      type: Number,
      default: 0,
      select: false,
    },
  },
  {
    timestamps: true,
    optimisticConcurrency: true,
  }
);

/**
 * Database Indexes
 */

treatmentSessionSchema.index(
  { sessionId: 1 },
  {
    unique: true,
    name: 'uniqueSessionId',
  }
);

treatmentSessionSchema.index(
  { treatmentId: 1, sessionNumber: 1 },
  {
    unique: true,
    name: 'treatmentSessionNumberIdx',
  }
);

treatmentSessionSchema.index(
  { appointmentId: 1 },
  {
    unique: true,
    name: 'uniqueTreatmentSessionAppointment',
  }
);

treatmentSessionSchema.index(
  { patientId: 1, dentistId: 1, status: 1 },
  {
    name: 'patientDentistStatusIdx',
  }
);

treatmentSessionSchema.index(
  { treatmentId: 1, sessionDate: -1 },
  {
    name: 'treatmentSessionDateIdx',
  }
);

treatmentSessionSchema.index(
  { treatmentId: 1, status: 1, sessionDate: -1 },
  {
    name: 'treatmentStatusDateIdx',
  }
);

/**
 * Atomically increment a counter.
 *
 * The counter participates in the same
 * MongoDB transaction as the document,
 * when a transaction session is supplied.
 */
async function incrementCounter(
  counterKey,
  minimumValue,
  dbSession
) {
  const options = {
    returnDocument: 'after',
    upsert: true,
    setDefaultsOnInsert: false,
    updatePipeline: true,
  };

  if (dbSession) {
    options.session = dbSession;
  }

  const counter = await Counter.findOneAndUpdate(
    { _id: counterKey },
    [
      {
        $set: {
          seq: {
            $add: [
              {
                $max: [
                  { $ifNull: ['$seq', 0] },
                  minimumValue,
                ],
              },
              1,
            ],
          },
        },
      },
    ],
    options
  );

  return counter.seq;
}

/**
 * Automatically generate sessionId
 * and treatment-specific sessionNumber.
 */
treatmentSessionSchema.pre(
  'validate',
  async function () {
    // Never regenerate IDs during updates.
    if (!this.isNew) {
      return;
    }

    // Allow required-field validation to handle
    // a missing treatment reference.
    if (!this.treatmentId) {
      return;
    }

    const dbSession = this.$session();

    // Prevent repeated allocation when the same document is validated
    // more than once within the same database session/transaction.
    if (
      this.$locals.sessionIdentifiersAllocated &&
      this.$locals.allocatedSessionRef === dbSession
    ) {
      return;
    }

    const TreatmentSession = this.constructor;

    /**
     * Generate global session ID.
     */
    const sessionSequence = await incrementCounter(
      'treatmentSessionId',
      0,
      dbSession
    );

    this.sessionId = `DENT-SES-${String(
      sessionSequence
    ).padStart(6, '0')}`;

    /**
     * Generate an independent sequence
     * for the current treatment.
     */
    const treatmentCounterKey =
      `treatmentSessionNumber_${this.treatmentId.toString()}`;

    // Read the highest existing number to safely
    // support records created by the old logic.
    const lastSessionQuery = TreatmentSession.findOne({
      treatmentId: this.treatmentId,
    })
      .sort({ sessionNumber: -1 })
      .select('sessionNumber')
      .lean();

    if (dbSession) {
      lastSessionQuery.session(dbSession);
    }

    const lastSession = await lastSessionQuery;

    const highestExistingNumber = lastSession
      ? lastSession.sessionNumber
      : 0;

    // Atomic allocation, not findOne() + 1.
    this.sessionNumber = await incrementCounter(
      treatmentCounterKey,
      highestExistingNumber,
      dbSession
    );

    this.$locals.sessionIdentifiersAllocated = true;
    this.$locals.allocatedSessionRef = dbSession;
  }
);

treatmentSessionSchema.post('init', function () {
  this.$locals.originalAmendments = (this.amendments || []).map((entry) =>
    JSON.stringify(entry && typeof entry.toObject === 'function' ? entry.toObject({ depopulate: true }) : entry)
  );
  this.$locals.originalReleaseSnapshots = (this.patientReleaseSnapshots || []).map((entry) =>
    JSON.stringify(entry && typeof entry.toObject === 'function' ? entry.toObject({ depopulate: true }) : entry)
  );
});

treatmentSessionSchema.pre('save', function () {
  if (this.isNew) return;

  const originalAmendments = this.$locals.originalAmendments;
  if (Array.isArray(originalAmendments)) {
    const currentAmendments = this.amendments || [];
    if (currentAmendments.length < originalAmendments.length) {
      throw new Error('Clinical amendments are append-only and cannot be deleted.');
    }
    for (let i = 0; i < originalAmendments.length; i += 1) {
      const currentSerialized = JSON.stringify(
        currentAmendments[i] && typeof currentAmendments[i].toObject === 'function'
          ? currentAmendments[i].toObject({ depopulate: true })
          : currentAmendments[i]
      );
      if (currentSerialized !== originalAmendments[i]) {
        throw new Error('Existing clinical amendments are immutable and cannot be modified.');
      }
    }
  }

  const originalSnapshots = this.$locals.originalReleaseSnapshots;
  if (Array.isArray(originalSnapshots)) {
    const currentSnapshots = this.patientReleaseSnapshots || [];
    if (currentSnapshots.length < originalSnapshots.length) {
      throw new Error('Patient release snapshots are append-only and cannot be deleted.');
    }
    for (let i = 0; i < originalSnapshots.length; i += 1) {
      const currentSerialized = JSON.stringify(
        currentSnapshots[i] && typeof currentSnapshots[i].toObject === 'function'
          ? currentSnapshots[i].toObject({ depopulate: true })
          : currentSnapshots[i]
      );
      if (currentSerialized !== originalSnapshots[i]) {
        throw new Error('Historical patient release snapshots are immutable and cannot be modified.');
      }
    }
  }
});

const PROTECTED_DIRECT_UPDATE_FIELDS = new Set([
  'sessionId',
  'sessionNumber',
  'treatmentId',
  'amendments',
  'patientReleaseSnapshots',
  'signedBy',
  'signedAt',
  'finalizedBy',
  'finalizedAt',
  'createdBy',
]);

function isProtectedPath(pathStr) {
  if (typeof pathStr !== 'string') return false;
  const clean = pathStr.replace(/^\$+/, '').trim();
  const root = clean.split('.')[0];
  return PROTECTED_DIRECT_UPDATE_FIELDS.has(root);
}

function containsProtectedSessionField(node, parentOperator = null) {
  if (node === undefined || node === null) return false;
  if (typeof node === 'string') {
    return parentOperator === '$unset' || parentOperator === '$rename' ? isProtectedPath(node) : false;
  }
  if (typeof node !== 'object') return false;
  if (Array.isArray(node)) {
    return node.some((item) => containsProtectedSessionField(item, parentOperator));
  }
  for (const [key, val] of Object.entries(node)) {
    if (['$replaceRoot', '$replaceWith', '$project'].includes(key)) {
      return true;
    }
    if (key.startsWith('$')) {
      if (containsProtectedSessionField(val, key)) return true;
      continue;
    }
    if (isProtectedPath(key)) return true;
    if (parentOperator === '$rename' && typeof val === 'string' && isProtectedPath(val)) {
      return true;
    }
  }
  return false;
}

for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace']) {
  treatmentSessionSchema.pre(op, function () {
    const update = typeof this.getUpdate === 'function' ? this.getUpdate() : null;
    const options = typeof this.getOptions === 'function' ? this.getOptions() : null;
    const hasProtectedArrayFilter = Array.isArray(options?.arrayFilters)
      && options.arrayFilters.some((flt) => containsProtectedSessionField(flt));
    if (
      op === 'replaceOne' ||
      op === 'findOneAndReplace' ||
      hasProtectedArrayFilter ||
      containsProtectedSessionField(update)
    ) {
      throw new Error(
        'Immutable TreatmentSession identifiers, finalization metadata, amendments, and release snapshots cannot be modified via direct query updates.'
      );
    }
  });
}

treatmentSessionSchema.statics.bulkWrite = async function (ops = [], options = {}) {
  if (Array.isArray(ops)) {
    for (const op of ops) {
      if (!op || typeof op !== 'object') continue;
      if (op.replaceOne) {
        throw new Error(
          'Immutable TreatmentSession identifiers, finalization metadata, amendments, and release snapshots cannot be modified via bulkWrite.'
        );
      }
      const updOp = op.updateOne || op.updateMany;
      if (updOp) {
        const hasProtectedArrayFilter =
          Array.isArray(updOp.arrayFilters) &&
          updOp.arrayFilters.some((flt) => containsProtectedSessionField(flt));
        if (hasProtectedArrayFilter || containsProtectedSessionField(updOp.update)) {
          throw new Error(
            'Immutable TreatmentSession identifiers, finalization metadata, amendments, and release snapshots cannot be modified via bulkWrite.'
          );
        }
      }
    }
  }
  return mongoose.Model.bulkWrite.call(this, ops, options);
};

module.exports = mongoose.model(
  'TreatmentSession',
  treatmentSessionSchema
);
