import crypto from "crypto";
import mongoose from "mongoose";
import User from "../models/User.model";
import Order from "../models/Order.model";
import ConsentLog, { ConsentPurpose, ConsentStatus } from "../models/ConsentLog.model";

export const CURRENT_POLICY_VERSION = "v1.0";

export const VALID_CONSENT_PURPOSES: ConsentPurpose[] = [
  "cookies_essential",
  "cookies_analytics",
  "cookies_marketing",
  "privacy_notice",
  "marketing_email",
  "marketing_whatsapp",
];

/**
 * Determine whether a user is allowed to receive marketing communications
 * on a specific channel under India DPDP Act rules.
 *
 * - Anonymized or deactivated accounts are always excluded.
 * - Any user whose latest ConsentLog for the channel purpose is "withdrawn" is excluded.
 * - Any user whose stored consentPreferences explicitly marks that channel false is excluded.
 */
export function isMarketingChannelAllowed(
  user: any,
  channel: "email" | "whatsapp" | "push",
  withdrawnPurposes?: Set<string>
): boolean {
  if (!user || user.active === false || user.isAnonymized === true) {
    return false;
  }

  const prefs = user.consentPreferences;

  if (channel === "email") {
    if (withdrawnPurposes?.has("marketing_email")) return false;
    if (prefs && prefs.emailMarketing === false) return false;
    return Boolean(user.email);
  }

  if (channel === "whatsapp") {
    if (withdrawnPurposes?.has("marketing_whatsapp")) return false;
    if (prefs && prefs.whatsappMarketing === false) return false;
    return Boolean(user.phone);
  }

  if (channel === "push") {
    if (
      withdrawnPurposes?.has("marketing_email") &&
      withdrawnPurposes?.has("marketing_whatsapp")
    ) {
      return false;
    }
    if (
      prefs &&
      prefs.marketing === false &&
      prefs.emailMarketing === false &&
      prefs.whatsappMarketing === false
    ) {
      return false;
    }
    return Boolean(user.pushToken);
  }

  return false;
}

/**
 * Fetch the latest withdrawn consent purposes per user ID from ConsentLog
 * so campaign broadcasts enforce live opt-outs even if User doc was stale.
 */
export async function getWithdrawnPurposesByUser(
  userIds: (string | mongoose.Types.ObjectId)[]
): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  if (!userIds.length) return result;

  const logs = await ConsentLog.aggregate([
    {
      $match: {
        userId: {
          $in: userIds.map((id) =>
            typeof id === "string" ? new mongoose.Types.ObjectId(id) : id
          ),
        },
        purpose: {
          $in: ["marketing_email", "marketing_whatsapp", "cookies_marketing"],
        },
      },
    },
    { $sort: { timestamp: -1 } },
    {
      $group: {
        _id: { userId: "$userId", purpose: "$purpose" },
        latestStatus: { $first: "$status" },
      },
    },
  ]);

  for (const row of logs) {
    if (row.latestStatus === "withdrawn") {
      const uid = String(row._id.userId);
      if (!result.has(uid)) {
        result.set(uid, new Set<string>());
      }
      result.get(uid)!.add(row._id.purpose);
    }
  }

  return result;
}

/**
 * Generate a unique 10-digit placeholder phone number derived deterministically
 * from a MongoDB ObjectId so anonymized users remain unique under schema indexes.
 */
export function buildAnonymizedPhone(userId: string): string {
  const hash = crypto.createHash("sha256").update(userId).digest();
  const num = hash.readUInt32BE(0) % 1_000_000_000;
  return "0" + String(num).padStart(9, "0");
}

/**
 * Anonymize a customer's personal data under DPDP Right to Erasure while
 * keeping financial/GST order & tax invoice records intact as required by Indian law.
 */
export async function anonymizeUserData(
  userId: string | mongoose.Types.ObjectId,
  meta?: { ipAddress?: string; userAgent?: string; source?: string }
) {
  const user = await User.findById(userId).select("+active");
  if (!user) {
    return null;
  }

  const uid = String(user._id);
  const anonymizedEmail = `deleted+${uid}@anonymized.invalid`;
  const anonymizedPhone = buildAnonymizedPhone(uid);

  user.name = "Deleted User";
  user.email = anonymizedEmail;
  user.phone = anonymizedPhone;
  user.addresses = [];
  user.recentlyViewed = [];
  user.pushToken = undefined;
  user.refreshToken = undefined;
  user.refreshTokenExpires = undefined;
  user.active = false;
  user.isAnonymized = true;
  user.anonymizedAt = new Date();
  user.consentPreferences = {
    analytics: false,
    marketing: false,
    emailMarketing: false,
    whatsappMarketing: false,
    privacyNoticeAccepted: false,
    privacyPolicyVersion: CURRENT_POLICY_VERSION,
    updatedAt: new Date(),
  };

  await user.save({ validateBeforeSave: false });

  // Mask direct customer contact PII on orders while keeping GST / invoice / tax state intact
  await Order.updateMany(
    { user: user._id },
    {
      $set: {
        "shippingInfo.name": "Anonymized Customer",
        "shippingInfo.email": anonymizedEmail,
        "shippingInfo.phoneNo": anonymizedPhone,
        "shippingInfo.address": "Anonymized (GST record retained)",
      },
    }
  );

  // Record withdrawal across optional processing purposes
  const purposesToWithdraw: ConsentPurpose[] = [
    "cookies_analytics",
    "cookies_marketing",
    "marketing_email",
    "marketing_whatsapp",
  ];

  await ConsentLog.insertMany(
    purposesToWithdraw.map((purpose) => ({
      userId: user._id,
      purpose,
      status: "withdrawn" as ConsentStatus,
      policyVersion: CURRENT_POLICY_VERSION,
      source: meta?.source || "account_deletion",
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
      timestamp: new Date(),
    }))
  );

  return user;
}
