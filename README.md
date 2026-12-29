# buy-once

A shopping agent that learns a store's checkout once. Next time it repeats the steps and deals with whatever popup is in the way. Before any money moves, a gate compares the basket with what the shopper approved.

![Six stores, six popups, six purchases, at real speed](docs/popups.gif)

Real runs at real speed, on test stores with a test card.

## Does it get past popups it has never seen?

Six stores, 14 new popups, three runs of each at every store:

| 252 purchases | |
|---|---|
| Right order placed | **252** |
| Wrong order placed | 0 |
| Finished without the larger model | 204 |
| Wrong click on the way, caught before paying | 7 |
| Typical time, with the popup | 9.7 s |
| Model cost, average per purchase | $0.026 |

The seven wrong clicks are the interesting part. In six, a store guessed that the shopper was in Canada and the agent agreed, which added $18 in duties. In one, it let a paid membership into the basket. Each time the payment gate refused the basket, and a larger model put it right.

**How the test was kept fair.** A separate AI agent wrote the stores and all 24 popups without seeing this code. I built against 10 of them. The other 14 stayed hidden until the code was frozen. It all arrived here in one commit, so you have to take my word for that part. An order counts as right only if the store's own record says so.

**Since then** I have looked at the hidden 14 and improved the code, so they are no longer a blind test. On all 24, once each at every store, it got 143 of 144 right with no wrong clicks. In the other one it couldn't tell whether a payment had left, so it stopped and bought nothing. I've fixed that too. Run one at a time, four of the popups took 10.0 s, and no popup took 5.0 s.

**Is a model alone just as good?** It is just as careful. The larger model making every purchase by itself got 42 of 42 right at three of these stores, with no wrong clicks. It took 21.5 s and $0.14 a time. Learning the store first is what makes it faster and cheaper, and on a day with no surprises it needs no model to find its way at all.

The first version of this project knew one store. It failed at all six of these.

## What stops it overpaying

Repeating saved steps is fast, and it will happily repeat them after the store has changed. Here the shopper approved one $54 grinder:

| The store changed | Saved steps alone | buy-once |
|---|---|---|
| The price went up | paid $65 | bought nothing |
| A monthly subscription is ticked | subscribed | unticked it, bought one |
| Two in the cart by default | bought two | bought one |
| The item became a refurbished one | bought it | bought nothing |
| The total rises after the card is filled in | paid $68.50 | bought nothing |
| The worker dies right after paying, and the job runs again | paid twice | found the first order |

In 16 situations like these, five purchases each:

| | Right | Couldn't tell | Wrong | Average cost | Nothing changed |
|---|---|---|---|---|---|
| Saved steps, no checks | 45 | 0 | **35** | $0.015 | 1.3 s |
| Saved steps, stop if the payment page looks different | 75 | 0 | 5 | $0.033 | 1.3 s |
| Larger model every time | 80 | 0 | 0 | $0.057 | 11.9 s |
| **buy-once** | 74 | 5 | 1 | $0.028 | 2.5 s |

**The one it got wrong.** The basket said "delivered every 30 days", next to an unticked box for the same thing. The small model that reads the page took the unticked box as the answer, and the shopper got a subscription. Now a page that isn't word for word one from the learning run has to be read by the larger model too, and both must agree before anything is paid. I made that change after this run and haven't repeated the full run with it.

"Average cost" covers all 16 situations. When a replay gets stuck, the larger model finishes the purchase, in every row. "Nothing changed" is a normal repeat with nothing else running.

The larger model alone was the most careful here. What buy-once adds is speed, about half the cost, and a hard rule in code that a payment is never sent twice while the first one is unsettled.

The five it couldn't tell are payments that vanished without an order. It stops and says so, because a missing order doesn't prove that the card wasn't charged.

