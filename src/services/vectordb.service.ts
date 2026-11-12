import { Pinecone } from "@pinecone-database/pinecone";
import logger from "../utils/logger";


/**
 * Vector Database service wrapping Pinecone.
 * Handles index management, upsert, query, and delete operations
 * for both product recommendation embeddings and RAG document chunks.
 *
 * Namespace strategy:
 *  - "products"  → product embeddings for recommendations
 *  - "knowledge" → RAG document chunks for chatbot
 */

interface VectorMetadata {
    sourceType?: string;
    sourceId?: string;
    title?: string;
    content?: string;
    [key: string]: any;
}

interface VectorMatch {
    id: string;
    score: number;
    metadata: VectorMetadata;
}

class VectorDBService {
    private client: Pinecone | null = null;
    private indexName: string;
    private static instance: VectorDBService;

    private constructor() {
        this.indexName = process.env.PINECONE_INDEX_NAME || "serverts-ai";
    }

    /** Singleton accessor */
    static getInstance(): VectorDBService {
        if (!VectorDBService.instance) {
            VectorDBService.instance = new VectorDBService();
        }
        return VectorDBService.instance;
    }

    /**
     * Lazy-initialize the Pinecone client.
     * Falls back gracefully if PINECONE_API_KEY is not set.
     */
    private getClient(): Pinecone {
        if (!this.client) {
            const apiKey = process.env.PINECONE_API_KEY;
            if (!apiKey) {
                throw new Error("VectorDBService: PINECONE_API_KEY not configured");
            }
            this.client = new Pinecone({ apiKey });
        }
        return this.client;
    }

    /**
     * Check if the vector DB service is available.
     */
    isAvailable(): boolean {
        return !!process.env.PINECONE_API_KEY;
    }

    /**
     * Upsert vectors into a specific namespace.
     *
     * @param namespace - "products" or "knowledge"
     * @param vectors - Array of {id, values, metadata}
     */
    async upsert(
        namespace: string,
        vectors: { id: string; values: number[]; metadata: VectorMetadata }[]
    ): Promise<void> {
        if (!this.isAvailable()) {
            logger.warn("VectorDBService: Skipping upsert — Pinecone not configured");
            return;
        }

        try {
            const index = this.getClient().index(this.indexName);
            const ns = index.namespace(namespace);

            // Pinecone recommends batches of 100 vectors max
            const BATCH_SIZE = 100;
            for (let i = 0; i < vectors.length; i += BATCH_SIZE) {
                const batch = vectors.slice(i, i + BATCH_SIZE);
                await ns.upsert(batch as any);
            }

            logger.info(`VectorDB: Upserted ${vectors.length} vectors to namespace "${namespace}"`);
        } catch (error: any) {
            logger.error(`VectorDB upsert error: ${error.message}`);
            throw error;
        }
    }

    /**
     * Query vectors by similarity.
     *
     * @param namespace - "products" or "knowledge"
     * @param queryVector - 768d embedding vector
     * @param topK - Number of results to return
     * @param filter - Optional metadata filter (Pinecone filter syntax)
     */
    async query(
        namespace: string,
        queryVector: number[],
        topK: number = 10,
        filter?: Record<string, any>
    ): Promise<VectorMatch[]> {
        if (!this.isAvailable()) {
            logger.warn("VectorDBService: Skipping query — Pinecone not configured");
            return [];
        }

        try {
            const index = this.getClient().index(this.indexName);
            const ns = index.namespace(namespace);

            const result = await ns.query({
                vector: queryVector,
                topK,
                includeMetadata: true,
                filter,
            });

            return (result.matches || []).map((match) => ({
                id: match.id,
                score: match.score || 0,
                metadata: (match.metadata || {}) as VectorMetadata,
            }));
        } catch (error: any) {
            logger.error(`VectorDB query error: ${error.message}`);
            return [];
        }
    }

    /**
     * Delete vectors by ID from a namespace.
     */
    async deleteByIds(namespace: string, ids: string[]): Promise<void> {
        if (!this.isAvailable() || ids.length === 0) return;

        try {
            const index = this.getClient().index(this.indexName);
            const ns = index.namespace(namespace);
            await ns.deleteMany(ids);
            logger.info(`VectorDB: Deleted ${ids.length} vectors from "${namespace}"`);
        } catch (error: any) {
            logger.error(`VectorDB delete error: ${error.message}`);
        }
    }

    /**
     * Delete all vectors in a namespace (use with caution!).
     */
    async deleteNamespace(namespace: string): Promise<void> {
        if (!this.isAvailable()) return;

        try {
            const index = this.getClient().index(this.indexName);
            const ns = index.namespace(namespace);
            await ns.deleteAll();
            logger.info(`VectorDB: Cleared namespace "${namespace}"`);
        } catch (error: any) {
            logger.error(`VectorDB namespace delete error: ${error.message}`);
        }
    }

    /**
     * Get index statistics (total vector count, namespaces, etc.)
     */
    async getStats(): Promise<any> {
        if (!this.isAvailable()) return null;

        try {
            const index = this.getClient().index(this.indexName);
            return await index.describeIndexStats();
        } catch (error: any) {
            logger.error(`VectorDB stats error: ${error.message}`);
            return null;
        }
    }
}

export default VectorDBService;
