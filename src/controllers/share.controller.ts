import { Response } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import asyncHandler from '../middleware/asyncHandler';
import { AuthRequest } from '../types';
import ApiError from '../utils/apiError';
import ApiResponse from '../utils/response';
import Wallet from '../models/Wallet.model';
import WalletTransaction from '../models/WalletTransaction.model';
import ShareLink from '../models/ShareLink.model';
import ShareContest from '../models/ShareContest.model';
import Settings from '../models/Settings.model';
import Order from '../models/Order.model';
import Product from '../models/Product.model';
import User from '../models/User.model';
import {
    computeLeaderboardPeriodRange,
    escapeRegex,
    isOrderWithinContestWindow,
    normalizeWalletAdjustType,
} from '../utils/shareHelpers';

// ─────────────────────────────────────────────────────────────────────
// HELPER: Generate idempotent transaction hash
// ─────────────────────────────────────────────────────────────────────
function generateTxHash(userId: string, type: string, refId: string, amount: number): string {
    const data = `${userId}:${type}:${refId}:${amount}:${Date.now()}`;
    return crypto.createHash('sha256').update(data).digest('hex').slice(0, 32);
}

// ─────────────────────────────────────────────────────────────────────
// HELPER: Get or create wallet for user (atomic)
// ─────────────────────────────────────────────────────────────────────
async function getOrCreateWallet(userId: mongoose.Types.ObjectId | string) {
    let wallet = await Wallet.findOne({ user: userId });
    if (!wallet) {
        wallet = await Wallet.create({ user: userId });
    }
    return wallet;
}

// ─────────────────────────────────────────────────────────────────────
// HELPER: Get or create default store share link for user
// ─────────────────────────────────────────────────────────────────────
export async function getOrCreateDefaultStoreShareLink(userId: mongoose.Types.ObjectId | string) {
    const userObjId = typeof userId === 'string' ? new mongoose.Types.ObjectId(userId) : userId;

    let shareLink = await ShareLink.findOne({
        user: userObjId,
        type: 'store',
        isActive: true,
    });

    if (shareLink) {
        return shareLink;
    }

    const rawSuffix = String(userObjId).slice(-6).toUpperCase();
    let preferredCode = `REF${rawSuffix}`;

    const codeConflict = await ShareLink.findOne({ code: preferredCode });
    if (codeConflict && String(codeConflict.user) !== String(userObjId)) {
        preferredCode = `REF${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    }

    try {
        shareLink = await ShareLink.create({
            user: userObjId,
            type: 'store',
            code: preferredCode,
            isActive: true,
        });
    } catch (err: any) {
        if (err.code === 11000) {
            shareLink = await ShareLink.findOne({ user: userObjId, type: 'store', isActive: true });
            if (!shareLink) {
                shareLink = await ShareLink.create({
                    user: userObjId,
                    type: 'store',
                    code: `REF${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
                    isActive: true,
                });
            }
        } else {
            throw err;
        }
    }

    await getOrCreateWallet(userObjId);
    return shareLink;
}

// ─────────────────────────────────────────────────────────────────────
// HELPER: Get share settings from Settings model
// ─────────────────────────────────────────────────────────────────────
async function getShareSettings() {
    const settings = await Settings.findOne().lean();
    return {
        shareEnabled: (settings as any)?.shareEnabled ?? true,
        shareCommissionRate: (settings as any)?.shareCommissionRate ?? 5, // 5% default
        shareMinPurchaseForLeaderboard: (settings as any)?.shareMinPurchaseForLeaderboard ?? 2000,
        shareCommissionType: (settings as any)?.shareCommissionType ?? 'percentage',
        shareFixedCommission: (settings as any)?.shareFixedCommission ?? 50,
        shareLinkExpiryDays: (settings as any)?.shareLinkExpiryDays ?? 30,
        shareMaxLinksPerUser: (settings as any)?.shareMaxLinksPerUser ?? 50,
        shareCommissionOnDelivery: (settings as any)?.shareCommissionOnDelivery ?? true,
        shareReturnPolicyDays: (settings as any)?.shareReturnPolicyDays ?? 7,
    };
}

// ═══════════════════════════════════════════════════════════════════════
//  SHARE LINK APIs
// ═══════════════════════════════════════════════════════════════════════

/**
 * @route   POST /api/v1/share/link
 * @desc    Generate a share link for a product
 * @access  Protected (any logged in user)
 */
export const createShareLink = asyncHandler(
    async (req: AuthRequest, res: Response): Promise<void> => {
        const userId = req.user!._id;
        const { productId, customCode } = req.body;
        const type: 'product' | 'store' = req.body.type || (productId ? 'product' : 'store');

        const settings = await getShareSettings();
        if (!settings.shareEnabled) {
            throw ApiError.badRequest('Share feature is currently disabled');
        }

        let codeToUse: string | undefined = undefined;
        if (customCode) {
            const cleanCode = String(customCode).trim().toUpperCase();
            if (!/^[A-Z0-9_-]{3,20}$/.test(cleanCode)) {
                throw ApiError.badRequest('Custom code must be 3-20 alphanumeric characters');
            }
            const existingCode = await ShareLink.findOne({ code: cleanCode });
            if (existingCode) {
                if (String(existingCode.user) === String(userId)) {
                    const base = process.env.FRONTEND_URL || 'http://localhost:3000';
                    const existingUrl =
                        existingCode.type === 'product' && existingCode.product
                            ? `${base}/product/${existingCode.product}?ref=${existingCode.code}`
                            : `${base}/?ref=${existingCode.code}`;
                    res.status(200).json(
                        ApiResponse.success({
                            shareLink: existingCode,
                            shareUrl: existingUrl,
                        }, 'Existing share link found')
                    );
                    return;
                }
                throw ApiError.badRequest('This referral code is already taken. Please choose another.');
            }
            codeToUse = cleanCode;
        }

        if (type === 'store' && !codeToUse) {
            const existingStoreLink = await getOrCreateDefaultStoreShareLink(userId);
            res.status(200).json(
                ApiResponse.success({
                    shareLink: existingStoreLink,
                    shareUrl: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/?ref=${existingStoreLink.code}`,
                }, 'Store share link retrieved')
            );
            return;
        }

        // Validate product exists (for product links)
        if (type === 'product') {
            if (!productId) throw ApiError.badRequest('Product ID is required for product share links');
            const product = await Product.findById(productId);
            if (!product || !product.isActive) {
                throw ApiError.notFound('Product not found or inactive');
            }
        }

        // Check max links limit
        const userLinkCount = await ShareLink.countDocuments({ user: userId, isActive: true });
        if (userLinkCount >= settings.shareMaxLinksPerUser) {
            throw ApiError.badRequest(`Maximum ${settings.shareMaxLinksPerUser} active share links allowed`);
        }

        // Check if user already has an active link for this product
        if (type === 'product' && productId && !codeToUse) {
            const existingLink = await ShareLink.findOne({
                user: userId,
                product: productId,
                isActive: true,
            });
            if (existingLink) {
                res.status(200).json(
                    ApiResponse.success({
                        shareLink: existingLink,
                        shareUrl: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/product/${productId}?ref=${existingLink.code}`,
                    }, 'Existing share link found')
                );
                return;
            }
        }

        // Create new share link
        const expiresAt = settings.shareLinkExpiryDays > 0
            ? new Date(Date.now() + settings.shareLinkExpiryDays * 24 * 60 * 60 * 1000)
            : undefined;

        const shareLink = await ShareLink.create({
            user: userId,
            product: type === 'product' ? productId : undefined,
            type,
            code: codeToUse,
            expiresAt,
        });

        // Ensure user has a wallet
        await getOrCreateWallet(userId);

        const baseUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
        const shareUrl = type === 'store'
            ? `${baseUrl}/?ref=${shareLink.code}`
            : `${baseUrl}/product/${productId}?ref=${shareLink.code}`;

        res.status(201).json(
            ApiResponse.created({
                shareLink,
                shareUrl,
            }, 'Share link created successfully')
        );
    }
);

