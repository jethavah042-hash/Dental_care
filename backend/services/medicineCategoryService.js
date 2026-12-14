const mongoose = require('mongoose');
const MedicineCategory = require('../models/MedicineCategory');
const Medicine = require('../models/Medicine');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');
const {
  PRESCRIPTION_LIMITS,
  PAGINATION_LIMITS,
  ALLOWED_SORT_FIELDS,
  AUDIT_ACTIONS,
  SORT_ORDERS,
} = require('../utils/prescriptionConstants');
const { normalizeWhitespace, normalizeCategoryName } = require('../utils/prescriptionNormalization');
const {
  isPlainObject,
  isValidObjectId,
  isValidCategoryIdentifier,
  isNonNegativeSafeInteger,
  isRealBoolean,
  isBoundedString,
  parseStrictIsoDate,
  isValidDateOrder,
  validatePaginationParams,
  validateSortParams,
  validateSafeSearchQuery,
  findObjectAllowlistViolation,
  findPayloadSecurityIssue,
} = require('../utils/prescriptionValidationUtils');
const {
  httpError,
  escapeRegex,
  toPlain,
  withCatalogueTransaction,
  resolveCatalogueActor,
  recordCatalogueAudit,
  computeFieldDiff,
} = require('../utils/prescriptionServiceHelpers');

const CATEGORY_MUTABLE_FIELDS = ['categoryName', 'description', 'displayOrder'];
const CATEGORY_SERVER_CONTROLLED_FIELDS = [
  '_id',
  'categoryId',
  'normalizedName',
  'slug',
  'isActive',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  'deactivatedAt',
  'deactivatedBy',
  'deactivationReason',
  'catalogueGuardVersion',
];

function buildCategoryFilterByIdentifier(identifier) {
  if (!isValidCategoryIdentifier(identifier)) {
    throw httpError('Invalid medicine category identifier. Expected ObjectId or MED-CAT-XXXXXX.', 400);
  }
  const trimmed = String(identifier).trim();
  if (isValidObjectId(trimmed)) {
    return { _id: new mongoose.Types.ObjectId(trimmed) };
  }
  return { categoryId: trimmed.toUpperCase() };
}

function formatCategoryResponse(doc, isAdmin = false) {
  const plain = toPlain(doc);
  if (!plain) return null;
  const base = {
    _id: plain._id,
    categoryId: plain.categoryId,
    categoryName: plain.categoryName,
    slug: plain.slug,
    description: plain.description,
    displayOrder: plain.displayOrder,
    isActive: plain.isActive,
  };
  if (isAdmin) {
    base.createdBy = plain.createdBy;
    base.updatedBy = plain.updatedBy;
    base.deactivatedAt = plain.deactivatedAt;
    base.deactivatedBy = plain.deactivatedBy;
    base.deactivationReason = plain.deactivationReason;
    base.createdAt = plain.createdAt;
    base.updatedAt = plain.updatedAt;
  }
  return base;
}

function validateCategoryPayload(payload, { isUpdate = false } = {}) {
  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: CATEGORY_MUTABLE_FIELDS,
    serverControlledFields: CATEGORY_SERVER_CONTROLLED_FIELDS,
    context: isUpdate ? 'updateMedicineCategory payload' : 'createMedicineCategory payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  const hasEditable = CATEGORY_MUTABLE_FIELDS.some(
    (field) => Object.prototype.hasOwnProperty.call(payload, field) && payload[field] !== undefined
  );
  if (isUpdate && !hasEditable) {
    throw httpError('At least one editable field is required to update a medicine category.', 400);
  }

  if (!isUpdate && payload.categoryName === undefined) {
    throw httpError('categoryName is required.', 400);
  }

  if (payload.categoryName !== undefined) {
    if (
      !isBoundedString(payload.categoryName, {
        min: PRESCRIPTION_LIMITS.CATEGORY_NAME_MIN,
        max: PRESCRIPTION_LIMITS.CATEGORY_NAME_MAX,
      })
    ) {
      throw httpError(
        `categoryName must be a string between ${PRESCRIPTION_LIMITS.CATEGORY_NAME_MIN} and ${PRESCRIPTION_LIMITS.CATEGORY_NAME_MAX} non-empty characters.`,
        400
      );
    }
    const normalized = normalizeCategoryName(payload.categoryName);
    if (normalized.length < PRESCRIPTION_LIMITS.CATEGORY_NAME_MIN) {
      throw httpError(
        `categoryName must have at least ${PRESCRIPTION_LIMITS.CATEGORY_NAME_MIN} characters after whitespace normalization.`,
        400
      );
    }
  }

  if (
    payload.description !== undefined &&
    !isBoundedString(payload.description, {
      min: 0,
      max: PRESCRIPTION_LIMITS.CATEGORY_DESCRIPTION_MAX,
      allowEmpty: true,
    })
  ) {
    throw httpError(
      `description must be a string up to ${PRESCRIPTION_LIMITS.CATEGORY_DESCRIPTION_MAX} characters.`,
      400
    );
  }

  if (payload.displayOrder !== undefined && !isNonNegativeSafeInteger(payload.displayOrder)) {
    throw httpError('displayOrder must be a non-negative integer.', 400);
  }
}

