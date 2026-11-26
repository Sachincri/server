import mongoose, { Document, Schema } from "mongoose";

export interface ICampaign extends Document {
  topic: string;
  audienceType: string;
  tone: string;
  channels: string[];
  couponId?: mongoose.Types.ObjectId;
  couponCode?: string;
  productId?: mongoose.Types.ObjectId;
  categoryId?: mongoose.Types.ObjectId;
  ctaUrl: string;
  payload: {
    pushTitle?: string;
    pushBody?: string;
    pushDeepLink?: string;
    whatsappText?: string;
    whatsappButtons?: string[];
    emailSubject?: string;
    emailHtml?: string;
    imageUrl?: string | null;
    storeName?: string;
    storeLogo?: string | null;
  };
  status: "draft" | "scheduled" | "sending" | "sent" | "failed";
  scheduledAt?: Date | null;
  sentAt?: Date | null;
  stats: {
    totalRecipients: number;
    sentCount: number;
    deliveredCount: number;
    failedCount: number;
    opens: number;
    clicks: number;
  };
  createdBy?: mongoose.Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

const CampaignSchema = new Schema<ICampaign>(
  {
    topic: { type: String, required: true, trim: true },
    audienceType: { type: String, required: true, default: "All Customers" },
    tone: { type: String, default: "professional" },
    channels: { type: [String], default: ["push", "whatsapp", "email"] },
    couponId: { type: Schema.Types.ObjectId, ref: "Coupon", default: null },
    couponCode: { type: String, default: "" },
    productId: { type: Schema.Types.ObjectId, ref: "Product", default: null },
    categoryId: { type: Schema.Types.ObjectId, ref: "Category", default: null },
    ctaUrl: { type: String, default: "/" },
    payload: {
      pushTitle: { type: String, default: "" },
      pushBody: { type: String, default: "" },
      pushDeepLink: { type: String, default: "" },
      whatsappText: { type: String, default: "" },
      whatsappButtons: { type: [String], default: [] },
      emailSubject: { type: String, default: "" },
      emailHtml: { type: String, default: "" },
      imageUrl: { type: String, default: null },
      storeName: { type: String, default: "" },
      storeLogo: { type: String, default: null },
    },
    status: {
      type: String,
      enum: ["draft", "scheduled", "sending", "sent", "failed"],
      default: "draft",
      index: true,
    },
    scheduledAt: { type: Date, default: null, index: true },
    sentAt: { type: Date, default: null },
    stats: {
      totalRecipients: { type: Number, default: 0 },
      sentCount: { type: Number, default: 0 },
      deliveredCount: { type: Number, default: 0 },
      failedCount: { type: Number, default: 0 },
      opens: { type: Number, default: 0 },
      clicks: { type: Number, default: 0 },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);

CampaignSchema.index({ status: 1, scheduledAt: 1 });
CampaignSchema.index({ createdAt: -1 });

export default mongoose.models.Campaign
  ? (mongoose.models.Campaign as mongoose.Model<ICampaign>)
  : mongoose.model<ICampaign>("Campaign", CampaignSchema);
