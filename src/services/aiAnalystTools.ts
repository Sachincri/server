import mongoose from "mongoose";
import Order from "../models/Order.model";
import Product from "../models/Product.model";
import User from "../models/User.model";
import { Category } from "../models/Category.model";
import { Brand } from "../models/Brand.model";
import { SEMANTIC_BUSINESS_RULES } from "../config/semanticLayer";
import { validateAndSanitizePipeline } from "../utils/mongoPipelineGuard";

/**
 * Gemini Tool / Function Declarations
 */
export const analyticsToolDeclarations = [
  {
    name: "getRevenueAnalytics",
    description: "Returns Gross Revenue, Net Revenue, AOV (Average Order Value), Total Valid Orders, Discount total, and % growth delta compared to the previous equivalent period. Use for revenue, sales, profit, earnings, and financial growth queries.",
    parameters: {
      type: "OBJECT",
      properties: {
        startDate: {
          type: "STRING",
          description: "Start date in ISO format (e.g. '2026-10-01T00:00:00Z'). Defaults to 30 days ago."
        },
        endDate: {
          type: "STRING",
          description: "End date in ISO format. Defaults to now."
        },
        compareWithPreviousPeriod: {
          type: "BOOLEAN",
          description: "Whether to compare metrics with the previous equivalent timeframe to calculate growth percentage."
        }
      }
    }
  },
  {
    name: "getOrderTrends",
    description: "Returns time-series order volume, revenue, and status breakdown (Delivered, Processing/Pending, Shipped, Cancelled, Returned/RTO) grouped by day, week, or hour.",
    parameters: {
      type: "OBJECT",
      properties: {
        startDate: {
          type: "STRING",
          description: "Start date in ISO format."
        },
        endDate: {
          type: "STRING",
          description: "End date in ISO format."
        },
        groupBy: {
          type: "STRING",
          enum: ["hour", "day", "week"],
          description: "Granularity of grouping. Defaults to 'day'."
        }
      }
    }
  },
  {
    name: "getTopProducts",
    description: "Returns best-selling or worst-performing products, current stock levels, revenue contribution, 14-day sales velocity, and predicted days until stockout.",
    parameters: {
      type: "OBJECT",
      properties: {
        limit: {
          type: "NUMBER",
          description: "Number of products to return (default 10, max 50)."
        },
        sortBy: {
          type: "STRING",
          enum: ["revenue", "unitsSold", "stockoutRisk", "lowestStock"],
          description: "Sorting criteria. 'stockoutRisk' sorts by lowest days until stockout."
        },
        category: {
          type: "STRING",
          description: "Optional category ID or name filter."
        }
      }
    }
  },
  {
    name: "getCustomerVIPSegments",
    description: "Performs RFM-style customer segmentation returning counts, revenue contribution, and top records for VIP Repeat Buyers (>=3 orders), At-Risk Customers (no orders in X days), and One-Time Buyers.",
    parameters: {
      type: "OBJECT",
      properties: {
        daysThreshold: {
          type: "NUMBER",
          description: "Number of days of inactivity to qualify as At-Risk (default 30)."
        }
      }
    }
  },
  {
    name: "getRegionalSalesData",
    description: "Groups orders and revenue by State and City, highlighting top revenue territories and regions with the highest cancellation/RTO rates.",
    parameters: {
      type: "OBJECT",
      properties: {
        startDate: {
          type: "STRING",
          description: "Start date in ISO format."
        },
        endDate: {
          type: "STRING",
          description: "End date in ISO format."
        }
      }
    }
  },
  {
    name: "runCustomAggregation",
    description: "Fallback custom MongoDB aggregation query tool for ad-hoc or cross-collection questions not covered by the standard 5 tools. Strict security AST guardrails apply (read-only, max 100 rows, max 5s timeout).",
    parameters: {
      type: "OBJECT",
      properties: {
        collectionName: {
          type: "STRING",
          enum: ["orders", "products", "users", "categories", "brands"],
          description: "The target MongoDB collection name."
        },
        pipelineJSON: {
          type: "STRING",
          description: "The JSON-stringified array of aggregation stages. E.g. '[{\"$match\": {\"orderStatus\": \"Delivered\"}}, {\"$group\": {\"_id\": \"$paymentInfo.method\", \"total\": {\"$sum\": \"$totalPrice\"}}}]'"
        },
        explanation: {
          type: "STRING",
          description: "A brief reason why this custom query is needed."
        }
      },
      required: ["collectionName", "pipelineJSON"]
    }
  }
];

