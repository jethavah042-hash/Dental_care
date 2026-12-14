const mongoose = require('mongoose');
const Counter = require('./Counter');

const { Schema } = mongoose;

const DOSAGE_FORMS = [
  'tablet',
  'capsule',
  'syrup',
  'suspension',
  'solution',
  'gel',
  'cream',
  'ointment',
  'mouthwash',
  'spray',
  'drops',
  'injection',
  'powder',
  'lozenge',
  'other',
];

const SUPPORTED_ROUTES = [
  'oral',
  'topical',
  'dental_local',
  'rinse',
  'injectable',
  'other',
];

function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

async function allocateMedicineId(dbSession) {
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
    { _id: 'medicineId' },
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

  return `MED-${String(counter.seq).padStart(6, '0')}`;
}

const compositionIngredientSchema = new Schema(
  {
    ingredientName: {
      type: String,
      required: [true, 'ingredientName is required for each composition item.'],
      trim: true,
      minlength: [1, 'ingredientName cannot be empty.'],
      maxlength: [150, 'ingredientName cannot exceed 150 characters.'],
    },
    strengthDescription: {
      type: String,
      required: [true, 'strengthDescription is required for each composition item.'],
      trim: true,
      minlength: [1, 'strengthDescription cannot be empty.'],
      maxlength: [100, 'strengthDescription cannot exceed 100 characters.'],
    },
  },
  { _id: false, strict: 'throw' }
);

/**
 * Medicine Schema
 * Administrative medicine catalogue reference data (not clinical prescribing recommendations).
 */
const medicineSchema = new Schema(
  {
    medicineId: {
      type: String,
      required: true,
      immutable: true,
      trim: true,
    },
    medicineName: {
      type: String,
      required: [true, 'medicineName is required.'],
      trim: true,
      minlength: [2, 'medicineName must be at least 2 characters.'],
      maxlength: [200, 'medicineName cannot exceed 200 characters.'],
    },
    genericName: {
      type: String,
      trim: true,
      maxlength: [200, 'genericName cannot exceed 200 characters.'],
    },
    brandName: {
      type: String,
      trim: true,
      maxlength: [200, 'brandName cannot exceed 200 characters.'],
    },
    manufacturer: {
      type: String,
      trim: true,
      maxlength: [200, 'manufacturer cannot exceed 200 characters.'],
    },
    categoryId: {
      type: Schema.Types.ObjectId,
      ref: 'MedicineCategory',
      required: [true, 'categoryId is required.'],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [2000, 'description cannot exceed 2000 characters.'],
    },

    // Formulation details (administrative metadata — not prescribed patient dose)
    dosageForm: {
      type: String,
      required: [true, 'dosageForm is required.'],
      trim: true,
      lowercase: true,
      enum: {
        values: DOSAGE_FORMS,
        message: `dosageForm must be one of: ${DOSAGE_FORMS.join(', ')}.`,
      },
    },
    customDosageFormDescription: {
      type: String,
      trim: true,
      maxlength: [200, 'customDosageFormDescription cannot exceed 200 characters.'],
    },
    strength: {
      type: String,
      required: [true, 'strength is required.'],
      trim: true,
      minlength: [1, 'strength cannot be empty.'],
      maxlength: [120, 'strength cannot exceed 120 characters.'],
    },
    composition: {
      type: [compositionIngredientSchema],
      default: undefined,
      validate: {
        validator(val) {
          if (val === undefined) return true;
          return Array.isArray(val) && val.length <= 20;
        },
        message: 'composition cannot exceed 20 ingredients.',
      },
    },
    supportedRoutes: {
      type: [
        {
          type: String,
          trim: true,
          lowercase: true,
          enum: {
            values: SUPPORTED_ROUTES,
            message: `Each route must be one of: ${SUPPORTED_ROUTES.join(', ')}.`,
          },
        },
      ],
      required: [true, 'At least one supported administration route is required.'],
      validate: [
        {
          validator(arr) {
            return Array.isArray(arr) && arr.length >= 1 && arr.length <= SUPPORTED_ROUTES.length;
          },
          message: 'supportedRoutes must contain between 1 and 6 administration routes.',
        },
        {
          validator(arr) {
            if (!Array.isArray(arr)) return false;
            return new Set(arr).size === arr.length;
          },
          message: 'supportedRoutes cannot contain duplicate routes.',
        },
      ],
    },
    otherRouteDescription: {
      type: String,
      trim: true,
      maxlength: [200, 'otherRouteDescription cannot exceed 200 characters.'],
    },

    // Reference notes (catalogue metadata only)
    generalInstructions: {
      type: String,
      trim: true,
      maxlength: [2000, 'generalInstructions cannot exceed 2000 characters.'],
    },
    precautions: {
      type: String,
      trim: true,
      maxlength: [2000, 'precautions cannot exceed 2000 characters.'],
    },
    contraindicationNotes: {
      type: String,
      trim: true,
      maxlength: [2000, 'contraindicationNotes cannot exceed 2000 characters.'],
    },
    storageInstructions: {
      type: String,
      trim: true,
      maxlength: [500, 'storageInstructions cannot exceed 500 characters.'],
    },
    prescriptionRequired: {
      type: Boolean,
      default: true,
    },
    isControlledMedicine: {
      type: Boolean,
      default: false,
    },
    referenceSource: {
      type: String,
      trim: true,
      maxlength: [300, 'referenceSource cannot exceed 300 characters.'],
    },
    lastReviewedAt: {
      type: Date,
    },
    lastReviewedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },

    // Server-controlled normalized search & formulation identity keys
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    normalizedGenericName: {
      type: String,
      trim: true,
      lowercase: true,
    },
    catalogueIdentityKey: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },

    // Administrative lifecycle
    isActive: {
      type: Boolean,
      default: true,
    },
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
    deactivatedAt: {
      type: Date,
    },
    deactivatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    deactivationReason: {
      type: String,
      trim: true,
      maxlength: [500, 'deactivationReason cannot exceed 500 characters.'],
    },
    catalogueGuardVersion: {
      type: Number,
      default: 0,
      select: false,
    },
  },
  {
    timestamps: true,
    strict: 'throw',
  }
);

