import { Response, NextFunction } from "express";
import { AuthRequest } from "../types";
import RecommendationService from "../services/recommendation.service";
import logger from "../utils/logger";

const recommendationService = new RecommendationService();

/**
 * Middleware to automatically track user behavioral events.
 *
 * Attaches to specific route patterns and logs interactions
 * without blocking the response. Events are fire-and-forget.
 *
 * Tracked events:
 *  - Product page view (GET /products/:slug)
 *  - Cart add (POST /cart)
 *  - Cart remove (DELETE /cart/:id)
 *  - Wishlist add (POST /wishlist)
 *  - Search click (GET /products with ?search= and specific product view after)
 */
export const trackProductView = (req: AuthRequest, res: Response, next: NextFunction) => {
    // Fire-and-forget: track after response is sent
    res.on("finish", () => {
        if (res.statusCode >= 200 && res.statusCode < 300 && req.user?._id) {
            const productId = (req as any)._trackedProductId;
            if (!productId) return;

            const sessionId = req.cookies?.sessionId || req.headers["x-session-id"] || "anonymous";
            const referrer = req.headers.referer || req.query.ref || "";
            const device = /mobile|android|iphone/i.test(req.headers["user-agent"] || "")
                ? "mobile"
                : "desktop";

            recommendationService
                .trackEvent(
                    req.user._id.toString(),
                    productId,
                    "view",
                    sessionId as string,
                    {
                        referrer: referrer as string,
                        device,
                        searchQuery: req.query.search as string,
                    }
                )
                .catch((err) => logger.error(`Track view failed: ${err.message}`));
        }
    });
    next();
};

/**
 * Track cart add events.
 * Attach this middleware to POST /cart route.
 */
export const trackCartAdd = (req: AuthRequest, res: Response, next: NextFunction) => {
    res.on("finish", () => {
        if (res.statusCode >= 200 && res.statusCode < 300 && req.user?._id && req.body?.productId) {
            const sessionId = req.cookies?.sessionId || req.headers["x-session-id"] || "anonymous";

            recommendationService
                .trackEvent(
                    req.user._id.toString(),
                    req.body.productId,
                    "cart_add",
                    sessionId as string,
                    { device: /mobile|android|iphone/i.test(req.headers["user-agent"] || "") ? "mobile" : "desktop" }
                )
                .catch((err) => logger.error(`Track cart_add failed: ${err.message}`));
        }
    });
    next();
};

/**
 * Track wishlist add events.
 */
export const trackWishlistAdd = (req: AuthRequest, res: Response, next: NextFunction) => {
    res.on("finish", () => {
        if (res.statusCode >= 200 && res.statusCode < 300 && req.user?._id && req.body?.productId) {
            const sessionId = req.cookies?.sessionId || req.headers["x-session-id"] || "anonymous";

            recommendationService
                .trackEvent(
                    req.user._id.toString(),
                    req.body.productId,
                    "wishlist",
                    sessionId as string,
                    {}
                )
                .catch((err) => logger.error(`Track wishlist failed: ${err.message}`));
        }
    });
    next();
};

/**
 * Track purchase events for all items in an order.
 * Called after successful order creation.
 */
export const trackPurchase = async (
    userId: string,
    orderItems: { product: string }[],
    sessionId: string = "purchase"
): Promise<void> => {
    try {
        for (const item of orderItems) {
            await recommendationService.trackEvent(
                userId,
                item.product.toString(),
                "purchase",
                sessionId,
                {}
            );
        }
    } catch (err: any) {
        logger.error(`Track purchase failed: ${err.message}`);
    }
};
