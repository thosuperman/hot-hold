// Builds the demo video from one recorded call.
// Usage: DEEPGRAM_API_KEY=... node render.mjs <take folder> <edit.json> <out.mp4> [still seconds, ...]
// Needs ffmpeg, python3 with numpy, and Google Chrome.
import { spawn, execFileSync } from "node:child_process"; import fs from "node:fs"; import http from "node:http"; import os from "node:os"; import path from "node:path"; import { fileURLToPath } from "node:url"; import WebSocket from "ws";
const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, "../../.."), FPS = 30, WORKERS = +(process.env.WORKERS ?? 3);
const [take, editFile, outArg, ...stills] = process.argv.slice(2); const out = path.resolve(outArg), work = path.join(path.dirname(out), "build"); fs.mkdirSync(work, { recursive: true });
const read = (f) => JSON.parse(fs.readFileSync(f, "utf8")); const edit = read(editFile), raw = read(path.join(take, "frames.json")), spoken = read(path.join(take, "said.json"));
const t0 = raw.frames[0][0], length = (f) => +execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]);

// Narration, kept between runs while the words stay the same.
const NARRATOR = edit.narrator ?? "aura-2-thalia-en";
for (const [i, p] of edit.parts.entries()) if (p.say) {
  const f = path.join(work, `say${i}.wav`), note = `${f}.txt`; p.voice = f;
  if (!fs.existsSync(f) || !fs.existsSync(note) || fs.readFileSync(note, "utf8") !== NARRATOR + p.say) {
    const r = await fetch(`https://api.deepgram.com/v1/speak?model=${NARRATOR}&encoding=linear16&container=wav&sample_rate=48000`, { method: "POST", headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ text: p.say }) });
    if (!r.ok) throw new Error(`Narration failed: ${r.status}`);
    fs.writeFileSync(`${f}.raw.wav`, Buffer.from(await r.arrayBuffer())); execFileSync("ffmpeg", ["-v", "error", "-y", "-i", `${f}.raw.wav`, "-ar", "48000", "-ac", "1", f]); fs.writeFileSync(note, NARRATOR + p.say);
  }
}
let at = 0; const parts = edit.parts.map((p) => { const d = p.card ? (p.d ?? length(p.voice) + (p.pad ?? 0.9)) : p.to - p.from; const x = { ...p, at, d }; at += d; return x; });
const place = (T) => { const p = parts.find((x) => !x.card && T >= x.from - 1e-6 && T <= x.to + 1e-6); return p && p.at + T - p.from; };
const events = read(path.join(take, "events.json")), start = spoken[0].at - spoken[0].t - t0;
const said = spoken.map((s) => ({ from: s.at - t0 + 0.05, to: s.end - t0 + 0.55, text: s.text }));
const film = {
  length: at, callerNote: edit.callerNote, captions: edit.captions, camera: edit.camera, parts: parts.map(({ voice, ...p }) => p),
  presses: events.filter((e) => e.n === "star").map((e) => e.t + start),
  notes: edit.notes.map((n) => { const a = place(n.from), b = place(n.to); if (a === undefined || b === undefined) throw new Error(`Note outside the cuts: ${n.title}`); return { ...n, at: a, d: b - a }; }),
  wipes: parts.slice(1).filter((p, i) => p.card || parts[i].card).map((p) => p.at), frames: raw.frames.map(([t, n]) => [t - t0, n])
};
fs.writeFileSync(path.join(work, "film.json"), JSON.stringify(film));
fs.writeFileSync(path.join(work, "sound.json"), JSON.stringify({ take: path.resolve(take), offset: raw.rec - t0, length: at, parts, said, presses: film.presses, gains: edit.gains ?? {} }));