/**
 * Parses and validates ISO dates or provides sensible defaults.
 */
function parseDateRange(startStr?: string, endStr?: string, defaultDays: number = 30) {
  const end = endStr ? new Date(endStr) : new Date();
  const start = startStr
    ? new Date(startStr)
    : new Date(end.getTime() - defaultDays * 24 * 60 * 60 * 1000);
  return { start, end };
}

/**
 * Tool 1: Revenue Analytics with Comparison
 */
async function getRevenueAnalytics(args: {
  startDate?: string;
  endDate?: string;
  compareWithPreviousPeriod?: boolean;
}) {
  const { start, end } = parseDateRange(args.startDate, args.endDate, 30);
  const compare = args.compareWithPreviousPeriod ?? true;

  // Primary Period Aggregation
  const currentPipeline: any[] = [
    {
      $match: {
        createdAt: { $gte: start, $lte: end }
      }
    },
    {
      $facet: {
        gross: [
          {
            $group: {
              _id: null,
              grossRevenue: { $sum: "$totalPrice" },
              grossOrdersCount: { $sum: 1 },
              totalDiscountAmount: {
                $sum: {
                  $reduce: {
                    input: "$orderItems",
                    initialValue: 0,
                    in: {
                      $add: [
                        "$$value",
                        {
                          $multiply: [
                            { $max: [0, { $subtract: ["$$this.actualPrice", "$$this.sellingPrice"] }] },
                            "$$this.quantity"
                          ]
                        }
                      ]
                    }
                  }
                }
              }
            }
          }
        ],
        net: [
          {
            $match: SEMANTIC_BUSINESS_RULES.NET_REVENUE_CRITERIA
          },
          {
            $group: {
              _id: null,
              netRevenue: { $sum: "$totalPrice" },
              validOrdersCount: { $sum: 1 },
              itemsCount: { $sum: { $size: "$orderItems" } }
            }
          }
        ]
      }
    }
  ];

  const [currentResult] = await Order.aggregate(currentPipeline);
  const gross = currentResult?.gross?.[0] || { grossRevenue: 0, grossOrdersCount: 0, totalDiscountAmount: 0 };
  const net = currentResult?.net?.[0] || { netRevenue: 0, validOrdersCount: 0, itemsCount: 0 };
  const aov = SEMANTIC_BUSINESS_RULES.calculateAOV(net.netRevenue, net.validOrdersCount);

  let comparison: any = null;
  if (compare) {
    const durationMs = end.getTime() - start.getTime();
    const prevStart = new Date(start.getTime() - durationMs);
    const prevEnd = new Date(start.getTime());

    const prevPipeline: any[] = [
      {
        $match: {
          createdAt: { $gte: prevStart, $lte: prevEnd },
          ...SEMANTIC_BUSINESS_RULES.NET_REVENUE_CRITERIA
        }
      },
      {
        $group: {
          _id: null,
          prevNetRevenue: { $sum: "$totalPrice" },
          prevValidOrders: { $sum: 1 }
        }
      }
    ];

    const [prevResult] = await Order.aggregate(prevPipeline);
    const prevNet = prevResult?.prevNetRevenue || 0;
    const prevOrders = prevResult?.prevValidOrders || 0;
    const prevAov = SEMANTIC_BUSINESS_RULES.calculateAOV(prevNet, prevOrders);

    const revenueGrowth = prevNet > 0 ? ((net.netRevenue - prevNet) / prevNet) * 100 : 0;
    const ordersGrowth = prevOrders > 0 ? ((net.validOrdersCount - prevOrders) / prevOrders) * 100 : 0;
    const aovGrowth = prevAov > 0 ? ((aov - prevAov) / prevAov) * 100 : 0;

    comparison = {
      previousPeriod: { start: prevStart.toISOString(), end: prevEnd.toISOString() },
      prevNetRevenue: prevNet,
      prevValidOrders: prevOrders,
      prevAov,
      growthPercent: {
        revenue: Math.round(revenueGrowth * 10) / 10,
        orders: Math.round(ordersGrowth * 10) / 10,
        aov: Math.round(aovGrowth * 10) / 10
      }
    };
  }

  return {
    period: { start: start.toISOString(), end: end.toISOString() },
    grossRevenue: gross.grossRevenue,
    grossOrdersCount: gross.grossOrdersCount,
    netRevenue: net.netRevenue,
    validOrdersCount: net.validOrdersCount,
    averageOrderValue: aov,
    totalDiscounts: gross.totalDiscountAmount,
    comparison
  };
}

