import { scene } from "/scene.js";

const $ = (id) => document.getElementById(id);
const body = document.body;
const NAMES = { player: "You", victoria: "Victoria", greg: "Greg", narrator: "Hot Hold" };
const TOPICS = { weekends: "Weekends", experience: "Experience", other_offers: "Other offers", start_date: "Start date", relocation: "Moving" };
const ENDINGS = [
  ["dream_offer", "The Dream Offer", "Everything they had"],
  ["fair_deal", "A Fair Deal", "Good, not great"],
  ["the_trap", "The Trap", "You said yes too soon"],
  ["mutiny", "Mutiny", "Somebody snaps"],
  ["new_greg", "The New Greg", "A vacancy opens up"],
  ["new_horizons", "New Horizons", "Two leave, one stays"],
  ["dodged_bullet", "Dodged a Bullet", "You heard enough"],
  ["busted", "Busted", "They caught you"],
  ["walked_out", "Walked Out", "And you'll never know why"],
  ["position_filled", "Position Filled", "Too slow"]
];
const QUOTES = [
  ["My references are all magicians.", "Magicians? Greg, that's the best reference anyone's ever given me. Can you make a senior engineer disappear too?"],
  ["I once got stuck in a vending machine.", "Greg, that's not a candidate, that's a hostage situation waiting to happen. Did they say which snack they were after?"],
  ["I named all my houseplants after managers.", "Pretty sure that one's a keeper, honestly. Cheaper than therapy, I suppose."],
  ["I believe my cat is a spy.", "Because that's the most honest thing they've told us all call."]
];

/** Builds elements from text only, so nothing said on a call can become markup. */
const el = (tag, className, ...content) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.append(...content);
  return e;
};
const remember = {
  get: () => {
    try {
      return new Set(JSON.parse(localStorage.getItem("hot-hold-endings") ?? "[]"));
    } catch {
      return new Set();
    }
  },
  add(id) {
    const all = this.get().add(id);
    try {
      localStorage.setItem("hot-hold-endings", JSON.stringify([...all]));
    } catch {
      // Private browsing. The collection lasts for this visit only.
    }
  }
};

// ------------------------------------------------------------------ hold music

const music = (() => {
  let ctx, gain, timer, tap;
  const TUNE = [523, 659, 784, 659, 587, 698, 880, 698, 494, 587, 784, 587, 523, 659, 784, 1047];
  const note = (f, at, length, level, type) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = f;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(level, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, at + length);
    o.connect(g).connect(gain);
    o.start(at);
    o.stop(at + length);
  };
  const bar = (from) => {
    TUNE.forEach((f, i) => {
      note(f, from + i * 0.24, 0.34, 0.5, "triangle");
      if (i % 4 === 0) note(f / 4, from + i * 0.24, 0.8, 0.5, "sine");
    });
  };
  return {
    /** Loud at first, then almost gone once the talking starts. */
    start(level, quiet) {
      this.stop();
      ctx ??= new AudioContext();
      void ctx.resume();
      gain = ctx.createGain();
      gain.connect(ctx.destination);
      if (tap) gain.connect(tap);
      gain.gain.setValueAtTime(level, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(quiet, ctx.currentTime + 1.2);
      const play = () => bar(ctx.currentTime + 0.05);
      play();
      timer = setInterval(play, TUNE.length * 240);
    },
    /** The music as a stream, for a recording. */
    tap() {
      ctx ??= new AudioContext();
      tap ??= ctx.createMediaStreamDestination();
      return tap.stream;
    },
    stop() {
      clearInterval(timer);
      gain?.disconnect();
    }
  };
})();

// ------------------------------------------------------------------------ home

$("hero-art").innerHTML = scene("Victoria and Greg, two interviewers, behind a table with a speakerphone");
$("game-art").innerHTML = scene("The interview room");

for (const [you, them] of QUOTES) {
  $("quotes").append(el("figure", "", el("figcaption", "", `Caller: “${you}”`), el("blockquote", "", `“${them}”`)));
}

function drawEndings() {
  const got = remember.get();
  $("ending-grid").replaceChildren(
    ...ENDINGS.map(([id, title, hint]) => el("li", got.has(id) ? "got" : "", el("h3", "", got.has(id) ? title : hint), el("p", "", got.has(id) ? hint : "Not found yet")))
  );
  if (got.size) $("found-count").textContent = `You've found ${got.size} of ${ENDINGS.length}. Every call deals new secrets and a new salary limit.`;
}
drawEndings();

function mode(m) {
  body.dataset.mode = m;
  document.querySelector("meta[name=theme-color]").content = m === "prv" ? "#32104a" : "#8fd0f2";
}
let demo;
$("flip").onclick = () => {
  const hold = body.dataset.mode === "pub";
  mode(hold ? "prv" : "pub");
  $("flip").setAttribute("aria-pressed", String(hold));
  clearTimeout(demo);
  if (hold) {
    music.start(0.12, 0.02);
    demo = setTimeout(() => music.stop(), 6_000);
  } else music.stop();
};

