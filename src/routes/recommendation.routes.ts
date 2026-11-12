import express from "express";
import { protect } from "../middleware/auth.middleware";
import {
    trackEvent,
    getForYou,
    getSimilar,
    getTrending,
    getFrequentlyBought,
} from "../controllers/recommendation.controller";

const router = express.Router();

// Public routes
router.get("/similar/:productId", getSimilar);
router.get("/trending", getTrending);
router.get("/frequently-bought/:productId", getFrequentlyBought);

// Private routes
router.use(protect);
router.post("/track", trackEvent);
router.get("/for-you", getForYou);

export default router;
