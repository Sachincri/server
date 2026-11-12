import mongoose, { Document, Schema } from 'mongoose';

export interface IContestEntry {
    user: mongoose.Types.ObjectId;
    shareLink: mongoose.Types.ObjectId;
    qualifiedOrders: number;
    qualifiedRevenue: number;
    enteredAt: Date;
}

export interface IContestPrize {
    rank: number;
    title: string;
    amount: number;
    prizeImage?: string;
}

export interface IShareContest extends Document {
    title: string;
    description: string;
    // Target configuration
    targetOrders: number; // e.g., 100 orders to complete the contest
    minPurchaseAmount: number; // e.g., ₹2000 minimum per order to qualify
    winnerCount: number; // How many winners admin wants
    // Dynamic prize details per rank (e.g., Rank 1: Bat + Image, Rank 2: ..., etc.)
    prizes: IContestPrize[];
    // Prize configuration
    prizeType: 'fixed' | 'percentage'; // Fixed amount or % of their generated revenue
    prizeAmount: number; // Fixed amount per winner OR percentage
    // Status tracking
    status: 'draft' | 'active' | 'completed' | 'cancelled';
    selectionMethod: 'weighted_random' | 'leaderboard'; // weighted_random: entries = lottery tickets
    totalQualifiedOrders: number; // Running counter across all participants
    // Entries (leaderboard participants)
    entries: IContestEntry[];
    // Winners (selected after contest completes)
    winners: {
        user: mongoose.Types.ObjectId;
        rank: number;
        prize: number;
        prizeTitle?: string;
        prizeImage?: string;
        winningTickets?: number;
        winProbability?: string;
        drawMethod?: string;
        paidAt?: Date;
    }[];
    // Timing
    startDate: Date;
    endDate: Date;
    completedAt?: Date;
    createdBy: mongoose.Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}

const contestEntrySchema = new Schema<IContestEntry>(
    {
        user: {
            type: Schema.Types.ObjectId,
            ref: 'User',
            required: true,
        },
        shareLink: {
            type: Schema.Types.ObjectId,
            ref: 'ShareLink',
            required: true,
        },
        qualifiedOrders: {
            type: Number,
            default: 0,
            min: 0,
        },
        qualifiedRevenue: {
            type: Number,
            default: 0,
            min: 0,
        },
        enteredAt: {
            type: Date,
            default: Date.now,
        },
    },
    { _id: true }
);

const contestPrizeSchema = new Schema<IContestPrize>(
    {
        rank: {
            type: Number,
            required: true,
            min: 1,
        },
        title: {
            type: String,
            required: true,
            trim: true,
        },
        amount: {
            type: Number,
            required: true,
            default: 0,
            min: 0,
        },
        prizeImage: {
            type: String,
            default: '',
        },
    },
    { _id: false }
);

const shareContestSchema = new Schema<IShareContest>(
    {
        title: {
            type: String,
            required: [true, 'Contest title is required'],
            trim: true,
            maxlength: [200, 'Title cannot exceed 200 characters'],
        },
        description: {
            type: String,
            default: '',
            maxlength: [2000, 'Description cannot exceed 2000 characters'],
        },
        targetOrders: {
            type: Number,
            required: [true, 'Target orders count is required'],
            min: [1, 'Target must be at least 1'],
        },
        minPurchaseAmount: {
            type: Number,
            required: [true, 'Minimum purchase amount is required'],
            min: [0, 'Minimum purchase amount cannot be negative'],
        },
        winnerCount: {
            type: Number,
            required: [true, 'Winner count is required'],
            min: [1, 'At least 1 winner required'],
        },
        prizes: {
            type: [contestPrizeSchema],
            default: [],
        },
        prizeType: {
            type: String,
            enum: ['fixed', 'percentage'],
            default: 'fixed',
        },
        prizeAmount: {
            type: Number,
            required: [true, 'Prize amount is required'],
            min: [0, 'Prize amount cannot be negative'],
        },
        status: {
            type: String,
            enum: ['draft', 'active', 'completed', 'cancelled'],
            default: 'draft',
        },
        selectionMethod: {
            type: String,
            enum: ['weighted_random', 'leaderboard'],
            default: 'weighted_random',
        },
        totalQualifiedOrders: {
            type: Number,
            default: 0,
            min: 0,
        },
        entries: [contestEntrySchema],
        winners: [
            {
                user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
                rank: { type: Number, required: true },
                prize: { type: Number, required: true },
                prizeTitle: { type: String, default: '' },
                prizeImage: { type: String, default: '' },
                winningTickets: { type: Number, default: 1 },
                winProbability: { type: String, default: '' },
                drawMethod: { type: String, default: 'weighted_random' },
                paidAt: { type: Date },
            },
        ],
        startDate: {
            type: Date,
            required: [true, 'Start date is required'],
        },
        endDate: {
            type: Date,
            required: [true, 'End date is required'],
        },
        completedAt: {
            type: Date,
        },
        createdBy: {
            type: Schema.Types.ObjectId,
            ref: 'User',
            required: true,
        },
    },
    {
        timestamps: true,
    }
);

// Indexes
shareContestSchema.index({ status: 1, startDate: 1, endDate: 1 }); // Active contests
shareContestSchema.index({ 'entries.user': 1 }); // Find user's contests
shareContestSchema.index({ totalQualifiedOrders: -1 }); // Contest progress sort

export default mongoose.model<IShareContest>('ShareContest', shareContestSchema);
