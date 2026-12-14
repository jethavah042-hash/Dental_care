const mongoose = require('mongoose');
const Counter = require('./Counter');

const { Schema } = mongoose;

const PRESCRIPTION_STATUSES = [
  'draft',
  'signed',
  'cancelled',
  'superseded',
  'entered_in_error',
];

const SUPPORTED_ROUTES = [
  'oral',
  'topical',
  'dental_local',
  'rinse',
  'injectable',
  'other',
];

const FREQUENCY_TYPES = ['scheduled', 'interval', 'as_needed', 'custom'];
const DURATION_UNITS = ['hours', 'days', 'weeks', 'months', 'custom'];
const QUANTITY_UNITS = ['tablet', 'capsule', 'ml', 'gram', 'bottle', 'tube', 'pack', 'other'];
const FOOD_TIMINGS = [
  'before_food',
  'after_food',
  'with_food',
  'empty_stomach',
  'not_applicable',
  'custom',
];
const ALLERGY_REVIEW_STATUSES = ['not_reviewed', 'reviewed', 'information_unavailable'];
const AMENDMENT_TYPES = ['clarification', 'administrative_correction', 'replacement_reference'];

const ALLOWED_STATUS_TRANSITIONS = {
  draft: new Set(['draft', 'signed', 'cancelled']),
  signed: new Set(['signed', 'superseded', 'entered_in_error']),
  cancelled: new Set(['cancelled']),
  superseded: new Set(['superseded']),
  entered_in_error: new Set(['entered_in_error']),
};

function isFinitePositive(val, max = 1000000) {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= max;
}

function normalizeStr(val) {
  return typeof val === 'string' ? val.trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

async function allocatePrescriptionId(dbSession) {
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
    { _id: 'prescriptionId' },
    [
      {
        $set: {
          seq: {
            $add: [{ $ifNull: ['$seq', 0] }, 1],
          },
        },
      },
    ],
    options
  );

  return `DENT-RX-${String(counter.seq).padStart(6, '0')}`;
}

const snapshotCompositionSchema = new Schema(
  {
    ingredientName: { type: String, required: true, trim: true, maxlength: 150 },
    strengthDescription: { type: String, required: true, trim: true, maxlength: 100 },
  },
  { _id: false, strict: 'throw' }
);

