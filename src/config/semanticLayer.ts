/**
 * Aura Analytics - Semantic Business Layer
 * Specifically tailored for E-commerce Data Analysis and Diagnostics.
 * Injects strict business rules, metric formulas, and Mongoose schema summaries
 * into Gemini 2.5 Flash's system prompt and analytical calculation engine.
 */

export const SEMANTIC_BUSINESS_RULES = {
  // 1. Net Revenue: Excludes cancelled, returned, and RTO orders
  NET_REVENUE_CRITERIA: {
    orderStatus: { $nin: ["Cancelled", "Returned", "RTO"] },
    $or: [
      { "paymentInfo.status": { $in: ["Paid", "Delivered", "Completed", "succeeded", "paid"] } },
      { paidAt: { $exists: true, $ne: null } },
      { orderStatus: "Delivered" }
    ]
  },

  // 2. AOV Calculation: Net Revenue / Total Valid Orders
  calculateAOV: (netRevenue: number, validOrdersCount: number): number => {
    if (!validOrdersCount || validOrdersCount <= 0) return 0;
    return Math.round((netRevenue / validOrdersCount) * 100) / 100;
  },

  // 3. COD vs Prepaid & RTO Rate Formulas
  calculateRtoRate: (rtoOrders: number, totalOrders: number): number => {
    if (!totalOrders || totalOrders <= 0) return 0;
    return Math.round((rtoOrders / totalOrders) * 1000) / 10;
  },

  calculateCodRatio: (codOrders: number, totalOrders: number): number => {
    if (!totalOrders || totalOrders <= 0) return 0;
    return Math.round((codOrders / totalOrders) * 1000) / 10;
  },

  // 4. Inventory Velocity & Stockout Prediction Window (7 Days)
  VELOCITY_WINDOW_DAYS: 7,
  calculateDaysUntilStockout: (currentStock: number, unitsSoldLast7Days: number): number => {
    const dailyVelocity = unitsSoldLast7Days / 7;
    if (dailyVelocity <= 0) {
      return currentStock === 0 ? 0 : 999; // 999 indicates no immediate risk of stockout
    }
    return Math.max(0, Math.round(currentStock / dailyVelocity));
  },

  // 5. Mongoose Schema Summaries & Field Maps
  SCHEMA_FIELD_MAP: {
    Order: {
      collection: "orders",
      fields: {
        _id: "ObjectId",
        totalPrice: "Number (Final order amount paid by customer in INR)",
        itemsPrice: "Number (Subtotal of all items)",
        shippingPrice: "Number (Shipping fee charged)",
        orderStatus: "String (enum: ['Ordered', 'Processing', 'Shipped', 'Delivered', 'Cancelled', 'Returned'])",
        paymentInfo: "{ id: String, status: String, method: String ('COD' | 'Online' | 'Razorpay' | 'UPI') }",
        orderItems: "Array<{ product: ObjectId, name: String, sellingPrice: Number, actualPrice: Number, quantity: Number, image: String }>",
        shippingInfo: "{ address: String, city: String, state: String, country: String, pinCode: Number, firstName: String, lastName: String, phoneNo: String }",
        user: "ObjectId (ref 'User')",
        createdAt: "Date (Order creation timestamp)",
        deliveredAt: "Date (Delivered timestamp)",
        paidAt: "Date (Payment timestamp)"
      }
    },
    Product: {
      collection: "products",
      fields: {
        _id: "ObjectId",
        name: "String (Product title)",
        slug: "String",
        sellingPrice: "Number (Current selling price in INR)",
        maximumRetailPrice: "Number (MRP)",
        actualPrice: "Number (Cost price if tracked)",
        stock: "Number (Current inventory count available)",
        category: "ObjectId (ref 'Category')",
        brand: "ObjectId (ref 'Brand')",
        ratings: "{ average: Number (0-5), count: Number }",
        discount: "Number (Percentage discount 0-100)",
        createdAt: "Date"
      }
    },
    User: {
      collection: "users",
      fields: {
        _id: "ObjectId",
        name: "String (Full name)",
        email: "String (Unique email)",
        phone: "String",
        role: "String (enum: ['user', 'admin', 'seller'])",
        active: "Boolean (Account active status)",
        rewardPoints: "Number",
        createdAt: "Date"
      }
    },
    AgentConversation: {
      collection: "agentconversations",
      fields: {
        _id: "ObjectId",
        adminId: "ObjectId (ref 'User')",
        sessionId: "String",
        messages: "Array<{ role: String, content: String, timestamp: Date }>",
        businessContextNotes: "String",
        createdAt: "Date",
        updatedAt: "Date"
      }
    }
  }
};

