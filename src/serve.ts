import { FAULTS, startStore, type Fault } from './store.ts';

// The store on its own, for trying the MCP server by hand: npm run store -- lost-reply
const fault = (process.argv[2] ?? 'none') as Fault;
if (!FAULTS.includes(fault)) { console.error(`Pick one of: ${FAULTS.join(', ')}`); process.exit(1); }
const store = await startStore(fault, () => console.log('order received:', JSON.stringify(store.orders.at(-1))), 4100);
console.log(`Northfold Coffee (${fault}) on ${store.url}`);
