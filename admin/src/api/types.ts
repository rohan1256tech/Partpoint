/** Shapes returned by the backend API (see backend/src/modules). Money is always integer paise. */

export type Role = 'admin' | 'wholesaler' | 'retailer' | 'delivery';
export type UserStatus = 'pending' | 'approved' | 'blocked';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PublicUser {
  id: string;
  role: Role;
  status: UserStatus;
  name: string;
  phone: string | null;
  email: string | null;
  emailVerified: boolean;
  createdAt: string;
}

export interface UserWithProfile extends PublicUser {
  statusReason: string | null;
  profile: Record<string, unknown> | null;
  username?: string | null;
  /** Sign-ins waiting for approval, newest first. */
  loginRequests?: { id: string; createdAt: string; userAgent: string | null; ip: string | null }[];
  /** When the device now signed in was approved. */
  activeSince?: string | null;
}

export type LoginResult =
  | { user: PublicUser; tokens: { accessToken: string; expiresIn: number } }
  | { status: 'totp_required'; challengeToken: string };

export interface Dashboard {
  generatedAt: string;
  users: { pendingApprovals: number; retailers: number; wholesalers: number; deliveryPartners: number };
  orders: { today: number; thisMonth: number; byStatus: Record<string, number> };
  sales: {
    gmvTodayPaise: number;
    gmvThisMonthPaise: number;
    commissionThisMonthPaise: number;
    deliveryFeesThisMonthPaise: number;
  };
  last30Days: { date: string; orders: number; gmvPaise: number }[];
  topWholesalers: { id: string; name: string; orders: number; gmvPaise: number }[];
  topProducts: { id: string; name: string; qty: number; salesPaise: number }[];
  openReviewReports: number;
  unpaidDeliveryEarningsPaise: number;
}

// ---------------------------------------------------------------- catalog

export interface Category {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  imageKey: string | null;
  imageUrl: string | null;
  sortOrder: number;
  isActive: boolean;
}

export interface Brand {
  id: string;
  name: string;
  slug: string;
  logoKey: string | null;
  logoUrl: string | null;
  isActive: boolean;
}

/** 'pending' = added by a wholesaler, waiting for approval; 'blocked' = not approved. */
export type ProductStatus = 'draft' | 'pending' | 'active' | 'hidden' | 'blocked';

export interface ProductSummary {
  id: string;
  name: string;
  partNumber: string | null;
  brandName: string | null;
  categoryName: string;
  minPricePaise: number | null;
  mrpPaise: number | null;
  totalStock: number;
  thumbnailUrl: string | null;
  ratingAvg: number;
  ratingCount: number;
  status: ProductStatus;
  statusReason: string | null;
  /** The wholesaler whose shop sells it. */
  shop: { id: string; name: string; city: string } | null;
  /** Stock or price updates waiting for approval. */
  pendingChanges: number;
  createdAt: string;
}

/** Something a wholesaler asked to change on a published variant. */
export interface PendingChange {
  id: string;
  addStock: number;
  newPricePaise: number | null;
  newMrpPaise: number | null;
  createdAt: string;
}

export interface StockChange extends PendingChange {
  status: string;
  reason: string | null;
  decidedAt: string | null;
  product: { id: string; name: string; thumbnailUrl: string | null };
  variant: { id: string; name: string; stockQty: number; pricePaise: number; mrpPaise: number };
  shop: { id: string; name: string };
}

export type AttentionKind = 'shop_waiting' | 'no_rider' | 'rider_waiting';

/** Orders that need the admin to step in, and approvals waiting. */
export interface AttentionList {
  orders: { id: string; orderNumber: string; kind: AttentionKind; retailer: string; wholesaler: string | null; since: string }[];
  pendingProducts: number;
  pendingStockChanges: number;
}

export interface Variant {
  id: string;
  name: string;
  sku: string | null;
  mrpPaise: number;
  pricePaise: number;
  /** Pieces that can be ordered now. */
  stockQty: number;
  minOrderQty: number;
  isActive: boolean;
  slabs: { minQty: number; pricePaise: number }[];
  pendingChange: PendingChange | null;
}

