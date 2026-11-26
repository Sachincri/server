/**
 * Pure helper utilities for referral attribution, leaderboard windows, and contest eligibility.
 */

export function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeWalletAdjustType(type: string): 'admin_credit' | 'admin_debit' | string {
    if (type === 'credit') return 'admin_credit';
    if (type === 'debit') return 'admin_debit';
    return type;
}

/**
 * Compute start boundary for leaderboard `period` ('all' | 'month' | 'week')
 * aligned to orders whose return window closed within the requested period.
 */
export function computeLeaderboardPeriodRange(
    period: string,
    returnPolicyDays: number,
    now: Date = new Date()
): { returnCutoff: Date; deliveredFrom?: Date } {
    const safeReturnDays = Math.max(0, Number.isFinite(returnPolicyDays) ? returnPolicyDays : 7);
    const returnMs = safeReturnDays * 24 * 60 * 60 * 1000;
    const returnCutoff = new Date(now.getTime() - returnMs);

    if (period === 'week') {
        const weekAgoCutoff = new Date(returnCutoff.getTime() - 7 * 24 * 60 * 60 * 1000);
        return { returnCutoff, deliveredFrom: weekAgoCutoff };
    }

    if (period === 'month') {
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
        const deliveredFrom = new Date(startOfMonth.getTime() - returnMs);
        return { returnCutoff, deliveredFrom };
    }

    return { returnCutoff };
}

export function isOrderWithinContestWindow(
    orderCreatedAt: Date | string | undefined,
    contestStart: Date | string | undefined,
    contestEnd: Date | string | undefined
): boolean {
    if (!contestStart || !contestEnd || !orderCreatedAt) return true;
    const orderTime = new Date(orderCreatedAt).getTime();
    const startTime = new Date(contestStart).getTime();
    const endTime = new Date(contestEnd).getTime();
    if ([orderTime, startTime, endTime].some((t) => Number.isNaN(t))) return true;
    return orderTime >= startTime && orderTime <= endTime;
}