const medicineSnapshotSchema = new Schema(
  {
    catalogueMedicineId: { type: String, trim: true, maxlength: 50 },
    medicineName: {
      type: String,
      required: [true, 'medicineSnapshot.medicineName is required.'],
      trim: true,
      maxlength: 200,
    },
    genericName: { type: String, trim: true, maxlength: 200 },
    brandName: { type: String, trim: true, maxlength: 200 },
    manufacturer: { type: String, trim: true, maxlength: 200 },
    categoryName: { type: String, trim: true, maxlength: 100 },
    dosageForm: {
      type: String,
      required: [true, 'medicineSnapshot.dosageForm is required.'],
      trim: true,
      maxlength: 60,
    },
    strength: {
      type: String,
      required: [true, 'medicineSnapshot.strength is required.'],
      trim: true,
      maxlength: 120,
    },
    composition: {
      type: [snapshotCompositionSchema],
      default: undefined,
      validate: {
        validator(val) {
          return val === undefined || (Array.isArray(val) && val.length <= 20);
        },
        message: 'medicineSnapshot.composition cannot exceed 20 items.',
      },
    },
    capturedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  { _id: false, strict: 'throw' }
);

const doseSchema = new Schema(
  {
    amount: {
      type: Number,
      validate: {
        validator(val) {
          return val === undefined || isFinitePositive(val, 1000000);
        },
        message: 'dose.amount must be a positive finite number.',
      },
    },
    unit: {
      type: String,
      trim: true,
      maxlength: [50, 'dose.unit cannot exceed 50 characters.'],
    },
    instructions: {
      type: String,
      trim: true,
      maxlength: [500, 'dose.instructions cannot exceed 500 characters.'],
    },
  },
  { _id: false, strict: 'throw' }
);

const frequencySchema = new Schema(
  {
    type: {
      type: String,
      required: [true, 'frequency.type is required.'],
      trim: true,
      lowercase: true,
      enum: {
        values: FREQUENCY_TYPES,
        message: `frequency.type must be one of: ${FREQUENCY_TYPES.join(', ')}.`,
      },
    },
    timesPerDay: {
      type: Number,
      validate: {
        validator(val) {
          return val === undefined || (Number.isSafeInteger(val) && val >= 1 && val <= 48);
        },
        message: 'frequency.timesPerDay must be a positive integer up to 48.',
      },
    },
    intervalHours: {
      type: Number,
      validate: {
        validator(val) {
          return val === undefined || isFinitePositive(val, 720);
        },
        message: 'frequency.intervalHours must be a positive finite number up to 720.',
      },
    },
    instructions: {
      type: String,
      trim: true,
      maxlength: [500, 'frequency.instructions cannot exceed 500 characters.'],
    },
  },
  { _id: false, strict: 'throw' }
);

const durationSchema = new Schema(
  {
    value: {
      type: Number,
      validate: {
        validator(val) {
          return val === undefined || isFinitePositive(val, 36500);
        },
        message: 'duration.value must be a positive finite number.',
      },
    },
    unit: {
      type: String,
      required: [true, 'duration.unit is required when duration is provided.'],
      trim: true,
      lowercase: true,
      enum: {
        values: DURATION_UNITS,
        message: `duration.unit must be one of: ${DURATION_UNITS.join(', ')}.`,
      },
    },
    instructions: {
      type: String,
      trim: true,
      maxlength: [500, 'duration.instructions cannot exceed 500 characters.'],
    },
  },
  { _id: false, strict: 'throw' }
);

const prescriptionMedicineSchema = new Schema(
  {
    medicineId: {
      type: Schema.Types.ObjectId,
      ref: 'Medicine',
      required: [true, 'medicineId is required for each prescribed medicine.'],
    },
    medicineSnapshot: {
      type: medicineSnapshotSchema,
      required: [true, 'medicineSnapshot is required for each prescribed medicine.'],
    },
    dose: {
      type: doseSchema,
      required: [true, 'dose is required for each prescribed medicine.'],
    },
    route: {
      type: String,
      required: [true, 'route is required for each prescribed medicine.'],
      trim: true,
      lowercase: true,
      enum: {
        values: SUPPORTED_ROUTES,
        message: `route must be one of: ${SUPPORTED_ROUTES.join(', ')}.`,
      },
    },
    routeInstructions: {
      type: String,
      trim: true,
      maxlength: [500, 'routeInstructions cannot exceed 500 characters.'],
    },
    frequency: {
      type: frequencySchema,
      required: [true, 'frequency is required for each prescribed medicine.'],
    },
    duration: {
      type: durationSchema,
    },
    quantity: {
      type: Number,
      validate: {
        validator(val) {
          return val === undefined || isFinitePositive(val, 1000000);
        },
        message: 'quantity must be a positive finite number.',
      },
    },
    quantityUnit: {
      type: String,
      trim: true,
      lowercase: true,
      enum: {
        values: QUANTITY_UNITS,
        message: `quantityUnit must be one of: ${QUANTITY_UNITS.join(', ')}.`,
      },
    },
    foodTiming: {
      type: String,
      trim: true,
      lowercase: true,
      enum: {
        values: FOOD_TIMINGS,
        message: `foodTiming must be one of: ${FOOD_TIMINGS.join(', ')}.`,
      },
    },
    foodTimingInstructions: {
      type: String,
      trim: true,
      maxlength: [500, 'foodTimingInstructions cannot exceed 500 characters.'],
    },
    startDate: { type: Date },
    endDate: { type: Date },
    specialInstructions: {
      type: String,
      trim: true,
      maxlength: [1000, 'specialInstructions cannot exceed 1000 characters.'],
    },
    precautions: {
      type: String,
      trim: true,
      maxlength: [1000, 'precautions cannot exceed 1000 characters.'],
    },
    asNeededInstructions: {
      type: String,
      trim: true,
      maxlength: [1000, 'asNeededInstructions cannot exceed 1000 characters.'],
    },
    maximumUseInstructions: {
      type: String,
      trim: true,
      maxlength: [500, 'maximumUseInstructions cannot exceed 500 characters.'],
    },
    sequenceOrder: {
      type: Number,
      min: [1, 'sequenceOrder must be a positive integer.'],
      validate: {
        validator(val) {
          return val === undefined || (Number.isSafeInteger(val) && val >= 1 && val <= 1000);
        },
        message: 'sequenceOrder must be a positive integer.',
      },
    },
  },
  { strict: 'throw' }
);

prescriptionMedicineSchema.pre('validate', function () {
  // Validate dose structure
  if (this.dose) {
    const hasAmount = this.dose.amount !== undefined && this.dose.amount !== null;
    const hasUnit = Boolean(this.dose.unit && this.dose.unit.trim());
    const hasDoseInstr = Boolean(this.dose.instructions && this.dose.instructions.trim());
    if (hasAmount && !hasUnit) {
      this.invalidate('dose.unit', 'dose.unit is required when dose.amount is supplied.');
    }
    if (!hasAmount && !hasDoseInstr) {
      this.invalidate(
        'dose',
        'dose must specify a positive amount with unit or explicit dose instructions.'
      );
    }
  }

  // Validate route='other'
  if (this.route === 'other' && !(this.routeInstructions && this.routeInstructions.trim())) {
    this.invalidate('routeInstructions', 'routeInstructions is required when route is other.');
  }

  // Validate frequency consistency
  if (this.frequency) {
    const f = this.frequency;
    const hasFreqInstr = Boolean(f.instructions && f.instructions.trim());
    const hasPrnInstr = Boolean(this.asNeededInstructions && this.asNeededInstructions.trim());

    if (f.type === 'scheduled') {
      if (f.intervalHours !== undefined) {
        this.invalidate('frequency.intervalHours', 'intervalHours cannot be set on scheduled frequency.');
      }
      if (f.timesPerDay === undefined && !hasFreqInstr) {
        this.invalidate(
          'frequency',
          'scheduled frequency requires timesPerDay or explicit scheduling instructions.'
        );
      }
    } else if (f.type === 'interval') {
      if (f.timesPerDay !== undefined) {
        this.invalidate('frequency.timesPerDay', 'timesPerDay cannot be set on interval frequency.');
      }
      if (f.intervalHours === undefined) {
        this.invalidate('frequency.intervalHours', 'intervalHours is required for interval frequency.');
      }
    } else if (f.type === 'as_needed') {
      if (f.timesPerDay !== undefined || f.intervalHours !== undefined) {
        this.invalidate(
          'frequency',
          'as_needed frequency must not include contradictory timesPerDay or intervalHours.'
        );
      }
      if (!hasFreqInstr && !hasPrnInstr) {
        this.invalidate(
          'frequency.instructions',
          'as_needed frequency requires explicit usage instructions.'
        );
      }
    } else if (f.type === 'custom') {
      if (!hasFreqInstr) {
        this.invalidate('frequency.instructions', 'custom frequency requires explicit instructions.');
      }
    }
  }

  // Validate duration consistency
  if (this.duration) {
    const d = this.duration;
    if (d.unit === 'custom') {
      if (!(d.instructions && d.instructions.trim())) {
        this.invalidate(
          'duration.instructions',
          'duration.instructions is required when duration.unit is custom.'
        );
      }
    } else if (d.value === undefined) {
      this.invalidate('duration.value', 'duration.value is required for numeric duration units.');
    }
  }

  // Conditional quantityUnit
  if (this.quantity !== undefined && !this.quantityUnit) {
    this.invalidate('quantityUnit', 'quantityUnit is required when quantity is supplied.');
  }
  if (this.quantityUnit && this.quantity === undefined) {
    this.invalidate('quantity', 'quantity is required when quantityUnit is supplied.');
  }

  // Food timing conditional instructions
  if (this.foodTiming === 'custom' && !(this.foodTimingInstructions && this.foodTimingInstructions.trim())) {
    this.invalidate(
      'foodTimingInstructions',
      'foodTimingInstructions is required when foodTiming is custom.'
    );
  }

  // Date ordering
  if (this.startDate && this.endDate && this.endDate < this.startDate) {
    this.invalidate('endDate', 'endDate cannot be earlier than startDate.');
  }
});

function buildMedicineInstructionSignature(item) {
  return JSON.stringify({
    medicineId: String(item.medicineId),
    doseAmount: item.dose?.amount ?? null,
    doseUnit: normalizeStr(item.dose?.unit),
    doseInstr: normalizeStr(item.dose?.instructions),
    route: normalizeStr(item.route),
    routeInstr: normalizeStr(item.routeInstructions),
    freqType: normalizeStr(item.frequency?.type),
    timesPerDay: item.frequency?.timesPerDay ?? null,
    intervalHours: item.frequency?.intervalHours ?? null,
    freqInstr: normalizeStr(item.frequency?.instructions),
    durVal: item.duration?.value ?? null,
    durUnit: normalizeStr(item.duration?.unit),
    durInstr: normalizeStr(item.duration?.instructions),
    foodTiming: normalizeStr(item.foodTiming),
    foodTimingInstr: normalizeStr(item.foodTimingInstructions),
    specialInstr: normalizeStr(item.specialInstructions),
    prnInstr: normalizeStr(item.asNeededInstructions),
  });
}

const allergyReviewSchema = new Schema(
  {
    status: {
      type: String,
      required: true,
      enum: {
        values: ALLERGY_REVIEW_STATUSES,
        message: `allergyReview.status must be one of: ${ALLERGY_REVIEW_STATUSES.join(', ')}.`,
      },
      default: 'not_reviewed',
    },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    clinicalNotes: { type: String, trim: true, maxlength: 2000 },
  },
  { _id: false, strict: 'throw' }
);

const amendmentSchema = new Schema(
  {
    amendmentId: {
      type: String,
      required: [true, 'amendmentId is required.'],
      trim: true,
      maxlength: 64,
    },
    amendmentType: {
      type: String,
      required: [true, 'amendmentType is required.'],
      enum: {
        values: AMENDMENT_TYPES,
        message: `amendmentType must be one of: ${AMENDMENT_TYPES.join(', ')}.`,
      },
    },
    reason: {
      type: String,
      required: [true, 'Amendment reason is required.'],
      trim: true,
      minlength: [1, 'Amendment reason cannot be empty.'],
      maxlength: [1000, 'Amendment reason cannot exceed 1000 characters.'],
    },
    clarificationText: {
      type: String,
      required: [true, 'clarificationText is required.'],
      trim: true,
      minlength: [1, 'clarificationText cannot be empty.'],
      maxlength: [5000, 'clarificationText cannot exceed 5000 characters.'],
    },
    authoredBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'authoredBy is required.'],
    },
    authoredAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    originalSigningVersion: {
      type: Number,
      required: [true, 'originalSigningVersion is required.'],
      validate: {
        validator(val) {
          return Number.isSafeInteger(val) && val >= 0;
        },
        message: 'originalSigningVersion must be a non-negative integer.',
      },
    },
    relatedPrescriptionId: {
      type: Schema.Types.ObjectId,
      ref: 'Prescription',
    },
    isPatientFacing: {
      type: Boolean,
      default: false,
    },
    patientFacingText: {
      type: String,
      trim: true,
      maxlength: [5000, 'patientFacingText cannot exceed 5000 characters.'],
    },
  },
  { _id: false, strict: 'throw' }
);

