import { Router } from "express";
import { protect, optionalProtect, restrictTo } from "../middleware/auth.middleware";
import {
  recordConsent,
  getMyPrivacyData,
  updateMarketingConsent,
  exportMyData,
  submitDataRequest,
  getAdminPrivacyOverview,
  updateAdminDataRequest,
} from "../controllers/privacy.controller";

const router = Router();

// Public / Hybrid consent logging (supports cookies, newsletter, checkout, signup)
router.post("/consent", optionalProtect, recordConsent);

// Customer self-service DPDP endpoints
router.get("/me", protect, getMyPrivacyData);
router.patch("/marketing", protect, updateMarketingConsent);
router.get("/export", protect, exportMyData);
router.post("/requests", protect, submitDataRequest);

// Admin DPDP compliance endpoints
router.get("/admin/overview", protect, restrictTo("admin"), getAdminPrivacyOverview);
router.patch("/admin/requests/:id", protect, restrictTo("admin"), updateAdminDataRequest);

export default router;
