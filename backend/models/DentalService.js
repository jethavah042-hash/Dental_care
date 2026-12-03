const mongoose = require('mongoose');
const { Schema } = mongoose;
const Counter = require('./Counter');
const slugify = require('slugify');

/**
 * Dental Service Schema
 * Generates sequential serviceId using shared Counter with key 'dentalServiceId'.
 * Includes fields for pricing, duration, assignment, and metadata.
 */
const dentalServiceSchema = new Schema(
  {
    serviceId: { type: String, unique: true },
    serviceName: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true },
    categoryId: { type: Schema.Types.ObjectId, ref: 'ServiceCategory', required: true },
    shortDescription: { type: String, required: true, maxlength: 250 },
    description: { type: String, required: true, maxlength: 3000 },
    price: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'INR' },
    durationMinutes: { type: Number, required: true, min: 1 },
    assignedDentists: [{ type: Schema.Types.ObjectId, ref: 'Dentist' }],
    benefits: [{ type: String }],
    precautions: [{ type: String }],
    aftercareInstructions: [{ type: String }],
    imageUrl: { type: String },
    isActive: { type: Boolean, default: true },
    bookingGuardVersion: { type: Number, select: false },
    isFeatured: { type: Boolean, default: false },
    displayOrder: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

// Pre‑validate hook to generate serviceId and keep slug synchronized
 dentalServiceSchema.pre('validate', async function (next) {
  if (!this.serviceId) {
    try {
      const counter = await Counter.findOneAndUpdate(
        { _id: 'dentalServiceId' },
        { $inc: { seq: 1 } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );
      const seqNumber = counter.seq.toString().padStart(6, '0');
      this.serviceId = `DENT-SRV-${seqNumber}`;
    } catch (err) {
      return next(err);
    }
  }
  // Generate or refresh slug from serviceName
  if (this.serviceName) {
    this.slug = slugify(this.serviceName, { lower: true, strict: true });
  }
  next();
});

// Indexes for fast queries and uniqueness
 // Unique compound on categoryId + normalized serviceName (case‑insensitive)
 dentalServiceSchema.index(
   { categoryId: 1, serviceName: 1 },
   { unique: true, collation: { locale: 'en', strength: 2 } }
 );
 dentalServiceSchema.index({ categoryId: 1 });
 dentalServiceSchema.index({ isActive: 1 });
 dentalServiceSchema.index({ isFeatured: 1 });
 dentalServiceSchema.index({ price: 1 });
 dentalServiceSchema.index({ durationMinutes: 1 });
 dentalServiceSchema.index({ assignedDentists: 1 });
 dentalServiceSchema.index({ createdAt: 1 });

module.exports = mongoose.model('DentalService', dentalServiceSchema);
