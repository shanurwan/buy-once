import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** One payment that left, or may have left. `outcome` is null until the store has been clear about it. */
export type Payment = { attempt: number; totalCents: number | null; sentAt: string; outcome: 'ordered' | 'not_ordered' | null; orderId: string | null };

/**
 * What became of the money, on disk. The rule that matters is the index: a purchase can have one payment that is unsettled
 * or successful, never two. SQLite enforces it for every worker at once, and a crash leaves a payment either in here or not.
 */
const SCHEMA = `
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = EXTRA;
CREATE TABLE IF NOT EXISTS payment (
  purchase TEXT NOT NULL, attempt INTEGER NOT NULL, total_cents INTEGER, sent_at TEXT NOT NULL,
  outcome TEXT CHECK (outcome IN ('ordered', 'not_ordered')), order_id TEXT,
  PRIMARY KEY (purchase, attempt)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_payment ON payment (purchase) WHERE outcome IS NOT 'not_ordered';`;

export class Journal {
  #db: DatabaseSync;
  readonly purchase: string;

  constructor(dir: string, purchase: string) {
    mkdirSync(dir, { recursive: true });
    this.purchase = purchase;
    this.#db = new DatabaseSync(`${dir}/payments.db`);
    this.#db.exec(SCHEMA);
  }

  last(): Payment | null {
    return (this.#db.prepare('SELECT attempt, total_cents AS totalCents, sent_at AS sentAt, outcome, order_id AS orderId FROM payment WHERE purchase = ? ORDER BY attempt DESC LIMIT 1').get(this.purchase) as Payment | undefined) ?? null;
  }

  /** Call before the payment leaves. False if it may not: this attempt was used, or another payment is unsettled or went through. */
  send(attempt: number, totalCents: number) {
    return this.#db.prepare('INSERT INTO payment (purchase, attempt, total_cents, sent_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(this.purchase, attempt, totalCents, new Date().toISOString()).changes === 1;
  }

  settle(outcome: 'ordered' | 'not_ordered', orderId: string | null = null) {
    const open = this.#db.prepare('UPDATE payment SET outcome = ?, order_id = ? WHERE purchase = ? AND outcome IS NULL').run(outcome, orderId, this.purchase);
    // The store says that there is an order, though no payment was seen leaving.
    if (!open.changes && outcome === 'ordered') this.#db.prepare("INSERT INTO payment (purchase, attempt, sent_at, outcome, order_id) VALUES (?, ?, ?, 'ordered', ?) ON CONFLICT DO NOTHING").run(this.purchase, (this.last()?.attempt ?? 0) + 1, new Date().toISOString(), orderId);
  }

  ordersOfOtherPurchases() {
    return new Set((this.#db.prepare('SELECT order_id AS id FROM payment WHERE purchase <> ? AND order_id IS NOT NULL').all(this.purchase) as { id: string }[]).map((r) => r.id));
  }

  close() { this.#db.close(); }
}
