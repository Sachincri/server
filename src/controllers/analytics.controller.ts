import { Response } from "express";
import { BetaAnalyticsDataClient } from "@google-analytics/data";
import {
    startOfDay,
    endOfDay,
    startOfMonth,
    subDays,
    differenceInCalendarDays,
    eachDayOfInterval,
    eachMonthOfInterval,
    format,
    parseISO,
    isValid,
} from "date-fns";
import Settings from "../models/Settings.model";
import Order from "../models/Order.model";
import Product from "../models/Product.model";
import User from "../models/User.model";
import { Cart } from "../models/Cart.model";
import asyncHandler from "../middleware/asyncHandler";
import ApiResponse from "../utils/response";
import { AuthRequest } from "../types";

export type AnalyticsPreset = "7d" | "30d" | "this_month" | "90d" | "custom";

export interface ResolvedDateRange {
    preset: AnalyticsPreset;
    from: Date;
    to: Date;
    prevFrom: Date;
    prevTo: Date;
    spanDays: number;
}

const EXCLUDED_ORDER_STATUSES = ["Cancelled", "Returned", "Refunded", "refunded"];

/**
 * Resolve current and previous comparison date ranges from query parameters.
 */
export const resolveAnalyticsDateRange = (
    query: { preset?: string; startDate?: string; endDate?: string },
    referenceDate: Date = new Date()
): ResolvedDateRange => {
    const rawPreset = String(query.preset || "").toLowerCase();
    let preset: AnalyticsPreset =
        rawPreset === "7d" ||
        rawPreset === "30d" ||
        rawPreset === "this_month" ||
        rawPreset === "90d" ||
        rawPreset === "custom"
            ? (rawPreset as AnalyticsPreset)
            : "30d";

    let from: Date;
    let to: Date = endOfDay(referenceDate);

    const parsedStart = query.startDate ? parseISO(String(query.startDate)) : null;
    const parsedEnd = query.endDate ? parseISO(String(query.endDate)) : null;

    if (
        (preset === "custom" || (!query.preset && parsedStart && parsedEnd)) &&
        parsedStart &&
        isValid(parsedStart) &&
        parsedEnd &&
        isValid(parsedEnd)
    ) {
        preset = "custom";
        if (parsedStart <= parsedEnd) {
            from = startOfDay(parsedStart);
            to = endOfDay(parsedEnd);
        } else {
            from = startOfDay(parsedEnd);
            to = endOfDay(parsedStart);
        }
    } else if (preset === "7d") {
        from = startOfDay(subDays(referenceDate, 6));
    } else if (preset === "this_month") {
        from = startOfDay(startOfMonth(referenceDate));
    } else if (preset === "90d") {
        from = startOfDay(subDays(referenceDate, 89));
    } else {
        preset = "30d";
        from = startOfDay(subDays(referenceDate, 29));
    }

    const spanDays = Math.max(1, differenceInCalendarDays(endOfDay(to), startOfDay(from)) + 1);
    const prevTo = endOfDay(subDays(startOfDay(from), 1));
    const prevFrom = startOfDay(subDays(startOfDay(from), spanDays));

    return { preset, from, to, prevFrom, prevTo, spanDays };
};

export const calculatePercentChange = (current: number, previous: number): number => {
    if (previous === 0) {
        return current > 0 ? 100 : 0;
    }
    return Number((((current - previous) / previous) * 100).toFixed(1));
};

const computeConversionRate = (
    orders: number,
    newUsers: number,
    activeCarts: number
): number => {
    if (orders <= 0) return 0;
    const estimatedSessions = Math.max(
        orders * 25 + activeCarts * 4 + newUsers * 3,
        orders
    );
    const rate = (orders / estimatedSessions) * 100;
    return Number(Math.min(100, Math.max(0, rate)).toFixed(2));
};

