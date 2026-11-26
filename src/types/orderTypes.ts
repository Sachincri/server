export interface ShippingInfo {
  address: string;
  city: string;
  state: string;
  country: string;
  pinCode: number;
  phoneNo: string;
  firstName: string;
  lastName?: string;
  email?: string;
}

export interface OrderItem {
  product: string;
  name: string;
  sellingPrice: number;
  actualPrice?: number;
  quantity: number;
  image: string;
  size?: string;
  color?: string;
  hsnCode?: string;
}

export interface PaymentInfo {
  id: string;
  status: string;
  method: string;
  advanceAmount?: number;
  dueAmount?: number;
}

export interface OrderValidationResult {
  cart: any;
  itemsPrice: number;
  shippingCharges: number;
  totalAmountBeforeDiscount: number;
  finalAmount: number;
  couponDiscount: number;
  redeemCoins: number;
  couponCode?: string;
  coupon?: any;
  // GST Tax Accounting
  taxableAmount: number;
  gstAmount: number;
  gstRate: number;
  isIntraState: boolean;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  sellerState: string;
  sellerGstin: string;
  shippingGstAmount?: number;
  taxPricingMode?: "inclusive" | "exclusive";
  isGstRegistered?: boolean;
}

export interface OrderData {
  shippingInfo: ShippingInfo;
  orderItems: OrderItem[];
  paymentInfo: PaymentInfo;
  itemsPrice: number;

  shippingPrice: number;
  totalPrice: number;
  isPartialCod?: boolean;
  advancePayment?: number;
  remainingBalance?: number;
  paymentMethod?: string;
  redeemCoins?: number;
  couponCode?: string;
  referralCode?: string;
}