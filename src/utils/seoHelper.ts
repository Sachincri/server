/**
 * SEO & Social Sharing Helpers
 * Ensures OG images meet WhatsApp/Facebook/X requirements:
 * - Full https:// URL
 * - JPG/PNG format (never WebP)
 * - 1200x630 dimensions & compressed under 300 KB
 */

const CLOUDINARY_TRANSFORM = "f_jpg,q_auto:eco,w_1200,h_630,c_fill";
const TRANSFORM_SEGMENT_RE =
  /^(w_|h_|c_|f_|q_|dpr_|ar_|e_|g_|bo_|r_|b_|l_|u_|fl_|t_)/;

export const optimizeOgImageUrl = (
  rawUrl?: string | { url?: string } | null
): string => {
  if (!rawUrl) return "";
  const url =
    typeof rawUrl === "string" ? rawUrl.trim() : (rawUrl.url || "").trim();
  if (!url || url === "pending" || url.startsWith("blob:")) return "";

  let normalized = url;
  if (normalized.startsWith("http://res.cloudinary.com/")) {
    normalized = normalized.replace("http://", "https://");
  } else if (
    normalized.startsWith("http://") &&
    !normalized.includes("localhost") &&
    !normalized.includes("127.0.0.1")
  ) {
    normalized = normalized.replace("http://", "https://");
  }

  const marker = "/image/upload/";
  if (normalized.includes("res.cloudinary.com") && normalized.includes(marker)) {
    const idx = normalized.indexOf(marker);
    const prefix = normalized.slice(0, idx + marker.length);
    const rest = normalized.slice(idx + marker.length);

    const parts = rest.split("/");
    const versionIdx = parts.findIndex((p) => /^v\d+$/.test(p));

    let cleanParts: string[];
    if (versionIdx !== -1) {
      cleanParts = parts.slice(versionIdx);
    } else {
      cleanParts = [...parts];
      while (
        cleanParts.length > 1 &&
        (cleanParts[0].includes(",") || TRANSFORM_SEGMENT_RE.test(cleanParts[0]))
      ) {
        cleanParts.shift();
      }
    }

    let cleanPath = cleanParts.join("/");
    cleanPath = cleanPath.replace(
      /\.(webp|png|avif|jpeg|gif)(\?.*)?$/i,
      ".jpg$2"
    );

    normalized = `${prefix}${CLOUDINARY_TRANSFORM}/${cleanPath}`;
  }

  return normalized;
};

export const normalizeSeoObject = (seo: any = {}) => {
  const desc = seo.description ?? seo.metaDescription ?? "";
  const rawOgUrl =
    typeof seo.ogImage === "string" ? seo.ogImage : seo.ogImage?.url || "";
  const optimizedOgUrl = optimizeOgImageUrl(rawOgUrl);

  return {
    title: seo.title || "Home",
    description: desc,
    metaDescription: desc,
    slug: seo.slug || "/",
    ogImage:
      typeof seo.ogImage === "object" && seo.ogImage !== null
        ? {
            public_id: seo.ogImage.public_id || "",
            url: optimizedOgUrl || seo.ogImage.url || "",
          }
        : {
            public_id: "",
            url: optimizedOgUrl || rawOgUrl || "",
          },
    ogTitle: seo.ogTitle || "",
    ogDescription: seo.ogDescription || "",
    noIndex: Boolean(seo.noIndex),
    canonicalUrl: seo.canonicalUrl || "",
  };
};
