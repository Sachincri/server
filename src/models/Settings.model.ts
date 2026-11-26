import mongoose, { Schema, Document } from "mongoose";

export interface ISettings extends Document {
    codMinimumAmount: number;
    codEnabled: boolean;
    partialCodEnabled: boolean;
    partialCodType: "fixed" | "percentage";
    partialCodAmount: number;
    partialCodMinOrderAmount: number;
    deliveryCharges: number;
    freeDeliveryThreshold: number;
    termsAndConditions: string;
    coinEarnRate: number; // e.g., 10 for 10% (1 = 1%)
    coinValue: number; // e.g., 1 for ₹1
    helpLineNumber: string;
    supportEmail: string;
    orderEmailEnabled: boolean;
    maxCoinUsagePercentage: number; // e.g., 20 for 20%
    coinExpiryDays: number; // e.g., 365 for 1 year
    stripeEnabled: boolean;
    aiChatEnabled: boolean;
    aiSuggestionsEnabled: boolean;
    emailService: "brevo";
    siteBackgroundGradient: string;
    emailEnabled: boolean;
    googleAnalyticsEnabled: boolean;
    brevoApiKey?: string;
    updatedBy: mongoose.Schema.Types.ObjectId;

    // Store Information
    storeName: string;
    storeUrl: string;
    currency: string;
    timezone: string;

    // AI Caller Settings & Policies
    cancellationPolicy: string;
    refundPolicy: string;
    aiCallCodVerificationEnabled: boolean;
    aiCallReviewCollectionEnabled: boolean;
    aiCallAbandonedCartEnabled: boolean;
    aiCallSupportEnabled: boolean;
    aiReviewCondition: string;
    aiReviewRewardType: "Percentage" | "Fixed";
    aiReviewRewardValue: number;

    // WhatsApp Support Settings
    whatsappSupportEnabled: boolean;
    whatsappToken: string;
    whatsappPhoneNumberId: string;
    whatsappVerifyToken: string;
    whatsappAppSecret: string;

    // Tax & GST Settings
    taxEnabled: boolean;
    taxRate: number;
    gstRate: number;
    shippingGstRate: number;
    taxPricingMode: "inclusive" | "exclusive";
    gatewayFeeRate: number;

    // Company Legal & Tax Invoice Information
    isGstRegistered: boolean;
    companyLegalName: string;
    companyAddress: string;
    companyCity: string;
    companyState: string;
    companyStateCode: string;
    companyPincode: string;
    companyCountry: string;
    gstin: string;
    cin: string;
    panNumber: string;
    defaultHsnCode: string;
    authorizedSignatoryName: string;
    authorizedSignatoryTitle: string;
    invoicePrefix: string;
    isDigitalSignatureEnabled: boolean;
    authorizedSignatureImage: string;

    // Shipping Integration Settings
    shippingProvider: "manual" | "shiprocket" | "delhivery";
    shiprocketEnabled: boolean;
    shiprocketEmail: string;
    shiprocketPassword: string;
    shiprocketChannelId: string;
    delhiveryEnabled: boolean;
    delhiveryApiToken: string;
    delhiveryWarehouseName: string;
    
    // Default Delivery Package Dimensions
    defaultBoxLength: number;
    defaultBoxBreadth: number;
    defaultBoxHeight: number;
    defaultBoxWeight: number;

    // DPDP / Privacy Compliance Settings
    showCookieBanner: boolean;
    grievanceOfficerName: string;
    grievanceOfficerEmail: string;
    grievanceOfficerPhone: string;
    dpdpPolicyVersion: string;

    // Share / Affiliate Settings
    shareEnabled: boolean;
    shareCommissionRate: number; // Percentage or fixed amount
    shareCommissionType: 'percentage' | 'fixed';
    shareFixedCommission: number;
    shareMinPurchaseForLeaderboard: number; // Min order amount for leaderboard entry
    shareLinkExpiryDays: number; // 0 = never expires
    shareMaxLinksPerUser: number;
    shareCommissionOnDelivery: boolean; // Hold commission until delivery
}