/**
 * 1. Create a dynamic medicine category with transactional Counter + audit log. (Admin only)
 */
async function createMedicineCategory(payload, actor, options = {}) {
  validateCategoryPayload(payload, { isUpdate: false });

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin'] }, session);

    const normalizedName = normalizeCategoryName(payload.categoryName);
    const existing = await MedicineCategory.findOne({ normalizedName }).select('_id').session(session);
    if (existing) {
      throw httpError('A medicine category with this name already exists.', 409);
    }

    const doc = new MedicineCategory({
      categoryName: normalizeWhitespace(payload.categoryName),
      description: payload.description !== undefined ? normalizeWhitespace(payload.description) : undefined,
      displayOrder: payload.displayOrder !== undefined ? payload.displayOrder : 0,
      isActive: true,
      createdBy: verifiedActor._id,
      updatedBy: verifiedActor._id,
    });

    await doc.save({ session });

    await recordCatalogueAudit(
      {
        entityType: 'MedicineCategory',
        entityId: doc._id,
        action: 'create',
        actor: verifiedActor,
        changedFields: ['categoryName', 'description', 'displayOrder', 'isActive'],
        newValues: formatCategoryResponse(doc, true),
      },
      session
    );

    return formatCategoryResponse(doc, true);
  }, options.session);
}

/**
 * 2. List paginated medicine categories. Admin views all/filtered; Dentist views active only.
 */
