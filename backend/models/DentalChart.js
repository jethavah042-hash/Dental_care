const mongoose = require('mongoose');
const { Schema } = mongoose;
const Counter = require('./Counter');
/**
 * Dental Chart Schema (Odontogram)
 * One current chart per patient; revisions stored separately.
 */
const dentalChartSchema = new Schema(
  {
    chartId: { type: String, unique: true, required: true },
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true, unique: true },
    dentitionType: { type: String, enum: ['permanent', 'primary', 'mixed', 'unknown'], default: 'unknown' },
    teeth: [
      {
        toothNumber: { type: String, required: true },
        presenceStatus: { type: String, enum: ['unknown','present','missing','unerupted','partially_erupted','extracted','implant'], default: 'unknown' },
        conditions: [{ type: String, enum: ['healthy','caries','filled','fractured','sensitive','root_canal_treated','crowned','impacted','mobile','discolored','calculus','other'] }],
        surfaces: [
          {
            surfaceCode: { type: String, enum: ['M','D','B','L','P','O','I','F'] },
            conditions: [{ type: String, enum: ['healthy','caries','filled','fractured','sensitive','root_canal_treated','crowned','impacted','mobile','discolored','calculus','other'] }],
            observations: String,
            examinedBy: { type: Schema.Types.ObjectId, ref: 'Dentist' },
            examinedAt: Date,
          },
        ],
        observations: String,
        relatedTreatmentIds: [{ type: Schema.Types.ObjectId, ref: 'Treatment' }],
        examinedBy: { type: Schema.Types.ObjectId, ref: 'Dentist' },
        examinedAt: Date,
      },
    ],
    generalFindings: String,
    clinicalObservations: String,
    privateClinicalNotes: { type: String, maxlength: 10000, select: false },
    lastExaminedBy: { type: Schema.Types.ObjectId, ref: 'Dentist' },
    lastExaminedAt: Date,
    patientReleaseSnapshots: [
      {
        releasedAt: { type: Date, required: true },
        releasedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        releaseReason: { type: String, required: true, maxlength: 500 },
        version: { type: Number, required: true },
        snapshot: { type: Schema.Types.Mixed, required: true },
      },
    ],
    releasedToPatientAt: Date,
    version: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, optimisticConcurrency: true }
);

// Indexes
 dentalChartSchema.index({ lastExaminedAt: 1 }, { name: 'lastExaminedIdx' });

// Auto‑generate chartId
 dentalChartSchema.pre('validate', async function (next) {
   if (!this.chartId) {
     try {
       let counterQuery = Counter.findOneAndUpdate(
         { _id: 'dentalChartId' },
         { $inc: { seq: 1 } },
         { new: true, upsert: true, setDefaultsOnInsert: true }
       );
       if (this.$session()) counterQuery = counterQuery.session(this.$session());
       const counter = await counterQuery;
       const seqNumber = counter.seq.toString().padStart(6, '0');
       this.chartId = `DENT-CHT-${seqNumber}`;
     } catch (err) {
       return next(err);
     }
   }
   next();
 });

module.exports = mongoose.model('DentalChart', dentalChartSchema);
