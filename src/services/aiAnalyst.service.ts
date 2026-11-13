import { GoogleGenerativeAI } from "@google/generative-ai";
import { buildSystemPrompt } from "../config/semanticLayer";
import {
  analyticsToolDeclarations,
  executeAnalyticsTool,
} from "./aiAnalystTools";
import AgentConversation from "../models/AgentConversation.model";
import Order from "../models/Order.model";
import Product from "../models/Product.model";
import ApiError from "../utils/apiError";

export interface IStructuredAnalysisResponse {
  spokenResponse: string;
  detailedMarkdown: string;
  kpiCards: Array<{
    label: string;
    value: string;
    changePercent?: number;
    trend?: "up" | "down" | "neutral";
  }>;
  chartConfig: {
    shouldRenderChart: boolean;
    chartType: "bar" | "area" | "line" | "pie";
    title: string;
    xAxisKey: string;
    series: Array<{
      dataKey: string;
      name: string;
      color: string;
    }>;
    data: Array<Record<string, any>>;
  };
  actionableRecommendations: string[];
}

export class AiAnalystService {
  private genAI: GoogleGenerativeAI;

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.warn("Aura Analytics Warning: GEMINI_API_KEY is not set.");
    }
    this.genAI = new GoogleGenerativeAI(apiKey || "");
  }

  /**
   * Main Autonomous Multi-Tool & Self-Correction Agent Loop with Conversation Memory
   */
  async ask(
    question: string,
    conversationHistory: Array<{ role: string; content: string }> = [],
    adminUserId?: string,
    sessionId?: string
  ): Promise<IStructuredAnalysisResponse> {
    if (!process.env.GEMINI_API_KEY) {
      throw ApiError.internal("AI service is not configured on this server (GEMINI_API_KEY missing).");
    }

    // 1. Conversation Memory: Load past chat if adminId & sessionId are provided
    let persistentMessages: Array<{ role: string; content: string }> = [];
    let businessNotes = "";

    if (adminUserId && sessionId) {
      try {
        const storedConv = await AgentConversation.findOne({ adminId: adminUserId, sessionId });
        if (storedConv) {
          businessNotes = storedConv.businessContextNotes || "";
          persistentMessages = (storedConv.messages || []).map((m) => ({
            role: m.role === "assistant" ? "model" : m.role,
            content: m.content,
          }));
        }
      } catch (e) {
        console.warn("Could not load stored AgentConversation:", e);
      }
    }

    const combinedHistory = [...persistentMessages, ...(conversationHistory || [])];
    const recentHistory = combinedHistory.slice(-10);

    const systemInstruction = buildSystemPrompt(businessNotes);

    // Format conversation history for Gemini
    const formattedHistory: any[] = [];
    for (const msg of recentHistory) {
      if (msg.role === "user" || msg.role === "assistant" || msg.role === "model") {
        formattedHistory.push({
          role: msg.role === "assistant" ? "model" : "user",
          parts: [{ text: msg.content || "" }],
        });
      }
    }

    const firstUserIndex = formattedHistory.findIndex((m) => m.role === "user");
    const validHistory = firstUserIndex !== -1 ? formattedHistory.slice(firstUserIndex) : [];

    // Candidate models in priority order for resilience against Google 503 capacity spikes
    const candidateModels = [
      process.env.GEMINI_ANALYST_MODEL || "gemini-2.5-flash",
      "gemini-2.0-flash",
      "gemini-1.5-flash",
      "gemini-1.5-pro",
    ];

    let lastError: any = null;

    for (let mIdx = 0; mIdx < candidateModels.length; mIdx++) {
      const modelName = candidateModels[mIdx];
      try {
        const model = this.genAI.getGenerativeModel({
          model: modelName,
          systemInstruction,
          tools: [{ functionDeclarations: analyticsToolDeclarations as any }],
        });

        const chat = model.startChat({
          history: validHistory,
          generationConfig: {
            maxOutputTokens: 4096,
            temperature: 0.2, // Lower temperature for analytical precision
          },
        });

        let currentResponse = await chat.sendMessage(question);

        // Autonomous Execution Loop (Max 4 iterations)
        let iteration = 0;
        const maxIterations = 4;

        while (iteration < maxIterations) {
          iteration++;
          const functionCalls = currentResponse.response.functionCalls();

          if (!functionCalls || functionCalls.length === 0) {
            break;
          }

          // Execute requested tools in parallel with Self-Correction catch block
          const toolResults = await Promise.all(
            functionCalls.map(async (call) => {
              try {
                const output = await executeAnalyticsTool(call.name, call.args, { adminUserId });
                return {
                  functionResponse: {
                    name: call.name,
                    response: { success: true, result: output },
                  },
                };
              } catch (err: any) {
                return {
                  functionResponse: {
                    name: call.name,
                    response: {
                      success: false,
                      error: err.message || "Execution error",
                      hint: "Please inspect field names in the schema and try a corrected aggregation or alternative tool.",
                    },
                  },
                };
              }
            })
          );

          currentResponse = await chat.sendMessage(toolResults);
        }

        // Extract & Parse Structured JSON Output
        const rawText = currentResponse.response.text();
        const parsedResult = this.parseAndValidateResponse(rawText);

        // Persist question & answer to AgentConversation
        if (adminUserId && sessionId) {
          try {
            const userMsg = {
              role: "user" as const,
              content: question,
              timestamp: new Date(),
            };
            const assistantMsg = {
              role: "assistant" as const,
              content: parsedResult.spokenResponse + "\n\n" + parsedResult.detailedMarkdown,
              timestamp: new Date(),
            };

            await AgentConversation.findOneAndUpdate(
              { adminId: adminUserId, sessionId },
              {
                $push: {
                  messages: {
                    $each: [userMsg, assistantMsg],
                    $slice: -40,
                  },
                },
              },
              { upsert: true, new: true }
            );
          } catch (err) {
            console.warn("Could not save AgentConversation message:", err);
          }
        }

        return parsedResult;
      } catch (err: any) {
        lastError = err;
        const isTransient =
          err.status === 503 ||
          err.status === 429 ||
          err.message?.includes("503") ||
          err.message?.includes("high demand") ||
          err.message?.includes("ResourceExhausted") ||
          err.message?.includes("Service Unavailable");

        if (isTransient && mIdx < candidateModels.length - 1) {
          console.warn(`[AiAnalyst] Model '${modelName}' hit 503/429 high demand. Switching to fallback model '${candidateModels[mIdx + 1]}'...`);
          await new Promise((resolve) => setTimeout(resolve, 800));
          continue;
        }

        break;
      }
    }

    console.error("[AiAnalyst] All candidate models failed or returned non-transient error:", lastError?.message || lastError);

    return {
      spokenResponse: "Google AI is currently experiencing heavy traffic. Please try asking again in a few moments.",
      detailedMarkdown: "### ⚠️ High Demand on AI Provider\n\nGoogle's Gemini servers are currently experiencing peak traffic (`503 Service Unavailable`). Please wait a few seconds and submit your query again.",
      kpiCards: [],
      chartConfig: {
        shouldRenderChart: false,
        chartType: "bar",
        title: "",
        xAxisKey: "",
        series: [],
        data: [],
      },
      actionableRecommendations: ["Retry in 15 seconds", "View raw analytics from Reports tab"],
    };
  }

  /**
   * Sanitizes and parses Gemini output into the strict IStructuredAnalysisResponse format.
   */
  private parseAndValidateResponse(rawText: string): IStructuredAnalysisResponse {
    let cleanJson = rawText.trim();

    if (cleanJson.startsWith("```")) {
      cleanJson = cleanJson.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "").trim();
    }

    try {
      const parsed = JSON.parse(cleanJson);

      return {
        spokenResponse:
          parsed.spokenResponse ||
          parsed.answer ||
          "Here is the analytical breakdown of your store metrics.",
        detailedMarkdown:
          parsed.detailedMarkdown ||
          parsed.analysis ||
          parsed.answer ||
          rawText,
        kpiCards: Array.isArray(parsed.kpiCards) ? parsed.kpiCards : [],
        chartConfig: parsed.chartConfig?.data?.length
          ? parsed.chartConfig
          : parsed.chart
            ? {
              shouldRenderChart: true,
              chartType: parsed.chart.type || "bar",
              title: parsed.chart.title || "Analytics Chart",
              xAxisKey: parsed.chart.xKey || "name",
              series: [
                {
                  dataKey: parsed.chart.yKey || "value",
                  name: parsed.chart.title || "Value",
                  color: "#10b981",
                },
              ],
              data: parsed.chart.data || [],
            }
            : {
              shouldRenderChart: false,
              chartType: "bar",
              title: "",
              xAxisKey: "name",
              series: [],
              data: [],
            },
        actionableRecommendations: Array.isArray(parsed.actionableRecommendations)
          ? parsed.actionableRecommendations
          : [],
      };
    } catch {
      return {
        spokenResponse: rawText.slice(0, 160).replace(/\n/g, " "),
        detailedMarkdown: rawText,
        kpiCards: [],
        chartConfig: {
          shouldRenderChart: false,
          chartType: "bar",
          title: "",
          xAxisKey: "name",
          series: [],
          data: [],
        },
        actionableRecommendations: [
          "Review inventory velocity and active customer retention campaigns.",
        ],
      };
    }
  }

  /**
   * Generates Proactive Diagnostic Alerts (Stockouts, RTO Spikes, Revenue Drops)
   */
  async getProactiveAlerts() {
    const alerts: Array<{
      id: string;
      type: "stockout" | "cancellation" | "revenue";
      severity: "critical" | "warning" | "info";
      title: string;
      description: string;
      metric: string;
      recommendedAction: string;
      timestamp: Date;
    }> = [];

    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const fortyEightHoursAgo = new Date(now.getTime() - 48 * 60 * 60 * 1000);

    // 1. Stockout Alerts: Calculate products with daysUntilStockout <= 5 using 7-day velocity
    const velocityData = await Order.aggregate([
      {
        $match: {
          createdAt: { $gte: sevenDaysAgo },
          orderStatus: { $nin: ["Cancelled", "Returned", "RTO"] },
        },
      },
      { $unwind: "$orderItems" },
      {
        $group: {
          _id: "$orderItems.product",
          unitsSold: { $sum: "$orderItems.quantity" },
        },
      },
    ]);

    const velocityMap = new Map<string, number>();
    velocityData.forEach((v: any) => {
      if (v._id) velocityMap.set(String(v._id), v.unitsSold);
    });

    const products = await Product.find({ stock: { $lte: 25 } })
      .select("name stock sellingPrice")
      .lean();

    for (const p of products) {
      const unitsSold7 = velocityMap.get(String(p._id)) || 0;
      const dailyVelocity = unitsSold7 / 7;

      if (p.stock === 0) {
        alerts.push({
          id: `stockout-${p._id}`,
          type: "stockout",
          severity: "critical",
          title: `Stockout Alert: ${p.name}`,
          description: `${p.name} is completely out of stock with active customer demand.`,
          metric: "0 Units Remaining",
          recommendedAction: "Expedite manufacturer restocking immediately to prevent revenue leakage.",
          timestamp: now,
        });
      } else if (dailyVelocity > 0) {
        const daysLeft = Math.round(p.stock / dailyVelocity);
        if (daysLeft <= 4) {
          alerts.push({
            id: `stockout-warning-${p._id}`,
            type: "stockout",
            severity: "critical",
            title: `Imminent Stockout: ${p.name}`,
            description: `At current sales pace (${dailyVelocity.toFixed(1)} units/day), stock will deplete in ${daysLeft} days.`,
            metric: `${p.stock} units left (~${daysLeft} days)`,
            recommendedAction: "Create purchase order for safety stock replenishment.",
            timestamp: now,
          });
        }
      }
    }

    // 2. Cancellation / RTO Spike Alert (Past 48 Hours)
    const recentOrders = await Order.aggregate([
      { $match: { createdAt: { $gte: fortyEightHoursAgo } } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          cancelledOrRTO: {
            $sum: { $cond: [{ $in: ["$orderStatus", ["Cancelled", "Returned", "RTO"]] }, 1, 0] },
          },
        },
      },
    ]);

    if (recentOrders[0] && recentOrders[0].total >= 5) {
      const rate = (recentOrders[0].cancelledOrRTO / recentOrders[0].total) * 100;
      if (rate >= 20) {
        alerts.push({
          id: "rto-spike",
          type: "cancellation",
          severity: "warning",
          title: "Abnormal Cancellation / RTO Spike",
          description: `${rate.toFixed(1)}% of orders placed in the last 48 hours have been cancelled or returned.`,
          metric: `${rate.toFixed(1)}% RTO Rate`,
          recommendedAction: "Audit payment gateway failure rates and verify delivery address verification.",
          timestamp: now,
        });
      }
    }

    // 3. Revenue Anomaly Check (Compare last 3 days vs preceding 3 days)
    const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
    const sixDaysAgo = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);

    const [currRev] = await Order.aggregate([
      {
        $match: {
          createdAt: { $gte: threeDaysAgo, $lte: now },
          orderStatus: { $nin: ["Cancelled", "Returned", "RTO"] },
        },
      },
      { $group: { _id: null, rev: { $sum: "$totalPrice" } } },
    ]);

    const [prevRev] = await Order.aggregate([
      {
        $match: {
          createdAt: { $gte: sixDaysAgo, $lt: threeDaysAgo },
          orderStatus: { $nin: ["Cancelled", "Returned", "RTO"] },
        },
      },
      { $group: { _id: null, rev: { $sum: "$totalPrice" } } },
    ]);

    const current3DayRev = currRev?.rev || 0;
    const prev3DayRev = prevRev?.rev || 0;

    if (prev3DayRev > 5000) {
      const dropPct = ((prev3DayRev - current3DayRev) / prev3DayRev) * 100;
      if (dropPct >= 25) {
        alerts.push({
          id: "revenue-drop",
          type: "revenue",
          severity: "warning",
          title: "Sudden Revenue Velocity Drop",
          description: `Net revenue for the past 3 days (₹${current3DayRev.toLocaleString()}) dropped ${dropPct.toFixed(1)}% compared to the prior 3 days (₹${prev3DayRev.toLocaleString()}).`,
          metric: `-${dropPct.toFixed(1)}% Revenue Delta`,
          recommendedAction: "Launch an engagement blast or promotion to reignite order momentum.",
          timestamp: now,
        });
      }
    }

    return {
      alerts: alerts.slice(0, 10),
      alertCount: alerts.length,
      hasCriticalAlerts: alerts.some((a) => a.severity === "critical"),
    };
  }
}

export const aiAnalystService = new AiAnalystService();
export default aiAnalystService;