/**
 * @route   GET /api/v1/share/link/:code
 * @desc    Resolve a share link (track click and redirect info)
 * @access  Public
 */
export const resolveShareLink = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const { code } = req.params;

        const shareLink = await ShareLink.findOne({ code, isActive: true }).select('+clickIPs');
        if (!shareLink) {
            throw ApiError.notFound('Share link not found or expired');
        }

        // Check expiry
        if (shareLink.expiresAt && shareLink.expiresAt < new Date()) {
            shareLink.isActive = false;
            await shareLink.save();
            throw ApiError.badRequest('This share link has expired');
        }

        // Track click with IP hashing for uniqueness
        const rawIP = req.ip || req.headers['x-forwarded-for'] as string || 'unknown';
        const hashedIP = crypto.createHash('sha256').update(rawIP + process.env.JWT_SECRET).digest('hex');

        shareLink.clicks += 1;
        if (!shareLink.clickIPs.includes(hashedIP)) {
            shareLink.clickIPs.push(hashedIP);
            shareLink.uniqueClicks += 1;
        }
        await shareLink.save();

        // Return product/store info for frontend redirect
        let redirectData: any = { type: shareLink.type, code: shareLink.code };
        if (shareLink.type === 'product' && shareLink.product) {
            const product = await Product.findById(shareLink.product)
                .select('name slug images thumbnail sellingPrice maximumRetailPrice discount');
            redirectData.product = product;
        }

        res.status(200).json(
            ApiResponse.success({
                ...redirectData,
                referrerCode: shareLink.code, // Frontend stores this in cookie/localStorage
            }, 'Share link resolved')
        );
    }
);

/**
 * @route   GET /api/v1/share/my-links
 * @desc    Get all share links for logged-in user
 * @access  Protected
 */
export const getMyShareLinks = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const userId = req.user!._id;

        // Ensure user has at least their default store share link
        await getOrCreateDefaultStoreShareLink(userId);

        const page = parseInt(req.query.page as string) || 1;
        const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
        const skip = (page - 1) * limit;

        const [links, total] = await Promise.all([
            ShareLink.find({ user: userId })
                .populate('product', 'name slug images thumbnail sellingPrice')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            ShareLink.countDocuments({ user: userId }),
        ]);

        res.status(200).json(
            ApiResponse.success({
                links,
                pagination: {
                    page,
                    limit,
                    total,
                    pages: Math.ceil(total / limit),
                },
            }, 'Share links retrieved')
        );
    }
);

/**
 * @route   DELETE /api/v1/share/link/:id
 * @desc    Deactivate a share link
 * @access  Protected
 */
export const deactivateShareLink = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const userId = req.user!._id;
        const link = await ShareLink.findOne({ _id: req.params.id, user: userId });

        if (!link) throw ApiError.notFound('Share link not found');

        link.isActive = false;
        await link.save();

        res.status(200).json(
            ApiResponse.success(null, 'Share link deactivated')
        );
    }
);

// ═══════════════════════════════════════════════════════════════════════
//  COMMISSION PROCESSING (called after order is placed/delivered)
// ═══════════════════════════════════════════════════════════════════════

/**
 * Internal logic for processing commission for an order
 */
export async function processCommissionInternal(
    orderId: string | mongoose.Types.ObjectId,
    shareCode: string,
    metadata?: { ip?: string; userAgent?: string }
): Promise<{ commission: number; status: string; walletBalance: number } | null> {
    const settings = await getShareSettings();
    if (!settings.shareEnabled) {
        return null;
    }

    const order = await Order.findById(orderId);
    if (!order) return null;

    const trimmedCode = String(shareCode || '').trim();
    if (!trimmedCode) return null;

    // 1. Try finding active share link directly (case-insensitive, escaped regex)
    let shareLink = await ShareLink.findOne({
        code: { $regex: new RegExp(`^${escapeRegex(trimmedCode)}$`, 'i') },
        isActive: true,
    });

    // Reject expired product links cleanly
    if (shareLink && shareLink.expiresAt && shareLink.expiresAt < new Date()) {
        shareLink.isActive = false;
        await shareLink.save();
        shareLink = null;
    }

    // 2. If not found, resolve derived code (e.g. REF<userSuffix> or userId)
    if (!shareLink) {
        if (trimmedCode.toUpperCase().startsWith('REF')) {
            const suffix = trimmedCode.slice(3).trim().toUpperCase();
            if (suffix.length === 6 && /^[0-9A-F]{6}$/.test(suffix)) {
                const [matchedUser] = await User.aggregate([
                    {
                        $project: {
                            suffix: {
                                $toUpper: { $substrBytes: [{ $toString: '$_id' }, 18, 6] },
                            },
                        },
                    },
                    { $match: { suffix } },
                    { $limit: 1 },
                ]);
                if (matchedUser) {
                    shareLink = await getOrCreateDefaultStoreShareLink(matchedUser._id);
                }
            }
        } else if (mongoose.Types.ObjectId.isValid(trimmedCode)) {
            const matchedUser = await User.findById(trimmedCode).select('_id').lean();
            if (matchedUser) {
                shareLink = await getOrCreateDefaultStoreShareLink(matchedUser._id);
            }
        }
    }

    if (!shareLink) return null;

    // Prevent self-referral fraud
    if (shareLink.user.toString() === order.user.toString()) {
        return null;
    }

    // Check if commission already processed for this order (any active/pending commission by order)
    const existingTx = await WalletTransaction.findOne({
        order: orderId,
        type: 'commission',
        status: { $in: ['pending', 'completed'] },
    });
    if (existingTx) {
        return null;
    }

    // Calculate commission
    let commissionAmount: number;
    if (settings.shareCommissionType === 'percentage') {
        commissionAmount = Math.round((order.totalPrice * settings.shareCommissionRate) / 100);
    } else {
        commissionAmount = settings.shareFixedCommission;
    }

    if (commissionAmount <= 0) {
        return null;
    }

    // Use MongoDB session for atomic wallet update
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        let wallet = await Wallet.findOne({ user: shareLink.user }).session(session);
        if (!wallet) {
            const [createdWallet] = await Wallet.create([{ user: shareLink.user }], { session });
            wallet = createdWallet;
        }

        // Check wallet frozen
        if (wallet.isFrozen) {
            await session.abortTransaction();
            return null;
        }

        // Determine if commission is pending or immediate
        const isPending = settings.shareCommissionOnDelivery && order.orderStatus !== 'Delivered';

        const balanceBefore = wallet.balance;
        const txHash = generateTxHash(
            shareLink.user.toString(), 'commission', orderId.toString(), commissionAmount
        );

        if (isPending) {
            // Add to pending balance (released on delivery)
            wallet.pendingBalance += commissionAmount;
        } else {
            // Add directly to balance
            wallet.balance += commissionAmount;
            wallet.lifetimeEarnings += commissionAmount;
        }
        await wallet.save({ session });

        // Create transaction record
        await WalletTransaction.create(
            [{
                wallet: wallet._id,
                user: shareLink.user,
                type: 'commission',
                amount: commissionAmount,
                balanceBefore,
                balanceAfter: isPending ? balanceBefore : wallet.balance,
                status: isPending ? 'pending' : 'completed',
                description: `Commission from order #${String(order._id).slice(-8).toUpperCase()}`,
                referenceType: 'order',
                referenceId: order._id,
                shareLink: shareLink._id,
                order: order._id,
                ipAddress: metadata?.ip,
                userAgent: metadata?.userAgent,
                txHash,
            }],
            { session }
        );

        // Update share link stats
        shareLink.purchases += 1;
        shareLink.totalRevenue += order.totalPrice;
        shareLink.totalCommission += commissionAmount;
        await shareLink.save({ session });

        // Update active contests
        await updateContestEntries(shareLink, order, session);

        // Mark referral tracking on order
        order.referralCode = shareCode;
        order.referredBy = shareLink.user as any;
        order.referralCommissionPaid = !isPending;
        await order.save({ session });

        await session.commitTransaction();

        return {
            commission: commissionAmount,
            status: isPending ? 'pending' : 'credited',
            walletBalance: wallet.balance,
        };
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
}

