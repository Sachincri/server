import { Request, Response, NextFunction } from "express";
import Product from "../models/Product.model";
import Order from "../models/Order.model";
import User from "../models/User.model";
import asyncHandler from "../middleware/asyncHandler";
import SearchFeatures from "../utils/search";
import {
  uploadOnCloudinary,
  deleteFromCloudinary,
} from "../utils/uploadOnCloudinary";
import ApiError from "../utils/apiError";
import { Category } from "../models/Category.model";
import { Brand } from "../models/Brand.model";
import { toSlug, toStringArray } from "../utils/helper";
import { ImageLink, Review } from "../types/productTypes";
import ApiResponse from "../utils/response";
import { emitToAdmin, SocketEvents } from "../config/socket";
import { AuthRequest } from "../types/index";
import { cacheGet, cacheSet, cacheDel, cacheDelPattern, CACHE_KEYS, CACHE_TTL } from "../config/redis";
import RAGService from "../services/rag.service";
import logger from "../utils/logger";

// Helper to parse multipart array fields (which might be JSON strings)
const parseJSONField = (field: string | string[] | undefined): any[] => {
  if (!field) return [];
  const arr = Array.isArray(field) ? field : [field];
  return arr.map((item) => {
    try {
      return JSON.parse(item);
    } catch (e) {
      return item;
    }
  });
};

interface ProductData {
  name: string;
  categoryId?: string;
  syncToRag?: boolean | string;
  subCategoryId?: string;
  brandId?: string;
  maximumRetailPrice?: number;
  sellingPrice: number;
  actualPrice?: number;
  discount?: number;
  offers?: string[] | string;
  highlights?: string[] | string;
  colors?: string[] | string; // JSON strings
  sizes?: string[] | string;
  specifications?: string[] | string; // JSON strings
  stock: number;
  warranty?: string;
  hsnCode?: string;
  description?: string;
  isActive: boolean;
  homeDisplaySection?: string;
  seo?: string | {
    title?: string;
    description?: string;
    keywords?: string[];
  };
}

// Constants
const RESULT_PER_PAGE = 20;
const MAX_IMAGES = 10;
const MIN_RATING = 1;
const MAX_RATING = 5;
const MAX_COMMENT_LENGTH = 100;
const MIN_PRODUCT_NAME_LENGTH = 3;
const LOW_STOCK_THRESHOLD = 10;
const MAX_RESULTS_PER_PAGE = 100;

const invalidateProductCaches = async (
  identifiers: Array<string | undefined | null> = [],
  includeHome = false
): Promise<void> => {
  const uniqueIdentifiers = Array.from(new Set(identifiers.filter(Boolean) as string[]));
  const tasks: Promise<void>[] = [
    cacheDelPattern('products:list:*'),
    cacheDel(CACHE_KEYS.PRODUCT_TOTAL_COUNT),
    ...uniqueIdentifiers.map((identifier) => cacheDel(CACHE_KEYS.PRODUCT_DETAIL(identifier))),
  ];

  if (includeHome) {
    tasks.push(cacheDel(CACHE_KEYS.HOME_PAGE));
  }

  await Promise.all(tasks);
};

// Helper Functions
const validateProductData = (data: Partial<ProductData>): string[] => {
  const errors: string[] = [];

  if (data.name && data.name.trim().length < MIN_PRODUCT_NAME_LENGTH) {
    errors.push(
      `Product name must be at least ${MIN_PRODUCT_NAME_LENGTH} characters`
    );
  }

  if (data.sellingPrice !== undefined && Number(data.sellingPrice) <= 0) {
    errors.push("Selling price must be greater than 0");
  }

  if (
    data.maximumRetailPrice !== undefined &&
    data.sellingPrice !== undefined &&
    Number(data.maximumRetailPrice) < Number(data.sellingPrice)
  ) {
    errors.push("Maximum Retail Price (MRP) must be greater than or equal to selling price");
  }

  if (data.actualPrice !== undefined && Number(data.actualPrice) < 0) {
    errors.push("Actual price cannot be negative");
  }

  if (data.stock !== undefined && Number(data.stock) < 0) {
    errors.push("Stock cannot be negative");
  }

  if (
    data.discount !== undefined &&
    (Number(data.discount) < 0 || Number(data.discount) > 100)
  ) {
    errors.push("Discount must be between 0 and 100");
  }

  return errors;
};

const isValidObjectId = (id: string): boolean => {
  return /^[0-9a-fA-F]{24}$/.test(id);
};

export const uploadImages = async (
  files: Express.Multer.File[]
): Promise<ImageLink[]> => {
  if (files.length > MAX_IMAGES) {
    throw ApiError.badRequest(`Maximum ${MAX_IMAGES} images allowed`);
  }

  const uploadPromises = files.map(async (file: { path: string }) => {
    const result = await uploadOnCloudinary(file.path, {
      folder: "products",
    });

    if (!result || !result.public_id || !result.secure_url) {
      throw ApiError.internal("Failed to upload image");
    }

    return {
      public_id: result.public_id,
      url: result.secure_url,
    };
  });

  return await Promise.all(uploadPromises);
};

