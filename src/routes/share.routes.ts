import express from 'express';
import {
    // Share Link APIs
    createShareLink,
    resolveShareLink,
    getMyShareLinks,
    deactivateShareLink,
    // Commission
    processCommission,
    releasePendingCommission,
    // Wallet APIs
    getMyWallet,
    getWalletTransactions,
    setWalletPin,
    verifyWalletPin,
    // Leaderboard
    getLeaderboard,
    getMyShareStats,
    getMyReferredOrders,
    // Contest APIs
    createContest,
    getContests,
    getContestLeaderboard,
    updateContest,
    completeContest,
    getContestDrawPreview,
    // Admin APIs
    getAdminOverview,
    getAdminWallets,
    toggleWalletFreeze,
    adminWalletAdjust,
    getAdminTransactions,
} from '../controllers/share.controller';
import { protect, restrictTo } from '../middleware/auth.middleware';
import { shareRateLimiter } from '../middleware/rateLimiter.middleware';
import { validate } from '../middleware/validate.middleware';
import {
    createShareLinkValidator,
    processCommissionValidator,
    setWalletPinValidator,
    verifyPinValidator,
    createContestValidator,
    adminWalletAdjustValidator,
} from '../validators/shareValidator';

const router = express.Router();

// ───────── Public Routes ─────────
router.get('/link/:code', resolveShareLink);           // Resolve share link (track click)
router.get('/leaderboard', getLeaderboard);            // Global leaderboard
router.get('/contests', getContests);                  // Active contests
router.get('/contest/:id/leaderboard', getContestLeaderboard); // Contest leaderboard

// ───────── Protected Routes (logged-in users) ─────────
router.use(protect);

// Share Links
router.post('/link', shareRateLimiter, createShareLinkValidator, validate, createShareLink);  // Create share link
router.get('/my-links', getMyShareLinks);                  // My share links
router.delete('/link/:id', deactivateShareLink);           // Deactivate link
router.get('/my-stats', getMyShareStats);                  // My share stats
router.get('/my-referrals', getMyReferredOrders);          // Referred orders with return policy countdown & leaderboard status

// Wallet
router.get('/wallet', getMyWallet);                        // Get wallet
router.get('/wallet/transactions', getWalletTransactions); // Transaction history
router.post('/wallet/set-pin', setWalletPinValidator, validate, setWalletPin);              // Set/update PIN
router.post('/wallet/verify-pin', verifyPinValidator, validate, verifyWalletPin);        // Verify PIN

// ───────── Admin Routes ─────────
router.use(restrictTo('admin'));

// Commission management
router.post('/process-commission', processCommissionValidator, validate, processCommission);     // Process commission
router.post('/release-pending', releasePendingCommission); // Release pending commissions

// Contest management
router.post('/contest', createContestValidator, validate, createContest);                    // Create contest
router.put('/contest/:id', updateContest);                 // Update contest
router.get('/contest/:id/draw-preview', getContestDrawPreview); // Live ticket pool & win odds preview
router.post('/contest/:id/complete', completeContest);     // Complete & 1-Click pick winners

// Admin dashboards
router.get('/admin/overview', getAdminOverview);            // System overview
router.get('/admin/wallets', getAdminWallets);              // All wallets
router.get('/admin/transactions', getAdminTransactions);    // All transactions
router.post('/admin/wallet/:userId/freeze', toggleWalletFreeze);  // Freeze/unfreeze
router.post('/admin/wallet/:userId/adjust', adminWalletAdjustValidator, validate, adminWalletAdjust);   // Credit/debit

export default router;