/**
 * Tool 2: Order Trends Time-Series
 */
async function getOrderTrends(args: {
  startDate?: string;
  endDate?: string;
  groupBy?: "hour" | "day" | "week";
}) {
  const { start, end } = parseDateRange(args.startDate, args.endDate, 14);
  const groupBy = args.groupBy || "day";

  let format = "%Y-%m-%d";
  if (groupBy === "hour") format = "%Y-%m-%d %H:00";
  if (groupBy === "week") format = "%Y-W%V";

  const pipeline: any[] = [
    {
      $match: {
        createdAt: { $gte: start, $lte: end }
      }
    },
    {
      $group: {
        _id: { $dateToString: { format, date: "$createdAt", timezone: "+05:30" } },
        totalOrders: { $sum: 1 },
        deliveredOrders: {
          $sum: { $cond: [{ $eq: ["$orderStatus", "Delivered"] }, 1, 0] }
        },
        processingOrders: {
          $sum: { $cond: [{ $in: ["$orderStatus", ["Ordered", "Processing"]] }, 1, 0] }
        },
        shippedOrders: {
          $sum: { $cond: [{ $eq: ["$orderStatus", "Shipped"] }, 1, 0] }
        },
        cancelledOrders: {
          $sum: { $cond: [{ $eq: ["$orderStatus", "Cancelled"] }, 1, 0] }
        },
        returnedOrders: {
          $sum: { $cond: [{ $in: ["$orderStatus", ["Returned", "RTO"]] }, 1, 0] }
        },
        netRevenue: {
          $sum: {
            $cond: [
              { $nin: ["$orderStatus", ["Cancelled", "Returned", "RTO"]] },
              "$totalPrice",
              0
            ]
          }
        }
      }
    },
    { $sort: { _id: 1 } },
    {
      $project: {
        date: "$_id",
        totalOrders: 1,
        delivered: "$deliveredOrders",
        processing: "$processingOrders",
        shipped: "$shippedOrders",
        cancelled: "$cancelledOrders",
        returned: "$returnedOrders",
        netRevenue: 1,
        _id: 0
      }
    }
  ];

  const trends = await Order.aggregate(pipeline);
  return {
    groupBy,
    period: { start: start.toISOString(), end: end.toISOString() },
    dataPoints: trends
  };
}

/**
 * Tool 3: Top Products & Stockout Prediction
 */
async function getTopProducts(args: {
  limit?: number;
  sortBy?: "revenue" | "unitsSold" | "stockoutRisk" | "lowestStock";
  category?: string;
}) {
  const limit = Math.min(Math.max(1, args.limit || 10), 50);
  const sortBy = args.sortBy || "revenue";

  // Calculate units sold in the last 7 days for Instagram fast-cycle velocity
  const windowDays = SEMANTIC_BUSINESS_RULES.VELOCITY_WINDOW_DAYS || 7;
  const velocityCutoff = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

  const velocityPipeline = [
    {
      $match: {
        createdAt: { $gte: velocityCutoff },
        orderStatus: { $nin: ["Cancelled", "Returned", "RTO"] }
      }
    },
    { $unwind: "$orderItems" },
    {
      $group: {
        _id: "$orderItems.product",
        unitsSoldPeriod: { $sum: "$orderItems.quantity" },
        revenuePeriod: {
          $sum: { $multiply: ["$orderItems.sellingPrice", "$orderItems.quantity"] }
        }
      }
    }
  ];

  const velocityData = await Order.aggregate(velocityPipeline);
  const velocityMap = new Map<string, { unitsSoldPeriod: number; revenuePeriod: number }>();
  velocityData.forEach((v: any) => {
    if (v._id) velocityMap.set(String(v._id), v);
  });

  // Query products
  const productFilter: any = {};
  if (args.category) {
    if (mongoose.Types.ObjectId.isValid(args.category)) {
      productFilter.category = new mongoose.Types.ObjectId(args.category);
    } else {
      const cat = await Category.findOne({ name: new RegExp(args.category, "i") });
      if (cat) productFilter.category = cat._id;
    }
  }

  const products = await Product.find(productFilter)
    .populate("category", "name")
    .populate("brand", "name")
    .lean();

  const enriched = products.map((p: any) => {
    const v = velocityMap.get(String(p._id)) || { unitsSoldPeriod: 0, revenuePeriod: 0 };
    const dailyVelocity = v.unitsSoldPeriod / windowDays;
    const daysUntilStockout = SEMANTIC_BUSINESS_RULES.calculateDaysUntilStockout(
      p.stock,
      v.unitsSoldPeriod
    );

    return {
      id: p._id,
      name: p.name,
      category: p.category?.name || "Uncategorized",
      brand: p.brand?.name || "Generic",
      sellingPrice: p.sellingPrice,
      currentStock: p.stock,
      unitsSold7Days: v.unitsSoldPeriod,
      dailyVelocity: Math.round(dailyVelocity * 100) / 100,
      revenue7Days: v.revenuePeriod,
      daysUntilStockout,
      isCriticallyLow: daysUntilStockout <= 5 && p.stock > 0,
      isStockedOut: p.stock === 0
    };
  });

  // Sort based on requested criteria
  enriched.sort((a, b) => {
    if (sortBy === "revenue") return b.revenue7Days - a.revenue7Days;
    if (sortBy === "unitsSold") return b.unitsSold7Days - a.unitsSold7Days;
    if (sortBy === "stockoutRisk") return a.daysUntilStockout - b.daysUntilStockout;
    if (sortBy === "lowestStock") return a.currentStock - b.currentStock;
    return b.revenue7Days - a.revenue7Days;
  });

  return {
    totalEvaluated: enriched.length,
    returnedCount: Math.min(limit, enriched.length),
    products: enriched.slice(0, limit)
  };
}

