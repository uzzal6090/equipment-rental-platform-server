import { Router } from "express";
import { asyncHandler } from "../../middleware/errorHandler.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { verifyOwner } from "../../middleware/verifyOwner.js";
import { verifyAdmin } from "../../middleware/verifyAdmin.js";
import { success, error } from "../../utils/response.js";
import {
  getAllEquipment,
  getFeaturedEquipment,
  getEquipmentById,
  createEquipment,
  updateEquipment,
  deleteEquipment,
  updateEquipmentStatus,
} from "./equipment.controller.js";
import { getOwnerEquipment } from "./equipment.service.js";

const router = Router();

// Public routes
router.get("/featured", asyncHandler(getFeaturedEquipment));
router.get("/owner/me", verifyToken, verifyOwner, async (req, res) => {
  try {
    const ownerId = req.profile.profileId;
    const result = await getOwnerEquipment(ownerId, req.query);
    return success(res, result);
  } catch (err) {
    if (err.statusCode) return error(res, err.message, err.statusCode, err.code);
    return error(res, "Failed to fetch owner equipment", 500, "FETCH_FAILED");
  }
});
router.get("/:id", verifyToken, asyncHandler(getEquipmentById));
router.get("/", asyncHandler(getAllEquipment));

// Owner routes
router.post("/", verifyToken, verifyOwner, asyncHandler(createEquipment));
router.put("/:id", verifyToken, verifyOwner, asyncHandler(updateEquipment));

// Owner or Admin delete
router.delete("/:id", verifyToken, asyncHandler(deleteEquipment));

// Admin only - approve/reject
router.patch("/:id/status", verifyToken, verifyAdmin, asyncHandler(updateEquipmentStatus));

export default router;
