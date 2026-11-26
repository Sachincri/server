import { calculateTaxBreakdown, resolveStateCode } from "../../../src/utils/order.utils";

describe("Indian GST Calculation & State Code Resolver", () => {
    describe("resolveStateCode", () => {
        it("should return exact 2-digit state code if already provided", () => {
            expect(resolveStateCode("07")).toBe("07");
            expect(resolveStateCode("27")).toBe("27");
            expect(resolveStateCode("09")).toBe("09");
        });

        it("should map state names to official GST 2-digit codes", () => {
            expect(resolveStateCode("Delhi")).toBe("07");
            expect(resolveStateCode("New Delhi")).toBe("07");
            expect(resolveStateCode("Maharashtra")).toBe("27");
            expect(resolveStateCode("Karnataka")).toBe("29");
            expect(resolveStateCode("Uttar Pradesh")).toBe("09");
        });

        it("should handle empty or unknown states gracefully", () => {
            expect(resolveStateCode("")).toBe("");
            expect(resolveStateCode(undefined)).toBe("");
            expect(resolveStateCode("UnknownState")).toBe("");
        });
    });

    describe("calculateTaxBreakdown", () => {
        it("should calculate intra-state GST (CGST + SGST 50/50) in inclusive mode", () => {
            // Price = 1180, 18% GST inclusive => Taxable = 1000, GST = 180 (CGST = 90, SGST = 90)
            const result = calculateTaxBreakdown({
                itemsPrice: 1180,
                gstRate: 18,
                sellerStateCode: "07",
                buyerStateCode: "07",
                taxPricingMode: "inclusive",
                isGstRegistered: true,
            });

            expect(result.taxPricingMode).toBe("inclusive");
            expect(result.isIntraState).toBe(true);
            expect(result.taxableAmount).toBe(1000);
            expect(result.gstAmount).toBe(180);
            expect(result.totalGstAmount).toBe(180);
            expect(result.cgstAmount).toBe(90);
            expect(result.sgstAmount).toBe(90);
            expect(result.igstAmount).toBe(0);
            expect(result.gstRate).toBe(18);
        });

        it("should calculate inter-state GST (IGST 100%) in inclusive mode", () => {
            // Price = 1180, 18% GST inclusive => Taxable = 1000, IGST = 180
            const result = calculateTaxBreakdown({
                itemsPrice: 1180,
                gstRate: 18,
                sellerStateCode: "07",
                buyerStateCode: "27",
                taxPricingMode: "inclusive",
                isGstRegistered: true,
            });

            expect(result.isIntraState).toBe(false);
            expect(result.taxableAmount).toBe(1000);
            expect(result.gstAmount).toBe(180);
            expect(result.totalGstAmount).toBe(180);
            expect(result.cgstAmount).toBe(0);
            expect(result.sgstAmount).toBe(0);
            expect(result.igstAmount).toBe(180);
        });

        it("should calculate GST correctly in exclusive mode (tax added on top)", () => {
            // ItemsPrice = 1000, 18% GST exclusive => Taxable = 1000, GST = 180, Total = 1180
            const result = calculateTaxBreakdown({
                itemsPrice: 1000,
                gstRate: 18,
                sellerStateCode: "27",
                buyerStateCode: "27",
                taxPricingMode: "exclusive",
                isGstRegistered: true,
            });

            expect(result.taxPricingMode).toBe("exclusive");
            expect(result.taxableAmount).toBe(1000);
            expect(result.gstAmount).toBe(180);
            expect(result.totalGstAmount).toBe(180);
            expect(result.cgstAmount).toBe(90);
            expect(result.sgstAmount).toBe(90);
            expect(result.igstAmount).toBe(0);
            expect(result.addedTaxToTotal).toBe(180);
        });

        it("should calculate Shipping GST when shipping charges and shipping GST rate are provided", () => {
            const result = calculateTaxBreakdown({
                itemsPrice: 1000,
                gstRate: 18,
                shippingCharges: 100,
                shippingGstRate: 18,
                sellerStateCode: "07",
                buyerStateCode: "07",
                taxPricingMode: "exclusive",
                isGstRegistered: true,
            });

            // 18% on 100 shipping = 18 shipping GST
            expect(result.shippingGstAmount).toBe(18);
            // Items GST (180) + Shipping GST (18) = 198
            expect(result.totalGstAmount).toBe(198);
            expect(result.cgstAmount).toBe(99);
            expect(result.sgstAmount).toBe(99);
        });

        it("should return 0 GST and indicate unregistered dealer when isGstRegistered is false (Bill of Supply)", () => {
            const result = calculateTaxBreakdown({
                itemsPrice: 1180,
                gstRate: 18,
                shippingCharges: 100,
                shippingGstRate: 18,
                sellerStateCode: "07",
                buyerStateCode: "27",
                isGstRegistered: false,
            });

            expect(result.isGstRegistered).toBe(false);
            expect(result.gstAmount).toBe(0);
            expect(result.totalGstAmount).toBe(0);
            expect(result.cgstAmount).toBe(0);
            expect(result.sgstAmount).toBe(0);
            expect(result.igstAmount).toBe(0);
            expect(result.taxableAmount).toBe(1180);
        });
    });
});
