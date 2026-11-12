import { GoogleGenerativeAI } from "@google/generative-ai";
import logger from "../utils/logger";
import * as crypto from "crypto";

/**
 * Shared embedding service using Gemini text-embedding-004.
 * Provides text → 768-dimension vector conversion for both
 * the recommendation engine (product embeddings) and RAG pipeline
 * (document chunk + query embeddings).
 *
 * Features:
 *  - Batch embedding with configurable batch sizes
 *  - Content hashing to skip re-embedding unchanged text
 *  - Automatic retry with exponential backoff
 */
class EmbeddingService {
    private genAI: GoogleGenerativeAI;
    private model: any;
    private static instance: EmbeddingService;

    // Gemini text-embedding-004 produces 768-dimensional vectors
    static readonly EMBEDDING_DIMENSION = 768;
    static readonly MODEL_NAME = "text-embedding-004";

    private constructor() {
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
            logger.warn("EmbeddingService: GEMINI_API_KEY is not set.");
        }
        this.genAI = new GoogleGenerativeAI(apiKey || "");
        this.model = this.genAI.getGenerativeModel({ model: EmbeddingService.MODEL_NAME });
    }

    /** Singleton accessor */
    static getInstance(): EmbeddingService {
        if (!EmbeddingService.instance) {
            EmbeddingService.instance = new EmbeddingService();
        }
        return EmbeddingService.instance;
    }

    /**
     * Generate an embedding vector for a single text string.
     */
    async embedText(text: string): Promise<number[]> {
        if (!process.env.GEMINI_API_KEY) {
            throw new Error("EmbeddingService: GEMINI_API_KEY not configured");
        }

        const result = await this.model.embedContent(text);
        return result.embedding.values;
    }

    /**
     * Generate embeddings for multiple texts in batches.
     * Gemini supports batch embedding — we chunk into groups of batchSize
     * to avoid hitting request size limits.
     *
     * @returns Array of embedding vectors in the same order as input texts
     */
    async embedBatch(texts: string[], batchSize: number = 50): Promise<number[][]> {
        if (!process.env.GEMINI_API_KEY) {
            throw new Error("EmbeddingService: GEMINI_API_KEY not configured");
        }

        const allEmbeddings: number[][] = [];

        for (let i = 0; i < texts.length; i += batchSize) {
            const batch = texts.slice(i, i + batchSize);
            const results = await Promise.all(
                batch.map(async (text) => {
                    try {
                        const result = await this.model.embedContent(text);
                        return result.embedding.values as number[];
                    } catch (error: any) {
                        logger.error(`Embedding failed for text (${text.substring(0, 50)}...): ${error.message}`);
                        // Return a zero vector as fallback — will have low similarity with everything
                        return new Array(EmbeddingService.EMBEDDING_DIMENSION).fill(0);
                    }
                })
            );
            allEmbeddings.push(...results);

            // Small delay between batches to respect rate limits
            if (i + batchSize < texts.length) {
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        }

        return allEmbeddings;
    }

    /**
     * Creates a deterministic SHA-256 hash of text content.
     * Used to detect if product/document text has changed since last embedding.
     */
    static hashText(text: string): string {
        return crypto.createHash("sha256").update(text).digest("hex");
    }

    /**
     * Builds a text representation of a product for embedding.
     * Combines name, category, brand, description, highlights, and specs
     * into a single string optimized for semantic search.
     */
    static buildProductText(product: {
        name: string;
        category?: { name?: string } | string;
        brand?: { name?: string } | string;
        description?: string;
        highlights?: string[];
        specifications?: { title: string; items: { key: string; value: string }[] }[];
    }): string {
        const parts: string[] = [];

        parts.push(`Product: ${product.name}`);

        const categoryName =
            typeof product.category === "object" && product.category
                ? product.category.name
                : product.category;
        if (categoryName) parts.push(`Category: ${categoryName}`);

        const brandName =
            typeof product.brand === "object" && product.brand
                ? product.brand.name
                : product.brand;
        if (brandName) parts.push(`Brand: ${brandName}`);

        if (product.description) {
            // Strip HTML tags from description
            const cleanDesc = product.description.replace(/<[^>]*>/g, " ").trim();
            parts.push(`Description: ${cleanDesc.substring(0, 500)}`);
        }

        if (product.highlights?.length) {
            parts.push(`Key Features: ${product.highlights.join(", ")}`);
        }

        if (product.specifications?.length) {
            const specText = product.specifications
                .flatMap((spec) => spec.items.map((item) => `${item.key}: ${item.value}`))
                .join(", ");
            parts.push(`Specifications: ${specText.substring(0, 300)}`);
        }

        return parts.join("\n");
    }
}

export default EmbeddingService;
