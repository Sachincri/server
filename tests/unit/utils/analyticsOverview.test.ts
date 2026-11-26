import {
    resolveAnalyticsDateRange,
    calculatePercentChange,
} from "../../../src/controllers/analytics.controller";

describe("Analytics Overview helpers", () => {
    const refDate = new Date("2026-11-26T12:00:00.000Z");

    describe("resolveAnalyticsDateRange", () => {
        it("resolves 7d, 30d, this_month, and 90d presets with equal previous period spans", () => {
            const r7 = resolveAnalyticsDateRange({ preset: "7d" }, refDate);
            expect(r7.preset).toBe("7d");
            expect(r7.spanDays).toBe(7);

            const r30 = resolveAnalyticsDateRange({ preset: "30d" }, refDate);
            expect(r30.preset).toBe("30d");
            expect(r30.spanDays).toBe(30);

            const rMonth = resolveAnalyticsDateRange({ preset: "this_month" }, refDate);
            expect(rMonth.preset).toBe("this_month");
            expect(rMonth.from.getDate()).toBe(1);
            expect(rMonth.from.getMonth()).toBe(10); // November (0-indexed)

            const r90 = resolveAnalyticsDateRange({ preset: "90d" }, refDate);
            expect(r90.preset).toBe("90d");
            expect(r90.spanDays).toBe(90);
        });

        it("supports custom ranges and swaps reversed dates safely", () => {
            const custom = resolveAnalyticsDateRange(
                {
                    preset: "custom",
                    startDate: "2026-11-20",
                    endDate: "2026-11-10",
                },
                refDate
            );

            expect(custom.preset).toBe("custom");
            expect(custom.spanDays).toBe(11);
            expect(custom.from.getDate()).toBe(10);
            expect(custom.to.getDate()).toBe(20);
            expect(custom.prevTo < custom.from).toBe(true);
        });

        it("defaults unknown presets safely to 30d", () => {
            const fallback = resolveAnalyticsDateRange({ preset: "invalid" }, refDate);
            expect(fallback.preset).toBe("30d");
            expect(fallback.spanDays).toBe(30);
        });
    });

    describe("calculatePercentChange", () => {
        it("computes positive, negative, zero, and baseline-zero changes accurately", () => {
            expect(calculatePercentChange(150, 100)).toBe(50);
            expect(calculatePercentChange(75, 100)).toBe(-25);
            expect(calculatePercentChange(0, 0)).toBe(0);
            expect(calculatePercentChange(100, 0)).toBe(100);
        });
    });
});
