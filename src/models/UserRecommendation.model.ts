import mongoose, { Schema, Document } from "mongoose";

/**
 * Pre-computed recommendation cache per user.
 * Built by the collaborative filtering cron job (every 6 hours).
 * Serves as a fast-lookup cache so real-time API calls don't need
 * to recompute the full user-item similarity matrix.
 */
export interface IUserRecommendation extends Document {
    user: mongoose.Types.ObjectId;
    recommendations: {
        product: mongoose.Types.ObjectId;
        score: number;
        strategy: "collaborative" | "content" | "trending" | "hybrid";
        reason: string;
    }[];
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
}

const userRecommendationSchema = new Schema<IUserRecommendation>(
    {
        user: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true,
            unique: true,
        },
        recommendations: [
            {
                product: {
                    type: Schema.Types.ObjectId,
                    ref: "Product",
                    required: true,
                },
                score: {
                    type: Number,
                    required: true,
                    min: 0,
                    max: 1,
                },
                strategy: {
                    type: String,
                    enum: ["collaborative", "content", "trending", "hybrid"],
                    required: true,
                },
                reason: {
                    type: String,
                    default: "",
                },
            },
        ],
        expiresAt: {
            type: Date,
            required: true,
        },
    },
    { timestamps: true }
);

userRecommendationSchema.index({ user: 1 }, { unique: true });

// TTL index: MongoDB auto-deletes documents after expiresAt
userRecommendationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model<IUserRecommendation>("UserRecommendation", userRecommendationSchema);