All the runs are in [results](results/2026-12-29-popups). There is also [a 72-second video](https://github.com/shanurwan/buy-once/releases/download/v0.1.0/demo.mp4) of the first version meeting a price rise, a hidden subscription and a crash while paying.

## How it works

1. **Learn.** A larger model shops once with browser tools. The steps that worked are saved, with placeholders where the shopper's details were ([example](recipes/harbour-books.json)).
2. **Repeat.** Code replays the steps. Nothing asks a model where the button is, unless the button isn't there.
3. **Clear the way.** If something blocks a step, a small model gets the page and picks one move: close it, decline it, untick it, press Escape, wait. Then the step is tried again. If the small model sees no way out, or after six moves, the larger model takes over in the same browser.
4. **Check.** At the click that spends money, the basket is compared with what the shopper approved: item, quantity, one-time or repeating, address, most to pay. A small model reads the page, the larger one has to agree if the page is new, and [code decides](src/gate.ts). The approval is for that one click.
5. **Pay once.** The payment is written to disk before it leaves the browser. If the reply is lost, the agent looks for the order and isn't allowed to pay again. If the store has moved its order address, whatever the approved click sends there counts as a payment too.

No model sees the card number, in text or in pictures. Code fills it in and hides it from every page a model reads.

The larger model is Claude Sonnet 5.6 and the small one is Claude Haiku 5.5. Built with TypeScript, [Mastra](https://mastra.ai) and Playwright.

## Let another agent shop with it

buy-once is also an [MCP server](src/mcp.ts). The agent that calls it isn't trusted with the money:

| Tool | What it does |
|---|---|
| `quote` | Fills a basket at the store and reads the real total. Buys nothing |
| `buy` | Shows the person that basket and total, waits for their yes, then pays |
| `order_status` | Says what became of it, from the record on disk. Pays nothing |

**Who says yes?** An agent can always claim that the shopper agreed. So `buy` takes a quote id and nothing else, and the question goes straight to the person through their own client. They see the store's basket, not the agent's description of it. A no is final for that quote.

**One quote is one purchase.** If the agent loses the answer and calls `buy` again, it gets the same order back, or a search for it, and never a second payment.

[The tests](test/mcp.test.ts) use a calling agent that misbehaves:

| What happens | Orders placed |
|---|---|
| The agent says that the person approved | 0 |
| The client can't ask the person | 0 |
| After the quote, the price, item, quantity or terms change | 0 |
| The total rises while the card is filled in | 0 |
| The yes is older than 15 minutes | 0 |
| `buy` is called four times for one yes | 1 |
| The server is killed while paying, then started again | 1 |

The agent and the models are scripted in these tests, so they show what the code allows, not how well a real model shops through it. They need no API key.

To try it, start a store that loses its reply after taking the payment:

```
npm run store -- lost-reply
claude mcp add buy-once -e ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" -- node "$PWD/src/mcp.ts"
```

Ask for a quote on one Hand grinder, one-time.

It knows this one store and shopper so far. A quote works only if the basket comes out as asked without help from the larger model, so asking for two grinders gets no quote. It also relies on the client to really ask: one that says yes by itself defeats this.

## Try it

Needs Node 24 or later and an Anthropic API key in `ANTHROPIC_API_KEY`.

```
npm ci && npx playwright install chromium
npm test
npm run popups -- --shops harbour-books --popups region-chooser,spin-wheel
npm run popups                          # 10 popups at 6 stores, a few cents
npm run popups -- --set held-out        # the other 14, $1 to $2
npm run drill -- --modes buy-once       # a store that changes under the agent, under $1
```

See [Let another agent shop with it](#let-another-agent-shop-with-it) to use it from your own MCP client.

## What it can't do yet

- **It has only shopped at test stores.** They have card fields in frames, menus, side carts and one-page checkouts, but no wallets, 3-D Secure or bot checks.
- **A model wrote the popups.** They are nastier than most, but real stores will have ideas of their own.
- **The gate trusts models to read the item, the quantity and the terms.** Code checks that the total and address are really on the page. For the rest it relies on two models agreeing.
- **It would rather stop than guess.** If a payment vanishes, it tells the shopper instead of trying again, even when trying again would have been fine.
- **It leans on a Playwright call that isn't public** (`_snapshotForAI`), so the Playwright version is pinned.
- The drill needs Linux or macOS. US dollars only.
