import cron from "node-cron";
import RAGService from "../services/rag.service";
import logger from "../utils/logger";

const ragService = new RAGService();

export const runRAGCronJobs = () => {
    // 1. Auto-sync Knowledge Base from Products and Policies (Daily at 3:00 AM)
    // Run after product embeddings to balance API load
    cron.schedule("0 3 * * *", async () => {
        logger.info("CRON: Starting RAG knowledge base sync...");
        
        await ragService.syncPolicies();
        const result = await ragService.syncProductKnowledge();
        
        logger.info(`CRON: RAG sync complete. Synced: ${result.synced}, Skipped: ${result.skipped}`);
    });

    logger.info("RAG cron jobs scheduled.");
};
