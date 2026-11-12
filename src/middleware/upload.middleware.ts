import multer, { FileFilterCallback } from "multer";
import { Request, Response, NextFunction } from "express";
import path from "path";
import fs from "fs";

// Ensure upload directory exists
const UPLOAD_DIR = path.join(__dirname, "../../tmp");
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// Validate media types (images and videos)
const mediaFileFilter = (
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback
) => {
  const allowedTypes = /jpeg|jpg|png|webp|mp4|webm|mkv|mov/;
  const extName = allowedTypes.test(
    path.extname(file.originalname).toLowerCase()
  );
  const mimeType = /image|video/.test(file.mimetype);

  if (extName && mimeType) {
    cb(null, true);
  } else {
    cb(new Error("Only images (jpeg, jpg, png, webp) and videos (mp4, webm, mkv, mov) are allowed"));
  }
};

// Configure Multer storage
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname);
    cb(null, `${file.fieldname}-${uniqueSuffix}${ext}`);
  },
});

const upload = multer({
  storage,
  fileFilter: mediaFileFilter,
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB per file
    files: 12,
    fields: 100,
    parts: 120,
  },
});

// Middleware to clean up uploaded files on response completion
export const cleanupUploads = (req: Request, res: Response, next: NextFunction) => {
  res.on("finish", async () => {
    try {
      if (req.file) {
        await fs.promises.unlink(req.file.path).catch(() => undefined);
      }
      if (req.files) {
        if (Array.isArray(req.files)) {
          await Promise.all(
            req.files.map((file: any) =>
              fs.promises.unlink(file.path).catch(() => undefined)
            )
          );
        } else {
          const fileFields = Object.values(req.files);
          for (const files of fileFields) {
            if (Array.isArray(files)) {
              await Promise.all(
                files.map((file: any) =>
                  fs.promises.unlink(file.path).catch(() => undefined)
                )
              );
            }
          }
        }
      }
    } catch (error) {
      console.error("Error during request files cleanup:", error);
    }
  });
  next();
};

export default upload;