amendmentSchema.pre('validate', function () {
  if (this.amendmentType === 'replacement_reference' && !this.relatedPrescriptionId) {
    this.invalidate(
      'relatedPrescriptionId',
      'relatedPrescriptionId is required when amendmentType is replacement_reference.'
    );
  }
});

const patientReleaseSnapshotSchema = new Schema(
  {
    releaseId: {
      type: String,
      required: [true, 'releaseId is required.'],
      trim: true,
      maxlength: 64,
    },
    releaseVersion: {
      type: Number,
      required: [true, 'releaseVersion is required.'],
      validate: {
        validator(val) {
          return Number.isSafeInteger(val) && val >= 1;
        },
        message: 'releaseVersion must be a positive integer.',
      },
    },
    releasedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'releasedBy is required.'],
    },
    releasedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    releaseReason: {
      type: String,
      required: [true, 'releaseReason is required.'],
      trim: true,
      minlength: [1, 'releaseReason cannot be empty.'],
      maxlength: [500, 'releaseReason cannot exceed 500 characters.'],
    },
    sourceSigningVersion: {
      type: Number,
      required: [true, 'sourceSigningVersion is required.'],
      validate: {
        validator(val) {
          return Number.isSafeInteger(val) && val >= 0;
        },
        message: 'sourceSigningVersion must be a non-negative integer.',
      },
    },
    sourceAmendmentVersion: {
      type: Number,
      validate: {
        validator(val) {
          return val === undefined || (Number.isSafeInteger(val) && val >= 0);
        },
        message: 'sourceAmendmentVersion must be a non-negative integer.',
      },
    },
    patientFacingSnapshot: {
      type: Schema.Types.Mixed,
      required: [true, 'patientFacingSnapshot is required.'],
      validate: {
        validator(val) {
          if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
          const forbidden = ['privateClinicalNotes', 'password', 'jwt', 'token'];
          return !forbidden.some((k) => Object.prototype.hasOwnProperty.call(val, k));
        },
        message: 'patientFacingSnapshot must be a sanitized object excluding restricted fields.',
      },
    },
  },
  { _id: false, strict: 'throw' }
);