/**
 * Internal logic for releasing pending commissions when order is delivered
 */
export async function releaseCommissionForOrder(
    orderId: string | mongoose.Types.ObjectId
): Promise<number> {
    const pendingTxns = await WalletTransaction.find({
        order: orderId,
        type: 'commission',
        status: 'pending',
    });

    if (pendingTxns.length === 0) return 0;

    const session = await mongoose.startSession();
    session.startTransaction();

    let totalReleased = 0;
    try {
        for (const tx of pendingTxns) {
            const wallet = await Wallet.findById(tx.wallet).session(session);
            if (!wallet) continue;

            wallet.pendingBalance = Math.max(0, wallet.pendingBalance - tx.amount);
            wallet.balance += tx.amount;
            wallet.lifetimeEarnings += tx.amount;
            await wallet.save({ session });

            tx.status = 'completed';
            tx.balanceAfter = wallet.balance;
            await tx.save({ session });

            totalReleased += tx.amount;
        }

        await Order.findByIdAndUpdate(orderId, { referralCommissionPaid: true }, { session });

        await session.commitTransaction();
        return totalReleased;
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
}

/**
 * Internal logic for cancelling commissions when order is cancelled or refunded
 */
export async function cancelCommissionForOrder(
    orderId: string | mongoose.Types.ObjectId
): Promise<void> {
    const order = await Order.findById(orderId);
    if (!order) return;

    const txns = await WalletTransaction.find({
        order: orderId,
        type: 'commission',
        status: { $in: ['pending', 'completed'] },
    });

    if (txns.length === 0) return;

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        for (const tx of txns) {
            const wallet = await Wallet.findById(tx.wallet).session(session);
            if (!wallet) continue;

            if (tx.status === 'pending') {
                wallet.pendingBalance = Math.max(0, wallet.pendingBalance - tx.amount);
                await wallet.save({ session });
            } else if (tx.status === 'completed') {
                wallet.balance = Math.max(0, wallet.balance - tx.amount);
                wallet.lifetimeEarnings = Math.max(0, wallet.lifetimeEarnings - tx.amount);
                await wallet.save({ session });
            }

            tx.status = 'reversed';
            tx.description = `${tx.description} (Order Cancelled/Refunded)`;
            await tx.save({ session });

            // Revert share link stats
            if (tx.shareLink) {
                const shareLink = await ShareLink.findById(tx.shareLink).session(session);
                if (shareLink) {
                    shareLink.purchases = Math.max(0, shareLink.purchases - 1);
                    shareLink.totalRevenue = Math.max(0, shareLink.totalRevenue - order.totalPrice);
                    shareLink.totalCommission = Math.max(0, shareLink.totalCommission - tx.amount);
                    await shareLink.save({ session });
                }
            }

            // Revert contest entries matching this order's amount & window
            const contests = await ShareContest.find({
                'entries.user': tx.user,
                status: 'active',
            }).session(session);

            for (const contest of contests) {
                if (
                    order.totalPrice >= contest.minPurchaseAmount &&
                    isOrderWithinContestWindow(order.createdAt, contest.startDate, contest.endDate)
                ) {
                    const entry = contest.entries.find((e) => e.user.toString() === tx.user.toString());
                    if (entry && entry.qualifiedOrders > 0) {
                        entry.qualifiedOrders = Math.max(0, entry.qualifiedOrders - 1);
                        entry.qualifiedRevenue = Math.max(0, entry.qualifiedRevenue - order.totalPrice);
                        contest.totalQualifiedOrders = Math.max(0, contest.totalQualifiedOrders - 1);
                        await contest.save({ session });
                    }
                }
            }
        }

        await Order.findByIdAndUpdate(orderId, { referralCommissionPaid: false }, { session });

        await session.commitTransaction();
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        session.endSession();
    }
}

/**
 * @route   POST /api/v1/share/process-commission
 * @desc    Process commission for a referral purchase (internal / webhook)
 * @access  Protected (admin or internal call)
 */
export const processCommission = asyncHandler(
    async (req: AuthRequest, res: Response): Promise<void> => {
        const { orderId, shareCode } = req.body;

        if (!orderId || !shareCode) {
            throw ApiError.badRequest('Order ID and share code are required');
        }

        const result = await processCommissionInternal(orderId, shareCode, {
            ip: req.ip,
            userAgent: req.headers['user-agent'] as string,
        });

        if (!result) {
            throw ApiError.badRequest('Commission could not be processed (disabled, self-referral, duplicate, or frozen wallet)');
        }

        res.status(200).json(
            ApiResponse.success(result, 'Commission processed successfully')
        );
    }
);

/**
 * @route   POST /api/v1/share/release-pending
 * @desc    Release pending commission when order is delivered (admin/internal)
 * @access  Protected (admin)
 */
export const releasePendingCommission = asyncHandler(
    async (req: AuthRequest, res: Response): Promise<void> => {
        const { orderId } = req.body;

        if (!orderId) throw ApiError.badRequest('Order ID is required');

        const released = await releaseCommissionForOrder(orderId);

        if (released === 0) {
            res.status(200).json(
                ApiResponse.success(null, 'No pending commissions for this order')
            );
            return;
        }

        res.status(200).json(
            ApiResponse.success({ amount: released }, 'Pending commissions released successfully')
        );
    }
);

// ═══════════════════════════════════════════════════════════════════════
//  WALLET APIs
// ═══════════════════════════════════════════════════════════════════════

/**
 * @route   GET /api/v1/share/wallet
 * @desc    Get wallet details for logged-in user
 * @access  Protected
 */
export const getMyWallet = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const [wallet] = await Promise.all([
            getOrCreateWallet(req.user!._id),
            getOrCreateDefaultStoreShareLink(req.user!._id),
        ]);

        res.status(200).json(
            ApiResponse.success({
                balance: wallet.balance,
                pendingBalance: wallet.pendingBalance,
                lifetimeEarnings: wallet.lifetimeEarnings,
                totalWithdrawn: wallet.totalWithdrawn,
                isFrozen: wallet.isFrozen,
                hasPin: !!wallet.pin,
                lastActivityAt: wallet.lastActivityAt,
            }, 'Wallet retrieved')
        );
    }
);

/**
 * @route   GET /api/v1/share/wallet/transactions
 * @desc    Get wallet transaction history
 * @access  Protected
 */
export const getWalletTransactions = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const userId = req.user!._id;
        const page = parseInt(req.query.page as string) || 1;
        const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
        const skip = (page - 1) * limit;
        const type = req.query.type as string;

        const filter: any = { user: userId };
        if (type && ['commission', 'withdrawal', 'bonus', 'refund', 'contest_reward'].includes(type)) {
            filter.type = type;
        }

        const [transactions, total] = await Promise.all([
            WalletTransaction.find(filter)
                .populate('order', 'totalPrice orderStatus')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            WalletTransaction.countDocuments(filter),
        ]);

        res.status(200).json(
            ApiResponse.success({
                transactions,
                pagination: { page, limit, total, pages: Math.ceil(total / limit) },
            }, 'Transactions retrieved')
        );
    }
);

/**
 * @route   POST /api/v1/share/wallet/set-pin
 * @desc    Set or update wallet PIN
 * @access  Protected
 */
export const setWalletPin = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const { pin, currentPin } = req.body;

        if (!pin || !/^\d{4}$/.test(pin)) {
            throw ApiError.badRequest('PIN must be exactly 4 digits');
        }

        const wallet = await Wallet.findOne({ user: req.user!._id }).select('+pin');
        if (!wallet) throw ApiError.notFound('Wallet not found');

        // If PIN already set, require current PIN
        if (wallet.pin) {
            if (!currentPin) throw ApiError.badRequest('Current PIN is required');
            if (!wallet.verifyPin(currentPin)) {
                wallet.pinAttempts += 1;
                if (wallet.pinAttempts >= 5) {
                    wallet.pinLockedUntil = new Date(Date.now() + 30 * 60 * 1000); // Lock 30 min
                }
                await wallet.save();
                throw ApiError.unauthorized('Invalid current PIN');
            }
        }

        wallet.setPin(pin);
        await wallet.save();

        res.status(200).json(
            ApiResponse.success(null, 'Wallet PIN set successfully')
        );
    }
);