medicineSchema.pre('validate', async function () {
  const dbSession = this.$session();

  if (this.isNew && !this.medicineId) {
    if (!(this.$locals.medicineIdAllocated && this.$locals.allocatedSessionRef === dbSession)) {
      this.medicineId = await allocateMedicineId(dbSession);
      this.$locals.medicineIdAllocated = true;
      this.$locals.allocatedSessionRef = dbSession;
    }
  }

  if (typeof this.medicineName === 'string') {
    this.medicineName = this.medicineName.trim().replace(/\s+/g, ' ');
    this.normalizedName = normalizeText(this.medicineName);
  }
  if (typeof this.genericName === 'string' && this.genericName.trim()) {
    this.genericName = this.genericName.trim().replace(/\s+/g, ' ');
    this.normalizedGenericName = normalizeText(this.genericName);
  } else if (!this.genericName) {
    this.normalizedGenericName = undefined;
  }

  if (typeof this.dosageForm === 'string') {
    this.dosageForm = this.dosageForm.trim().toLowerCase();
  }
  if (typeof this.strength === 'string') {
    this.strength = this.strength.trim().replace(/\s+/g, ' ');
  }

  if (this.dosageForm === 'other') {
    const desc = typeof this.customDosageFormDescription === 'string' ? this.customDosageFormDescription.trim() : '';
    if (!desc) {
      this.invalidate(
        'customDosageFormDescription',
        'customDosageFormDescription is required when dosageForm is other.'
      );
    }
  }

  if (Array.isArray(this.supportedRoutes) && this.supportedRoutes.includes('other')) {
    const routeDesc = typeof this.otherRouteDescription === 'string' ? this.otherRouteDescription.trim() : '';
    if (!routeDesc) {
      this.invalidate(
        'otherRouteDescription',
        'otherRouteDescription is required when supportedRoutes includes other.'
      );
    }
  }

  if (this.normalizedName && this.dosageForm && this.strength) {
    const formIdentity =
      this.dosageForm === 'other'
        ? `other:${normalizeText(this.customDosageFormDescription || '')}`
        : this.dosageForm;
    const parts = [
      this.normalizedName,
      normalizeText(this.brandName || ''),
      normalizeText(this.manufacturer || ''),
      formIdentity,
      normalizeText(this.strength),
    ];
    this.catalogueIdentityKey = parts.join('|');
  }

  if (!this.isActive && !this.deactivatedAt) {
    this.deactivatedAt = new Date();
  }
});

medicineSchema.index({ medicineId: 1 }, { unique: true, name: 'uniqueMedicineId' });
medicineSchema.index(
  { catalogueIdentityKey: 1 },
  { unique: true, name: 'uniqueMedicineCatalogueIdentity' }
);
medicineSchema.index({ categoryId: 1, isActive: 1 }, { name: 'medicineCategoryActiveIdx' });
medicineSchema.index({ normalizedName: 1 }, { name: 'medicineNormalizedNameIdx' });
medicineSchema.index({ normalizedGenericName: 1 }, { name: 'medicineNormalizedGenericIdx' });
medicineSchema.index({ dosageForm: 1, isActive: 1 }, { name: 'medicineDosageFormActiveIdx' });

const Medicine = mongoose.model('Medicine', medicineSchema);
Medicine.DOSAGE_FORMS = DOSAGE_FORMS;
Medicine.SUPPORTED_ROUTES = SUPPORTED_ROUTES;

module.exports = Medicine;