const signingSnapshotSchema = new Schema(
  {
    prescriptionId: { type: String, required: true, trim: true },
    prescriptionDate: { type: Date, required: true },
    patientIdentity: { type: Schema.Types.Mixed, required: true },
    dentistIdentity: { type: Schema.Types.Mixed, required: true },
    medicines: {
      type: [Schema.Types.Mixed],
      required: true,
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.length >= 1 && arr.length <= 50;
        },
        message: 'signingSnapshot.medicines must contain 1-50 entries.',
      },
    },
    diagnosisSummary: { type: String, trim: true, maxlength: 2000 },
    patientInstructions: { type: String, trim: true, maxlength: 5000 },
    dietaryInstructions: { type: String, trim: true, maxlength: 2000 },
    precautionInstructions: { type: String, trim: true, maxlength: 2000 },
    followUpDate: { type: Date },
    followUpInstructions: { type: String, trim: true, maxlength: 2000 },
    signedAt: { type: Date, required: true },
    signingVersion: { type: Number, required: true },
  },
  { _id: false, strict: 'throw' }
);

/**
 * Prescription Schema
 * Patient-specific clinical prescription record with signing snapshots,
 * append-only amendments/releases, optimistic concurrency, and immutability guards.
 */
const prescriptionSchema = new Schema(
  {
    prescriptionId: {
      type: String,
      required: true,
      immutable: true,
      trim: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
      required: [true, 'patientId is required.'],
      immutable: true,
    },
    dentistId: {
      type: Schema.Types.ObjectId,
      ref: 'Dentist',
      required: [true, 'dentistId is required.'],
      immutable: true,
    },
    appointmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
    },
    treatmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Treatment',
    },
    treatmentSessionId: {
      type: Schema.Types.ObjectId,
      ref: 'TreatmentSession',
    },

    // Clinical Header & Guidance
    prescriptionDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    prescriptionTitle: {
      type: String,
      trim: true,
      maxlength: [150, 'prescriptionTitle cannot exceed 150 characters.'],
    },
    chiefComplaint: {
      type: String,
      trim: true,
      maxlength: [2000, 'chiefComplaint cannot exceed 2000 characters.'],
    },
    diagnosisSummary: {
      type: String,
      trim: true,
      maxlength: [2000, 'diagnosisSummary cannot exceed 2000 characters.'],
    },
    diagnosisIds: {
      type: [Schema.Types.ObjectId],
      default: undefined,
      validate: {
        validator(arr) {
          if (arr === undefined) return true;
          return Array.isArray(arr) && arr.length <= 30;
        },
        message: 'diagnosisIds cannot exceed 30 items.',
      },
    },
    patientInstructions: {
      type: String,
      trim: true,
      maxlength: [5000, 'patientInstructions cannot exceed 5000 characters.'],
    },
    dietaryInstructions: {
      type: String,
      trim: true,
      maxlength: [2000, 'dietaryInstructions cannot exceed 2000 characters.'],
    },
    precautionInstructions: {
      type: String,
      trim: true,
      maxlength: [2000, 'precautionInstructions cannot exceed 2000 characters.'],
    },
    followUpDate: {
      type: Date,
    },
    followUpInstructions: {
      type: String,
      trim: true,
      maxlength: [2000, 'followUpInstructions cannot exceed 2000 characters.'],
    },
    privateClinicalNotes: {
      type: String,
      trim: true,
      maxlength: [10000, 'privateClinicalNotes cannot exceed 10000 characters.'],
      select: false,
    },
    allergyReview: {
      type: allergyReviewSchema,
      default: () => ({ status: 'not_reviewed' }),
    },

    // Prescribed Medicines (embedded subdocuments with stable ObjectIds)
    medicines: {
      type: [prescriptionMedicineSchema],
      default: [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.length <= 50;
        },
        message: 'A prescription cannot contain more than 50 medicine items.',
      },
    },

    // Lifecycle Status
    status: {
      type: String,
      required: true,
      enum: {
        values: PRESCRIPTION_STATUSES,
        message: `status must be one of: ${PRESCRIPTION_STATUSES.join(', ')}.`,
      },
      default: 'draft',
    },

    // Signing Metadata & Snapshot
    signedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    signedAt: {
      type: Date,
    },
    signingVersion: {
      type: Number,
      validate: {
        validator(val) {
          return val === undefined || (Number.isSafeInteger(val) && val >= 0);
        },
        message: 'signingVersion must be a non-negative integer.',
      },
    },
    signingSnapshot: {
      type: signingSnapshotSchema,
    },

    // Cancellation / Supersession / Error Handling
    cancellationReason: {
      type: String,
      trim: true,
      maxlength: [500, 'cancellationReason cannot exceed 500 characters.'],
    },
    cancelledBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    cancelledAt: {
      type: Date,
    },

    supersessionReason: {
      type: String,
      trim: true,
      maxlength: [500, 'supersessionReason cannot exceed 500 characters.'],
    },
    supersededByPrescriptionId: {
      type: Schema.Types.ObjectId,
      ref: 'Prescription',
    },
    supersededAt: {
      type: Date,
    },
    supersededBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    replacesPrescriptionId: {
      type: Schema.Types.ObjectId,
      ref: 'Prescription',
    },

    enteredInErrorReason: {
      type: String,
      trim: true,
      maxlength: [500, 'enteredInErrorReason cannot exceed 500 characters.'],
    },
    enteredInErrorBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    enteredInErrorAt: {
      type: Date,
    },

    // Append-only Amendments & Patient Release Snapshots
    amendments: {
      type: [amendmentSchema],
      default: [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.length <= 100;
        },
        message: 'amendments cannot exceed 100 entries.',
      },
    },
    patientReleaseSnapshots: {
      type: [patientReleaseSnapshotSchema],
      default: [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.length <= 100;
        },
        message: 'patientReleaseSnapshots cannot exceed 100 entries.',
      },
    },
    releasedToPatientAt: {
      type: Date,
    },
    lastReleasedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },

    // Administrative Fields
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'createdBy is required.'],
      immutable: true,
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    version: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
    optimisticConcurrency: true,
    versionKey: 'version',
    strict: 'throw',
  }
);