async function getMedicineCategories(query = {}, actor) {
  const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin', 'dentist'] });

  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: ['page', 'limit', 'search', 'isActive', 'sortBy', 'sortOrder'],
    context: 'getMedicineCategories query',
  });
  if (qAllowErr) throw httpError(qAllowErr, 400);

  const pageCheck = validatePaginationParams(query, {
    defaultLimit: PAGINATION_LIMITS.DEFAULT_CATALOGUE_LIMIT,
  });
  if (!pageCheck.valid) throw httpError(pageCheck.message, 400);

  const sortCheck = validateSortParams(query, ALLOWED_SORT_FIELDS.MEDICINE_CATEGORY, {
    defaultSortBy: 'displayOrder',
    defaultSortOrder: 'asc',
  });
  if (!sortCheck.valid) throw httpError(sortCheck.message, 400);

  const searchCheck = validateSafeSearchQuery(query.search);
  if (!searchCheck.valid) throw httpError(searchCheck.message, 400);

  const filter = {};
  if (query.isActive !== undefined) {
    const activeBool =
      query.isActive === true || query.isActive === 'true'
        ? true
        : query.isActive === false || query.isActive === 'false'
          ? false
          : null;
    if (activeBool === null) {
      throw httpError('isActive filter must be boolean true or false.', 400);
    }
    if (verifiedActor.role === 'dentist' && activeBool === false) {
      throw httpError('Dentists cannot access inactive medicine categories.', 403);
    }
    filter.isActive = activeBool;
  } else if (verifiedActor.role === 'dentist') {
    filter.isActive = true;
  }

  if (searchCheck.value) {
    const regex = { $regex: escapeRegex(searchCheck.value), $options: 'i' };
    filter.$or = [{ categoryId: regex }, { categoryName: regex }, { description: regex }, { slug: regex }];
  }

  const sortDir = sortCheck.sortOrder === 'desc' ? -1 : 1;
  const sort = { [sortCheck.sortBy]: sortDir, _id: sortDir };

  const [docs, totalRecords] = await Promise.all([
    MedicineCategory.find(filter)
      .select('-normalizedName -catalogueGuardVersion -__v')
      .sort(sort)
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    MedicineCategory.countDocuments(filter),
  ]);

  const isAdmin = verifiedActor.role === 'admin';
  return {
    categories: docs.map((d) => formatCategoryResponse(d, isAdmin)),
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

/**
 * 3. Retrieve a single category by ObjectId or MED-CAT-*.
 */
async function getMedicineCategoryById(identifier, actor) {
  const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin', 'dentist'] });
  const filter = buildCategoryFilterByIdentifier(identifier);

  const category = await MedicineCategory.findOne(filter)
    .select('-normalizedName -catalogueGuardVersion -__v')
    .lean();

  if (!category || (verifiedActor.role === 'dentist' && category.isActive !== true)) {
    throw httpError('Medicine category not found.', 404);
  }

  return formatCategoryResponse(category, verifiedActor.role === 'admin');
}

/**
 * 4. Update editable category metadata atomically without mutating linked medicines/prescriptions. (Admin only)
 */
async function updateMedicineCategory(identifier, payload, actor, options = {}) {
  const filter = buildCategoryFilterByIdentifier(identifier);
  validateCategoryPayload(payload, { isUpdate: true });

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin'] }, session);

    const category = await MedicineCategory.findOneAndUpdate(
      filter,
      { $inc: { catalogueGuardVersion: 1 } },
      { returnDocument: 'after', session }
    );
    if (!category) {
      throw httpError('Medicine category not found.', 404);
    }

    const beforePlain = toPlain(category);

    if (payload.categoryName !== undefined) {
      const nextName = normalizeWhitespace(payload.categoryName);
      const nextNormalized = normalizeCategoryName(nextName);
      if (nextNormalized !== category.normalizedName) {
        const duplicate = await MedicineCategory.findOne({
          _id: { $ne: category._id },
          normalizedName: nextNormalized,
        })
          .select('_id')
          .session(session);
        if (duplicate) {
          throw httpError('A medicine category with this name already exists.', 409);
        }
      }
      category.categoryName = nextName;
    }

    if (payload.description !== undefined) {
      category.description = normalizeWhitespace(payload.description);
    }
    if (payload.displayOrder !== undefined) {
      category.displayOrder = payload.displayOrder;
    }

    const afterCandidate = toPlain(category);
    const { changedFields, previousValues, newValues } = computeFieldDiff(
      beforePlain,
      afterCandidate,
      CATEGORY_MUTABLE_FIELDS
    );

    if (changedFields.length === 0) {
      return formatCategoryResponse(category, true);
    }

    category.updatedBy = verifiedActor._id;
    await category.save({ session });

    await recordCatalogueAudit(
      {
        entityType: 'MedicineCategory',
        entityId: category._id,
        action: 'update',
        actor: verifiedActor,
        changedFields,
        previousValues,
        newValues,
      },
      session
    );

    return formatCategoryResponse(category, true);
  }, options.session);
}

/**
 * 5. Activate or deactivate a medicine category atomically using shared catalogueGuardVersion lock. (Admin only)
 */
