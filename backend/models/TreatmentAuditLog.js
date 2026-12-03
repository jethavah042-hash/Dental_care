const mongoose = require('mongoose');
const { Schema } = mongoose;
/**
 * TreatmentAuditLog records immutable audit entries for any mutation on a Treatment.
 */
const treatmentAuditLogSchema = new Schema(
  {
    treatmentId: { type: Schema.Types.ObjectId, ref: 'Treatment', required: false, index: true },
    dentalChartId: { type: Schema.Types.ObjectId, ref: 'DentalChart', required: false, index: true },
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true },
    entityType: { type: String, enum: ['Treatment','Diagnosis','Procedure','Session','Chart'], required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    action: { type: String, required: true }, // e.g., created, updated, status_changed
    changedFields: [{ type: String }],
    previousValues: Schema.Types.Mixed,
    newValues: Schema.Types.Mixed,
    reason: String,
    performedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    performedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

treatmentAuditLogSchema.index({ treatmentId: 1, performedAt: -1 }, { name: 'treatmentAuditIdx' });

treatmentAuditLogSchema.index({ patientId: 1, performedAt: -1 }, { name: 'patientAuditIdx' });

for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'findOneAndReplace',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
  'findOneAndRemove',
]) {
  treatmentAuditLogSchema.pre(operation, function () {
    throw new Error('Treatment audit history is append-only.');
  });
}

treatmentAuditLogSchema.statics.bulkWrite = async function (ops = [], options = {}) {
  if (Array.isArray(ops)) {
    for (const op of ops) {
      if (op && (op.updateOne || op.updateMany || op.replaceOne || op.deleteOne || op.deleteMany)) {
        throw new Error('Treatment audit history is append-only.');
      }
    }
  }
  return mongoose.Model.bulkWrite.call(this, ops, options);
};

module.exports = mongoose.model('TreatmentAuditLog', treatmentAuditLogSchema);
