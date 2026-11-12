import mongoose from "mongoose";
import ApiError from "./apiError";

// Blacklisted stages and operators that could cause arbitrary execution or data modification
const DISALLOWED_OPERATORS = new Set([
  "$out",
  "$merge",
  "$where",
  "$function",
  "$accumulator",
  "$currentOp",
  "$listLocalSessions",
  "$indexStats",
  "$planCacheStats",
  "$collStats"
]);

// Keys typically holding MongoDB ObjectIds
const OBJECT_ID_KEYS = new Set([
  "_id",
  "user",
  "product",
  "category",
  "brand",
  "seller",
  "order",
  "coupon"
]);

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})?)?$/;
const HEX_OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

/**
 * Recursively inspects and sanitizes aggregation pipeline stages:
 * 1. Blocks unauthorized stages and operators.
 * 2. Converts ISO date strings to native Date objects.
 * 3. Converts 24-hex strings in key fields into mongoose ObjectId instances.
 */
function sanitizeNode(node: any, currentKey: string = ""): any {
  if (node === null || node === undefined) {
    return node;
  }

  // Handle arrays
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeNode(item, currentKey));
  }

  // Handle primitive strings: detect dates and ObjectIds
  if (typeof node === "string") {
    if (ISO_DATE_REGEX.test(node)) {
      const parsedDate = new Date(node);
      if (!isNaN(parsedDate.getTime())) {
        return parsedDate;
      }
    }

    if (
      (OBJECT_ID_KEYS.has(currentKey) || currentKey.endsWith("Id")) &&
      HEX_OBJECT_ID_REGEX.test(node)
    ) {
      try {
        return new mongoose.Types.ObjectId(node);
      } catch {
        return node;
      }
    }

    return node;
  }

  // Handle objects
  if (typeof node === "object" && !(node instanceof Date) && !(node instanceof mongoose.Types.ObjectId)) {
    const sanitizedObj: Record<string, any> = {};

    for (const [key, value] of Object.entries(node)) {
      const lowerKey = key.toLowerCase();

      // Check security blacklist
      if (DISALLOWED_OPERATORS.has(lowerKey)) {
        throw ApiError.badRequest(
          `Security Violation: Aggregation operator or stage '${key}' is prohibited.`
        );
      }

      // Prohibit prototype pollution keys
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw ApiError.badRequest("Security Violation: Invalid object key detected.");
      }

      sanitizedObj[key] = sanitizeNode(value, key);
    }

    return sanitizedObj;
  }

  return node;
}

/**
 * Validates and enforces security constraints on an aggregation pipeline.
 * Ensures a maximum $limit stage of 100.
 */
export function validateAndSanitizePipeline(pipeline: any[]): any[] {
  if (!Array.isArray(pipeline)) {
    throw ApiError.badRequest("Invalid aggregation pipeline: must be an array of stages.");
  }

  if (pipeline.length === 0) {
    return [{ $limit: 100 }];
  }

  const sanitized = pipeline.map((stage) => sanitizeNode(stage));

  // Enforce a maximum limit of 100
  let hasLimit = false;
  for (let i = 0; i < sanitized.length; i++) {
    const stage = sanitized[i];
    if (stage && typeof stage.$limit === "number") {
      hasLimit = true;
      if (stage.$limit > 100 || stage.$limit <= 0) {
        stage.$limit = 100;
      }
    }
  }

  if (!hasLimit) {
    sanitized.push({ $limit: 100 });
  }

  return sanitized;
}