/**
 * @route   POST /api/v1/share/wallet/verify-pin
 * @desc    Verify wallet PIN (before sensitive operations)
 * @access  Protected
 */
export const verifyWalletPin = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const { pin } = req.body;

        if (!pin) throw ApiError.badRequest('PIN is required');

        const wallet = await Wallet.findOne({ user: req.user!._id }).select('+pin');
        if (!wallet) throw ApiError.notFound('Wallet not found');

        // Check if PIN is locked
        if (wallet.pinLockedUntil && wallet.pinLockedUntil > new Date()) {
            const minutesLeft = Math.ceil((wallet.pinLockedUntil.getTime() - Date.now()) / 60000);
            throw ApiError.tooManyRequests(`PIN is locked. Try again in ${minutesLeft} minutes`);
        }

        if (!wallet.verifyPin(pin)) {
            wallet.pinAttempts += 1;
            if (wallet.pinAttempts >= 5) {
                wallet.pinLockedUntil = new Date(Date.now() + 30 * 60 * 1000);
            }
            await wallet.save();
            throw ApiError.unauthorized(
                `Invalid PIN. ${Math.max(0, 5 - wallet.pinAttempts)} attempts remaining`
            );
        }

        // Reset attempts on success
        wallet.pinAttempts = 0;
        wallet.pinLockedUntil = undefined;
        await wallet.save();

        res.status(200).json(
            ApiResponse.success(null, 'PIN verified successfully')
        );
    }
);

// ═══════════════════════════════════════════════════════════════════════
//  LEADERBOARD APIs
// ═══════════════════════════════════════════════════════════════════════

/**
 * @route   GET /api/v1/share/leaderboard
 * @desc    Get global share leaderboard (top earners)
 * @access  Public
 */

// ─────────────────────────────────────────────────────────────────────
// HELPER: Sync delivered orders past return policy window
// ─────────────────────────────────────────────────────────────────────
export async function syncDeliveredOrders(userId?: string): Promise<number> {
    const settings = await getShareSettings();
    const returnDays = settings.shareReturnPolicyDays || 7;
    const returnCutoff = new Date(Date.now() - returnDays * 24 * 60 * 60 * 1000);

    const query: any = {
        referredBy: { $exists: true, $ne: null },
        orderStatus: 'Delivered',
        deliveredAt: { $lte: returnCutoff },
        referralCommissionPaid: { $ne: true },
    };

    if (userId) {
        query.referredBy = new mongoose.Types.ObjectId(userId.toString());
    }

    const eligibleOrders = await Order.find(query);
    let syncedCount = 0;

    for (const order of eligibleOrders) {
        try {
            await releaseCommissionForOrder(String(order._id));
            // Also ensure contest entries are updated if order meets min purchase
            const shareLink = await ShareLink.findOne({ user: order.referredBy, isActive: true });
            if (shareLink) {
                const session = await mongoose.startSession();
                session.startTransaction();
                try {
                    await updateContestEntries(shareLink, order, session);
                    await session.commitTransaction();
                } catch {
                    await session.abortTransaction();
                } finally {
                    session.endSession();
                }
            }
            syncedCount++;
        } catch (err) {
            console.error(`Failed to sync referral order ${order._id}:`, err);
        }
    }

    return syncedCount;
}

export const getLeaderboard = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const limit = Math.min(parseInt(req.query.limit as string) || 20, 100);
        const period = (req.query.period as string) || 'all'; // all, month, week

        const settings = await getShareSettings();
        const returnDays = settings.shareReturnPolicyDays ?? 7;
        const minThreshold = settings.shareMinPurchaseForLeaderboard ?? 2000;

        // Sync eligible delivered orders past return window
        await syncDeliveredOrders();

        const { returnCutoff, deliveredFrom } = computeLeaderboardPeriodRange(period, returnDays);
        const deliveredAtFilter: any = { $lte: returnCutoff };
        if (deliveredFrom) {
            deliveredAtFilter.$gte = deliveredFrom;
        }

        const commissionRate = settings.shareCommissionRate ?? 5;
        const fixedCommission = settings.shareFixedCommission ?? 50;
        const commissionExpr =
            settings.shareCommissionType === 'fixed'
                ? { $multiply: ['$totalPurchases', fixedCommission] }
                : { $round: [{ $multiply: ['$totalRevenue', commissionRate / 100] }, 0] };

        // Aggregate verified delivered orders past return window
        const verifiedLeaderboard = await Order.aggregate([
            {
                $match: {
                    referredBy: { $exists: true, $ne: null },
                    orderStatus: 'Delivered',
                    deliveredAt: deliveredAtFilter,
                    ...(minThreshold > 0 ? { totalPrice: { $gte: minThreshold } } : {}),
                },
            },
            {
                $group: {
                    _id: '$referredBy',
                    totalPurchases: { $sum: 1 },
                    totalRevenue: { $sum: '$totalPrice' },
                },
            },
            { $sort: { totalPurchases: -1, totalRevenue: -1 } },
            { $limit: limit },
            {
                $lookup: {
                    from: 'users',
                    localField: '_id',
                    foreignField: '_id',
                    as: 'user',
                    pipeline: [{ $project: { name: 1, avatar: 1, _id: 1 } }],
                },
            },
            { $unwind: '$user' },
            {
                $lookup: {
                    from: 'sharelinks',
                    localField: '_id',
                    foreignField: 'user',
                    as: 'links',
                    pipeline: [{ $project: { clicks: 1, uniqueClicks: 1 } }],
                },
            },
            {
                $project: {
                    _id: 0,
                    userId: '$_id',
                    userName: '$user.name',
                    userAvatar: '$user.avatar',
                    totalPurchases: 1,
                    totalOrders: '$totalPurchases',
                    totalRevenue: 1,
                    totalCommission: commissionExpr,
                    totalEarnings: commissionExpr,
                    totalClicks: { $sum: '$links.clicks' },
                },
            },
        ]);

        if (verifiedLeaderboard.length === 0) {
            // Fallback to share links purchases
            const fallback = await ShareLink.aggregate([
                { $match: { purchases: { $gt: 0 } } },
                {
                    $group: {
                        _id: '$user',
                        totalPurchases: { $sum: '$purchases' },
                        totalRevenue: { $sum: '$totalRevenue' },
                        totalCommission: { $sum: '$totalCommission' },
                        totalClicks: { $sum: '$clicks' },
                    },
                },
                { $sort: { totalPurchases: -1, totalRevenue: -1 } },
                { $limit: limit },
                {
                    $lookup: {
                        from: 'users',
                        localField: '_id',
                        foreignField: '_id',
                        as: 'user',
                        pipeline: [{ $project: { name: 1, avatar: 1, _id: 1 } }],
                    },
                },
                { $unwind: '$user' },
                {
                    $project: {
                        _id: 0,
                        userId: '$_id',
                        userName: '$user.name',
                        totalPurchases: 1,
                        totalOrders: '$totalPurchases',
                        totalRevenue: 1,
                        totalCommission: 1,
                        totalEarnings: '$totalCommission',
                        totalClicks: 1,
                    },
                },
            ]);

            const rankedFallback = fallback.map((item: any, i: number) => ({
                ...item,
                rank: i + 1,
            }));

            res.status(200).json(
                ApiResponse.success({
                    leaderboard: rankedFallback,
                    period,
                    totalParticipants: rankedFallback.length,
                    verifiedOnly: false,
                }, 'Leaderboard retrieved')
            );
            return;
        }

        const ranked = verifiedLeaderboard.map((item: any, i: number) => ({
            ...item,
            rank: i + 1,
        }));

        res.status(200).json(
            ApiResponse.success({
                leaderboard: ranked,
                period,
                totalParticipants: ranked.length,
                verifiedOnly: true,
                returnPolicyDays: returnDays,
            }, 'Verified leaderboard retrieved')
        );
    }
);

