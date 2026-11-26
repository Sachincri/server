/**
 * Utility for order-related calculations to ensure consistency 
 * across payment and order controllers.
 */

export interface OrderTotals {
    itemsPrice: number;
    shippingCharges: number;
    totalAmount: number;
}

/**
 * Calculates the final order amount based on cart total
 * @param cartTotal The sum of all items in cart
 * @returns OrderTotals object
 */
export const calculateOrderTotals = (cartTotal: number): OrderTotals => {
    const itemsPrice = cartTotal;
    // Free shipping for orders above 500
    const shippingCharges = itemsPrice > 500 ? 0 : 40;
    // Fixed platform fee
    const totalAmount = itemsPrice + shippingCharges;

    return {
        itemsPrice,
        shippingCharges,
        totalAmount
    };
};

/**
 * Indian State Codes standard GST mapping (2-digit GST code)
 */
export const STATE_GST_CODES: Record<string, string> = {
    "01": "01",
    "02": "02",
    "03": "03",
    "04": "04",
    "05": "05",
    "06": "06",
    "07": "07",
    "08": "08",
    "09": "09",
    "10": "10",
    "11": "11",
    "12": "12",
    "13": "13",
    "14": "14",
    "15": "15",
    "16": "16",
    "17": "17",
    "18": "18",
    "19": "19",
    "20": "20",
    "21": "21",
    "22": "22",
    "23": "23",
    "24": "24",
    "26": "26",
    "27": "27",
    "28": "28",
    "29": "29",
    "30": "30",
    "31": "31",
    "32": "32",
    "33": "33",
    "34": "34",
    "35": "35",
    "36": "36",
    "37": "37",
    "38": "38",
    "97": "97",
    "jammu & kashmir": "01",
    "jammu and kashmir": "01",
    "himachal pradesh": "02",
    "punjab": "03",
    "chandigarh": "04",
    "uttarakhand": "05",
    "haryana": "06",
    "delhi": "07",
    "new delhi": "07",
    "rajasthan": "08",
    "uttar pradesh": "09",
    "bihar": "10",
    "sikkim": "11",
    "arunachal pradesh": "12",
    "nagaland": "13",
    "manipur": "14",
    "mizoram": "15",
    "tripura": "16",
    "meghalaya": "17",
    "assam": "18",
    "west bengal": "19",
    "jharkhand": "20",
    "odisha": "21",
    "chhattisgarh": "22",
    "madhya pradesh": "23",
    "gujarat": "24",
    "daman & diu": "26",
    "dadra & nagar haveli": "26",
    "dadra and nagar haveli and daman and diu": "26",
    "maharashtra": "27",
    "andhra pradesh": "28",
    "karnataka": "29",
    "goa": "30",
    "lakshadweep": "31",
    "kerala": "32",
    "tamil nadu": "33",
    "puducherry": "34",
    "andaman & nicobar islands": "35",
    "telangana": "36",
    "andhra pradesh (new)": "37",
    "ladakh": "38"
};

export function resolveStateCode(stateOrCode?: string): string {
    if (!stateOrCode) return "";
    const clean = String(stateOrCode).toLowerCase().trim();
    return STATE_GST_CODES[clean] || "";
}

/**
 * GST Tax Calculation Input Options
 */
export interface TaxBreakdownInput {
    itemsPrice: number;
    gstRate?: number;
    sellerState?: string;
    buyerState?: string;
    sellerStateCode?: string;
    buyerStateCode?: string;
    shippingCharges?: number;
    shippingGstRate?: number;
    taxPricingMode?: "inclusive" | "exclusive";
    isGstRegistered?: boolean;
}

/**
 * Full GST Tax Breakdown (Indian E-Commerce Compliant)
 */
export interface TaxBreakdown {
    taxableAmount: number;
    gstAmount: number;
    gstRate: number;
    shippingTaxableAmount: number;
    shippingGstAmount: number;
    totalTaxableAmount: number;
    totalGstAmount: number;
    cgstAmount: number;
    sgstAmount: number;
    igstAmount: number;
    isIntraState: boolean;
    taxPricingMode: "inclusive" | "exclusive";
    isGstRegistered: boolean;
    addedTaxToTotal: number;
}

/**
 * Calculate GST tax breakdown supporting both INCLUSIVE and EXCLUSIVE pricing modes,
 * shipping charges GST, intra/inter-state supply (CGST+SGST vs IGST), and GST registration status.
 */
