const mongoose = require('mongoose');
const { Schema } = mongoose;
const Counter = require('./Counter');
const slugify = require('slugify');

/**
 * Service Category Schema
 * Generates sequential categoryId using shared Counter with key 'serviceCategoryId'.
 */
const serviceCategorySchema = new Schema(
  {
    categoryId: { type: String, unique: true },
    categoryName: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true },
    description: { type: String, maxlength: 1000 },
    imageUrl: { type: String },
    displayOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    bookingGuardVersion: { type: Number, select: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

// Pre‑save hook to generate sequential categoryId if missing
serviceCategorySchema.pre('validate', async function (next) {
  if (!this.categoryId) {
    try {
      const counter = await Counter.findOneAndUpdate(
        { _id: 'serviceCategoryId' },
        { $inc: { seq: 1 } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );
      const seqNumber = counter.seq.toString().padStart(6, '0');
      this.categoryId = `DENT-CAT-${seqNumber}`;
    } catch (err) {
      return next(err);
    }
  }
  if (this.categoryName) {
    this.slug = slugify(this.categoryName, { lower: true, strict: true });
  }
  next();
});

// Unique index on categoryName (case‑insensitive) and slug, plus active flag for queries
serviceCategorySchema.index({ categoryName: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
serviceCategorySchema.index({ isActive: 1 });
serviceCategorySchema.index({ displayOrder: 1 });
serviceCategorySchema.index({ createdAt: 1 });

module.exports = mongoose.model('ServiceCategory', serviceCategorySchema);