/**
 * @route   GET /api/v1/share/my-stats
 * @desc    Get share stats for logged-in user
 * @access  Protected
 */
export const getMyShareStats = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const userId = req.user!._id;
        const userObjId = new mongoose.Types.ObjectId(userId.toString());

        const settings = await getShareSettings();
        const returnDays = settings.shareReturnPolicyDays ?? 7;
        const returnCutoff = new Date(Date.now() - returnDays * 24 * 60 * 60 * 1000);

        // Ensure default store share link exists & sync any eligible delivered orders
        await Promise.all([
            getOrCreateDefaultStoreShareLink(userId),
            syncDeliveredOrders(String(userId)),
        ]);

        const [linkStats, wallet, verifiedPurchases] = await Promise.all([
            ShareLink.aggregate([
                { $match: { user: userObjId } },
                {
                    $group: {
                        _id: null,
                        totalLinks: { $sum: 1 },
                        activeLinks: { $sum: { $cond: ['$isActive', 1, 0] } },
                        totalClicks: { $sum: '$clicks' },
                        totalUniqueClicks: { $sum: '$uniqueClicks' },
                        totalPurchases: { $sum: '$purchases' },
                        totalRevenue: { $sum: '$totalRevenue' },
                        totalCommission: { $sum: '$totalCommission' },
                    },
                },
            ]),
            getOrCreateWallet(userId),
            Order.countDocuments({
                referredBy: userObjId,
                orderStatus: 'Delivered',
                deliveredAt: { $lte: returnCutoff },
            }),
        ]);

        const stats = linkStats[0] || {
            totalLinks: 0, activeLinks: 0, totalClicks: 0,
            totalUniqueClicks: 0, totalPurchases: 0, totalRevenue: 0, totalCommission: 0,
        };

        res.status(200).json(
            ApiResponse.success({
                ...stats,
                _id: undefined,
                verifiedPurchases,
                walletBalance: wallet.balance,
                pendingBalance: wallet.pendingBalance,
                lifetimeEarnings: wallet.lifetimeEarnings,
                conversionRate: stats.totalUniqueClicks > 0
                    ? Math.round((stats.totalPurchases / stats.totalUniqueClicks) * 10000) / 100
                    : 0,
            }, 'Share stats retrieved')
        );
    }
);

// ═══════════════════════════════════════════════════════════════════════
//  CONTEST APIs
// ═══════════════════════════════════════════════════════════════════════

/**
 * @route   POST /api/v1/share/contest
 * @desc    Create a new share contest (admin only)
 * @access  Protected (admin)
 */
export const createContest = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const {
            title, description, targetOrders, minPurchaseAmount,
            winnerCount: reqWinnerCount, prizeType, prizeAmount: reqPrizeAmount, prizes: reqPrizes, startDate, endDate,
        } = req.body;

        if (new Date(startDate) >= new Date(endDate)) {
            throw ApiError.badRequest('Start date must be before end date');
        }

        let prizes = Array.isArray(reqPrizes) ? reqPrizes : [];
        let winnerCount = Number(reqWinnerCount) || (prizes.length > 0 ? prizes.length : 3);

        if (prizes.length > 0) {
            prizes = prizes.slice(0, winnerCount).map((p: any, idx: number) => ({
                rank: Number(p.rank) || idx + 1,
                title: String(p.title || `Rank ${idx + 1} Prize`),
                amount: Number(p.amount) || 0,
                prizeImage: String(p.prizeImage || ''),
            }));
        } else {
            const defaultPool = Number(reqPrizeAmount) || 5000;
            const perWinner = Math.round(defaultPool / winnerCount);
            prizes = Array.from({ length: winnerCount }, (_, i) => ({
                rank: i + 1,
                title: i === 0 ? 'First Place Trophy & Reward' : `Rank ${i + 1} Reward`,
                amount: perWinner,
                prizeImage: '',
            }));
        }

        const calculatedPrizePool = prizes.reduce((sum: number, p: any) => sum + (Number(p.amount) || 0), 0);
        const finalPrizeAmount = calculatedPrizePool > 0 ? calculatedPrizePool : (Number(reqPrizeAmount) || 5000);

        const contest = await ShareContest.create({
            title,
            description: description || '',
            targetOrders: targetOrders !== undefined ? Number(targetOrders) : 50,
            minPurchaseAmount: minPurchaseAmount !== undefined ? Number(minPurchaseAmount) : 2000,
            winnerCount,
            prizes,
            prizeType: prizeType || 'fixed',
            prizeAmount: finalPrizeAmount,
            startDate,
            endDate,
            createdBy: req.user!._id,
            status: 'active',
        });

        res.status(201).json(
            ApiResponse.created(contest, 'Contest created successfully with prize distribution')
        );
    }
);

/**
 * @route   GET /api/v1/share/contests
 * @desc    Get all contests (with leaderboard)
 * @access  Public
 */
export const getContests = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const status = req.query.status as string || 'active';
        const page = parseInt(req.query.page as string) || 1;
        const limit = Math.min(parseInt(req.query.limit as string) || 10, 20);
        const skip = (page - 1) * limit;

        const filter: any = {};
        if (['draft', 'active', 'completed', 'cancelled'].includes(status)) {
            filter.status = status;
        }

        const [contests, total] = await Promise.all([
            ShareContest.find(filter)
                .populate('entries.user', 'name')
                .populate('winners.user', 'name')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            ShareContest.countDocuments(filter),
        ]);

        // Sort entries by qualifiedOrders (leaderboard)
        const contestsWithRank = contests.map((c: any) => ({
            ...c,
            entries: c.entries
                .sort((a: any, b: any) => b.qualifiedOrders - a.qualifiedOrders || b.qualifiedRevenue - a.qualifiedRevenue)
                .map((e: any, i: number) => ({ ...e, rank: i + 1 })),
            progress: c.targetOrders > 0
                ? Math.round((c.totalQualifiedOrders / c.targetOrders) * 100)
                : 0,
        }));

        res.status(200).json(
            ApiResponse.success({
                contests: contestsWithRank,
                pagination: { page, limit, total, pages: Math.ceil(total / limit) },
            }, 'Contests retrieved')
        );
    }
);

/**
 * @route   GET /api/v1/share/contest/:id/leaderboard
 * @desc    Get contest leaderboard
 * @access  Public
 */
export const getContestLeaderboard = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const contest = await ShareContest.findById(req.params.id)
            .populate('entries.user', 'name')
            .populate('winners.user', 'name')
            .lean();

        if (!contest) throw ApiError.notFound('Contest not found');

        const leaderboard = (contest.entries as any[])
            .sort((a, b) => b.qualifiedOrders - a.qualifiedOrders || b.qualifiedRevenue - a.qualifiedRevenue)
            .map((entry, index) => ({
                rank: index + 1,
                userName: entry.user?.name || 'Unknown',
                userId: entry.user?._id,
                qualifiedOrders: entry.qualifiedOrders,
                qualifiedRevenue: entry.qualifiedRevenue,
                enteredAt: entry.enteredAt,
            }));

        res.status(200).json(
            ApiResponse.success({
                contest: {
                    _id: contest._id,
                    title: contest.title,
                    targetOrders: contest.targetOrders,
                    totalQualifiedOrders: contest.totalQualifiedOrders,
                    minPurchaseAmount: contest.minPurchaseAmount,
                    winnerCount: contest.winnerCount,
                    prizeType: contest.prizeType,
                    prizeAmount: contest.prizeAmount,
                    status: contest.status,
                    startDate: contest.startDate,
                    endDate: contest.endDate,
                    progress: contest.targetOrders > 0
                        ? Math.round((contest.totalQualifiedOrders / contest.targetOrders) * 100)
                        : 0,
                },
                leaderboard,
                winners: contest.winners,
            }, 'Contest leaderboard retrieved')
        );
    }
);

/**
 * @route   PUT /api/v1/share/contest/:id
 * @desc    Update contest (admin)
 * @access  Protected (admin)
 */