function serializeClinicalBaseline(doc) {
  const plain = typeof doc.toObject === 'function' ? doc.toObject({ depopulate: true }) : doc;
  return JSON.stringify({
    appointmentId: plain.appointmentId ? String(plain.appointmentId) : null,
    treatmentId: plain.treatmentId ? String(plain.treatmentId) : null,
    treatmentSessionId: plain.treatmentSessionId ? String(plain.treatmentSessionId) : null,
    prescriptionDate: plain.prescriptionDate ? new Date(plain.prescriptionDate).toISOString() : null,
    prescriptionTitle: plain.prescriptionTitle ?? null,
    chiefComplaint: plain.chiefComplaint ?? null,
    diagnosisSummary: plain.diagnosisSummary ?? null,
    diagnosisIds: (plain.diagnosisIds || []).map(String),
    patientInstructions: plain.patientInstructions ?? null,
    dietaryInstructions: plain.dietaryInstructions ?? null,
    precautionInstructions: plain.precautionInstructions ?? null,
    followUpDate: plain.followUpDate ? new Date(plain.followUpDate).toISOString() : null,
    followUpInstructions: plain.followUpInstructions ?? null,
    allergyReview: plain.allergyReview ?? null,
    medicines: (plain.medicines || []).map((m) => ({
      ...m,
      _id: m._id ? String(m._id) : undefined,
      medicineId: m.medicineId ? String(m.medicineId) : undefined,
    })),
  });
}

