const mongoose = require('mongoose');

const { Schema } = mongoose;

const AUDIT_ENTITY_TYPES = [
  'MedicineCategory',
  'Medicine',
  'Prescription',
  'PrescriptionMedicine',
  'PrescriptionAmendment',
  'PrescriptionRelease',
];

const AUDIT_ACTIONS = [
  'create',
  'update',
  'activate',
  'deactivate',
  'add_medicine',
  'update_medicine',
  'remove_medicine',
  'sign',
  'cancel',
  'supersede',
  'enter_in_error',
  'amend',
  'release',
];

const ACTOR_ROLES = ['admin', 'dentist', 'receptionist', 'patient'];

const PRESCRIPTION_SCOPED_ENTITY_TYPES = new Set([
  'Prescription',
  'PrescriptionMedicine',
  'PrescriptionAmendment',
  'PrescriptionRelease',
]);

/**
 * PrescriptionAuditLog Schema
 * Append-only audit trail for MedicineCategory, Medicine, and Prescription lifecycle events.
 */
const prescriptionAuditLogSchema = new Schema(
  {
    entityType: {
      type: String,
      required: [true, 'entityType is required.'],
      enum: {
        values: AUDIT_ENTITY_TYPES,
        message: `entityType must be one of: ${AUDIT_ENTITY_TYPES.join(', ')}.`,
      },
    },
    entityId: {
      type: Schema.Types.ObjectId,
      required: [true, 'entityId is required.'],
    },
    prescriptionId: {
      type: Schema.Types.ObjectId,
      ref: 'Prescription',
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: 'Patient',
    },
    action: {
      type: String,
      required: [true, 'action is required.'],
      enum: {
        values: AUDIT_ACTIONS,
        message: `action must be one of: ${AUDIT_ACTIONS.join(', ')}.`,
      },
    },
    performedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'performedBy is required.'],
      immutable: true,
    },
    performedByRole: {
      type: String,
      required: [true, 'performedByRole is required.'],
      enum: {
        values: ACTOR_ROLES,
        message: `performedByRole must be one of: ${ACTOR_ROLES.join(', ')}.`,
      },
      immutable: true,
    },
    performedAt: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
    changedFields: {
      type: [
        {
          type: String,
          trim: true,
          maxlength: [100, 'Each changed field entry cannot exceed 100 characters.'],
        },
      ],
      default: [],
      validate: {
        validator(arr) {
          return Array.isArray(arr) && arr.length <= 100;
        },
        message: 'changedFields cannot exceed 100 entries.',
      },
    },
    previousValues: {
      type: Schema.Types.Mixed,
    },
    newValues: {
      type: Schema.Types.Mixed,
    },
    reason: {
      type: String,
      trim: true,
      maxlength: [1000, 'reason cannot exceed 1000 characters.'],
    },
    correlationId: {
      type: String,
      trim: true,
      maxlength: [128, 'correlationId cannot exceed 128 characters.'],
    },
  },
  {
    timestamps: true,
    strict: 'throw',
  }
);

prescriptionAuditLogSchema.virtual('auditId').get(function () {
  return this._id;
});

prescriptionAuditLogSchema.pre('validate', function () {
  if (PRESCRIPTION_SCOPED_ENTITY_TYPES.has(this.entityType)) {
    if (!this.prescriptionId) {
      this.invalidate(
        'prescriptionId',
        `prescriptionId is required when entityType is ${this.entityType}.`
      );
    }
    if (!this.patientId) {
      this.invalidate(
        'patientId',
        `patientId is required when entityType is ${this.entityType}.`
      );
    }
  }
});

prescriptionAuditLogSchema.pre('save', function () {
  if (!this.isNew) {
    throw new Error('Prescription audit history is append-only.');
  }
});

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
  prescriptionAuditLogSchema.pre(operation, function () {
    throw new Error('Prescription audit history is append-only.');
  });
}

prescriptionAuditLogSchema.statics.bulkWrite = async function (ops = [], options = {}) {
  if (Array.isArray(ops)) {
    for (const op of ops) {
      if (op && (op.updateOne || op.updateMany || op.replaceOne || op.deleteOne || op.deleteMany)) {
        throw new Error('Prescription audit history is append-only.');
      }
    }
  }
  return mongoose.Model.bulkWrite.call(this, ops, options);
};

// No TTL index on clinical audit logs — historical retention required
prescriptionAuditLogSchema.index({ prescriptionId: 1, performedAt: -1 }, { name: 'rxAuditPrescriptionTimeIdx' });
prescriptionAuditLogSchema.index({ patientId: 1, performedAt: -1 }, { name: 'rxAuditPatientTimeIdx' });
prescriptionAuditLogSchema.index(
  { entityType: 1, entityId: 1, performedAt: -1 },
  { name: 'rxAuditEntityTimeIdx' }
);
prescriptionAuditLogSchema.index({ performedBy: 1, performedAt: -1 }, { name: 'rxAuditActorTimeIdx' });
prescriptionAuditLogSchema.index({ action: 1, performedAt: -1 }, { name: 'rxAuditActionTimeIdx' });

const PrescriptionAuditLog = mongoose.model('PrescriptionAuditLog', prescriptionAuditLogSchema);
PrescriptionAuditLog.AUDIT_ENTITY_TYPES = AUDIT_ENTITY_TYPES;
PrescriptionAuditLog.AUDIT_ACTIONS = AUDIT_ACTIONS;
PrescriptionAuditLog.ACTOR_ROLES = ACTOR_ROLES;

module.exports = PrescriptionAuditLog;