async function updateMedicineCategoryStatus(identifier, payload, actor, options = {}) {
  const filter = buildCategoryFilterByIdentifier(identifier);

  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: ['isActive', 'deactivationReason'],
    serverControlledFields: [
      ...CATEGORY_SERVER_CONTROLLED_FIELDS.filter((f) => f !== 'isActive' && f !== 'deactivationReason'),
      ...CATEGORY_MUTABLE_FIELDS,
    ],
    context: 'updateMedicineCategoryStatus payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (!isRealBoolean(payload.isActive)) {
    throw httpError('isActive must be a boolean.', 400);
  }
  if (payload.isActive === true && payload.deactivationReason !== undefined) {
    throw httpError('deactivationReason is only permitted when deactivating a category.', 400);
  }
  if (
    payload.deactivationReason !== undefined &&
    !isBoundedString(payload.deactivationReason, {
      min: 1,
      max: PRESCRIPTION_LIMITS.DEACTIVATION_REASON_MAX,
    })
  ) {
    throw httpError(
      `deactivationReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.DEACTIVATION_REASON_MAX} characters.`,
      400
    );
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin'] }, session);

    const category = await MedicineCategory.findOneAndUpdate(
      filter,
      { $inc: { catalogueGuardVersion: 1 } },
      { returnDocument: 'after', session }
    );
    if (!category) {
      throw httpError('Medicine category not found.', 404);
    }

    // Idempotent no-op policy: unchanged state does not emit duplicate audit entries
    if (category.isActive === payload.isActive) {
      return formatCategoryResponse(category, true);
    }

    const prevStatus = category.isActive;
    if (payload.isActive === false) {
      const activeMedicine = await Medicine.exists({ categoryId: category._id, isActive: true }).session(session);
      if (activeMedicine) {
        throw httpError(
          'Cannot deactivate medicine category while active medicines are assigned to it. Deactivate or reassign those medicines first.',
          409
        );
      }

      category.isActive = false;
      category.deactivatedAt = new Date();
      category.deactivatedBy = verifiedActor._id;
      category.deactivationReason = payload.deactivationReason
        ? normalizeWhitespace(payload.deactivationReason)
        : undefined;
      category.updatedBy = verifiedActor._id;
    } else {
      category.isActive = true;
      category.deactivatedAt = undefined;
      category.deactivatedBy = undefined;
      category.deactivationReason = undefined;
      category.updatedBy = verifiedActor._id;
    }

    await category.save({ session });

    await recordCatalogueAudit(
      {
        entityType: 'MedicineCategory',
        entityId: category._id,
        action: payload.isActive ? 'activate' : 'deactivate',
        actor: verifiedActor,
        changedFields: ['isActive'],
        previousValues: { isActive: prevStatus },
        newValues: { isActive: category.isActive },
        reason: payload.deactivationReason,
      },
      session
    );

    return formatCategoryResponse(category, true);
  }, options.session);
}

/**
 * 6. Bounded lightweight active category catalogue for dentist/admin dropdowns.
 */