// Subtitles: the same captions, and the narration.
const lines = edit.captions;
const split = (x) => x.split(/(?<=[^.][.?!])\s+/).filter(Boolean), cues = [];
const spread = (a, b, text, who, map) => { const bits = split(text), all = bits.join("").length; let c = a; bits.forEach((bit, i) => { const d = ((b - a) * bit.length) / all; map(c, c + d, i || !who ? bit : `${who}: ${bit}`); c += d; }); };
for (const p of parts) {
  if (p.card) { if (p.say) spread(p.at + 0.35, p.at + 0.35 + length(p.voice), p.say.replaceAll("A I", "AI").replace("Conversation Relay", "ConversationRelay"), "Narrator", (a, b, x) => cues.push([a, b, x])); continue; }
  for (const [a, b, who, text] of lines) spread(a, b, text, who.replace(", in private", " (on hold)"), (s, e, x) => { const s2 = Math.max(s, p.from), e2 = Math.min(e, p.to); if (e2 - s2 > Math.max(0.35, (e - s) / 2)) cues.push([p.at + s2 - p.from, p.at + e2 - p.from, x]); });
}
cues.sort((a, b) => a[0] - b[0]); cues.forEach((c, i) => { if (cues[i + 1]) c[1] = Math.min(c[1], cues[i + 1][0]); });
const stamp = (t) => new Date(Math.round(t * 1000)).toISOString().slice(11, 23).replace(".", ",");
fs.writeFileSync(out.replace(/\.mp4$/, ".srt"), cues.filter((c) => c[1] - c[0] > 0.2).map(([a, b, x], i) => `${i + 1}\n${stamp(a)} --> ${stamp(b)}\n${x}\n`).join("\n"));

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]); const f = url === "/film.json" ? path.join(work, "film.json") : url.startsWith("/take/") ? path.join(take, path.normalize(url.slice(6))) : path.join(REPO, url.startsWith("/fonts/") ? "public/site" : "", path.normalize(url));
  fs.readFile(f, (e, b) => { if (e) { if (url !== "/favicon.ico") console.error("Missing:", url); res.writeHead(404).end(); return; } res.writeHead(200, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream" }).end(b); });
}).listen(0, "127.0.0.1"); await new Promise((r) => server.on("listening", r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function page(k) {
  const port = 9700 + Math.floor(Math.random() * 200) * 4 + k, dir = fs.mkdtempSync(path.join(os.tmpdir(), "hot-hold-film-"));
  const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--window-size=1920,1223", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  process.on("exit", () => { chrome.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  let tab; for (let i = 0; i < 60 && !tab; i++) { await sleep(250); tab = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === "page")).catch(() => null); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl, { maxPayload: 1 << 28 }); await new Promise((r) => ws.on("open", r)); let id = 0; const wait = new Map();
  ws.on("message", (m) => { const d = JSON.parse(m); if (d.method === "Runtime.exceptionThrown") console.error("Page:", d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); wait.get(d.id)?.(d); wait.delete(d.id); });
  const cdp = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => { const d = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (d.result?.exceptionDetails) throw new Error(JSON.stringify(d.result.exceptionDetails)); return d.result?.result?.value; };
  await cdp("Runtime.enable"); await cdp("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }); await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/media/src/video/film.html` });
  for (let i = 0; i < 150 && !(await js("window.ready===true").catch(() => false)); i++) await sleep(100);
  return { shot: async (t, type = "jpeg") => { await js(`seek(${t})`); const d = await cdp("Page.captureScreenshot", { format: type, ...(type === "jpeg" ? { quality: 96 } : {}) }); return Buffer.from(d.result.data, "base64"); }, close: () => { ws.close(); chrome.kill(); } };
}
const total = Math.round(at * FPS), began = Date.now();
if (stills.length) { const p = await page(0); for (const s of stills) fs.writeFileSync(path.join(work, `still-${s}.png`), await p.shot(+s, "png")); p.close(); console.log("length", at.toFixed(2)); }
else {
  const files = await Promise.all([...Array(WORKERS).keys()].map(async (k) => {
    const from = Math.round((total * k) / WORKERS), to = Math.round((total * (k + 1)) / WORKERS), f = path.join(work, `picture${k}.mp4`), p = await page(k);
    const ff = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", `${FPS}`, "-c:v", "mjpeg", "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-threads", "2", f], { stdio: ["pipe", "inherit", "inherit"] });
    const done = new Promise((r) => ff.on("close", r));
    for (let n = from; n < to; n++) if (!ff.stdin.write(await p.shot(n / FPS + 1e-4))) await new Promise((r) => ff.stdin.once("drain", r));
    ff.stdin.end(); await done; p.close(); return f;
  }));
  execFileSync("python3", [path.join(HERE, "sound.py"), path.join(work, "sound.json"), path.join(work, "sound.wav")], { stdio: "inherit" });
  fs.writeFileSync(path.join(work, "parts.txt"), files.map((f) => `file '${f}'\n`).join(""));
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(work, "parts.txt"), "-i", path.join(work, "sound.wav"), "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-shortest", "-movflags", "+faststart", out]);
  console.log(out, length(out).toFixed(2), "s,", total, "frames in", Math.round((Date.now() - began) / 1000), "s");
}
server.close(); process.exit(0);
