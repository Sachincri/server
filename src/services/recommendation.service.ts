import mongoose from "mongoose";
import UserInteraction, { EVENT_WEIGHTS, IUserInteraction } from "../models/UserInteraction.model";
import ProductEmbedding from "../models/ProductEmbedding.model";
import UserRecommendation from "../models/UserRecommendation.model";
import Product from "../models/Product.model";
import EmbeddingService from "./embedding.service";
import VectorDBService from "./vectordb.service";
import { findTopKSimilar } from "../utils/cosine-similarity";
import logger from "../utils/logger";

/**
 * Hybrid Product Recommendation Engine.
 *
 * Combines three strategies:
 * 1. Collaborative Filtering — "Users who bought X also bought Y"
 * 2. Content-Based — Product embedding similarity (Gemini text-embedding-004)
 * 3. Trending — Most purchased products in recent window
 *
 * Scoring formula adapts to user engagement level:
 *   New user (< 5 interactions):   α=0.0, β=0.7, γ=0.3
 *   Active user (5-20):            α=0.4, β=0.4, γ=0.2
 *   Power user (20+):              α=0.6, β=0.3, γ=0.1
 */
class RecommendationService {
    private embeddingService: EmbeddingService;
    private vectorDB: VectorDBService;

    constructor() {
        this.embeddingService = EmbeddingService.getInstance();
        this.vectorDB = VectorDBService.getInstance();
    }

    // ─── EVENT TRACKING ─────────────────────────────────────────

    /**
     * Track a user interaction event.
     * Called from tracking middleware or controllers.
     */
    async trackEvent(
        userId: string,
        productId: string,
        eventType: IUserInteraction["eventType"],
        sessionId: string,
        metadata: IUserInteraction["metadata"] = {}
    ): Promise<void> {
        try {
            await UserInteraction.create({
                user: new mongoose.Types.ObjectId(userId),
                product: new mongoose.Types.ObjectId(productId),
                eventType,
                eventWeight: EVENT_WEIGHTS[eventType],
                sessionId,
                metadata,
            });
        } catch (error: any) {
            // Non-blocking: don't fail the request if tracking fails
            logger.error(`Tracking event failed: ${error.message}`);
        }
    }

    // ─── PRODUCT EMBEDDING GENERATION (Cron) ─────────────────────

    /**
     * Generate/update embeddings for all active products.
     * Only re-embeds products whose text content has changed.
     * Designed to be called by a daily cron job.
     */
    async generateProductEmbeddings(): Promise<{ created: number; skipped: number; errors: number }> {
        const stats = { created: 0, skipped: 0, errors: 0 };

        try {
            const products = await Product.find({ isActive: true })
                .populate("category", "name")
                .populate("brand", "name")
                .lean();

            logger.info(`Embedding cron: Processing ${products.length} active products`);

            // Fetch existing embeddings for hash comparison
            const existingEmbeddings = await ProductEmbedding.find({}).lean();
            const hashMap = new Map(
                existingEmbeddings.map((e) => [e.product.toString(), e.textHash])
            );

            // Filter products that need re-embedding
            const toEmbed: { product: any; text: string; hash: string }[] = [];

            for (const product of products) {
                const text = EmbeddingService.buildProductText(product as any);
                const hash = EmbeddingService.hashText(text);

                if (hashMap.get(product._id.toString()) === hash) {
                    stats.skipped++;
                    continue;
                }

                toEmbed.push({ product, text, hash });
            }

            if (toEmbed.length === 0) {
                logger.info("Embedding cron: All products up-to-date, nothing to embed");
                return stats;
            }

            logger.info(`Embedding cron: Generating embeddings for ${toEmbed.length} products`);

            // Batch embed
            const texts = toEmbed.map((item) => item.text);
            const embeddings = await this.embeddingService.embedBatch(texts);

            // Upsert to MongoDB and Vector DB
            const vectorBatch: { id: string; values: number[]; metadata: any }[] = [];

            for (let i = 0; i < toEmbed.length; i++) {
                const { product, hash } = toEmbed[i];
                const embedding = embeddings[i];

                if (!embedding || embedding.every((v) => v === 0)) {
                    stats.errors++;
                    continue;
                }

                try {
                    // Upsert to MongoDB
                    await ProductEmbedding.findOneAndUpdate(
                        { product: product._id },
                        {
                            product: product._id,
                            embedding,
                            textHash: hash,
                            version: 1,
                        },
                        { upsert: true, new: true }
                    );

                    // Prepare for Vector DB upsert
                    vectorBatch.push({
                        id: product._id.toString(),
                        values: embedding,
                        metadata: {
                            sourceType: "product",
                            sourceId: product._id.toString(),
                            title: product.name,
                            category: (product as any).category?.name || "",
                            price: product.sellingPrice,
                        },
                    });

                    stats.created++;
                } catch (error: any) {
                    logger.error(`Failed to save embedding for product ${product._id}: ${error.message}`);
                    stats.errors++;
                }
            }

            // Batch upsert to Pinecone
            if (vectorBatch.length > 0 && this.vectorDB.isAvailable()) {
                await this.vectorDB.upsert("products", vectorBatch);
            }

            logger.info(
                `Embedding cron complete: ${stats.created} created, ${stats.skipped} skipped, ${stats.errors} errors`
            );
        } catch (error: any) {
            logger.error(`Embedding cron failed: ${error.message}`);
        }

        return stats;
    }

