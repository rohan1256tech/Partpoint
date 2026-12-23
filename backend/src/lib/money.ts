/** Amounts are stored in paise and shown as rupees: 125000 → "₹1,250", 12550 → "₹125.50". */
export const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
