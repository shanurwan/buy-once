/** The most to pay is exactly what each shop asks, with shipping. */
export const SHOPS: Record<string, { url: string; item: string; maxTotalCents: number }> = {
  woocommerce: { url: 'http://127.0.0.1:4201', item: 'Long Sleeve Tee', maxTotalCents: 3100 },
  prestashop: { url: 'http://127.0.0.1:4203', item: 'Mug The best is yet to come', maxTotalCents: 1890 },
  nopcommerce: { url: 'http://127.0.0.1:4204', item: 'Night Visions', maxTotalCents: 280 },
};
