import { Request, Response } from "express";
import Settings from "../models/Settings.model";
import asyncHandler from "../middleware/asyncHandler";
import ApiResponse from "../utils/response";
import { cacheGet, cacheSet, cacheDel, CACHE_KEYS, CACHE_TTL } from "../config/redis";

export const toPublicSettings = (settings: any) => {
    const source = typeof settings?.toObject === "function" ? settings.toObject() : settings;

    return {
        storeName: source.storeName || "My E-commerce Store",
        storeUrl: source.storeUrl || "https://mystore.com",
        currency: source.currency || "inr",
        timezone: source.timezone || "ist",
        codMinimumAmount: source.codMinimumAmount,
        codEnabled: source.codEnabled,
        partialCodEnabled: source.partialCodEnabled,
        partialCodType: source.partialCodType,
        partialCodAmount: source.partialCodAmount,
        deliveryCharges: source.deliveryCharges,
        freeDeliveryThreshold: source.freeDeliveryThreshold,
        termsAndConditions: source.termsAndConditions,
        coinEarnRate: source.coinEarnRate,
        coinValue: source.coinValue,
        maxCoinUsagePercentage: source.maxCoinUsagePercentage,
        coinExpiryDays: source.coinExpiryDays,
        helpLineNumber: source.helpLineNumber,
        supportEmail: source.supportEmail,
        orderEmailEnabled: source.orderEmailEnabled,
        stripeEnabled: source.stripeEnabled,
        aiChatEnabled: source.aiChatEnabled,
        aiSuggestionsEnabled: source.aiSuggestionsEnabled,
        emailEnabled: source.emailEnabled,
        siteBackgroundGradient: source.siteBackgroundGradient,
        googleAnalyticsEnabled: source.googleAnalyticsEnabled,
        cancellationPolicy: source.cancellationPolicy,
        refundPolicy: source.refundPolicy,
        aiCallReviewCollectionEnabled: source.aiCallReviewCollectionEnabled,
        aiReviewCondition: source.aiReviewCondition,
        aiReviewRewardType: source.aiReviewRewardType,
        aiReviewRewardValue: source.aiReviewRewardValue,
        whatsappSupportEnabled: source.whatsappSupportEnabled,
        taxEnabled: source.taxEnabled,
        taxRate: source.taxRate,
        gstRate: source.gstRate,
        shippingGstRate: source.shippingGstRate ?? 18,
        taxPricingMode: source.taxPricingMode || "inclusive",
        gatewayFeeRate: source.gatewayFeeRate,
        isGstRegistered: source.isGstRegistered ?? true,
        companyLegalName: source.companyLegalName,
        companyAddress: source.companyAddress,
        companyCity: source.companyCity,
        companyState: source.companyState,
        companyStateCode: source.companyStateCode,
        companyPincode: source.companyPincode,
        companyCountry: source.companyCountry,
        gstin: source.gstin,
        cin: source.cin,
        panNumber: source.panNumber,
        defaultHsnCode: source.defaultHsnCode,
        authorizedSignatoryName: source.authorizedSignatoryName,
        authorizedSignatoryTitle: source.authorizedSignatoryTitle,
        invoicePrefix: source.invoicePrefix || "INV-",
        isDigitalSignatureEnabled: source.isDigitalSignatureEnabled ?? true,
        authorizedSignatureImage: source.authorizedSignatureImage || "",
        shippingProvider: source.shippingProvider,
        defaultBoxLength: source.defaultBoxLength,
        defaultBoxBreadth: source.defaultBoxBreadth,
        defaultBoxHeight: source.defaultBoxHeight,
        defaultBoxWeight: source.defaultBoxWeight,
        showCookieBanner: source.showCookieBanner ?? false,
        grievanceOfficerName: source.grievanceOfficerName || "Data Protection & Grievance Officer",
        grievanceOfficerEmail: source.grievanceOfficerEmail || process.env.GRIEVANCE_OFFICER_EMAIL || source.supportEmail || "privacy@aurastore.in",
        grievanceOfficerPhone: source.grievanceOfficerPhone || process.env.GRIEVANCE_OFFICER_PHONE || source.helpLineNumber || "",
        dpdpPolicyVersion: source.dpdpPolicyVersion || "v1.0",
        stripePublishableKey: process.env.STRIPE_PUBLISHABLE_KEY || "",
    };
};

