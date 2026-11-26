import {
    computeLeaderboardPeriodRange,
    escapeRegex,
    isOrderWithinContestWindow,
    normalizeWalletAdjustType,
} from "../../../src/utils/shareHelpers";

describe("Share, Leaderboard & Referral Helpers", () => {
    describe("escapeRegex", () => {
        it("escapes regex metacharacters to prevent ReDoS or invalid pattern crashes", () => {
            expect(escapeRegex("REF.*(123)+?")).toBe("REF\\.\\*\\(123\\)\\+\\?");
            expect(() => new RegExp(`^${escapeRegex("BAD[CODE(")}$`, "i")).not.toThrow();
        });
    });

    describe("normalizeWalletAdjustType", () => {
        it("maps frontend credit/debit values cleanly to admin_credit/admin_debit", () => {
            expect(normalizeWalletAdjustType("credit")).toBe("admin_credit");
            expect(normalizeWalletAdjustType("debit")).toBe("admin_debit");
            expect(normalizeWalletAdjustType("admin_credit")).toBe("admin_credit");
            expect(normalizeWalletAdjustType("admin_debit")).toBe("admin_debit");
        });
    });

    describe("computeLeaderboardPeriodRange", () => {
        const fixedNow = new Date("2026-11-26T15:30:00.000Z");

        it("produces a valid non-empty 7-day verification window for period='week' even with 7-day return policy", () => {
            const { returnCutoff, deliveredFrom } = computeLeaderboardPeriodRange("week", 7, fixedNow);
            expect(deliveredFrom).toBeDefined();
            expect(returnCutoff.getTime()).toBeGreaterThan(deliveredFrom!.getTime());
            const windowDays = (returnCutoff.getTime() - deliveredFrom!.getTime()) / (24 * 60 * 60 * 1000);
            expect(windowDays).toBe(7);
        });

        it("produces a valid start-of-month shifted window for period='month'", () => {
            const { returnCutoff, deliveredFrom } = computeLeaderboardPeriodRange("month", 7, fixedNow);
            expect(deliveredFrom).toBeDefined();
            expect(returnCutoff.getTime()).toBeGreaterThan(deliveredFrom!.getTime());
        });

        it("omits deliveredFrom for period='all'", () => {
            const { returnCutoff, deliveredFrom } = computeLeaderboardPeriodRange("all", 7, fixedNow);
            expect(deliveredFrom).toBeUndefined();
            expect(returnCutoff.getTime()).toBe(fixedNow.getTime() - 7 * 24 * 60 * 60 * 1000);
        });
    });

    describe("isOrderWithinContestWindow", () => {
        const start = "2026-11-01T00:00:00.000Z";
        const end = "2026-11-30T23:59:59.999Z";

        it("returns true for orders inside the contest window and false outside", () => {
            expect(isOrderWithinContestWindow("2026-11-15T10:00:00.000Z", start, end)).toBe(true);
            expect(isOrderWithinContestWindow("2026-10-25T10:00:00.000Z", start, end)).toBe(false);
            expect(isOrderWithinContestWindow("2026-12-01T00:00:00.000Z", start, end)).toBe(false);
        });
    });
});