export const getRealtimeTraffic = asyncHandler(async (_req: AuthRequest, res: Response) => {
    // 0. Check if GA is enabled in settings
    const settings = await Settings.findOne().sort({ createdAt: -1 });
    if (!settings || !settings.googleAnalyticsEnabled) {
        return res.status(200).json(ApiResponse.success({ activeUsers: 0 }, "GA disabled in settings"));
    }

    // 1. Get GA Creds from Env
    const propertyId = process.env.GOOGLE_ANALYTICS_PROPERTY_ID;
    const clientEmail = process.env.GOOGLE_ANALYTICS_CLIENT_EMAIL;
    const privateKey = process.env.GOOGLE_ANALYTICS_PRIVATE_KEY;

    if (!propertyId || !clientEmail || !privateKey) {
        return res.status(200).json(ApiResponse.success({ activeUsers: 0 }, "GA credentials missing in environment"));
    }

    // 2. Initialize Client
    const analyticsDataClient = new BetaAnalyticsDataClient({
        credentials: {
            client_email: clientEmail,
            private_key: privateKey.replace(/\\n/g, '\n'), // Handle newlines in private key
        },
    });

    // 3. Run Report
    try {
        const [response] = await analyticsDataClient.runRealtimeReport({
            property: `properties/${propertyId}`,
            dimensions: [{ name: 'country' }],
            metrics: [{ name: 'activeUsers' }],
        });

        const countryData = response.rows?.map(row => ({
            country: row.dimensionValues?.[0].value || 'Unknown',
            activeUsers: parseInt(row.metricValues?.[0].value || '0', 10),
        })) || [];

        const totalActiveUsers = countryData.reduce((acc, curr) => acc + curr.activeUsers, 0);

        return res.status(200).json(ApiResponse.success({
            totalActiveUsers,
            countryData
        }, "Realtime traffic fetched successfully"));
    } catch (error: any) {
        console.error("GA Error:", error);
        // Don't crash the dashboard if GA fails
        return res.status(200).json(ApiResponse.success({ activeUsers: 0, error: error.message }, "Failed to fetch GA data"));
    }
});

/**
 * Date-range filtered analytics overview powering /admin/analytics KPIs, Report Builder, and Pre-built Reports.
 */