export const deleteImages = async (images: (ImageLink | string)[]): Promise<void> => {
  const deletePromises = images.map((img) => {
    const publicId = typeof img === "string" ? img : img.public_id;
    return deleteFromCloudinary(publicId).catch((err: Error) => {
      console.error(`Failed to delete image ${publicId}:`, err);
    });
  });

  await Promise.allSettled(deletePromises);
};

const calculateAverageRating = (reviews: Review[]): number => {
  if (reviews.length === 0) return 0;

  const sum = reviews.reduce((acc, rev) => acc + rev.rating, 0);
  return Math.round((sum / reviews.length) * 10) / 10;
};

export const createProduct = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    const {
      name,
      categoryId,
      brandId,
      maximumRetailPrice,
      sellingPrice,
      actualPrice,
      discount,
      offers,
      highlights,
      colors, // Array of JSON strings: '{"name": "Red", "imageField": "color_img_123"}'
      sizes,
      specifications, // Array of JSON strings
      stock,
      warranty,
      hsnCode,
      description,
      homeDisplaySection,
      seo,
    } = req.body as ProductData;

    // Basic required fields
    if (!name || !sellingPrice || stock === undefined) {
      throw ApiError.badRequest("Please provide all required fields");
    }

    // Custom validation
    const validationErrors = validateProductData(req.body);
    if (validationErrors.length > 0) {
      throw ApiError.badRequest(validationErrors.join(", "));
    }

    // Category & Brand (Optional)
    let categoryDoc = null;
    if (categoryId && categoryId !== "none" && categoryId !== "null" && categoryId.trim() !== "") {
      if (!isValidObjectId(categoryId)) {
        throw ApiError.badRequest("Invalid category ID");
      }
      categoryDoc = await Category.findById(categoryId);
      if (!categoryDoc) throw ApiError.badRequest("Invalid category");
    }

    let brandDoc = null;
    if (brandId && brandId !== "none" && brandId !== "null" && brandId.trim() !== "") {
      if (!isValidObjectId(brandId)) {
        throw ApiError.badRequest("Invalid brand ID");
      }
      brandDoc = await Brand.findById(brandId);
      if (!brandDoc) throw ApiError.badRequest("Invalid brand");
    }

    const slug = toSlug(name);

    // Handle Files (upload.any())
    const allFiles = (req.files as Express.Multer.File[]) || [];
    const mainImageFiles = allFiles.filter(
      (f) => (f.fieldname === "images" || f.fieldname === "image") && !f.mimetype.startsWith("video/")
    );
    const thumbnailFile = allFiles.find((f) => f.fieldname === "thumbnail");
    const videoFiles = allFiles.filter(
      (f) => f.fieldname === "videos" || f.fieldname === "video" || f.mimetype.startsWith("video/")
    );

    if (videoFiles.length > 1) {
      throw ApiError.badRequest("Only 1 product video is allowed");
    }

    if (mainImageFiles.length === 0) {
      throw ApiError.badRequest("Please add at least one product image");
    }

    const imagesLinks = await uploadImages(mainImageFiles);

    let thumbnailLink = undefined;
    if (thumbnailFile) {
      const thumbResult = await uploadImages([thumbnailFile]);
      if (thumbResult.length > 0) thumbnailLink = thumbResult[0];
    }

    const videosLinks = videoFiles.length > 0 ? await uploadImages([videoFiles[0]]) : [];

    const offersArr = toStringArray(offers);
    const highlightsArr = toStringArray(highlights);
    const sizesArr = toStringArray(sizes);

    // Parse Specifications
    const specificationsRaw = parseJSONField(specifications);
    // Ensure structure if needed, or trust the parser/validation

    // Process Colors
    const colorsRaw = parseJSONField(colors);
    const processedColors = await Promise.all(
      colorsRaw.map(async (c: any) => {
        // c is object: { name: "Red", imageField: "color_img_xyz" }
        const colorObj = { name: c.name, image: c.image || "" };
        if (c.imageField) {
          const file = allFiles.find((f) => f.fieldname === c.imageField);
          if (file) {
            const uploaded = await uploadImages([file]);
            if (uploaded[0]) colorObj.image = uploaded[0].url;
          }
        }
        return colorObj;
      })
    );

    const newProduct = await Product.create({
      name: name.trim(),
      description: description?.trim() || "",
      maximumRetailPrice: maximumRetailPrice ?? sellingPrice,
      sellingPrice,
      actualPrice,
      discount: discount ?? 0,
      category: categoryDoc?._id || undefined,
      brand: brandDoc?._id || undefined,
      stock,
      images: imagesLinks,
      thumbnail: thumbnailLink,
      videos: videosLinks,
      seller: req.user?._id,
      offers: offersArr,
      highlights: highlightsArr,
      colors: processedColors,
      sizes: sizesArr,
      specifications: specificationsRaw,
      warranty: warranty?.trim() || "",
      hsnCode: hsnCode?.trim() || "",
      slug,
      homeDisplaySection: homeDisplaySection?.trim() || "",
      isActive: req.body.isActive === 'false' ? false : true,
      seo: (() => {
        const seoObj = typeof seo === 'string' ? JSON.parse(seo) : seo;
        if (seoObj) {
          if (seoObj.title) seoObj.title = seoObj.title.substring(0, 60);
          if (seoObj.description) seoObj.description = seoObj.description.substring(0, 160);
        }
        return seoObj;
      })(),
    });

    // Emit socket event
    emitToAdmin(SocketEvents.PRODUCT_CREATED, {
      productId: newProduct._id,
      name: newProduct.name,
      sellingPrice: newProduct.sellingPrice,
      stock: newProduct.stock,
    });
    emitToAdmin(SocketEvents.DASHBOARD_UPDATE, { type: "product_created" });

    // Auto-sync to RAG database if requested
    const shouldSyncToRag = req.body.syncToRag === 'true' || req.body.syncToRag === true;
    if (shouldSyncToRag) {
      try {
        const ragService = new RAGService();
        await ragService.syncSingleProduct(String(newProduct._id), req.user?._id?.toString());
      } catch (ragErr: any) {
        logger.error(`Failed to auto-sync product ${newProduct._id} to RAG: ${ragErr.message}`);
      }
    }

    res
      .status(201)
      .json(ApiResponse.created(null, "Product created successfully"));

    // Invalidate product caches after response
    await invalidateProductCaches([], true);
  }
);

