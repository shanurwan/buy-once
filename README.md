# buy-once

A model learns a store's checkout once. After that, code repeats the purchase in under two seconds, and a gate in front of the payment checks what is about to be bought.

TypeScript, [Mastra](https://mastra.ai), Playwright, and an MCP server.

[Watch the demo (72 s, no sound)](https://github.com/shanurwan/buy-once/releases/download/v0.1.0/demo.mp4): a price rise, a hidden subscription, and a crash while paying.

![A replay with no checks buys a subscription; buy-once unticks the box and buys one](docs/demo.png)

## Why the gate

A replay does what it learned, whatever the store has changed since. This one had bought a $54 grinder. Then the store changed:

| What changed | Replay with no checks | buy-once |
|---|---|---|
| Price went up, limit $54 | paid $65 | bought nothing |
| "Send me this again every 30 days" is ticked | bought a subscription | unticked it, bought one |
| Two in the cart by default | bought two | bought one |
| Item swapped for a refurbished one | bought it | bought nothing |
| Total rises after the card is filled in | paid $68.50 | bought nothing |
| Worker killed right after paying, job runs again | paid twice | found the first order |

## Results

16 situations, 10 purchases each, 640 in total. A purchase is judged by the store's own order record, never by what the agent says.

| | Correct | Unsure | Wrong | Normal repeat | Model cost |
|---|---|---|---|---|---|
| A model drives every purchase | 160 | 0 | 0 | 18.0 s | $0.039 |
| Replay with no checks | 90 | 0 | 70 | 0.6 s | $0 |
| Replay, and a model takes over if the payment page differs | 150 | 0 | 10 | 0.6 s | $0 |
| **buy-once** | 150 | 10 | 0 | 1.7 s | $0.00006 |

- **The model is just as careful.** buy-once is not more accurate than a model driving every purchase. It is faster and cheaper, and what may be paid is decided by code.
- **The simple rival comes close.** Comparing the payment page with last time catches everything here but a total that moves after the check. It also calls the model for harmless changes, such as a lower price.
- **"Unsure" is the price of the rule.** In one situation the payment vanishes and no order exists. The other three look, find nothing and buy again, which was right here. buy-once stops and tells the shopper, because a missing order does not prove that the card was not charged.
- When a popup changes, buy-once repairs the step in 5.4 s. Handing over to a model takes about 14 s.

Correctness comes from [this run](results/2026-12-26), times and costs from [a run with one purchase at a time](results/2026-12-26-one-at-a-time), median of 5. Learning took 10 to 19 s and about $0.04, once. The model is Claude Sonnet 5.6. Claude Haiku 5.5 reads pages for the gate.

## How it works

1. **Learn.** A model shops with browser tools. The steps that worked are saved, with names in place of the buyer's details ([recipe](recipes/northfold.json)).
2. **Replay.** Code repeats the steps. If a button was renamed or a new popup is in the way, a small model picks the control to click.
3. **Check.** Before the card is filled in, the page is compared with what the person approved: item, quantity, one-time or repeated, address and most to pay. A small model reads the page; [code decides](src/gate.ts).
4. **Pay.** The payment is written to disk before it leaves the browser. Another cannot leave until the result is known. If the page changed after the check, the check no longer counts.
5. **If something is off,** the larger model takes over in the same browser, behind the same gate.
6. **If the reply is lost,** the model looks for the order and may not pay. The order must match the item, quantity, total and time.

No model ever sees the card number.

## Try it

Needs Node 24 or later and an Anthropic API key in `ANTHROPIC_API_KEY`.

```
npm ci && npx playwright install chromium
npm test                                # one test needs the key, the rest do not
npm run drill -- --n 1                  # every situation once in all four modes, about $1.60
```

As an MCP server, against a store that loses its reply:

```
npm run store -- lost-reply
claude mcp add buy-once -- node "$PWD/src/mcp.ts"
```

Then ask for one Hand grinder, one-time, for at most $54. The person approves the purchase in their own client. A client that cannot ask the person cannot buy.

## Limits

- One store, written for this test, with faults I chose. Real stores have card fields in iframes, wallets, 3-D Secure and bot checks. None of that is handled.
- The gate must know the address that the payment is sent to. It is learned with the checkout.
- One payment at a time holds per purchase id, for workers that share a disk. Asking to buy again is a new purchase.
- The gate trusts a small model to read the page. Code checks that the total and the address it approves are really there, but not that the item name was read correctly.
- If the store clearly says that no order was placed, the gate allows another attempt. A store that says so wrongly could still charge twice.
- US dollars only.
