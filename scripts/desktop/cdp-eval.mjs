// Evaluate JS in the running desktop app (started with --remote-debugging-port, default 9333).
// Usage: node scripts/desktop/cdp-eval.mjs '<expression>' [port]
const [expr, port = process.env.CDP_PORT ?? '9333'] = process.argv.slice(2);
const pages = await (await fetch(`http://localhost:${port}/json`)).json();
const page = pages.find((p) => p.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true } }));
ws.addEventListener('message', (m) => {
  const d = JSON.parse(m.data);
  if (d.id !== 1) return;
  console.log(JSON.stringify(d.result?.result?.value ?? d.result ?? d, null, 1));
  ws.close();
});