/**
 * Tool 4: Customer VIP & RFM Segments
 */
async function getCustomerVIPSegments(args: { daysThreshold?: number }) {
  const daysThreshold = args.daysThreshold || 30;
  const now = new Date();
  const atRiskCutoff = new Date(now.getTime() - daysThreshold * 24 * 60 * 60 * 1000);

  const customerAgg = await Order.aggregate([
    {
      $match: {
        user: { $exists: true, $ne: null },
        ...SEMANTIC_BUSINESS_RULES.NET_REVENUE_CRITERIA
      }
    },
    {
      $group: {
        _id: "$user",
        totalOrders: { $sum: 1 },
        totalSpend: { $sum: "$totalPrice" },
        firstOrderDate: { $min: "$createdAt" },
        lastOrderDate: { $max: "$createdAt" }
      }
    },
    {
      $lookup: {
        from: "users",
        localField: "_id",
        foreignField: "_id",
        as: "userData"
      }
    },
    { $unwind: { path: "$userData", preserveNullAndEmptyArrays: true } }
  ]);

  const vipRepeatBuyers: any[] = [];
  const atRiskCustomers: any[] = [];
  const oneTimeBuyers: any[] = [];

  let totalCustomerRevenue = 0;

  for (const c of customerAgg) {
    const formatted = {
      userId: c._id,
      name: c.userData?.name || "Customer",
      email: c.userData?.email || "Unknown",
      totalOrders: c.totalOrders,
      totalSpend: c.totalSpend,
      lastOrderDate: c.lastOrderDate,
      daysSinceLastOrder: Math.round((now.getTime() - new Date(c.lastOrderDate).getTime()) / (24 * 60 * 60 * 1000))
    };

    totalCustomerRevenue += c.totalSpend;

    if (c.totalOrders >= 3 || c.totalSpend >= 10000) {
      vipRepeatBuyers.push(formatted);
    } else if (c.totalOrders === 1) {
      oneTimeBuyers.push(formatted);
    }

    if (new Date(c.lastOrderDate) < atRiskCutoff && c.totalOrders >= 2) {
      atRiskCustomers.push(formatted);
    }
  }

  // Sort groups
  vipRepeatBuyers.sort((a, b) => b.totalSpend - a.totalSpend);
  atRiskCustomers.sort((a, b) => b.totalSpend - a.totalSpend);
  oneTimeBuyers.sort((a, b) => b.totalSpend - a.totalSpend);

  return {
    summary: {
      totalAnalyzedCustomers: customerAgg.length,
      totalRevenue: totalCustomerRevenue,
      vipRepeatBuyersCount: vipRepeatBuyers.length,
      atRiskCustomersCount: atRiskCustomers.length,
      oneTimeBuyersCount: oneTimeBuyers.length,
      atRiskInactivityDaysThreshold: daysThreshold
    },
    topVIPRepeatBuyers: vipRepeatBuyers.slice(0, 5),
    topAtRiskCustomers: atRiskCustomers.slice(0, 5),
    topOneTimeBuyers: oneTimeBuyers.slice(0, 5)
  };
}

