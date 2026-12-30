# Killed while paying, 30 December 2026

| File | What it is |
|---|---|
| `held-payments.json` | A program holds a payment in Playwright's `route()` and is killed. Did the payment arrive at the store? 10 times per browser, with a normal session (`plain`) and with this project's (`exit`). Repeat it with `node bench/held.ts`. |
| `public-version-*.txt` | `test/crash.test.ts` against commit 38f1a14, the version that was public before this one. Only the test and a worker that prints its result were added. Three runs. |
| `this-version-*.txt` | The same test against this version, three runs. |

A moment is one point just before or just after a write to disk. This version has fewer of them because it writes less. At each one the worker is killed, two new ones start at once, and a third runs after them. The test runs once with a store that answers and once with a store whose reply gets lost.
