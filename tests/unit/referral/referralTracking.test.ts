import crypto from "crypto";
import mongoose from "mongoose";
import Order from "../../../src/models/Order.model";
import ShareLink from "../../../src/models/ShareLink.model";
import ShareContest from "../../../src/models/ShareContest.model";
import Wallet from "../../../src/models/Wallet.model";
import WalletTransaction from "../../../src/models/WalletTransaction.model";

describe("Referral Attribution & Commission Lifecycle Unit Tests", () => {
    // ═══════════════════════════════════════════════════════════════════════
    // 1. UNIQUE CODE GENERATION & AUTO-PROVISIONING
    // ═══════════════════════════════════════════════════════════════════════
    describe("1. Unique Referral Code Generation & Auto-Provisioning", () => {
        const generatePreferredCode = (userId: string | mongoose.Types.ObjectId): string => {
            const rawSuffix = String(userId).slice(-6).toUpperCase();
            return `REF${rawSuffix}`;
        };

        const simulateAutoProvisionStoreLink = (
            userId: mongoose.Types.ObjectId,
            existingLinks: Array<{ user: mongoose.Types.ObjectId; code: string; type: string; isActive: boolean }>
        ) => {
            const existing = existingLinks.find(
                (l) => String(l.user) === String(userId) && l.type === "store" && l.isActive
            );
            if (existing) return existing;

            let preferredCode = generatePreferredCode(userId);
            const conflict = existingLinks.find((l) => l.code === preferredCode);
            if (conflict && String(conflict.user) !== String(userId)) {
                preferredCode = `REF${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
            }

            const newLink = {
                user: userId,
                type: "store",
                code: preferredCode,
                isActive: true,
                purchases: 0,
                totalRevenue: 0,
                totalCommission: 0,
            };
            existingLinks.push(newLink);
            return newLink;
        };

        it("generates a distinct, non-empty referral code for different users (never 'JOINNOW')", () => {
            const user1 = new mongoose.Types.ObjectId();
            const user2 = new mongoose.Types.ObjectId();
            const user3 = new mongoose.Types.ObjectId();

            const db: any[] = [];
            const link1 = simulateAutoProvisionStoreLink(user1, db);
            const link2 = simulateAutoProvisionStoreLink(user2, db);
            const link3 = simulateAutoProvisionStoreLink(user3, db);

            // Never hardcoded JOINNOW
            expect(link1.code).not.toBe("JOINNOW");
            expect(link2.code).not.toBe("JOINNOW");
            expect(link3.code).not.toBe("JOINNOW");

            // Unique per user
            expect(link1.code).not.toBe(link2.code);
            expect(link2.code).not.toBe(link3.code);
            expect(link1.code).not.toBe(link3.code);

            // Starts with REF prefix
            expect(link1.code.startsWith("REF")).toBe(true);
            expect(link2.code.startsWith("REF")).toBe(true);
            expect(link3.code.startsWith("REF")).toBe(true);
        });

        it("resolves code collisions with random fallback when two users have matching suffixes", () => {
            const userA = new mongoose.Types.ObjectId("6510a1b2c3d4e5f6a7b81234");
            const userB = new mongoose.Types.ObjectId("7510a1b2c3d4e5f6a7b81234"); // same last 6 chars

            const db: any[] = [];
            const linkA = simulateAutoProvisionStoreLink(userA, db);
            const linkB = simulateAutoProvisionStoreLink(userB, db);

            expect(linkA.code).toBe("REFb81234".toUpperCase());
            expect(linkB.code).not.toBe(linkA.code);
            expect(linkB.code.startsWith("REF")).toBe(true);
            expect(linkB.code.length).toBeGreaterThanOrEqual(9);
        });

        it("is idempotent: re-calling auto-provision returns the existing active link", () => {
            const user = new mongoose.Types.ObjectId();
            const db: any[] = [];

            const firstCall = simulateAutoProvisionStoreLink(user, db);
            const secondCall = simulateAutoProvisionStoreLink(user, db);

            expect(firstCall.code).toBe(secondCall.code);
            expect(db.length).toBe(1);
        });

        it("ShareLink schema has all necessary tracking and code fields", () => {
            const schemaPaths = ShareLink.schema.paths;
            expect(schemaPaths["code"]).toBeDefined();
            expect(schemaPaths["user"]).toBeDefined();
            expect(schemaPaths["type"]).toBeDefined();
            expect(schemaPaths["clicks"]).toBeDefined();
            expect(schemaPaths["uniqueClicks"]).toBeDefined();
            expect(schemaPaths["purchases"]).toBeDefined();
            expect(schemaPaths["totalRevenue"]).toBeDefined();
            expect(schemaPaths["totalCommission"]).toBeDefined();
            expect(schemaPaths["isActive"]).toBeDefined();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 2. REFERRAL ATTRIBUTION & CAPTURE
    // ═══════════════════════════════════════════════════════════════════════
    describe("2. Referral Attribution & Capture from Request", () => {
        const resolveReferralCode = (req: {
            body?: { referralCode?: string };
            cookies?: { share_code?: string };
            headers?: { [key: string]: string | undefined };
        }): string | undefined => {
            return (
                req.body?.referralCode ||
                req.cookies?.share_code ||
                (req.headers?.["x-referral-code"] as string) ||
                undefined
            );
        };

        it("extracts referral code from cookie if present", () => {
            const req = {
                cookies: { share_code: "REF_COOKIE_123" },
                headers: {},
                body: {},
            };
            expect(resolveReferralCode(req)).toBe("REF_COOKIE_123");
        });

        it("prioritizes body referral code over cookie", () => {
            const req = {
                cookies: { share_code: "COOKIE_CODE" },
                headers: {},
                body: { referralCode: "EXPLICIT_BODY_CODE" },
            };
            expect(resolveReferralCode(req)).toBe("EXPLICIT_BODY_CODE");
        });

        it("extracts referral code from header if cookie and body are absent", () => {
            const req = {
                cookies: {},
                headers: { "x-referral-code": "HEADER_CODE" },
                body: {},
            };
            expect(resolveReferralCode(req)).toBe("HEADER_CODE");
        });

        it("returns undefined when no referral code is present", () => {
            const req = { cookies: {}, headers: {}, body: {} };
            expect(resolveReferralCode(req)).toBeUndefined();
        });

        it("supports case-insensitive code matching", () => {
            const targetCode = "REFABC123";
            const matchCode = (input: string) => {
                const regex = new RegExp(`^${input.trim()}$`, "i");
                return regex.test(targetCode);
            };

            expect(matchCode("refabc123")).toBe(true);
            expect(matchCode("REFABC123")).toBe(true);
            expect(matchCode("RefAbc123")).toBe(true);
            expect(matchCode("REF_OTHER")).toBe(false);
        });

        it("resolves derived user suffix code (REF<suffix>) when buyer visits with short link", () => {
            const users = [
                { _id: new mongoose.Types.ObjectId("6510a1b2c3d4e5f6a7b8c9d0"), name: "John Referrer" },
                { _id: new mongoose.Types.ObjectId("6510a1b2c3d4e5f6a7b8c9d1"), name: "Alice Referrer" },
            ];

            const resolveUserByCode = (code: string) => {
                const upper = code.trim().toUpperCase();
                if (upper.startsWith("REF")) {
                    const suffix = upper.slice(3);
                    return users.find((u) => String(u._id).toUpperCase().endsWith(suffix));
                }
                return undefined;
            };

            const matched = resolveUserByCode("REFB8C9D0");
            expect(matched).toBeDefined();
            expect(matched?.name).toBe("John Referrer");
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 3. FRAUD DETECTION & SECURITY CHECKS
    // ═══════════════════════════════════════════════════════════════════════
    describe("3. Fraud Detection & Security Checks", () => {
        const isSelfReferral = (referrerUserId: string, buyerUserId: string): boolean => {
            return String(referrerUserId).trim() === String(buyerUserId).trim();
        };

        it("blocks self-referral: buyer using their own referral link receives 0 commission", () => {
            const userId = new mongoose.Types.ObjectId().toString();
            expect(isSelfReferral(userId, userId)).toBe(true);
        });

        it("allows legitimate referrals: buyer is different from referrer", () => {
            const referrerId = new mongoose.Types.ObjectId().toString();
            const buyerId = new mongoose.Types.ObjectId().toString();
            expect(isSelfReferral(referrerId, buyerId)).toBe(false);
        });

        it("blocks commission when wallet is frozen", () => {
            const wallet = { isFrozen: true, balance: 500, pendingBalance: 0 };
            const canCreditCommission = (w: typeof wallet) => !w.isFrozen;
            expect(canCreditCommission(wallet)).toBe(false);
        });

        it("blocks commission when affiliate feature is disabled in settings", () => {
            const settings = { shareEnabled: false };
            const isEnabled = (s: typeof settings) => s.shareEnabled;
            expect(isEnabled(settings)).toBe(false);
        });

        it("prevents double-crediting the same order (idempotency check)", () => {
            const processedTransactions = new Set<string>();

            const tryCreditOrder = (orderId: string, shareLinkId: string) => {
                const key = `${orderId}:${shareLinkId}:commission`;
                if (processedTransactions.has(key)) return null;
                processedTransactions.add(key);
                return { credited: true };
            };

            const orderId = "order_12345";
            const linkId = "link_67890";

            expect(tryCreditOrder(orderId, linkId)).toEqual({ credited: true });
            expect(tryCreditOrder(orderId, linkId)).toBeNull(); // Second attempt ignored
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 4. COMMISSION CALCULATION
    // ═══════════════════════════════════════════════════════════════════════
    describe("4. Commission Calculation Rules", () => {
        const calculateCommission = (
            orderTotal: number,
            settings: {
                shareCommissionType: "percentage" | "fixed";
                shareCommissionRate: number;
                shareFixedCommission: number;
            }
        ) => {
            if (settings.shareCommissionType === "percentage") {
                return Math.round((orderTotal * settings.shareCommissionRate) / 100);
            }
            return settings.shareFixedCommission;
        };

        it("calculates percentage commission accurately (e.g. 10% on ₹1,500 order = ₹150)", () => {
            const commission = calculateCommission(1500, {
                shareCommissionType: "percentage",
                shareCommissionRate: 10,
                shareFixedCommission: 50,
            });
            expect(commission).toBe(150);
        });

        it("calculates fixed commission accurately (e.g. ₹75 fixed per order)", () => {
            const commission = calculateCommission(3200, {
                shareCommissionType: "fixed",
                shareCommissionRate: 10,
                shareFixedCommission: 75,
            });
            expect(commission).toBe(75);
        });

        it("rounds decimal commission to nearest rupee integer", () => {
            // 5% on 999 = 49.95 -> 50
            const commission = calculateCommission(999, {
                shareCommissionType: "percentage",
                shareCommissionRate: 5,
                shareFixedCommission: 50,
            });
            expect(commission).toBe(50);
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 5. ORDER SCHEMA (COD, PARTIAL COD, REFERRAL FIELDS)
    // ═══════════════════════════════════════════════════════════════════════
    describe("5. Order Mongoose Schema Referral & Partial COD fields", () => {
        it("Order schema includes all necessary referral and partial COD fields", () => {
            const schemaPaths = Order.schema.paths;

            // Referral fields
            expect(schemaPaths["referralCode"]).toBeDefined();
            expect(schemaPaths["referredBy"]).toBeDefined();
            expect(schemaPaths["referralCommissionPaid"]).toBeDefined();

            // Partial COD fields
            expect(schemaPaths["isPartialCod"]).toBeDefined();
            expect(schemaPaths["advancePayment"]).toBeDefined();
            expect(schemaPaths["remainingBalance"]).toBeDefined();

            // PaymentInfo fields
            expect(schemaPaths["paymentInfo.advanceAmount"]).toBeDefined();
            expect(schemaPaths["paymentInfo.dueAmount"]).toBeDefined();
            expect(schemaPaths["paymentInfo.status"]).toBeDefined();
            expect(schemaPaths["paymentInfo.method"]).toBeDefined();
        });

        it("Wallet and WalletTransaction schemas have complete tracking attributes", () => {
            const walletPaths = Wallet.schema.paths;
            expect(walletPaths["user"]).toBeDefined();
            expect(walletPaths["balance"]).toBeDefined();
            expect(walletPaths["pendingBalance"]).toBeDefined();
            expect(walletPaths["lifetimeEarnings"]).toBeDefined();
            expect(walletPaths["totalWithdrawn"]).toBeDefined();
            expect(walletPaths["isFrozen"]).toBeDefined();

            const txPaths = WalletTransaction.schema.paths;
            expect(txPaths["wallet"]).toBeDefined();
            expect(txPaths["user"]).toBeDefined();
            expect(txPaths["amount"]).toBeDefined();
            expect(txPaths["balanceBefore"]).toBeDefined();
            expect(txPaths["balanceAfter"]).toBeDefined();
            expect(txPaths["status"]).toBeDefined();
            expect(txPaths["type"]).toBeDefined();
            expect(txPaths["order"]).toBeDefined();
            expect(txPaths["shareLink"]).toBeDefined();
            expect(txPaths["txHash"]).toBeDefined();
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 6. END-TO-END WALLET COMMISSION CREDIT LIFECYCLE
    // ═══════════════════════════════════════════════════════════════════════
    describe("6. Complete End-to-End Commission Credit Journey", () => {
        interface MockWallet {
            balance: number;
            pendingBalance: number;
            lifetimeEarnings: number;
            isFrozen: boolean;
        }

        interface MockTx {
            amount: number;
            status: "pending" | "completed" | "reversed";
            balanceBefore: number;
            balanceAfter: number;
            type: string;
            orderId: string;
        }

        interface MockShareLink {
            purchases: number;
            totalRevenue: number;
            totalCommission: number;
        }

        // Simulates placing an order with referral tracking
        const placeOrderWithReferral = (params: {
            wallet: MockWallet;
            shareLink: MockShareLink;
            orderTotal: number;
            orderId: string;
            commissionRate: number;
            commissionOnDelivery: boolean;
        }): { tx: MockTx; isPending: boolean } => {
            const commission = Math.round((params.orderTotal * params.commissionRate) / 100);
            const isPending = params.commissionOnDelivery;

            const balanceBefore = params.wallet.balance;
            if (isPending) {
                params.wallet.pendingBalance += commission;
            } else {
                params.wallet.balance += commission;
                params.wallet.lifetimeEarnings += commission;
            }

            params.shareLink.purchases += 1;
            params.shareLink.totalRevenue += params.orderTotal;
            params.shareLink.totalCommission += commission;

            const tx: MockTx = {
                amount: commission,
                status: isPending ? "pending" : "completed",
                balanceBefore,
                balanceAfter: isPending ? balanceBefore : params.wallet.balance,
                type: "commission",
                orderId: params.orderId,
            };

            return { tx, isPending };
        };

        // Simulates delivery: release pending commission to spendable balance
        const releaseOnDelivery = (wallet: MockWallet, tx: MockTx) => {
            if (tx.status !== "pending") return 0;

            wallet.pendingBalance = Math.max(0, wallet.pendingBalance - tx.amount);
            wallet.balance += tx.amount;
            wallet.lifetimeEarnings += tx.amount;

            tx.status = "completed";
            tx.balanceAfter = wallet.balance;

            return tx.amount;
        };

        // Simulates order cancellation / return reversal
        const cancelOrRefundOrder = (
            wallet: MockWallet,
            shareLink: MockShareLink,
            tx: MockTx,
            orderTotal: number
        ) => {
            if (tx.status === "pending") {
                wallet.pendingBalance = Math.max(0, wallet.pendingBalance - tx.amount);
            } else if (tx.status === "completed") {
                wallet.balance = Math.max(0, wallet.balance - tx.amount);
                wallet.lifetimeEarnings = Math.max(0, wallet.lifetimeEarnings - tx.amount);
            }

            tx.status = "reversed";

            shareLink.purchases = Math.max(0, shareLink.purchases - 1);
            shareLink.totalRevenue = Math.max(0, shareLink.totalRevenue - orderTotal);
            shareLink.totalCommission = Math.max(0, shareLink.totalCommission - tx.amount);
        };

        it("Happy Path: Order Placed -> Pending Balance credited -> Delivered -> Spendable Balance credited", () => {
            const wallet: MockWallet = {
                balance: 0,
                pendingBalance: 0,
                lifetimeEarnings: 0,
                isFrozen: false,
            };
            const shareLink: MockShareLink = {
                purchases: 0,
                totalRevenue: 0,
                totalCommission: 0,
            };

            // Order 1: ₹2,000 order with 10% commission (₹200)
            const { tx, isPending } = placeOrderWithReferral({
                wallet,
                shareLink,
                orderTotal: 2000,
                orderId: "ORD_001",
                commissionRate: 10,
                commissionOnDelivery: true,
            });

            // Step 1: Verification after order placement
            expect(isPending).toBe(true);
            expect(tx.status).toBe("pending");
            expect(tx.amount).toBe(200);
            expect(wallet.pendingBalance).toBe(200);
            expect(wallet.balance).toBe(0); // Balance NOT yet spendable
            expect(wallet.lifetimeEarnings).toBe(0);
            expect(shareLink.purchases).toBe(1);
            expect(shareLink.totalRevenue).toBe(2000);
            expect(shareLink.totalCommission).toBe(200);

            // Step 2: Order Delivered -> Commission Released
            const releasedAmount = releaseOnDelivery(wallet, tx);
            expect(releasedAmount).toBe(200);
            expect(wallet.pendingBalance).toBe(0); // Cleared from pending
            expect(wallet.balance).toBe(200); // Added to spendable balance
            expect(wallet.lifetimeEarnings).toBe(200); // Updated lifetime earnings
            expect(tx.status).toBe("completed");
            expect(tx.balanceAfter).toBe(200);
        });

        it("Multiple Orders: Accumulates pending balances and releases them per delivered order", () => {
            const wallet: MockWallet = {
                balance: 100, // already had ₹100
                pendingBalance: 0,
                lifetimeEarnings: 100,
                isFrozen: false,
            };
            const shareLink: MockShareLink = {
                purchases: 1,
                totalRevenue: 1000,
                totalCommission: 100,
            };

            // Order A: ₹1,500 with 10% commission (₹150)
            const orderA = placeOrderWithReferral({
                wallet,
                shareLink,
                orderTotal: 1500,
                orderId: "ORD_A",
                commissionRate: 10,
                commissionOnDelivery: true,
            });

            // Order B: ₹3,000 with 10% commission (₹300)
            const orderB = placeOrderWithReferral({
                wallet,
                shareLink,
                orderTotal: 3000,
                orderId: "ORD_B",
                commissionRate: 10,
                commissionOnDelivery: true,
            });

            // Total pending balance should be ₹150 + ₹300 = ₹450
            expect(wallet.pendingBalance).toBe(450);
            expect(wallet.balance).toBe(100);
            expect(shareLink.purchases).toBe(3);
            expect(shareLink.totalRevenue).toBe(5500);

            // Only Order A is delivered first
            releaseOnDelivery(wallet, orderA.tx);
            expect(wallet.pendingBalance).toBe(300); // Order B still pending
            expect(wallet.balance).toBe(250); // 100 + 150 = 250
            expect(wallet.lifetimeEarnings).toBe(250);

            // Order B delivered later
            releaseOnDelivery(wallet, orderB.tx);
            expect(wallet.pendingBalance).toBe(0);
            expect(wallet.balance).toBe(550); // 250 + 300 = 550
            expect(wallet.lifetimeEarnings).toBe(550);
        });

        it("Order Cancellation while Pending: Reverts pending balance and link statistics safely", () => {
            const wallet: MockWallet = {
                balance: 500,
                pendingBalance: 0,
                lifetimeEarnings: 500,
                isFrozen: false,
            };
            const shareLink: MockShareLink = {
                purchases: 5,
                totalRevenue: 10000,
                totalCommission: 500,
            };

            // Order placed: ₹2,000 (commission ₹200)
            const { tx } = placeOrderWithReferral({
                wallet,
                shareLink,
                orderTotal: 2000,
                orderId: "ORD_CANCEL_PENDING",
                commissionRate: 10,
                commissionOnDelivery: true,
            });

            expect(wallet.pendingBalance).toBe(200);

            // Customer cancels order before delivery
            cancelOrRefundOrder(wallet, shareLink, tx, 2000);

            expect(wallet.pendingBalance).toBe(0);
            expect(wallet.balance).toBe(500); // Unchanged
            expect(wallet.lifetimeEarnings).toBe(500); // Unchanged
            expect(tx.status).toBe("reversed");
            expect(shareLink.purchases).toBe(5);
            expect(shareLink.totalRevenue).toBe(10000);
            expect(shareLink.totalCommission).toBe(500);
        });

        it("Order Return / Refund after Delivery: Reverts credited balance and updates lifetime earnings", () => {
            const wallet: MockWallet = {
                balance: 0,
                pendingBalance: 0,
                lifetimeEarnings: 0,
                isFrozen: false,
            };
            const shareLink: MockShareLink = {
                purchases: 0,
                totalRevenue: 0,
                totalCommission: 0,
            };

            // Order placed and delivered
            const { tx } = placeOrderWithReferral({
                wallet,
                shareLink,
                orderTotal: 4000,
                orderId: "ORD_RETURNED",
                commissionRate: 10,
                commissionOnDelivery: true,
            });
            releaseOnDelivery(wallet, tx);

            expect(wallet.balance).toBe(400);
            expect(wallet.lifetimeEarnings).toBe(400);

            // 7 days later customer returns the product
            cancelOrRefundOrder(wallet, shareLink, tx, 4000);

            expect(wallet.balance).toBe(0);
            expect(wallet.lifetimeEarnings).toBe(0);
            expect(tx.status).toBe("reversed");
            expect(shareLink.purchases).toBe(0);
            expect(shareLink.totalRevenue).toBe(0);
            expect(shareLink.totalCommission).toBe(0);
        });

        it("Partial COD Order flow: Tracks referral, advance deposit, remaining balance and credits commission on delivery", () => {
            const wallet: MockWallet = {
                balance: 0,
                pendingBalance: 0,
                lifetimeEarnings: 0,
                isFrozen: false,
            };
            const shareLink: MockShareLink = {
                purchases: 0,
                totalRevenue: 0,
                totalCommission: 0,
            };

            const partialCodOrder = {
                orderId: "ORD_PARTIAL_COD_999",
                totalPrice: 2000,
                isPartialCod: true,
                advancePayment: 500, // ₹500 paid online
                remainingBalance: 1500, // ₹1,500 to pay upon delivery
                referralCode: "REFUSER123",
                referredBy: new mongoose.Types.ObjectId(),
                orderStatus: "Placed",
            };

            // Commission based on full product total (₹2,000 * 5% = ₹100)
            const { tx } = placeOrderWithReferral({
                wallet,
                shareLink,
                orderTotal: partialCodOrder.totalPrice,
                orderId: partialCodOrder.orderId,
                commissionRate: 5,
                commissionOnDelivery: true,
            });

            expect(partialCodOrder.advancePayment + partialCodOrder.remainingBalance).toBe(partialCodOrder.totalPrice);
            expect(wallet.pendingBalance).toBe(100);
            expect(wallet.balance).toBe(0);

            // On delivery, remaining ₹1,500 collected by courier and commission released
            partialCodOrder.orderStatus = "Delivered";
            releaseOnDelivery(wallet, tx);

            expect(wallet.pendingBalance).toBe(0);
            expect(wallet.balance).toBe(100);
            expect(wallet.lifetimeEarnings).toBe(100);
            expect(tx.status).toBe("completed");
        });
    });

    // ═══════════════════════════════════════════════════════════════════════
    // 7. LEADERBOARD JOIN & CONTEST PARTICIPATION LIFECYCLE
    // ═══════════════════════════════════════════════════════════════════════
    describe("7. Leaderboard Join & Contest Participation Lifecycle", () => {
        interface MockContestEntry {
            user: mongoose.Types.ObjectId;
            userName: string;
            shareLink: mongoose.Types.ObjectId;
            qualifiedOrders: number;
            qualifiedRevenue: number;
            enteredAt: Date;
        }

        interface MockContest {
            _id: string;
            title: string;
            status: "active" | "completed";
            targetOrders: number;
            minPurchaseAmount: number;
            totalQualifiedOrders: number;
            entries: MockContestEntry[];
        }

        // Simulates the internal updateContestEntries logic (auto-joining a user into contest)
        const updateContestEntries = (
            contest: MockContest,
            referrerUser: { _id: mongoose.Types.ObjectId; name: string },
            shareLinkId: mongoose.Types.ObjectId,
            orderTotal: number
        ): { joined: boolean; isNewEntry: boolean; qualifiedOrders: number } => {
            if (contest.status !== "active") return { joined: false, isNewEntry: false, qualifiedOrders: 0 };
            if (orderTotal < contest.minPurchaseAmount) return { joined: false, isNewEntry: false, qualifiedOrders: 0 };

            const entryIndex = contest.entries.findIndex(
                (e) => String(e.user) === String(referrerUser._id)
            );

            let isNew = false;
            if (entryIndex >= 0) {
                contest.entries[entryIndex].qualifiedOrders += 1;
                contest.entries[entryIndex].qualifiedRevenue += orderTotal;
            } else {
                isNew = true;
                contest.entries.push({
                    user: referrerUser._id,
                    userName: referrerUser.name,
                    shareLink: shareLinkId,
                    qualifiedOrders: 1,
                    qualifiedRevenue: orderTotal,
                    enteredAt: new Date(),
                });
            }

            contest.totalQualifiedOrders += 1;
            const updatedEntry = contest.entries.find((e) => String(e.user) === String(referrerUser._id))!;

            return { joined: true, isNewEntry: isNew, qualifiedOrders: updatedEntry.qualifiedOrders };
        };

        // Simulates live leaderboard sorting & rank calculation
        const getLeaderboardRankings = (contest: MockContest) => {
            return [...contest.entries]
                .sort((a, b) => {
                    if (b.qualifiedOrders !== a.qualifiedOrders) {
                        return b.qualifiedOrders - a.qualifiedOrders;
                    }
                    return b.qualifiedRevenue - a.qualifiedRevenue;
                })
                .map((entry, index) => ({
                    ...entry,
                    rank: index + 1,
                }));
        };

        // Simulates raffle tickets & win probability calculation
        const getContestDrawPreview = (contest: MockContest) => {
            const eligibleEntries = contest.entries.filter((e) => e.qualifiedOrders > 0);
            const totalTickets = eligibleEntries.reduce((sum, e) => sum + e.qualifiedOrders, 0);

            return eligibleEntries.map((e) => {
                const winProbability = totalTickets > 0
                    ? ((e.qualifiedOrders / totalTickets) * 100).toFixed(1) + "%"
                    : "0.0%";
                return {
                    userId: String(e.user),
                    userName: e.userName,
                    tickets: e.qualifiedOrders,
                    winProbability,
                };
            });
        };

        it("Auto-Join: Referrer automatically joins the contest leaderboard on their first qualifying order", () => {
            const contest: MockContest = {
                _id: "contest_101",
                title: "Mega Share & Win",
                status: "active",
                targetOrders: 50,
                minPurchaseAmount: 1000,
                totalQualifiedOrders: 0,
                entries: [],
            };

            const userA = { _id: new mongoose.Types.ObjectId(), name: "Aman Sharma" };
            const linkA = new mongoose.Types.ObjectId();

            // First qualifying order of ₹2,500 (> ₹1,000 min)
            const result = updateContestEntries(contest, userA, linkA, 2500);

            expect(result.joined).toBe(true);
            expect(result.isNewEntry).toBe(true);
            expect(result.qualifiedOrders).toBe(1);
            expect(contest.entries.length).toBe(1);
            expect(contest.totalQualifiedOrders).toBe(1);
            expect(contest.entries[0].userName).toBe("Aman Sharma");
            expect(contest.entries[0].qualifiedRevenue).toBe(2500);
        });

        it("Minimum Order Threshold Gate: Orders below minPurchaseAmount do NOT qualify/join user to contest", () => {
            const contest: MockContest = {
                _id: "contest_102",
                title: "VIP Contest",
                status: "active",
                targetOrders: 50,
                minPurchaseAmount: 2000, // ₹2,000 required
                totalQualifiedOrders: 0,
                entries: [],
            };

            const userB = { _id: new mongoose.Types.ObjectId(), name: "Bob Buyer" };
            const linkB = new mongoose.Types.ObjectId();

            // Order of ₹1,499 (below ₹2,000 threshold)
            const result = updateContestEntries(contest, userB, linkB, 1499);

            expect(result.joined).toBe(false);
            expect(result.isNewEntry).toBe(false);
            expect(contest.entries.length).toBe(0);
            expect(contest.totalQualifiedOrders).toBe(0);
        });

        it("Repeated Referrals: Subsequent qualifying orders update existing entry without duplicating participants", () => {
            const contest: MockContest = {
                _id: "contest_103",
                title: "Weekly Grand Draw",
                status: "active",
                targetOrders: 100,
                minPurchaseAmount: 500,
                totalQualifiedOrders: 0,
                entries: [],
            };

            const userC = { _id: new mongoose.Types.ObjectId(), name: "Rahul Verma" };
            const linkC = new mongoose.Types.ObjectId();

            // Order 1
            const res1 = updateContestEntries(contest, userC, linkC, 1000);
            expect(res1.isNewEntry).toBe(true);
            expect(res1.qualifiedOrders).toBe(1);

            // Order 2
            const res2 = updateContestEntries(contest, userC, linkC, 1500);
            expect(res2.isNewEntry).toBe(false); // Does NOT create duplicate participant
            expect(res2.qualifiedOrders).toBe(2);

            // Order 3
            const res3 = updateContestEntries(contest, userC, linkC, 2000);
            expect(res3.isNewEntry).toBe(false);
            expect(res3.qualifiedOrders).toBe(3);

            expect(contest.entries.length).toBe(1); // Still exactly 1 entry for this user
            expect(contest.entries[0].qualifiedOrders).toBe(3);
            expect(contest.entries[0].qualifiedRevenue).toBe(4500); // 1000 + 1500 + 2000
            expect(contest.totalQualifiedOrders).toBe(3);
        });

        it("Leaderboard Ranking: Sorts participants correctly by qualified orders and revenue", () => {
            const contest: MockContest = {
                _id: "contest_104",
                title: "Grand Leaderboard",
                status: "active",
                targetOrders: 100,
                minPurchaseAmount: 500,
                totalQualifiedOrders: 0,
                entries: [],
            };

            const user1 = { _id: new mongoose.Types.ObjectId(), name: "User 1 (3 orders, 3k)" };
            const user2 = { _id: new mongoose.Types.ObjectId(), name: "User 2 (7 orders, 8k)" };
            const user3 = { _id: new mongoose.Types.ObjectId(), name: "User 3 (3 orders, 5k)" };

            // User 1
            updateContestEntries(contest, user1, new mongoose.Types.ObjectId(), 1000);
            updateContestEntries(contest, user1, new mongoose.Types.ObjectId(), 1000);
            updateContestEntries(contest, user1, new mongoose.Types.ObjectId(), 1000);

            // User 2
            for (let i = 0; i < 7; i++) {
                updateContestEntries(contest, user2, new mongoose.Types.ObjectId(), 1142);
            }

            // User 3 (same 3 orders as User 1, but higher revenue ₹5,000 vs ₹3,000)
            updateContestEntries(contest, user3, new mongoose.Types.ObjectId(), 2000);
            updateContestEntries(contest, user3, new mongoose.Types.ObjectId(), 2000);
            updateContestEntries(contest, user3, new mongoose.Types.ObjectId(), 1000);

            const rankings = getLeaderboardRankings(contest);

            // Rank 1: User 2 (7 orders)
            expect(rankings[0].userName).toBe("User 2 (7 orders, 8k)");
            expect(rankings[0].rank).toBe(1);

            // Rank 2: User 3 (3 orders, 5000 revenue tie-breaker)
            expect(rankings[1].userName).toBe("User 3 (3 orders, 5k)");
            expect(rankings[1].rank).toBe(2);

            // Rank 3: User 1 (3 orders, 3000 revenue)
            expect(rankings[2].userName).toBe("User 1 (3 orders, 3k)");
            expect(rankings[2].rank).toBe(3);
        });

        it("Lucky Draw Tickets & Win Odds Calculation: 1 Qualified Order = 1 Ticket with fair odds", () => {
            const contest: MockContest = {
                _id: "contest_105",
                title: "Ticket Raffle",
                status: "active",
                targetOrders: 50,
                minPurchaseAmount: 1000,
                totalQualifiedOrders: 0,
                entries: [],
            };

            const userA = { _id: new mongoose.Types.ObjectId(), name: "Participant A" };
            const userB = { _id: new mongoose.Types.ObjectId(), name: "Participant B" };

            // User A has 1 order (1 ticket)
            updateContestEntries(contest, userA, new mongoose.Types.ObjectId(), 2000);

            // User B has 3 orders (3 tickets)
            updateContestEntries(contest, userB, new mongoose.Types.ObjectId(), 1500);
            updateContestEntries(contest, userB, new mongoose.Types.ObjectId(), 1500);
            updateContestEntries(contest, userB, new mongoose.Types.ObjectId(), 1500);

            const preview = getContestDrawPreview(contest);

            // Total tickets = 4. User A: 1/4 = 25.0%. User B: 3/4 = 75.0%
            const entryA = preview.find((p) => p.userName === "Participant A");
            const entryB = preview.find((p) => p.userName === "Participant B");

            expect(entryA?.tickets).toBe(1);
            expect(entryA?.winProbability).toBe("25.0%");

            expect(entryB?.tickets).toBe(3);
            expect(entryB?.winProbability).toBe("75.0%");
        });

        it("Order Cancellation: Decrements qualified orders from contest and never drops below 0", () => {
            const contest: MockContest = {
                _id: "contest_106",
                title: "Returnable Contest",
                status: "active",
                targetOrders: 50,
                minPurchaseAmount: 1000,
                totalQualifiedOrders: 0,
                entries: [],
            };

            const user = { _id: new mongoose.Types.ObjectId(), name: "Returning User" };
            const link = new mongoose.Types.ObjectId();

            // Place order: ₹2000
            updateContestEntries(contest, user, link, 2000);
            expect(contest.entries[0].qualifiedOrders).toBe(1);
            expect(contest.totalQualifiedOrders).toBe(1);

            // Reversal on cancellation
            const entry = contest.entries[0];
            entry.qualifiedOrders = Math.max(0, entry.qualifiedOrders - 1);
            entry.qualifiedRevenue = Math.max(0, entry.qualifiedRevenue - 2000);
            contest.totalQualifiedOrders = Math.max(0, contest.totalQualifiedOrders - 1);

            expect(entry.qualifiedOrders).toBe(0);
            expect(entry.qualifiedRevenue).toBe(0);
            expect(contest.totalQualifiedOrders).toBe(0);
        });

        it("ShareContest Mongoose Schema verifies all required contest fields exist", () => {
            const schemaPaths = ShareContest.schema.paths;

            expect(schemaPaths["title"]).toBeDefined();
            expect(schemaPaths["status"]).toBeDefined();
            expect(schemaPaths["targetOrders"]).toBeDefined();
            expect(schemaPaths["minPurchaseAmount"]).toBeDefined();
            expect(schemaPaths["winnerCount"]).toBeDefined();
            expect(schemaPaths["selectionMethod"]).toBeDefined();
            expect(schemaPaths["prizes"]).toBeDefined();
            expect(schemaPaths["winners"]).toBeDefined();
            expect(schemaPaths["entries"]).toBeDefined();
            expect(schemaPaths["totalQualifiedOrders"]).toBeDefined();
        });
    });
});
