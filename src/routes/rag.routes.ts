import express from "express";
import { optionalProtect, protect, restrictTo } from "../middleware/auth.middleware";
import { ragLimiter } from "../middleware/rateLimiter.middleware";
import {
    chat,
    getSession,
    submitFeedback,
    ingestDocument,
    syncKnowledgeBase,
    getStats,
} from "../controllers/rag.controller";

const router = express.Router();

// Public/User Chat Endpoints (optional authentication)
router.post("/chat", ragLimiter, optionalProtect, chat);
router.get("/sessions/:sessionId", optionalProtect, getSession);
router.post("/sessions/:sessionId/feedback", submitFeedback);

// Admin Endpoints
router.use(protect);
router.use(restrictTo("admin"));

router.get("/stats", getStats);
router.get("/admin/stats", getStats);

router.post("/ingest", ingestDocument);
router.post("/admin/ingest", ingestDocument);

router.post("/sync", syncKnowledgeBase);
router.post("/admin/sync", syncKnowledgeBase);

export default router;
