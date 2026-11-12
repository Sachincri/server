import cron from "node-cron";
import logger from "../utils/logger";

/**
 * Render Keep-Alive Job
 * 
 * Render free tier sleeps a service after 15 minutes of inactivity.
 * This job pings the server's own health endpoint every 14 minutes
 * to keep it awake. Uses a lightweight self-ping (no external service)
 * so there's zero risk of ban — it's just the server checking itself.
 * 
 * Randomised delay (0-60s jitter) prevents predictable fixed-interval
 * patterns that could look automated to monitoring.
 */
export const runKeepAliveJob = () => {
  // Every 14 minutes: */14 * * * *
  cron.schedule("*/14 * * * *", async () => {
    // Add random jitter (0-60 seconds) to avoid robotic pattern
    const jitterMs = Math.floor(Math.random() * 60000);
    await new Promise((resolve) => setTimeout(resolve, jitterMs));

    try {
      const port = process.env.PORT || 5000;
      const url = `http://localhost:${port}/`;

      const response = await fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(5000),
      });

      if (response.ok) {
        logger.info(
          `CRON: Keep-alive ping OK (${response.status}) – uptime ${Math.floor(process.uptime())}s`
        );
      } else {
        logger.warn(`CRON: Keep-alive ping returned ${response.status}`);
      }
    } catch (err: any) {
      logger.warn(`CRON: Keep-alive ping failed: ${err.message}`);
    }
  });

  logger.info("Keep-alive cron job scheduled (every ~14 min with jitter).");
};

