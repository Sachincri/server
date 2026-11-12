import { Response } from "express";
import { AuthRequest } from "../types";
import asyncHandler from "../middleware/asyncHandler";
import RecommendationService from "../services/recommendation.service";
import ApiResponse from "../utils/response";
import ApiError from "../utils/apiError";

const recommendationService = new RecommendationService();

/**
 * @route   POST /api/v1/recommendations/track
 * @desc    Manually track a user interaction event
 * @access  Private (authenticated users)
 */
export const trackEvent = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { productId, eventType, sessionId, metadata } = req.body;

    if (!productId || !eventType) {
        throw ApiError.badRequest("productId and eventType are required");
    }

    await recommendationService.trackEvent(
        req.user!._id.toString(),
        productId,
        eventType,
        sessionId || "manual",
        metadata || {}
    );

    res.status(200).json(ApiResponse.success(null, "Event tracked"));
});

/**
 * @route   GET /api/v1/recommendations/for-you
 * @desc    Get personalized "For You" recommendations
 * @access  Private
 */
export const getForYou = asyncHandler(async (req: AuthRequest, res: Response) => {
    const limit = parseInt(req.query.limit as string) || 12;
    const currentProductId = req.query.currentProductId as string;

    const recommendations = await recommendationService.getRecommendations(
        req.user!._id.toString(),
        { currentProductId, limit }
    );

    // Populate product details
    const Product = require("../models/Product.model").default;
    const productIds = recommendations.map((r) => r.productId);
    const products = await Product.find({ _id: { $in: productIds }, isActive: true })
        .populate("category", "name")
        .populate("brand", "name")
        .lean();

    const productMap = new Map(products.map((p: any) => [p._id.toString(), p]));

    const enrichedResults = recommendations
        .filter((r) => productMap.has(r.productId))
        .map((r) => ({
            ...r,
            product: productMap.get(r.productId),
        }));

    res.status(200).json(ApiResponse.success(enrichedResults, "Personalized recommendations"));
});

/**
 * @route   GET /api/v1/recommendations/similar/:productId
 * @desc    Get products similar to a given product
 * @access  Public
 */
export const getSimilar = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { productId } = req.params;
    const limit = parseInt(req.query.limit as string) || 8;

    if (!productId) {
        throw ApiError.badRequest("productId is required");
    }

    const similar = await recommendationService.getSimilarProducts(productId, limit);

    // Populate product details
    const Product = require("../models/Product.model").default;
    const productIds = similar.map((r) => r.productId);
    const products = await Product.find({ _id: { $in: productIds }, isActive: true })
        .populate("category", "name")
        .populate("brand", "name")
        .lean();

    const productMap = new Map(products.map((p: any) => [p._id.toString(), p]));

    const enrichedResults = similar
        .filter((r) => productMap.has(r.productId))
        .map((r) => ({
            ...r,
            product: productMap.get(r.productId),
        }));

    res.status(200).json(ApiResponse.success(enrichedResults, "Similar products"));
});

/**
 * @route   GET /api/v1/recommendations/trending
 * @desc    Get globally trending products
 * @access  Public
 */
export const getTrending = asyncHandler(async (req: AuthRequest, res: Response) => {
    const limit = parseInt(req.query.limit as string) || 12;

    const trending = await recommendationService.getTrendingProducts(limit);

    // Populate product details
    const Product = require("../models/Product.model").default;
    const productIds = trending.map((r) => r.productId);
    const products = await Product.find({ _id: { $in: productIds }, isActive: true })
        .populate("category", "name")
        .populate("brand", "name")
        .lean();

    const productMap = new Map(products.map((p: any) => [p._id.toString(), p]));

    const enrichedResults = trending
        .filter((r) => productMap.has(r.productId))
        .map((r) => ({
            ...r,
            product: productMap.get(r.productId),
        }));

    res.status(200).json(ApiResponse.success(enrichedResults, "Trending products"));
});

/**
 * @route   GET /api/v1/recommendations/frequently-bought/:productId
 * @desc    Get "Frequently Bought Together" products
 * @access  Public
 */
export const getFrequentlyBought = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { productId } = req.params;
    const limit = parseInt(req.query.limit as string) || 4;

    if (!productId) {
        throw ApiError.badRequest("productId is required");
    }

    const fbt = await recommendationService.getFrequentlyBoughtTogether(productId, limit);

    // Populate product details
    const Product = require("../models/Product.model").default;
    const productIds = fbt.map((r) => r.productId);
    const products = await Product.find({ _id: { $in: productIds }, isActive: true })
        .populate("category", "name")
        .populate("brand", "name")
        .lean();

    const productMap = new Map(products.map((p: any) => [p._id.toString(), p]));

    const enrichedResults = fbt
        .filter((r) => productMap.has(r.productId))
        .map((r) => ({
            ...r,
            product: productMap.get(r.productId),
        }));

    res.status(200).json(ApiResponse.success(enrichedResults, "Frequently bought together"));
});
