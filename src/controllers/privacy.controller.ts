import { Response, NextFunction } from "express";
import asyncHandler from "../middleware/asyncHandler";
import ApiError from "../utils/apiError";
import ApiResponse from "../utils/response";
import { AuthRequest } from "../types";
import User from "../models/User.model";
import Order from "../models/Order.model";
import Settings from "../models/Settings.model";
import ConsentLog, { ConsentPurpose, ConsentStatus } from "../models/ConsentLog.model";
import DataRequest, { DataRequestType, DataRequestStatus } from "../models/DataRequest.model";
import {
  anonymizeUserData,
  CURRENT_POLICY_VERSION,
  VALID_CONSENT_PURPOSES,
} from "../utils/privacyHelpers";

const ALLOWED_REQUEST_TYPES: DataRequestType[] = ["access", "deletion", "correction", "grievance"];
const ALLOWED_REQUEST_STATUSES: DataRequestStatus[] = ["pending", "in_progress", "completed", "rejected"];

function extractClientIp(req: AuthRequest): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim().slice(0, 64);
  }
  if (Array.isArray(fwd) && fwd.length > 0) {
    return String(fwd[0]).trim().slice(0, 64);
  }
  return String(req.ip || req.socket?.remoteAddress || "").slice(0, 64);
}

/**
 * Record cookie or form consents for guests (anonymousId) and logged-in users.
 * POST /api/v1/privacy/consent
 */
export const recordConsent = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const {
      anonymousId,
      email,
      source = "web",
      policyVersion,
      consents,
      analytics,
      marketing,
      emailMarketing,
      whatsappMarketing,
      privacyNoticeAccepted,
    } = req.body || {};

    const settings = await Settings.findOne().select("dpdpPolicyVersion").lean();
    const version = String(policyVersion || settings?.dpdpPolicyVersion || CURRENT_POLICY_VERSION);
    const ipAddress = extractClientIp(req);
    const userAgent = String(req.get("user-agent") || "").slice(0, 300);

    const entries: Array<{ purpose: ConsentPurpose; status: ConsentStatus }> = [];

    if (Array.isArray(consents)) {
      for (const item of consents) {
        if (
          item &&
          VALID_CONSENT_PURPOSES.includes(item.purpose) &&
          (item.status === "granted" || item.status === "withdrawn")
        ) {
          entries.push({ purpose: item.purpose, status: item.status });
        }
      }
    }

    // Convenience boolean flags support
    if (typeof analytics === "boolean") {
      entries.push({ purpose: "cookies_analytics", status: analytics ? "granted" : "withdrawn" });
      entries.push({ purpose: "cookies_essential", status: "granted" });
    }
    if (typeof marketing === "boolean") {
      entries.push({ purpose: "cookies_marketing", status: marketing ? "granted" : "withdrawn" });
    }
    if (typeof emailMarketing === "boolean") {
      entries.push({ purpose: "marketing_email", status: emailMarketing ? "granted" : "withdrawn" });
    }
    if (typeof whatsappMarketing === "boolean") {
      entries.push({ purpose: "marketing_whatsapp", status: whatsappMarketing ? "granted" : "withdrawn" });
    }
    if (typeof privacyNoticeAccepted === "boolean") {
      entries.push({
        purpose: "privacy_notice",
        status: privacyNoticeAccepted ? "granted" : "withdrawn",
      });
    }

    if (entries.length === 0) {
      throw ApiError.badRequest("No valid consent entries provided");
    }

    // Deduplicate by purpose (last wins)
    const dedupMap = new Map<ConsentPurpose, ConsentStatus>();
    for (const e of entries) dedupMap.set(e.purpose, e.status);

    const normalizedEmail =
      req.user?.email || (typeof email === "string" && email.trim() ? email.trim().toLowerCase() : undefined);

    const docsToInsert = Array.from(dedupMap.entries()).map(([purpose, status]) => ({
      userId: req.user?._id || null,
      anonymousId: typeof anonymousId === "string" ? anonymousId.trim().slice(0, 128) : undefined,
      email: normalizedEmail,
      purpose,
      status,
      policyVersion: version,
      source: String(source || "web").slice(0, 64),
      ipAddress,
      userAgent,
      timestamp: new Date(),
    }));

    const inserted = await ConsentLog.insertMany(docsToInsert);

    if (req.user) {
      const user = await User.findById(req.user._id);
      if (user) {
        const current = user.consentPreferences || {
          analytics: false,
          marketing: false,
          emailMarketing: false,
          whatsappMarketing: false,
          privacyNoticeAccepted: false,
          privacyPolicyVersion: version,
        };

        if (dedupMap.has("cookies_analytics")) {
          current.analytics = dedupMap.get("cookies_analytics") === "granted";
        }
        if (dedupMap.has("cookies_marketing")) {
          current.marketing = dedupMap.get("cookies_marketing") === "granted";
        }
        if (dedupMap.has("marketing_email")) {
          current.emailMarketing = dedupMap.get("marketing_email") === "granted";
        }
        if (dedupMap.has("marketing_whatsapp")) {
          current.whatsappMarketing = dedupMap.get("marketing_whatsapp") === "granted";
        }
        if (dedupMap.has("privacy_notice")) {
          current.privacyNoticeAccepted = dedupMap.get("privacy_notice") === "granted";
        }
        current.privacyPolicyVersion = version;
        current.updatedAt = new Date();
        user.consentPreferences = current;
        await user.save({ validateBeforeSave: false });
      }
    }

    return res.status(200).json(
      ApiResponse.success(
        {
          recordedCount: inserted.length,
          policyVersion: version,
        },
        "Consent preferences recorded"
      )
    );
  }
);