/**
 * Get current settings
 * GET /api/v1/admin/settings
 */
export const getSettings = asyncHandler(async (_req: Request, res: Response) => {
    let settings = await Settings.findOne().sort({ createdAt: -1 });

    if (!settings) {
        // Create default settings if none exist
        settings = await Settings.create({});
    }

    res.status(200).json(ApiResponse.success({
        settings: {
            ...(settings as any).toObject(),
            stripePublishableKey: process.env.STRIPE_PUBLISHABLE_KEY || ""
        }
    }));
});

/**
 * Update settings
 * PUT /api/v1/admin/settings
 */
export const updateSettings = asyncHandler(async (req: Request, res: Response) => {
    const {
        codMinimumAmount,
        codEnabled,
        deliveryCharges,
        freeDeliveryThreshold,
        termsAndConditions,
        coinEarnRate,
        coinValue,
        helpLineNumber,
        supportEmail,
        stripeEnabled,
        emailService,
    } = req.body;

    let settings = await Settings.findOne().sort({ createdAt: -1 });

    const updateData = {
        storeName: req.body.storeName !== undefined ? String(req.body.storeName).trim() : undefined,
        storeUrl: req.body.storeUrl !== undefined ? String(req.body.storeUrl).trim() : undefined,
        currency: req.body.currency !== undefined ? String(req.body.currency).trim() : undefined,
        timezone: req.body.timezone !== undefined ? String(req.body.timezone).trim() : undefined,
        codMinimumAmount: codMinimumAmount !== undefined ? Number(codMinimumAmount) : undefined,
        codEnabled: codEnabled !== undefined ? Boolean(codEnabled) : undefined,
        partialCodEnabled: req.body.partialCodEnabled !== undefined ? Boolean(req.body.partialCodEnabled) : undefined,
        partialCodType: req.body.partialCodType !== undefined ? String(req.body.partialCodType) : undefined,
        partialCodAmount: req.body.partialCodAmount !== undefined ? Number(req.body.partialCodAmount) : undefined,
        deliveryCharges: deliveryCharges !== undefined ? Number(deliveryCharges) : undefined,
        freeDeliveryThreshold: freeDeliveryThreshold !== undefined ? Number(freeDeliveryThreshold) : undefined,
        termsAndConditions: termsAndConditions !== undefined ? String(termsAndConditions) : undefined,
        coinEarnRate: coinEarnRate !== undefined ? Number(coinEarnRate) : undefined,
        coinValue: coinValue !== undefined ? Number(coinValue) : undefined,
        maxCoinUsagePercentage: req.body.maxCoinUsagePercentage !== undefined ? Number(req.body.maxCoinUsagePercentage) : undefined,
        coinExpiryDays: req.body.coinExpiryDays !== undefined ? Number(req.body.coinExpiryDays) : undefined,
        helpLineNumber: helpLineNumber !== undefined ? String(helpLineNumber) : undefined,
        supportEmail: supportEmail !== undefined ? String(supportEmail) : undefined,
        stripeEnabled: stripeEnabled !== undefined ? Boolean(stripeEnabled) : undefined,
        brevoApiKey: req.body.brevoApiKey !== undefined ? String(req.body.brevoApiKey) : undefined,
        orderEmailEnabled: req.body.orderEmailEnabled !== undefined ? Boolean(req.body.orderEmailEnabled) : undefined,
        emailService: emailService !== undefined ? String(emailService) : undefined,
        emailEnabled: req.body.emailEnabled !== undefined ? Boolean(req.body.emailEnabled) : undefined,
        siteBackgroundGradient: req.body.siteBackgroundGradient !== undefined ? String(req.body.siteBackgroundGradient) : undefined,
        googleAnalyticsEnabled: req.body.googleAnalyticsEnabled !== undefined ? Boolean(req.body.googleAnalyticsEnabled) : undefined,
        aiChatEnabled: req.body.aiChatEnabled !== undefined ? Boolean(req.body.aiChatEnabled) : undefined,
        aiSuggestionsEnabled: req.body.aiSuggestionsEnabled !== undefined ? Boolean(req.body.aiSuggestionsEnabled) : undefined,
        taxEnabled: req.body.taxEnabled !== undefined ? Boolean(req.body.taxEnabled) : undefined,
        taxRate: req.body.taxRate !== undefined ? Number(req.body.taxRate) : undefined,
        gstRate: req.body.gstRate !== undefined ? Number(req.body.gstRate) : undefined,
        shippingGstRate: req.body.shippingGstRate !== undefined ? Number(req.body.shippingGstRate) : undefined,
        taxPricingMode: req.body.taxPricingMode !== undefined ? (req.body.taxPricingMode === "exclusive" ? "exclusive" : "inclusive") : undefined,
        gatewayFeeRate: req.body.gatewayFeeRate !== undefined ? Number(req.body.gatewayFeeRate) : undefined,
        isGstRegistered: req.body.isGstRegistered !== undefined ? Boolean(req.body.isGstRegistered) : undefined,
        companyLegalName: req.body.companyLegalName !== undefined ? String(req.body.companyLegalName).trim() : undefined,
        companyAddress: req.body.companyAddress !== undefined ? String(req.body.companyAddress).trim() : undefined,
        companyCity: req.body.companyCity !== undefined ? String(req.body.companyCity).trim() : undefined,
        companyState: req.body.companyState !== undefined ? String(req.body.companyState).trim() : undefined,
        companyStateCode: req.body.companyStateCode !== undefined ? String(req.body.companyStateCode).trim() : undefined,
        companyPincode: req.body.companyPincode !== undefined ? String(req.body.companyPincode).trim() : undefined,
        companyCountry: req.body.companyCountry !== undefined ? String(req.body.companyCountry).trim() : undefined,
        gstin: req.body.gstin !== undefined ? String(req.body.gstin).trim().toUpperCase() : undefined,
        cin: req.body.cin !== undefined ? String(req.body.cin).trim().toUpperCase() : undefined,
        panNumber: req.body.panNumber !== undefined ? String(req.body.panNumber).trim().toUpperCase() : undefined,
        defaultHsnCode: req.body.defaultHsnCode !== undefined ? String(req.body.defaultHsnCode).trim() : undefined,
        authorizedSignatoryName: req.body.authorizedSignatoryName !== undefined ? String(req.body.authorizedSignatoryName).trim() : undefined,
        authorizedSignatoryTitle: req.body.authorizedSignatoryTitle !== undefined ? String(req.body.authorizedSignatoryTitle).trim() : undefined,
        invoicePrefix: req.body.invoicePrefix !== undefined ? String(req.body.invoicePrefix).trim().slice(0, 10) : undefined,
        isDigitalSignatureEnabled: req.body.isDigitalSignatureEnabled !== undefined ? Boolean(req.body.isDigitalSignatureEnabled) : undefined,
        authorizedSignatureImage: req.body.authorizedSignatureImage !== undefined ? String(req.body.authorizedSignatureImage).trim() : undefined,
        showCookieBanner: req.body.showCookieBanner !== undefined ? Boolean(req.body.showCookieBanner) : undefined,
        grievanceOfficerName: req.body.grievanceOfficerName !== undefined ? String(req.body.grievanceOfficerName).trim() : undefined,
        grievanceOfficerEmail: req.body.grievanceOfficerEmail !== undefined ? String(req.body.grievanceOfficerEmail).trim() : undefined,
        grievanceOfficerPhone: req.body.grievanceOfficerPhone !== undefined ? String(req.body.grievanceOfficerPhone).trim() : undefined,
        dpdpPolicyVersion: req.body.dpdpPolicyVersion !== undefined ? String(req.body.dpdpPolicyVersion).trim() : undefined,
        // @ts-ignore
        updatedBy: req.user?._id,
    };

    // Remove undefined values
    Object.keys(updateData).forEach(
        (key) => updateData[key as keyof typeof updateData] === undefined && delete updateData[key as keyof typeof updateData]
    );

    if (settings) {
        settings = await Settings.findByIdAndUpdate(settings._id, updateData, {
            new: true,
            runValidators: true,
        });
    } else {
        settings = await Settings.create(updateData);
    }

    // Invalidate settings cache
    await cacheDel(CACHE_KEYS.SETTINGS);

    res.status(200).json(ApiResponse.success({ settings }, "Settings updated successfully"));
});