/**
 * Tool 5: Regional Sales & High Cancellation/RTO Territories
 */
async function getRegionalSalesData(args: { startDate?: string; endDate?: string }) {
  const { start, end } = parseDateRange(args.startDate, args.endDate, 60);

  const pipeline: any[] = [
    {
      $match: {
        createdAt: { $gte: start, $lte: end },
        "shippingInfo.state": { $exists: true, $ne: "" }
      }
    },
    {
      $group: {
        _id: { $toUpper: "$shippingInfo.state" },
        totalOrders: { $sum: 1 },
        validOrders: {
          $sum: {
            $cond: [{ $nin: ["$orderStatus", ["Cancelled", "Returned", "RTO"]] }, 1, 0]
          }
        },
        cancelledOrders: {
          $sum: {
            $cond: [{ $in: ["$orderStatus", ["Cancelled", "Returned", "RTO"]] }, 1, 0]
          }
        },
        netRevenue: {
          $sum: {
            $cond: [
              { $nin: ["$orderStatus", ["Cancelled", "Returned", "RTO"]] },
              "$totalPrice",
              0
            ]
          }
        }
      }
    },
    {
      $project: {
        state: "$_id",
        totalOrders: 1,
        validOrders: 1,
        cancelledOrders: 1,
        netRevenue: 1,
        cancellationRate: {
          $round: [
            {
              $multiply: [
                { $divide: ["$cancelledOrders", { $max: [1, "$totalOrders"] }] },
                100
              ]
            },
            1
          ]
        },
        _id: 0
      }
    },
    { $sort: { netRevenue: -1 } },
    { $limit: 15 }
  ];

  const regions = await Order.aggregate(pipeline);
  return {
    period: { start: start.toISOString(), end: end.toISOString() },
    regions
  };
}

/**
 * Tool 6: Dynamic Custom Aggregation Fallback with AST Guardrail
 */
async function runCustomAggregation(args: {
  collectionName: string;
  pipelineJSON: string | any[];
  explanation?: string;
}) {
  const { collectionName, pipelineJSON } = args;

  let rawPipeline: any[];
  if (typeof pipelineJSON === "string") {
    try {
      rawPipeline = JSON.parse(pipelineJSON);
    } catch (e: any) {
      throw new Error(`Invalid JSON syntax in pipelineJSON: ${e.message}`);
    }
  } else {
    rawPipeline = pipelineJSON;
  }

  // Model resolver map
  const modelMap: Record<string, mongoose.Model<any>> = {
    orders: Order,
    products: Product,
    users: User,
    categories: Category,
    brands: Brand
  };

  const Model = modelMap[collectionName.toLowerCase().trim()];
  if (!Model) {
    throw new Error(
      `Unsupported collection '${collectionName}'. Available collections: ${Object.keys(modelMap).join(", ")}`
    );
  }

  // Apply strict AST security checks & date/objectId type casting
  const safePipeline = validateAndSanitizePipeline(rawPipeline);

  // Execute with strict 5000ms timeout
  const results = await Model.aggregate(safePipeline).option({ maxTimeMS: 5000 });

  return {
    collection: collectionName,
    executedStagesCount: safePipeline.length,
    rowsReturned: results.length,
    data: results
  };
}

/**
 * Master Tool Dispatcher
 */
export async function executeAnalyticsTool(
  toolName: string,
  args: any,
  _context?: { adminUserId?: string }
): Promise<any> {
  switch (toolName) {
    case "getRevenueAnalytics":
      return await getRevenueAnalytics(args);

    case "getOrderTrends":
      return await getOrderTrends(args);

    case "getTopProducts":
      return await getTopProducts(args);

    case "getCustomerVIPSegments":
      return await getCustomerVIPSegments(args);

    case "getRegionalSalesData":
      return await getRegionalSalesData(args);

    case "runCustomAggregation":
      return await runCustomAggregation(args);

    default:
      throw new Error(`Unknown analytics tool '${toolName}'.`);
  }
}
