import express from "express";
import {
  askAnalyst,
  getProactiveAlerts,
} from "../controllers/aiAnalyst.controller";
import { protect, restrictTo } from "../middleware/auth.middleware";
import { aiLimiter } from "../middleware/rateLimiter.middleware";

const router = express.Router();

// Apply auth protection & admin restriction to all AI Analyst routes
router.use(protect, restrictTo("admin"));

// Primary Agent Question Endpoint
router.post("/ask", aiLimiter, askAnalyst);

// Proactive Diagnostics & Alerts
router.get("/proactive-alerts", getProactiveAlerts);

export default router;
