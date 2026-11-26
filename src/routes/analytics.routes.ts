import express from "express";
import { getRealtimeTraffic, getAnalyticsOverview } from "../controllers/analytics.controller";
import { protect, restrictTo } from "../middleware/auth.middleware";

const router = express.Router();
router.use(protect);
router.get("/realtime", restrictTo("admin"), getRealtimeTraffic);
router.get("/overview", restrictTo("admin"), getAnalyticsOverview);

export default router;
