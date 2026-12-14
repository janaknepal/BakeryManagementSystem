/* Shapes returned by the backend API (only the fields the UI uses). */

export type Role = 'OWNER' | 'CASHIER';
export type PaymentMethod = 'CASH' | 'ESEWA' | 'KHALTI' | 'CARD' | 'BANK_TRANSFER' | 'WALLET';

export interface Outlet {
  id: string;
  code: string;
  name: string;
  type: 'MAIN' | 'SECONDARY';
  address?: string | null;
  phone?: string | null;
  isActive?: boolean;
}

export interface Me {
  user: { id: string; employeeId: string | null; username: string; fullName: string; role: Role };
  sessionId: string;
  outlets: Outlet[];
}

export interface Category { id: string; name: string; isActive: boolean }

export interface Product {
  id: string;
  sku: string;
  name: string;
  baseUnit: string;
  isActive: boolean;
  categoryId: string;
  categoryName: string;
  sellingPrice: number;
  taxRateBp: number;
  barcode: string | null;
  imageUrl: string | null;
  shelfLifeHours: number | null;
  stock: number | null;
}

export interface Ingredient {
  id: string;
  sku: string;
  name: string;
  baseUnit: string;
  isActive: boolean;
  reorderLevel: number;
  isPerishable: boolean;
  totalStock: number;
}

export interface Balance {
  outletId: string;
  outletCode: string;
  outletName: string;
  itemId: string;
  sku: string;
  name: string;
  itemType: 'PRODUCT' | 'INGREDIENT';
  baseUnit: string;
  quantity: number;
  reorderLevel: number | null;
  sellingPrice: number | null;
  status: 'OK' | 'LOW' | 'OUT';
}

export interface SaleSummary {
  id: string;
  billNo: string;
  outletId: string;
  outletCode: string;
  status: 'COMPLETED' | 'VOIDED';
  grandTotal: number;
  discountTotal: number;
  taxTotal: number;
  customerName: string | null;
  cashier: string;
  /** Comma-separated methods that paid this bill, e.g. "CASH,ESEWA". */
  paymentMethods: string | null;
  createdAt: string;
}

export interface SaleDetail {
  id: string;
  billNo: string;
  status: 'COMPLETED' | 'VOIDED';
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
  createdAt: string;
  voidReason: string | null;
  voidedAt: string | null;
  outlet: { id: string; code: string; name: string; address: string | null; phone: string | null };
  cashier: string;
  customer: { id: string; fullName: string; phone: string } | null;
  lines: { productItemId: string; name: string; quantity: number; unitPrice: number; discountAmount: number; taxAmount: number; lineTotal: number }[];
  payments: { method: PaymentMethod; amount: number; reference: string | null }[];
  changeDue?: number;
  replayed?: boolean;
}

export interface TransferSummary {
  id: string;
  transferNo: string;
  status: string;
  fromOutletId: string;
  fromOutletName: string;
  toOutletId: string;
  toOutletName: string;
  notes: string | null;
  createdBy: string;
  createdAt: string;
  dispatchedAt: string | null;
  lineCount: number;
  totalSent: number;
  totalReceived: number;
}

export interface TransferDetail {
  id: string;
  transferNo: string;
  status: string;
  fromOutletId: string;
  toOutletId: string;
  notes: string | null;
  closeReason: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  fromOutlet: { id: string; name: string; code: string };
  toOutlet: { id: string; name: string; code: string };
  lines: { id: string; itemId: string; itemName: string; sku: string; baseUnit: string; quantitySent: number; quantityReceived: number; quantityWrittenOff: number; outstanding: number }[];
  receipts: { id: string; receivedAt: string; receivedBy: string; note: string | null; lines: { lineId: string; quantity: number }[] }[];
}

export interface Customer {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  address: string | null;
  notes: string | null;
  totalSpent?: number;
  visits?: number;
}

export interface OrderSummary {
  id: string;
  orderNo: string;
  title: string;
  status: string;
  dueAt: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  outletId: string;
  pickupOutletId: string;
  pickupOutletName: string;
  customerName: string;
  customerPhone: string;
}

export interface OrderDetail extends Omit<OrderSummary, 'customerName' | 'customerPhone' | 'pickupOutletName'> {
  specifications: Record<string, string | number>;
  customer: { id: string; fullName: string; phone: string };
  createdBy: string;
  cancelReason: string | null;
  payments: { id: string; outletId: string; method: PaymentMethod; amount: number; reference: string | null; createdAt: string }[];
}

export interface Expense {
  id: string;
  outletId: string;
  outletCode: string;
  category: string;
  amount: number;
  description: string;
  expenseDate: string;
  paymentMethod: PaymentMethod;
  createdBy: string;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface Notification {
  id: string;
  level: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}

export interface OutletReport {
  outlet: Outlet;
  sales: { billCount: number; voidedCount: number; voidedAmount: number; grossSales: number; discounts: number; tax: number; netSales: number; averageBill: number };
  payments: { byMethod: Record<string, number>; bySource: Record<string, number>; total: number };
  topProducts: { productItemId: string; name: string; quantity: number; revenue: number }[];
  hourly: { hour: number; netSales: number; bills: number }[];
  production: { productItemId: string; name: string; batches: number; quantity: number }[];
  ingredientsUsed: { itemId: string; name: string; baseUnit: string; quantity: number }[];
  transfers: { dispatched: { transfers: number; quantity: number }; received: { receipts: number; quantity: number } };
  wastage: { lines: { reason: string; name: string; baseUnit: string; quantity: number; estimatedValue: number }[]; estimatedValue: number };
  expenses: { byCategory: { category: string; amount: number; count: number }[]; total: number };
  purchases: { purchases: number; totalCost: number };
  customOrders: { count: number; value: number };
  stock: { products: number; units: number; retailValue: number };
  netAfterExpenses: number;
}

export interface DailyReport {
  date: string;
  timezone: string;
  generatedAt: string;
  isFinal: boolean;
  consolidated: {
    billCount: number;
    grossSales: number;
    discounts: number;
    tax: number;
    netSales: number;
    voidedCount: number;
    expenses: number;
    purchases: number;
    wastageValue: number;
    cashCollected: number;
    totalCollected: number;
    netAfterExpenses: number;
    productionUnits: number;
  };
  outlets: OutletReport[];
  openTransfers: { id: string; transferNo: string; status: string; fromOutletId: string; toOutletId: string }[];
  ordersDue: { id: string; orderNo: string; title: string; status: string; dueAt: string; customerName: string; totalAmount: number; paidAmount: number }[];
  lowStock: { outletId: string; outletCode: string; itemId: string; name: string; itemType: string; baseUnit: string; quantity: number; reorderLevel: number | null; status: 'LOW' | 'OUT' }[];
}

export interface SalesTrend {
  from: string;
  to: string;
  days: string[];
  rows: { day: string; outletId: string; netSales: number; bills: number }[];
}

export interface SalesBreakdown {
  from: string;
  to: string;
  timezone: string;
  totals: { bills: number; netSales: number; voidedCount: number };
  byProduct: { productId: string; sku: string; name: string; quantity: number; bills: number; netSales: number }[];
  byCashier: { userId: string; employeeId: string; fullName: string; role: string; bills: number; netSales: number; discounts: number }[];
  byOutlet: { outletId: string; code: string; name: string; bills: number; netSales: number; voidedCount: number }[];
  byMethod: { method: string; amount: number; payments: number }[];
}
