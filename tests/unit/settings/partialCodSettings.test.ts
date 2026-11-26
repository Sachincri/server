import { toPublicSettings } from "../../../src/controllers/settings.controller";

describe("Partial COD Settings & Logic Unit Tests", () => {
    describe("toPublicSettings serialization", () => {
        it("properly exposes partial COD fields and terms & conditions to public clients", () => {
            const rawSettings = {
                codEnabled: true,
                codMinimumAmount: 500,
                partialCodEnabled: true,
                partialCodType: "fixed",
                partialCodAmount: 300,
                termsAndConditions: "Advance deposit is non-refundable upon doorstep refusal.",
                // Secrets that must NOT be exposed:
                brevoApiKey: "xkeysib-secret-12345",
                whatsappToken: "eaag-secret-token",
                shiprocketPassword: "supersecretpassword",
            };

            const publicSettings = toPublicSettings(rawSettings);

            expect(publicSettings).toMatchObject({
                codEnabled: true,
                codMinimumAmount: 500,
                partialCodEnabled: true,
                partialCodType: "fixed",
                partialCodAmount: 300,
                termsAndConditions: "Advance deposit is non-refundable upon doorstep refusal.",
            });

            // Ensure secrets are stripped
            expect(publicSettings).not.toHaveProperty("brevoApiKey");
            expect(publicSettings).not.toHaveProperty("whatsappToken");
            expect(publicSettings).not.toHaveProperty("shiprocketPassword");
        });

        it("handles missing/undefined partial COD settings gracefully", () => {
            const publicSettings = toPublicSettings({});

            expect(publicSettings).toHaveProperty("partialCodEnabled");
            expect(publicSettings).toHaveProperty("partialCodType");
            expect(publicSettings).toHaveProperty("partialCodAmount");
        });
    });

    describe("Advance deposit calculation rules", () => {
        const calculateAdvanceAndBalance = (
            totalAmount: number,
            settings: {
                partialCodEnabled: boolean;
                partialCodType: "fixed" | "percentage";
                partialCodAmount: number;
            }
        ) => {
            if (!settings.partialCodEnabled) {
                return { isPartialCod: false, advanceAmount: 0, remainingBalance: totalAmount };
            }

            let advance = 0;
            if (settings.partialCodType === "percentage") {
                advance = Math.round((totalAmount * (settings.partialCodAmount || 0)) / 100);
            } else {
                advance = Math.round(settings.partialCodAmount || 0);
            }

            // Cap at total order amount
            if (advance >= totalAmount) {
                advance = totalAmount;
            }
            if (advance <= 0) {
                advance = Math.min(50, totalAmount);
            }

            const remaining = Math.max(0, totalAmount - advance);
            return { isPartialCod: true, advanceAmount: advance, remainingBalance: remaining };
        };

        it("calculates fixed advance correctly (e.g., ₹500 on ₹2,000 order)", () => {
            const result = calculateAdvanceAndBalance(2000, {
                partialCodEnabled: true,
                partialCodType: "fixed",
                partialCodAmount: 500,
            });

            expect(result.isPartialCod).toBe(true);
            expect(result.advanceAmount).toBe(500);
            expect(result.remainingBalance).toBe(1500);
            expect(result.advanceAmount + result.remainingBalance).toBe(2000);
        });

        it("calculates percentage advance correctly (e.g., 20% on ₹2,500 order)", () => {
            const result = calculateAdvanceAndBalance(2500, {
                partialCodEnabled: true,
                partialCodType: "percentage",
                partialCodAmount: 20,
            });

            expect(result.isPartialCod).toBe(true);
            expect(result.advanceAmount).toBe(500); // 20% of 2500
            expect(result.remainingBalance).toBe(2000);
            expect(result.advanceAmount + result.remainingBalance).toBe(2500);
        });

        it("caps advance to total amount if order total is less than fixed advance", () => {
            const result = calculateAdvanceAndBalance(300, {
                partialCodEnabled: true,
                partialCodType: "fixed",
                partialCodAmount: 500,
            });

            expect(result.isPartialCod).toBe(true);
            expect(result.advanceAmount).toBe(300); // Capped at 300
            expect(result.remainingBalance).toBe(0);
        });

        it("returns standard full COD if partial COD is disabled", () => {
            const result = calculateAdvanceAndBalance(2000, {
                partialCodEnabled: false,
                partialCodType: "fixed",
                partialCodAmount: 500,
            });

            expect(result.isPartialCod).toBe(false);
            expect(result.advanceAmount).toBe(0);
            expect(result.remainingBalance).toBe(2000);
        });
    });
});
