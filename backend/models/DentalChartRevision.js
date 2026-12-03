const mongoose = require('mongoose');
const { Schema } = mongoose;
/**
 * DentalChartRevision stores immutable snapshots of a DentalChart whenever it is updated.
 */
const dentalChartRevisionSchema = new Schema(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
    dentalChartId: { type: Schema.Types.ObjectId, ref: 'DentalChart', required: true },
    previousVersion: { type: Number, required: true },
    newVersion: { type: Number, required: true },
    changeType: {
      type: String,
      enum: ['create','chart_update','tooth_update','surface_update','release','rollback'],
      required: true,
      default: 'chart_update',
    },
    changedToothNumbers: [{ type: String }],
    previousValues: { type: Schema.Types.Mixed },
    updatedValues: { type: Schema.Types.Mixed },
    newValues: { type: Schema.Types.Mixed },
    changeReason: { type: String, required: true },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    changedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

dentalChartRevisionSchema.index({ patientId: 1, dentalChartId: 1, newVersion: 1 }, { unique: true, name: 'uniqueRevision' });
for (const operation of [
  'updateOne','updateMany','findOneAndUpdate','replaceOne','findOneAndReplace',
  'deleteOne','deleteMany','findOneAndDelete','findOneAndRemove',
]) {
  dentalChartRevisionSchema.pre(operation, function () {
    throw new Error('Dental chart revision history is append-only.');
  });
}

dentalChartRevisionSchema.statics.bulkWrite = async function (ops = [], options = {}) {
  if (Array.isArray(ops)) {
    for (const op of ops) {
      if (op && (op.updateOne || op.updateMany || op.replaceOne || op.deleteOne || op.deleteMany)) {
        throw new Error('Dental chart revision history is append-only.');
      }
    }
  }
  return mongoose.Model.bulkWrite.call(this, ops, options);
};

module.exports = mongoose.model('DentalChartRevision', dentalChartRevisionSchema);