const settingsSchema = new Schema<ISettings>(
    {
        codMinimumAmount: {
            type: Number,
            default: 0,
        },
        codEnabled: {
            type: Boolean,
            default: true,
        },
        partialCodEnabled: {
            type: Boolean,
            default: false,
        },
        partialCodType: {
            type: String,
            enum: ["fixed", "percentage"],
            default: "fixed",
        },
        partialCodAmount: {
            type: Number,
            default: 500,
            min: [0, "Advance amount cannot be negative"],
        },
        partialCodMinOrderAmount: {
            type: Number,
            default: 0,
            min: [0, "Minimum order amount cannot be negative"],
        },
        deliveryCharges: {
            type: Number,
            default: 40,
        },
        freeDeliveryThreshold: {
            type: Number,
            default: 500,
        },
        coinEarnRate: {
            type: Number,
            default: 10, // 10% (1 = 1%)
        },
        coinValue: {
            type: Number,
            default: 1, // 1 Coin = 1 ₹
        },
        storeName: {
            type: String,
            default: "My E-commerce Store",
            trim: true,
        },
        storeUrl: {
            type: String,
            default: "https://mystore.com",
            trim: true,
        },
        currency: {
            type: String,
            default: "inr",
            trim: true,
        },
        timezone: {
            type: String,
            default: "ist",
            trim: true,
        },
        termsAndConditions: {
            type: String,
            default: "Amount charged is non-refundable for COD orders.",
        },
        helpLineNumber: {
            type: String,
            default: "",
        },
        supportEmail: {
            type: String,
            default: "",
        },
        orderEmailEnabled: {
            type: Boolean,
            default: false,
        },
        maxCoinUsagePercentage: {
            type: Number,
            default: 20, // 20%
        },
        coinExpiryDays: {
            type: Number,
            default: 365, // 1 year
        },
        stripeEnabled: {
            type: Boolean,
            default: false,
        },
        aiChatEnabled: {
            type: Boolean,
            default: true,
        },
        aiSuggestionsEnabled: {
            type: Boolean,
            default: true,
        },
        emailService: {
            type: String,
            enum: ["brevo"],
            default: "brevo",
        },
        emailEnabled: {
            type: Boolean,
            default: true,
        },
        siteBackgroundGradient: {
            type: String,
            default: "",
        },
        googleAnalyticsEnabled: {
            type: Boolean,
            default: false,
        },
        brevoApiKey: {
            type: String,
            default: "",
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        cancellationPolicy: {
            type: String,
            default: "Orders can only be cancelled while in Processing status.",
        },
        refundPolicy: {
            type: String,
            default: "Refunds are applicable within 7 days of delivery for damaged products.",
        },
        aiCallCodVerificationEnabled: {
            type: Boolean,
            default: false,
        },
        aiCallReviewCollectionEnabled: {
            type: Boolean,
            default: false,
        },
        aiCallAbandonedCartEnabled: {
            type: Boolean,
            default: false,
        },
        aiCallSupportEnabled: {
            type: Boolean,
            default: false,
        },
        aiReviewCondition: {
            type: String,
            default: "Provide a Video Review",
        },
        aiReviewRewardType: {
            type: String,
            enum: ["Percentage", "Fixed"],
            default: "Percentage",
        },
        aiReviewRewardValue: {
            type: Number,
            default: 50,
        },
        whatsappSupportEnabled: {
            type: Boolean,
            default: false,
        },
        whatsappToken: {
            type: String,
            default: "", // Temporary or Permanent Meta Graph API Token
        },
        whatsappPhoneNumberId: {
            type: String,
            default: "", // Meta Phone Number ID
        },
        whatsappVerifyToken: {
            type: String,
            default: "", // Custom token defined by admin for Webhook Verification
        },
        whatsappAppSecret: {
            type: String,
            default: "", // Meta App Secret for HMAC validation
        },
        taxEnabled: {
            type: Boolean,
            default: false,
        },
        taxRate: {
            type: Number,
            default: 0, // Additional tax %
        },
        gstRate: {
            type: Number,
            default: 18, // 18% Default GST slab
        },
        shippingGstRate: {
            type: Number,
            default: 18, // 18% GST on delivery
        },
        taxPricingMode: {
            type: String,
            enum: ["inclusive", "exclusive"],
            default: "inclusive",
        },
        gatewayFeeRate: {
            type: Number,
            default: 2, // 2% Payment Gateway Fee
        },
        // Company Legal & Tax Invoice Information
        isGstRegistered: {
            type: Boolean,
            default: true,
        },
        companyLegalName: {
            type: String,
            default: "Aura Store Retail Pvt. Ltd.",
            trim: true,
        },
        companyAddress: {
            type: String,
            default: "Plot No. 42, Commercial Complex, Okhla Industrial Area, Phase-III",
            trim: true,
        },
        companyCity: {
            type: String,
            default: "New Delhi",
            trim: true,
        },
        companyState: {
            type: String,
            default: "Delhi",
            trim: true,
        },
        companyStateCode: {
            type: String,
            default: "07",
            trim: true,
        },
        companyPincode: {
            type: String,
            default: "110020",
            trim: true,
        },
        companyCountry: {
            type: String,
            default: "India",
            trim: true,
        },
        gstin: {
            type: String,
            default: "07AABCS1429B1ZW",
            trim: true,
        },
        cin: {
            type: String,
            default: "U72900DL2024PTC123456",
            trim: true,
        },
        panNumber: {
            type: String,
            default: "AABCS1429B",
            trim: true,
        },
        defaultHsnCode: {
            type: String,
            default: "9506",
            trim: true,
        },
        authorizedSignatoryName: {
            type: String,
            default: "Finance & Accounts Dept.",
            trim: true,
        },
        authorizedSignatoryTitle: {
            type: String,
            default: "Authorized Signatory",
            trim: true,
        },
        invoicePrefix: {
            type: String,
            default: "INV-",
            maxlength: 10,
            trim: true,
        },
        isDigitalSignatureEnabled: {
            type: Boolean,
            default: true,
        },
        authorizedSignatureImage: {
            type: String,
            default: "",
            trim: true,
        },
        // Shipping Integration
        shippingProvider: {
            type: String,
            enum: ["manual", "shiprocket", "delhivery"],
            default: "manual",
        },
        shiprocketEnabled: {
            type: Boolean,
            default: false,
        },
        shiprocketEmail: {
            type: String,
            default: "",
        },
        shiprocketPassword: {
            type: String,
            default: "",
        },
        shiprocketChannelId: {
            type: String,
            default: "",
        },
        delhiveryEnabled: {
            type: Boolean,
            default: false,
        },
        delhiveryApiToken: {
            type: String,
            default: "",
        },
        delhiveryWarehouseName: {
            type: String,
            default: "",
        },
        defaultBoxLength: {
            type: Number,
            default: 20, // 20 cm
        },
        defaultBoxBreadth: {
            type: Number,
            default: 15, // 15 cm
        },
        defaultBoxHeight: {
            type: Number,
            default: 10, // 10 cm
        },
        defaultBoxWeight: {
            type: Number,
            default: 0.5, // 0.5 kg
        },

        // DPDP / Privacy Compliance Settings
        showCookieBanner: {
            type: Boolean,
            default: false,
        },
        grievanceOfficerName: {
            type: String,
            default: "Data Protection & Grievance Officer",
            trim: true,
        },
        grievanceOfficerEmail: {
            type: String,
            default: "privacy@aurastore.in",
            trim: true,
        },
        grievanceOfficerPhone: {
            type: String,
            default: "",
            trim: true,
        },
        dpdpPolicyVersion: {
            type: String,
            default: "v1.0",
            trim: true,
        },

        // Share / Affiliate Settings
        shareEnabled: {
            type: Boolean,
            default: true,
        },
        shareCommissionRate: {
            type: Number,
            default: 5, // 5%
            min: 0,
            max: 100,
        },
        shareCommissionType: {
            type: String,
            enum: ['percentage', 'fixed'],
            default: 'percentage',
        },
        shareFixedCommission: {
            type: Number,
            default: 50, // ₹50 fixed commission
            min: 0,
        },
        shareMinPurchaseForLeaderboard: {
            type: Number,
            default: 2000, // ₹2000 minimum order
            min: 0,
        },
        shareLinkExpiryDays: {
            type: Number,
            default: 30, // 30 days
            min: 0,
        },
        shareMaxLinksPerUser: {
            type: Number,
            default: 50,
            min: 1,
        },
        shareCommissionOnDelivery: {
            type: Boolean,
            default: true, // Hold commission until order delivered
        },
    },
    {
        timestamps: true,
    }
);

export default mongoose.model<ISettings>("Settings", settingsSchema);
