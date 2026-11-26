import { Request, Response, NextFunction } from 'express';
import asyncHandler from '../middleware/asyncHandler';
import ApiError from '../utils/apiError';
import ApiResponse from '../utils/response';
import Coupon from '../models/Coupon.model';
import User from '../models/User.model';
import Notification from '../models/Notification.model';
import emailService from '../services/email.Service';
import mongoose from 'mongoose';

type NormalizedCouponFields = {
    code?: string;
    description?: string;
    discountType?: 'percentage' | 'fixed';
    discountAmount?: number;
    minPurchaseAmount?: number;
    maxDiscountAmount?: number | null;
    startDate?: Date;
    expiryDate?: Date;
    usageLimit?: number | null;
    isActive?: boolean;
};

/**
 * Extracts and validates allowed coupon fields, accepting both canonical model keys
 * and common API aliases (`discountValue`, `minOrderAmount`, `expiresAt`).
 */
export function buildValidatedCouponFields(
    rawBody: Record<string, any>,
    options: { requireCoreFields?: boolean; currentDiscountType?: 'percentage' | 'fixed'; currentDiscountAmount?: number } = {}
): NormalizedCouponFields {
    const body = rawBody || {};
    const updates: NormalizedCouponFields = {};

    const hasCode = Object.prototype.hasOwnProperty.call(body, 'code');
    if (hasCode) {
        if (typeof body.code !== 'string' || !body.code.trim()) {
            throw ApiError.badRequest('Coupon code is required');
        }
        updates.code = body.code.trim().toUpperCase();
    } else if (options.requireCoreFields) {
        throw ApiError.badRequest('Coupon code is required');
    }

    if (Object.prototype.hasOwnProperty.call(body, 'description') && body.description !== undefined) {
        updates.description = typeof body.description === 'string' ? body.description.trim() : String(body.description);
    }

    if (Object.prototype.hasOwnProperty.call(body, 'discountType') && body.discountType !== undefined) {
        if (body.discountType !== 'percentage' && body.discountType !== 'fixed') {
            throw ApiError.badRequest('Discount type must be either percentage or fixed');
        }
        updates.discountType = body.discountType;
    } else if (options.requireCoreFields) {
        throw ApiError.badRequest('Discount type is required');
    }

    const rawDiscount = Object.prototype.hasOwnProperty.call(body, 'discountAmount')
        ? body.discountAmount
        : Object.prototype.hasOwnProperty.call(body, 'discountValue')
            ? body.discountValue
            : undefined;

    if (rawDiscount !== undefined) {
        const parsedAmount = Number(rawDiscount);
        if (rawDiscount === '' || rawDiscount === null || !Number.isFinite(parsedAmount) || parsedAmount < 0) {
            throw ApiError.badRequest('Discount amount must be a valid non-negative number');
        }
        updates.discountAmount = parsedAmount;
    } else if (options.requireCoreFields) {
        throw ApiError.badRequest('Discount amount is required');
    }

    const effectiveType = updates.discountType ?? options.currentDiscountType;
    const effectiveAmount = updates.discountAmount ?? options.currentDiscountAmount;
    if (effectiveType === 'percentage' && effectiveAmount !== undefined && effectiveAmount > 100) {
        throw ApiError.badRequest('Percentage discount cannot exceed 100%');
    }

    const rawMinPurchase = Object.prototype.hasOwnProperty.call(body, 'minPurchaseAmount')
        ? body.minPurchaseAmount
        : Object.prototype.hasOwnProperty.call(body, 'minOrderAmount')
            ? body.minOrderAmount
            : undefined;

    if (rawMinPurchase !== undefined) {
        if (rawMinPurchase === '' || rawMinPurchase === null) {
            updates.minPurchaseAmount = 0;
        } else {
            const parsedMin = Number(rawMinPurchase);
            if (!Number.isFinite(parsedMin) || parsedMin < 0) {
                throw ApiError.badRequest('Minimum purchase amount must be a valid non-negative number');
            }
            updates.minPurchaseAmount = parsedMin;
        }
    }

    if (Object.prototype.hasOwnProperty.call(body, 'maxDiscountAmount') && body.maxDiscountAmount !== undefined) {
        if (body.maxDiscountAmount === '' || body.maxDiscountAmount === null) {
            updates.maxDiscountAmount = null;
        } else {
            const parsedMax = Number(body.maxDiscountAmount);
            if (!Number.isFinite(parsedMax) || parsedMax < 0) {
                throw ApiError.badRequest('Maximum discount amount must be a non-negative number');
            }
            updates.maxDiscountAmount = parsedMax;
        }
    }

    if (Object.prototype.hasOwnProperty.call(body, 'startDate') && body.startDate !== undefined && body.startDate !== '') {
        const parsedStart = new Date(body.startDate);
        if (Number.isNaN(parsedStart.getTime())) {
            throw ApiError.badRequest('Invalid start date');
        }
        updates.startDate = parsedStart;
    }

    const rawExpiry = Object.prototype.hasOwnProperty.call(body, 'expiryDate')
        ? body.expiryDate
        : Object.prototype.hasOwnProperty.call(body, 'expiresAt')
            ? body.expiresAt
            : undefined;

    if (rawExpiry !== undefined) {
        if (!rawExpiry) {
            throw ApiError.badRequest('Expiry date is required');
        }
        const parsedExpiry = new Date(rawExpiry);
        if (Number.isNaN(parsedExpiry.getTime())) {
            throw ApiError.badRequest('Invalid expiry date');
        }
        updates.expiryDate = parsedExpiry;
    } else if (options.requireCoreFields) {
        throw ApiError.badRequest('Expiry date is required');
    }

    if (Object.prototype.hasOwnProperty.call(body, 'usageLimit')) {
        if (body.usageLimit === null || body.usageLimit === '' || body.usageLimit === undefined) {
            updates.usageLimit = null;
        } else {
            const parsedLimit = Number(body.usageLimit);
            if (!Number.isFinite(parsedLimit) || !Number.isInteger(parsedLimit) || parsedLimit < 1) {
                throw ApiError.badRequest('Usage limit must be a positive whole number or unlimited');
            }
            updates.usageLimit = parsedLimit;
        }
    }

    if (Object.prototype.hasOwnProperty.call(body, 'isActive') && body.isActive !== undefined) {
        if (typeof body.isActive === 'boolean') {
            updates.isActive = body.isActive;
        } else if (body.isActive === 'true' || body.isActive === 'false') {
            updates.isActive = body.isActive === 'true';
        } else {
            throw ApiError.badRequest('isActive must be a boolean');
        }
    }

    return updates;
}

