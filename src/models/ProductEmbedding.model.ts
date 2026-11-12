import mongoose, { Schema, Document } from "mongoose";

/**
 * Stores Gemini text-embedding-004 vectors (768d) for each product.
 * Used for content-based recommendations (cosine similarity between products)
 * and RAG retrieval. The textHash field prevents redundant re-embedding
 * when product data hasn't changed.
 */
export interface IProductEmbedding extends Document {
    product: mongoose.Types.ObjectId;
    embedding: number[];
    textHash: string;
    version: number;
    createdAt: Date;
    updatedAt: Date;
}

const productEmbeddingSchema = new Schema<IProductEmbedding>(
    {
        product: {
            type: Schema.Types.ObjectId,
            ref: "Product",
            required: true,
            unique: true,
        },
        embedding: {
            type: [Number],
            required: true,
        },
        textHash: {
            type: String,
            required: true,
        },
        version: {
            type: Number,
            default: 1,
        },
    },
    { timestamps: true }
);

productEmbeddingSchema.index({ product: 1 }, { unique: true });

export default mongoose.model<IProductEmbedding>("ProductEmbedding", productEmbeddingSchema);
