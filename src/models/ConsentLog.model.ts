import mongoose, { Document, Schema } from "mongoose";

export type ConsentPurpose =
  | "cookies_essential"
  | "cookies_analytics"
  | "cookies_marketing"
  | "privacy_notice"
  | "marketing_email"
  | "marketing_whatsapp";

export type ConsentStatus = "granted" | "withdrawn";

export interface IConsentLog extends Document {
  userId?: mongoose.Types.ObjectId | null;
  anonymousId?: string;
  email?: string;
  purpose: ConsentPurpose;
  status: ConsentStatus;
  policyVersion: string;
  source: string;
  ipAddress?: string;
  userAgent?: string;
  timestamp: Date;
}

const consentLogSchema = new Schema<IConsentLog>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    anonymousId: {
      type: String,
      trim: true,
      index: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
    },
    purpose: {
      type: String,
      enum: [
        "cookies_essential",
        "cookies_analytics",
        "cookies_marketing",
        "privacy_notice",
        "marketing_email",
        "marketing_whatsapp",
      ],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["granted", "withdrawn"],
      required: true,
    },
    policyVersion: {
      type: String,
      default: "v1.0",
      trim: true,
    },
    source: {
      type: String,
      default: "web",
      trim: true,
    },
    ipAddress: {
      type: String,
      trim: true,
    },
    userAgent: {
      type: String,
      trim: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  { timestamps: false }
);

consentLogSchema.index({ userId: 1, purpose: 1, timestamp: -1 });
consentLogSchema.index({ anonymousId: 1, timestamp: -1 });

const ConsentLog = mongoose.model<IConsentLog>("ConsentLog", consentLogSchema);

export default ConsentLog;