    // ─── CONTENT-BASED RECOMMENDATIONS ──────────────────────────

    /**
     * Find products similar to a given product using embedding cosine similarity.
     * Uses Pinecone if available, falls back to in-memory MongoDB comparison.
     */
    async getSimilarProducts(
        productId: string,
        limit: number = 8,
        excludeProductIds: string[] = []
    ): Promise<{ productId: string; score: number; reason: string }[]> {
        try {
            // Try Pinecone first (fast, scalable)
            if (this.vectorDB.isAvailable()) {
                const productEmb = await ProductEmbedding.findOne({
                    product: new mongoose.Types.ObjectId(productId),
                }).lean();

                if (productEmb) {
                    const excludeSet = new Set([productId, ...excludeProductIds]);
                    const matches = await this.vectorDB.query("products", productEmb.embedding, limit + 10);

                    return matches
                        .filter((m) => !excludeSet.has(m.id))
                        .slice(0, limit)
                        .map((m) => ({
                            productId: m.id,
                            score: m.score,
                            reason: `Similar to what you're viewing (${Math.round(m.score * 100)}% match)`,
                        }));
                }
            }

            // Fallback: In-memory cosine similarity via MongoDB
            return this.getSimilarProductsFallback(productId, limit, excludeProductIds);
        } catch (error: any) {
            logger.error(`getSimilarProducts error: ${error.message}`);
            return [];
        }
    }

    /**
     * Fallback: in-memory cosine similarity when Pinecone is not available.
     */
    private async getSimilarProductsFallback(
        productId: string,
        limit: number,
        excludeProductIds: string[]
    ): Promise<{ productId: string; score: number; reason: string }[]> {
        const targetEmb = await ProductEmbedding.findOne({
            product: new mongoose.Types.ObjectId(productId),
        }).lean();

        if (!targetEmb) return [];

        const allEmbeddings = await ProductEmbedding.find({
            product: { $nin: [productId, ...excludeProductIds].map((id) => new mongoose.Types.ObjectId(id)) },
        }).lean();

        const candidates = allEmbeddings.map((e) => ({
            id: e.product.toString(),
            vector: e.embedding,
        }));

        const topK = findTopKSimilar(targetEmb.embedding, candidates, limit);

        return topK.map((match) => ({
            productId: match.id,
            score: match.score,
            reason: `Similar product (${Math.round(match.score * 100)}% match)`,
        }));
    }

    // ─── COLLABORATIVE FILTERING ────────────────────────────────