export const bulkUpdateProducts = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    const { productIds, action, data } = req.body;

    if (!Array.isArray(productIds) || productIds.length === 0) {
      throw ApiError.badRequest("Please select at least one product");
    }

    if (!action) {
      throw ApiError.badRequest("Action is required");
    }

    let modifiedCount = 0;

    switch (action) {
      case "status": {
        if (typeof data?.isActive !== "boolean") {
          throw ApiError.badRequest("isActive boolean value is required");
        }
        const result = await Product.updateMany(
          { _id: { $in: productIds } },
          { $set: { isActive: data.isActive } }
        );
        modifiedCount = result.modifiedCount;
        break;
      }

      case "stock": {
        const value = Number(data?.value);
        if (isNaN(value)) throw ApiError.badRequest("Valid stock value is required");

        if (data.type === "set") {
          const result = await Product.updateMany(
            { _id: { $in: productIds } },
            { $set: { stock: Math.max(0, value) } }
          );
          modifiedCount = result.modifiedCount;
        } else if (data.type === "add") {
          const result = await Product.updateMany(
            { _id: { $in: productIds } },
            { $inc: { stock: value } }
          );
          await Product.updateMany(
            { _id: { $in: productIds }, stock: { $lt: 0 } },
            { $set: { stock: 0 } }
          );
          modifiedCount = result.modifiedCount;
        }
        break;
      }

      case "category": {
        let catId = data?.categoryId;
        if (catId === "none" || catId === "") catId = null;
        const result = await Product.updateMany(
          { _id: { $in: productIds } },
          { $set: { category: catId } }
        );
        modifiedCount = result.modifiedCount;
        break;
      }

      case "price": {
        const percent = Number(data?.percent);
        const fixed = Number(data?.fixed);

        const products = await Product.find({ _id: { $in: productIds } });
        for (const p of products) {
          if (!isNaN(percent) && percent !== 0) {
            const newPrice = Math.round(p.sellingPrice * (1 + percent / 100));
            p.sellingPrice = Math.max(1, newPrice);
          } else if (!isNaN(fixed) && fixed !== 0) {
            p.sellingPrice = Math.max(1, p.sellingPrice + fixed);
          }
          if (p.maximumRetailPrice < p.sellingPrice) {
            p.maximumRetailPrice = p.sellingPrice;
          }
          await p.save();
          modifiedCount++;
        }
        break;
      }

      case "delete": {
        const productsToDelete = await Product.find({ _id: { $in: productIds } });
        for (const p of productsToDelete) {
          if (p.images?.length) {
            deleteImages(p.images).catch(() => {});
          }
        }
        const result = await Product.deleteMany({ _id: { $in: productIds } });
        modifiedCount = result.deletedCount;
        break;
      }

      default:
        throw ApiError.badRequest(`Unknown bulk action: ${action}`);
    }

    await invalidateProductCaches(productIds, true);
    emitToAdmin(SocketEvents.DASHBOARD_UPDATE, { type: "products_bulk_updated" });

    return res.status(200).json(
      ApiResponse.success({
        modifiedCount,
        message: `${modifiedCount} product(s) updated successfully`,
      })
    );
  }
);

