import mongoose, { Document, Schema } from "mongoose";

export interface IOrder extends Document {
    shippingInfo: {
        address: string;
        city: string;
        state: string;
        country: string;
        pinCode: number;
        phoneNo: string;
        firstName: string;
        lastName: string;
        email: string;
    };
    orderItems: {
        name: string;
        sellingPrice: number;
        actualPrice?: number;
        quantity: number;
        image: string;
        weight?: number;
        product: mongoose.Schema.Types.ObjectId;
        size?: string;
        color?: string;
        hsnCode?: string;
        status: string; // Item-level status
    }[];
    user: mongoose.Schema.Types.ObjectId;
    isPartialCod?: boolean;
    advancePayment?: number;
    remainingBalance?: number;
    paymentInfo: {
        id: string;
        status: string;
        method: string;
        advanceAmount?: number;
        dueAmount?: number;
    };

    paidAt: Date;
    itemsPrice: number;

    shippingPrice: number;
    totalPrice: number;
    redeemCoins: number;
    // GST Tax Accounting (Inclusive - extracted from price)
    taxableAmount: number;
    gstAmount: number;
    gstRate: number;
    cgstAmount: number;
    sgstAmount: number;
    igstAmount: number;
    isIntraState: boolean;
    sellerState: string;
    sellerGstin: string;
    shippingGstAmount?: number;
    taxPricingMode?: "inclusive" | "exclusive";
    isGstRegistered?: boolean;
    orderStatus: string;
    deliveredAt: Date;
    createdAt: Date;
    shippedAt?: Date;
    processingAt?: Date;
    cancelledAt?: Date;
    cancellationReason?: string;
    coinsEarned?: number;
    shipment?: {
        provider: "manual" | "shiprocket" | "delhivery";
        providerOrderId?: string;
        shipmentId?: string;
        awbNumber?: string;
        courierName?: string;
        trackingUrl?: string;
        labelUrl?: string;
        estimatedDelivery?: Date;
    };
    // Referral / Share tracking
    referralCode?: string;
    referredBy?: mongoose.Schema.Types.ObjectId;
    referralCommissionPaid?: boolean;
}

const orderSchema = new Schema<IOrder>(
    {
        shippingInfo: {
            address: { type: String, required: true },
            city: { type: String, required: true },
            state: { type: String, required: true },
            country: { type: String, required: true },
            pinCode: { type: Number, required: true },
            phoneNo: { type: String, required: true },
            firstName: { type: String, required: true },
            lastName: { type: String, required: false },
            email: { type: String, required: false },
        },
        orderItems: [
            {
                name: { type: String, required: true },
                sellingPrice: { type: Number, required: true },
                actualPrice: { type: Number },
                quantity: { type: Number, required: true },
                image: { type: String, required: true },
                weight: { type: Number, default: 0.5 },
                product: {
                    type: mongoose.Schema.Types.ObjectId,
                    ref: "Product",
                    required: true,
                },
                size: { type: String },
                color: { type: String },
                hsnCode: { type: String, default: "" },
                status: {
                    type: String,
                    default: "Ordered",
                    enum: ["Ordered", "Processing", "Shipped", "Delivered", "Cancelled", "Returned"],
                }
            },
        ],
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        isPartialCod: {
            type: Boolean,
            default: false,
        },
        advancePayment: {
            type: Number,
            default: 0,
        },
        remainingBalance: {
            type: Number,
            default: 0,
        },
        paymentInfo: {
            id: { type: String, required: true },
            status: { type: String, required: true },
            method: { type: String, required: true },
            advanceAmount: { type: Number, default: 0 },
            dueAmount: { type: Number, default: 0 },
        },
        paidAt: {
            type: Date,
        },
        itemsPrice: {
            type: Number,
            required: true,
            default: 0,
        },

        shippingPrice: {
            type: Number,
            required: true,
            default: 0,
        },
        totalPrice: {
            type: Number,
            required: true,
            default: 0,
        },
        redeemCoins: {
            type: Number,
            default: 0
        },
        // GST Tax Accounting (Inclusive - extracted from price, does NOT change customer total)
        taxableAmount: {
            type: Number,
            default: 0,
        },
        gstAmount: {
            type: Number,
            default: 0,
        },
        gstRate: {
            type: Number,
            default: 0,
        },
        cgstAmount: {
            type: Number,
            default: 0,
        },
        sgstAmount: {
            type: Number,
            default: 0,
        },
        igstAmount: {
            type: Number,
            default: 0,
        },
        isIntraState: {
            type: Boolean,
            default: true,
        },
        sellerState: {
            type: String,
            default: "",
        },
        sellerGstin: {
            type: String,
            default: "",
        },
        shippingGstAmount: {
            type: Number,
            default: 0,
        },
        taxPricingMode: {
            type: String,
            enum: ["inclusive", "exclusive"],
            default: "inclusive",
        },
        isGstRegistered: {
            type: Boolean,
            default: true,
        },
        orderStatus: {
            type: String,
            required: true,
            default: "Ordered",
            enum: ["Ordered", "Processing", "Shipped", "Delivered", "Cancelled", "Returned"],
        },
        deliveredAt: Date,
        shippedAt: Date,
        processingAt: Date,
        cancelledAt: Date,
        cancellationReason: String,
        coinsEarned: {
            type: Number,
            default: 0
        },
        shipment: {
            provider: {
                type: String,
                enum: ["manual", "shiprocket", "delhivery"],
            },
            providerOrderId: String,
            shipmentId: String,
            awbNumber: String,
            courierName: String,
            trackingUrl: String,
            labelUrl: String,
            estimatedDelivery: Date,
        },
        // Referral / Share tracking
        referralCode: {
            type: String,
            index: true,
        },
        referredBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        referralCommissionPaid: {
            type: Boolean,
            default: false,
        },
    },
    { timestamps: true }
);

// High-Performance Dashboard Indexes
orderSchema.index({ createdAt: -1, orderStatus: 1 }); // For time-series status filtering
orderSchema.index({ user: 1, createdAt: -1 }); // For user purchase history
orderSchema.index({ "orderItems.product": 1, createdAt: -1 }); // For product sales analysis
orderSchema.index({ orderStatus: 1, totalPrice: -1 }); // For revenue analysis
orderSchema.index({ "paymentInfo.id": 1 }); // For payment lookup

export default mongoose.model<IOrder>("Order", orderSchema);

