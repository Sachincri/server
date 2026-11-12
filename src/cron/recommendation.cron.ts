import cron from "node-cron";
import RecommendationService from "../services/recommendation.service";
import logger from "../utils/logger";

const recommendationService = new RecommendationService();

export const runRecommendationCronJobs = () => {
    // 1. Build Collaborative Filtering Model (Every 6 hours)
    cron.schedule("0 */6 * * *", async () => {
        logger.info("CRON: Starting collaborative filtering model build...");
        const result = await recommendationService.buildCollaborativeModel();
        logger.info(`CRON: Collab model complete. Updated ${result.usersProcessed} users.`);
    });

    // 2. Generate Product Embeddings (Daily at 2:00 AM)
    cron.schedule("0 2 * * *", async () => {
        logger.info("CRON: Starting product embedding generation...");
        const result = await recommendationService.generateProductEmbeddings();
        logger.info(`CRON: Embedding complete. Created: ${result.created}, Skipped: ${result.skipped}, Errors: ${result.errors}`);
    });

    logger.info("Recommendation cron jobs scheduled.");
};
