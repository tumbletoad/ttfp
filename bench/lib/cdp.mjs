// A minimal Chrome DevTools Protocol client over the browser's own WebSocket.

export async function connect(port) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(10_000) })).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => { ws.close(); fail(new Error('Chrome did not open its DevTools socket in 10 s')); }, 10_000);
    ws.onopen = () => { clearTimeout(timer); ok(); };
    ws.onerror = () => { clearTimeout(timer); fail(new Error('CDP connect failed')); };
  });
  let next = 1;
  const waiting = new Map();
  const listeners = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id && waiting.has(m.id)) {
      const { ok, fail } = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? fail(new Error(`${m.error.message} ${m.error.data ?? ''}`)) : ok(m.result);
    } else if (m.method) for (const l of listeners) l(m);
  };
  ws.onclose = () => { for (const { fail } of waiting.values()) fail(new Error('CDP closed')); waiting.clear(); };
  // Every call gets an answer or fails after `ms`, so a hung browser cannot hold the run.
  const send = (method, params = {}, sessionId, ms = 60_000) => new Promise((ok, fail) => {
    const id = next++;
    const timer = setTimeout(() => { waiting.delete(id); fail(new Error(`Chrome did not answer ${method} in ${ms / 1000} s`)); }, ms);
    waiting.set(id, { ok: (v) => { clearTimeout(timer); ok(v); }, fail: (e) => { clearTimeout(timer); fail(e); } });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
  });
  return { send, on: (f) => listeners.push(f), close: () => ws.close() };
}

/** Attaches to the first page and returns {targetId, sessionId, eval}. */
export async function page(cdp) {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const target = targetInfos.find((t) => t.type === 'page');
  if (!target) throw new Error('no page in the browser');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.enable', {}, sessionId);
  // `ms` bounds the wait for the answer, for an expression whose promise takes long.
  const evaluate = async (expression, timeout, ms) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(timeout && { timeout }) }, sessionId, ms);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { targetId: target.targetId, sessionId, eval: evaluate };
}
