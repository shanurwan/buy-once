# Real shop software, 30 December 2026

WooCommerce 11.4.2 on WordPress 7.2, PrestaShop 9.2.2 and nopCommerce 4.80.9, each in its own container, with `bench/real/setup.sh`. Models: Nemotron 3 Ultra (shops, and gives the second opinion) and Qwen 4 35B (reads pages), from NVIDIA's free API. For the crashes at WooCommerce and nopCommerce, Nemotron 3.5 Lightning read the pages, because Qwen had stopped answering.

| File | What it is |
|---|---|
| `repeat-*.json` | Ten repeat purchases at each shop, one after another. `waitedForModelMs` is the part of `ms` spent waiting for a model to read a page. |
| `price-raised-*.json` | Two purchases at each shop after its price went above what was approved. |
| `crash-*.json` | The buyer is killed at each moment around each write to disk, then started again. |
| `lookup-before-the-fix.txt` | From WooCommerce's log: the model looking for a lost order tries to log in and guesses order numbers. |
| `orders-*.tsv` | Every order for the shopper before and after each of these, from the shops' own databases (`bench/real/orders.sh`). |

`node bench/real/check.ts <orders before> <orders after> <rows>...` compares what the agent said with what the shops have.

The repeats at WooCommerce and nopCommerce and the raised prices ran a few hours before the rest. In between, four things changed in the code: the reason for a refusal is kept when a later page says too little, the model may not fill in passwords, it is told not to guess discount codes, and while it looks for a lost order it may only follow links. In one of the raised-price runs at WooCommerce it had tried codes such as FREESHIP. Before the first of these changes, nopCommerce's raised price was reported as "The total could not be read".

Between the repeats and the crashes, WooCommerce's sidebar disappeared. I don't know why. Its pages no longer matched the learned ones, so they were read again every time. In `crash-woocommerce.json`, moment 3, the reader could not find the total and nothing was bought.
