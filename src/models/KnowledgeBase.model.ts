import mongoose, { Schema, Document } from "mongoose";

/**
 * Stores source documents and their chunks for the RAG pipeline.
 * Documents are ingested from policies, FAQs, product catalogs, and custom uploads.
 * Each document is split into chunks, embedded, and indexed in the vector DB.
 */
export interface IKnowledgeDocument extends Document {
    title: string;
    sourceType: "policy" | "faq" | "product" | "guide" | "custom";
    sourceId?: string;
    originalContent: string;
    chunks: {
        chunkId: string;
        content: string;
        metadata: {
            position: number;
            tokenCount: number;
            heading?: string;
        };
    }[];
    status: "pending" | "processing" | "indexed" | "error";
    errorMessage?: string;
    lastSyncedAt?: Date;
    version: number;
    createdBy?: mongoose.Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}

const knowledgeDocumentSchema = new Schema<IKnowledgeDocument>(
    {
        title: {
            type: String,
            required: [true, "Document title is required"],
            trim: true,
        },
        sourceType: {
            type: String,
            enum: ["policy", "faq", "product", "guide", "custom"],
            required: true,
        },
        sourceId: {
            type: String,
            sparse: true,
        },
        originalContent: {
            type: String,
            required: [true, "Document content is required"],
        },
        chunks: [
            {
                chunkId: { type: String, required: true },
                content: { type: String, required: true },
                metadata: {
                    position: { type: Number, required: true },
                    tokenCount: { type: Number },
                    heading: { type: String },
                },
            },
        ],
        status: {
            type: String,
            enum: ["pending", "processing", "indexed", "error"],
            default: "pending",
        },
        errorMessage: { type: String },
        lastSyncedAt: { type: Date },
        version: { type: Number, default: 1 },
        createdBy: {
            type: Schema.Types.ObjectId,
            ref: "User",
        },
    },
    { timestamps: true }
);

// Filter by source type and indexing status
knowledgeDocumentSchema.index({ sourceType: 1, status: 1 });

// Lookup by external source ID (e.g., Product ObjectId)
knowledgeDocumentSchema.index({ sourceId: 1 }, { sparse: true });

// Find documents by chunk ID for citation lookups
knowledgeDocumentSchema.index({ "chunks.chunkId": 1 });

// Full-text index for sparse keyword search / BM25 matching
knowledgeDocumentSchema.index(
    {
        title: "text",
        originalContent: "text",
        "chunks.content": "text",
    },
    {
        weights: {
            title: 5,
            "chunks.content": 3,
            originalContent: 1,
        },
        name: "KnowledgeTextIndex",
    }
);

export default mongoose.model<IKnowledgeDocument>("KnowledgeDocument", knowledgeDocumentSchema);
