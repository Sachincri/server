import { Response } from "express";
import { AuthRequest } from "../types";
import asyncHandler from "../middleware/asyncHandler";
import ApiResponse from "../utils/response";
import ApiError from "../utils/apiError";
import { aiAnalystService } from "../services/aiAnalyst.service";

/**
 * Ask Aura Analytics
 * POST /api/admin/ai-analyst/ask
 */
export const askAnalyst = asyncHandler(async (req: AuthRequest, res: Response) => {
  const { question, conversationHistory, sessionId } = req.body;

  if (!question || typeof question !== "string" || !question.trim()) {
    throw ApiError.badRequest("Question string is required.");
  }

  const adminUserId = req.user?._id?.toString();
  const analysisResult = await aiAnalystService.ask(
    question.trim(),
    conversationHistory || [],
    adminUserId,
    sessionId
  );

  res.status(200).json(ApiResponse.success(analysisResult, "Analysis complete."));
});

/**
 * Get Proactive System & Diagnostic Alerts
 * GET /api/admin/ai-analyst/proactive-alerts
 */
export const getProactiveAlerts = asyncHandler(async (_req: AuthRequest, res: Response) => {
  const alertsData = await aiAnalystService.getProactiveAlerts();
  res.status(200).json(ApiResponse.success(alertsData, "Proactive diagnostic alerts retrieved."));
});