export interface ProductDetail {
  id: string;
  name: string;
  description: string | null;
  partNumber: string | null;
  hsnCode: string | null;
  gstRateBps: number;
  status: ProductStatus;
  statusReason: string | null;
  ratingAvg: number;
  ratingCount: number;
  shop: { id: string; name: string; city: string; state: string } | null;
  category: { id: string; name: string };
  brand: { id: string; name: string } | null;
  images: { id: string; url: string; sortOrder: number }[];
  variants: Variant[];
  createdAt: string;
  updatedAt: string;
}

export interface PresignedUpload {
  objectKey: string;
  upload: { method: 'PUT'; url: string; headers: Record<string, string>; expiresAt: string };
}

// ---------------------------------------------------------------- orders & delivery

export type OrderStatus =
  | 'placed'
  | 'forwarded'
  | 'accepted'
  | 'packed'
  | 'assigned'
  | 'picked_up'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export type PayLaterState = 'not_due' | 'due' | 'overdue' | 'paid' | 'cancelled';

export interface PayLaterBill {
  orderId: string;
  orderNumber: string;
  orderStatus: OrderStatus;
  retailer: { id: string; shopName: string };
  wholesaler: { id: string; businessName: string } | null;
  totalPaise: number;
  paidPaise: number;
  remainingPaise: number;
  dueDays: number;
  dueAt: string | null;
  state: PayLaterState;
  createdAt: string;
}

export interface PayLaterTotals {
  owedPaise: number;
  duePaise: number;
  overduePaise: number;
}

export interface CreditAccount {
  id: string;
  retailer: { id: string; shopName: string };
  wholesaler: { id: string; businessName: string };
  /** The rider may collect the amount at the door. */
  onDelivery: boolean;
  /** 0 = no settling later. */
  creditLimitPaise: number;
  dueDays: number;
  isActive: boolean;
  usedPaise: number;
  availablePaise: number;
  overduePaise: number;
}

export interface CreditPayment {
  id: string;
  amountPaise: number;
  method: string;
  reference: string | null;
  paidAt: string;
  voidedAt: string | null;
  voidReason: string | null;
}

/** Settle directly with the shop, on delivery through the rider, or later. */
export type PaymentMethod = 'normal' | 'on_delivery' | 'pay_later';

export interface OrderSummary {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  totalPaise: number;
  paymentMethod?: PaymentMethod;
  itemCount: number;
  /** The shop it was bought from. Null only on old orders. */
  wholesaler: { id: string; businessName: string } | null;
  retailer: { id: string; shopName: string };
  cancelledBy?: string | null;
  /** Why this order needs the admin to step in. */
  attention?: AttentionKind | null;
  createdAt: string;
}

export interface Address {
  contactName: string;
  contactPhone: string;
  line1: string;
  line2: string | null;
  landmark: string | null;
  city: string;
  state: string;
  pincode: string;
}

export interface OrderDetail extends OrderSummary {
  /** The delivery partner said they are almost there. */
  arriving?: boolean;
  payLater?: Pick<PayLaterBill, 'state' | 'dueDays' | 'dueAt' | 'paidPaise' | 'remainingPaise'> | null;
  subtotalPaise: number;
  discountPaise: number;
  deliveryFeePaise: number;
  /** What the wholesaler owes Rabzo on this order, without the delivery fee. */
  commissionPaise: number | null;
  /** What the rider has to collect at the door, and when it was collected and handed to the shop. */
  collectPaise?: number | null;
  collectedAt?: string | null;
  settledAt?: string | null;
  packedAt?: string | null;
  distanceKm?: number | null;
  /** The rider's share for delivering it. */
  riderPayPaise?: number | null;
  address: Address;
  items: {
    id: string;
    productId: string;
    variantId: string;
    productName: string;
    variantName: string;
    hsnCode: string | null;
    gstRateBps: number;
    qty: number;
    unitPricePaise: number;
    lineTotalPaise: number;
  }[];
  timeline: { status: OrderStatus; note: string | null; at: string }[];
  /** Other parts of the same checkout (old split orders). */
  siblings: { id: string; orderNumber: string; status: OrderStatus }[];
  cancelReason: string | null;
  deliveredAt: string | null;
  deliveryPartner: { id: string; name: string; phone: string | null } | null;
  deliveryAccepted: boolean;
  deliveryOtpAttempts: number | null;
  pickup: {
    businessName: string;
    addressLine: string;
    city: string;
    state: string;
    pincode: string;
    phone: string | null;
  } | null;
}