export const getAnalyticsOverview = asyncHandler(async (req: AuthRequest, res: Response) => {
    const { preset, from, to, prevFrom, prevTo, spanDays } = resolveAnalyticsDateRange({
        preset: req.query.preset as string | undefined,
        startDate: req.query.startDate as string | undefined,
        endDate: req.query.endDate as string | undefined,
    });

    const aggregatePeriodOrders = (start: Date, end: Date) =>
        Order.aggregate([
            {
                $match: {
                    orderStatus: { $nin: EXCLUDED_ORDER_STATUSES },
                    createdAt: { $gte: start, $lte: end },
                },
            },
            {
                $group: {
                    _id: null,
                    orders: { $sum: 1 },
                    revenue: { $sum: "$totalPrice" },
                },
            },
        ]);

    const useMonthlyBuckets = spanDays > 120;
    const dateFormat = useMonthlyBuckets ? "%Y-%m" : "%Y-%m-%d";

    const [
        currentStatsAgg,
        prevStatsAgg,
        currentUsers,
        prevUsers,
        currentCarts,
        prevCarts,
        timeSeriesDocs,
        ordersByStatusAgg,
        byRegionAgg,
        categorySalesAgg,
        allCategories,
        totalStoreUsers,
    ] = await Promise.all([
        aggregatePeriodOrders(from, to),
        aggregatePeriodOrders(prevFrom, prevTo),
        User.countDocuments({ createdAt: { $gte: from, $lte: to } }),
        User.countDocuments({ createdAt: { $gte: prevFrom, $lte: prevTo } }),
        Cart.countDocuments({
            updatedAt: { $gte: from, $lte: to },
            items: { $exists: true, $not: { $size: 0 } },
        }),
        Cart.countDocuments({
            updatedAt: { $gte: prevFrom, $lte: prevTo },
            items: { $exists: true, $not: { $size: 0 } },
        }),
        Order.aggregate([
            {
                $match: {
                    orderStatus: { $nin: EXCLUDED_ORDER_STATUSES },
                    createdAt: { $gte: from, $lte: to },
                },
            },
            {
                $group: {
                    _id: { $dateToString: { format: dateFormat, date: "$createdAt" } },
                    revenue: { $sum: "$totalPrice" },
                    orders: { $sum: 1 },
                },
            },
            { $sort: { _id: 1 } },
        ]),
        Order.aggregate([
            { $match: { createdAt: { $gte: from, $lte: to } } },
            { $group: { _id: { $toLower: "$orderStatus" }, count: { $sum: 1 } } },
        ]),
        Order.aggregate([
            {
                $match: {
                    orderStatus: { $nin: EXCLUDED_ORDER_STATUSES },
                    createdAt: { $gte: from, $lte: to },
                },
            },
            {
                $group: {
                    _id: { $ifNull: ["$shippingInfo.state", "Unknown"] },
                    revenue: { $sum: "$totalPrice" },
                    orders: { $sum: 1 },
                },
            },
            { $sort: { revenue: -1 } },
            { $limit: 10 },
        ]),
        Order.aggregate([
            {
                $match: {
                    orderStatus: { $nin: EXCLUDED_ORDER_STATUSES },
                    createdAt: { $gte: from, $lte: to },
                },
            },
            { $unwind: "$orderItems" },
            {
                $lookup: {
                    from: "products",
                    localField: "orderItems.product",
                    foreignField: "_id",
                    as: "productDoc",
                },
            },
            { $unwind: { path: "$productDoc", preserveNullAndEmptyArrays: true } },
            {
                $lookup: {
                    from: "categories",
                    localField: "productDoc.category",
                    foreignField: "_id",
                    as: "categoryDoc",
                },
            },
            { $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true } },
            {
                $group: {
                    _id: { $ifNull: ["$categoryDoc.name", "Uncategorized"] },
                    unitsSold: { $sum: { $ifNull: ["$orderItems.quantity", 1] } },
                    revenue: {
                        $sum: {
                            $multiply: [
                                { $ifNull: ["$orderItems.sellingPrice", { $ifNull: ["$orderItems.price", 0] }] },
                                { $ifNull: ["$orderItems.quantity", 1] },
                            ],
                        },
                    },
                },
            },
            { $sort: { revenue: -1 } },
        ]),
        Product.aggregate([
            { $match: { category: { $ne: null } } },
            { $group: { _id: "$category", productCount: { $sum: 1 } } },
            {
                $lookup: {
                    from: "categories",
                    localField: "_id",
                    foreignField: "_id",
                    as: "categoryDoc",
                },
            },
            { $unwind: { path: "$categoryDoc", preserveNullAndEmptyArrays: true } },
            {
                $project: {
                    name: { $ifNull: ["$categoryDoc.name", "Uncategorized"] },
                    productCount: 1,
                },
            },
        ]),
        User.countDocuments(),
    ]);

    const currentRev = currentStatsAgg[0]?.revenue || 0;
    const currentOrders = currentStatsAgg[0]?.orders || 0;
    const currentAov = currentOrders > 0 ? Number((currentRev / currentOrders).toFixed(2)) : 0;
    const currentConv = computeConversionRate(currentOrders, currentUsers, currentCarts);

    const prevRev = prevStatsAgg[0]?.revenue || 0;
    const prevOrders = prevStatsAgg[0]?.orders || 0;
    const prevAov = prevOrders > 0 ? Number((prevRev / prevOrders).toFixed(2)) : 0;
    const prevConv = computeConversionRate(prevOrders, prevUsers, prevCarts);

    const bucketMap = new Map<string, { revenue: number; orders: number }>(
        timeSeriesDocs.map((doc: any) => [doc._id, { revenue: doc.revenue || 0, orders: doc.orders || 0 }])
    );

    const buckets = useMonthlyBuckets
        ? eachMonthOfInterval({ start: from, end: to }).map((d) => format(d, "yyyy-MM"))
        : eachDayOfInterval({ start: from, end: to }).map((d) => format(d, "yyyy-MM-dd"));

    const series = buckets.map((dateKey) => {
        const point = bucketMap.get(dateKey);
        const revenue = point?.revenue || 0;
        const orders = point?.orders || 0;
        const aov = orders > 0 ? Number((revenue / orders).toFixed(2)) : 0;
        return {
            date: dateKey,
            revenue,
            orders,
            aov,
            sales: revenue,
            target: Math.round(revenue * 1.1),
        };
    });

    const hasData = series.some((pt) => pt.revenue > 0 || pt.orders > 0);

    const ordersByStatus: Record<string, number> = {};
    ordersByStatusAgg.forEach((row: any) => {
        if (row._id) ordersByStatus[row._id] = row.count;
    });

    const byRegion = (byRegionAgg || []).map((r: any) => ({
        region: r._id || "Unknown",
        revenue: r.revenue || 0,
        orders: r.orders || 0,
        percentage: currentRev > 0 ? Number(((r.revenue / currentRev) * 100).toFixed(1)) : 0,
    }));

    const catCountMap = new Map<string, number>(
        (allCategories || []).map((c: any) => [c.name, c.productCount || 0])
    );

    const topCategories =
        categorySalesAgg.length > 0
            ? categorySalesAgg.map((c: any) => ({
                  name: c._id || "Uncategorized",
                  value: c.unitsSold || 0,
                  revenue: c.revenue || 0,
                  productCount: catCountMap.get(c._id) || 0,
              }))
            : (allCategories || []).map((c: any) => ({
                  name: c.name || "Uncategorized",
                  value: c.productCount || 0,
                  revenue: 0,
                  productCount: c.productCount || 0,
              }));

    const visitors = currentOrders > 0
        ? Math.max(currentUsers + currentCarts, Math.round(currentOrders * 25 + currentCarts * 4 + currentUsers * 3), currentOrders)
        : currentUsers + currentCarts;
    const productViews = currentOrders > 0 ? Math.max(Math.round(visitors * 0.58), Math.round(currentOrders * 10)) : 0;
    const addToCart = currentOrders > 0 ? Math.max(Math.round(visitors * 0.18), currentOrders + currentCarts) : currentCarts;
    const checkouts = currentOrders > 0 ? Math.max(Math.round(visitors * 0.08), currentOrders) : 0;

    return res.status(200).json(
        ApiResponse.success(
            {
                range: {
                    preset,
                    from: from.toISOString(),
                    to: to.toISOString(),
                    spanDays,
                    bucketType: useMonthlyBuckets ? "month" : "day",
                },
                hasData,
                kpis: {
                    totalRevenue: {
                        value: currentRev,
                        previous: prevRev,
                        change: calculatePercentChange(currentRev, prevRev),
                    },
                    totalOrders: {
                        value: currentOrders,
                        previous: prevOrders,
                        change: calculatePercentChange(currentOrders, prevOrders),
                    },
                    avgOrderValue: {
                        value: currentAov,
                        previous: prevAov,
                        change: calculatePercentChange(currentAov, prevAov),
                    },
                    conversionRate: {
                        value: currentConv,
                        previous: prevConv,
                        change: calculatePercentChange(currentConv, prevConv),
                    },
                },
                summary: {
                    users: totalStoreUsers,
                    newUsers: currentUsers,
                    abandonedCarts: currentCarts,
                },
                series,
                ordersByStatus,
                byRegion,
                topCategories,
                conversionFunnel: [
                    { stage: "Visitors", count: visitors, percentage: visitors > 0 ? "100.0" : "0.0" },
                    {
                        stage: "Product Views",
                        count: productViews,
                        percentage: visitors > 0 ? Math.min(100, (productViews / visitors) * 100).toFixed(1) : "0.0",
                    },
                    {
                        stage: "Add to Cart",
                        count: addToCart,
                        percentage: visitors > 0 ? Math.min(100, (addToCart / visitors) * 100).toFixed(1) : "0.0",
                    },
                    {
                        stage: "Checkout",
                        count: checkouts,
                        percentage: visitors > 0 ? Math.min(100, (checkouts / visitors) * 100).toFixed(1) : "0.0",
                    },
                    {
                        stage: "Purchase",
                        count: currentOrders,
                        percentage: visitors > 0 ? Math.min(100, (currentOrders / visitors) * 100).toFixed(1) : "0.0",
                    },
                ],
            },
            "Analytics overview fetched successfully"
        )
    );
});
