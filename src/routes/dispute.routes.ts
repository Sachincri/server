import express from 'express';
import {
  createDisputeClaim,
  getMyDisputes,
  getDisputeById,
  getAdminDisputes,
  uploadAdminEvidence,
  runAiReview,
  resolveDispute,
} from '../controllers/dispute.controller';
import { protect, restrictTo } from '../middleware/auth.middleware';
import upload from '../middleware/upload.middleware';

const router = express.Router();

// All dispute routes require login
router.use(protect);

// ───────── User Endpoints ─────────
router.post('/', upload.any(), createDisputeClaim); // Create claim with photos & unboxing video
router.get('/my-claims', getMyDisputes);           // List customer's own claims
router.get('/:id', getDisputeById);                // Claim details (Customer or Admin)

// ───────── Admin Endpoints ─────────
router.use(restrictTo('admin'));

router.get('/admin/all', getAdminDisputes);                                    // All claims for admin dashboard
router.post('/admin/:id/upload-evidence', upload.any(), uploadAdminEvidence); // Upload warehouse packing proofs & auto-analyze
router.post('/admin/:id/trigger-ai-review', runAiReview);                     // Re-run AI analysis
router.post('/admin/:id/resolve', resolveDispute);                            // Execute final verdict (Refund, Replace, Reject)

export default router;

