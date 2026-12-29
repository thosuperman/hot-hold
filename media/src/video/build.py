"""Builds the demo video from one recorded call. Usage: build.py <submission folder> <edit.json> <out.mp4>
Needs ffmpeg, Google Chrome and DEEPGRAM_API_KEY (for the closing narration)."""
import base64, functools, http.server, json, os, pathlib, re, subprocess as sp, sys, threading, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

REPO = pathlib.Path(__file__).resolve().parents[3]
root, edit, out = pathlib.Path(sys.argv[1]), json.load(open(sys.argv[2])), pathlib.Path(sys.argv[3]).resolve()
tmp = root / "build"; tmp.mkdir(exist_ok=True)
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
run = lambda *a: sp.run([str(x) for x in a], check=True)

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
web = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(REPO)))
threading.Thread(target=web.serve_forever, daemon=True).start()

def draw(name, **query):
    png = tmp / f"{name}.png"; png.unlink(missing_ok=True)
    p = sp.Popen([CHROME, "--headless=new", f"--user-data-dir={tmp}/chrome-{name}", "--window-size=1920,1080", "--hide-scrollbars", "--default-background-color=00000000",
                  "--virtual-time-budget=3000", f"--screenshot={png}", f"http://127.0.0.1:{web.server_port}/media/src/video/cards.html?{urllib.parse.urlencode(query)}"], stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    for _ in range(60):
        try: p.wait(.5)
        except sp.TimeoutExpired: pass
        if png.exists() and png.stat().st_size: break
    p.kill()
    return png

def speak(i, text):
    mp3 = tmp / f"say{i}.mp3"; note = tmp / f"say{i}.txt"
    if mp3.exists() and note.exists() and note.read_text() == text: return mp3
    r = urllib.request.Request("https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=mp3&bit_rate=48000", json.dumps({"text": text}).encode(),
                               {"Authorization": "Token " + os.environ["DEEPGRAM_API_KEY"], "content-type": "application/json"})
    mp3.write_bytes(urllib.request.urlopen(r, timeout=30).read()); note.write_text(text)
    return mp3

length = lambda f: float(sp.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)]))
CODEC = ["-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"]
VOICE = "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000"

with ThreadPoolExecutor(4) as pool:
    notes = list(pool.map(lambda x: draw(f"note{x[0]}", v="note", t=x[1][2], s=x[1][3]), enumerate(edit["notes"])))
    cards = list(pool.map(lambda x: draw(f"card{x[0]}", v=x[1]["card"]) if "card" in x[1] else REPO / x[1]["image"], enumerate(edit["tail"])))
    says = list(pool.map(lambda x: speak(x[0], x[1]["say"]), enumerate(edit["tail"])))

def segment(x):
    i, (a, b) = x
    f = tmp / f"cut{i:02}.mp4"
    inputs, chain, last = ["-ss", a, "-t", b - a, "-i", root / edit["take"]], [], "0:v"
    for n, (s, e, *_ ) in enumerate(edit["notes"]):
        if e <= a or s >= b: continue
        inputs += ["-i", notes[n]]; k = inputs.count("-i") - 1
        chain.append(f"[{last}][{k}:v]overlay=0:0:enable='between(t,{max(s-a,0):.2f},{e-a:.2f})'[o{k}]"); last = f"o{k}"
    chain.append(f"[{last}]fps=30,setsar=1[v];[0:a]afade=t=in:d=0.03,afade=t=out:st={b-a-.04:.2f}:d=0.04[a]")
    run("ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(chain), "-map", "[v]", "-map", "[a]", "-t", b - a, *CODEC, f)
    return f

def ending(x):
    i, card = x
    f = tmp / f"tail{i}.mp4"; d = length(says[i]) + 1.1
    run("ffmpeg", "-v", "error", "-y", "-loop", "1", "-t", d, "-i", card, "-i", says[i], "-filter_complex",
        f"[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color={'white' if 'arch' in str(card) else '#8fd0f2'},fps=30,setsar=1[v];[1:a]adelay=350:all=1,apad[a]", "-map", "[v]", "-map", "[a]", "-t", d, *CODEC, f)
    return f

with ThreadPoolExecutor(3) as pool:
    parts = list(pool.map(segment, enumerate(edit["cuts"]))) + list(pool.map(ending, enumerate(cards)))
(tmp / "parts.txt").write_text("".join(f"file '{p}'\n" for p in parts))
run("ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", tmp / "parts.txt", "-c:v", "copy", "-af", VOICE, "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out)

def captions():
    """Subtitles from the call's own transcript, moved to where each cut ended up."""
    take = (root / edit["take"]).parent
    views, frames = json.load(open(take / "views.json")), json.load(open(take / "frames.json"))
    zero = views["t"] / 1000 - frames["frames"][0][0]
    said, open_line, seen = [], None, 0
    for ms, v in views["v"]:
        t, now = zero + ms / 1000, v.get("now")
        if now and now["text"] and (open_line is None or open_line[2] != now["speaker"]): open_line = [t, t, now["speaker"], now["text"]]
        if now and open_line: open_line[1], open_line[3] = t, now["text"]
        for l in v["lines"][seen:]:
            seen += 1
            words = l["text"].split()
            if l["speaker"] == "player": said.append([t - max(1.2, len(words) * .36) - .8, t, "Caller", l["text"]])
            elif len(words) > 1: said.append([open_line[0] if open_line and open_line[2] == l["speaker"] else t - len(words) * .36, t, l["speaker"].title(), l["text"]])
            open_line = None
    if open_line: said.append([open_line[0], open_line[1] + 2, open_line[2].title(), open_line[3]])
    cues, at = [], 0.0
    for a, b in edit["cuts"]:
        for s, e, who, text in said:
            # Long lines are split at sentences, in proportion to their length.
            bits = [x for x in re.split(r"(?<=[.?!])\s+", text) if x]; total = sum(map(len, bits)); c = s; first = True
            for bit in bits:
                d = (e - s) * len(bit) / total; s2, e2 = max(c, a), min(c + d, b); c += d
                if e2 - s2 < d / 2: continue
                cues.append([at + s2 - a, at + e2 - a, f"{who}: {bit}" if first else bit]); first = False
        at += b - a
    for i, card in enumerate(edit["tail"]):
        d = length(says[i]); bits = re.split(r"(?<=[.?!])\s+", card["say"]); total = sum(map(len, bits)); c = at + .35
        for bit in bits:
            cues.append([c, c + d * len(bit) / total, bit]); c += d * len(bit) / total
        at += d + 1.1
    cues.sort()
    for x, y in zip(cues, cues[1:]): x[1] = min(x[1], y[0])
    stamp = lambda t: f"{int(t//3600):02}:{int(t%3600//60):02}:{int(t%60):02},{int(t%1*1000):03}"
    out.with_suffix(".srt").write_text("\n".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{x}\n" for i, (a, b, x) in enumerate((c for c in cues if c[1] - c[0] > .2), 1)))

captions()
print(out, round(length(out), 1), "s", out.stat().st_size // 1_000_000, "MB")