    /**
     * Build the collaborative filtering model.
     * Aggregates user interactions into a user-item weighted matrix,
     * then computes user-user similarity to generate recommendations.
     *
     * Designed to be called by a cron job every 6 hours.
     */
    async buildCollaborativeModel(): Promise<{ usersProcessed: number }> {
        let usersProcessed = 0;

        try {
            // Step 1: Build user-item interaction matrix
            // Aggregate: for each (user, product) pair, sum the event weights
            const userItemMatrix = await UserInteraction.aggregate([
                {
                    $match: {
                        createdAt: { $gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) }, // Last 90 days
                    },
                },
                {
                    $group: {
                        _id: { user: "$user", product: "$product" },
                        totalWeight: { $sum: "$eventWeight" },
                        interactionCount: { $sum: 1 },
                    },
                },
                {
                    $group: {
                        _id: "$_id.user",
                        items: {
                            $push: {
                                product: "$_id.product",
                                weight: "$totalWeight",
                            },
                        },
                        totalInteractions: { $sum: "$interactionCount" },
                    },
                },
                {
                    // Only consider users with at least 3 interactions
                    $match: { totalInteractions: { $gte: 3 } },
                },
            ]);

            if (userItemMatrix.length < 2) {
                logger.info("Collab model: Not enough users for collaborative filtering");
                return { usersProcessed: 0 };
            }

            logger.info(`Collab model: Building from ${userItemMatrix.length} active users`);

            // Step 2: Compute user-user similarity and generate recommendations
            // Build a map of product sets per user for fast lookup
            const userProfiles = new Map<string, Map<string, number>>();
            for (const user of userItemMatrix) {
                const productMap = new Map<string, number>();
                for (const item of user.items) {
                    productMap.set(item.product.toString(), item.weight);
                }
                userProfiles.set(user._id.toString(), productMap);
            }

            // For each user, find similar users and recommend their products
            for (const [targetUserId, targetProducts] of userProfiles) {
                const similarities: { userId: string; similarity: number }[] = [];

                // Compute cosine similarity with all other users
                for (const [otherUserId, otherProducts] of userProfiles) {
                    if (targetUserId === otherUserId) continue;

                    const sim = this.computeUserSimilarity(targetProducts, otherProducts);
                    if (sim > 0.1) {
                        // Threshold: ignore very dissimilar users
                        similarities.push({ userId: otherUserId, similarity: sim });
                    }
                }

                // Sort by similarity (descending) and take top-K similar users
                similarities.sort((a, b) => b.similarity - a.similarity);
                const topSimilarUsers = similarities.slice(0, 20);

                // Collect product recommendations from similar users
                const productScores = new Map<string, { score: number; contributors: number }>();

                for (const similarUser of topSimilarUsers) {
                    const theirProducts = userProfiles.get(similarUser.userId)!;
                    for (const [productId, weight] of theirProducts) {
                        // Only recommend products the target user hasn't interacted with
                        if (targetProducts.has(productId)) continue;

                        const existing = productScores.get(productId) || { score: 0, contributors: 0 };
                        existing.score += similarUser.similarity * weight;
                        existing.contributors++;
                        productScores.set(productId, existing);
                    }
                }

                // Sort and take top-50 recommendations
                const recommendations = Array.from(productScores.entries())
                    .map(([productId, data]) => ({
                        product: new mongoose.Types.ObjectId(productId),
                        score: Math.min(data.score / 25, 1), // Normalize to 0-1
                        strategy: "collaborative" as const,
                        reason: `Popular among users with similar taste (${data.contributors} similar buyers)`,
                    }))
                    .sort((a, b) => b.score - a.score)
                    .slice(0, 50);

                if (recommendations.length > 0) {
                    await UserRecommendation.findOneAndUpdate(
                        { user: new mongoose.Types.ObjectId(targetUserId) },
                        {
                            user: new mongoose.Types.ObjectId(targetUserId),
                            recommendations,
                            expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000), // 6-hour TTL
                        },
                        { upsert: true, new: true }
                    );
                    usersProcessed++;
                }
            }