/**
 * Retrieve the authenticated customer's privacy preferences, consent audit history, and data requests.
 * GET /api/v1/privacy/me
 */
export const getMyPrivacyData = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const [user, consentLogs, dataRequests] = await Promise.all([
      User.findById(req.user._id).select("name email phone consentPreferences isAnonymized createdAt").lean(),
      ConsentLog.find({ userId: req.user._id }).sort({ timestamp: -1 }).limit(50).lean(),
      DataRequest.find({ userId: req.user._id }).sort({ createdAt: -1 }).limit(25).lean(),
    ]);

    if (!user) {
      throw ApiError.notFound("User not found");
    }

    return res.status(200).json(
      ApiResponse.success({
        policyVersion: CURRENT_POLICY_VERSION,
        consentPreferences: user.consentPreferences || {
          analytics: false,
          marketing: false,
          emailMarketing: false,
          whatsappMarketing: false,
          privacyNoticeAccepted: false,
          privacyPolicyVersion: CURRENT_POLICY_VERSION,
        },
        consentLogs,
        dataRequests,
      })
    );
  }
);

/**
 * Toggle Email / WhatsApp marketing consent immediately and append immutable ConsentLog entries.
 * PATCH /api/v1/privacy/marketing
 */
export const updateMarketingConsent = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { emailMarketing, whatsappMarketing } = req.body || {};
    if (typeof emailMarketing !== "boolean" && typeof whatsappMarketing !== "boolean") {
      throw ApiError.badRequest("Specify emailMarketing or whatsappMarketing boolean");
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      throw ApiError.notFound("User not found");
    }

    const ipAddress = extractClientIp(req);
    const userAgent = String(req.get("user-agent") || "").slice(0, 300);

    const prev = user.consentPreferences || {
      analytics: false,
      marketing: false,
      emailMarketing: false,
      whatsappMarketing: false,
      privacyNoticeAccepted: true,
      privacyPolicyVersion: CURRENT_POLICY_VERSION,
    };

    const nextEmail = typeof emailMarketing === "boolean" ? emailMarketing : Boolean(prev.emailMarketing);
    const nextWa = typeof whatsappMarketing === "boolean" ? whatsappMarketing : Boolean(prev.whatsappMarketing);

    user.consentPreferences = {
      ...prev,
      emailMarketing: nextEmail,
      whatsappMarketing: nextWa,
      marketing: nextEmail || nextWa,
      updatedAt: new Date(),
    };

    await user.save({ validateBeforeSave: false });

    const logsToWrite: any[] = [];
    if (typeof emailMarketing === "boolean") {
      logsToWrite.push({
        userId: user._id,
        email: user.email,
        purpose: "marketing_email",
        status: emailMarketing ? "granted" : "withdrawn",
        policyVersion: CURRENT_POLICY_VERSION,
        source: "profile",
        ipAddress,
        userAgent,
        timestamp: new Date(),
      });
    }
    if (typeof whatsappMarketing === "boolean") {
      logsToWrite.push({
        userId: user._id,
        email: user.email,
        purpose: "marketing_whatsapp",
        status: whatsappMarketing ? "granted" : "withdrawn",
        policyVersion: CURRENT_POLICY_VERSION,
        source: "profile",
        ipAddress,
        userAgent,
        timestamp: new Date(),
      });
    }

    if (logsToWrite.length > 0) {
      await ConsentLog.insertMany(logsToWrite);
    }

    return res.status(200).json(
      ApiResponse.success(
        { consentPreferences: user.consentPreferences },
        "Marketing consent preferences updated"
      )
    );
  }
);