export const bulkImportProducts = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    const { products: rawProducts } = req.body;

    if (!Array.isArray(rawProducts) || rawProducts.length === 0) {
      throw ApiError.badRequest("No products provided for import");
    }

    if (rawProducts.length > 500) {
      throw ApiError.badRequest("Maximum 500 products can be imported at once");
    }

    const categories = await Category.find().lean();
    const brands = await Brand.find().lean();

    const categoryMap = new Map<string, any>();
    categories.forEach((c) => {
      categoryMap.set(c.name.toLowerCase().trim(), c._id);
    });

    const brandMap = new Map<string, any>();
    brands.forEach((b) => {
      brandMap.set(b.name.toLowerCase().trim(), b._id);
    });

    const docsToInsert: any[] = [];
    const sellerId = req.user?._id;

    for (const item of rawProducts) {
      if (!item.name || !item.sellingPrice) continue;

      let categoryId = undefined;
      if (item.categoryName) {
        const found = categoryMap.get(item.categoryName.toLowerCase().trim());
        if (found) categoryId = found;
      }

      let brandId = undefined;
      if (item.brandName) {
        const found = brandMap.get(item.brandName.toLowerCase().trim());
        if (found) brandId = found;
      }

      const sellingPrice = Number(item.sellingPrice);
      const mrp = Number(item.maximumRetailPrice) || sellingPrice;

      docsToInsert.push({
        name: item.name.trim(),
        slug: toSlug(item.name.trim()) + "-" + Date.now().toString(36) + Math.random().toString(36).substring(2, 5),
        description: item.description?.trim() || item.name.trim(),
        sellingPrice,
        maximumRetailPrice: mrp >= sellingPrice ? mrp : sellingPrice,
        stock: Math.max(0, Number(item.stock) || 0),
        discount: Number(item.discount) || 0,
        category: categoryId || null,
        brand: brandId || null,
        seller: sellerId,
        isActive: item.isActive !== false,
        hsnCode: item.hsnCode || "",
        warranty: item.warranty || "",
        images: [{ public_id: "default_placeholder", url: "/placeholder.svg" }],
      });
    }

    if (docsToInsert.length === 0) {
      throw ApiError.badRequest("No valid products found in import data");
    }

    const inserted = await Product.insertMany(docsToInsert);
    await invalidateProductCaches([], true);
    emitToAdmin(SocketEvents.DASHBOARD_UPDATE, { type: "products_bulk_imported" });

    return res.status(201).json(
      ApiResponse.success({
        count: inserted.length,
        message: `Successfully imported ${inserted.length} product(s)`,
      })
    );
  }
);


export const getAllProducts = asyncHandler(
  async (req: Request, res: Response) => {
    const resultPerPage = Number(req.query.limit) || RESULT_PER_PAGE;
    const currentPage = Number(req.query.page) || 1;

    if (resultPerPage < 1 || resultPerPage > MAX_RESULTS_PER_PAGE) {
      throw ApiError.badRequest(
        `Results per page must be between 1 and ${MAX_RESULTS_PER_PAGE}`
      );
    }

    // ✅ Fix 5: Sort query params before stringifying → stable cache keys (doubles hit rate)
    const sortedQuery = Object.fromEntries(
      Object.entries(req.query).sort(([a], [b]) => a.localeCompare(b))
    );
    const cacheKey = CACHE_KEYS.PRODUCT_LIST(JSON.stringify(sortedQuery));

    const cached = await cacheGet(cacheKey);
    if (cached) {
      res.set("X-Cache", "HIT");
      return res.status(200).json(ApiResponse.success(cached));
    }

    // ---------- Base Query ----------
    const baseQuery = new SearchFeatures(Product.find(), req.query)
      .search()
      .filter();

    // ✅ Fix 2: Cache total count separately — it rarely changes
    let productsCount = await cacheGet<number>(CACHE_KEYS.PRODUCT_TOTAL_COUNT);
    if (productsCount === null) {
      productsCount = await Product.countDocuments({ isActive: true });
      await cacheSet(CACHE_KEYS.PRODUCT_TOTAL_COUNT, productsCount, 300); // 5 min TTL
    }

    // Filtered count still needs to be dynamic
    const filteredProductsCount = await Product.countDocuments(baseQuery.query.getFilter());

    // ---------- Pagination ----------
    baseQuery.pagination(resultPerPage);

    // ✅ Fix 3: Exclude heavy fields not needed in a listing (30-50% data reduction)
    const LIST_PROJECTION = "-reviews -description -specifications -videos -seo";

    const products = await baseQuery.query
      .select(LIST_PROJECTION)
      .lean() // 🔥 BIG performance boost
      .exec();

    const responseData = {
      products,
      productsCount,
      filteredProductsCount,
      resultPerPage,
      currentPage,
      totalPages: Math.ceil(filteredProductsCount / resultPerPage),
    };

    // Cache product listing for 1 minute
    await cacheSet(cacheKey, responseData, CACHE_TTL.PRODUCT_LIST);

    // ---------- Response ----------
    res.set("X-Cache", "MISS");
    return res.status(200).json(ApiResponse.success(responseData));
  }
);

