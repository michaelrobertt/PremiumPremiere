// cdp.mjs - inspeciona os paineis CEP via DevTools Protocol
// uso: node cdp.mjs <porta> "<expressao js>" [--reload] [--wait ms] [--title]
const args = process.argv.slice(2);
const port = Number(args[0]);
let expr = args[1] && !args[1].startsWith("--") ? args[1] : "1";
const fi = args.indexOf("--file");
if (fi >= 0) {
  const nodeFs = await import("node:fs");
  expr = nodeFs.readFileSync(args[fi + 1], "utf8");
}
const reload = args.includes("--reload");
const wi = args.indexOf("--wait");
const waitMs = wi >= 0 ? Number(args[wi + 1]) : 2500;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
const page = list.find(t => t.type === "page");
if (!page) { console.log("SEM_TARGET"); process.exit(2); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const logs = [];
const errs = [];

function send(method, params = {}) {
  return new Promise((res, rej) => {
    const mid = ++id;
    pending.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}

ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result);
    return;
  }
  if (msg.method === "Runtime.consoleAPICalled") {
    const txt = (msg.params.args || []).map(a => a.value ?? a.description ?? a.type).join(" ");
    logs.push(msg.params.type + ": " + txt);
  }
  if (msg.method === "Runtime.exceptionThrown") {
    const d = msg.params.exceptionDetails;
    errs.push((d.exception && (d.exception.description || d.exception.value)) || d.text);
  }
  if (msg.method === "Log.entryAdded") {
    const e = msg.params.entry;
    if (e.level === "error" || e.level === "warning") errs.push(e.level + " " + e.text + (e.url ? " @" + e.url : ""));
  }
});

await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
if (reload) {
  await send("Page.reload", { ignoreCache: true });
  await sleep(waitMs);
}
let value;
try {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  value = r.result && (r.result.value !== undefined ? r.result.value : r.result.description);
} catch (e) {
  value = "ERRO: " + e.message;
}
console.log("TAB: " + page.title + " | " + page.url);
console.log("RESULT: " + (typeof value === "string" ? value : JSON.stringify(value)));
if (logs.length) console.log("CONSOLE:\n" + logs.slice(-30).join("\n"));
if (errs.length) console.log("ERRORS:\n" + errs.slice(-20).join("\n"));
ws.close();
process.exit(0);