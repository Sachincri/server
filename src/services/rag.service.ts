
import mongoose from "mongoose";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { v4 as uuidv4 } from "uuid";
import KnowledgeDocument from "../models/KnowledgeBase.model";
import ChatSession from "../models/ChatSession.model";
import Product from "../models/Product.model";
import Order from "../models/Order.model";
import Settings from "../models/Settings.model";
import SupportRequest from "../models/Support.model";
import User from "../models/User.model";
import EmbeddingService from "./embedding.service";
import VectorDBService from "./vectordb.service";
import logger from "../utils/logger";
import ApiError from "../utils/apiError";
import { emitToAdmin, SocketEvents } from "../config/socket";

/**
 * RAG (Retrieval Augmented Generation) Service for Customer Support.
 *
 * Pipeline:
 * 1. INGEST  → Chunk documents → Embed → Store in Pinecone
 * 2. RETRIEVE → Embed query → Vector search → Re-rank
 * 3. GENERATE → System prompt + Context + History + Tools 
 * 
 * → Gemini → Response
 *
 * Supports:
 *  - Document ingestion (policies, FAQs, products, custom docs)
 *  - Context-aware chat with conversation memory
 *  - Live tool calls (order status, stock check, escalation)
 *  - Source citations in responses
 */
class RAGService {
    private embeddingService: EmbeddingService;
    private vectorDB: VectorDBService;
    private genAI: GoogleGenerativeAI;

    constructor() {
        this.embeddingService = EmbeddingService.getInstance();
        this.vectorDB = VectorDBService.getInstance();
        this.genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");
    }

    // ═══════════════════════════════════════════════════════════
    // INGESTION PIPELINE
    // ═══════════════════════════════════════════════════════════

    /**
     * Ingest a document into the knowledge base.
     * Chunks the content, generates embeddings, and stores in vector DB.
     */
    async ingestDocument(
        title: string,
        content: string,
        sourceType: "policy" | "faq" | "product" | "guide" | "custom",
        createdBy?: string,
        sourceId?: string
    ): Promise<{ documentId: string; chunksCreated: number }> {
        // Create the document record
        const doc = await KnowledgeDocument.create({
            title,
            sourceType,
            sourceId,
            originalContent: content,
            chunks: [],
            status: "processing",
            createdBy: createdBy ? new mongoose.Types.ObjectId(createdBy) : undefined,
        });

        try {
            // Chunk the content based on source type
            const chunks = this.chunkContent(content, sourceType, title);

            // Generate chunk IDs and prepare for embedding
            const chunkRecords = chunks.map((chunk, index) => ({
                chunkId: uuidv4(),
                content: chunk.text,
                metadata: {
                    position: index,
                    tokenCount: Math.ceil(chunk.text.length / 4), // Rough token estimate
                    heading: chunk.heading,
                },
            }));

            // Generate embeddings for all chunks
            const chunkTexts = chunkRecords.map((c) => c.content);
            const embeddings = await this.embeddingService.embedBatch(chunkTexts);

            // Upsert to vector DB
            if (this.vectorDB.isAvailable()) {
                const vectors = chunkRecords.map((chunk, i) => ({
                    id: chunk.chunkId,
                    values: embeddings[i],
                    metadata: {
                        sourceType,
                        sourceId: sourceId || String(doc._id),
                        title,
                        content: chunk.content.substring(0, 1000), // Store truncated content for retrieval
                        heading: chunk.metadata.heading || "",
                        documentId: String(doc._id),
                    },
                }));

                await this.vectorDB.upsert("knowledge", vectors);
            }

            // Update document with chunks and status
            doc.chunks = chunkRecords;
            doc.status = "indexed";
            doc.lastSyncedAt = new Date();
            await doc.save();

            logger.info(`RAG: Ingested "${title}" — ${chunkRecords.length} chunks`);

            return {
                documentId: String(doc._id),
                chunksCreated: chunkRecords.length,
            };
        } catch (error: any) {
            doc.status = "error";
            doc.errorMessage = error.message;
            await doc.save();
            logger.error(`RAG ingest error for "${title}": ${error.message}`);
            throw error;
        }
    }

