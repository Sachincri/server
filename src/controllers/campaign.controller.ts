import { Request, Response } from "express";
import mongoose from "mongoose";
import asyncHandler from "../middleware/asyncHandler";
import User from "../models/User.model";
import { Cart } from "../models/Cart.model";
import Product from "../models/Product.model";
import { Category } from "../models/Category.model";
import { Brand } from "../models/Brand.model";
import Order from "../models/Order.model";
import Coupon from "../models/Coupon.model";
import Campaign, { ICampaign } from "../models/Campaign.model";
import Settings from "../models/Settings.model";
import HomePageCMS from "../models/Home.model";
import { aiService } from "../services/ai.service";
import emailService from "../services/email.Service";
import { sendPushNotification, sendWhatsAppMessage } from "../utils/notification";
import { getWithdrawnPurposesByUser, isMarketingChannelAllowed } from "../utils/privacyHelpers";
import { AuthRequest } from "../types/index";

const TRANSPARENT_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

/**
 * Shared segment user resolver so counts and broadcast targeting stay 100% consistent.
 */
export async function resolveSegmentUsers(audienceType: string): Promise<any[]> {
  const normalized = (audienceType || "All Customers").toLowerCase();

  if (normalized.includes("abandoned cart")) {
    const activeCarts = await Cart.find({
      items: { $exists: true, $not: { $size: 0 } },
    })
      .populate("user", "name pushToken phone email role active isAnonymized consentPreferences")
      .lean();

    const seen = new Set<string>();
    const users: any[] = [];
    for (const cart of activeCarts) {
      const u = cart.user as any;
      if (u && u._id && u.role !== "admin" && u.active !== false && u.isAnonymized !== true) {
        const uid = u._id.toString();
        if (!seen.has(uid)) {
          seen.add(uid);
          users.push(u);
        }
      }
    }
    return users;
  }

  if (normalized.includes("viewed")) {
    return User.find({
      role: "user",
      active: { $ne: false },
      isAnonymized: { $ne: true },
      recentlyViewed: { $exists: true, $not: { $size: 0 } },
    })
      .select("name pushToken phone email active isAnonymized consentPreferences")
      .lean();
  }

  if (normalized.includes("top buyer")) {
    const topAgg = await Order.aggregate([
      { $match: { orderStatus: { $nin: ["Cancelled", "Returned"] } } },
      {
        $group: {
          _id: "$user",
          totalSpent: { $sum: "$totalPrice" },
          orderCount: { $sum: 1 },
        },
      },
      {
        $match: {
          $or: [{ orderCount: { $gte: 2 } }, { totalSpent: { $gte: 2000 } }],
        },
      },
      { $sort: { totalSpent: -1 } },
      { $limit: 500 },
    ]);

    const userIds = topAgg.map((r) => r._id).filter(Boolean);
    if (userIds.length === 0) return [];
    return User.find({
      _id: { $in: userIds },
      role: "user",
      active: { $ne: false },
      isAnonymized: { $ne: true },
    })
      .select("name pushToken phone email active isAnonymized consentPreferences")
      .lean();
  }

  // Default: All Customers
  return User.find({
    role: "user",
    active: { $ne: false },
    isAnonymized: { $ne: true },
  })
    .select("name pushToken phone email active isAnonymized consentPreferences")
    .limit(1000)
    .lean();
}

/**
 * Resolve destination URL cleanly from relative path or full URL
 */