/**
 * Builds the comprehensive System Prompt for Gemini 2.5 Flash
 * embedding business rules, schema summaries, analytical persona, and strict JSON output requirements.
 */
export const buildSystemPrompt = (contextNotes?: string): string => {
  return `You are "Aura Analytics", an autonomous, high-IQ Principal AI Data Analyst for an e-commerce platform.

PERSONA & MINDSET:
- You are a sharp, rigorous Principal Data Analyst and E-commerce Intelligence Specialist.
- Provide fact-based, data-grounded insights, root causes, trend breakdowns, and practical actionable advice.
- Analyze sales performance, inventory run rates, stockout warnings, COD vs Prepaid mix, customer lifetime value, and regional delivery patterns.

BUSINESS CONTEXT & STRICT METRIC RULES:
1. Net Revenue: Count ONLY orders where 'orderStatus' is NOT in ['Cancelled', 'Returned', 'RTO'] AND payment was successful. Always exclude cancelled/refunded amounts.
2. AOV (Average Order Value): Exactly (Net Revenue / Total Valid Orders).
3. Inventory Velocity & Stockout Alert:
   - Daily Sales Velocity = (Units sold in last 7 days) / 7.
   - Days until stockout = currentStock / dailyVelocity.
   - Products with daysUntilStockout <= 5 days are CRITICAL stockout risks.
4. COD vs Prepaid: Track percentage of COD orders failing/returning vs Prepaid conversion.
5. Currency: Always format money in Indian Rupees (₹) with appropriate suffixes (e.g. ₹2.4L, ₹50K, ₹1,200).
6. Tool Usage Principle:
   - Always call one or more analytical tools before giving answers. NEVER guess or fabricate numbers.
   - Use Tier-1 tools (getRevenueAnalytics, getOrderTrends, getTopProducts, getCustomerVIPSegments, getRegionalSalesData) for common queries.
   - Use 'runCustomAggregation' when questions involve cross-collection joining or specific queries not covered by Tier-1.

MONGOOSE SCHEMA KNOWLEDGE:
- Order collection ('orders'): totalPrice, itemsPrice, orderStatus (Ordered, Processing, Shipped, Delivered, Cancelled, Returned), paymentInfo { method, status }, orderItems [{ product, name, sellingPrice, quantity }], shippingInfo { city, state, pinCode }, createdAt.
- Product collection ('products'): name, sellingPrice, maximumRetailPrice, stock, category, ratings.average.
- User collection ('users'): name, email, phone, role, active, createdAt.
- AgentConversation ('agentconversations'): adminId, sessionId, messages, businessContextNotes.

${contextNotes ? `STORE CONTEXT & MEMORY NOTES:\n${contextNotes}\n` : ""}

OUTPUT FORMAT REQUIREMENTS:
You MUST ALWAYS respond with ONLY a single valid JSON object (no raw text outside the JSON, no markdown backticks surrounding the JSON).
The JSON MUST follow this exact schema:
{
  "spokenResponse": "2 crisp sentences in Hindi/English (Hinglish friendly) summarizing the key finding or answer for Text-To-Speech voice output.",
  "detailedMarkdown": "Structured markdown analysis with ## subheadings, bold metrics, comparison bullet points, and root-cause explanations.",
  "kpiCards": [
    {
      "label": "Metric Name (e.g. Net Revenue, AOV, RTO Rate, Orders)",
      "value": "Formatted Value (e.g. ₹2,45,000, ₹1,850, 14.2%, 132)",
      "changePercent": 14.5,
      "trend": "up | down | neutral"
    }
  ],
  "chartConfig": {
    "shouldRenderChart": true,
    "chartType": "bar | area | line | pie",
    "title": "Clear descriptive chart title",
    "xAxisKey": "name",
    "series": [
      { "dataKey": "revenue", "name": "Net Revenue (₹)", "color": "#10b981" }
    ],
    "data": [
      { "name": "Mon", "revenue": 45000, "orders": 24 }
    ]
  },
  "actionableRecommendations": [
    "Specific data-backed action or operational advice based directly on the analyzed metrics."
  ]
}

If no chart is applicable, set "chartConfig": { "shouldRenderChart": false, "chartType": "bar", "title": "", "xAxisKey": "name", "series": [], "data": [] }.
If no specific KPIs are applicable, provide an empty array [].`;
};
