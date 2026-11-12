import mongoose, { Document, Schema } from 'mongoose';

export type DisputeReason = 
  | 'defective_product'
  | 'wrong_product'
  | 'missing_items'
  | 'damaged_in_transit'
  | 'tampered_box';

export type DisputeStatus = 
  | 'submitted_by_user'       // User ne claim submit kiya
  | 'awaiting_admin_evidence' // Admin se packing video upload hona baki hai
  | 'analyzing_by_ai'         // AI video aur photos compare kar raha hai
  | 'ai_reviewed'             // AI report ready hai, admin review ke liye
  | 'approved_refund'         // Refund approve ho gaya
  | 'approved_replacement'    // Replacement dispatch ho raha hai
  | 'rejected'                // Fraud ya false claim detect hua
  | 'escalated_to_courier';   // Courier partner se claim recover hoga

export interface IEvidenceMedia {
  url: string;
  publicId?: string;
  type: 'image' | 'video';
  uploadedAt: Date;
}

export interface IAiDisputeAnalysis {
  verdict: 'CUSTOMER_GENUINE' | 'SELLER_MISTAKE' | 'COURIER_TAMPERING_FRAUD' | 'SUSPECTED_CUSTOMER_FRAUD' | 'INCONCLUSIVE';
  confidenceScore: number; // 0 to 100%
  summaryHindi: string;    // Admin ke liye clear summary
  summaryEnglish: string;
  keyObservations: string[]; // Detailed visual forensic points
  packagingTapeTampered: boolean;
  itemMismatchDetected: boolean;
  damageTypeDetected: 'transit_impact' | 'manufacturing_defect' | 'user_inflicted' | 'none';
  recommendedAction: 'REFUND' | 'REPLACE' | 'REJECT' | 'COURIER_CLAIM' | 'MANUAL_INSPECTION';
  analyzedAt: Date;
  rawResponse?: string;
}

export interface IDisputeClaim extends Document {
  claimNumber: string; // e.g. "CLM-2026-98124"
  order: mongoose.Types.ObjectId;
  orderItem: {
    product: mongoose.Types.ObjectId;
    productName: string;
    productImage?: string;
    sellingPrice: number;
    expectedSerialOrBarcode?: string;
  };
  user: mongoose.Types.ObjectId;
  reason: DisputeReason;
  userDescription: string;
  
  // User evidence (Photos & Unboxing/Defect Videos)
  userEvidence: {
    photos: IEvidenceMedia[];
    videos: IEvidenceMedia[];
    unboxingVideoProvided: boolean;
  };

  // Admin / Warehouse packaging proof
  adminEvidence: {
    packingPhotos: IEvidenceMedia[];
    packingVideo?: IEvidenceMedia;
    dispatchWeightGrams?: number;
    barcodeScanned?: string;
    uploadedBy?: mongoose.Types.ObjectId;
    uploadedAt?: Date;
    notes?: string;
  };

  // AI Multimodal Forensic Analysis
  aiAnalysis?: IAiDisputeAnalysis;

  status: DisputeStatus;
  adminFinalDecision?: {
    action: 'approved_refund' | 'approved_replacement' | 'rejected' | 'escalated_to_courier';
    decidedBy: mongoose.Types.ObjectId;
    reason: string;
    refundAmount?: number;
    decidedAt: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const disputeClaimSchema = new Schema<IDisputeClaim>(
  {
    claimNumber: {
      type: String,
      unique: true,
      required: true,
      index: true,
    },
    order: {
      type: Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true,
    },
    orderItem: {
      product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
      productName: { type: String, required: true },
      productImage: { type: String },
      sellingPrice: { type: Number, required: true },
      expectedSerialOrBarcode: { type: String },
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    reason: {
      type: String,
      enum: ['defective_product', 'wrong_product', 'missing_items', 'damaged_in_transit', 'tampered_box'],
      required: true,
    },
    userDescription: {
      type: String,
      required: true,
      maxlength: 2000,
    },
    userEvidence: {
      photos: [
        {
          url: { type: String, required: true },
          publicId: String,
          type: { type: String, default: 'image' },
          uploadedAt: { type: Date, default: Date.now },
        },
      ],
      videos: [
        {
          url: { type: String, required: true },
          publicId: String,
          type: { type: String, default: 'video' },
          uploadedAt: { type: Date, default: Date.now },
        },
      ],
      unboxingVideoProvided: { type: Boolean, default: false },
    },
    adminEvidence: {
      packingPhotos: [
        {
          url: { type: String, required: true },
          publicId: String,
          type: { type: String, default: 'image' },
          uploadedAt: { type: Date, default: Date.now },
        },
      ],
      packingVideo: {
        url: String,
        publicId: String,
        type: { type: String, default: 'video' },
        uploadedAt: Date,
      },
      dispatchWeightGrams: Number,
      barcodeScanned: String,
      uploadedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      uploadedAt: Date,
      notes: String,
    },
    aiAnalysis: {
      verdict: {
        type: String,
        enum: ['CUSTOMER_GENUINE', 'SELLER_MISTAKE', 'COURIER_TAMPERING_FRAUD', 'SUSPECTED_CUSTOMER_FRAUD', 'INCONCLUSIVE'],
      },
      confidenceScore: Number,
      summaryHindi: String,
      summaryEnglish: String,
      keyObservations: [{ type: String }],
      packagingTapeTampered: Boolean,
      itemMismatchDetected: Boolean,
      damageTypeDetected: {
        type: String,
        enum: ['transit_impact', 'manufacturing_defect', 'user_inflicted', 'none'],
      },
      recommendedAction: {
        type: String,
        enum: ['REFUND', 'REPLACE', 'REJECT', 'COURIER_CLAIM', 'MANUAL_INSPECTION'],
      },
      analyzedAt: Date,
      rawResponse: String,
    },
    status: {
      type: String,
      enum: [
        'submitted_by_user',
        'awaiting_admin_evidence',
        'analyzing_by_ai',
        'ai_reviewed',
        'approved_refund',
        'approved_replacement',
        'rejected',
        'escalated_to_courier',
      ],
      default: 'awaiting_admin_evidence',
      index: true,
    },
    adminFinalDecision: {
      action: {
        type: String,
        enum: ['approved_refund', 'approved_replacement', 'rejected', 'escalated_to_courier'],
      },
      decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      reason: String,
      refundAmount: Number,
      decidedAt: Date,
    },
  },
  { timestamps: true }
);

// Indexes for fast lookup
disputeClaimSchema.index({ user: 1, createdAt: -1 });
disputeClaimSchema.index({ order: 1 });
disputeClaimSchema.index({ status: 1 });

export default mongoose.model<IDisputeClaim>('DisputeClaim', disputeClaimSchema);

