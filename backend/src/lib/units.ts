/**
 * Amounts are shown to people as units (1 unit = ₹1). Only GST invoices, which the law requires in
 * rupees, use the currency. Everything is stored in paise.
 */
export const units = (paise: number) => `${(paise / 100).toLocaleString('en-IN')} units`;
