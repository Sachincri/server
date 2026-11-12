import { Response } from "express";
import { AuthRequest } from "../types";
import asyncHandler from "../middleware/asyncHandler";
import RAGService from "../services/rag.service";
import ApiResponse from "../utils/response";
import ApiError from "../utils/apiError";

const ragService = new RAGService();

/**
 * @route   POST /api/v1/rag/chat
 * @desc    Main chat endpoint for the RAG chatbot
 * @access  Public (with optional auth)
 */
export const chat = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { message, sessionId, pageContext } = req.body;

    if (!message || !sessionId) {
        throw ApiError.badRequest("message and sessionId are required");
    }

    const result = await ragService.chat(
        sessionId,
        message,
        req.user?._id.toString(),
        pageContext
    );

    res.status(200).json(ApiResponse.success(result, "Chat response"));
});

/**
 * @route   GET /api/v1/rag/sessions/:sessionId
 * @desc    Get chat session history
 * @access  Public (with session check) or Private
 */
export const getSession = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { sessionId } = req.params;

    if (!sessionId) {
        throw ApiError.badRequest("sessionId is required");
    }

    const session = await ragService.getSession(sessionId);

    if (!session) {
        throw ApiError.notFound("Session not found");
    }

    // Security check: if session has a user, only that user or admin can view it
    if (
        session.user &&
        req.user &&
        session.user.toString() !== req.user._id.toString() &&
        req.user.role !== "admin"
    ) {
        throw ApiError.forbidden("Access denied to this session");
    }

    res.status(200).json(ApiResponse.success(session, "Session details"));
});

/**
 * @route   POST /api/v1/rag/sessions/:sessionId/feedback
 * @desc    Submit satisfaction feedback for a chat session
 * @access  Public
 */
export const submitFeedback = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { sessionId } = req.params;
    const { rating } = req.body;

    if (!sessionId || rating === undefined) {
        throw ApiError.badRequest("sessionId and rating are required");
    }

    await ragService.submitFeedback(sessionId, Number(rating));

    res.status(200).json(ApiResponse.success(null, "Feedback submitted successfully"));
});

// ═══════════════════════════════════════════════════════════
// ADMIN ENDPOINTS
// ═══════════════════════════════════════════════════════════

/**
 * @route   POST /api/v1/admin/rag/ingest
 * @desc    Upload a document to the knowledge base
 * @access  Private (Admin)
 */
export const ingestDocument = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { title, content, sourceType, sourceId } = req.body;

    if (!title || !content || !sourceType) {
        throw ApiError.badRequest("title, content, and sourceType are required");
    }

    const result = await ragService.ingestDocument(
        title,
        content,
        sourceType,
        req.user!._id.toString(),
        sourceId
    );

    res.status(201).json(ApiResponse.created(result, "Document ingested successfully"));
});

/**
 * @route   POST /api/v1/admin/rag/sync
 * @desc    Trigger manual sync for products and policies
 * @access  Private (Admin)
 */
export const syncKnowledgeBase = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { type } = req.body; // 'products', 'policies', or 'all'

    let result = {};

    if (type === "products" || type === "all") {
        const productStats = await ragService.syncProductKnowledge();
        result = { ...result, products: productStats };
    }

    if (type === "policies" || type === "all") {
        await ragService.syncPolicies();
        result = { ...result, policies: "Synced" };
    }

    res.status(200).json(ApiResponse.success(result, "Sync completed"));
});

/**
 * @route   GET /api/v1/admin/rag/stats
 * @desc    Get RAG chatbot statistics
 * @access  Private (Admin)
 */
export const getStats = asyncHandler(async (_req: AuthRequest, res: Response) => {
    const stats = await ragService.getStats();
    res.status(200).json(ApiResponse.success(stats, "RAG statistics"));
});