export const updateContest = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const contest = await ShareContest.findById(req.params.id);
        if (!contest) throw ApiError.notFound('Contest not found');

        const allowedFields = [
            'title', 'description', 'targetOrders', 'minPurchaseAmount',
            'winnerCount', 'prizes', 'selectionMethod', 'prizeType', 'prizeAmount', 'status', 'startDate', 'endDate',
        ];

        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                (contest as any)[field] = req.body[field];
            }
        }

        await contest.save();

        res.status(200).json(
            ApiResponse.success(contest, 'Contest updated successfully')
        );
    }
);

/**
 * Helper: Auto-populate contest entries if empty
 */
async function autoPopulateContestEntries(contest: any) {
    if (!contest.entries || contest.entries.length === 0) {
        const query: any = {
            referredBy: { $exists: true, $ne: null },
            orderStatus: { $nin: ['Cancelled', 'Returned'] },
        };
        if (contest.startDate && contest.endDate) {
            query.createdAt = { $gte: contest.startDate, $lte: contest.endDate };
        }
        if (contest.minPurchaseAmount > 0) {
            query.totalPrice = { $gte: contest.minPurchaseAmount };
        }

        const orders = await Order.aggregate([
            { $match: query },
            {
                $group: {
                    _id: '$referredBy',
                    qualifiedOrders: { $sum: 1 },
                    qualifiedRevenue: { $sum: '$totalPrice' },
                },
            },
        ]);

        if (orders.length > 0) {
            const userIds = orders.map((o: any) => o._id);
            const links = await ShareLink.find({ user: { $in: userIds }, isActive: true })
                .select('_id user')
                .lean();
            const linkByUser = new Map<string, any>();
            for (const l of links) {
                if (!linkByUser.has(String(l.user))) linkByUser.set(String(l.user), l._id);
            }

            contest.entries = orders
                .filter((o: any) => linkByUser.has(String(o._id)))
                .map((o: any) => ({
                    user: o._id,
                    shareLink: linkByUser.get(String(o._id)),
                    qualifiedOrders: o.qualifiedOrders,
                    qualifiedRevenue: o.qualifiedRevenue,
                    enteredAt: new Date(),
                }));
            contest.totalQualifiedOrders = contest.entries.reduce(
                (sum: number, e: any) => sum + e.qualifiedOrders,
                0
            );
            await contest.save();
        }
    }
}

/**
 * @route   GET /api/v1/share/contest/:id/draw-preview
 * @desc    Get live ticket pool and win probability breakdown before drawing winners (admin)
 * @access  Protected (admin)
 */
export const getContestDrawPreview = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const contest = await ShareContest.findById(req.params.id).populate('entries.user', 'name email avatar');
        if (!contest) throw ApiError.notFound('Contest not found');

        // Sync eligible orders first
        await syncDeliveredOrders();
        await autoPopulateContestEntries(contest);

        // Repopulate user details after auto-discovery
        await contest.populate('entries.user', 'name email avatar');

        const eligibleEntries = (contest.entries || []).filter((e: any) => (e.qualifiedOrders || 0) > 0);
        const totalTickets = eligibleEntries.reduce((sum: number, e: any) => sum + Math.max(1, e.qualifiedOrders || 0), 0);

        const participants = eligibleEntries.map((e: any) => {
            const user = e.user || {};
            const tickets = Math.max(1, e.qualifiedOrders || 0);
            const winProbability = totalTickets > 0 ? ((tickets / totalTickets) * 100).toFixed(1) + '%' : '0.0%';
            return {
                userId: user._id || e.user,
                userName: user.name || 'Participant',
                userAvatar: user.avatar,
                tickets,
                qualifiedOrders: e.qualifiedOrders,
                qualifiedRevenue: e.qualifiedRevenue,
                winProbability,
            };
        }).sort((a: any, b: any) => b.tickets - a.tickets);

        res.status(200).json(
            ApiResponse.success({
                contestId: contest._id,
                contestTitle: contest.title,
                status: contest.status,
                winnerCount: contest.winnerCount,
                prizes: contest.prizes || [],
                totalTickets,
                participantCount: participants.length,
                participants,
            }, 'Contest draw preview generated')
        );
    }
);

/**
 * @route   POST /api/v1/share/contest/:id/complete
 * @desc    Complete contest and 1-Click draw random winners (weighted raffle draw) (admin)
 * @access  Protected (admin)
 */
export const completeContest = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const contest = await ShareContest.findById(req.params.id).populate('entries.user', 'name email avatar');
        if (!contest) throw ApiError.notFound('Contest not found');
        if (contest.status === 'completed') {
            throw ApiError.badRequest('Contest is already completed');
        }

        const drawMethod = req.body?.method || contest.selectionMethod || 'weighted_random';

        // Sync eligible orders
        await syncDeliveredOrders();
        await autoPopulateContestEntries(contest);
        await contest.populate('entries.user', 'name email avatar');

        const eligibleEntries = (contest.entries || []).filter((e: any) => (e.qualifiedOrders || 0) > 0);
        if (eligibleEntries.length === 0) {
            throw ApiError.badRequest('Cannot draw winners: No participants with qualifying entries/orders found in this contest.');
        }

        const winnerCount = Math.min(contest.winnerCount || 1, eligibleEntries.length);
        const session = await mongoose.startSession();
        session.startTransaction();

        try {
            const winners = [];
            let remainingPool = [...eligibleEntries];

            for (let i = 0; i < winnerCount; i++) {
                if (remainingPool.length === 0) break;

                const rank = i + 1;
                const matchedPrize = (contest.prizes || []).find((p: any) => p.rank === rank);
                const prizeTitle = matchedPrize?.title || `Rank ${rank} Reward`;
                const prizeImage = matchedPrize?.prizeImage || '';

                let chosenIndex = 0;
                let winningTickets = 1;
                let winProbability = '100%';

                if (drawMethod === 'weighted_random') {
                    // WEIGHTED RANDOM DRAW:
                    // 10 entries = 10 tickets = 10x chance to win, but ANY participant can win randomly!
                    const currentTotalTickets = remainingPool.reduce((sum, p) => sum + Math.max(1, p.qualifiedOrders || 0), 0);
                    const rand = Math.random() * currentTotalTickets;

                    let cumulative = 0;
                    for (let j = 0; j < remainingPool.length; j++) {
                        cumulative += Math.max(1, remainingPool[j].qualifiedOrders || 0);
                        if (rand < cumulative) {
                            chosenIndex = j;
                            break;
                        }
                    }
                    winningTickets = Math.max(1, remainingPool[chosenIndex].qualifiedOrders || 0);
                    winProbability = currentTotalTickets > 0 ? ((winningTickets / currentTotalTickets) * 100).toFixed(1) + '%' : '100%';
                } else {
                    // Leaderboard deterministic top
                    remainingPool.sort((a, b) => (b.qualifiedOrders || 0) - (a.qualifiedOrders || 0) || (b.qualifiedRevenue || 0) - (a.qualifiedRevenue || 0));
                    chosenIndex = 0;
                    winningTickets = remainingPool[0].qualifiedOrders || 1;
                    winProbability = 'Ranked Top';
                }

                const chosenEntry = remainingPool[chosenIndex];
                const winnerUserId = (chosenEntry.user as any)?._id || chosenEntry.user;
                const winnerUserName = (chosenEntry.user as any)?.name || 'Contestant';

                let prize: number;
                if (matchedPrize && matchedPrize.amount > 0) {
                    prize = matchedPrize.amount;
                } else if (contest.prizeType === 'percentage') {
                    prize = Math.round(((chosenEntry.qualifiedRevenue || 0) * contest.prizeAmount) / 100);
                } else {
                    prize = Math.round(contest.prizeAmount / contest.winnerCount) || contest.prizeAmount;
                }

                // Credit prize to winner's wallet inside transaction session
                let wallet = await Wallet.findOne({ user: winnerUserId }).session(session);
                if (!wallet) {
                    const [createdWallet] = await Wallet.create([{ user: winnerUserId }], { session });
                    wallet = createdWallet;
                }
                if (prize > 0) {
                    const balanceBefore = wallet.balance;
                    wallet.balance += prize;
                    wallet.lifetimeEarnings += prize;
                    await wallet.save({ session });

                    const txHash = generateTxHash(
                        winnerUserId.toString(), 'contest_reward', `${contest._id}_${rank}`, prize
                    );

                    await WalletTransaction.create(
                        [{
                            wallet: wallet._id,
                            user: winnerUserId,
                            type: 'contest_reward',
                            amount: prize,
                            balanceBefore,
                            balanceAfter: wallet.balance,
                            status: 'completed',
                            description: `Contest Lucky Draw Prize #${rank} (${prizeTitle}) - "${contest.title}" [Won with ${winningTickets} tickets, ${winProbability} probability]`,
                            referenceType: 'contest',
                            referenceId: contest._id,
                            txHash,
                        }],
                        { session }
                    );
                }

                winners.push({
                    user: winnerUserId,
                    userName: winnerUserName,
                    rank,
                    prize,
                    prizeTitle,
                    prizeImage,
                    winningTickets,
                    winProbability,
                    drawMethod,
                    paidAt: new Date(),
                });

                // Remove chosen winner from remaining pool so they don't win multiple ranks
                remainingPool.splice(chosenIndex, 1);
            }

            contest.winners = winners as any;
            contest.status = 'completed';
            contest.selectionMethod = drawMethod;
            contest.completedAt = new Date();
            await contest.save({ session });

            await session.commitTransaction();

            res.status(200).json(
                ApiResponse.success({
                    contest,
                    winners,
                    winnersCount: winners.length,
                    totalPrizeDistributed: winners.reduce((sum, w) => sum + w.prize, 0),
                    drawMethod,
                }, `1-Click Lucky Draw Complete! ${winners.length} random winner(s) picked and rewarded.`)
            );
        } catch (error) {
            await session.abortTransaction();
            throw error;
        } finally {
            session.endSession();
        }
    }
);