export const getAdminProducts = asyncHandler(
  async (_req: AuthRequest, res: Response, _next: NextFunction) => {
    // 1. Fetch products with limited fields to improve performance
    const products = await Product.find({})
      .select("-reviews")
      .sort({ createdAt: -1 })
      .lean();

    if (!products) {
      throw ApiError.internal("Failed to fetch products");
    }

    // 2. Safely populate to avoid CastError on corrupted data (e.g., string category names instead of ObjectIds)
    // We sanitize the data first because populate throws CastError if it encounters a non-ObjectId string
    const sanitizedProducts = products.map((product: any) => {
      // Check and sanitize category
      if (product.category && !isValidObjectId(product.category.toString())) {
        product.category = null;
      }
      // Check and sanitize brand
      if (product.brand && !isValidObjectId(product.brand.toString())) {
        product.brand = null;
      }
      return product;
    });

    try {
      await Product.populate(sanitizedProducts, [
        { path: "category", select: "name" },
        { path: "brand", select: "name" },
      ]);
    } catch (populationError) {
      console.error("Warning: Population failed for some products:", populationError);
    }

    // 3. Calculate statistics safely
    const productsCount = products.length;
    const outOfStockCount = products.filter((p: any) => p.stock === 0).length;
    const lowStockCount = products.filter(
      (p: any) => p.stock > 0 && p.stock <= (LOW_STOCK_THRESHOLD || 10)
    ).length;

    res.status(200).json(
      ApiResponse.success({
        products,
        statistics: {
          total: productsCount,
          outOfStock: outOfStockCount,
          inStock: productsCount - outOfStockCount,
          lowStock: lowStockCount,
        },
      })
    );
  }
);

export const getProductDetails = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction) => {
    const { id } = req.params;

    if (!id) {
      throw ApiError.badRequest("Product identifier is required");
    }

    // ── Redis cache check ──
    const cacheKey = CACHE_KEYS.PRODUCT_DETAIL(id);
    const cached = await cacheGet(cacheKey);
    if (cached) {
      res.set("X-Cache", "HIT");
      return res.status(200).json(ApiResponse.success({ product: cached }));
    }

    let product;
    if (isValidObjectId(id)) {
      product = await Product.findById(id).populate("category").populate("brand");
    } else {
      product = await Product.findOne({ slug: id }).populate("category").populate("brand");
    }

    if (!product) {
      throw ApiError.notFound("Product not found");
    }

    // Cache product detail for 5 minutes
    await cacheSet(cacheKey, product.toObject(), CACHE_TTL.PRODUCT_DETAIL);

    res.set("X-Cache", "MISS");
    return res.status(200).json(ApiResponse.success({ product }));
  }
);

