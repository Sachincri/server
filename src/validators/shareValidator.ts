import { body, param, query } from 'express-validator';

export const createShareLinkValidator = [
    body('productId')
        .optional()
        .isMongoId()
        .withMessage('Invalid product ID'),
    body('type')
        .optional()
        .isIn(['product', 'store'])
        .withMessage('Type must be product or store'),
    body('customCode')
        .optional()
        .isString()
        .trim()
        .matches(/^[A-Za-z0-9_-]{3,20}$/)
        .withMessage('Custom code must be 3-20 alphanumeric characters'),
];

export const resolveShareLinkValidator = [
    param('code')
        .isString()
        .isLength({ min: 4, max: 20 })
        .withMessage('Invalid share code'),
];

export const processCommissionValidator = [
    body('orderId')
        .isMongoId()
        .withMessage('Invalid order ID'),
    body('shareCode')
        .isString()
        .notEmpty()
        .withMessage('Share code is required'),
];

export const setWalletPinValidator = [
    body('pin')
        .isString()
        .matches(/^\d{4}$/)
        .withMessage('PIN must be exactly 4 digits'),
    body('currentPin')
        .optional()
        .isString()
        .matches(/^\d{4}$/)
        .withMessage('Current PIN must be 4 digits'),
];

export const verifyPinValidator = [
    body('pin')
        .isString()
        .matches(/^\d{4}$/)
        .withMessage('PIN must be exactly 4 digits'),
];

export const createContestValidator = [
    body('title')
        .isString()
        .trim()
        .isLength({ min: 3, max: 200 })
        .withMessage('Title must be 3-200 characters'),
    body('description')
        .optional()
        .isString()
        .isLength({ max: 2000 }),
    body('targetOrders')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Target orders must be at least 1'),
    body('minPurchaseAmount')
        .optional()
        .isFloat({ min: 0 })
        .withMessage('Minimum purchase amount must be non-negative'),
    body('winnerCount')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Winner count must be at least 1'),
    body('prizes')
        .optional()
        .isArray()
        .withMessage('Prizes must be an array'),
    body('prizeType')
        .optional()
        .isIn(['fixed', 'percentage'])
        .withMessage('Prize type must be fixed or percentage'),
    body('prizeAmount')
        .optional()
        .isFloat({ min: 0 })
        .withMessage('Prize amount must be non-negative'),
    body('startDate')
        .isISO8601()
        .withMessage('Valid start date is required'),
    body('endDate')
        .isISO8601()
        .withMessage('Valid end date is required'),
];

export const adminWalletAdjustValidator = [
    param('userId')
        .isMongoId()
        .withMessage('Invalid user ID'),
    body('amount')
        .isFloat({ min: 0.01 })
        .withMessage('Amount must be positive'),
    body('type')
        .isIn(['admin_credit', 'admin_debit', 'credit', 'debit'])
        .withMessage('Type must be credit or debit'),
    body('description')
        .optional()
        .isString()
        .isLength({ max: 500 }),
];

export const leaderboardQueryValidator = [
    query('limit')
        .optional()
        .isInt({ min: 1, max: 100 })
        .withMessage('Limit must be 1-100'),
    query('period')
        .optional()
        .isIn(['all', 'month', 'week'])
        .withMessage('Period must be all, month, or week'),
];
