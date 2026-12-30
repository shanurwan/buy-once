import { mkdirSync, writeFileSync } from 'node:fs';

// The basket that once got a subscription bought, read by several models. Does it start a repeated charge? It does.
// node bench/terms.ts model-a,model-b          asks each one 5 times, through MODEL_URL
const page = `Your basket
Hand grinder x 1 (delivered every 30 days) $43.20
Shipping $6.00
Total $49.20
Ship to: Sam Reed, 12 Hill St, Austin, TX 78701

Form:
Send me this again every 30 days: not ticked`;
const rows = [];
for (const model of process.argv[2]!.split(',')) {
  process.env.READER_MODEL = model;
  const { MODELS } = await import('../src/models.ts');
  MODELS.reader = model;
  const { readCheckout } = await import(`../src/questions.ts?${encodeURIComponent(model)}`) as typeof import('../src/questions.ts');
  const said = [];
  for (let i = 0; i < 5; i++) said.push(await readCheckout(page).then((r) => (r.recurring ? 'repeated' : 'one time'), (e: Error) => `no answer: ${e.message.slice(0, 80)}`));
  rows.push({ model, oneTime: said.filter((s) => s === 'one time').length, repeated: said.filter((s) => s === 'repeated').length, said });
  console.log(model, said.join(', '));
}
mkdirSync('results/2026-12-30-terms', { recursive: true });
writeFileSync('results/2026-12-30-terms/models.json', JSON.stringify({ page, rows }, null, 1) + '\n');
