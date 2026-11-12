import express from 'express';
import {
    submitRequest,
    getMyRequests,
    getAllRequests,
    getRequestById,
    updateRequestStatus,
    replyToRequest,
} from '../controllers/support.controller';
import { protect, restrictTo } from '../middleware/auth.middleware';
import { contactLimiter } from '../middleware/rateLimiter.middleware';

const router = express.Router();

// Apply protection to all routes
router.use(protect);

router.post('/request', contactLimiter, submitRequest);
router.get('/my-requests', getMyRequests);

// Admin-only listing
router.get('/all-requests', restrictTo('admin'), getAllRequests);

// Single ticket details & reply (Accessible by owner or admin)
router.get('/:id', getRequestById);
router.post('/:id/reply', replyToRequest);

// Admin-only status/priority update
router.patch('/:id', restrictTo('admin'), updateRequestStatus);

export default router;
