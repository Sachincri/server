import mongoose, { Document, Schema } from 'mongoose';
import crypto from 'crypto';

export interface IShareLink extends Document {
    user: mongoose.Types.ObjectId;
    product?: mongoose.Types.ObjectId;
    code: string; // Unique short code for the link (e.g., "aB3kQ9")
    type: 'product' | 'store'; // Share a specific product or the whole store
    clicks: number;
    uniqueClicks: number;
    purchases: number;
    totalRevenue: number;
    totalCommission: number;
    clickIPs: string[]; // Hashed IPs to count unique clicks
    isActive: boolean;
    expiresAt?: Date;
    createdAt: Date;
    updatedAt: Date;
}

const shareLinkSchema = new Schema<IShareLink>(
    {
        user: {
            type: Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true,
        },
        product: {
            type: Schema.Types.ObjectId,
            ref: 'Product',
            index: true,
        },
        code: {
            type: String,
            required: true,
        },
        type: {
            type: String,
            enum: ['product', 'store'],
            default: 'product',
        },
        clicks: {
            type: Number,
            default: 0,
            min: 0,
        },
        uniqueClicks: {
            type: Number,
            default: 0,
            min: 0,
        },
        purchases: {
            type: Number,
            default: 0,
            min: 0,
        },
        totalRevenue: {
            type: Number,
            default: 0,
            min: 0,
        },
        totalCommission: {
            type: Number,
            default: 0,
            min: 0,
        },
        clickIPs: {
            type: [String],
            default: [],
            select: false, // Never expose hashed IPs
        },
        isActive: {
            type: Boolean,
            default: true,
        },
        expiresAt: {
            type: Date,
        },
    },
    {
        timestamps: true,
    }
);

// Generate a cryptographically secure short code
shareLinkSchema.pre<IShareLink>('save', async function (next) {
    if (!this.isNew) return next();
    if (this.code) return next(); // Do not overwrite if code is explicitly set

    // Generate a 8-char URL-safe code
    let code: string;
    let exists = true;
    let attempts = 0;

    while (exists && attempts < 10) {
        code = crypto.randomBytes(6).toString('base64url').slice(0, 8);
        const found = await this.model('ShareLink').findOne({ code });
        if (!found) {
            exists = false;
            this.code = code;
        }
        attempts++;
    }

    if (exists) {
        // Fallback: use ObjectId-based code
        this.code = crypto.randomBytes(12).toString('base64url').slice(0, 12);
    }

    next();
});

// Indexes
shareLinkSchema.index({ user: 1, product: 1 }); // One link per user-product
shareLinkSchema.index({ code: 1 }, { unique: true }); // Fast code lookup
shareLinkSchema.index({ isActive: 1, expiresAt: 1 }); // Active link queries
shareLinkSchema.index({ purchases: -1 }); // Leaderboard sorting
shareLinkSchema.index({ totalRevenue: -1 }); // Revenue leaderboard

export default mongoose.model<IShareLink>('ShareLink', shareLinkSchema);
