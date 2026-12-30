import { anthropic } from '@ai-sdk/anthropic';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

const { MODEL_URL, MODEL_KEY, MODEL_GAP_MS } = process.env;

/** Free tiers let through a few questions a minute, so they can be told to leave at least this far apart, and wait when told to. */
let free = 0;
const paced: typeof fetch = async (...request) => {
  for (let refusals = 0; ; refusals++) {
    const at = Math.max(Date.now(), free);
    free = at + Number(MODEL_GAP_MS ?? 0);
    await new Promise((r) => setTimeout(r, at - Date.now()));
    const reply = await fetch(...request);
    if (reply.status !== 429 || refusals === 5) return reply;
    free = Math.max(free, Date.now() + 10_000 * (refusals + 1));
  }
};

/** Any service that speaks the OpenAI chat format, if MODEL_URL is set. Otherwise Claude. */
const other = MODEL_URL ? createOpenAICompatible({ name: 'other', baseURL: MODEL_URL, apiKey: MODEL_KEY ?? process.env.NVIDIA_API_KEY, fetch: paced }) : null;
export const isClaude = !other;
export const modelNamed = (id: string) => (other ? other(id) : anthropic(id));

/** USD per million tokens: input, output. */
const PRICES: Record<string, [number, number]> = { 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-6': [2, 10], 'claude-opus-5-6': [4, 20] };
/** NaN, not zero, for a model whose price is not known here. */
export const priceOf = (id: string): [number, number] => PRICES[id] ?? [NaN, NaN];

/** `shopper` drives the browser. `reader` answers small questions about a page. `second` has to agree before money moves. */
export const MODELS = {
  shopper: process.env.SHOPPER_MODEL ?? 'claude-sonnet-5-6',
  reader: process.env.READER_MODEL ?? 'claude-haiku-5-5',
  second: process.env.SECOND_READER_MODEL ?? 'claude-sonnet-5-6',
};
