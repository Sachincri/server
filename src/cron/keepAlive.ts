import cron from "node-cron";
import logger from "../utils/logger";

/**
 * Render Keep-Alive Job
 * 
 * Render free tier sleeps a service after 15 minutes of inactivity (no external incoming HTTP requests).
 * Pinging localhost does NOT work on Render because loopback traffic never passes through
 * Render's external reverse proxy / ingress router.
 * 
 * We ping the public onrender.com URL (via RENDER_EXTERNAL_URL or fallback) every 10 minutes
 * with random jitter so Render's edge router detects incoming activity and resets the 15-minute sleep timer.
 */
export const runKeepAliveJob = () => {
  // Determine target ping URL
  const getPingUrl = () => {
    if (process.env.RENDER_EXTERNAL_URL) {
      return `${process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '')}/`;
    }
    if (process.env.BACKEND_URL) {
      return `${process.env.BACKEND_URL.replace(/\/+$/, '')}/`;
    }
    if (process.env.NODE_ENV === 'production') {
      return "https://server-i8py.onrender.com/";
    }
    const port = process.env.PORT || 5000;
    return `http://localhost:${port}/`;
  };

  const pingServer = async () => {
    const url = getPingUrl();
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(10000),
      });

      if (response.ok) {
        logger.info(
          `CRON: Keep-alive ping to ${url} OK (${response.status}) – uptime ${Math.floor(process.uptime())}s`
        );
      } else {
        logger.warn(`CRON: Keep-alive ping to ${url} returned status ${response.status}`);
      }
    } catch (err: any) {
      logger.warn(`CRON: Keep-alive ping to ${url} failed: ${err.message}`);
    }
  };

  // Run every 10 minutes (well before the 15-minute Render sleep threshold)
  cron.schedule("*/10 * * * *", async () => {
    // Add random jitter (10-45 seconds) to avoid robotic fixed-interval patterns
    const jitterMs = 10000 + Math.floor(Math.random() * 35000);
    await new Promise((resolve) => setTimeout(resolve, jitterMs));
    await pingServer();
  });

  // Also do a warm-up ping 45 seconds after initial startup
  setTimeout(() => {
    pingServer().catch(() => {});
  }, 45000);

  logger.info(`Keep-alive cron job scheduled for ${getPingUrl()} (every ~10 min with jitter).`);
};