export const updateProduct = asyncHandler(
  async (req: AuthRequest, res: Response) => {
    const { id } = req.params;

    if (!id || !isValidObjectId(id)) {
      throw ApiError.badRequest("Invalid product ID");
    }

    const productData = req.body as ProductData;

    // Validation
    const validationErrors = validateProductData(productData);
    if (validationErrors.length > 0) {
      throw ApiError.badRequest(validationErrors.join(", "));
    }

    let product = await Product.findById(id);
    if (!product) {
      throw ApiError.notFound("Product not found");
    }

    const update: any = {};

    // Validate & update category (Optional)
    if (productData.categoryId !== undefined) {
      if (!productData.categoryId || productData.categoryId === "none" || productData.categoryId === "null" || productData.categoryId.trim() === "") {
        update.category = null;
      } else {
        if (!isValidObjectId(productData.categoryId)) throw ApiError.badRequest("Invalid category ID");
        const category = await Category.findById(productData.categoryId);
        if (!category) throw ApiError.badRequest("Invalid category");
        update.category = category._id;
      }
    }

    // Validate & update brand (Optional)
    if (productData.brandId !== undefined) {
      if (!productData.brandId || productData.brandId === "none" || productData.brandId === "null" || productData.brandId.trim() === "") {
        update.brand = null;
      } else {
        if (!isValidObjectId(productData.brandId)) throw ApiError.badRequest("Invalid brand ID");
        const brand = await Brand.findById(productData.brandId);
        if (!brand) throw ApiError.badRequest("Invalid brand");
        update.brand = brand._id;
      }
    }

    // Update basic fields
    if (productData.name) update.name = productData.name.trim();
    if (productData.description !== undefined)
      update.description = productData.description.trim();
    if (productData.sellingPrice !== undefined) update.sellingPrice = productData.sellingPrice;
    if (productData.maximumRetailPrice !== undefined)
      update.maximumRetailPrice = productData.maximumRetailPrice;
    if (productData.actualPrice !== undefined) update.actualPrice = productData.actualPrice;
    if (productData.discount !== undefined)
      update.discount = productData.discount;
    if (productData.stock !== undefined) update.stock = productData.stock;
    if (productData.warranty !== undefined)
      update.warranty = productData.warranty.trim();
    if (productData.hsnCode !== undefined)
      update.hsnCode = productData.hsnCode.trim();
    if (productData.homeDisplaySection !== undefined)
      update.homeDisplaySection = productData.homeDisplaySection.trim();

    if ((productData as any).isActive !== undefined) {
      update.isActive =
        (productData as any).isActive === "true" ||
        (productData as any).isActive === true;
    }

    // Normalize multi-fields
    if (productData.offers !== undefined)
      update.offers = toStringArray(productData.offers);
    if (productData.highlights !== undefined)
      update.highlights = toStringArray(productData.highlights);
    if (productData.sizes !== undefined)
      update.sizes = toStringArray(productData.sizes);

    if (productData.specifications !== undefined)
      update.specifications = parseJSONField(productData.specifications);

    if (productData.seo !== undefined) {
      const seo = typeof productData.seo === 'string' ? JSON.parse(productData.seo) : productData.seo;
      if (seo) {
        if (seo.title) seo.title = seo.title.substring(0, 60);
        if (seo.description) seo.description = seo.description.substring(0, 160);
      }
      update.seo = seo;
    }

    // Handle Files
    const allFiles = (req.files as Express.Multer.File[]) || [];
    const mainImageFiles = allFiles.filter(
      (f) => (f.fieldname === "images" || f.fieldname === "image") && !f.mimetype.startsWith("video/")
    );
    const thumbnailFile = allFiles.find((f) => f.fieldname === "thumbnail");
    const videoFiles = allFiles.filter(
      (f) => f.fieldname === "videos" || f.fieldname === "video" || f.mimetype.startsWith("video/")
    );

    // Update Main Images if new ones provided
    if (mainImageFiles.length > 0) {
      // logic to replace or append? Usually replace if new set provided, or appends.
      // Current logic: replace ONLY if files uploaded.
      // However, typical 'edit' flows might preserve old ones unless explicitly removed.
      // The 'add-product-modal' sends 'removedImageUrls'.
      // But existing backend logic for createProduct update was:
      // "replace ONLY if files uploaded" -> and it deleted old images.
      // We should stick to the existing behavior or improve it.
      // The frontend sends `removedImageUrls` but the backend didn't seem to use it in updateProduct previously?
      // Wait, I don't see `removedImageUrls` usage in the original code.
      // Original:
      // const oldImages = [...product.images];
      // const imagesLinks = await uploadImages(files);
      // update.images = imagesLinks;
      // await deleteImages(oldImages);
      // So it was a full replace.
      // If I want to support partial updates (keep existing, add new), I need to change frontend to send *all* needed images?
      // The frontend `add-product-modal` handles `existingImages`.
      // If I upload new files, they are separate.
      // If I want to MIX existing and new, I should:
      // 1. Keep `product.images` that are NOT in `removedImageUrls` (if supported).
      // 2. Add new `mainImageFiles`.
      // But let's stick to the previous aggressive replace if that's what it did, OR check if I can interpret "images" as *additions*?
      // Actually, the previous code ignored `removedImageUrls` from body (it wasn't in interface) and just replaced everything if `files.length > 0`.
      // This implies if you add one photo, you lose all others? That's a bad UX.
      // But I will stick to what was there unless I see `removedImageUrls` in usages.
      // The frontend DOES send `removedImageUrls` (line 241).
      // So I should implement that logic!
      const removedUrls = toStringArray(req.body.removedImageUrls);
      let currentImages = product.images;

      if (removedUrls.length > 0) {
        await deleteImages(removedUrls);
        currentImages = currentImages.filter(img => !removedUrls.includes(img.url));
      }

      if (mainImageFiles.length > 0) {
        const newLinks = await uploadImages(mainImageFiles);
        currentImages = [...currentImages, ...newLinks];
      }

      // Only update if we made changes
      if (removedUrls.length > 0 || mainImageFiles.length > 0) {
        update.images = currentImages;
      }
    } else {
      // If no new files, but we have removed images
      if (req.body.removedImageUrls) {
        const removedUrls = toStringArray(req.body.removedImageUrls);
        if (removedUrls.length > 0) {
          await deleteImages(removedUrls);
          update.images = product.images.filter(img => !removedUrls.includes(img.url));
        }
      }
    }

    // Update Thumbnail if provided
    if (thumbnailFile) {
      // Remove old thumbnail if it exists
      if ((product as any).thumbnail && (product as any).thumbnail.public_id) {
        await deleteImages([(product as any).thumbnail]);
      }
      const thumbResult = await uploadImages([thumbnailFile]);
      if (thumbResult.length > 0) {
        update.thumbnail = thumbResult[0];
      }
    }

    // Process Videos (Max 1 video allowed)
    let currentVideos = (product as any).videos || [];
    if (req.body.removedVideoUrls) {
      const removedVids = toStringArray(req.body.removedVideoUrls);
      if (removedVids.length > 0) {
        await deleteImages(removedVids);
        currentVideos = currentVideos.filter((v: any) => !removedVids.includes(v.url));
        update.videos = currentVideos;
      }
    }
    if (videoFiles.length > 0) {
      if (currentVideos.length + videoFiles.length > 1) {
        throw ApiError.badRequest(
          "Only 1 product video is allowed. Please remove the existing video before uploading a new one."
        );
      }
      const newVideoLinks = await uploadImages([videoFiles[0]]);
      update.videos = [...currentVideos, ...newVideoLinks];
    }

    // Process Colors
    if (productData.colors !== undefined) {
      // Logic for colors update is tricky. We get the FULL new list of colors.
      // Some might have existing images (url string in image field?).
      // Some might be new with `imageField`.
      const colorsRaw = parseJSONField(productData.colors); // [{name, image/imageField}]

      const processedColors = await Promise.all(
        colorsRaw.map(async (c: any) => {
          // c: { name: "Red", image: "url..." } OR { name: "Red", imageField: "color_img_..." }
          const colorObj = { name: c.name, image: c.image || "" };

          if (c.imageField) {
            // New upload
            const file = allFiles.find((f) => f.fieldname === c.imageField);
            if (file) {
              const uploaded = await uploadImages([file]);
              if (uploaded[0]) colorObj.image = uploaded[0].url;
            }
          }
          return colorObj;
        })
      );
      update.colors = processedColors;
    }

    const updatedProduct = await Product.findByIdAndUpdate(id, update, {
      new: true,
      runValidators: true,
    })
      .populate("category", "name")
      .populate("subCategory", "name")
      .populate("brand", "name");

    // Emit socket event
    emitToAdmin(SocketEvents.PRODUCT_UPDATED, {
      productId: id,
      stock: updatedProduct?.stock,
    });
    emitToAdmin(SocketEvents.DASHBOARD_UPDATE, { type: "product_updated" });

    // Auto-sync to RAG database if requested
    const shouldSyncToRag = req.body.syncToRag === 'true' || req.body.syncToRag === true;
    if (shouldSyncToRag && updatedProduct) {
      try {
        const ragService = new RAGService();
        await ragService.syncSingleProduct(String(updatedProduct._id), req.user?._id?.toString());
      } catch (ragErr: any) {
        logger.error(`Failed to auto-sync product ${updatedProduct._id} to RAG on update: ${ragErr.message}`);
      }
    }

    // Check for low stock
    if (updatedProduct && updatedProduct.stock <= LOW_STOCK_THRESHOLD) {
      emitToAdmin(SocketEvents.STOCK_LOW, {
        productId: id,
        productName: updatedProduct.name,
        stock: updatedProduct.stock,
      });
    }
    // Invalidate product caches
    await invalidateProductCaches([id, product.slug, updatedProduct?.slug], true);

    res
      .status(200)
      .json(
        ApiResponse.success(
          { product: updatedProduct },
          "Product updated successfully"
        )
      );
  }
);