// @desc    Create a new coupon
// @route   POST /api/v1/coupons
// @access  Admin
export const createCoupon = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const validatedData = buildValidatedCouponFields(req.body, { requireCoreFields: true });

    const existingCoupon = await Coupon.findOne({ code: validatedData.code });
    if (existingCoupon) {
        return next(ApiError.conflict('Coupon with this code already exists'));
    }

    const coupon = await Coupon.create(validatedData);

    res.status(201).json(ApiResponse.created(coupon, 'Coupon created successfully'));
});

// @desc    Get all coupons
// @route   GET /api/v1/coupons
// @access  Admin
export const getAllCoupons = asyncHandler(async (_req: Request, res: Response) => {
    const coupons = await Coupon.find().sort({ createdAt: -1 });
    res.status(200).json(ApiResponse.success(coupons, 'Coupons fetched successfully'));
});

// @desc    Update a coupon
// @route   PUT/PATCH /api/v1/coupons/:id
// @access  Admin
export const updateCoupon = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return next(ApiError.badRequest('Invalid coupon ID'));
    }

    const existingCoupon = await Coupon.findById(req.params.id);
    if (!existingCoupon) {
        return next(ApiError.notFound('Coupon not found'));
    }

    const updates = buildValidatedCouponFields(req.body, {
        requireCoreFields: false,
        currentDiscountType: existingCoupon.discountType,
        currentDiscountAmount: existingCoupon.discountAmount,
    });

    if (Object.keys(updates).length === 0) {
        return next(ApiError.badRequest('No valid fields provided to update'));
    }

    if (updates.code) {
        const duplicateCoupon = await Coupon.findOne({
            code: updates.code,
            _id: { $ne: existingCoupon._id },
        });
        if (duplicateCoupon) {
            return next(ApiError.conflict('Coupon with this code already exists'));
        }
    }

    const coupon = await Coupon.findByIdAndUpdate(
        existingCoupon._id,
        { $set: updates },
        {
            new: true,
            runValidators: true,
        }
    );

    if (!coupon) {
        return next(ApiError.notFound('Coupon not found'));
    }

    res.status(200).json(ApiResponse.success(coupon, 'Coupon updated successfully'));
});

