import ApiError from "../../../src/utils/apiError";

describe("Product Video Validation Unit Tests", () => {
  const MAX_VIDEO_SIZE = 50 * 1024 * 1024; // 50MB
  const ALLOWED_VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime", "video/x-matroska"];

  const validateProductVideosForCreate = (videoFiles: Array<{ fieldname: string; mimetype: string; size: number }>) => {
    if (videoFiles.length > 1) {
      throw ApiError.badRequest("Only 1 product video is allowed");
    }
    for (const f of videoFiles) {
      if (!ALLOWED_VIDEO_TYPES.includes(f.mimetype) && !f.mimetype.startsWith("video/")) {
        throw ApiError.badRequest("Invalid video format");
      }
      if (f.size > MAX_VIDEO_SIZE) {
        throw ApiError.badRequest("Video size exceeds 50MB limit");
      }
    }
    return true;
  };

  const validateProductVideosForUpdate = (
    currentVideos: Array<{ url: string }>,
    removedVideoUrls: string[],
    newVideoFiles: Array<{ fieldname: string; mimetype: string; size: number }>
  ) => {
    const remainingVideos = currentVideos.filter(v => !removedVideoUrls.includes(v.url));
    if (remainingVideos.length + newVideoFiles.length > 1) {
      throw ApiError.badRequest(
        "Only 1 product video is allowed. Please remove the existing video before uploading a new one."
      );
    }
    for (const f of newVideoFiles) {
      if (!ALLOWED_VIDEO_TYPES.includes(f.mimetype) && !f.mimetype.startsWith("video/")) {
        throw ApiError.badRequest("Invalid video format");
      }
      if (f.size > MAX_VIDEO_SIZE) {
        throw ApiError.badRequest("Video size exceeds 50MB limit");
      }
    }
    return true;
  };

  describe("Create Product Video Validation", () => {
    it("allows product creation with 0 videos", () => {
      expect(() => validateProductVideosForCreate([])).not.toThrow();
    });

    it("allows product creation with exactly 1 valid video", () => {
      const singleVideo = [
        { fieldname: "videos", mimetype: "video/mp4", size: 20 * 1024 * 1024 }
      ];
      expect(() => validateProductVideosForCreate(singleVideo)).not.toThrow();
    });

    it("throws ApiError when attempting to upload more than 1 video on creation", () => {
      const multipleVideos = [
        { fieldname: "videos", mimetype: "video/mp4", size: 10 * 1024 * 1024 },
        { fieldname: "videos", mimetype: "video/webm", size: 15 * 1024 * 1024 }
      ];
      expect(() => validateProductVideosForCreate(multipleVideos)).toThrow("Only 1 product video is allowed");
    });

    it("rejects videos exceeding the 50MB size limit", () => {
      const oversizedVideo = [
        { fieldname: "videos", mimetype: "video/mp4", size: 55 * 1024 * 1024 }
      ];
      expect(() => validateProductVideosForCreate(oversizedVideo)).toThrow("Video size exceeds 50MB limit");
    });
  });

  describe("Update Product Video Validation", () => {
    it("allows updating without adding or changing videos", () => {
      const existingVideos = [{ url: "https://cloudinary.com/vid1.mp4" }];
      expect(() => validateProductVideosForUpdate(existingVideos, [], [])).not.toThrow();
    });

    it("allows replacing an existing video when old video is marked as removed", () => {
      const existingVideos = [{ url: "https://cloudinary.com/old_vid.mp4" }];
      const removedUrls = ["https://cloudinary.com/old_vid.mp4"];
      const newVideos = [{ fieldname: "videos", mimetype: "video/mp4", size: 25 * 1024 * 1024 }];

      expect(() => validateProductVideosForUpdate(existingVideos, removedUrls, newVideos)).not.toThrow();
    });

    it("throws ApiError when attempting to add a new video while an existing video is already present", () => {
      const existingVideos = [{ url: "https://cloudinary.com/existing_vid.mp4" }];
      const removedUrls: string[] = [];
      const newVideos = [{ fieldname: "videos", mimetype: "video/mp4", size: 15 * 1024 * 1024 }];

      expect(() => validateProductVideosForUpdate(existingVideos, removedUrls, newVideos)).toThrow(
        "Only 1 product video is allowed. Please remove the existing video before uploading a new one."
      );
    });

    it("throws ApiError when uploading multiple new videos on update", () => {
      const existingVideos: Array<{ url: string }> = [];
      const newVideos = [
        { fieldname: "videos", mimetype: "video/mp4", size: 10 * 1024 * 1024 },
        { fieldname: "videos", mimetype: "video/webm", size: 12 * 1024 * 1024 }
      ];

      expect(() => validateProductVideosForUpdate(existingVideos, [], newVideos)).toThrow(
        "Only 1 product video is allowed. Please remove the existing video before uploading a new one."
      );
    });
  });
});
