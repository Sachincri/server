import { validateSections, validateSEO, validateSlug } from "../../../src/validators/homeValidator";
import { optimizeOgImageUrl, normalizeSeoObject } from "../../../src/utils/seoHelper";
import { ISection } from "../../../src/types/homeTypes";

describe("Home CMS Validation - Empty Products Slider & Video Banner Support", () => {
  it("should allow a products slider section with 0 products (empty items array)", () => {
    const sections: ISection[] = [
      {
        order: 2,
        type: "products",
        products: {
          heading: "Trending Deals",
          items: [],
        },
      },
    ];

    const errors = validateSections(sections);
    expect(errors).toHaveLength(0);
  });

  it("should allow a single banner section with a video instead of image", () => {
    const sections: ISection[] = [
      {
        order: 2,
        type: "banner1",
        banners: [
          {
            video: {
              public_id: "home-cms/test_video",
              url: "https://res.cloudinary.com/demo/video/upload/sample.mp4",
            },
            title: "Summer Sale Video",
            redirectLink: "/sale",
          },
        ],
      },
    ];

    const errors = validateSections(sections);
    expect(errors).toHaveLength(0);
  });

  it("should allow a banner with an image as normal", () => {
    const sections: ISection[] = [
      {
        order: 2,
        type: "banner1",
        banners: [
          {
            image: {
              public_id: "home-cms/test_img",
              url: "https://res.cloudinary.com/demo/image/upload/sample.jpg",
            },
            title: "Standard Banner",
            redirectLink: "/shop",
          },
        ],
      },
    ];

    const errors = validateSections(sections);
    expect(errors).toHaveLength(0);
  });

  it("should reject a banner if neither image nor video is provided", () => {
    const sections: ISection[] = [
      {
        order: 2,
        type: "banner1",
        banners: [
          {
            title: "No Media Banner",
            redirectLink: "/shop",
          } as any,
        ],
      },
    ];

    const errors = validateSections(sections);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((err) => err.includes("Banner image or video is required"))).toBe(true);
  });
});

describe("SEO Settings Validation & WhatsApp OG Image Optimization", () => {
  it("should allow root slug '/' for Live Home Page and valid custom slugs", () => {
    expect(validateSlug("/")).toBeNull();
    expect(validateSlug("summer-sale-2026")).toBeNull();
    expect(validateSlug("Invalid Slug!")).not.toBeNull();
  });

  it("should validate extended SEO fields (ogTitle, ogDescription, noIndex, canonicalUrl)", () => {
    const errors = validateSEO({
      title: "Best Electronics Store",
      description: "Shop top gadgets at great prices.",
      slug: "/",
      ogImage: { public_id: "home-cms/og", url: "https://res.cloudinary.com/demo/image/upload/v1/home-cms/og.jpg" },
      ogTitle: "Mega Electronics Sale - Up to 50% Off",
      ogDescription: "Exclusive online deals with free fast shipping.",
      noIndex: false,
      canonicalUrl: "https://mystore.com/",
    });
    expect(errors).toHaveLength(0);
  });

  it("should reject invalid canonicalUrl", () => {
    const errors = validateSEO({
      title: "Store",
      slug: "/",
      canonicalUrl: "not a valid url",
    });
    expect(errors.length).toBeGreaterThan(0);
  });

  it("should transform Cloudinary WebP/PNG URLs to WhatsApp-safe 1200x630 JPG under 300KB", () => {
    const input = "http://res.cloudinary.com/duy38esfv/image/upload/v1700000000/home-cms/hero.webp";
    const output = optimizeOgImageUrl(input);
    expect(output).toBe(
      "https://res.cloudinary.com/duy38esfv/image/upload/f_jpg,q_auto:eco,w_1200,h_630,c_fill/v1700000000/home-cms/hero.jpg"
    );
    // Idempotent check
    expect(optimizeOgImageUrl(output)).toBe(output);
  });

  it("should sync description/metaDescription and optimize ogImage in normalizeSeoObject", () => {
    const normalized = normalizeSeoObject({
      title: "Home Store",
      metaDescription: "Legacy meta description",
      slug: "/",
      ogImage: {
        public_id: "home-cms/test",
        url: "https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/home-cms/test.png",
      },
      noIndex: true,
    });

    expect(normalized.description).toBe("Legacy meta description");
    expect(normalized.metaDescription).toBe("Legacy meta description");
    expect(normalized.noIndex).toBe(true);
    expect(normalized.ogImage.url).toBe(
      "https://res.cloudinary.com/demo/image/upload/f_jpg,q_auto:eco,w_1200,h_630,c_fill/home-cms/test.jpg"
    );
  });
});