function note(text, bad = false) {
  $("note").textContent = text;
  $("note").classList.toggle("bad", bad);
}
fetch("/api/status")
  .then((r) => r.json())
  .then((s) => {
    if (s.phone) {
      $("phone").textContent = s.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 ($1) $2-$3");
      $("phone").href = `tel:${s.phone}`;
      $("phone-line").hidden = false;
    }
    if (!s.browserCalls) {
      $("call").disabled = true;
      note("Browser calls are closed right now. Please try again later.", true);
    } else if (!s.open) note("All lines are busy. Try again in a few minutes.", true);
  })
  .catch(() => {});

// ------------------------------------------------------------------------ call

let device, call, stream, view, finished, recording;

function show(id) {
  for (const s of ["home", "game", "after"]) $(s).hidden = s !== id;
  scrollTo(0, 0);
}

async function start() {
  clearTimeout(demo);
  music.stop();
  view = null;
  finished = false;
  $("call").disabled = $("again").disabled = true;
  try {
    if (!window.Twilio) throw new Error("The phone could not load. Check your connection and reload the page.");
    if (location.hash === "#record") recording = await (await import("/record.js")).recordCall();
    // Ask first, so that a refusal does not use up a call.
    const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const t of mic.getTracks()) t.stop();
    const res = await fetch("/api/call", { method: "POST" });
    const ticket = await res.json();
    if (!res.ok) throw new Error(ticket.error);
    mode("pub");
    blank();
    show("game");
    device?.destroy();
    device = new Twilio.Device(ticket.token, { codecPreferences: ["opus", "pcmu"], logLevel: "error" });
    device.on("error", (e) => fail(problem(e)));
    call = await device.connect({ params: { room: ticket.room } });
    call.on("accept", () => {
      $("state").textContent = "On the line";
      $("star").disabled = false;
      $("hint").textContent = "Press star to skip the introduction.";
      follow(ticket.room);
      for (const s of recording ? [call.getRemoteStream(), call.getLocalStream(), music.tap()] : []) recording.add(s);
    });
    call.on("disconnect", () => setTimeout(finish, 900));
    call.on("error", (e) => fail(problem(e)));
  } catch (e) {
    fail(e.name === "NotAllowedError" ? "The game needs your microphone. Allow it in the address bar, then call again." : e.name === "NotFoundError" ? "No microphone was found. Plug one in, or dial from a phone." : e.message);
  }
}
const problem = (e) => (e.code === 31402 || e.code === 31401 ? "The microphone could not be used. Check that no other app has it." : "The call dropped. Please try again.");

function fail(message) {
  if (finished) return;
  finished = true;
  hangUp();
  mode("pub");
  show("home");
  note(message, true);
  $("call").disabled = $("again").disabled = false;
  $("call").focus();
}

function hangUp() {
  music.stop();
  stream?.close();
  call?.disconnect();
  delete body.dataset.speaking;
  // A few seconds more, so that the ending is in the picture.
  if (recording) setTimeout(recording.stop, 6_000);
  recording = null;
}

function blank() {
  $("state").textContent = "Connecting";
  $("offer").textContent = "";
  $("star").disabled = true;
  $("star-label").textContent = "Hold";
  $("hint").textContent = "Headphones are best.";
  $("caption").classList.remove("on");
  notes($("secrets"), [], "Nothing yet. Put them on hold.");
  notes($("claims"), [], "Nothing yet.");
}

function follow(room) {
  stream?.close();
  stream = new EventSource(`/api/live/${room}`);
  stream.onmessage = (m) => {
    view = JSON.parse(m.data);
    draw(view);
    if (view.over) stream.close();
  };
}

function notes(list, items, empty) {
  const before = new Set([...list.children].map((c) => c.dataset.key));
  list.replaceChildren(
    ...(items.length
      ? items.map(([text, className]) => {
          const li = el("li", `${className} ${before.has(text) ? "" : "new"}`, text);
          li.dataset.key = text;
          return li;
        })
      : [el("li", "empty", empty)])
  );
}