export const deleteProduct = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction) => {
    const { id } = req.params;

    if (!id || !isValidObjectId(id)) {
      throw ApiError.badRequest("Invalid product ID");
    }

    const product = await Product.findById(id);

    if (!product) {
      throw ApiError.badRequest("Product not found");
    }

    await deleteImages(product.images);
    await Product.findByIdAndDelete(id);

    // Clean up RAG knowledge base document
    try {
      const ragService = new RAGService();
      await ragService.deleteProductKnowledge(id);
    } catch (e: any) {
      logger.error(`Error deleting RAG doc for product ${id}: ${e.message}`);
    }

    // Emit socket event for real-time dashboard update
    emitToAdmin(SocketEvents.PRODUCT_DELETED, { productId: id });
    emitToAdmin(SocketEvents.DASHBOARD_UPDATE, { type: 'product_deleted' });

    // Invalidate product caches
    await invalidateProductCaches([id, product.slug], true);

    res.status(200).json(ApiResponse.success(null, "Product deleted successfully"));
  }
);




export const createProductReview = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const { rating, comment, productId } = req.body;

    if (!productId || !rating) {
      throw ApiError.badRequest("Product ID and rating are required");
    }

    if (!isValidObjectId(productId)) {
      throw ApiError.badRequest("Invalid product ID");
    }

    const numRating = Number(rating);
    if (isNaN(numRating) || numRating < MIN_RATING || numRating > MAX_RATING) {
      throw ApiError.badRequest(
        `Rating must be between ${MIN_RATING} and ${MAX_RATING}`
      );
    }

    if (comment && comment.trim().length > MAX_COMMENT_LENGTH) {
      throw ApiError.badRequest(
        `Comment must be less than ${MAX_COMMENT_LENGTH} characters`
      );
    }

    // Check if user has purchased the product and it is delivered
    const order = await Order.findOne({
      user: req.user!._id,
      "orderItems.product": productId,
      orderStatus: "Delivered",
    });

    if (!order) {
      throw ApiError.badRequest(
        "You can only review products you have purchased and received."
      );
    }

    const product = await Product.findById(productId);

    if (!product) {
      throw ApiError.notFound("Product not found");
    }

    // Handle File Uploads (Images and Videos)
    const images: any[] = [];
    const videos: any[] = [];
    const files = req.files as any[];

    if (files && files.length > 0) {
      for (const file of files) {
        const result = await uploadOnCloudinary(file.path, {
          folder: `ecommerce/reviews/${productId}`,
          resource_type: "auto"
        });
        if (result) {
          const media = { public_id: result.public_id, url: result.secure_url };
          if (file.mimetype.startsWith("video/")) {
            videos.push(media);
          } else {
            images.push(media);
          }
        }
      }
    }

    const review = {
      user: req.user!._id,
      name: req.user!.name,
      rating: numRating,
      comment: comment?.trim() || "",
      images,
      videos,
    };

    const existingReviewIndex = product.reviews.findIndex(
      (rev: any) => rev.user && rev.user.toString() === req.user!._id.toString()
    );

    if (existingReviewIndex !== -1) {
      // Cleanup old media if new media is provided
      if (images.length > 0 || videos.length > 0) {
        const oldReview = product.reviews[existingReviewIndex] as any;
        const oldMedia = [...(oldReview.images || []), ...(oldReview.videos || [])];
        for (const media of oldMedia) {
          if (media.public_id) await deleteFromCloudinary(media.public_id);
        }
      }

      const review = product.reviews[existingReviewIndex] as any;
      review.rating = numRating;
      review.comment = comment?.trim() || "";
      if (images.length > 0) review.images = images;
      if (videos.length > 0) review.videos = videos;
    } else {
      product.reviews.push(review as any);
    }

    // Update ratings object
    product.ratings = {
      average: calculateAverageRating(product.reviews as any),
      count: product.reviews.length,
    };

    await product.save({ validateBeforeSave: false });
    await invalidateProductCaches([productId, product.slug]);

    res.status(200).json(ApiResponse.success(
      null,
      existingReviewIndex !== -1
        ? "Review updated successfully"
        : "Thank you for your feedback"
    ));
  }
);