// ═══════════════════════════════════════════════════════════════════════
//  ADMIN APIs
// ═══════════════════════════════════════════════════════════════════════

/**
 * @route   GET /api/v1/share/admin/overview
 * @desc    Get share system overview stats (admin)
 * @access  Protected (admin)
 */
export const getAdminOverview = asyncHandler(
    async (_req: AuthRequest, res: Response) => {
        const [
            totalLinks,
            activeLinks,
            totalWallets,
            walletStats,
            linkStats,
            commissionStats,
            activeContests,
        ] = await Promise.all([
            ShareLink.countDocuments(),
            ShareLink.countDocuments({ isActive: true }),
            Wallet.countDocuments(),
            Wallet.aggregate([
                {
                    $group: {
                        _id: null,
                        totalCirculatingBalance: { $sum: '$balance' },
                        totalPendingCommission: { $sum: '$pendingBalance' },
                    },
                },
            ]),
            ShareLink.aggregate([
                {
                    $group: {
                        _id: null,
                        totalClicks: { $sum: '$clicks' },
                        totalPurchases: { $sum: '$purchases' },
                        totalRevenue: { $sum: '$totalRevenue' },
                        totalCommission: { $sum: '$totalCommission' },
                    },
                },
            ]),
            WalletTransaction.aggregate([
                { $match: { type: 'commission', status: 'completed' } },
                {
                    $group: {
                        _id: null,
                        totalPaid: { $sum: '$amount' },
                        count: { $sum: 1 },
                    },
                },
            ]),
            ShareContest.countDocuments({ status: 'active' }),
        ]);

        const stats = linkStats[0] || { totalClicks: 0, totalPurchases: 0, totalRevenue: 0, totalCommission: 0 };
        const commission = commissionStats[0] || { totalPaid: 0, count: 0 };
        const walletTotals = walletStats[0] || { totalCirculatingBalance: 0, totalPendingCommission: 0 };

        res.status(200).json(
            ApiResponse.success({
                totalLinks,
                activeLinks,
                totalWallets,
                totalCirculatingBalance: walletTotals.totalCirculatingBalance,
                totalPendingCommission: walletTotals.totalPendingCommission,
                totalClicks: stats.totalClicks,
                totalPurchases: stats.totalPurchases,
                totalRevenue: stats.totalRevenue,
                totalCommissionPaid: commission.totalPaid,
                commissionTransactions: commission.count,
                activeContests,
            }, 'Admin overview retrieved')
        );
    }
);

/**
 * @route   GET /api/v1/share/admin/wallets
 * @desc    Get all wallets (admin)
 * @access  Protected (admin)
 */
export const getAdminWallets = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const page = parseInt(req.query.page as string) || 1;
        const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
        const skip = (page - 1) * limit;
        const search = req.query.search as string;
        const sortBy = req.query.sortBy as string || 'balance';

        let filter: any = {};

        // Search by user name/email
        if (search) {
            const users = await User.find({
                $or: [
                    { name: { $regex: search, $options: 'i' } },
                    { email: { $regex: search, $options: 'i' } },
                ],
            }).select('_id');
            filter.user = { $in: users.map((u) => u._id) };
        }

        const sortOptions: any = {};
        if (sortBy === 'balance') sortOptions.balance = -1;
        else if (sortBy === 'earnings') sortOptions.lifetimeEarnings = -1;
        else if (sortBy === 'recent') sortOptions.lastActivityAt = -1;
        else sortOptions.balance = -1;

        const [wallets, total] = await Promise.all([
            Wallet.find(filter)
                .populate('user', 'name email phone')
                .sort(sortOptions)
                .skip(skip)
                .limit(limit)
                .lean(),
            Wallet.countDocuments(filter),
        ]);

        res.status(200).json(
            ApiResponse.success({
                wallets,
                pagination: { page, limit, total, pages: Math.ceil(total / limit) },
            }, 'Wallets retrieved')
        );
    }
);

/**
 * @route   POST /api/v1/share/admin/wallet/:userId/freeze
 * @desc    Freeze/unfreeze a user's wallet (admin)
 * @access  Protected (admin)
 */
export const toggleWalletFreeze = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const { userId } = req.params;
        const { freeze, reason } = req.body;

        const wallet = await Wallet.findOne({ user: userId });
        if (!wallet) throw ApiError.notFound('Wallet not found');

        wallet.isFrozen = freeze !== undefined ? freeze : !wallet.isFrozen;
        wallet.frozenReason = wallet.isFrozen ? (reason || 'Frozen by admin') : '';
        await wallet.save();

        res.status(200).json(
            ApiResponse.success({
                isFrozen: wallet.isFrozen,
                frozenReason: wallet.frozenReason,
            }, `Wallet ${wallet.isFrozen ? 'frozen' : 'unfrozen'} successfully`)
        );
    }
);

/**
 * @route   POST /api/v1/share/admin/wallet/:userId/adjust
 * @desc    Admin credit/debit to wallet
 * @access  Protected (admin)
 */
export const adminWalletAdjust = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const { userId } = req.params;
        const { amount, type, description } = req.body;

        const normalizedType = normalizeWalletAdjustType(type);
        if (!amount || amount === 0) throw ApiError.badRequest('Amount is required and must be non-zero');
        if (!['admin_credit', 'admin_debit'].includes(normalizedType)) {
            throw ApiError.badRequest('Type must be admin_credit or admin_debit');
        }

        const session = await mongoose.startSession();
        session.startTransaction();

        try {
            const wallet = await Wallet.findOne({ user: userId }).session(session);
            if (!wallet) throw ApiError.notFound('Wallet not found');

            const absAmount = Math.abs(amount);
            const balanceBefore = wallet.balance;

            if (normalizedType === 'admin_debit') {
                if (wallet.balance < absAmount) {
                    throw ApiError.badRequest('Insufficient wallet balance for debit');
                }
                wallet.balance -= absAmount;
            } else {
                wallet.balance += absAmount;
                wallet.lifetimeEarnings += absAmount;
            }

            await wallet.save({ session });

            const txHash = generateTxHash(userId, normalizedType, req.user!._id.toString(), absAmount);

            await WalletTransaction.create(
                [{
                    wallet: wallet._id,
                    user: userId,
                    type: normalizedType,
                    amount: normalizedType === 'admin_debit' ? -absAmount : absAmount,
                    balanceBefore,
                    balanceAfter: wallet.balance,
                    status: 'completed',
                    description: description || `${normalizedType === 'admin_credit' ? 'Credit' : 'Debit'} by admin`,
                    referenceType: 'manual',
                    ipAddress: req.ip,
                    userAgent: req.headers['user-agent'],
                    txHash,
                }],
                { session }
            );

            await session.commitTransaction();

            res.status(200).json(
                ApiResponse.success({
                    balance: wallet.balance,
                    adjustment: normalizedType === 'admin_debit' ? -absAmount : absAmount,
                }, 'Wallet adjusted successfully')
            );
        } catch (error) {
            await session.abortTransaction();
            throw error;
        } finally {
            session.endSession();
        }
    }
);

