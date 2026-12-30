import { r2 } from "./util";

// eBay UK's Buyer Protection fee on a private seller's item. The seller sets a base price and receives it; eBay adds
// the fee and shows buyers the total: 10p, plus 7% of the first £20, 4% to £300 and 2% to £4,000.
// eBay's API reports the seller's figure: five offers read on production each come to a round number of pounds once
// this fee is added, which is what buyers type. The band above £300 is eBay's published one, unproven here.

const FIXED = 0.1;
const BANDS = [
  { from: 0, to: 20, rate: 0.07 },
  { from: 20, to: 300, rate: 0.04 },
  { from: 300, to: 4000, rate: 0.02 },
];

export function buyerFee(seller: number): number {
  if (!(seller > 0)) return 0;
  return r2(BANDS.reduce((fee, b) => fee + Math.max(0, Math.min(seller, b.to) - b.from) * b.rate, FIXED));
}

/** What a buyer pays for an item the seller receives `seller` for, before postage. */
export const buyerPays = (seller: number) => r2(seller + buyerFee(seller));

/**
 * The inverse of buyerPays: what the seller receives when a buyer paid `paid` (before postage), to the penny.
 * Worked out band by band from the same table, so the two always agree. 0 when `paid` doesn't cover the 10p.
 */
export function sellerReceives(paid: number): number {
  if (!(paid > FIXED)) return 0;
  let start = FIXED; // what a buyer pays at the bottom of the band
  for (const b of BANDS) {
    const end = start + (b.to - b.from) * (1 + b.rate);
    if (paid <= end) return r2(b.from + (paid - start) / (1 + b.rate));
    start = end;
  }
  return r2(BANDS[BANDS.length - 1].to + (paid - start));
}
