import { ObjectId } from "mongodb";
import { getDB } from "../../config/db.js";
import { COLLECTIONS } from "../../config/indexes.js";
import { success, error } from "../../utils/response.js";
import { AppError } from "../../middleware/errorHandler.js";
import { validateEquipmentInput } from "./equipment.service.js";

// GET /api/equipment - public, paginated, search, filter, sort
export async function getAllEquipment(req, res) {
  const db = getDB();

  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 9));
  const skip = (page - 1) * limit;

  const { search, category, rentalType, minPrice, maxPrice, availability, sort } = req.query;

  // Build filter — only show approved equipment publicly
  const filter = { status: "approved" };

  if (search) {
    filter.$or = [
      { name: { $regex: search, $options: "i" } },
      { location: { $regex: search, $options: "i" } },
    ];
  }
  if (category) filter.category = category;
  if (rentalType) filter.rentalType = rentalType;
  if (minPrice || maxPrice) {
    filter.rentalPrice = {};
    if (minPrice) filter.rentalPrice.$gte = parseFloat(minPrice);
    if (maxPrice) filter.rentalPrice.$lte = parseFloat(maxPrice);
  }
  if (availability === "available") {
    filter.totalQuantity = { $gt: 0 };
  } else if (availability === "unavailable") {
    filter.totalQuantity = 0;
  }

  // Sorting
  let sortOption = { createdAt: -1 };
  if (sort === "price_asc") sortOption = { rentalPrice: 1 };
  else if (sort === "price_desc") sortOption = { rentalPrice: -1 };
  else if (sort === "newest") sortOption = { createdAt: -1 };

  const [items, total] = await Promise.all([
    db.collection(COLLECTIONS.EQUIPMENT).find(filter).sort(sortOption).skip(skip).limit(limit).toArray(),
    db.collection(COLLECTIONS.EQUIPMENT).countDocuments(filter),
  ]);

  return success(res, {
    equipment: items.map((item) => ({
      id: item._id.toString(),
      name: item.name,
      category: item.category,
      rentalPrice: item.rentalPrice,
      rentalType: item.rentalType,
      location: item.location,
      availableQuantity: item.totalQuantity || 0,
      image: item.image || null,
      status: item.status,
      featured: item.featured === true,
      createdAt: item.createdAt,
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      hasNext: page < Math.ceil(total / limit),
      hasPrev: page > 1,
    },
  });
}

// GET /api/equipment/featured - 6 approved equipment items
export async function getFeaturedEquipment(req, res) {
  const db = getDB();
  const items = await db
    .collection(COLLECTIONS.EQUIPMENT)
    .aggregate([
      { $match: { status: "approved" } },
      { $sort: { featured: -1, createdAt: -1 } },
      { $limit: 6 },
    ])
    .toArray();
  return success(res, {
    equipment: items.map((item) => ({
      id: item._id.toString(),
      name: item.name,
      category: item.category,
      rentalPrice: item.rentalPrice,
      rentalType: item.rentalType,
      location: item.location,
      availableQuantity: item.totalQuantity || 0,
      image: item.image || null,
      status: item.status,
      featured: item.featured === true,
      createdAt: item.createdAt,
    })),
  });
}

// GET /api/equipment/:id - authenticated, role-based access control
export async function getEquipmentById(req, res) {
  const db = getDB();
  let id;
  try {
    id = new ObjectId(req.params.id);
  } catch {
    return error(res, "Invalid equipment ID", 400, "INVALID_ID");
  }

  const equipment = await db.collection(COLLECTIONS.EQUIPMENT).findOne({ _id: id });
  if (!equipment) return error(res, "Equipment not found", 404, "NOT_FOUND");

  const role = req.profile?.role;
  const isAdmin = role === "admin";
  const isOwner = role === "owner" && String(equipment.ownerId) === String(req.profile?.profileId);

  // Admins can view any equipment. Owners can view only their own equipment (any status).
  // Customers can view only approved equipment. Any other requester is denied.
  if (isAdmin) {
    // allow
  } else if (isOwner) {
    // allow (ownership already verified above)
  } else if (role === "customer") {
    if (equipment.status !== "approved") {
      return error(res, "Equipment not found", 404, "NOT_FOUND");
    }
  } else {
    return error(res, "Equipment not found", 404, "NOT_FOUND");
  }

  // Get owner profile
  let owner = null;
  if (equipment.ownerId) {
    owner = await db.collection(COLLECTIONS.PROFILES).findOne(
      { _id: equipment.ownerId },
      { projection: { name: 1, profileImage: 1, email: 1 } }
    );
  }

  // Check favourite status for authenticated customers using Better Auth sub
  let isFavorited = false;
  if (req.user) {
    try {
      const favorite = await db.collection(COLLECTIONS.FAVORITES).findOne({
        userId: req.user.id,
        equipmentId: equipment._id,
      });
      isFavorited = !!favorite;
    } catch {
      isFavorited = false;
    }
  }

  return success(res, { equipment: { ...equipment, id: equipment._id.toString(), isFavorited }, owner });
}

// POST /api/equipment - owner only
export async function createEquipment(req, res) {
  const db = getDB();
  const data = req.body;

  const validationErrors = validateEquipmentInput(data, false);
  if (validationErrors.length > 0) {
    return error(res, "Invalid input", 400, "VALIDATION_ERROR", validationErrors);
  }

  if (data.status !== undefined && data.status !== "pending") {
    return error(res, "status must be pending on creation", 400, "VALIDATION_ERROR", [{ field: "status", message: "status must be pending on creation" }]);
  }
  if (data.ownerId !== undefined) {
    return error(res, "ownerId cannot be set during creation", 400, "VALIDATION_ERROR", [{ field: "ownerId", message: "ownerId is assigned by the server" }]);
  }

  const now = new Date();
  const doc = {
    ownerId: req.profile.profileId,
    name: data.name.trim(),
    description: data.description.trim(),
    category: data.category,
    location: data.location.trim(),
    rentalPrice: Number(data.rentalPrice),
    rentalType: data.rentalType,
    totalQuantity: Number(data.totalQuantity),
    condition: data.condition,
    brand: data.brand?.trim() || null,
    model: data.model?.trim() || null,
    image: data.image?.trim() || null,
    rentalTerms: data.rentalTerms?.trim() || null,
    status: "pending",
    featured: false,
    inventoryVersion: 0,
    createdAt: now,
    updatedAt: now,
  };

  const result = await db.collection(COLLECTIONS.EQUIPMENT).insertOne(doc);
  return success(res, { equipment: { ...doc, _id: result.insertedId } }, 201);
}

// PUT /api/equipment/:id - owner only
export async function updateEquipment(req, res) {
  const db = getDB();
  let id;
  try {
    id = new ObjectId(req.params.id);
  } catch {
    return error(res, "Invalid equipment ID", 400, "INVALID_ID");
  }

  const equipment = await db.collection(COLLECTIONS.EQUIPMENT).findOne({ _id: id });
  if (!equipment) return error(res, "Equipment not found", 404, "NOT_FOUND");
  if (String(equipment.ownerId) !== String(req.profile.profileId)) {
    return error(res, "Forbidden", 403, "FORBIDDEN");
  }

  const data = req.body;
  if (data.status !== undefined) {
    return error(res, "status cannot be changed through this endpoint", 400, "VALIDATION_ERROR", [{ field: "status", message: "status cannot be updated by the owner" }]);
  }
  if (data.ownerId !== undefined) {
    return error(res, "ownerId cannot be changed", 400, "VALIDATION_ERROR", [{ field: "ownerId", message: "ownerId cannot be updated" }]);
  }

  const validationErrors = validateEquipmentInput(data, true);
  if (validationErrors.length > 0) {
    return error(res, "Invalid input", 400, "VALIDATION_ERROR", validationErrors);
  }

  const allowed = ["name", "description", "category", "location", "rentalPrice", "rentalType",
    "totalQuantity", "condition", "brand", "model", "image", "rentalTerms"];
  const updates = { updatedAt: new Date() };
  for (const key of allowed) {
    if (data[key] !== undefined) updates[key] = data[key];
  }

  await db.collection(COLLECTIONS.EQUIPMENT).updateOne({ _id: id }, { $set: updates });
  const updated = await db.collection(COLLECTIONS.EQUIPMENT).findOne({ _id: id });
  return success(res, { equipment: updated });
}

// DELETE /api/equipment/:id - owner or admin
export async function deleteEquipment(req, res) {
  const db = getDB();
  let id;
  try {
    id = new ObjectId(req.params.id);
  } catch {
    return error(res, "Invalid equipment ID", 400, "INVALID_ID");
  }

  const equipment = await db.collection(COLLECTIONS.EQUIPMENT).findOne({ _id: id });
  if (!equipment) return error(res, "Equipment not found", 404, "NOT_FOUND");

  const role = req.profile?.role;
  if (role !== "admin" && String(equipment.ownerId) !== String(req.profile?.profileId)) {
    return error(res, "Forbidden", 403, "FORBIDDEN");
  }

  await db.collection(COLLECTIONS.EQUIPMENT).deleteOne({ _id: id });
  return success(res, { message: "Equipment deleted successfully" });
}

// PATCH /api/equipment/:id/status - admin only
export async function updateEquipmentStatus(req, res) {
  const db = getDB();
  let id;
  try {
    id = new ObjectId(req.params.id);
  } catch {
    return error(res, "Invalid equipment ID", 400, "INVALID_ID");
  }

  const { status } = req.body;
  if (!["approved", "rejected", "pending"].includes(status)) {
    return error(res, "Invalid status value", 400, "INVALID_STATUS");
  }

  const result = await db.collection(COLLECTIONS.EQUIPMENT).updateOne(
    { _id: id },
    { $set: { status, updatedAt: new Date() } }
  );
  if (result.matchedCount === 0) return error(res, "Equipment not found", 404, "NOT_FOUND");

  const updated = await db.collection(COLLECTIONS.EQUIPMENT).findOne({ _id: id });
  return success(res, { equipment: updated });
}
