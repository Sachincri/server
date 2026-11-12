import mongoose, { Document, Schema } from 'mongoose';

export interface IWalletTransaction extends Document {
    wallet: mongoose.Types.ObjectId;
    user: mongoose.Types.ObjectId;
    type: 'commission' | 'withdrawal' | 'bonus' | 'refund' | 'admin_credit' | 'admin_debit' | 'contest_reward';
    amount: number;
    balanceBefore: number;
    balanceAfter: number;
    status: 'pending' | 'completed' | 'failed' | 'reversed';
    description: string;
    // Reference tracking
    referenceType?: 'order' | 'share_link' | 'contest' | 'manual';
    referenceId?: mongoose.Types.ObjectId;
    shareLink?: mongoose.Types.ObjectId;
    order?: mongoose.Types.ObjectId;
    // Security metadata
    ipAddress?: string;
    userAgent?: string;
    txHash: string; // Unique transaction hash for idempotency
    createdAt: Date;
    updatedAt: Date;
}

const walletTransactionSchema = new Schema<IWalletTransaction>(
    {
        wallet: {
            type: Schema.Types.ObjectId,
            ref: 'Wallet',
            required: true,
            index: true,
        },
        user: {
            type: Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true,
        },
        type: {
            type: String,
            enum: ['commission', 'withdrawal', 'bonus', 'refund', 'admin_credit', 'admin_debit', 'contest_reward'],
            required: true,
        },
        amount: {
            type: Number,
            required: true,
        },
        balanceBefore: {
            type: Number,
            required: true,
        },
        balanceAfter: {
            type: Number,
            required: true,
        },
        status: {
            type: String,
            enum: ['pending', 'completed', 'failed', 'reversed'],
            default: 'completed',
        },
        description: {
            type: String,
            required: true,
            maxlength: 500,
        },
        referenceType: {
            type: String,
            enum: ['order', 'share_link', 'contest', 'manual'],
        },
        referenceId: {
            type: Schema.Types.ObjectId,
        },
        shareLink: {
            type: Schema.Types.ObjectId,
            ref: 'ShareLink',
        },
        order: {
            type: Schema.Types.ObjectId,
            ref: 'Order',
        },
        ipAddress: {
            type: String,
        },
        userAgent: {
            type: String,
        },
        txHash: {
            type: String,
            required: true,
            unique: true, // Idempotency key — prevents duplicate transactions
            index: true,
        },
    },
    {
        timestamps: true,
    }
);

// Indexes for fast lookups
walletTransactionSchema.index({ user: 1, createdAt: -1 }); // User transaction history
walletTransactionSchema.index({ type: 1, status: 1, createdAt: -1 }); // Admin analytics
walletTransactionSchema.index({ order: 1 }); // Find commission by order
walletTransactionSchema.index({ shareLink: 1 }); // Find transactions by share link

export default mongoose.model<IWalletTransaction>('WalletTransaction', walletTransactionSchema);