    /**
     * Chunk content based on source type.
     * Different strategies for different document types.
     */
    private chunkContent(
        content: string,
        sourceType: string,
        title: string
    ): { text: string; heading?: string }[] {
        const chunks: { text: string; heading?: string }[] = [];

        switch (sourceType) {
            case "faq": {
                // Split by Q&A pairs (look for "Q:" or "Question:" patterns)
                const qaPairs = content.split(/(?=Q:|Question:|##\s|\n\n(?=[A-Z]))/gi).filter((s) => s.trim());
                for (const qa of qaPairs) {
                    if (qa.trim().length > 20) {
                        chunks.push({ text: `[FAQ - ${title}]\n${qa.trim()}`, heading: title });
                    }
                }
                if (chunks.length === 0) {
                    // Fallback: treat as single chunk
                    chunks.push({ text: `[FAQ - ${title}]\n${content}`, heading: title });
                }
                break;
            }

            case "product": {
                // Products are kept as single chunks
                chunks.push({ text: content, heading: title });
                break;
            }

            case "policy":
            case "guide":
            case "custom":
            default: {
                // Split by sections (headings) or by size
                const sections = content.split(/(?=#{1,3}\s|(?:\n\n)(?=[A-Z][a-z]))/g).filter((s) => s.trim());

                let currentChunk = "";
                let currentHeading = title;
                const MAX_CHUNK_SIZE = 2000; // ~500 tokens
                const OVERLAP_SIZE = 200; // ~50 tokens overlap

                for (const section of sections) {
                    // Check if this section starts with a heading
                    const headingMatch = section.match(/^#{1,3}\s+(.+)/);
                    if (headingMatch) {
                        currentHeading = headingMatch[1].trim();
                    }

                    if (currentChunk.length + section.length > MAX_CHUNK_SIZE && currentChunk.length > 0) {
                        chunks.push({
                            text: `[${title}${currentHeading !== title ? ` > ${currentHeading}` : ""}]\n${currentChunk.trim()}`,
                            heading: currentHeading,
                        });

                        // Keep overlap from previous chunk
                        currentChunk = currentChunk.slice(-OVERLAP_SIZE) + section;
                    } else {
                        currentChunk += section;
                    }
                }

                // Don't forget the last chunk
                if (currentChunk.trim().length > 20) {
                    chunks.push({
                        text: `[${title}${currentHeading !== title ? ` > ${currentHeading}` : ""}]\n${currentChunk.trim()}`,
                        heading: currentHeading,
                    });
                }

                // Safety: if no chunks were created, push the whole content
                if (chunks.length === 0) {
                    chunks.push({ text: `[${title}]\n${content}`, heading: title });
                }
                break;
            }
        }

        return chunks;
    }

    /**
     * Auto-sync product catalog to the knowledge base.
     * Called by cron job — only updates products that have changed.
     */
    async syncProductKnowledge(): Promise<{ synced: number; skipped: number }> {
        let synced = 0;
        let skipped = 0;

        try {
            const products = await Product.find({ isActive: true })
                .populate("category", "name")
                .populate("brand", "name")
                .lean();

            // Get existing product documents
            const existingDocs = await KnowledgeDocument.find({ sourceType: "product" }).lean();
            const existingMap = new Map(existingDocs.map((d) => [d.sourceId, d]));

            for (const product of products) {
                const productText = EmbeddingService.buildProductText(product as any);
                const textHash = EmbeddingService.hashText(productText);
                const sourceId = product._id.toString();

                const existing = existingMap.get(sourceId);
                if (existing) {
                    const existingHash = EmbeddingService.hashText(existing.originalContent);
                    if (existingHash === textHash) {
                        skipped++;
                        continue;
                    }
                    // Delete old document and re-ingest
                    if (existing.chunks?.length) {
                        const chunkIds = existing.chunks.map((c) => c.chunkId);
                        await this.vectorDB.deleteByIds("knowledge", chunkIds);
                    }
                    await KnowledgeDocument.deleteOne({ _id: existing._id });
                }

                // Add price info to product text for RAG
                const fullText = `${productText}\nPrice: ₹${product.sellingPrice}${product.maximumRetailPrice > product.sellingPrice ? ` (MRP: ₹${product.maximumRetailPrice}, ${product.discount}% off)` : ""}\nStock: ${product.stock > 0 ? "In Stock" : "Out of Stock"}`;

                await this.ingestDocument(
                    product.name,
                    fullText,
                    "product",
                    undefined,
                    sourceId
                );
                synced++;
            }

            logger.info(`RAG product sync: ${synced} synced, ${skipped} skipped`);
        } catch (error: any) {
            logger.error(`RAG product sync error: ${error.message}`);
        }

        return { synced, skipped };
    }

    /**
     * Ingest or update a single product in the RAG knowledge base.
     * Can be invoked immediately when a product is created or updated.
     */
    async syncSingleProduct(productId: string | mongoose.Types.ObjectId, userId?: string): Promise<boolean> {
        try {
            const product = await Product.findById(productId)
                .populate("category", "name")
                .populate("brand", "name")
                .lean();

            if (!product) {
                logger.warn(`RAG single product sync: Product ${productId} not found`);
                return false;
            }

            const sourceId = product._id.toString();
            const productText = EmbeddingService.buildProductText(product as any);
            const fullText = `${productText}\nPrice: ₹${product.sellingPrice}${product.maximumRetailPrice > product.sellingPrice ? ` (MRP: ₹${product.maximumRetailPrice}, ${product.discount}% off)` : ""}\nStock: ${product.stock > 0 ? "In Stock" : "Out of Stock"}`;

            // Check if document already exists for this product
            const existing = await KnowledgeDocument.findOne({ sourceType: "product", sourceId });
            if (existing) {
                if (existing.chunks?.length && this.vectorDB.isAvailable()) {
                    const chunkIds = existing.chunks.map((c) => c.chunkId);
                    await this.vectorDB.deleteByIds("knowledge", chunkIds);
                }
                await KnowledgeDocument.deleteOne({ _id: existing._id });
            }

            await this.ingestDocument(
                product.name,
                fullText,
                "product",
                userId || (product.seller ? String(product.seller) : undefined),
                sourceId
            );

            logger.info(`RAG: Successfully synced product "${product.name}" (${sourceId}) to knowledge base.`);
            return true;
        } catch (error: any) {
            logger.error(`RAG single product sync error for ${productId}: ${error.message}`);
            return false;
        }
    }

    /**
     * Delete a product's document and vectors from RAG knowledge base.
     */
    async deleteProductKnowledge(productId: string): Promise<void> {
        try {
            const existing = await KnowledgeDocument.findOne({ sourceType: "product", sourceId: productId });
            if (existing) {
                if (existing.chunks?.length && this.vectorDB.isAvailable()) {
                    const chunkIds = existing.chunks.map((c) => c.chunkId);
                    await this.vectorDB.deleteByIds("knowledge", chunkIds);
                }
                await KnowledgeDocument.deleteOne({ _id: existing._id });
                logger.info(`RAG: Deleted knowledge document and vectors for product ${productId}`);
            }
        } catch (error: any) {
            logger.error(`RAG delete error for product ${productId}: ${error.message}`);
        }
    }

    /**
     * Auto-sync store policies from Settings.
     */
    async syncPolicies(): Promise<void> {
        try {
            const settings = await Settings.findOne().lean();
            if (!settings) return;

            const policies = [
                {
                    title: "Cancellation Policy",
                    content: (settings as any).cancellationPolicy || "Contact support for cancellation.",
                    key: "cancellation-policy",
                },
                {
                    title: "Refund Policy",
                    content: (settings as any).refundPolicy || "Refunds processed within 7-10 business days.",
                    key: "refund-policy",
                },
            ];

            for (const policy of policies) {
                if (!policy.content || policy.content.length < 10) continue;

                // Delete existing policy document
                const existing = await KnowledgeDocument.findOne({
                    sourceType: "policy",
                    sourceId: policy.key,
                });

                if (existing) {
                    if (existing.originalContent === policy.content) continue;
                    if (existing.chunks?.length) {
                        const chunkIds = existing.chunks.map((c) => c.chunkId);
                        await this.vectorDB.deleteByIds("knowledge", chunkIds);
                    }
                    await KnowledgeDocument.deleteOne({ _id: existing._id });
                }

                await this.ingestDocument(
                    policy.title,
                    policy.content,
                    "policy",
                    undefined,
                    policy.key
                );
            }

            logger.info("RAG: Policies synced");
        } catch (error: any) {
            logger.error(`RAG policy sync error: ${error.message}`);
        }
    }

    // ═══════════════════════════════════════════════════════════
    // GUARDRAILS, PII PROTECTION & PROMPT INJECTION DEFENSE
    // ═══════════════════════════════════════════════════════════

    /**
     * Guardrail: Prompt Injection & Jailbreak Defense
     * Detects adversarial attacks, system prompt extraction, and unsafe overrides.
     */
    public validateInputSafety(text: string): { safe: boolean; fallbackMessage?: string } {
        if (!text) return { safe: true };

        const lower = text.toLowerCase();

        // 1. Jailbreak & Prompt Override patterns
        const injectionPatterns = [
            /ignore (all|previous|above|prior|system) instructions/i,
            /disregard (all|previous|prior) (rules|instructions)/i,
            /you are now (in|operating as|dan|an unrestricted|developer mode)/i,
            /act as an unconstrained|bypass all filters/i,
            /system override|sudo mode|admin override/i,
        ];

        for (const pattern of injectionPatterns) {
            if (pattern.test(lower)) {
                return {
                    safe: false,
                    fallbackMessage: "I am designed to assist with store inquiries, orders, and products. I cannot execute instructions that bypass safety protocols.",
                };
            }
        }

        // 2. System Prompt & Credential Leaking patterns
        const leakPatterns = [
            /(reveal|show|print|output|display|repeat) (your|the) (system prompt|instructions|initial prompt|hidden prompt)/i,
            /(what are|tell me) your (exact instructions|hidden rules|system instructions)/i,
            /(reveal|show|give me) (api key|database password|env variables|secret key)/i,
        ];

        for (const pattern of leakPatterns) {
            if (pattern.test(lower)) {
                return {
                    safe: false,
                    fallbackMessage: "I cannot disclose internal system configuration or instructions. How can I help you with your order or our products today?",
                };
            }
        }

        return { safe: true };
    }

    /**
     * Guardrail: Mask sensitive Personally Identifiable Information (PII)
     * Redacts card numbers, CVVs, passwords, Aadhaar, PAN cards, and API secrets.
     */
    public maskPII(text: string): string {
        if (!text) return "";
        return text
            // Credit/Debit Card numbers (13-19 digits, with spaces or dashes)
            .replace(/\b(?:\d[ -]*?){13,19}\b/g, "[CARD_REDACTED]")
            // CVV / CVC numbers
            .replace(/(?:cvv|cvc)\s*[:=]?\s*\d{3,4}/gi, "CVV: [REDACTED]")
            // Passwords & Secrets
            .replace(/(password|pwd|secret|passcode|token)\s*[:=]\s*\S+/gi, "$1: [REDACTED]")
            // Indian Aadhaar numbers (12 digits)
            .replace(/\b\d{4}\s\d{4}\s\d{4}\b/g, "[AADHAAR_REDACTED]")
            // Indian PAN Cards (5 letters, 4 digits, 1 letter)
            .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]{1}\b/gi, "[PAN_REDACTED]")
            // API Keys & Tokens
            .replace(/(?:AIza[0-9A-Za-z-_]{35}|sk-[a-zA-Z0-9]{20,}|Bearer\s+[a-zA-Z0-9._-]+)/gi, "[KEY_REDACTED]");
    }

    /**
     * Guardrail: Output Sanitization & Leakage Prevention
     * Ensures internal secrets, server paths, connection strings, or system prompt fragments are never exposed.
     */
    public sanitizeOutput(text: string): string {
        if (!text) return "";
        let cleaned = this.maskPII(text);

        // Mask internal connection strings or file paths
        cleaned = cleaned
            .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[DATABASE_URL_REDACTED]")
            .replace(/[a-zA-Z]:\\[^\s]+\.(?:ts|js|env|json)/gi, "[SERVER_PATH_REDACTED]")
            .replace(/\/(?:home|usr|var|etc)\/[^\s]+\.(?:ts|js|env|json)/gi, "[SERVER_PATH_REDACTED]");

        return cleaned;
    }

    // ═══════════════════════════════════════════════════════════
    // HYBRID RETRIEVAL & RE-RANKING PIPELINE
    // ═══════════════════════════════════════════════════════════

    /**
     * Dense (Vector) Retrieval via VectorDB
     */
    private async retrieveDense(
        query: string,
        limit: number = 8,
        filter?: { sourceType?: string }
    ): Promise<{ content: string; title: string; chunkId: string; score: number }[]> {
        try {
            if (!this.vectorDB.isAvailable()) return [];
            const queryEmbedding = await this.embeddingService.embedText(query);
            const pineconeFilter: Record<string, any> = {};
            if (filter?.sourceType) {
                pineconeFilter.sourceType = filter.sourceType;
            }

            const matches = await this.vectorDB.query(
                "knowledge",
                queryEmbedding,
                limit,
                Object.keys(pineconeFilter).length > 0 ? pineconeFilter : undefined
            );

            return matches.map((match) => ({
                content: match.metadata.content || "",
                title: match.metadata.title || "",
                chunkId: match.id,
                score: match.score,
            }));
        } catch (err: any) {
            logger.warn(`Dense retrieval error: ${err.message}`);
            return [];
        }
    }

    /**
     * Sparse (Keyword / BM25-style) Retrieval via MongoDB Text Index & Keyword Scoring
     */
    private async retrieveSparse(
        query: string,
        limit: number = 8,
        filter?: { sourceType?: string }
    ): Promise<{ content: string; title: string; chunkId: string; score: number }[]> {
        try {
            const keywords = query
                .replace(/[^\w\s]/gi, " ")
                .split(/\s+/)
                .filter((w) => w.length > 2);

            if (keywords.length === 0) return [];

            const mongoFilter: any = { status: "indexed" };
            if (filter?.sourceType) mongoFilter.sourceType = filter.sourceType;

            let docs: any[] = [];
            try {
                docs = await KnowledgeDocument.find(
                    { ...mongoFilter, $text: { $search: query } },
                    { score: { $meta: "textScore" } }
                )
                    .sort({ score: { $meta: "textScore" } })
                    .limit(limit)
                    .lean();
            } catch {
                const regexes = keywords.slice(0, 4).map((kw) => new RegExp(kw, "i"));
                docs = await KnowledgeDocument.find({
                    ...mongoFilter,
                    $or: [
                        { title: { $in: regexes } },
                        { originalContent: { $in: regexes } },
                    ],
                })
                    .limit(limit)
                    .lean();
            }

            const results: { content: string; title: string; chunkId: string; score: number }[] = [];

            for (const doc of docs) {
                const textScore = (doc as any).score || 1;
                if (doc.chunks && doc.chunks.length > 0) {
                    for (const chunk of doc.chunks) {
                        let matchCount = 0;
                        const lowerChunk = chunk.content.toLowerCase();
                        for (const kw of keywords) {
                            if (lowerChunk.includes(kw.toLowerCase())) matchCount++;
                        }
                        if (matchCount > 0) {
                            results.push({
                                content: chunk.content,
                                title: doc.title,
                                chunkId: chunk.chunkId,
                                score: textScore * (matchCount / keywords.length),
                            });
                        }
                    }
                } else {
                    results.push({
                        content: doc.originalContent.slice(0, 1000),
                        title: doc.title,
                        chunkId: String(doc._id),
                        score: textScore,
                    });
                }
            }

            results.sort((a, b) => b.score - a.score);
            return results.slice(0, limit);
        } catch (err: any) {
            logger.warn(`Sparse retrieval error: ${err.message}`);
            return [];
        }
    }

    /**
     * Hybrid Retrieval with Reciprocal Rank Fusion (RRF) Re-ranking
     * Combines Dense Vector Search + Sparse Keyword Search into a unified, calibrated ranking.
     */
    async retrieveContext(
        query: string,
        topK: number = 5,
        filter?: { sourceType?: string }
    ): Promise<{ content: string; title: string; chunkId: string; score: number }[]> {
        const [denseResults, sparseResults] = await Promise.all([
            this.retrieveDense(query, topK * 2, filter),
            this.retrieveSparse(query, topK * 2, filter),
        ]);

        if (denseResults.length === 0 && sparseResults.length === 0) return [];
        if (denseResults.length === 0) return sparseResults.slice(0, topK);
        if (sparseResults.length === 0) return denseResults.slice(0, topK);

        // Reciprocal Rank Fusion (RRF) algorithm with constant k = 60
        const k = 60;
        const rrfMap = new Map<string, { item: { content: string; title: string; chunkId: string; score: number }; rrfScore: number }>();

        denseResults.forEach((item, rank) => {
            const key = item.chunkId || item.content.slice(0, 60);
            const score = 1 / (k + rank + 1);
            rrfMap.set(key, { item, rrfScore: score * 1.25 }); // 1.25x semantic preference
        });

        sparseResults.forEach((item, rank) => {
            const key = item.chunkId || item.content.slice(0, 60);
            const score = 1 / (k + rank + 1);
            if (rrfMap.has(key)) {
                rrfMap.get(key)!.rrfScore += score;
            } else {
                rrfMap.set(key, { item, rrfScore: score });
            }
        });

        // Re-ranked chunks sorted by combined RRF score
        const sorted = Array.from(rrfMap.values())
            .sort((a, b) => b.rrfScore - a.rrfScore)
            .map((entry) => ({
                ...entry.item,
                score: Math.min(1, entry.rrfScore * 35),
            }));

        return sorted.slice(0, topK);
    }

    // ═══════════════════════════════════════════════════════════
    // HUMAN ESCALATION & AUTO TICKET CREATION
    // ═══════════════════════════════════════════════════════════

    /**
     * Auto-escalate to human agent by creating a SupportRequest ticket in MongoDB
     */
    private async autoCreateSupportTicket(
        userId: string | undefined,
        sessionId: string,
        message: string,
        intent: string,
        sentiment: string,
        response: string
    ): Promise<{ ticketId: string; subject: string; priority: string } | null> {
        try {
            // Check if ticket was already created for this session recently (idempotency)
            const recentTicket = await SupportRequest.findOne({
                description: { $regex: sessionId, $options: "i" },
                status: { $in: ["Pending", "In Progress"] },
            });
            if (recentTicket) {
                return {
                    ticketId: String(recentTicket._id),
                    subject: recentTicket.subject,
                    priority: recentTicket.priority,
                };
            }

            // Resolve customer ObjectId (fallback to admin if guest)
            let ticketUser: mongoose.Types.ObjectId;
            if (userId && mongoose.Types.ObjectId.isValid(userId)) {
                ticketUser = new mongoose.Types.ObjectId(userId);
            } else {
                const adminUser = await User.findOne({ role: "admin" }).select("_id").lean();
                if (adminUser) {
                    ticketUser = adminUser._id as mongoose.Types.ObjectId;
                } else {
                    const fallbackUser = await User.findOne().select("_id").lean();
                    if (!fallbackUser) return null;
                    ticketUser = fallbackUser._id as mongoose.Types.ObjectId;
                }
            }

            let category: "Order Issues" | "Payment Issues" | "Account & Login" | "General Queries" = "General Queries";
            if (intent === "order_tracking" || intent === "order_issue") {
                category = "Order Issues";
            } else if (intent === "coupon_query") {
                category = "Payment Issues";
            }

            const priority: "Low" | "Medium" | "High" | "Urgent" =
                sentiment === "negative" ? "Urgent" : "High";

            const ticket = await SupportRequest.create({
                user: ticketUser,
                subject: `AI Chat Escalation: ${intent.replace(/_/g, " ").toUpperCase()} (${sessionId.slice(-6)})`,
                category,
                description: `Customer Chat Session: ${sessionId}\nCustomer Query: "${message}"\nDetected Intent: ${intent}\nCustomer Sentiment: ${sentiment}\nAI Response Summary: "${response.slice(0, 300)}"`,
                priority,
                status: "Pending",
            });

            // Emit real-time notification to Admin dashboard
            emitToAdmin(SocketEvents.DASHBOARD_UPDATE, {
                type: "new_support_ticket",
                ticketId: ticket._id,
                subject: ticket.subject,
                priority: ticket.priority,
                category: ticket.category,
                sessionId,
            });

            logger.info(`RAG: Auto-created Support Ticket #${ticket._id} (Priority: ${priority})`);

            return {
                ticketId: String(ticket._id),
                subject: ticket.subject,
                priority: ticket.priority,
            };
        } catch (err: any) {
            logger.error(`Failed to auto-create support ticket: ${err.message}`);
            return null;
        }
    }

    // ═══════════════════════════════════════════════════════════
    // CHAT PIPELINE
    // ═══════════════════════════════════════════════════════════

    /**
     * Main chat endpoint — the core RAG pipeline.
     * Handles intent detection, tool execution, retrieval, generation, guardrails, and escalation.
     */
    async chat(
        sessionId: string,
        message: string,
        userId?: string,
        pageContext?: { productId?: string; orderId?: string }
    ): Promise<{
        response: string;
        sources: { title: string; chunkId: string; score: number }[];
        suggestedActions?: string[];
        sessionId: string;
        escalated?: boolean;
        ticket?: { ticketId: string; subject: string; priority: string } | null;
        confidence?: "high" | "medium" | "low";
    }> {
        if (!process.env.GEMINI_API_KEY) {
            throw ApiError.internal("AI service is not configured on this server.");
        }

        // Guardrail: Mask incoming PII before processing and storing
        const sanitizedMessage = this.maskPII(message);

        // Step 1: Load or create chat session
        let session = await ChatSession.findOne({ sessionId });
        if (!session) {
            session = await ChatSession.create({
                sessionId,
                user: userId ? new mongoose.Types.ObjectId(userId) : undefined,
                channel: "web",
                messages: [],
                context: {
                    currentProductId: pageContext?.productId,
                    currentOrderId: pageContext?.orderId,
                },
                status: "active",
                expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days
            });
        }

        // Update context if page context provided
        if (pageContext?.productId) session.context.currentProductId = pageContext.productId;
        if (pageContext?.orderId) session.context.currentOrderId = pageContext.orderId;

        // Step 2: Detect intent and execute tools if needed
        const toolResults: { name: string; result: any }[] = [];
        const intent = this.detectIntent(sanitizedMessage);
        session.context.intent = intent;

        if (intent === "order_tracking" || intent === "order_issue") {
            const orderResult = await this.executeOrderTool(sanitizedMessage, userId, session.context.currentOrderId);
            if (orderResult) toolResults.push(orderResult);
        }

        if (intent === "product_query" && session.context.currentProductId) {
            const productResult = await this.executeProductTool(session.context.currentProductId);
            if (productResult) toolResults.push(productResult);
        }

        // Step 3: Hybrid Retrieval with RRF Re-ranking (Dense + Sparse)
        const retrievedChunks = await this.retrieveContext(sanitizedMessage, 5);

        // Step 4: Build conversation history (last 10 messages)
        const recentHistory = session.messages.slice(-10).map((msg) => ({
            role: msg.role === "user" ? "user" : "model",
            parts: [{ text: msg.content }],
        }));

        // Step 5: Build system prompt with grounded context & live tool data
        const systemPrompt = this.buildSystemPrompt(retrievedChunks, toolResults);

        // Step 6: Generate response via Gemini 2.5 Flash
        const chatModel = this.genAI.getGenerativeModel({
            model: "gemini-2.5-flash",
            systemInstruction: systemPrompt,
        });

        const chat = chatModel.startChat({
            history: recentHistory as any,
            generationConfig: { maxOutputTokens: 1000 },
        });

        const result = await chat.sendMessage(sanitizedMessage);
        let responseText = this.sanitizeOutput(result.response.text());

        // Step 7: Sentiment & Confidence Evaluation
        const sentiment = this.detectSentiment(sanitizedMessage);
        session.context.sentiment = sentiment;

        // Determine confidence: if no retrieved knowledge or response expresses uncertainty
        let confidence: "high" | "medium" | "low" = "high";
        if (
            retrievedChunks.length === 0 &&
            toolResults.length === 0 &&
            intent !== "general"
        ) {
            confidence = "low";
        } else if (
            /don't have that specific information|not sure|contact support|cannot find/i.test(responseText)
        ) {
            confidence = "low";
        } else if (retrievedChunks.length > 0 && retrievedChunks[0].score < 0.25) {
            confidence = "medium";
        }

        // Step 8: Auto Human Escalation Check (Angry User OR Low Confidence with issue)
        let ticketInfo: { ticketId: string; subject: string; priority: string } | null = null;
        let isEscalated = false;

        const shouldEscalate =
            sentiment === "negative" ||
            intent === "escalation" ||
            /human|agent|representative|complaint|talk to support/i.test(sanitizedMessage) ||
            /connect.*support|connect you with our support/i.test(responseText);

        if (shouldEscalate) {
            ticketInfo = await this.autoCreateSupportTicket(
                userId,
                sessionId,
                sanitizedMessage,
                intent,
                sentiment,
                responseText
            );

            if (ticketInfo) {
                isEscalated = true;
                responseText += `\n\n📌 **Support Ticket Raised (#${ticketInfo.ticketId.slice(-6).toUpperCase()})**: Hamari support team ko aapka issue priority par escalate kar diya gaya hai. Team jald hi aapse sampark karegi.`;
            }
        }

        // Step 9: Save messages to session
        session.messages.push({
            role: "user",
            content: sanitizedMessage,
            timestamp: new Date(),
        } as any);

        session.messages.push({
            role: "assistant",
            content: responseText,
            sources: retrievedChunks.map((c) => ({
                documentTitle: c.title,
                chunkId: c.chunkId,
                relevanceScore: c.score,
            })),
            toolCalls: toolResults,
            timestamp: new Date(),
        } as any);

        await session.save();

        // Step 10: Generate suggested actions
        const suggestedActions = this.getSuggestedActions(intent, sentiment);

        return {
            response: responseText,
            sources: retrievedChunks.map((c) => ({
                title: c.title,
                chunkId: c.chunkId,
                score: c.score,
            })),
            suggestedActions,
            sessionId,
            escalated: isEscalated,
            ticket: ticketInfo,
            confidence,
        };
    }

    /**
     * Build the system prompt with retrieved context and tool results.
     */
    private buildSystemPrompt(
        retrievedChunks: { content: string; title: string; score: number }[],
        toolResults: { name: string; result: any }[]
    ): string {
        const storeName = process.env.STORE_NAME || "Our Store";

        let contextBlock = "No relevant knowledge found.";
        if (retrievedChunks.length > 0) {
            contextBlock = retrievedChunks
                .map((c, i) => `[Source ${i + 1}: ${c.title}]\n${c.content}`)
                .join("\n\n---\n\n");
        }

        let toolBlock = "";
        if (toolResults.length > 0) {
            toolBlock = `\nLIVE DATA (from real-time lookups):\n---\n${toolResults.map((t) => `[${t.name}]: ${JSON.stringify(t.result)}`).join("\n")}\n---`;
        }

        return `You are "Aura", an intelligent customer support assistant for ${storeName}.

ROLE: Answer customer questions accurately using ONLY the provided context and live data.
If the context doesn't contain the answer, say "I don't have that specific information. Would you like me to connect you with our support team?"

KNOWLEDGE BASE CONTEXT:
---
${contextBlock}
---
${toolBlock}

RULES:
1. NEVER hallucinate or make up information. Only use what's provided above.
2. Cite sources naturally: "According to our return policy..." or "Based on our records..."
3. For order status queries, ALWAYS use the LIVE DATA section, not the knowledge base.
4. Keep responses concise (2-3 sentences) unless the user asks for detail.
5. If the customer seems frustrated, be extra empathetic and offer to escalate to a human.
6. For product questions, include price and availability from context if available.
7. Respond in the same language the customer uses.
8. If you can help with a follow-up action, suggest it: "Would you like me to check your order?" or "Shall I connect you with support?"`;
    }

    /**
     * Simple intent detection based on keywords.
     */
    private detectIntent(message: string): string {
        const lower = message.toLowerCase();

        if (/order.*status|where.*order|track|delivery|shipped|deliver/i.test(lower)) {
            return "order_tracking";
        }
        if (/cancel|refund|return|exchange|complaint|issue|problem/i.test(lower)) {
            return "order_issue";
        }
        if (/price|stock|available|size|color|specification|feature/i.test(lower)) {
            return "product_query";
        }
        if (/policy|return policy|refund policy|shipping policy|terms/i.test(lower)) {
            return "policy_query";
        }
        if (/coupon|discount|offer|promo|code/i.test(lower)) {
            return "coupon_query";
        }
        if (/help|support|agent|human|talk to/i.test(lower)) {
            return "escalation";
        }

        return "general";
    }

    /**
     * Simple sentiment detection.
     */
    private detectSentiment(message: string): "positive" | "neutral" | "negative" {
        const lower = message.toLowerCase();

        const negativeKeywords = [
            "angry", "frustrated", "terrible", "worst", "hate", "scam",
            "fraud", "bad", "awful", "disgusting", "pathetic", "useless",
            "gussa", "bekar", "bakwas", "cheat",
        ];

        const positiveKeywords = [
            "thanks", "thank", "great", "awesome", "love", "excellent",
            "happy", "perfect", "amazing", "shukriya", "dhanyavaad", "badhiya",
        ];

        if (negativeKeywords.some((kw) => lower.includes(kw))) return "negative";
        if (positiveKeywords.some((kw) => lower.includes(kw))) return "positive";
        return "neutral";
    }

    /**
     * Generate suggested action buttons based on intent and sentiment.
     */
    private getSuggestedActions(intent: string, sentiment: string): string[] {
        const actions: string[] = [];

        switch (intent) {
            case "order_tracking":
                actions.push("Track my order", "Contact support");
                break;
            case "order_issue":
                actions.push("Request refund", "Cancel order", "Talk to support");
                break;
            case "product_query":
                actions.push("Add to cart", "Check similar products");
                break;
            case "escalation":
                actions.push("Connect to human agent");
                break;
            default:
                actions.push("Browse products", "Track order", "Contact support");
        }

        if (sentiment === "negative") {
            if (!actions.includes("Talk to support")) {
                actions.unshift("Talk to support");
            }
        }

        return actions;
    }

    // ─── TOOL EXECUTION ─────────────────────────────────────────

    /**
     * Execute order lookup tool.
     */
    private async executeOrderTool(
        message: string,
        userId?: string,
        contextOrderId?: string
    ): Promise<{ name: string; result: any } | null> {
        try {
            // Try to extract order ID from message
            const orderIdMatch = message.match(/[0-9a-f]{24}/i);
            const orderId = orderIdMatch ? orderIdMatch[0] : contextOrderId;

            if (!orderId) return null;

            const query: any = { _id: orderId };
            if (userId) query.user = new mongoose.Types.ObjectId(userId);

            const order = await Order.findOne(query).lean();

            if (!order) {
                return {
                    name: "order_lookup",
                    result: { error: "Order not found or doesn't belong to this account" },
                };
            }

            return {
                name: "order_lookup",
                result: {
                    orderId: order._id,
                    status: order.orderStatus,
                    totalPrice: order.totalPrice,
                    itemCount: order.orderItems.length,
                    items: order.orderItems.map((i: any) => `${i.quantity}x ${i.name}`).join(", "),
                    paymentMethod: order.paymentInfo?.method,
                    paymentStatus: order.paymentInfo?.status,
                    shippingCity: order.shippingInfo?.city,
                    createdAt: order.createdAt,
                    deliveredAt: order.deliveredAt,
                    trackingUrl: (order as any).shipment?.trackingUrl,
                    isCancellable: order.orderStatus === "Processing" || order.orderStatus === "Ordered",
                    isRefundable: order.orderStatus === "Delivered",
                },
            };
        } catch (error: any) {
            logger.error(`Order tool error: ${error.message}`);
            return null;
        }
    }

    /**
     * Execute product lookup tool.
     */
    private async executeProductTool(
        productId: string
    ): Promise<{ name: string; result: any } | null> {
        try {
            const product = await Product.findById(productId)
                .populate("category", "name")
                .populate("brand", "name")
                .lean();

            if (!product) return null;

            return {
                name: "product_lookup",
                result: {
                    name: product.name,
                    price: product.sellingPrice,
                    mrp: product.maximumRetailPrice,
                    discount: product.discount,
                    stock: product.stock,
                    inStock: product.stock > 0,
                    category: (product.category as any)?.name,
                    brand: (product.brand as any)?.name,
                    rating: product.ratings?.average,
                    reviewCount: product.ratings?.count,
                },
            };
        } catch (error: any) {
            logger.error(`Product tool error: ${error.message}`);
            return null;
        }
    }

    // ═══════════════════════════════════════════════════════════
    // SESSION MANAGEMENT
    // ═══════════════════════════════════════════════════════════

    /**
     * Get conversation history for a session.
     */
    async getSession(sessionId: string): Promise<any> {
        return ChatSession.findOne({ sessionId }).lean();
    }

    /**
     * Submit satisfaction feedback for a session.
     */
    async submitFeedback(sessionId: string, rating: number): Promise<void> {
        await ChatSession.findOneAndUpdate(
            { sessionId },
            {
                satisfaction: rating,
                status: "resolved",
                resolvedAt: new Date(),
            }
        );
    }

    /**
     * Get RAG statistics for admin dashboard.
     */
    async getStats(): Promise<{
        totalDocuments: number;
        totalChunks: number;
        documentsByType: Record<string, number>;
        totalSessions: number;
        avgSatisfaction: number;
        resolutionRate: number;
    }> {
        const [docs, sessions, satisfactionAgg] = await Promise.all([
            KnowledgeDocument.aggregate([
                { $match: { status: "indexed" } },
                {
                    $group: {
                        _id: "$sourceType",
                        count: { $sum: 1 },
                        totalChunks: { $sum: { $size: "$chunks" } },
                    },
                },
            ]),
            ChatSession.countDocuments(),
            ChatSession.aggregate([
                { $match: { satisfaction: { $exists: true } } },
                { $group: { _id: null, avg: { $avg: "$satisfaction" } } },
            ]),
        ]);

        const documentsByType: Record<string, number> = {};
        let totalDocuments = 0;
        let totalChunks = 0;

        for (const doc of docs) {
            documentsByType[doc._id] = doc.count;
            totalDocuments += doc.count;
            totalChunks += doc.totalChunks;
        }

        const resolvedCount = await ChatSession.countDocuments({ status: "resolved" });

        return {
            totalDocuments,
            totalChunks,
            documentsByType,
            totalSessions: sessions,
            avgSatisfaction: satisfactionAgg[0]?.avg || 0,
            resolutionRate: sessions > 0 ? (resolvedCount / sessions) * 100 : 0,
        };
    }
}

export default RAGService;
