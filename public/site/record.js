/**
 * Records a real call for the demo video, in one file that is saved on the
 * player's own computer. Only runs when the address ends in #record.
 *
 * Sound comes straight from the call: the characters, the player and the hold
 * music. The picture is this tab, if the browser allows it. Without it the file
 * holds the sound, to go with an ordinary screen recording.
 */
export async function recordCall() {
  const tab = await navigator.mediaDevices
    .getDisplayMedia({ video: { frameRate: 30, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false, preferCurrentTab: true })
    .catch(() => null);
  const ctx = new AudioContext();
  await ctx.resume();
  const out = ctx.createMediaStreamDestination();
  const type = (tab ? ["video/webm;codecs=vp9,opus", "video/webm"] : ["audio/webm;codecs=opus", "audio/webm"]).find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(new MediaStream([...(tab?.getVideoTracks() ?? []), ...out.stream.getAudioTracks()]), {
    mimeType: type,
    videoBitsPerSecond: 12_000_000,
    audioBitsPerSecond: 192_000
  });
  const parts = [];
  recorder.ondataavailable = (e) => parts.push(e.data);
  recorder.onstart = () => performance.mark("recording");
  recorder.start(1_000);
  return {
    picture: Boolean(tab),
    add(stream) {
      if (stream) ctx.createMediaStreamSource(stream).connect(out);
    },
    stop() {
      recorder.onstop = () => {
        for (const t of tab?.getTracks() ?? []) t.stop();
        void ctx.close();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob(parts, { type }));
        a.download = "hot-hold-call.webm";
        a.click();
      };
      recorder.stop();
    }
  };
}
