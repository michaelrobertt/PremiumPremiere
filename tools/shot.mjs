// shot.mjs - captura o painel CEP como PNG (somente UI, nunca a tela do sistema)
// uso: node shot.mjs <porta> <arquivo.png> [--full]
const [port, out, ...rest] = process.argv.slice(2);
const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
const page = list.find(t => t.type === "page");
if (!page) { console.log("SEM_TARGET"); process.exit(2); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
function send(method, params = {}) {
  return new Promise((res, rej) => { const mid = ++id; pending.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method, params })); });
}
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
});
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });
const metrics = await send("Page.getLayoutMetrics");
const params = { format: "png", fromSurface: true, captureBeyondViewport: rest.includes("--full") };
if (rest.includes("--full")) params.clip = { x: 0, y: 0, width: metrics.cssContentSize.width, height: metrics.cssContentSize.height, scale: 1 };
const shotData = await send("Page.captureScreenshot", params);
const fs = await import("node:fs");
fs.writeFileSync(out, Buffer.from(shotData.data, "base64"));
console.log("OK " + metrics.cssLayoutViewport.clientWidth + "x" + metrics.cssLayoutViewport.clientHeight + " -> " + out);
ws.close();
process.exit(0);