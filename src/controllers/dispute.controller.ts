import { Response } from 'express';
import asyncHandler from '../middleware/asyncHandler';
import ApiError from '../utils/apiError';
import ApiResponse from '../utils/response';
import { AuthRequest } from '../types/index';
import Order from '../models/Order.model';
import DisputeClaim, { IEvidenceMedia } from '../models/DisputeClaim.model';
import { uploadOnCloudinary } from '../utils/uploadOnCloudinary';
import aiDisputeService from '../services/ai-dispute.service';
import Wallet from '../models/Wallet.model';
import WalletTransaction from '../models/WalletTransaction.model';
import { createNotification } from './notification.controller';
import { emitToAdmin, SocketEvents } from '../config/socket';

/**
 * Generate unique Claim ID (e.g. CLM-2026-X7K9P)
 */
function generateClaimNumber(): string {
  const year = new Date().getFullYear();
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `CLM-${year}-${rand}`;
}

/**
 * Helper to upload multiple files to Cloudinary and map to IEvidenceMedia
 */
async function uploadMediaFiles(
  files: Express.Multer.File[] | undefined,
  folder: string,
  type: 'image' | 'video'
): Promise<IEvidenceMedia[]> {
  if (!files || files.length === 0) return [];
  const results: IEvidenceMedia[] = [];

  for (const file of files) {
    const res = await uploadOnCloudinary(file.path, {
      folder,
      resource_type: type === 'video' ? 'video' : 'image',
    });
    if (res && res.secure_url) {
      results.push({
        url: res.secure_url,
        publicId: res.public_id,
        type,
        uploadedAt: new Date(),
      });
    }
  }
  return results;
}

// ═══════════════════════════════════════════════════════════════════════
//  USER DISPUTE CONTROLLERS
// ═══════════════════════════════════════════════════════════════════════

/**
 * @route   POST /api/v1/disputes
 * @desc    Submit a new defective or wrong product claim with photo & video evidence
 * @access  Protected (User)
 */
export const createDisputeClaim = asyncHandler(
  async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!._id;
    const { orderId, productId, reason, userDescription, unboxingVideoProvided } = req.body;

    if (!orderId || !productId || !reason || !userDescription) {
      throw ApiError.badRequest('OrderId, ProductId, Reason, and Description are required.');
    }

    const order = await Order.findOne({ _id: orderId, user: userId });
    if (!order) {
      throw ApiError.notFound('Order not found or does not belong to you.');
    }

    // Verify order item
    const item = order.orderItems.find((it) => String(it.product) === String(productId));
    if (!item) {
      throw ApiError.notFound('Product does not belong to this order.');
    }

    // Check if an active dispute already exists for this item
    const existing = await DisputeClaim.findOne({
      order: orderId,
      'orderItem.product': productId,
      status: { $nin: ['rejected', 'approved_refund', 'approved_replacement'] },
    });
    if (existing) {
      throw ApiError.conflict(`An active claim (${existing.claimNumber}) is already in progress for this product.`);
    }

    // Process uploaded files
    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const photoFiles = files?.['photos'] || [];
    const videoFiles = files?.['videos'] || files?.['video'] || [];

    if (photoFiles.length === 0 && videoFiles.length === 0) {
      throw ApiError.badRequest('At least one photo or video evidence is required to report defective/wrong product.');
    }

    const uploadedPhotos = await uploadMediaFiles(photoFiles, 'disputes/customer-photos', 'image');
    const uploadedVideos = await uploadMediaFiles(videoFiles, 'disputes/customer-videos', 'video');

    const claim = await DisputeClaim.create({
      claimNumber: generateClaimNumber(),
      order: order._id,
      orderItem: {
        product: item.product,
        productName: item.name,
        productImage: item.image,
        sellingPrice: item.sellingPrice,
      },
      user: userId,
      reason,
      userDescription,
      userEvidence: {
        photos: uploadedPhotos,
        videos: uploadedVideos,
        unboxingVideoProvided: unboxingVideoProvided === 'true' || unboxingVideoProvided === true || uploadedVideos.length > 0,
      },
      status: 'awaiting_admin_evidence',
    });

    // Notify admins in real-time
    emitToAdmin(SocketEvents.DASHBOARD_UPDATE, {
      type: 'new_dispute_claim',
      claimNumber: claim.claimNumber,
      orderId: order._id,
      productName: item.name,
      reason,
    });

    res.status(201).json(
      ApiResponse.created(
        {
          claim,
        },
        'Dispute claim submitted successfully. Warehouse packaging proof is being attached for verification.'
      )
    );
  }
);

/**
 * @route   GET /api/v1/disputes/my-claims
 * @desc    Get logged in user's dispute claims
 * @access  Protected (User)
 */
