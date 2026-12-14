const crypto = require('crypto');
const mongoose = require('mongoose');
const slugify = require('slugify');
const Counter = require('./Counter');

const { Schema } = mongoose;

function normalizeCategoryName(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

async function allocateCategoryId(dbSession) {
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
    { _id: 'medicineCategoryId' },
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

  return `MED-CAT-${String(counter.seq).padStart(6, '0')}`;
}

/**
 * MedicineCategory Schema
 * Dynamic database-driven category catalogue for clinic medicines.
 */
const medicineCategorySchema = new Schema(
  {
    categoryId: {
      type: String,
      required: true,
      immutable: true,
      trim: true,
    },
    categoryName: {
      type: String,
      required: [true, 'Category name is required.'],
      trim: true,
      minlength: [2, 'Category name must be at least 2 characters.'],
      maxlength: [100, 'Category name cannot exceed 100 characters.'],
    },
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    description: {
      type: String,
      trim: true,
      maxlength: [1000, 'Description cannot exceed 1000 characters.'],
    },
    displayOrder: {
      type: Number,
      default: 0,
      min: [0, 'displayOrder must be a non-negative integer.'],
      validate: {
        validator: Number.isSafeInteger,
        message: 'displayOrder must be a non-negative integer.',
      },
    },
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

medicineCategorySchema.pre('validate', async function () {
  const dbSession = this.$session();

  if (this.isNew && !this.categoryId) {
    if (!(this.$locals.categoryIdAllocated && this.$locals.allocatedSessionRef === dbSession)) {
      this.categoryId = await allocateCategoryId(dbSession);
      this.$locals.categoryIdAllocated = true;
      this.$locals.allocatedSessionRef = dbSession;
    }
  }

  if (typeof this.categoryName === 'string') {
    this.categoryName = this.categoryName.trim().replace(/\s+/g, ' ');
    this.normalizedName = normalizeCategoryName(this.categoryName);
  }

  if (this.normalizedName && (this.isNew || this.isModified('categoryName') || !this.slug)) {
    const baseSlug = slugify(this.categoryName, { lower: true, strict: true }) || 'medicine-category';
    this.slug = baseSlug;
  }

  if (!this.isActive && !this.deactivatedAt) {
    this.deactivatedAt = new Date();
  }
});

medicineCategorySchema.pre('save', async function () {
  if (this.normalizedName && (this.isNew || this.isModified('categoryName') || !this.slug)) {
    const dbSession = this.$session();
    const baseSlug = slugify(this.categoryName, { lower: true, strict: true }) || 'medicine-category';
    let candidateSlug = baseSlug;

    let existsQuery = this.constructor
      .findOne({ slug: candidateSlug, _id: { $ne: this._id } })
      .select('normalizedName')
      .lean();
    if (dbSession) {
      existsQuery = existsQuery.session(dbSession);
    }
    const colliding = await existsQuery;
    if (colliding && colliding.normalizedName !== this.normalizedName) {
      const disambiguator = crypto
        .createHash('sha1')
        .update(this.normalizedName)
        .digest('hex')
        .slice(0, 6);
      candidateSlug = `${baseSlug}-${disambiguator}`;
    }
    this.slug = candidateSlug;
  }
});

medicineCategorySchema.index({ categoryId: 1 }, { unique: true, name: 'uniqueMedicineCategoryId' });
medicineCategorySchema.index(
  { normalizedName: 1 },
  { unique: true, name: 'uniqueMedicineCategoryNormalizedName' }
);
medicineCategorySchema.index({ slug: 1 }, { unique: true, name: 'uniqueMedicineCategorySlug' });
medicineCategorySchema.index({ isActive: 1, displayOrder: 1 }, { name: 'medCategoryActiveOrderIdx' });

module.exports = mongoose.model('MedicineCategory', medicineCategorySchema);
