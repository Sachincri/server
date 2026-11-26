import express from "express";
import {
  generateCampaignDetails,
  broadcastGeneratedCampaign,
  getSegmentCounts,
  sendTestCampaign,
  getCampaignHistory,
  deleteCampaign,
  trackCampaignOpen,
  trackCampaignClick,
} from "../controllers/campaign.controller";
import { protect, restrictTo } from "../middleware/auth.middleware";

const router = express.Router();

// Public email/link engagement tracking
router.get("/track/open/:id", trackCampaignOpen);
router.get("/track/click/:id", trackCampaignClick);

// Only Admins can access campaign management & generation tools
router.use(protect, restrictTo("admin"));

router.get("/", getCampaignHistory);
router.get("/segments/counts", getSegmentCounts);
router.post("/generate", generateCampaignDetails);
router.post("/test-send", sendTestCampaign);
router.post("/broadcast", broadcastGeneratedCampaign);
router.delete("/:id", deleteCampaign);

export default router;