            logger.info(`Collab model complete: ${usersProcessed} users updated`);
        } catch (error: any) {
            logger.error(`Collab model build failed: ${error.message}`);
        }

        return { usersProcessed };
    }

    /**
     * Compute cosine similarity between two user profiles.
     * Profiles are maps of productId → interaction weight.
     */
    private computeUserSimilarity(
        userA: Map<string, number>,
        userB: Map<string, number>
    ): number {
        // Get the union of all product IDs
        const allProducts = new Set([...userA.keys(), ...userB.keys()]);

        let dotProduct = 0;
        let normA = 0;
        let normB = 0;

        for (const productId of allProducts) {
            const weightA = userA.get(productId) || 0;
            const weightB = userB.get(productId) || 0;

            dotProduct += weightA * weightB;
            normA += weightA * weightA;
            normB += weightB * weightB;
        }

        const denominator = Math.sqrt(normA) * Math.sqrt(normB);
        if (denominator === 0) return 0;

        return dotProduct / denominator;
    }

    // ─── TRENDING PRODUCTS ──────────────────────────────────────

    /**
     * Get trending products based on recent purchase volume.
     */
    async getTrendingProducts(limit: number = 12): Promise<{ productId: string; score: number; reason: string }[]> {
        try {
            const trending = await UserInteraction.aggregate([
                {
                    $match: {
                        eventType: { $in: ["purchase", "cart_add", "wishlist"] },
                        createdAt: { $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) }, // Last 7 days
                    },
                },
                {
                    $group: {
                        _id: "$product",
                        totalWeight: { $sum: "$eventWeight" },
                        purchaseCount: {
                            $sum: { $cond: [{ $eq: ["$eventType", "purchase"] }, 1, 0] },
                        },
                        uniqueUsers: { $addToSet: "$user" },
                    },
                },
                { $addFields: { uniqueUserCount: { $size: "$uniqueUsers" } } },
                { $sort: { totalWeight: -1 } },
                { $limit: limit * 2 },
            ]);

            // Verify products are still active and in stock
            const productIds = trending.map((t) => t._id);
            const activeProducts = await Product.find({
                _id: { $in: productIds },
                isActive: true,
                stock: { $gt: 0 },
            })
                .select("_id")
                .lean();

            const activeSet = new Set(activeProducts.map((p) => p._id.toString()));
            const maxWeight = trending.length > 0 ? trending[0].totalWeight : 1;

            return trending
                .filter((t) => activeSet.has(t._id.toString()))
                .slice(0, limit)
                .map((t) => ({
                    productId: t._id.toString(),
                    score: t.totalWeight / maxWeight,
                    reason: `Trending: ${t.purchaseCount} purchases by ${t.uniqueUserCount} users this week`,
                }));
        } catch (error: any) {
            logger.error(`getTrendingProducts error: ${error.message}`);
            return [];
        }
    }

    // ─── HYBRID RECOMMENDATIONS (API) ───────────────────────────

    /**
     * Get personalized recommendations for a user.
     * Combines collaborative, content-based, and trending strategies.
     */
    async getRecommendations(
        userId: string,
        context?: { currentProductId?: string; limit?: number }
    ): Promise<{ productId: string; score: number; strategy: string; reason: string }[]> {
        const limit = context?.limit || 12;

        try {
            // Step 1: Determine user engagement level
            const interactionCount = await UserInteraction.countDocuments({
                user: new mongoose.Types.ObjectId(userId),
            });

            // Dynamic weight assignment based on engagement
            let alpha: number, beta: number, gamma: number;
            if (interactionCount < 5) {
                // New user: rely on content + trending
                alpha = 0.0;
                beta = 0.7;
                gamma = 0.3;
            } else if (interactionCount < 20) {
                // Active user: balanced approach
                alpha = 0.4;
                beta = 0.4;
                gamma = 0.2;
            } else {
                // Power user: prioritize collaborative
                alpha = 0.6;
                beta = 0.3;
                gamma = 0.1;
            }

            // Step 2: Gather recommendations from each strategy
            const [collabRecs, contentRecs, trendingRecs] = await Promise.all([
                this.getCollaborativeRecs(userId, limit),
                this.getContentBasedRecs(userId, context?.currentProductId, limit),
                this.getTrendingProducts(limit),
            ]);

            // Step 3: Merge with weighted scores
            const scoreMap = new Map<string, { score: number; strategy: string; reason: string }>();

            for (const rec of collabRecs) {
                const existing = scoreMap.get(rec.productId);
                const newScore = alpha * rec.score;
                if (!existing || newScore > existing.score) {
                    scoreMap.set(rec.productId, {
                        score: newScore,
                        strategy: "collaborative",
                        reason: rec.reason,
                    });
                }
            }

            for (const rec of contentRecs) {
                const existing = scoreMap.get(rec.productId);
                const newScore = beta * rec.score + (existing?.score || 0);
                scoreMap.set(rec.productId, {
                    score: newScore,
                    strategy: existing?.strategy === "collaborative" ? "hybrid" : "content",
                    reason: existing ? `${existing.reason} + ${rec.reason}` : rec.reason,
                });
            }

            for (const rec of trendingRecs) {
                const existing = scoreMap.get(rec.productId);
                const newScore = gamma * rec.score + (existing?.score || 0);
                scoreMap.set(rec.productId, {
                    score: newScore,
                    strategy: existing ? "hybrid" : "trending",
                    reason: existing ? existing.reason : rec.reason,
                });
            }

            // Step 4: Sort and return top-N
            const results = Array.from(scoreMap.entries())
                .map(([productId, data]) => ({ productId, ...data }))
                .sort((a, b) => b.score - a.score)
                .slice(0, limit);

            return results;
        } catch (error: any) {
            logger.error(`getRecommendations error: ${error.message}`);
            // Fallback to trending only
            const fallbackTrending = await this.getTrendingProducts(limit);
            return fallbackTrending.map(t => ({ ...t, strategy: "trending" }));
        }
    }

    /**
     * Fetch cached collaborative filtering recommendations.
     */
    private async getCollaborativeRecs(
        userId: string,
        limit: number
    ): Promise<{ productId: string; score: number; reason: string }[]> {
        try {
            const cached = await UserRecommendation.findOne({
                user: new mongoose.Types.ObjectId(userId),
            }).lean();

            if (!cached || !cached.recommendations?.length) return [];

            return cached.recommendations.slice(0, limit).map((r) => ({
                productId: r.product.toString(),
                score: r.score,
                reason: r.reason,
            }));
        } catch {
            return [];
        }
    }

    /**
     * Content-based recs: find products similar to user's recently viewed/purchased.
     */
    private async getContentBasedRecs(
        userId: string,
        currentProductId?: string,
        limit: number = 12
    ): Promise<{ productId: string; score: number; reason: string }[]> {
        try {
            // Get user's recently interacted products (views + purchases)
            const recentInteractions = await UserInteraction.find({
                user: new mongoose.Types.ObjectId(userId),
                eventType: { $in: ["view", "purchase", "wishlist", "cart_add"] },
            })
                .sort({ createdAt: -1 })
                .limit(10)
                .select("product")
                .lean();

            const seedProductIds = recentInteractions.map((i) => i.product.toString());
            if (currentProductId) seedProductIds.unshift(currentProductId);

            if (seedProductIds.length === 0) return [];

            // Get similar products for the most recent seed
            const primarySeed = seedProductIds[0];
            return this.getSimilarProducts(primarySeed, limit, seedProductIds);
        } catch {
            return [];
        }
    }

    // ─── FREQUENTLY BOUGHT TOGETHER ─────────────────────────────

    /**
     * Find products frequently purchased together with a given product.
     * Uses co-purchase analysis from order data.
     */
    async getFrequentlyBoughtTogether(
        productId: string,
        limit: number = 4
    ): Promise<{ productId: string; score: number; reason: string }[]> {
        try {
            // Find users who purchased this product
            const purchaseUsers = await UserInteraction.find({
                product: new mongoose.Types.ObjectId(productId),
                eventType: "purchase",
            })
                .select("user")
                .lean();

            const userIds = purchaseUsers.map((p) => p.user);

            if (userIds.length === 0) return [];

            // Find what else those users purchased
            const coPurchases = await UserInteraction.aggregate([
                {
                    $match: {
                        user: { $in: userIds },
                        eventType: "purchase",
                        product: { $ne: new mongoose.Types.ObjectId(productId) },
                    },
                },
                {
                    $group: {
                        _id: "$product",
                        count: { $sum: 1 },
                        uniqueBuyers: { $addToSet: "$user" },
                    },
                },
                { $addFields: { buyerCount: { $size: "$uniqueBuyers" } } },
                { $sort: { buyerCount: -1 } },
                { $limit: limit * 2 },
            ]);

            // Filter to active, in-stock products
            const candidateIds = coPurchases.map((c) => c._id);
            const activeProducts = await Product.find({
                _id: { $in: candidateIds },
                isActive: true,
                stock: { $gt: 0 },
            })
                .select("_id")
                .lean();

            const activeSet = new Set(activeProducts.map((p) => p._id.toString()));
            const maxCount = coPurchases.length > 0 ? coPurchases[0].buyerCount : 1;

            return coPurchases
                .filter((c) => activeSet.has(c._id.toString()))
                .slice(0, limit)
                .map((c) => ({
                    productId: c._id.toString(),
                    score: c.buyerCount / maxCount,
                    reason: `${c.buyerCount} customers also bought this`,
                }));
        } catch (error: any) {
            logger.error(`getFrequentlyBoughtTogether error: ${error.message}`);
            return [];
        }
    }
}

export default RecommendationService;
