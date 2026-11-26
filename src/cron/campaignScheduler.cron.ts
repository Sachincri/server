import schedule from "node-schedule";
import Campaign from "../models/Campaign.model";
import {
  resolveSegmentUsers,
  executeCampaignBroadcast,
} from "../controllers/campaign.controller";
import logger from "../utils/logger";

/**
 * Polls for due scheduled campaigns every minute and dispatches them automatically.
 */
export const runCampaignSchedulerJob = () => {
  schedule.scheduleJob("* * * * *", async () => {
    try {
      const now = new Date();
      const dueCampaigns = await Campaign.find({
        status: "scheduled",
        scheduledAt: { $lte: now },
      })
        .select("_id")
        .lean();

      for (const item of dueCampaigns) {
        // Atomically claim campaign to avoid duplicate sends across processes
        const campaign = await Campaign.findOneAndUpdate(
          { _id: item._id, status: "scheduled" },
          { $set: { status: "sending" } },
          { new: true }
        );

        if (!campaign) continue;

        try {
          const users = await resolveSegmentUsers(campaign.audienceType);
          const stats = await executeCampaignBroadcast(campaign, users);
          logger.info(
            `[CampaignScheduler] Dispatched scheduled campaign ${campaign._id} to ${stats.sentCount}/${stats.totalRecipients} users.`
          );
        } catch (err: any) {
          logger.error(
            `[CampaignScheduler] Failed campaign ${campaign._id}: ${err.message}`
          );
          await Campaign.updateOne(
            { _id: campaign._id },
            { $set: { status: "failed" } }
          );
        }
      }
    } catch (err: any) {
      logger.error(`[CampaignScheduler] Tick error: ${err.message}`);
    }
  });
};