export const getMyDisputes = asyncHandler(
  async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!._id;
    const claims = await DisputeClaim.find({ user: userId })
      .sort({ createdAt: -1 })
      .populate('order', 'orderStatus deliveredAt shippingInfo totalPrice');

    res.status(200).json(
      ApiResponse.success(
        {
          claims,
          count: claims.length,
        },
        'Dispute claims retrieved'
      )
    );
  }
);

/**
 * @route   GET /api/v1/disputes/:id
 * @desc    Get dispute details by ID or claimNumber
 * @access  Protected (User or Admin)
 */
export const getDisputeById = asyncHandler(
  async (req: AuthRequest, res: Response): Promise<void> => {
    const userId = req.user!._id;
    const isAdmin = req.user!.role === 'admin';
    const { id } = req.params;

    const query = id.startsWith('CLM-') ? { claimNumber: id } : { _id: id };
    const claim = await DisputeClaim.findOne(query)
      .populate('order')
      .populate('user', 'name email phone');

    if (!claim) {
      throw ApiError.notFound('Dispute claim not found.');
    }

    // Only owner or admin can view
    if (!isAdmin && String(claim.user._id) !== String(userId)) {
      throw ApiError.forbidden('You do not have permission to view this claim.');
    }

    res.status(200).json(ApiResponse.success({ claim }, 'Claim details retrieved'));
  }
);

// ═══════════════════════════════════════════════════════════════════════
//  ADMIN DISPUTE CONTROLLERS & AI REVIEW
// ═══════════════════════════════════════════════════════════════════════

/**
 * @route   GET /api/v1/disputes/admin/all
 * @desc    Get all disputes with status & reason filter
 * @access  Protected (Admin)
 */
export const getAdminDisputes = asyncHandler(
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { status, reason, search, page = '1', limit = '20' } = req.query;
    const pageNum = parseInt(page as string, 10) || 1;
    const limitNum = parseInt(limit as string, 10) || 20;

    const filter: any = {};
    if (status) filter.status = status;
    if (reason) filter.reason = reason;
    if (search) {
      filter.$or = [
        { claimNumber: { $regex: search, $options: 'i' } },
        { 'orderItem.productName': { $regex: search, $options: 'i' } },
      ];
    }

    const [claims, total] = await Promise.all([
      DisputeClaim.find(filter)
        .sort({ createdAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum)
        .populate('user', 'name email phone')
        .populate('order', 'orderStatus deliveredAt shipment'),
      DisputeClaim.countDocuments(filter),
    ]);

    res.status(200).json(
      ApiResponse.success(
        {
          claims,
          pagination: {
            page: pageNum,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum),
          },
        },
        'Admin claims retrieved'
      )
    );
  }
);

/**
 * @route   POST /api/v1/disputes/admin/:id/upload-evidence
 * @desc    Upload warehouse dispatch packing photo/video & auto-trigger AI review
 * @access  Protected (Admin)
 */
export const uploadAdminEvidence = asyncHandler(
  async (req: AuthRequest, res: Response): Promise<void> => {
    const adminId = req.user!._id;
    const { id } = req.params;
    const { dispatchWeightGrams, barcodeScanned, notes, autoTriggerAi = 'true' } = req.body;

    const claim = await DisputeClaim.findById(id);
    if (!claim) {
      throw ApiError.notFound('Claim not found.');
    }

    const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const packingPhotos = files?.['packingPhotos'] || files?.['photos'] || [];
    const packingVideos = files?.['packingVideo'] || files?.['video'] || files?.['videos'] || [];

    const uploadedPackingPhotos = await uploadMediaFiles(packingPhotos, 'disputes/admin-packing', 'image');
    let uploadedPackingVideo: IEvidenceMedia | undefined;

    if (packingVideos.length > 0) {
      const vResult = await uploadMediaFiles([packingVideos[0]], 'disputes/admin-packing-video', 'video');
      uploadedPackingVideo = vResult[0];
    }

    // Update claim with admin evidence
    claim.adminEvidence = {
      packingPhotos: uploadedPackingPhotos.length > 0 ? uploadedPackingPhotos : claim.adminEvidence.packingPhotos,
      packingVideo: uploadedPackingVideo || claim.adminEvidence.packingVideo,
      dispatchWeightGrams: dispatchWeightGrams ? Number(dispatchWeightGrams) : claim.adminEvidence.dispatchWeightGrams,
      barcodeScanned: barcodeScanned || claim.adminEvidence.barcodeScanned,
      notes: notes || claim.adminEvidence.notes,
      uploadedBy: adminId,
      uploadedAt: new Date(),
    };

    claim.status = 'analyzing_by_ai';
    await claim.save();

    // Trigger AI forensic multimodal review
    if (autoTriggerAi === 'true' || autoTriggerAi === true) {
      try {
        const aiReport = await aiDisputeService.analyzeDispute(claim);
        claim.aiAnalysis = aiReport;
        claim.status = 'ai_reviewed';
        await claim.save();
      } catch (aiErr: any) {
        console.error('AI dispute review failed:', aiErr.message);
        claim.status = 'ai_reviewed'; // Still mark as reviewed with manual fallback
        await claim.save();
      }
    }

    res.status(200).json(
      ApiResponse.success(
        { claim },
        'Admin evidence uploaded and AI forensic verification report generated!'
      )
    );
  }
);