function serializeSigningState(doc) {
  const plain = typeof doc.toObject === 'function' ? doc.toObject({ depopulate: true }) : doc;
  return JSON.stringify({
    signedBy: plain.signedBy ? String(plain.signedBy) : null,
    signedAt: plain.signedAt ? new Date(plain.signedAt).toISOString() : null,
    signingVersion: plain.signingVersion ?? null,
    signingSnapshot: plain.signingSnapshot ?? null,
  });
}

prescriptionSchema.post('init', function () {
  this.$locals.originalStatus = this.status;
  this.$locals.originalIdentity = {
    prescriptionId: this.prescriptionId,
    patientId: String(this.patientId),
    dentistId: String(this.dentistId),
    createdBy: String(this.createdBy),
  };
  this.$locals.originalClinicalJson = serializeClinicalBaseline(this);
  this.$locals.originalSigningJson = serializeSigningState(this);
  this.$locals.originalAmendments = (this.amendments || []).map((entry) =>
    JSON.stringify(entry && typeof entry.toObject === 'function' ? entry.toObject({ depopulate: true }) : entry)
  );
  this.$locals.originalReleaseSnapshots = (this.patientReleaseSnapshots || []).map((entry) =>
    JSON.stringify(entry && typeof entry.toObject === 'function' ? entry.toObject({ depopulate: true }) : entry)
  );
});

prescriptionSchema.pre('validate', async function () {
  const dbSession = this.$session();

  if (this.isNew && !this.prescriptionId) {
    if (!(this.$locals.prescriptionIdAllocated && this.$locals.allocatedSessionRef === dbSession)) {
      this.prescriptionId = await allocatePrescriptionId(dbSession);
      this.$locals.prescriptionIdAllocated = true;
      this.$locals.allocatedSessionRef = dbSession;
    }
  }

  // Must reference at least one encounter
  if (!this.appointmentId && !this.treatmentId && !this.treatmentSessionId) {
    this.invalidate(
      'appointmentId',
      'At least one clinical encounter reference (appointmentId, treatmentId, or treatmentSessionId) is required.'
    );
  }

  // Self-referencing replacement guards
  if (this._id && this.replacesPrescriptionId && String(this.replacesPrescriptionId) === String(this._id)) {
    this.invalidate('replacesPrescriptionId', 'A prescription cannot replace itself.');
  }
  if (this._id && this.supersededByPrescriptionId && String(this.supersededByPrescriptionId) === String(this._id)) {
    this.invalidate('supersededByPrescriptionId', 'A prescription cannot be superseded by itself.');
  }

  // Validate duplicate embedded IDs and exact duplicate medicine instructions
  if (Array.isArray(this.medicines) && this.medicines.length > 0) {
    const seenIds = new Set();
    const seenInstructions = new Set();
    for (let i = 0; i < this.medicines.length; i += 1) {
      const item = this.medicines[i];
      if (!item) continue;
      if (item._id) {
        const idStr = String(item._id);
        if (seenIds.has(idStr)) {
          this.invalidate(`medicines.${i}._id`, `Duplicate embedded medicine identifier '${idStr}'.`);
        }
        seenIds.add(idStr);
      }
      if (item.medicineId && item.dose && item.route && item.frequency) {
        const sig = buildMedicineInstructionSignature(item);
        if (seenInstructions.has(sig)) {
          this.invalidate(
            `medicines.${i}`,
            'Duplicate identical medicine instructions are not permitted in the same prescription.'
          );
        }
        seenInstructions.add(sig);
      }
    }
  }

  // Duplicate amendmentId / releaseId inside arrays
  if (Array.isArray(this.amendments) && this.amendments.length > 1) {
    const amdIds = new Set();
    for (let i = 0; i < this.amendments.length; i += 1) {
      const id = this.amendments[i]?.amendmentId;
      if (id) {
        if (amdIds.has(id)) {
          this.invalidate(`amendments.${i}.amendmentId`, `Duplicate amendmentId '${id}'.`);
        }
        amdIds.add(id);
      }
    }
  }
  if (Array.isArray(this.patientReleaseSnapshots) && this.patientReleaseSnapshots.length > 1) {
    const relIds = new Set();
    for (let i = 0; i < this.patientReleaseSnapshots.length; i += 1) {
      const id = this.patientReleaseSnapshots[i]?.releaseId;
      if (id) {
        if (relIds.has(id)) {
          this.invalidate(`patientReleaseSnapshots.${i}.releaseId`, `Duplicate releaseId '${id}'.`);
        }
        relIds.add(id);
      }
    }
  }

  // Lifecycle state-specific structural consistency
  if (this.status === 'signed') {
    if (!Array.isArray(this.medicines) || this.medicines.length < 1) {
      this.invalidate('medicines', 'A signed prescription must contain at least one valid medicine item.');
    }
    if (!this.signedBy || !this.signedAt || this.signingVersion === undefined || !this.signingSnapshot) {
      this.invalidate(
        'signedAt',
        'A signed prescription requires signedBy, signedAt, signingVersion, and signingSnapshot.'
      );
    }
    if (
      this.signingSnapshot &&
      this.prescriptionId &&
      this.signingSnapshot.prescriptionId !== this.prescriptionId
    ) {
      this.invalidate('signingSnapshot.prescriptionId', 'signingSnapshot.prescriptionId must match prescriptionId.');
    }
  } else if (this.status === 'cancelled') {
    if (!(this.cancellationReason && this.cancellationReason.trim())) {
      this.invalidate('cancellationReason', 'cancellationReason is required when status is cancelled.');
    }
  } else if (this.status === 'superseded') {
    if (!(this.supersessionReason && this.supersessionReason.trim())) {
      this.invalidate('supersessionReason', 'supersessionReason is required when status is superseded.');
    }
    if (!this.supersededByPrescriptionId) {
      this.invalidate(
        'supersededByPrescriptionId',
        'supersededByPrescriptionId is required when status is superseded.'
      );
    }
  } else if (this.status === 'entered_in_error') {
    if (!(this.enteredInErrorReason && this.enteredInErrorReason.trim())) {
      this.invalidate(
        'enteredInErrorReason',
        'enteredInErrorReason is required when status is entered_in_error.'
      );
    }
  }
});

