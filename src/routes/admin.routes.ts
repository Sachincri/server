import express from "express";
import {
  getAdminDashboard,
  getProductAnalytics,
  getCustomerAnalytics,
  getAllUsers,
  getUserDetails,
  updateUserRole,
  deleteUser,
  bulkUpdateUsers,
} from "../controllers/admin.controller";
// import { getGoogleAnalyticsReport } from "../controllers/analytics.controller"; // Added import
import { getAnalyticsOverview } from "../controllers/analytics.controller";
import { getSettings, updateSettings, resetSettings } from "../controllers/settings.controller";
import { protect, restrictTo } from "../middleware/auth.middleware";
import { getAdminProducts } from "../controllers/product.controller";
import { getAllOrders, getOrderStats, updateOrderStatus, deleteOrder, getOrderTracking, bulkUpdateOrders } from "../controllers/order.controller";


const router = express.Router();

router.use(protect);

router.get("/product/details", restrictTo("seller", "admin"), getAdminProducts)

router.use(restrictTo("admin"));

router.get("/dashboard", getAdminDashboard);
router.get("/analytics/overview", getAnalyticsOverview);
router.get("/analytics/products", getProductAnalytics);
router.get("/analytics/customers", getCustomerAnalytics);
// router.get("/analytics/google", getGoogleAnalyticsReport); // Added Route
router.get("/orders", getAllOrders)
router.get("/order/status", getOrderStats)

// User management
router.get("/users", getAllUsers);
router.get("/user/:id", getUserDetails);
router.put("/user/:id", updateUserRole);
router.delete("/user/:id", deleteUser);
router.post("/users/bulk-action", bulkUpdateUsers);

// Settings management
router.get("/settings", getSettings);
router.put("/settings", updateSettings);
router.post("/settings/reset", resetSettings);

// Order management
router.get("/order/:id/tracking", getOrderTracking);
router.put("/order/:id", updateOrderStatus);
router.delete("/order/:id", deleteOrder);
router.post("/orders/bulk-action", bulkUpdateOrders);

export default router;

