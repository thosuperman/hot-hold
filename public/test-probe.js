// Times how long the voice on a test call keeps talking after the caller cuts in.
// Star presses go through the same network, so they show the delay that is not speech detection.
window.runProbe = async (stt, { trials = 6, clip: name = "stop", stars = true, params = {} } = {}) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ctx = (window.probeCtx ??= new AudioContext());
  await ctx.resume();
  const mic = ctx.createMediaStreamDestination();
  const noise = ctx.createOscillator(), level = ctx.createGain();
  level.gain.value = 0.0005; noise.frequency.value = 180; noise.connect(level).connect(mic); noise.start();
  const clip = await ctx.decodeAudioData(await (await fetch(`/test/clips/${name}.m4a`)).arrayBuffer());
  const samples = clip.getChannelData(0);
  const leadMs = (samples.findIndex((v) => Math.abs(v) > 0.02) / clip.sampleRate) * 1000;

  const res = await fetch("/api/test/token", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: location.hash.slice(1) })
  });
  const device = new Twilio.Device((await res.json()).token, { codecPreferences: ["opus", "pcmu"] });
  const errors = [];
  device.on("error", (e) => errors.push(`${e.code} ${e.message}`));
  const call = await device.connect({ params: { stt, probe: "1", ...params }, rtcConstraints: { audio: true } });
  await call._mediaHandler?.setInputTracksFromStream?.(mic.stream).catch((e) => errors.push(String(e)));
  await new Promise((r) => { call.on("accept", r); setTimeout(r, 8000); });
  const ear = ctx.createAnalyser(); ear.fftSize = 512;
  for (let i = 0; i < 50 && !call.getRemoteStream(); i++) await sleep(100);
  ctx.createMediaStreamSource(call.getRemoteStream()).connect(ear);
  const buf = new Float32Array(512);
  const loud = () => { ear.getFloatTimeDomainData(buf); return Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / 512) > 0.004; };
  const out = { stt, speech: [], star: [], errors };
  for (let i = 0; i < trials * (stars ? 2 : 1); i++) {
    let n = 0; const wait = performance.now();
    while (n < 40 && performance.now() - wait < 12000) { n = loud() ? n + 1 : Math.max(0, n - 1); await sleep(25); }
    const star = stars && i % 2 === 1, list = star ? out.star : out.speech;
    if (n < 40) { list.push("silent"); continue; }
    await sleep(300 + Math.random() * 500);
    const start = performance.now();
    if (star) call.sendDigits("*");
    else { const s = ctx.createBufferSource(); s.buffer = clip; s.connect(mic); s.start(); }
    let quiet = start, stopped = false;
    while (performance.now() - start < 4000) {
      if (loud()) quiet = performance.now();
      else if (performance.now() - quiet > 450) { stopped = true; break; }
      await sleep(8);
    }
    list.push(stopped ? Math.round(quiet - start - (star ? 0 : leadMs)) : "none");
    await sleep(1200);
  }
  call.disconnect(); device.destroy(); noise.stop();
  return out;
};

// A normal game call that a script can speak into. Used for repeatable checks.
window.gameCall = async (names = ["parrot", "elephant", "stop", "oncall", "demand", "accept", "yes", "weekends", "never", "pause"]) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ctx = (window.probeCtx ??= new AudioContext());
  await ctx.resume();
  const mic = ctx.createMediaStreamDestination();
  const noise = ctx.createOscillator(), level = ctx.createGain();
  level.gain.value = 0.0005; noise.frequency.value = 180; noise.connect(level).connect(mic); noise.start();
  const clips = {};
  for (const n of names) {
    clips[n] = await ctx.decodeAudioData(await (await fetch(`/test/clips/${n}.m4a`)).arrayBuffer());
  }
  clips.cough = ctx.createBuffer(1, ctx.sampleRate / 4, ctx.sampleRate);
  clips.cough.getChannelData(0).forEach((_, i, a) => { a[i] = (Math.random() * 2 - 1) * 0.4 * Math.exp((-3 * i) / a.length); });
  const res = await fetch("/api/test/token", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: location.hash.slice(1) })
  });
  const device = new Twilio.Device((await res.json()).token, { codecPreferences: ["opus", "pcmu"] });
  const call = await device.connect({});
  await call._mediaHandler?.setInputTracksFromStream?.(mic.stream);
  await new Promise((r) => { call.on("accept", r); setTimeout(r, 8000); });
  for (let i = 0; i < 50 && !call.getRemoteStream(); i++) await sleep(100);
  const ear = ctx.createAnalyser(); ear.fftSize = 512;
  ctx.createMediaStreamSource(call.getRemoteStream()).connect(ear);
  const buf = new Float32Array(512);
  const loud = () => { ear.getFloatTimeDomainData(buf); return Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / 512) > 0.004; };
  const say = (n) => new Promise((r) => { const s = ctx.createBufferSource(); s.buffer = clips[n]; s.connect(mic); s.onended = r; s.start(); });
  const talking = async (max = 10000) => {
    let n = 0;
    for (const end = Date.now() + max; n < 14 && Date.now() < end; ) { n = loud() ? n + 1 : Math.max(0, n - 1); await sleep(25); }
    return n >= 14;
  };
  const quiet = async (ms, max = 30000) => {
    for (let end = Date.now() + max, since = Date.now(); Date.now() < end && Date.now() - since <= ms; await sleep(30)) if (loud()) since = Date.now();
  };
  // Speaks over the character. Returns how long the character kept talking.
  const cutIn = async (n) => {
    if (!(await talking())) return "silent";
    await sleep(200);
    const start = performance.now(); let last = start;
    say(n);
    while (performance.now() - start < 4000) {
      if (loud()) last = performance.now();
      else if (performance.now() - last > 400) return Math.round(last - start - 9);
      await sleep(8);
    }
    return "none";
  };
  return { say, talking, quiet, cutIn, sleep, star: () => call.sendDigits("*"), end: () => { call.disconnect(); device.destroy(); noise.stop(); } };
};

// One exam call: a contradiction, a pair that only sounds like one, an odd remark, then a hold.
window.examCall = async (i) => {
  const at = (n) => `exam/${i}-${n}`;
  const p = await gameCall(["lie1", "lie2", "fair1", "fair2", "odd", "hold"].map(at));
  await p.sleep(2500); p.star(); await p.sleep(1500); await p.quiet(1200);
  const order = i % 2 ? ["fair1", "lie1", "fair2", "lie2"] : ["lie1", "lie2", "fair1", "fair2"];
  for (const n of [...order, "odd"]) { await p.say(at(n)); await p.talking(6000); await p.quiet(1300, 15000); }
  p.star(); await p.sleep(3000);
  await p.say(at("hold")); await p.sleep(3500); await p.say(at("hold")); await p.sleep(5000);
  p.star(); await p.sleep(4000); p.end();
};