async function getActiveMedicineCategories(queryOrActor = {}, maybeActor) {
  let query = queryOrActor;
  let actor = maybeActor;
  if (maybeActor === undefined && isPlainObject(queryOrActor) && (queryOrActor._id || queryOrActor.userId || queryOrActor.role)) {
    actor = queryOrActor;
    query = {};
  }

  await resolveCatalogueActor(actor, { allowedRoles: ['admin', 'dentist'] });

  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: ['page', 'limit', 'search'],
    context: 'getActiveMedicineCategories query',
  });
  if (qAllowErr) throw httpError(qAllowErr, 400);

  const pageCheck = validatePaginationParams(query, { defaultLimit: 50 });
  if (!pageCheck.valid) throw httpError(pageCheck.message, 400);

  const searchCheck = validateSafeSearchQuery(query.search);
  if (!searchCheck.valid) throw httpError(searchCheck.message, 400);

  const filter = { isActive: true };
  if (searchCheck.value) {
    const regex = { $regex: escapeRegex(searchCheck.value), $options: 'i' };
    filter.$or = [{ categoryId: regex }, { categoryName: regex }, { description: regex }];
  }

  const [docs, totalRecords] = await Promise.all([
    MedicineCategory.find(filter)
      .select('_id categoryId categoryName slug description displayOrder')
      .sort({ displayOrder: 1, categoryName: 1, _id: 1 })
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    MedicineCategory.countDocuments(filter),
  ]);

  return {
    categories: docs,
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

/**
 * 7. Dynamic Admin-only medicine category statistics built from server-controlled aggregation stages.
 * Note: Uses independent read aggregations without snapshot pinning; reflects live point-in-time counts.
 */
async function getMedicineCategoryStats(actor) {
  await resolveCatalogueActor(actor, { allowedRoles: ['admin'] });

  const breakdown = await MedicineCategory.aggregate([
    {
      $lookup: {
        from: 'medicines',
        localField: '_id',
        foreignField: 'categoryId',
        as: '_meds',
      },
    },
    {
      $project: {
        _id: 1,
        categoryId: 1,
        categoryName: 1,
        isActive: 1,
        displayOrder: 1,
        totalMedicines: { $size: '$_meds' },
        activeMedicines: {
          $size: {
            $filter: {
              input: '$_meds',
              as: 'med',
              cond: { $eq: ['$$med.isActive', true] },
            },
          },
        },
      },
    },
    {
      $addFields: {
        inactiveMedicines: { $subtract: ['$totalMedicines', '$activeMedicines'] },
      },
    },
    { $sort: { displayOrder: 1, categoryName: 1, _id: 1 } },
  ]);

  let activeCategories = 0;
  let inactiveCategories = 0;
  let categoriesWithActiveMedicines = 0;
  let categoriesWithoutMedicines = 0;

  for (const row of breakdown) {
    if (row.isActive) activeCategories += 1;
    else inactiveCategories += 1;
    if (row.activeMedicines > 0) categoriesWithActiveMedicines += 1;
    if (row.totalMedicines === 0) categoriesWithoutMedicines += 1;
  }

  return {
    totalCategories: breakdown.length,
    activeCategories,
    inactiveCategories,
    categoriesWithActiveMedicines,
    categoriesWithoutMedicines,
    categoryBreakdown: breakdown,
  };
}

/**
 * 8. Retrieve paginated administrative audit logs for a specific MedicineCategory. (Admin only)
 */
async function getMedicineCategoryAuditHistory(identifier, query = {}, actor) {
  await resolveCatalogueActor(actor, { allowedRoles: ['admin'] });

  const idFilter = buildCategoryFilterByIdentifier(identifier);
  const secIssue = findPayloadSecurityIssue(query);
  if (secIssue) throw httpError(secIssue, 400);

  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: ['page', 'limit', 'action', 'fromDate', 'toDate', 'sortOrder'],
    context: 'getMedicineCategoryAuditHistory query',
  });
  if (qAllowErr) throw httpError(qAllowErr, 400);

  const pageCheck = validatePaginationParams(query, { defaultLimit: 20 });
  if (!pageCheck.valid) throw httpError(pageCheck.message, 400);

  if (query.sortOrder !== undefined && (typeof query.sortOrder !== 'string' || !SORT_ORDERS.includes(query.sortOrder))) {
    throw httpError('sortOrder must be asc or desc.', 400);
  }
  if (query.action !== undefined && (typeof query.action !== 'string' || !AUDIT_ACTIONS.includes(query.action))) {
    throw httpError(`action must be one of: ${AUDIT_ACTIONS.join(', ')}.`, 400);
  }
  if (query.fromDate !== undefined && !parseStrictIsoDate(query.fromDate)) {
    throw httpError('fromDate must be a valid ISO 8601 date.', 400);
  }
  if (query.toDate !== undefined && !parseStrictIsoDate(query.toDate)) {
    throw httpError('toDate must be a valid ISO 8601 date.', 400);
  }
  if (query.fromDate !== undefined && query.toDate !== undefined && !isValidDateOrder(query.fromDate, query.toDate)) {
    throw httpError('toDate cannot precede fromDate.', 400);
  }

  const category = await MedicineCategory.findOne(idFilter).select('_id categoryId categoryName').lean();
  if (!category) {
    throw httpError('Medicine category not found.', 404);
  }

  const auditFilter = {
    entityType: 'MedicineCategory',
    entityId: category._id,
  };
  if (query.action) auditFilter.action = query.action;
  if (query.fromDate || query.toDate) {
    auditFilter.performedAt = {};
    if (query.fromDate) auditFilter.performedAt.$gte = parseStrictIsoDate(query.fromDate);
    if (query.toDate) auditFilter.performedAt.$lte = parseStrictIsoDate(query.toDate);
  }

  const dir = query.sortOrder === 'asc' ? 1 : -1;
  const [auditLogs, totalRecords] = await Promise.all([
    PrescriptionAuditLog.find(auditFilter)
      .select('_id entityType entityId action performedBy performedByRole performedAt changedFields previousValues newValues reason')
      .sort({ performedAt: dir, _id: dir })
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    PrescriptionAuditLog.countDocuments(auditFilter),
  ]);

  return {
    category: { _id: category._id, categoryId: category.categoryId, categoryName: category.categoryName },
    auditLogs,
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

module.exports = {
  createMedicineCategory,
  getMedicineCategories,
  getMedicineCategoryById,
  updateMedicineCategory,
  updateMedicineCategoryStatus,
  getActiveMedicineCategories,
  getMedicineCategoryStats,
  getMedicineCategoryAuditHistory,
};