/**
 * Export all personal profile, address, order, consent, and data-request records in JSON (DPDP Right to Access).
 * GET /api/v1/privacy/export
 */
export const exportMyData = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const [user, orders, consentHistory, dataRequests] = await Promise.all([
      User.findById(req.user._id)
        .select("name email phone role addresses rewardPoints isEmailVerified isPhoneVerified consentPreferences createdAt updatedAt")
        .lean(),
      Order.find({ user: req.user._id })
        .select("invoiceNumber orderStatus totalPrice itemsPrice taxPrice shippingPrice gstBreakup paymentInfo shippingInfo orderItems createdAt")
        .sort({ createdAt: -1 })
        .lean(),
      ConsentLog.find({ userId: req.user._id }).sort({ timestamp: -1 }).lean(),
      DataRequest.find({ userId: req.user._id }).sort({ createdAt: -1 }).lean(),
    ]);

    if (!user) {
      throw ApiError.notFound("User not found");
    }

    const payload = {
      exportedAt: new Date().toISOString(),
      complianceFramework: "India Digital Personal Data Protection Act (DPDP Act, 2023) & Rules (2025)",
      policyVersion: CURRENT_POLICY_VERSION,
      profile: user,
      orders,
      consentHistory,
      dataRequests,
    };

    return res.status(200).json(ApiResponse.success(payload, "Personal data exported"));
  }
);

/**
 * Submit a DPDP Data Request (access, deletion, correction, grievance).
 * If type === "deletion" and immediateAnonymization is true, anonymizes PII right away while keeping GST/tax invoices.
 * POST /api/v1/privacy/requests
 */
export const submitDataRequest = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    if (!req.user) {
      throw ApiError.unauthorized("Authentication required");
    }

    const { type, subject, notes, immediateAnonymization = true } = req.body || {};

    if (!ALLOWED_REQUEST_TYPES.includes(type)) {
      throw ApiError.badRequest("Invalid request type. Allowed: access, deletion, correction, grievance");
    }

    const cleanSubject =
      typeof subject === "string" && subject.trim()
        ? subject.trim().slice(0, 200)
        : type === "deletion"
        ? "Account & Personal Data Erasure Request"
        : `DPDP ${String(type).charAt(0).toUpperCase() + String(type).slice(1)} Request`;

    const cleanNotes = typeof notes === "string" ? notes.trim().slice(0, 2000) : "";

    let status: DataRequestStatus = "pending";
    let resolvedAt: Date | null = null;
    let adminNotes = "";
    let anonymized = false;

    if (type === "deletion") {
      // Immediately withdraw marketing consents on deletion request
      const user = await User.findById(req.user._id);
      if (user) {
        user.consentPreferences = {
          ...(user.consentPreferences || {
            analytics: false,
            marketing: false,
            emailMarketing: false,
            whatsappMarketing: false,
            privacyNoticeAccepted: false,
            privacyPolicyVersion: CURRENT_POLICY_VERSION,
          }),
          marketing: false,
          emailMarketing: false,
          whatsappMarketing: false,
          updatedAt: new Date(),
        };
        await user.save({ validateBeforeSave: false });
      }

      if (immediateAnonymization === true) {
        await anonymizeUserData(req.user._id, {
          ipAddress: extractClientIp(req),
          userAgent: String(req.get("user-agent") || "").slice(0, 300),
          source: "account_deletion",
        });
        status = "completed";
        resolvedAt = new Date();
        adminNotes =
          "Self-service DPDP Right to Erasure completed. Personal PII anonymized; GST/tax order records retained under statutory law.";
        anonymized = true;
      }
    }

    const created = await DataRequest.create({
      userId: req.user._id,
      type,
      status,
      subject: cleanSubject,
      notes: cleanNotes,
      adminNotes: adminNotes || undefined,
      resolvedAt,
    });

    if (anonymized) {
      res.clearCookie("accessToken", { httpOnly: true, sameSite: "lax" });
      res.clearCookie("refreshToken", { httpOnly: true, sameSite: "lax" });
      res.clearCookie("jwt", { httpOnly: true, sameSite: "lax" });
    }

    return res.status(201).json(
      ApiResponse.created(
        {
          request: created,
          anonymized,
        },
        anonymized
          ? "Your account and personal data have been anonymized while retaining mandatory GST tax records."
          : "Your privacy request has been submitted and assigned a tracking ID."
      )
    );
  }
);