export function calculateTaxBreakdown(
    inputOrPrice: number | TaxBreakdownInput,
    paramGstRate?: number,
    paramSellerState?: string,
    paramBuyerState?: string
): TaxBreakdown {
    let opts: TaxBreakdownInput;
    if (typeof inputOrPrice === "number") {
        opts = {
            itemsPrice: inputOrPrice,
            gstRate: paramGstRate ?? 18,
            sellerState: paramSellerState ?? "Delhi",
            buyerState: paramBuyerState ?? "",
        };
    } else {
        opts = inputOrPrice;
    }

    const itemsPrice = Math.max(0, opts.itemsPrice || 0);
    const shippingCharges = Math.max(0, opts.shippingCharges || 0);
    const gstRate = opts.gstRate !== undefined ? Number(opts.gstRate) : 18;
    const shippingGstRate = opts.shippingGstRate !== undefined ? Number(opts.shippingGstRate) : 0;
    const taxPricingMode = opts.taxPricingMode === "exclusive" ? "exclusive" : "inclusive";
    const isGstRegistered = opts.isGstRegistered !== false;

    // Resolve 2-digit Indian State Codes
    const sellerCode = resolveStateCode(opts.sellerStateCode || opts.sellerState) || "07";
    const buyerCode = resolveStateCode(opts.buyerStateCode || opts.buyerState);

    // Intra-state supply if buyer state matches seller state or is unspecified local
    const isIntraState = !buyerCode || sellerCode === buyerCode;

    // If business is not registered under GST (Bill of Supply mode)
    if (!isGstRegistered) {
        return {
            taxableAmount: itemsPrice,
            gstAmount: 0,
            gstRate: 0,
            shippingTaxableAmount: shippingCharges,
            shippingGstAmount: 0,
            totalTaxableAmount: itemsPrice + shippingCharges,
            totalGstAmount: 0,
            cgstAmount: 0,
            sgstAmount: 0,
            igstAmount: 0,
            isIntraState,
            taxPricingMode,
            isGstRegistered: false,
            addedTaxToTotal: 0,
        };
    }

    let taxableAmount = 0;
    let gstAmount = 0;
    let shippingTaxableAmount = shippingCharges;
    let shippingGstAmount = 0;
    let addedTaxToTotal = 0;

    if (taxPricingMode === "exclusive") {
        // Exclusive: tax added on top of base selling price
        taxableAmount = itemsPrice;
        gstAmount = gstRate > 0 ? Math.round(itemsPrice * (gstRate / 100) * 100) / 100 : 0;

        if (shippingCharges > 0 && shippingGstRate > 0) {
            shippingGstAmount = Math.round(shippingCharges * (shippingGstRate / 100) * 100) / 100;
        }

        addedTaxToTotal = Math.round((gstAmount + shippingGstAmount) * 100) / 100;
    } else {
        // Inclusive: tax extracted from inclusive retail price
        taxableAmount = gstRate > 0 ? Math.round((itemsPrice / (1 + gstRate / 100)) * 100) / 100 : itemsPrice;
        gstAmount = Math.round((itemsPrice - taxableAmount) * 100) / 100;

        if (shippingCharges > 0 && shippingGstRate > 0) {
            shippingTaxableAmount = Math.round((shippingCharges / (1 + shippingGstRate / 100)) * 100) / 100;
            shippingGstAmount = Math.round((shippingCharges - shippingTaxableAmount) * 100) / 100;
        }

        addedTaxToTotal = 0; // Customer pays the listed retail price
    }

    const totalTaxableAmount = Math.round((taxableAmount + shippingTaxableAmount) * 100) / 100;
    const totalGstAmount = Math.round((gstAmount + shippingGstAmount) * 100) / 100;

    // CGST + SGST (50% each for intra-state) vs IGST (100% for inter-state)
    const cgstAmount = isIntraState ? Math.round((totalGstAmount / 2) * 100) / 100 : 0;
    const sgstAmount = isIntraState ? Math.round((totalGstAmount / 2) * 100) / 100 : 0;
    const igstAmount = isIntraState ? 0 : totalGstAmount;

    return {
        taxableAmount,
        gstAmount,
        gstRate,
        shippingTaxableAmount,
        shippingGstAmount,
        totalTaxableAmount,
        totalGstAmount,
        cgstAmount,
        sgstAmount,
        igstAmount,
        isIntraState,
        taxPricingMode,
        isGstRegistered: true,
        addedTaxToTotal,
    };
}
