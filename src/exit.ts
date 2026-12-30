import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import type { Browser, BrowserContext } from 'playwright';

/**
 * The browser's only way out, and it runs inside the worker.
 *
 * The gate holds a payment in the browser while it decides. If the worker is killed at that moment, Chromium and WebKit
 * do not drop what is being held: they send it. The store gets an order that nobody approved or wrote down, and the next
 * worker pays again. With this proxy in between, whatever they let go of has nowhere to go, because the operating system
 * closes these connections together with the worker. It passes everything on unread, so HTTPS stays sealed.
 */
async function startExit() {
  const server = http.createServer((req, res) => {
    const { 'proxy-connection': _, ...headers } = req.headers;
    const out = http.request(req.url!, { method: req.method, headers }, (reply) => { res.writeHead(reply.statusCode!, reply.rawHeaders); reply.pipe(res); reply.on('error', () => res.destroy()); });
    out.on('error', () => res.destroy());
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  server.on('connect', (req, browser: net.Socket, head) => {
    const { hostname, port } = new URL(`http://${req.url}`);
    const store = net.connect(Number(port || 80), hostname.replace(/^\[|\]$/g, ''), () => {
      browser.write('HTTP/1.1 200 Connection established\r\n\r\n');
      store.write(head);
      store.pipe(browser).pipe(store);
    });
    const end = () => { store.destroy(); browser.destroy(); };
    for (const s of [store, browser]) s.on('error', end).on('close', end);
  });
  server.on('clientError', (_, socket) => socket.destroy());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

/** A clean browser session that cannot send anything once this process is gone. */
export async function openSession(browser: Browser): Promise<BrowserContext> {
  const exit = await startExit();
  try {
    // Chromium goes around a proxy for local addresses unless told not to. Many themes scroll smoothly, and a control that
    // is still moving cannot be clicked, so ask for less motion.
    const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', proxy: { server: exit.url, bypass: '<-loopback>' } });
    context.on('close', exit.close);
    return context;
  } catch (e) { exit.close(); throw e; }
}
