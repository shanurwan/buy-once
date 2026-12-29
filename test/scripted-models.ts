import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stands in for the Anthropic API, so that the tests cost nothing and always get the same answers. It reads Northfold's
 * pages with patterns. When it is asked to drive the browser, it gives up at once. So these tests show what the code
 * around the models allows. They say nothing about how well a real model reads or shops.
 */
function answer(prompt: string): unknown {
  const page = prompt.slice(prompt.lastIndexOf('<page>'));
  if (prompt.includes('This is one page of a checkout')) {
    const item = page.match(/^(Hand grinder.*?) x (\d+)( \(delivered every 30 days\))?/m);
    return {
      items: item ? [{ name: item[1], quantity: Number(item[2]) }] : [],
      total: page.match(/^Total\s+(\$[\d.,]+)/m)?.[1] ?? null,
      recurring: Boolean(item?.[3]) || /^Send me this again every 30 days: ticked/m.test(page),
      shipTo: page.match(/^Ship to: (.+)/m)?.[1] ?? null,
    };
  }
  if (prompt.includes('has just submitted payment')) {
    const id = page.match(/Order (NF-\d+) confirmed/)?.[1] ?? null;
    return { outcome: id ? 'ordered' : 'unclear', orderId: id };
  }
  if (prompt.includes('A saved script is repeating a purchase')) return { in_the_way: 'unknown', action: 'none', ref: null, option: null };
  if (prompt.includes('List every order')) return { orders: [] };
  if (prompt.includes('payment card')) return { fields: [] };
  return null;
}

export async function startModels() {
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls++;
    const { model, stream, messages, tools } = JSON.parse(body) as { model: string; stream?: boolean; messages: { content: string | { text?: string }[] }[]; tools?: { name: string }[] };
    const prompt = messages.flatMap((m) => (typeof m.content === 'string' ? [m.content] : m.content.map((c) => c.text ?? ''))).join('\n');
    const said = answer(prompt);
    const block = said && tools?.some((t) => t.name === 'json')
      ? { type: 'tool_use', id: 'toolu_1', name: 'json', input: said }
      : { type: 'text', text: said ? JSON.stringify(said) : 'I stopped.\n\nRESULT: UNKNOWN' };
    const usage = { input_tokens: 1, output_tokens: 1 };
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model, stop_sequence: null, usage };
    const stop_reason = block.type === 'text' ? 'end_turn' : 'tool_use';
    if (!stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ...message, content: [block], stop_reason })); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { ...message, content: [], stop_reason: null } });
    send('content_block_start', { index: 0, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } });
    send('content_block_delta', { index: 0, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(said) } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage });
    send('message_stop', {});
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, calls: () => calls, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
