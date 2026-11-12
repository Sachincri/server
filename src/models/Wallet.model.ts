import mongoose, { Document, Schema } from 'mongoose';
import crypto from 'crypto';

export interface IWallet extends Document {
    user: mongoose.Types.ObjectId;
    balance: number;
    lifetimeEarnings: number;
    totalWithdrawn: number;
    pendingBalance: number; // Commission held until order is delivered
    isFrozen: boolean;
    frozenReason?: string;
    pin?: string; // Hashed 4-digit PIN for withdrawal security
    pinAttempts: number;
    pinLockedUntil?: Date;
    lastActivityAt: Date;
    version: number; // Optimistic concurrency control
    createdAt: Date;
    updatedAt: Date;
    verifyPin(candidatePin: string): boolean;
    setPin(pin: string): void;
}

const walletSchema = new Schema<IWallet>(
    {
        user: {
            type: Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            unique: true,
            index: true,
        },
        balance: {
            type: Number,
            default: 0,
            min: [0, 'Wallet balance cannot be negative'],
        },
        lifetimeEarnings: {
            type: Number,
            default: 0,
            min: 0,
        },
        totalWithdrawn: {
            type: Number,
            default: 0,
            min: 0,
        },
        pendingBalance: {
            type: Number,
            default: 0,
            min: 0,
        },
        isFrozen: {
            type: Boolean,
            default: false,
        },
        frozenReason: {
            type: String,
            default: '',
        },
        pin: {
            type: String,
            select: false, // Never expose PIN hash in queries
        },
        pinAttempts: {
            type: Number,
            default: 0,
        },
        pinLockedUntil: {
            type: Date,
        },
        lastActivityAt: {
            type: Date,
            default: Date.now,
        },
        version: {
            type: Number,
            default: 0,
        },
    },
    {
        timestamps: true,
        toJSON: {
            transform: (_doc, ret: Record<string, any>) => {
                delete ret.pin;
                delete ret.__v;
                return ret;
            },
        },
    }
);

// Hash PIN using HMAC-SHA256 with server secret
walletSchema.methods.setPin = function (this: IWallet, pin: string): void {
    const secret = process.env.WALLET_PIN_SECRET || process.env.JWT_SECRET || 'fallback-wallet-secret';
    this.pin = crypto.createHmac('sha256', secret).update(pin).digest('hex');
    this.pinAttempts = 0;
    this.pinLockedUntil = undefined;
};

walletSchema.methods.verifyPin = function (this: IWallet, candidatePin: string): boolean {
    if (!this.pin) return false;
    const secret = process.env.WALLET_PIN_SECRET || process.env.JWT_SECRET || 'fallback-wallet-secret';
    const hash = crypto.createHmac('sha256', secret).update(candidatePin).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(this.pin), Buffer.from(hash));
};

// Optimistic concurrency: increment version on every save
walletSchema.pre('save', function (next) {
    if (this.isModified('balance') || this.isModified('pendingBalance')) {
        this.version += 1;
        this.lastActivityAt = new Date();
    }
    next();
});

// Compound index for secure queries
walletSchema.index({ user: 1, isFrozen: 1 });
walletSchema.index({ balance: -1 }); // For leaderboard ranking

export default mongoose.model<IWallet>('Wallet', walletSchema);
