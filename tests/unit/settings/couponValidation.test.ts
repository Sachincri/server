import mongoose from "mongoose";
import Coupon from "../../../src/models/Coupon.model";
import {
  buildValidatedCouponFields,
  createCoupon,
  updateCoupon,
} from "../../../src/controllers/coupon.controller";

jest.mock("../../../src/models/Coupon.model", () => ({
  __esModule: true,
  default: {
    findOne: jest.fn(),
    create: jest.fn(),
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
  },
}));

jest.mock("../../../src/models/User.model", () => ({
  __esModule: true,
  default: {},
}));

jest.mock("../../../src/models/Notification.model", () => ({
  __esModule: true,
  default: {},
}));

jest.mock("../../../src/services/email.Service", () => ({
  __esModule: true,
  default: { sendEmail: jest.fn() },
}));

const mockedCoupon = Coupon as unknown as {
  findOne: jest.Mock;
  create: jest.Mock;
  findById: jest.Mock;
  findByIdAndUpdate: jest.Mock;
};

function createMockRes() {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

const flushAsync = () => new Promise((resolve) => setImmediate(resolve));

describe("Coupon validation & update controller", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("buildValidatedCouponFields", () => {
    it("normalizes canonical and alias field names cleanly", () => {
      const result = buildValidatedCouponFields(
        {
          code: "  monty100 ",
          discountType: "fixed",
          discountValue: "100",
          minOrderAmount: "499",
          expiresAt: "2027-01-15",
          usageLimit: "",
          isActive: false,
        },
        { requireCoreFields: true }
      );

      expect(result.code).toBe("MONTY100");
      expect(result.discountType).toBe("fixed");
      expect(result.discountAmount).toBe(100);
      expect(result.minPurchaseAmount).toBe(499);
      expect(result.usageLimit).toBeNull();
      expect(result.isActive).toBe(false);
      expect(result.expiryDate).toBeInstanceOf(Date);
    });

    it("rejects percentage discounts above 100 and invalid usage limits", () => {
      expect(() =>
        buildValidatedCouponFields(
          {
            code: "MEGA200",
            discountType: "percentage",
            discountAmount: 150,
            expiryDate: "2027-01-15",
          },
          { requireCoreFields: true }
        )
      ).toThrow("Percentage discount cannot exceed 100%");

      expect(() =>
        buildValidatedCouponFields({
          usageLimit: 0,
        })
      ).toThrow("Usage limit must be a positive whole number or unlimited");
    });

    it("rejects empty coupon code on edit", () => {
      expect(() =>
        buildValidatedCouponFields({
          code: "   ",
        })
      ).toThrow("Coupon code is required");
    });
  });

  describe("updateCoupon (PUT / PATCH)", () => {
    const validId = new mongoose.Types.ObjectId().toString();

    it("returns 400 error on invalid ObjectId", async () => {
      const req: any = { params: { id: "not-an-id" }, body: { isActive: false } };
      const res = createMockRes();
      const next = jest.fn();

      updateCoupon(req, res, next);
      await flushAsync();

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(400);
    });

    it("returns 409 conflict when renaming to another coupon's existing code", async () => {
      mockedCoupon.findById.mockResolvedValue({
        _id: validId,
        code: "OLD10",
        discountType: "percentage",
        discountAmount: 10,
      });
      mockedCoupon.findOne.mockResolvedValue({
        _id: new mongoose.Types.ObjectId().toString(),
        code: "SUMMER25",
      });

      const req: any = {
        params: { id: validId },
        body: { code: "summer25" },
      };
      const res = createMockRes();
      const next = jest.fn();

      updateCoupon(req, res, next);
      await flushAsync();

      expect(mockedCoupon.findOne).toHaveBeenCalledWith({
        code: "SUMMER25",
        _id: { $ne: validId },
      });
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(409);
      expect(mockedCoupon.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it("allows updating coupon fields and supports partial isActive toggle", async () => {
      mockedCoupon.findById.mockResolvedValue({
        _id: validId,
        code: "SAVE20",
        discountType: "percentage",
        discountAmount: 20,
        isActive: true,
      });
      mockedCoupon.findOne.mockResolvedValue(null);
      mockedCoupon.findByIdAndUpdate.mockResolvedValue({
        _id: validId,
        code: "SAVE20",
        isActive: false,
      });

      const req: any = {
        params: { id: validId },
        body: { code: "save20", isActive: false },
      };
      const res = createMockRes();
      const next = jest.fn();

      updateCoupon(req, res, next);
      await flushAsync();

      expect(next).not.toHaveBeenCalled();
      expect(mockedCoupon.findOne).toHaveBeenCalledWith({
        code: "SAVE20",
        _id: { $ne: validId },
      });
      expect(mockedCoupon.findByIdAndUpdate).toHaveBeenCalledWith(
        validId,
        { $set: { code: "SAVE20", isActive: false } },
        { new: true, runValidators: true }
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  describe("createCoupon", () => {
    it("prevents duplicate code creation with 409 conflict", async () => {
      mockedCoupon.findOne.mockResolvedValue({ _id: "existing", code: "WELCOME10" });

      const req: any = {
        body: {
          code: "welcome10",
          discountType: "percentage",
          discountAmount: 10,
          expiryDate: "2027-01-01",
        },
      };
      const res = createMockRes();
      const next = jest.fn();

      createCoupon(req, res, next);
      await flushAsync();

      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0].statusCode).toBe(409);
      expect(mockedCoupon.create).not.toHaveBeenCalled();
    });
  });
});
