import mongoose, { Schema, Document } from "mongoose";

/**
 * Persistent conversation memory for the RAG chatbot.
 * Stores full message history with source citations, tool call results,
 * detected context (product/order being discussed), and satisfaction ratings.
 */
export interface IChatSession extends Document {
    user?: mongoose.Types.ObjectId;
    sessionId: string;
    channel: "web" | "mobile" | "whatsapp";
    messages: {
        role: "user" | "assistant" | "system";
        content: string;
        sources?: {
            documentTitle: string;
            chunkId: string;
            relevanceScore: number;
        }[];
        toolCalls?: {
            name: string;
            result: any;
        }[];
        timestamp: Date;
    }[];
    context: {
        currentProductId?: string;
        currentOrderId?: string;
        intent?: string;
        sentiment?: "positive" | "neutral" | "negative";
    };
    status: "active" | "resolved" | "escalated";
    satisfaction?: number;
    resolvedAt?: Date;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
}

const chatSessionSchema = new Schema<IChatSession>(
    {
        user: {
            type: Schema.Types.ObjectId,
            ref: "User",
        },
        sessionId: {
            type: String,
            required: true,
        },
        channel: {
            type: String,
            enum: ["web", "mobile", "whatsapp"],
            default: "web",
        },
        messages: [
            {
                role: {
                    type: String,
                    enum: ["user", "assistant", "system"],
                    required: true,
                },
                content: {
                    type: String,
                    required: true,
                },
                sources: [
                    {
                        documentTitle: { type: String },
                        chunkId: { type: String },
                        relevanceScore: { type: Number },
                    },
                ],
                toolCalls: [
                    {
                        name: { type: String },
                        result: { type: Schema.Types.Mixed },
                    },
                ],
                timestamp: {
                    type: Date,
                    default: Date.now,
                },
            },
        ],
        context: {
            currentProductId: { type: String },
            currentOrderId: { type: String },
            intent: { type: String },
            sentiment: {
                type: String,
                enum: ["positive", "neutral", "negative"],
            },
        },
        status: {
            type: String,
            enum: ["active", "resolved", "escalated"],
            default: "active",
        },
        satisfaction: {
            type: Number,
            min: 1,
            max: 5,
        },
        resolvedAt: { type: Date },
        expiresAt: {
            type: Date,
            required: true,
        },
    },
    { timestamps: true }
);

// User's chat history
chatSessionSchema.index({ user: 1, createdAt: -1 });

// Session lookup (anonymous + authenticated)
chatSessionSchema.index({ sessionId: 1 });

// Admin dashboard: filter by status
chatSessionSchema.index({ status: 1, createdAt: -1 });

// Auto-expire sessions after 30 days
chatSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model<IChatSession>("ChatSession", chatSessionSchema);