/**
 * Admin: List all DPDP data requests, pending summary counts, and customer consent statuses.
 * GET /api/v1/privacy/admin/overview
 */
export const getAdminPrivacyOverview = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const statusFilter = typeof req.query.status === "string" ? req.query.status : undefined;
    const query: Record<string, any> = {};
    if (statusFilter && ALLOWED_REQUEST_STATUSES.includes(statusFilter as DataRequestStatus)) {
      query.status = statusFilter;
    }

    const [requests, recentConsents, usersSummary, pendingCount, inProgressCount, completedCount] =
      await Promise.all([
        DataRequest.find(query)
          .populate("userId", "name email phone isAnonymized consentPreferences createdAt")
          .sort({ createdAt: -1 })
          .limit(100)
          .lean(),
        ConsentLog.find({})
          .populate("userId", "name email isAnonymized")
          .sort({ timestamp: -1 })
          .limit(50)
          .lean(),
        User.find({ role: "user" })
          .select("name email phone isAnonymized consentPreferences createdAt")
          .sort({ updatedAt: -1 })
          .limit(100)
          .lean(),
        DataRequest.countDocuments({ status: "pending" }),
        DataRequest.countDocuments({ status: "in_progress" }),
        DataRequest.countDocuments({ status: "completed" }),
      ]);

    return res.status(200).json(
      ApiResponse.success({
        summary: {
          pendingCount,
          inProgressCount,
          completedCount,
          totalRequests: pendingCount + inProgressCount + completedCount,
        },
        requests,
        recentConsents,
        usersSummary,
      })
    );
  }
);

/**
 * Admin: Update status / resolve a DPDP Data Request (and anonymize user if completing a deletion request).
 * PATCH /api/v1/privacy/admin/requests/:id
 */
export const updateAdminDataRequest = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const { id } = req.params;
    const { status, adminNotes } = req.body || {};

    if (!ALLOWED_REQUEST_STATUSES.includes(status)) {
      throw ApiError.badRequest("Invalid status value");
    }

    const dataRequest = await DataRequest.findById(id);
    if (!dataRequest) {
      throw ApiError.notFound("Data request not found");
    }

    dataRequest.status = status;
    if (typeof adminNotes === "string") {
      dataRequest.adminNotes = adminNotes.trim().slice(0, 2000);
    }

    if (status === "completed" || status === "rejected") {
      dataRequest.resolvedBy = req.user?._id || null;
      dataRequest.resolvedAt = new Date();
    }

    if (status === "completed" && dataRequest.type === "deletion") {
      const targetUser = await User.findById(dataRequest.userId).select("isAnonymized").lean();
      if (targetUser && !targetUser.isAnonymized) {
        await anonymizeUserData(dataRequest.userId, {
          ipAddress: extractClientIp(req),
          userAgent: String(req.get("user-agent") || "").slice(0, 300),
          source: "admin_erasure_resolution",
        });
      }
      if (!dataRequest.adminNotes) {
        dataRequest.adminNotes =
          "Personal data anonymized by Admin while retaining statutory GST tax records.";
      }
    }

    await dataRequest.save();

    return res.status(200).json(
      ApiResponse.success({ request: dataRequest }, "Data request updated")
    );
  }
);