prescriptionSchema.pre('save', function () {
  if (this.isNew) return;

  const origStatus = this.$locals.originalStatus;
  if (origStatus) {
    const allowedNext = ALLOWED_STATUS_TRANSITIONS[origStatus];
    if (!allowedNext || !allowedNext.has(this.status)) {
      throw new Error(`Invalid Prescription status transition from '${origStatus}' to '${this.status}'.`);
    }
  }

  // Append-only enforcement on amendments & patientReleaseSnapshots
  const origAmendments = this.$locals.originalAmendments;
  if (Array.isArray(origAmendments)) {
    const curr = this.amendments || [];
    if (curr.length < origAmendments.length) {
      throw new Error('Prescription amendments are append-only and cannot be deleted.');
    }
    for (let i = 0; i < origAmendments.length; i += 1) {
      const currSerialized = JSON.stringify(
        curr[i] && typeof curr[i].toObject === 'function' ? curr[i].toObject({ depopulate: true }) : curr[i]
      );
      if (currSerialized !== origAmendments[i]) {
        throw new Error('Existing prescription amendments are immutable and cannot be modified.');
      }
    }
  }

  const origReleases = this.$locals.originalReleaseSnapshots;
  if (Array.isArray(origReleases)) {
    const curr = this.patientReleaseSnapshots || [];
    if (curr.length < origReleases.length) {
      throw new Error('Prescription release snapshots are append-only and cannot be deleted.');
    }
    for (let i = 0; i < origReleases.length; i += 1) {
      const currSerialized = JSON.stringify(
        curr[i] && typeof curr[i].toObject === 'function' ? curr[i].toObject({ depopulate: true }) : curr[i]
      );
      if (currSerialized !== origReleases[i]) {
        throw new Error('Existing patient release snapshots are immutable and cannot be modified.');
      }
    }
  }

  // Clinical & signing immutability once no longer a draft
  if (origStatus && origStatus !== 'draft') {
    if (serializeClinicalBaseline(this) !== this.$locals.originalClinicalJson) {
      throw new Error(`Clinical content and medicines on a '${origStatus}' prescription are immutable.`);
    }
    if (serializeSigningState(this) !== this.$locals.originalSigningJson) {
      throw new Error(`Signing metadata and signingSnapshot on a '${origStatus}' prescription are immutable.`);
    }
  }
});

const PROTECTED_DIRECT_UPDATE_FIELDS = new Set([
  'prescriptionId',
  'patientId',
  'dentistId',
  'appointmentId',
  'treatmentId',
  'treatmentSessionId',
  'createdBy',
  'status',
  'medicines',
  'prescriptionDate',
  'prescriptionTitle',
  'chiefComplaint',
  'diagnosisSummary',
  'diagnosisIds',
  'patientInstructions',
  'dietaryInstructions',
  'precautionInstructions',
  'followUpDate',
  'followUpInstructions',
  'privateClinicalNotes',
  'allergyReview',
  'signedBy',
  'signedAt',
  'signingVersion',
  'signingSnapshot',
  'amendments',
  'patientReleaseSnapshots',
  'releasedToPatientAt',
  'lastReleasedBy',
  'cancellationReason',
  'cancelledBy',
  'cancelledAt',
  'supersessionReason',
  'supersededByPrescriptionId',
  'supersededAt',
  'supersededBy',
  'replacesPrescriptionId',
  'enteredInErrorReason',
  'enteredInErrorBy',
  'enteredInErrorAt',
]);

