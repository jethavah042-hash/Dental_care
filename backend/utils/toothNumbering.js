/**
 * Tooth numbering utility for Phase 7.
 * Exports arrays of valid FDI numbers for permanent and primary dentitions,
 * a combined array, and a helper function to validate a given tooth number.
 */

// Permanent dentition – 32 teeth (FDI numbers as strings)
const PERMANENT_TEETH = [
  '11','12','13','14','15','16','17','18',
  '21','22','23','24','25','26','27','28',
  '31','32','33','34','35','36','37','38',
  '41','42','43','44','45','46','47','48'
];

// Primary dentition – 20 teeth (FDI numbers as strings)
const PRIMARY_TEETH = [
  '51','52','53','54','55',
  '61','62','63','64','65',
  '71','72','73','74','75',
  '81','82','83','84','85'
];

// Combined list for mixed dentition scenarios
const ALL_FDI_NUMBERS = [...PERMANENT_TEETH, ...PRIMARY_TEETH];

/**
 * Returns true if the provided FDI number is valid (exists in the allowed list).
 * Accepts string or number; non‑string values are coerced to string.
 */
function isValidFdiNumber(tooth) {
  if (tooth === undefined || tooth === null) return false;
  const str = String(tooth).trim();
  return ALL_FDI_NUMBERS.includes(str);
}

module.exports = {
  PERMANENT_TEETH,
  PRIMARY_TEETH,
  ALL_FDI_NUMBERS,
  isValidFdiNumber,
};