export interface DeliveryPartner {
  id: string;
  name: string;
  phone: string | null;
  vehicleType: string | null;
  vehicleNumber: string | null;
  isAvailable: boolean;
  activeDeliveries: number;
}

// ---------------------------------------------------------------- marketing, reviews, money, settings

export interface Coupon {
  id: string;
  code: string;
  description: string | null;
  discountType: 'percent' | 'flat';
  /** Basis points for percent, paise for flat. */
  discountValue: number;
  maxDiscountPaise: number | null;
  minOrderPaise: number;
  usageLimit: number | null;
  perUserLimit: number;
  startsAt: string | null;
  endsAt: string | null;
  isActive: boolean;
  timesUsed: number;
}

export type BannerLink = 'none' | 'category' | 'product' | 'brand';
export interface Banner {
  id: string;
  title: string;
  imageKey: string;
  imageUrl: string;
  linkType: BannerLink;
  linkValue: string | null;
  sortOrder: number;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
}

export interface AdminReview {
  id: string;
  productId: string;
  productName: string;
  orderId: string;
  reviewer: string;
  rating: number;
  comment: string | null;
  status: 'visible' | 'hidden';
  openReports: number;
  reportReasons: string[];
  createdAt: string;
}

export interface WholesalerBalance {
  wholesalerId: string;
  businessName: string;
  deliveredOrders: number;
  goodsPaise: number;
  commissionPaise: number;
  owedPaise: number;
  paidPaise: number;
  balancePaise: number;
  /** Commission and delivery fees on delivered orders: total, received, still due. */
  commissionOwedPaise: number;
  commissionReceivedPaise: number;
  commissionDuePaise: number;
}

/** Collected at the door by a rider and not yet received by the shop. */
export interface RiderCollection {
  partnerId: string;
  name: string;
  phone: string | null;
  shop: { id: string; name: string };
  amountPaise: number;
  orders: number;
  oldestAt: string;
}

export interface Payout {
  id: string;
  amountPaise: number;
  reference: string | null;
  note: string | null;
  paidAt?: string;
  receivedAt?: string;
}

export interface RiderBalance {
  partnerId: string;
  name: string;
  unpaidPaise: number;
  unpaidDeliveries: number;
}

export interface PlatformSettings {
  commissionBps: number;
  deliveryFeePaise: number;
  minOrderPaise: number;
  deliveryEarningPaise: number;
  riderSearchMinutes: number;
  offerRepeatMinutes: number;
  offerStopMinutes: number;
  replacementWindowHours: number;
  packMinutes: number;
  riderSpeedKmh: number;
  maxActiveDeliveries: number;
  deliveryCodeTries: number;
  shopWaitMinutes: number;
  riderWaitMinutes: number;
  lowStockPieces: number;
  settleLaterDays: number;
}

export interface DeletionRequest {
  id: string;
  userId: string | null;
  source: 'app' | 'web' | string;
  contact: string;
  reason: string | null;
  status: 'requested' | 'completed' | 'rejected';
  note: string | null;
  processedAt: string | null;
  createdAt: string;
}

/** A row in the admin user list: the account plus the shop or business it represents. */
export interface UserListItem extends PublicUser {
  businessName: string | null;
  loginPending?: boolean;
}

export interface Replacement {
  id: string;
  orderId: string;
  orderNumber: string;
  status: 'requested' | 'approved' | 'rejected' | 'completed' | 'cancelled';
  reason: string;
  photoUrls: string[];
  items: { orderItemId: string; productName: string; variantName: string; qty: number }[];
  decisionNote: string | null;
  decidedAt: string | null;
  replacementOrder: { id: string; orderNumber: string; status: string } | null;
  retailer: { id: string; shopName: string };
  wholesaler: { id: string; businessName: string };
  createdAt: string;
}