function isProtectedPath(pathStr) {
  if (typeof pathStr !== 'string') return false;
  if (pathStr.includes('$[') || pathStr.includes('$[]') || /\.\$$/.test(pathStr)) {
    return true;
  }
  const clean = pathStr.replace(/^\$+/, '').trim();
  const root = clean.split('.')[0];
  return PROTECTED_DIRECT_UPDATE_FIELDS.has(root);
}

function containsProtectedField(node, parentOperator = null) {
  if (node === undefined || node === null) return false;
  if (typeof node === 'string') {
    return parentOperator === '$unset' || parentOperator === '$rename' ? isProtectedPath(node) : false;
  }
  if (typeof node !== 'object') return false;
  if (Array.isArray(node)) {
    return node.some((item) => containsProtectedField(item, parentOperator));
  }
  for (const [key, val] of Object.entries(node)) {
    if (['$replaceRoot', '$replaceWith', '$project'].includes(key)) {
      return true;
    }
    if (key.startsWith('$')) {
      if (containsProtectedField(val, key)) return true;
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
  prescriptionSchema.pre(op, function () {
    const update = typeof this.getUpdate === 'function' ? this.getUpdate() : null;
    const options = typeof this.getOptions === 'function' ? this.getOptions() : null;
    const hasProtectedArrayFilter =
      Array.isArray(options?.arrayFilters) && options.arrayFilters.some((flt) => containsProtectedField(flt));
    if (
      op === 'replaceOne' ||
      op === 'findOneAndReplace' ||
      hasProtectedArrayFilter ||
      containsProtectedField(update)
    ) {
      throw new Error(
        'Protected Prescription clinical fields, signing metadata, status transitions, amendments, and release snapshots cannot be mutated via direct query updates.'
      );
    }
  });
}

prescriptionSchema.statics.bulkWrite = async function (ops = [], options = {}) {
  if (Array.isArray(ops)) {
    for (const op of ops) {
      if (!op || typeof op !== 'object') continue;
      if (op.replaceOne) {
        throw new Error(
          'Protected Prescription clinical fields, signing metadata, status transitions, amendments, and release snapshots cannot be mutated via bulkWrite.'
        );
      }
      const updOp = op.updateOne || op.updateMany;
      if (updOp) {
        const hasProtectedArrayFilter =
          Array.isArray(updOp.arrayFilters) && updOp.arrayFilters.some((flt) => containsProtectedField(flt));
        if (hasProtectedArrayFilter || containsProtectedField(updOp.update)) {
          throw new Error(
            'Protected Prescription clinical fields, signing metadata, status transitions, amendments, and release snapshots cannot be mutated via bulkWrite.'
          );
        }
      }
    }
  }
  return mongoose.Model.bulkWrite.call(this, ops, options);
};

// Strategic compound & unique indexes (non-unique on encounter refs to allow multiple Rx per encounter)
prescriptionSchema.index({ prescriptionId: 1 }, { unique: true, name: 'uniquePrescriptionId' });
prescriptionSchema.index({ patientId: 1, prescriptionDate: -1 }, { name: 'rxPatientDateIdx' });
prescriptionSchema.index({ dentistId: 1, prescriptionDate: -1 }, { name: 'rxDentistDateIdx' });
prescriptionSchema.index({ treatmentId: 1, prescriptionDate: -1 }, { name: 'rxTreatmentDateIdx' });
prescriptionSchema.index({ treatmentSessionId: 1, prescriptionDate: -1 }, { name: 'rxSessionDateIdx' });
prescriptionSchema.index({ appointmentId: 1, prescriptionDate: -1 }, { name: 'rxAppointmentDateIdx' });
prescriptionSchema.index({ patientId: 1, status: 1, prescriptionDate: -1 }, { name: 'rxPatientStatusDateIdx' });
prescriptionSchema.index({ dentistId: 1, status: 1, prescriptionDate: -1 }, { name: 'rxDentistStatusDateIdx' });
prescriptionSchema.index(
  { replacesPrescriptionId: 1 },
  { sparse: true, name: 'rxReplacesIdx' }
);
prescriptionSchema.index(
  { patientId: 1, releasedToPatientAt: -1 },
  { sparse: true, name: 'rxPatientReleasedIdx' }
);

const Prescription = mongoose.model('Prescription', prescriptionSchema);
Prescription.PRESCRIPTION_STATUSES = PRESCRIPTION_STATUSES;
Prescription.SUPPORTED_ROUTES = SUPPORTED_ROUTES;
Prescription.FREQUENCY_TYPES = FREQUENCY_TYPES;
Prescription.DURATION_UNITS = DURATION_UNITS;
Prescription.QUANTITY_UNITS = QUANTITY_UNITS;
Prescription.FOOD_TIMINGS = FOOD_TIMINGS;
Prescription.ALLERGY_REVIEW_STATUSES = ALLERGY_REVIEW_STATUSES;
Prescription.AMENDMENT_TYPES = AMENDMENT_TYPES;

module.exports = Prescription;