function draw(v) {
  const hold = v.phase === "hold";
  if (hold !== (body.dataset.mode === "prv")) {
    mode(hold ? "prv" : "pub");
    if (hold) music.start(0.05, 0.004);
    else music.stop();
  }
  $("state").textContent = v.ending ? "Interview over" : hold ? "They can't hear you" : "They can hear you";
  $("star-label").textContent = hold ? "Go back" : "Hold";
  $("offer").textContent = `On the table: ${v.offer.salary} thousand, ${v.offer.weekendsFree ? "weekends free" : "weekends unclear"}`;
  const heard = v.lines.length;
  $("hint").textContent = hold
    ? "Listen. Press star before they come back to the phone."
    : v.discovered.some((d) => !d.used)
      ? "You know something. Ask about it."
      : v.holds
        ? "Talk, or put them on hold again."
        : heard > 1
          ? "Answer them. Then press star."
          : "Press star to skip the introduction.";

  const last = v.lines.at(-1);
  // What was said in private leaves the screen when they come back.
  const now = v.now?.text ? v.now : last && last.private === hold ? last : null;
  if (v.now && v.now.speaker !== "narrator") body.dataset.speaking = v.now.speaker;
  else delete body.dataset.speaking;
  $("caption").classList.toggle("on", Boolean(now));
  if (now) {
    $("who").textContent = `${NAMES[now.speaker]}${now.private ? ", in private" : ""}`;
    $("line").textContent = now.text;
  }
  notes($("secrets"), v.discovered.map((d) => [d.label, d.used ? "used" : ""]), "Nothing yet. Put them on hold.");
  notes($("claims"), v.claims.map((c) => [`${TOPICS[c.topic] ?? "Your story"}: “${c.quote}”`, c.broken ? "broken" : ""]), "Nothing yet.");
}

function finish() {
  if (finished) return;
  finished = true;
  hangUp();
  $("call").disabled = $("again").disabled = false;
  if (!view || view.lines.length < 2) {
    mode("pub");
    show("home");
    return note("The call ended early. Give it another go.", true);
  }
  mode("prv");
  const e = view.ending;
  if (e) remember.add(e.id);
  drawEndings();
  $("end-kind").textContent = e ? (e.won ? "You won" : "They won") : "You hung up";
  $("end-title").textContent = e ? e.title : "Dead Line";
  $("end-summary").textContent = e ? e.summary : `They're still waiting. You found ${view.discovered.length} of ${view.secretsTotal} secrets.`;
  const fill = (id, items, none) => $(id).replaceChildren(...(items.length ? items : [none]).map((t) => el("li", "", t)));
  fill("end-found", view.discovered.map((d) => d.label), "Nothing. They hid it well.");
  $("missed-box").hidden = !e;
  fill("end-missed", view.missed, "Nothing. You heard it all.");
  $("tape").replaceChildren(...view.lines.filter((l) => l.text).map((l) => el("li", l.private ? "private" : "", el("b", "", `${NAMES[l.speaker]}${l.private ? ", on hold" : ""}`), l.text)));
  show("after");
  $("end-title").focus();
}

$("call").onclick = $("again").onclick = start;
$("hang").onclick = () => {
  call?.disconnect();
  setTimeout(finish, 1_200);
};
$("star").onclick = () => call?.sendDigits("*");
$("home-btn").onclick = () => {
  mode("pub");
  show("home");
};
addEventListener("keydown", (e) => {
  if (e.key !== "*" || e.repeat) return;
  if (!$("game").hidden && !$("star").disabled) $("star").click();
  else if (!$("home").hidden) $("flip").click();
});
addEventListener("pagehide", () => call?.disconnect());

// --------------------------------------------------------------- picture to share

$("card").onclick = async () => {
  await document.fonts.ready;
  const c = document.createElement("canvas");
  c.width = 1200;
  c.height = 630;
  const g = c.getContext("2d");
  g.fillStyle = "#32104a";
  g.fillRect(0, 0, 1200, 630);
  g.fillStyle = "#ff4b33";
  g.fillRect(0, 0, 1200, 118);
  g.fillStyle = "#fff";
  g.font = "900 48px Anybody, sans-serif";
  g.fillText(`Hot Hold: ${$("end-title").textContent}`, 56, 78);
  const line = view?.lines.find((l) => l.private && !l.cut) ?? view?.lines.find((l) => l.private);
  g.fillStyle = "#ffe9dc";
  g.font = "600 28px 'Instrument Sans', sans-serif";
  g.fillText(line ? `What ${NAMES[line.speaker]} said while I was “on hold”:` : "I never put them on hold. Big mistake.", 56, 186);
  g.font = "800 46px Anybody, sans-serif";
  let row = "";
  let y = 262;
  for (const word of `“${line?.text ?? "Never trust the hold music."}”`.split(" ")) {
    if (g.measureText(`${row} ${word}`).width > 1080) {
      g.fillText(row, 56, y);
      row = word;
      y += 58;
      if (y > 510) {
        row += "…";
        break;
      }
    } else row = row ? `${row} ${word}` : word;
  }
  g.fillText(row, 56, y);
  g.font = "600 28px 'Instrument Sans', sans-serif";
  g.fillText(location.host, 56, 586);
  const a = el("a");
  a.href = c.toDataURL("image/png");
  a.download = "hot-hold.png";
  a.click();
};