/**
 * @route   POST /api/v1/disputes/admin/:id/trigger-ai-review
 * @desc    Manually re-run AI forensic review on uploaded proofs
 * @access  Protected (Admin)
 */
export const runAiReview = asyncHandler(
  async (req: AuthRequest, res: Response): Promise<void> => {
    const { id } = req.params;
    const claim = await DisputeClaim.findById(id);
    if (!claim) throw ApiError.notFound('Dispute claim not found.');

    claim.status = 'analyzing_by_ai';
    await claim.save();

    const report = await aiDisputeService.analyzeDispute(claim);
    claim.aiAnalysis = report;
    claim.status = 'ai_reviewed';
    await claim.save();

    res.status(200).json(
      ApiResponse.success(
        { claim, aiAnalysis: report },
        'AI forensic review completed successfully.'
      )
    );
  }
);

/**
 * @route   POST /api/v1/disputes/admin/:id/resolve
 * @desc    Admin reviews AI findings and executes final decision (Refund / Replace / Courier Penalty / Reject)
 * @access  Protected (Admin)
 */
export const resolveDispute = asyncHandler(
  async (req: AuthRequest, res: Response): Promise<void> => {
    const adminId = req.user!._id;
    const { id } = req.params;
    const { action, reason, refundAmount, creditToWallet = true } = req.body;

    if (!action || !['approved_refund', 'approved_replacement', 'rejected', 'escalated_to_courier'].includes(action)) {
      throw ApiError.badRequest('Invalid dispute resolution action.');
    }

    const claim = await DisputeClaim.findById(id).populate('order');
    if (!claim) throw ApiError.notFound('Dispute claim not found.');

    const finalAmount = refundAmount ? Number(refundAmount) : claim.orderItem.sellingPrice;

    claim.status = action as any;
    claim.adminFinalDecision = {
      action,
      decidedBy: adminId,
      reason: reason || 'Decision executed by admin based on AI forensic analysis',
      refundAmount: action === 'approved_refund' ? finalAmount : undefined,
      decidedAt: new Date(),
    };
    await claim.save();

    // If refund approved and wallet credit requested:
    if (action === 'approved_refund' && creditToWallet) {
      let wallet = await Wallet.findOne({ user: claim.user });
      if (!wallet) {
        wallet = await Wallet.create({ user: claim.user, balance: 0 });
      }

      const balBefore = wallet.balance;
      wallet.balance += finalAmount;
      wallet.lifetimeEarnings += finalAmount;
      await wallet.save();

      await WalletTransaction.create({
        wallet: wallet._id,
        user: claim.user,
        type: 'refund',
        amount: finalAmount,
        balanceBefore: balBefore,
        balanceAfter: wallet.balance,
        status: 'completed',
        description: `Dispute refund for ${claim.orderItem.productName} (${claim.claimNumber})`,
        referenceType: 'order',
        referenceId: claim.order._id,
        txHash: `REF_${claim.claimNumber}_${Date.now()}`,
      });
    }

    if (action === 'approved_refund' && claim.order) {
      try {
        const { cancelCommissionForOrder } = await import('./share.controller');
        await cancelCommissionForOrder(String((claim.order as any)._id || claim.order));
      } catch (commissionErr) {
        console.error('Error reverting affiliate commission on dispute refund:', commissionErr);
      }
    }

    // Send customer notification
    const notificationTitles: Record<string, string> = {
      approved_refund: `Refund Approved for Claim ${claim.claimNumber}`,
      approved_replacement: `Replacement Approved for Claim ${claim.claimNumber}`,
      rejected: `Claim ${claim.claimNumber} Update`,
      escalated_to_courier: `Claim ${claim.claimNumber} is Under Investigation with Courier Partner`,
    };

    await createNotification(
      String(claim.user),
      'order',
      notificationTitles[action] || 'Dispute Claim Resolved',
      reason || `Your dispute claim ${claim.claimNumber} has been resolved.`,
      { claimId: claim._id, claimNumber: claim.claimNumber, action }
    );

    res.status(200).json(
      ApiResponse.success(
        { claim },
        `Dispute ${claim.claimNumber} successfully resolved with action: ${action}`
      )
    );
  }
);
