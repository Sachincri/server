import mongoose, { Schema, Document } from "mongoose";

/**
 * Tracks user behavioral signals for the recommendation engine.
 * Each event represents a single interaction (view, cart, purchase, etc.)
 * with an implicit relevance weight that powers collaborative filtering.
 */
export interface IUserInteraction extends Document {
    user: mongoose.Types.ObjectId;
    product: mongoose.Types.ObjectId;
    eventType: "view" | "cart_add" | "cart_remove" | "wishlist" | "purchase" | "review" | "search_click";
    eventWeight: number;
    sessionId: string;
    metadata: {
        searchQuery?: string;
        referrer?: string;
        dwellTime?: number;
        scrollDepth?: number;
        device?: string;
    };
    createdAt: Date;
    updatedAt: Date;
}

/**
 * Implicit signal weights — higher = stronger purchase intent.
 * Used during collaborative filtering matrix construction.
 */
export const EVENT_WEIGHTS: Record<IUserInteraction["eventType"], number> = {
    view: 1,
    search_click: 2,
    wishlist: 3,
    cart_add: 4,
    cart_remove: -2,
    purchase: 5,
    review: 5,
};

const userInteractionSchema = new Schema<IUserInteraction>(
    {
        user: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        product: {
            type: Schema.Types.ObjectId,
            ref: "Product",
            required: true,
        },
        eventType: {
            type: String,
            enum: ["view", "cart_add", "cart_remove", "wishlist", "purchase", "review", "search_click"],
            required: true,
        },
        eventWeight: {
            type: Number,
            required: true,
        },
        sessionId: {
            type: String,
            required: true,
        },
        metadata: {
            searchQuery: { type: String },
            referrer: { type: String },
            dwellTime: { type: Number },
            scrollDepth: { type: Number },
            device: { type: String },
        },
    },
    { timestamps: true }
);

// Aggregation queries: fetch all interactions for a user (chronological)
userInteractionSchema.index({ user: 1, createdAt: -1 });

// Product popularity: count interactions per product by type
userInteractionSchema.index({ product: 1, eventType: 1 });

// User-Item pair lookup: fast check if a user has interacted with a product
userInteractionSchema.index({ user: 1, product: 1 });

// Session-level grouping
userInteractionSchema.index({ sessionId: 1, createdAt: 1 });

// Auto-expire after 90 days — keeps the collection lean
userInteractionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7776000 });

export default mongoose.model<IUserInteraction>("UserInteraction", userInteractionSchema);
