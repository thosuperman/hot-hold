"""Mixes the demo video's sound: the recorded call, the star tones, the hold tune under the cards, and the narration.
Usage: sound.py <sound.json> <out.wav>"""
import json, subprocess as sp, sys
import numpy as np
R = 48000
job = json.load(open(sys.argv[1]))
def load(f): return np.frombuffer(sp.check_output(["ffmpeg", "-v", "error", "-i", f, "-af", "aresample=async=1:first_pts=0", "-ar", str(R), "-ac", "1", "-f", "f32le", "-"]), np.float32).astype(float)
def level(x):
    """Loudness of the parts that are speech, in dB."""
    n = len(x) // 1200; e = (x[: n * 1200].reshape(n, 1200) ** 2).mean(1); e = e[e > 1e-5]
    return 10 * np.log10(e.mean()) if len(e) else -60
def fade(x, s=.025):
    n = min(int(s * R), len(x) // 2); x = x.copy(); r = np.linspace(0, 1, n); x[:n] *= r; x[len(x) - n:] *= r[::-1]; return x
mix = np.zeros(int(job["length"] * R) + R)
def add(x, at): i = int(at * R); x = x[: max(0, len(mix) - i)]; mix[i:i + len(x)] += x

call, off, goal = load(job["take"] + "/hot-hold-call.webm"), job["offset"], -20.0
# The caller and the characters are brought to the same level, each with one gain for the whole call.
mask = np.zeros(len(call), bool)
for s in job["said"]: mask[max(0, int((s["from"] - off) * R)):int((s["to"] - .4 - off) * R)] = True
gc, gn = goal - level(call[mask]), goal - level(call[~mask])
g = np.where(mask, gc + job["gains"].get("caller", 0), gn + job["gains"].get("characters", 0)); k = 960; c = np.cumsum(np.insert(np.pad(g, (k // 2, k - k // 2 - 1), "edge"), 0, 0.)); g = (c[k:] - c[:-k]) / k
print(f"caller {gc:+.1f} dB, characters {gn:+.1f} dB"); call = call * 10 ** (g / 20)

def tune(seconds):
    """The game's own hold music, note for note."""
    notes = [523, 659, 784, 659, 587, 698, 880, 698, 494, 587, 784, 587, 523, 659, 784, 1047]; x = np.zeros(int((seconds + 2) * R))
    def note(f, at, d, shape):
        t = np.arange(int(d * R)) / R; w = np.sin(2 * np.pi * f * t); w = 2 / np.pi * np.arcsin(w) if shape == "tri" else w
        e = np.minimum(t / .02, 1) * np.exp(-6.2 * np.maximum(t - .02, 0) / d); i = int(at * R); y = (w * e)[: len(x) - i]; x[i:i + len(y)] += y
    for i in range(int(seconds / .24) + 1):
        note(notes[i % 16], i * .24, .34, "tri")
        if i % 4 == 0: note(notes[i % 16] / 4, i * .24, .8, "sine")
    return x[: int(seconds * R)]
for p in job["parts"]:
    if "card" in p:
        m = tune(p["d"]); under = np.ones(len(m)) * 10 ** (-24 / 20)
        if p.get("voice"): v = load(p["voice"]); add(v * 10 ** ((goal - level(v)) / 20), p["at"] + .35); a = int(.15 * R); b = min(len(under), int((.35 + len(v) / R + .15) * R)); under[a:b] = 10 ** (-35 / 20)
        s = 4800; under = np.convolve(np.pad(under, s // 2, "edge"), np.ones(s) / s, "same")[s // 2: s // 2 + len(m)]
        add(fade(m * under, .12), p["at"]); continue
    a, b = int((p["from"] - off) * R), int((p["to"] - off) * R); add(fade(call[a:b]), p["at"])
    for t in job["presses"]:
        if p["from"] <= t < p["to"]: n = np.arange(int(.16 * R)) / R; add(fade(.035 * (np.sin(2 * np.pi * 941 * n) + np.sin(2 * np.pi * 1209 * n)), .008), p["at"] + t - p["from"])
mix = mix[: int(job["length"] * R)]
raw = sys.argv[2] + ".f32"; mix.astype(np.float32).tofile(raw); src = ["-f", "f32le", "-ar", str(R), "-ac", "1", "-i", raw]
chain = "highpass=f=70,acompressor=threshold=-22dB:ratio=2.2:attack=8:release=160:makeup=2dB"
spec = "I=-15:TP=-1.5:LRA=9"; r = sp.run(["ffmpeg", "-hide_banner", *src, "-af", f"{chain},loudnorm={spec}:print_format=json", "-f", "null", "-"], capture_output=True, text=True).stderr
m = json.loads(r[r.rindex("{"): r.rindex("}") + 1])
sp.run(["ffmpeg", "-v", "error", "-y", *src, "-af", f"{chain},loudnorm={spec}:measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true,aresample={R}", "-ac", "2", sys.argv[2]], check=True)