// @desc    Delete a coupon
// @route   DELETE /api/v1/coupons/:id
// @access  Admin
export const deleteCoupon = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const coupon = await Coupon.findByIdAndDelete(req.params.id);

    if (!coupon) {
        return next(ApiError.notFound('Coupon not found'));
    }

    res.status(200).json(ApiResponse.success(null, 'Coupon deleted successfully'));
});

// @desc    Assign coupon to a specific user
// @route   POST /api/v1/coupons/assign
// @access  Admin
export const assignCouponToUser = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const { couponId, userId } = req.body;

    const coupon = await Coupon.findById(couponId);
    if (!coupon) {
        return next(ApiError.notFound('Coupon not found'));
    }

    if (!coupon.isActive) {
        return next(ApiError.badRequest('Coupon is inactive'));
    }

    if (new Date(coupon.expiryDate) < new Date()) {
        return next(ApiError.badRequest('Coupon has expired'));
    }

    const user = await User.findById(userId);
    if (!user) {
        return next(ApiError.notFound('User not found'));
    }

    // Check if already assigned
    const alreadyAssigned = user.coupons.find(c => c.coupon.toString() === couponId);
    if (alreadyAssigned) {
        return next(ApiError.conflict('User already has this coupon'));
    }

    // Add to User's coupons
    user.coupons.push({
        coupon: coupon._id as mongoose.Types.ObjectId,
        isUsed: false,
        assignedAt: new Date()
    });
    await user.save();

    // Add to Coupon's assignedUsers
    coupon.assignedUsers.push(user._id as mongoose.Types.ObjectId);
    await coupon.save();

    // Create Notification
    await Notification.create({
        recipient: user._id,
        type: 'promotional',
        title: 'New Coupon Received! 🎉',
        message: `You've received a special coupon: ${coupon.code}. Use it to get ${coupon.discountType === 'percentage' ? coupon.discountAmount + '%' : 'FLAT ' + coupon.discountAmount} OFF!`,
    });

    // Send Email
    const emailMessage = `
    <h1>Congratulations!</h1>
    <p>You have received a special discount coupon.</p>
    <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; text-align: center; margin: 20px 0;">
      <h2 style="color: #4f46e5; font-size: 24px;">${coupon.code}</h2>
      <p>Use this code at checkout to get <strong>${coupon.discountType === 'percentage' ? coupon.discountAmount + '%' : '₹' + coupon.discountAmount} OFF</strong></p>
      <p style="font-size: 12px; color: #6b7280;">Valid until ${new Date(coupon.expiryDate).toLocaleDateString()}</p>
    </div>
    <p>Happy Shopping!</p>
  `;

    try {
        await emailService.sendEmail({
            email: user.email,
            subject: 'You chose a gift! 🎁',
            message: `You received a coupon: ${coupon.code}`,
            html: emailMessage
        });
    } catch (error) {
        // Log error but don't fail the request
        console.error('Failed to send coupon email', error);
    }

    res.status(200).json(ApiResponse.success(null, 'Coupon assigned to user successfully'));
});

// @desc    Validate coupon
// @route   POST /api/v1/coupons/validate
// @access  Public (Users)
export const validateCoupon = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const { code, amount } = req.body;

    const coupon = await Coupon.findOne({ code: code.toUpperCase(), isActive: true });

    if (!coupon) {
        return next(ApiError.notFound('Invalid or inactive coupon code'));
    }

    if (new Date(coupon.expiryDate) < new Date()) {
        return next(ApiError.badRequest('Coupon has expired'));
    }

    if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) {
        return next(ApiError.badRequest('Coupon usage limit exceeded'));
    }

    if (amount < coupon.minPurchaseAmount) {
        return next(ApiError.badRequest(`Minimum purchase of ₹${coupon.minPurchaseAmount} required`));
    }

    // Calculate discount
    let discount = 0;
    if (coupon.discountType === 'percentage') {
        discount = (amount * coupon.discountAmount) / 100;
        if (coupon.maxDiscountAmount) {
            discount = Math.min(discount, coupon.maxDiscountAmount);
        }
    } else {
        discount = coupon.discountAmount;
    }

    // Ensure discount doesn't exceed total amount
    discount = Math.min(discount, amount);

    res.status(200).json(ApiResponse.success({
        code: coupon.code,
        discountType: coupon.discountType,
        discountAmount: discount,
        finalAmount: amount - discount
    }, 'Coupon applied successfully'));
});