/**
 * @route   GET /api/v1/share/admin/transactions
 * @desc    Get all transactions (admin)
 * @access  Protected (admin)
 */
export const getAdminTransactions = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const page = parseInt(req.query.page as string) || 1;
        const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
        const skip = (page - 1) * limit;
        const type = req.query.type as string;
        const status = req.query.status as string;

        const filter: any = {};
        if (type) filter.type = type;
        if (status) filter.status = status;

        const [transactions, total] = await Promise.all([
            WalletTransaction.find(filter)
                .populate('user', 'name email')
                .populate('order', 'totalPrice orderStatus')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            WalletTransaction.countDocuments(filter),
        ]);

        res.status(200).json(
            ApiResponse.success({
                transactions,
                pagination: { page, limit, total, pages: Math.ceil(total / limit) },
            }, 'Transactions retrieved')
        );
    }
);

// ═══════════════════════════════════════════════════════════════════════
//  INTERNAL: Contest entry updater
// ═══════════════════════════════════════════════════════════════════════

async function updateContestEntries(
    shareLink: any,
    order: any,
    session: mongoose.ClientSession
) {
    // Find active contests
    const now = new Date();
    const activeContests = await ShareContest.find({
        status: 'active',
        startDate: { $lte: now },
        endDate: { $gte: now },
    }).session(session);

    for (const contest of activeContests) {
        // Check if order meets minimum purchase requirement
        if (order.totalPrice < contest.minPurchaseAmount) continue;

        // Find or create entry for this user
        const entryIndex = contest.entries.findIndex(
            (e) => e.user.toString() === shareLink.user.toString()
        );

        if (entryIndex >= 0) {
            // Update existing entry
            contest.entries[entryIndex].qualifiedOrders += 1;
            contest.entries[entryIndex].qualifiedRevenue += order.totalPrice;
        } else {
            // Create new entry
            contest.entries.push({
                user: shareLink.user,
                shareLink: shareLink._id,
                qualifiedOrders: 1,
                qualifiedRevenue: order.totalPrice,
                enteredAt: new Date(),
            });
        }

        contest.totalQualifiedOrders += 1;

        // Auto-complete contest if target reached
        if (contest.totalQualifiedOrders >= contest.targetOrders) {
            // Don't auto-complete — let admin decide winners
            // Just mark as ready
        }

        await contest.save({ session });
    }
}


/**
 * @route   GET /api/v1/share/my-referrals
 * @desc    Get all orders referred by current user with live return countdown & leaderboard status
 * @access  Protected
 */
export const getMyReferredOrders = asyncHandler(
    async (req: AuthRequest, res: Response) => {
        const userId = req.user!._id;
        const settings = await getShareSettings();
        const returnDays = settings.shareReturnPolicyDays ?? 7;
        const returnMs = returnDays * 24 * 60 * 60 * 1000;
        const minLeaderboard = settings.shareMinPurchaseForLeaderboard ?? 2000;

        // Sync any orders whose return window just completed
        await syncDeliveredOrders(String(userId));

        // Fetch referred orders
        const orders = await Order.find({ referredBy: userId })
            .sort({ createdAt: -1 })
            .select('orderItems totalPrice orderStatus deliveredAt createdAt referralCode referralCommissionPaid')
            .lean();

        const now = Date.now();

        const referredOrders = orders.map((order: any) => {
            const isDelivered = order.orderStatus === 'Delivered' && !!order.deliveredAt;
            const deliveredAt = order.deliveredAt ? new Date(order.deliveredAt) : null;
            const returnWindowEndsAt = deliveredAt ? new Date(deliveredAt.getTime() + returnMs) : null;

            let msRemaining = 0;
            let isExpired = false;
            if (returnWindowEndsAt) {
                msRemaining = Math.max(0, returnWindowEndsAt.getTime() - now);
                isExpired = msRemaining <= 0;
            }

            const daysRemaining = Math.floor(msRemaining / (1000 * 60 * 60 * 24));
            const hoursRemaining = Math.floor((msRemaining % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
            const minutesRemaining = Math.floor((msRemaining % (1000 * 60 * 60)) / (1000 * 60));
            const secondsRemaining = Math.floor((msRemaining % (1000 * 60)) / 1000);

            let status: 'cancelled_returned' | 'in_transit' | 'in_return_window' | 'success';
            let statusLabel = '';

            if (['Cancelled', 'Returned'].includes(order.orderStatus)) {
                status = 'cancelled_returned';
                statusLabel = 'Cancelled / Returned (Excluded)';
            } else if (!isDelivered) {
                status = 'in_transit';
                statusLabel = 'In Transit (Delivery Pending)';
            } else if (!isExpired) {
                status = 'in_return_window';
                statusLabel = `In Return Window (${daysRemaining}d ${hoursRemaining}h left)`;
            } else {
                status = 'success';
                statusLabel = 'Success (Verified & Added to Leaderboard)';
            }

            // Estimate or calculated commission
            let estimatedCommission = 0;
            if (settings.shareCommissionType === 'percentage') {
                estimatedCommission = Math.round((order.totalPrice * settings.shareCommissionRate) / 100);
            } else {
                estimatedCommission = settings.shareFixedCommission;
            }

            return {
                _id: order._id,
                orderNumber: String(order._id).slice(-8).toUpperCase(),
                totalPrice: order.totalPrice,
                orderStatus: order.orderStatus,
                createdAt: order.createdAt,
                deliveredAt: order.deliveredAt,
                returnPolicyDays: returnDays,
                returnWindowEndsAt,
                countdown: {
                    msRemaining,
                    daysRemaining,
                    hoursRemaining,
                    minutesRemaining,
                    secondsRemaining,
                    isExpired,
                },
                status,
                statusLabel,
                isLeaderboardQualified: status === 'success' && order.totalPrice >= minLeaderboard,
                commissionAmount: estimatedCommission,
                referralCommissionPaid: order.referralCommissionPaid || false,
                items: (order.orderItems || []).map((item: any) => ({
                    name: item.name,
                    image: item.image,
                    quantity: item.quantity,
                    price: item.sellingPrice,
                })),
            };
        });

        // Summary metrics
        const totalReferred = referredOrders.length;
        const inReturnWindowCount = referredOrders.filter((o: any) => o.status === 'in_return_window').length;
        const successCount = referredOrders.filter((o: any) => o.status === 'success').length;
        const leaderboardQualifiedCount = referredOrders.filter((o: any) => o.isLeaderboardQualified).length;
        const totalVerifiedRevenue = referredOrders
            .filter((o: any) => o.status === 'success')
            .reduce((sum: number, o: any) => sum + o.totalPrice, 0);

        res.status(200).json(
            ApiResponse.success({
                orders: referredOrders,
                summary: {
                    totalReferred,
                    inReturnWindowCount,
                    successCount,
                    leaderboardQualifiedCount,
                    totalVerifiedRevenue,
                    returnPolicyDays: returnDays,
                    minPurchaseThreshold: minLeaderboard,
                },
            }, 'Referred orders retrieved')
        );
    }
);