export const getUserReviews = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const userId = req.user?._id;

    if (!userId) {
      throw ApiError.unauthorized("User not authenticated");
    }

    // Find all products that have reviews by this user

    const products = await Product.find({
      "reviews.user": userId,
    }).select("name images reviews");


    const userReviews: any[] = [];

    products.forEach((product) => {
      const review = product.reviews.find(
        (rev: any) => rev.user && rev.user.toString() === userId.toString()
      );

      if (review) {
        userReviews.push({
          _id: review._id,
          rating: review.rating,
          comment: review.comment,
          productId: product._id,
          productName: product.name,
          productImage: product.images[0]?.url || "",
          createdAt: (review as any).createdAt || new Date(),
        });
      }
    });

    res.status(200).json(
      ApiResponse.success(
        { reviews: userReviews, count: userReviews.length },
        "User reviews retrieved successfully"
      )
    );
  }
);

export const getProductReviews = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction) => {
    const { id, rating } = req.query;

    if (!id || typeof id !== "string" || !isValidObjectId(id)) {
      throw ApiError.badRequest("Invalid product ID");
    }

    const product = await Product.findById(id).select("reviews");

    if (!product) {
      throw ApiError.badRequest("Product not found");
    }

    let filteredReviews = product.reviews as any[];
    if (rating) {
      const numRating = Number(rating);
      if (!isNaN(numRating)) {
        filteredReviews = filteredReviews.filter((rev) => rev.rating === numRating);
      }
    }

    res.status(200).json(
      ApiResponse.success(
        {
          reviews: filteredReviews,
          count: filteredReviews.length,
          totalReviewsCount: product.reviews.length,
        })
    );
  }
);

export const deleteReview = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const { productId, id } = req.query;

    if (
      !productId ||
      !id ||
      typeof productId !== "string" ||
      typeof id !== "string"
    ) {
      throw ApiError.badRequest("Product ID and review ID are required");
    }

    if (!isValidObjectId(productId) || !isValidObjectId(id)) {
      throw ApiError.badRequest("Invalid ID format");
    }

    const product = await Product.findById(productId);

    if (!product) {
      throw ApiError.notFound("Product not found");
    }

    const reviewToDelete = product.reviews.find(
      (rev: any) => rev._id.toString() === id
    ) as any;

    if (!reviewToDelete) {
      throw ApiError.notFound("Review not found");
    }

    const isOwner = reviewToDelete.user?.toString() === req.user?._id.toString();
    const isAdmin = req.user?.role === "admin";

    if (!isOwner && !isAdmin) {
      throw ApiError.forbidden("Not authorized to delete this review");
    }

    const reviews = product.reviews.filter(
      (rev: any) => rev._id.toString() !== id
    );

    const average = calculateAverageRating(reviews as any);
    const count = reviews.length;

    await Product.findByIdAndUpdate(
      productId,
      {
        reviews,
        ratings: {
          average,
          count,
        },
      },
      {
        new: true,
        runValidators: true,
      }
    );

    await invalidateProductCaches([productId, product.slug]);

    res.status(200).json(ApiResponse.success(null, "Review deleted successfully"));
  }
);

export const addToRecentlyViewed = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const { productId } = req.body;

    if (!productId) {
      throw ApiError.badRequest("Product ID is required");
    }

    const userId = req.user!._id;

    // 1. Remove if exists to move to top (Atomic Pull)
    await User.findByIdAndUpdate(userId, {
      $pull: { recentlyViewed: productId }
    });

    // 2. Add to front and limit to 10 items (Atomic Push with positioning and slicing)
    await User.findByIdAndUpdate(userId, {
      $push: {
        recentlyViewed: {
          $each: [productId],
          $position: 0,
          $slice: 10
        }
      }
    });

    res.status(200).json(ApiResponse.success(null, "Added to recently viewed"));
  }
);

export const getRecentlyViewedProducts = asyncHandler(
  async (req: AuthRequest, res: Response, _next: NextFunction) => {
    const user = await User.findById(req.user!._id).populate("recentlyViewed");

    if (!user) {
      throw ApiError.notFound("User not found");
    }

    res.status(200).json(ApiResponse.success(user.recentlyViewed));
  }
);
