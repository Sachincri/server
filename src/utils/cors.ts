import logger from "./logger";

/**
 * Universal CORS Origin Validator
 * Validates request origins for both Express and Socket.IO.
 * Automatically allows:
 * - Any origin in process.env.ALLOWED_ORIGINS (case-insensitive, trailing slash insensitive)
 * - epixweb.online and all its subdomains (e.g. shop.epixweb.online)
 * - vercel.app and all preview deployments
 * - Local development hostnames (localhost, 127.0.0.1, LAN IPs)
 * - Non-browser / server-to-server requests without Origin header
 */
export const isOriginAllowed = (origin?: string): boolean => {
  if (!origin) return true; // Server-to-server, mobile app, or curl

  const cleanOrigin = origin.replace(/\/+$/, '').toLowerCase();

  // Check against explicit ALLOWED_ORIGINS env variable
  const configured = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);

  if (configured.includes('*') || configured.includes(cleanOrigin)) {
    return true;
  }

  try {
    const url = new URL(cleanOrigin);
    const hostname = url.hostname.toLowerCase();

    // Allow epixweb.online and all subdomains (shop.epixweb.online, admin.epixweb.online, etc.)
    if (hostname === 'epixweb.online' || hostname.endsWith('.epixweb.online')) {
      return true;
    }

    // Allow vercel.app and preview deployments
    if (hostname === 'vercel.app' || hostname.endsWith('.vercel.app')) {
      return true;
    }

    // Allow local development
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('10.')
    ) {
      return true;
    }
  } catch {
    // String contains invalid URL format
  }

  logger.warn(`[CORS] Rejected unauthorized origin: ${origin}`);
  return false;
};

