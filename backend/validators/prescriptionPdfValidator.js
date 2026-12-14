const { param, query } = require('express-validator');
const { PDF_DISPOSITIONS } = require('../utils/prescriptionConstants');
const {
  isValidPrescriptionIdentifier,
  createQueryAllowlistValidator,
  rejectDangerousQueryKeys,
} = require('../utils/prescriptionValidationUtils');

const prescriptionPdfParamValidator = [
  param('id')
    .custom((_, { req }) => rejectDangerousQueryKeys(req))
    .bail()
    .custom((value) => isValidPrescriptionIdentifier(value))
    .withMessage('id must be a valid MongoDB ObjectId or DENT-RX-XXXXXX identifier.'),
];

const prescriptionPdfQueryStrictValidator = [
  query().custom((val, { req }) => {
    rejectDangerousQueryKeys(req);
    return createQueryAllowlistValidator(['disposition'])(val, { req });
  }),
  query('disposition')
    .optional()
    .custom((value) => typeof value === 'string' && PDF_DISPOSITIONS.includes(value))
    .withMessage(`disposition must be one of: ${PDF_DISPOSITIONS.join(', ')}.`),
];

const clinicalPrescriptionPdfValidator = [
  ...prescriptionPdfParamValidator,
  ...prescriptionPdfQueryStrictValidator,
];

const patientPrescriptionPdfValidator = [
  ...prescriptionPdfParamValidator,
  ...prescriptionPdfQueryStrictValidator,
];

module.exports = {
  prescriptionPdfParamValidator,
  prescriptionPdfQueryStrictValidator,
  clinicalPrescriptionPdfValidator,
  patientPrescriptionPdfValidator,
};