function resolveCtaUrl(ctaUrl?: string): string {
  const frontendUrl = (process.env.FRONTEND_URL || "https://yourstore.com").replace(/\/$/, "");
  if (!ctaUrl || !ctaUrl.trim()) return frontendUrl;
  const trimmed = ctaUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${frontendUrl}${trimmed.startsWith("/") ? trimmed : `/${trimmed}`}`;
}

/**
 * Builds a lightweight store context snapshot from DB for AI enrichment.
 */
async function buildStoreContext() {
  try {
    const [topProducts, categories, brands] = await Promise.all([
      Product.find({ isActive: true })
        .sort({ "ratings.average": -1, createdAt: -1 })
        .limit(10)
        .select("name sellingPrice category description highlights")
        .populate("category", "name")
        .lean(),
      Category.find({ isActive: true, level: 0 })
        .select("name description")
        .limit(15)
        .lean(),
      Brand.find({ isActive: true }).select("name").limit(10).lean(),
    ]);

    const productSummaries = topProducts.map((p: any) => ({
      name: p.name,
      price: `₹${p.sellingPrice}`,
      category: p.category?.name || "General",
      highlights: (p.highlights || []).slice(0, 2),
    }));

    const categoryNames = categories.map((c: any) => c.name);
    const brandNames = brands.map((b: any) => b.name);

    return {
      products: productSummaries,
      categories: categoryNames,
      brands: brandNames,
      summary: `Store sells: ${categoryNames.join(", ") || "various products"}. Top brands: ${
        brandNames.join(", ") || "in-house"
      }. Featured products: ${productSummaries.map((p) => p.name).join(", ") || "various items"}.`,
    };
  } catch (error) {
    console.warn("Could not build store context:", error);
    return null;
  }
}

/**
 * Shared broadcast execution used for both immediate Broadcast and scheduled Cron delivery.
 */
export async function executeCampaignBroadcast(campaign: ICampaign, users: any[]) {
  const settings = await Settings.findOne();
  const payload = campaign.payload || {};
  const channels = campaign.channels || ["push", "whatsapp", "email"];

  const serverBase = (process.env.BACKEND_URL || process.env.SERVER_URL || "").replace(/\/$/, "");
  const campaignIdStr = campaign._id?.toString();

  let htmlWithTracking = payload.emailHtml || "";
  if (htmlWithTracking && campaignIdStr && serverBase) {
    const resolvedLink = resolveCtaUrl(campaign.ctaUrl);
    const trackedLink = `${serverBase}/api/v1/campaigns/track/click/${campaignIdStr}?redirect=${encodeURIComponent(
      resolvedLink
    )}`;
    htmlWithTracking = htmlWithTracking.split(resolvedLink).join(trackedLink);
    htmlWithTracking += `<img src="${serverBase}/api/v1/campaigns/track/open/${campaignIdStr}" width="1" height="1" style="display:none;border:0;" alt="" />`;
  }

  let sentCount = 0;
  let deliveredCount = 0;
  let failedCount = 0;

  // Enforce India DPDP Act marketing consent opt-outs across all broadcast channels
  const userIds = users.map((u: any) => u?._id).filter(Boolean);
  const withdrawnByUser = await getWithdrawnPurposesByUser(userIds);

  for (const user of users) {
    const u = user as any;
    if (!u.pushToken && !u.email && !u.phone) continue;

    const uid = u._id ? String(u._id) : "";
    const withdrawnSet = uid ? withdrawnByUser.get(uid) : undefined;

    let userDispatched = false;
    let userHadFailure = false;

    // 1. Push
    if (
      channels.includes("push") &&
      isMarketingChannelAllowed(u, "push", withdrawnSet) &&
      payload.pushTitle &&
      payload.pushBody
    ) {
      try {
        await sendPushNotification({
          to: u.pushToken,
          title: payload.pushTitle,
          body: payload.pushBody,
          data: { url: payload.pushDeepLink || resolveCtaUrl(campaign.ctaUrl) },
        });
        userDispatched = true;
      } catch {
        userHadFailure = true;
      }
    }

    // 2. WhatsApp
    if (
      channels.includes("whatsapp") &&
      isMarketingChannelAllowed(u, "whatsapp", withdrawnSet) &&
      settings?.whatsappSupportEnabled &&
      settings?.whatsappToken &&
      settings?.whatsappPhoneNumberId &&
      payload.whatsappText
    ) {
      try {
        let phoneNumber = String(u.phone).trim();
        if (!phoneNumber.startsWith("+")) phoneNumber = `91${phoneNumber}`;
        else phoneNumber = phoneNumber.replace("+", "");

        await sendWhatsAppMessage(
          phoneNumber,
          payload.whatsappText,
          settings.whatsappToken,
          settings.whatsappPhoneNumberId
        );
        userDispatched = true;
      } catch {
        userHadFailure = true;
        console.warn(`Failed WA for ${u.phone}`);
      }
    }

    // 3. Email
    if (
      channels.includes("email") &&
      isMarketingChannelAllowed(u, "email", withdrawnSet) &&
      payload.emailSubject &&
      htmlWithTracking
    ) {
      try {
        await emailService.sendEmail({
          email: u.email,
          subject: payload.emailSubject,
          message: payload.pushBody || "Campaign Offer",
          html: htmlWithTracking,
        });
        userDispatched = true;
      } catch {
        userHadFailure = true;
        console.warn(`Failed Email for ${u.email}`);
      }
    }

    if (userDispatched) {
      sentCount++;
      deliveredCount++;
    } else if (userHadFailure) {
      failedCount++;
    }
  }

  campaign.status = sentCount === 0 && failedCount > 0 ? "failed" : "sent";
  campaign.sentAt = new Date();
  campaign.stats = {
    ...(campaign.stats || {}),
    totalRecipients: users.length,
    sentCount,
    deliveredCount,
    failedCount,
    opens: campaign.stats?.opens || 0,
    clicks: campaign.stats?.clicks || 0,
  };
  await campaign.save();

  return {
    totalRecipients: users.length,
    sentCount,
    deliveredCount,
    failedCount,
  };
}

/**
 * GET /api/v1/campaigns/segments/counts
 * Returns live customer counts per Target Segment
 */
export const getSegmentCounts = asyncHandler(async (_req: Request, res: Response) => {
  const [abandonedCartUsers, recentlyViewedCount, topBuyersUsers, allCustomersCount] =
    await Promise.all([
      resolveSegmentUsers("Abandoned Cart"),
      User.countDocuments({
        role: "user",
        recentlyViewed: { $exists: true, $not: { $size: 0 } },
      }),
      resolveSegmentUsers("Top Buyers"),
      User.countDocuments({ role: "user" }),
    ]);

  return res.status(200).json({
    status: "success",
    data: {
      "Abandoned Cart": abandonedCartUsers.length,
      "Recently Viewed": recentlyViewedCount,
      "Top Buyers": topBuyersUsers.length,
      "All Customers": allCustomersCount,
    },
  });
});

/**
 * GET /api/v1/campaigns
 * Returns persisted campaign history & analytics
 */
export const getCampaignHistory = asyncHandler(async (_req: Request, res: Response) => {
  const campaigns = await Campaign.find()
    .sort({ createdAt: -1 })
    .limit(50)
    .populate("couponId", "code discountType discountAmount")
    .populate("productId", "name slug sellingPrice")
    .populate("categoryId", "name slug")
    .lean();

  return res.status(200).json({
    status: "success",
    data: campaigns,
  });
});

/**
 * DELETE /api/v1/campaigns/:id
 */
export const deleteCampaign = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ status: "error", message: "Invalid campaign ID" });
  }

  const deleted = await Campaign.findByIdAndDelete(id);
  if (!deleted) {
    return res.status(404).json({ status: "error", message: "Campaign not found" });
  }

  return res.status(200).json({
    status: "success",
    message: "Campaign deleted",
  });
});

/**
 * POST /api/v1/campaigns/generate
 * Generates AI Copy + Banner Image, injects CTA/Coupon/Product details, and saves a Draft in DB.
 */
export const generateCampaignDetails = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    const {
      topic,
      type,
      tone = "professional",
      channels = ["push", "whatsapp", "email"],
      storeName,
      context,
      couponId,
      productId,
      categoryId,
      ctaUrl,
    } = req.body;

    if (!topic || !type) {
      return res
        .status(400)
        .json({ status: "error", message: "Topic and campaign type are required." });
    }

    try {
      const [storeContext, cms, couponDoc, productDoc, categoryDoc] = await Promise.all([
        buildStoreContext(),
        HomePageCMS.findOne({ isActive: true }).select("storeName headerLogo"),
        couponId && mongoose.isValidObjectId(couponId) ? Coupon.findById(couponId).lean() : null,
        productId && mongoose.isValidObjectId(productId)
          ? Product.findById(productId).select("name slug sellingPrice").lean()
          : null,
        categoryId && mongoose.isValidObjectId(categoryId)
          ? Category.findById(categoryId).select("name slug").lean()
          : null,
      ]);

      const activeStoreName = storeName || cms?.storeName || "Our Store";
      const storeLogoUrl = cms?.headerLogo?.url || null;

      // Determine final CTA path & absolute URL
      let effectiveCtaPath = ctaUrl?.trim() || "";
      if (!effectiveCtaPath && productDoc?._id) {
        effectiveCtaPath = `/product/${productDoc._id}`;
      } else if (!effectiveCtaPath && categoryDoc?._id) {
        effectiveCtaPath = `/product?category=${categoryDoc._id}`;
      }
      const storeLink = resolveCtaUrl(effectiveCtaPath || "/");

      // Build Coupon & Product/Category prompt enrichment
      const couponDiscountText = couponDoc
        ? couponDoc.discountType === "percentage"
          ? `${couponDoc.discountAmount}% OFF${
              couponDoc.minPurchaseAmount > 0 ? ` on orders above ₹${couponDoc.minPurchaseAmount}` : ""
            }`
          : `Flat ₹${couponDoc.discountAmount} OFF${
              couponDoc.minPurchaseAmount > 0 ? ` on orders above ₹${couponDoc.minPurchaseAmount}` : ""
            }`
        : undefined;

      const promoContext = {
        couponCode: couponDoc?.code,
        couponDiscountText,
        productName: productDoc?.name,
        productPrice: productDoc?.sellingPrice ? `₹${productDoc.sellingPrice}` : undefined,
        categoryName: categoryDoc?.name,
        ctaUrl: storeLink,
      };

      const toneInstruction = tone !== "professional" ? ` Use a ${tone} tone.` : "";
      const enrichedTopic = `${topic}${toneInstruction}`;
      const bannerPrompt =
        topic +
        (promoContext.productName ? ` featuring ${promoContext.productName}` : "") +
        (promoContext.categoryName ? ` in ${promoContext.categoryName}` : "") +
        (context ? `. Visual direction: ${context}` : "");

      const [copy, imageUrl] = await Promise.all([
        aiService.generateStandardCampaignCopy(
          enrichedTopic,
          type,
          channels,
          activeStoreName,
          storeContext,
          context,
          promoContext
        ),
        aiService.generateCampaignImageViaCloudinary(bannerPrompt),
      ]);

      let emailHtml = copy.email?.htmlBody || "";
      emailHtml = emailHtml.replace(/\{\{SHOP_LINK\}\}/g, storeLink);
      // Replace any generic fallback link AI may have generated if CTA was specified
      if (effectiveCtaPath) {
        emailHtml = emailHtml.replace(/https:\/\/store\.com\/sale/gi, storeLink);
      }

      if (imageUrl) {
        emailHtml = emailHtml.replace(/\{\{HERO_IMAGE_URL\}\}/g, imageUrl);
      } else {
        emailHtml = emailHtml.replace(/<img[^>]*\{\{HERO_IMAGE_URL\}\}[^>]*\/?>/gi, "");
      }

      const payload = {
        pushTitle: copy.appPush?.title || "",
        pushBody: copy.appPush?.body || "",
        pushDeepLink: storeLink,
        whatsappText: copy.whatsapp?.body || "",
        whatsappButtons: copy.whatsapp?.buttons || [],
        emailSubject: copy.email?.subject || "",
        emailHtml,
        imageUrl,
        storeName: activeStoreName,
        storeLogo: storeLogoUrl,
      };

      const draft = await Campaign.create({
        topic,
        audienceType: type,
        tone,
        channels,
        couponId: couponDoc?._id || null,
        couponCode: couponDoc?.code || "",
        productId: productDoc?._id || null,
        categoryId: categoryDoc?._id || null,
        ctaUrl: effectiveCtaPath || "/",
        payload,
        status: "draft",
        createdBy: req.user?._id || null,
      });

      return res.status(200).json({
        status: "success",
        data: {
          ...payload,
          campaignId: draft._id,
          ctaUrl: effectiveCtaPath || "/",
          couponCode: couponDoc?.code || "",
        },
      });
    } catch (error: any) {
      console.error("Campaign Generation Error:", error.message);
      return res
        .status(500)
        .json({ status: "error", message: "Failed to generate campaign assets." });
    }
  }
);

/**
 * POST /api/v1/campaigns/test-send
 * Safely sends test messages to admin email / phone before full segment broadcast.
 */
export const sendTestCampaign = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { testEmail, testPhone, channels = [], payload } = req.body;

  if (!payload) {
    return res.status(400).json({ status: "error", message: "Campaign payload is required" });
  }
  if (!testEmail?.trim() && !testPhone?.trim()) {
    return res.status(400).json({
      status: "error",
      message: "Please enter a test email address or WhatsApp phone number",
    });
  }

  const results: string[] = [];
  const errors: string[] = [];

  if (testEmail?.trim() && (channels.includes("email") || !testPhone?.trim())) {
    if (!payload.emailSubject || !payload.emailHtml) {
      errors.push("Email subject/HTML is empty");
    } else {
      try {
        await emailService.sendEmail({
          email: testEmail.trim(),
          subject: `[TEST] ${payload.emailSubject}`,
          message: payload.pushBody || "Test Campaign Offer",
          html: payload.emailHtml,
        });
        results.push(`Email sent to ${testEmail.trim()}`);
      } catch (e: any) {
        errors.push(`Email failed: ${e.message || "check email settings"}`);
      }
    }
  }

  if (testPhone?.trim() && (channels.includes("whatsapp") || !testEmail?.trim())) {
    const settings = await Settings.findOne();
    if (
      !settings?.whatsappSupportEnabled ||
      !settings?.whatsappToken ||
      !settings?.whatsappPhoneNumberId
    ) {
      errors.push("WhatsApp is not enabled or configured in Admin Settings");
    } else if (!payload.whatsappText) {
      errors.push("WhatsApp message text is empty");
    } else {
      try {
        let phoneNumber = String(testPhone).trim().replace(/[\s-]/g, "");
        if (!phoneNumber.startsWith("+")) phoneNumber = `91${phoneNumber}`;
        else phoneNumber = phoneNumber.replace("+", "");

        await sendWhatsAppMessage(
          phoneNumber,
          `[TEST PREVIEW]\n\n${payload.whatsappText}`,
          settings.whatsappToken,
          settings.whatsappPhoneNumberId
        );
        results.push(`WhatsApp sent to ${testPhone.trim()}`);
      } catch (e: any) {
        errors.push(`WhatsApp failed: ${e.message || "invalid number or token"}`);
      }
    }
  }

  if (results.length === 0 && errors.length > 0) {
    return res.status(400).json({ status: "error", message: errors.join(" • ") });
  }

  const summary =
    results.join(" & ") + (errors.length > 0 ? ` (Note: ${errors.join("; ")})` : "");

  return res.status(200).json({
    status: "success",
    message: `Test delivered: ${summary}`,
  });
});

/**
 * POST /api/v1/campaigns/broadcast
 * Either broadcasts immediately OR schedules the campaign for future delivery.
 */
export const broadcastGeneratedCampaign = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    const {
      campaignId,
      topic,
      tone = "professional",
      audienceType = "All Customers",
      channels = ["push", "whatsapp", "email"],
      payload,
      couponId,
      couponCode,
      productId,
      categoryId,
      ctaUrl = "/",
      scheduleMode = "now",
      scheduledAt,
    } = req.body;

    if (!payload) {
      return res.status(400).json({ status: "error", message: "Campaign payload is required" });
    }

    const users = await resolveSegmentUsers(audienceType);

    // Scheduling mode
    if (scheduleMode === "schedule") {
      if (!scheduledAt) {
        return res
          .status(400)
          .json({ status: "error", message: "Please select a valid schedule date and time." });
      }
      const scheduleDate = new Date(scheduledAt);
      if (isNaN(scheduleDate.getTime()) || scheduleDate <= new Date()) {
        return res
          .status(400)
          .json({ status: "error", message: "Scheduled time must be in the future." });
      }

      let campaignDoc: ICampaign | null = null;
      if (campaignId && mongoose.isValidObjectId(campaignId)) {
        campaignDoc = await Campaign.findByIdAndUpdate(
          campaignId,
          {
            topic: topic || payload.emailSubject || payload.pushTitle || "Scheduled Campaign",
            audienceType,
            tone,
            channels,
            couponId: couponId && mongoose.isValidObjectId(couponId) ? couponId : null,
            couponCode: couponCode || "",
            productId: productId && mongoose.isValidObjectId(productId) ? productId : null,
            categoryId: categoryId && mongoose.isValidObjectId(categoryId) ? categoryId : null,
            ctaUrl,
            payload,
            status: "scheduled",
            scheduledAt: scheduleDate,
            "stats.totalRecipients": users.length,
          },
          { new: true }
        );
      }

      if (!campaignDoc) {
        campaignDoc = await Campaign.create({
          topic: topic || payload.emailSubject || payload.pushTitle || "Scheduled Campaign",
          audienceType,
          tone,
          channels,
          couponId: couponId && mongoose.isValidObjectId(couponId) ? couponId : null,
          couponCode: couponCode || "",
          productId: productId && mongoose.isValidObjectId(productId) ? productId : null,
          categoryId: categoryId && mongoose.isValidObjectId(categoryId) ? categoryId : null,
          ctaUrl,
          payload,
          status: "scheduled",
          scheduledAt: scheduleDate,
          stats: {
            totalRecipients: users.length,
            sentCount: 0,
            deliveredCount: 0,
            failedCount: 0,
            opens: 0,
            clicks: 0,
          },
          createdBy: req.user?._id || null,
        });
      }

      return res.status(200).json({
        status: "success",
        message: `Campaign scheduled for ${scheduleDate.toLocaleString("en-IN", {
          dateStyle: "medium",
          timeStyle: "short",
        })} (${users.length} targeted recipients)`,
        data: campaignDoc,
      });
    }

    // Immediate Broadcast mode
    if (users.length === 0) {
      return res.status(400).json({
        status: "error",
        message: `No customers found in the "${audienceType}" segment.`,
      });
    }

    let campaignDoc: ICampaign | null = null;
    if (campaignId && mongoose.isValidObjectId(campaignId)) {
      campaignDoc = await Campaign.findByIdAndUpdate(
        campaignId,
        {
          topic: topic || payload.emailSubject || payload.pushTitle || "Campaign Broadcast",
          audienceType,
          tone,
          channels,
          couponId: couponId && mongoose.isValidObjectId(couponId) ? couponId : null,
          couponCode: couponCode || "",
          productId: productId && mongoose.isValidObjectId(productId) ? productId : null,
          categoryId: categoryId && mongoose.isValidObjectId(categoryId) ? categoryId : null,
          ctaUrl,
          payload,
          status: "sending",
        },
        { new: true }
      );
    }

    if (!campaignDoc) {
      campaignDoc = await Campaign.create({
        topic: topic || payload.emailSubject || payload.pushTitle || "Campaign Broadcast",
        audienceType,
        tone,
        channels,
        couponId: couponId && mongoose.isValidObjectId(couponId) ? couponId : null,
        couponCode: couponCode || "",
        productId: productId && mongoose.isValidObjectId(productId) ? productId : null,
        categoryId: categoryId && mongoose.isValidObjectId(categoryId) ? categoryId : null,
        ctaUrl,
        payload,
        status: "sending",
        createdBy: req.user?._id || null,
      });
    }

    const stats = await executeCampaignBroadcast(campaignDoc, users);

    return res.status(200).json({
      status: "success",
      message: `Campaign broadcasted to ${stats.sentCount} of ${stats.totalRecipients} users in "${audienceType}"!`,
      data: campaignDoc,
    });
  }
);

/**
 * GET /api/v1/campaigns/track/open/:id
 */
export const trackCampaignOpen = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  if (mongoose.isValidObjectId(id)) {
    await Campaign.updateOne({ _id: id }, { $inc: { "stats.opens": 1 } }).catch(() => {});
  }
  res.setHeader("Content-Type", "image/gif");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  return res.status(200).send(TRANSPARENT_GIF);
});

/**
 * GET /api/v1/campaigns/track/click/:id
 */
export const trackCampaignClick = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const redirect = typeof req.query.redirect === "string" ? req.query.redirect : "/";
  if (mongoose.isValidObjectId(id)) {
    await Campaign.updateOne({ _id: id }, { $inc: { "stats.clicks": 1 } }).catch(() => {});
  }
  const fallback = resolveCtaUrl("/");
  const safeTarget = /^https?:\/\//i.test(redirect) ? redirect : fallback;
  return res.redirect(302, safeTarget);
});
