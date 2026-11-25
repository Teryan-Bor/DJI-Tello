/*
- Tello camera (default) or PC webcam (?cam=local) for the dashboard.
- Needs in the HTML:  <canvas id="cam"></canvas>  and  <div id="cam-status"></div>
 *
- Tello mode:
  1. asks the server to start the camera       POST /api/video/on
  2. reads the raw H.264 byte stream           GET  /video
  3. cuts it into NAL units at the 00 00 00 01 start codes
  4. decodes them with the browser's WebCodecs VideoDecoder and draws them on the canvas
 *
- Local webcam mode (?cam=local):
  1. opens PC camera via navigator.mediaDevices.getUserMedia
  2. draws frames onto <canvas id="cam"> via requestAnimationFrame
 *
- Works in Chrome and Edge (page must be opened as http://127.0.0.1:8000 or localhost).
 */
(() => {
  const canvas = document.getElementById("cam");
  const ctx = canvas.getContext("2d");
  const statusEl = document.getElementById("cam-status");
  const say = text => { statusEl.textContent = text; statusEl.hidden = !text; };

  const params = new URLSearchParams(window.location.search);
  const useLocalCam = params.get("cam") === "local" || params.get("source") === "webcam";

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let pos = 0;
    for (const p of parts) { out.set(p, pos); pos += p.length; }
    return out;
  }
  // position of the next 00 00 00 01 at or after "from", or -1
  function findStart(b, from) {
    for (let i = from; i + 3 < b.length; i++) {
      if (b[i + 3] === 1 && b[i + 2] === 0 && b[i + 1] === 0 && b[i] === 0) return i;
    }
    return -1;
  }

  let lastOut = 0;

  // ---------- local PC webcam mode ----------
  async function runLocalCam() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      say("Webcam API is unavailable in this browser/context.");
      return;
    }

    let stream = null;
    let rafId = null;
    let stopped = false;

    const video = document.createElement("video");
    video.playsInline = true;
    video.muted = true;

    const cleanup = () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) {
        stream.getTracks().forEach(t => t.stop());
        stream = null;
      }
      video.srcObject = null;
    };

    window.addEventListener("beforeunload", cleanup, { once: true });

    while (!stopped) {
      try {
        say("Requesting PC camera...");
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        video.srcObject = stream;
        await video.play();

        const tick = () => {
          if (stopped) return;
          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
            }
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            lastOut = Date.now();
            say("");
          }
          rafId = requestAnimationFrame(tick);
        };

        rafId = requestAnimationFrame(tick);
        return;
      } catch (e) {
        cleanup();
        stopped = false;
        say("PC camera error: " + e.message);
        await sleep(2000);
      }
    }
  }

  // ---------- Tello decoder ----------
  let decoder = null, sps = null, pps = null, haveKey = false, ts = 0;

  function closeDecoder() {
    if (decoder && decoder.state !== "closed") decoder.close();
    decoder = null;
    haveKey = false;
  }

  function openDecoder() {
    const hex = n => n.toString(16).padStart(2, "0");
    decoder = new VideoDecoder({
      output: frame => {
        if (canvas.width !== frame.displayWidth) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        ctx.drawImage(frame, 0, 0);
        frame.close();
        lastOut = Date.now();
        say("");
      },
      error: e => { say("Decoder error: " + e.message); closeDecoder(); },   // restarts at next keyframe
    });
    // codec string = profile, constraint flags and level taken from the SPS bytes
    decoder.configure({ codec: `avc1.${hex(sps[5])}${hex(sps[6])}${hex(sps[7])}`, optimizeForLatency: true });
  }

  function decode(kind, data) {
    if (!decoder || decoder.state !== "configured") return;
    if (decoder.decodeQueueSize > 5) { haveKey = false; return; }     // falling behind: wait for next keyframe
    decoder.decode(new EncodedVideoChunk({ type: kind, timestamp: (ts += 33333), data }));
  }

  // one NAL unit, starting with 00 00 00 01
  function handleNal(nal) {
    const type = nal[4] & 31;                     // 7 SPS, 8 PPS, 5 keyframe, 1 normal frame
    if (type === 7) {
      if (!sps || !same(sps, nal)) { sps = nal; closeDecoder(); }
    } else if (type === 8) {
      pps = nal;
    } else if (type === 5 && sps && pps) {
      if (!decoder) openDecoder();
      haveKey = true;
      decode("key", concat(sps, pps, nal));
    } else if (type === 1 && haveKey) {
      decode("delta", nal);
    }
  }

  // ---------- byte stream -> NAL units ----------
  let buf = new Uint8Array(0);
  function feed(chunk) {
    buf = concat(buf, chunk);
    let start = findStart(buf, 0);
    if (start < 0) { buf = buf.slice(-3); return; }          // keep the tail, a start code may be split
    for (; ;) {
      const next = findStart(buf, start + 4);
      if (next < 0) break;                                    // last NAL is still incomplete
      handleNal(buf.subarray(start, next));
      start = next;
    }
    buf = buf.slice(start);
  }

  // ---------- Tello connection loop ----------
  async function runTello() {
    if (typeof VideoDecoder === "undefined") {
      say("This browser cannot decode video (no WebCodecs). Use Chrome or Edge.");
      return;
    }

    for (; ;) {
      try {
        say("Starting camera...");
        const on = await (await fetch("/api/video/on", { method: "POST" })).json();
        if (!on.ok) throw new Error(on.msg);
        say("Waiting for video...");
        const res = await fetch("/video");
        if (!res.ok) throw new Error(await res.text());
        buf = new Uint8Array(0);
        closeDecoder();
        const reader = res.body.getReader();
        for (; ;) {
          const { done, value } = await reader.read();
          if (done) break;
          feed(value);
        }
      } catch (e) {
        say("Camera: " + e.message);
      }
      await sleep(2000);
    }
  }

  setInterval(() => {                                         // frozen picture -> say so
    if (lastOut && Date.now() - lastOut > 3000) say("No video signal");
  }, 1000);

  if (useLocalCam) {
    runLocalCam();
  } else {
    runTello();
  }
})();