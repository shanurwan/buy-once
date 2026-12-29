# Results, 29 December 2026

| File | What it is |
|---|---|
| `blind-1.json`, `blind-2.json` | 14 popups the author had not seen, at 6 stores: one run each, then two more. The code was frozen between them. Includes 18 purchases with no popup. |
| `after-held-out.json`, `after-dev.json` | A later version on the same 14 popups and on the 10 it was built against. Not blind. |
| `larger-model-alone.json` | The larger model makes every purchase, on the 14 popups at 3 of the stores. |
| `one-at-a-time.json` | Times with nothing else running. The runs above shared the machine with 5 to 9 others. |
| `store-changes.json` | 16 situations at a store that changes, 5 purchases each, 4 ways of buying. Its buy-once rows are from an earlier version. |
| `store-changes-buy-once.json` | The same for buy-once in the later version, with the one wrong order. |
| `store-changes-one-at-a-time.json` | The normal repeat purchase, one at a time. |

The code here is newer than all of these runs: a second model now has to agree before paying, and small messages that a popup sends no longer count as a payment.

`mistakes` lists what the store saw the agent do wrong on the way. `result` is judged by the store's order record.
