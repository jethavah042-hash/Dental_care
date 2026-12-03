const mongoose = require('mongoose');
const ServiceCategory = require('../models/ServiceCategory');
const DentalService = require('../models/DentalService');

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function resolveIdentifier(identifier) {
  return mongoose.Types.ObjectId.isValid(identifier)
    ? { _id: identifier }
    : { $or: [{ categoryId: identifier }, { slug: identifier }] };
}

async function createCategory(body, performedBy) {
  const existingName = await ServiceCategory.findOne({
    categoryName: body.categoryName,
  }).collation({ locale: 'en', strength: 2 });
  if (existingName) throw httpError('A service category with this name already exists.', 409);

  const category = await ServiceCategory.create({
    ...body,
    createdBy: performedBy,
    updatedBy: performedBy,
  });
  return category;
}

async function listCategories(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 10));
  const filter = {};
  if (query.isActive !== undefined) {
    filter.isActive = query.isActive === true || query.isActive === 'true';
  }
  if (query.search) {
    const safe = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { categoryId: { $regex: safe, $options: 'i' } },
      { categoryName: { $regex: safe, $options: 'i' } },
      { description: { $regex: safe, $options: 'i' } },
    ];
  }
  const sortField = ['categoryName', 'displayOrder', 'createdAt', 'categoryId'].includes(query.sortBy)
    ? query.sortBy
    : 'displayOrder';
  const sort = { [sortField]: query.sortOrder === 'desc' ? -1 : 1 };
  const [categories, total] = await Promise.all([
    ServiceCategory.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).lean(),
    ServiceCategory.countDocuments(filter),
  ]);
  return {
    categories,
    pagination: {
      currentPage: page,
      totalPages: Math.ceil(total / limit),
      totalCategories: total,
      limit,
    },
  };
}

async function getCategory(identifier) {
  const category = await ServiceCategory.findOne(resolveIdentifier(identifier)).lean();
  if (!category) throw httpError('Service category not found.', 404);
  return category;
}

async function updateCategory(identifier, updates, performedBy) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const category = await ServiceCategory.findOne(resolveIdentifier(identifier)).session(session);
    if (!category) throw httpError('Service category not found.', 404);

    if (updates.categoryName) {
      const duplicate = await ServiceCategory.findOne({
        _id: { $ne: category._id },
        categoryName: updates.categoryName,
      }).collation({ locale: 'en', strength: 2 }).session(session);
      if (duplicate) throw httpError('A service category with this name already exists.', 409);
    }

    const allowed = ['categoryName', 'description', 'imageUrl', 'displayOrder', 'isActive'];
    for (const key of allowed) {
      if (updates[key] !== undefined) category[key] = updates[key];
    }
    category.updatedBy = performedBy;
    await category.save({ session });
    await session.commitTransaction();
    return category;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}

async function updateCategoryStatus(identifier, isActive, performedBy) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const category = await ServiceCategory.findOne(resolveIdentifier(identifier)).session(session);
    if (!category) throw httpError('Service category not found.', 404);
    category.isActive = isActive;
    category.updatedBy = performedBy;
    await category.save({ session });
    await session.commitTransaction();
    return category;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}

async function deleteCategory(identifier) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const category = await ServiceCategory.findOne(resolveIdentifier(identifier)).session(session);
    if (!category) throw httpError('Service category not found.', 404);

    const linkedService = await DentalService.exists({ categoryId: category._id }).session(session);
    if (linkedService) {
      throw httpError('Category cannot be deleted while dental services are linked to it.', 409);
    }
    await ServiceCategory.deleteOne({ _id: category._id }, { session });
    await session.commitTransaction();
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
  return { deleted: true };
}

module.exports = {
  createCategory,
  listCategories,
  getCategory,
  updateCategory,
  updateCategoryStatus,
  deleteCategory,
};