/**
 * Reset settings to factory defaults
 * POST /api/v1/admin/settings/reset
 */
export const resetSettings = asyncHandler(async (req: Request, res: Response) => {
    let settings = await Settings.findOne().sort({ createdAt: -1 });

    const defaultValues = {
        storeName: "My E-commerce Store",
        storeUrl: "https://mystore.com",
        currency: "inr",
        timezone: "ist",
        codMinimumAmount: 0,
        codEnabled: true,
        partialCodEnabled: false,
        partialCodType: "fixed",
        partialCodAmount: 500,
        deliveryCharges: 40,
        freeDeliveryThreshold: 500,
        termsAndConditions: "Amount charged is non-refundable for COD orders.",
        coinEarnRate: 10,
        coinValue: 1,
        maxCoinUsagePercentage: 20,
        coinExpiryDays: 365,
        stripeEnabled: false,
        taxEnabled: true,
        taxRate: 0,
        gstRate: 18,
        shippingGstRate: 18,
        taxPricingMode: "inclusive",
        gatewayFeeRate: 2,
        isGstRegistered: true,
        companyLegalName: "Aura Store Retail Pvt. Ltd.",
        companyAddress: "Plot No. 42, Commercial Complex, Okhla Industrial Area, Phase-III",
        companyCity: "New Delhi",
        companyState: "Delhi",
        companyStateCode: "07",
        companyPincode: "110020",
        companyCountry: "India",
        gstin: "07AABCS1429B1ZW",
        cin: "U72900DL2024PTC123456",
        panNumber: "AABCS1429B",
        defaultHsnCode: "9506",
        authorizedSignatoryName: "Finance & Accounts Dept.",
        authorizedSignatoryTitle: "Authorized Signatory",
        invoicePrefix: "INV-",
        isDigitalSignatureEnabled: true,
        authorizedSignatureImage: "",
        shippingProvider: "manual",
        defaultBoxLength: 20,
        defaultBoxBreadth: 15,
        defaultBoxHeight: 10,
        defaultBoxWeight: 0.5,
        showCookieBanner: false,
        grievanceOfficerName: "Data Protection & Grievance Officer",
        grievanceOfficerEmail: "privacy@aurastore.in",
        grievanceOfficerPhone: "",
        dpdpPolicyVersion: "v1.0",
        // @ts-ignore
        updatedBy: (req as any).user?._id,
    };

    if (settings) {
        settings = await Settings.findByIdAndUpdate(settings._id, defaultValues, {
            new: true,
            runValidators: true,
        });
    } else {
        settings = await Settings.create(defaultValues);
    }

    await cacheDel(CACHE_KEYS.SETTINGS);

    res.status(200).json(ApiResponse.success({ settings }, "Settings reset to defaults successfully"));
});

/**
 * Get settings for public (client side)
 * GET /api/v1/home/settings
 */
export const getPublicSettings = asyncHandler(async (_req: Request, res: Response) => {
    // ── Redis cache check ──
    const cached = await cacheGet(CACHE_KEYS.SETTINGS);
    if (cached) {
        res.set("X-Cache", "HIT");
        return res.status(200).json(ApiResponse.success({ settings: toPublicSettings(cached) }));
    }

    let settings = await Settings.findOne().sort({ createdAt: -1 });

    if (!settings) {
        settings = await Settings.create({});
    }

    const settingsData = toPublicSettings(settings);

    // Cache for 10 minutes
    await cacheSet(CACHE_KEYS.SETTINGS, settingsData, CACHE_TTL.SETTINGS);

    res.set("X-Cache", "MISS");
    return res.status(200).json(ApiResponse.success({ settings: settingsData }));
});
