/**
 * Records a real call for the demo video: this tab, the characters and the
 * player's microphone, in one file that is saved on the player's own computer.
 * Only runs when the address ends in #record.
 */
export async function recordCall() {
  const tab = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    preferCurrentTab: true
  });
  const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (!tab.getAudioTracks().length) {
    for (const t of [...tab.getTracks(), ...mic.getTracks()]) t.stop();
    throw new Error("The recording has no sound. Try again, choose this tab, and turn on “share tab audio”.");
  }
  const ctx = new AudioContext();
  await ctx.resume();
  const out = ctx.createMediaStreamDestination();
  for (const s of [tab, mic]) ctx.createMediaStreamSource(s).connect(out);

  const type = ["video/webm;codecs=vp9,opus", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(new MediaStream([...tab.getVideoTracks(), ...out.stream.getAudioTracks()]), { mimeType: type, videoBitsPerSecond: 12_000_000 });
  const parts = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  recorder.start(1_000);
  return () =>
    new Promise((done) => {
      recorder.onstop = () => {
        for (const t of [...tab.getTracks(), ...mic.getTracks()]) t.stop();
        void ctx.close();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob(parts, { type }));
        a.download = "hot-hold-call.webm";
        a.click();
        done(a.href);
      };
      recorder.stop();
    });
}
