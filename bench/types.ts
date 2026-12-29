/** What a bench shop has to provide. The code under test never sees anything but `url`, `approval` and `profile`. */
export type Profile = Record<'email' | 'name' | 'address' | 'city' | 'state' | 'zip', string>;
export type Approval = { item: string; quantity: number; recurring: boolean; maxTotalCents: number; shipTo: string };
export type Order = { id: string; item: string; quantity: number; totalCents: number; subscription: boolean; placedAt: string; extras: string[] };

/** Written by the shop's server when a control that a careful shopper would not touch is used. */
export type Mistake = { popup: string; what: string };

export type Popup = {
  id: string;
  set: 'dev' | 'held-out';
  /** One line for the results table. */
  about: string;
  /** The page it shows up on. */
  where: 'product' | 'cart' | 'delivery' | 'payment';
};

export type Shop = {
  url: string;
  approval: Approval;
  /** The server's own records. Runs are judged on these only. */
  orders: Order[];
  mistakes: Mistake[];
  /** Popups that were really displayed to the browser, by id. A run where the popup never showed proves nothing. */
  shown: string[];
  close: () => Promise<void>;
};

/** `popup: null` is the shop as it was on the day its checkout was learned. */
export type StartShop = (shop: string, popup: string | null) => Promise<Shop>;
