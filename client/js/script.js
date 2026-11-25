const $ = id => document.getElementById(id);
const hist = [];            // {t, bat, h, temp, spd}
const WINDOW_MS = 60000;

/* ---------- top cards ---------- */
function renderCards(d) {
  const cards = [
    ["Battery", d.bat, "%", d.bat <= 20 ? "low" : ""],
    ["Height", d.h, "cm"],
    ["ToF distance", d.tof, "cm"],
    ["Barometer", d.baro, "cm"],
    ["Temperature", ((d.templ + d.temph) / 2).toFixed(1), "°C"],
    ["Motor run time", d.time, "s"],
  ];
  $("cards").innerHTML = cards.map(([l, v, u, c]) =>
    `<div class="card ${c || ""}"><div class="label">${l}</div><div class="value">${v}<small>${u}</small></div></div>`
  ).join("");
}

/* ---------- attitude indicator ---------- */
function drawAttitude(pitch, roll) {
  const c = $("att"), g = c.getContext("2d"), W = c.width, R = W / 2 - 8, k = R / 45; // px per degree
  g.clearRect(0, 0, W, W);
  g.save();
  g.translate(W / 2, W / 2);
  g.beginPath(); g.arc(0, 0, R, 0, Math.PI * 2); g.clip();

  g.rotate(-roll * Math.PI / 180);
  const off = pitch * k;                       // nose up -> horizon moves down
  g.fillStyle = getCss("--sky");    g.fillRect(-W, -W * 2 + off, W * 2, W * 2);
  g.fillStyle = getCss("--ground"); g.fillRect(-W, off, W * 2, W * 2);
  g.strokeStyle = "#fff"; g.fillStyle = "#fff"; g.lineWidth = 3;
  g.beginPath(); g.moveTo(-W, off); g.lineTo(W, off); g.stroke();

  g.lineWidth = 2; g.font = "bold 20px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  for (let a = -40; a <= 40; a += 10) {
    if (a === 0) continue;
    const y = off - a * k, half = a % 20 === 0 ? 50 : 28;
    g.beginPath(); g.moveTo(-half, y); g.lineTo(half, y); g.stroke();
    if (a % 20 === 0) { g.fillText(Math.abs(a), -half - 22, y); g.fillText(Math.abs(a), half + 22, y); }
  }
  g.restore();

  // roll scale and pointer (rotates with the horizon)
  g.save(); g.translate(W / 2, W / 2); g.rotate(-roll * Math.PI / 180);
  g.strokeStyle = "#fff"; g.lineWidth = 3;
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    g.save(); g.rotate(a * Math.PI / 180);
    g.beginPath(); g.moveTo(0, -R + 4); g.lineTo(0, -R + (a % 30 === 0 ? 24 : 15)); g.stroke(); g.restore();
  }
  g.restore();

  // fixed marker at top and fixed aircraft symbol
  g.save(); g.translate(W / 2, W / 2);
  g.fillStyle = getCss("--warn");
  g.beginPath(); g.moveTo(0, -R + 28); g.lineTo(-9, -R + 46); g.lineTo(9, -R + 46); g.closePath(); g.fill();
  g.strokeStyle = getCss("--warn"); g.lineWidth = 6; g.lineCap = "round";
  g.beginPath(); g.moveTo(-90, 0); g.lineTo(-30, 0); g.lineTo(-30, 14);
  g.moveTo(90, 0); g.lineTo(30, 0); g.lineTo(30, 14); g.stroke();
  g.beginPath(); g.arc(0, 0, 5, 0, Math.PI * 2); g.fillStyle = getCss("--warn"); g.fill();
  g.restore();

  // outer ring
  g.strokeStyle = "#3b4756"; g.lineWidth = 6;
  g.beginPath(); g.arc(W / 2, W / 2, R + 2, 0, Math.PI * 2); g.stroke();
}
const cssCache = {};
function getCss(n) { return cssCache[n] ||= getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }

/* ---------- line charts ---------- */
function drawChart(id, key, color, fmt) {
  const cv = $("c-" + id), dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== w * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
  const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  if (!hist.length) return;
  const now = Date.now(), vals = hist.map(p => p[key]);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 4) { const m = (hi + lo) / 2; lo = m - 2; hi = m + 2; }
  const X = t => w - (now - t) / WINDOW_MS * w, Y = v => h - 4 - (v - lo) / (hi - lo) * (h - 8);
  g.strokeStyle = getCss("--line"); g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, h - .5); g.lineTo(w, h - .5); g.stroke();
  g.strokeStyle = color; g.lineWidth = 2; g.lineJoin = "round"; g.beginPath();
  hist.forEach((p, i) => i ? g.lineTo(X(p.t), Y(p[key])) : g.moveTo(X(p.t), Y(p[key])));
  g.stroke();
  g.fillStyle = getCss("--muted"); g.font = "11px sans-serif";
  g.textAlign = "left";  g.fillText(hi.toFixed(0), 2, 11);
  g.fillText(lo.toFixed(0), 2, h - 6);
  $("c-" + id + "-v").textContent = fmt(vals[vals.length - 1]);
}

/* ---------- right table ---------- */
function renderTable(d) {
  const pry = d.mpry === undefined ? [] : String(d.mpry).split(",");
  const n = v => (v === undefined ? "-" : v);
  const rows = [
    ["g", "Velocity (cm/s)"], ["X", d.vgx], ["Y", d.vgy], ["Z", d.vgz],
    ["g", "Acceleration (mg)"], ["X", d.agx], ["Y", d.agy], ["Z", d.agz],
    ["g", d.mid > 0 ? `Mission pad ${d.mid} (cm)` : "Mission pad (none detected)"],
    ["X", n(d.x)], ["Y", n(d.y)], ["Z", n(d.z)],
    ["Pitch", pry[0] ?? "-"], ["Roll", pry[1] ?? "-"], ["Yaw", pry[2] ?? "-"],
    ["g", "Drone"], ["SDK version", d._info.sdk], ["Serial number", d._info.serial],
  ];
  $("table").innerHTML = rows.map(([a, b]) =>
    a === "g" ? `<tr class="group"><td colspan="2">${b}</td></tr>` : `<tr><td>${a}</td><td>${b}</td></tr>`
  ).join("");
}

/* ---------- polling ---------- */
async function update() {
  try {
    const r = await fetch("/api/state");
    if (!r.ok) throw new Error("no data");
    const d = await r.json();
    const now = Date.now();
    hist.push({ t: now, bat: d.bat, h: d.h, temp: (d.templ + d.temph) / 2,
                spd: Math.hypot(d.vgx, d.vgy, d.vgz) });
    while (hist.length && hist[0].t < now - WINDOW_MS) hist.shift();

    renderCards(d); renderTable(d);
    drawAttitude(d.pitch, d.roll);
    $("v-pitch").textContent = d.pitch + "°";
    $("v-roll").textContent = d.roll + "°";
    $("v-yaw").textContent = d.yaw + "°";
    drawChart("bat", "bat", "#5cc8c0", v => v.toFixed(0) + " %");
    drawChart("h", "h", "#6aa9ff", v => v.toFixed(0) + " cm");
    drawChart("temp", "temp", "#f0b24a", v => v.toFixed(1) + " °C");
    drawChart("spd", "spd", "#c58af0", v => v.toFixed(0) + " cm/s");
    $("status").className = "ok"; $("status").textContent = "live";
  } catch (e) {
    $("status").className = "err"; $("status").textContent = "no data from drone";
  }
}
/* ---------- flight controls ---------- */
const btns = [...document.querySelectorAll("button[data-cmd]")];
function say(text, cls) { const m = $("msg"); m.textContent = text; m.className = cls || ""; }

async function send(btn) {
  const cmd = btn.dataset.cmd, kind = btn.dataset.kind;
  const value = kind === "dist" ? +$("dist").value : kind === "angle" ? +$("angle").value : 0;
  const urgent = "urgent" in btn.dataset;
  if (!urgent) btns.forEach(b => { if (!("urgent" in b.dataset)) b.disabled = true; });  // emergency stays usable
  say(`Sending ${cmd}${value ? " " + value : ""}...`);
  try {
    const r = await fetch(`/api/cmd/${cmd}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value })
    });
    const j = await r.json();
    say(j.ok ? `${cmd}: done` : `${cmd}: ${j.msg}`, j.ok ? "ok" : "err");
  } catch (e) {
    say(`${cmd}: could not reach the dashboard server`, "err");
  } finally {
    if (!urgent) btns.forEach(b => b.disabled = false);
  }
}
btns.forEach(b => b.addEventListener("click", () => send(b)));

/* ---------- camera (PC webcam via ?cam=local OR H.264 from Flask) ---------- */
const cam = {
  ctrl: null,
  dec: null,
  live: false,
  local: new URLSearchParams(location.search).get("cam") === "local",
  stream: null,
  video: null,
  raf: 0,
};

function camSay(t, c) { const m = $("cam-msg"); m.textContent = t; m.className = c || ""; }
function camButtons(running) { $("cam-start").disabled = running; $("cam-stop").disabled = !running; }

// positions of the 00 00 01 start codes in b
function findStarts(b) {
  const s = [];
  for (let i = 0; i + 2 < b.length;) {
    if (b[i + 2] > 1) i += 3;
    else if (b[i + 1]) i += 2;
    else if (b[i]) i += 1;
    else if (b[i + 2] === 1) { s.push(i); i += 3; }
    else i += 1;
  }
  return s;
}

function drawFrame(f) {
  const c = $("cam");
  if (c.width !== f.displayWidth || c.height !== f.displayHeight) { c.width = f.displayWidth; c.height = f.displayHeight; }
  c.getContext("2d").drawImage(f, 0, 0);
  if (hands.on) detectHands(c);
  if (typeof f.close === "function") f.close();
  if (!cam.live) { cam.live = true; camSay("live", "ok"); }
}

function pumpLocalCam() {
  const c = $("cam"), v = cam.video;
  const tick = () => {
    if (!cam.local || !cam.stream) return;
    if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
      if (c.width !== v.videoWidth || c.height !== v.videoHeight) {
        c.width = v.videoWidth;
        c.height = v.videoHeight;
      }
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      if (hands.on) detectHands(c);
      if (!cam.live) { cam.live = true; camSay("live", "ok"); }
    }
    cam.raf = requestAnimationFrame(tick);
  };
  cam.raf = requestAnimationFrame(tick);
}

async function pumpVideo(reader) {
  let buf = new Uint8Array(0), sps = null, pps = null, cfg = "", needKey = true, ts = 0;
  const START = new Uint8Array([0, 0, 0, 1]);

  function decode(type, nals) {
    if (type === "key") {
      if (!sps || !pps) return;
      const codec = "avc1." + [sps[1], sps[2], sps[3]].map(x => x.toString(16).padStart(2, "0")).join("");
      if (!cam.dec || cam.dec.state === "closed") {
        cam.dec = new VideoDecoder({
          output: drawFrame,
          error: e => { camSay("decoder error, waiting for next keyframe", "err"); cam.dec = null; cfg = ""; needKey = true; }
        });
        cfg = "";
      }
      if (cfg !== codec) { cam.dec.configure({ codec, optimizeForLatency: true }); cfg = codec; }
      needKey = false;
    }
    if (needKey || !cam.dec || cam.dec.state !== "configured") return;
    const total = nals.reduce((n, x) => n + 4 + x.length, 0);
    const data = new Uint8Array(total);
    let o = 0;
    for (const x of nals) { data.set(START, o); data.set(x, o + 4); o += 4 + x.length; }
    try {
      cam.dec.decode(new EncodedVideoChunk({ type, timestamp: ts += 33333, data }));
    } catch (e) { needKey = true; }
  }

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const joined = new Uint8Array(buf.length + value.length);
    joined.set(buf); joined.set(value, buf.length);
    buf = joined;

    const starts = findStarts(buf);
    if (!starts.length) { buf = buf.slice(Math.max(0, buf.length - 2)); continue; }

    for (let k = 0; k < starts.length - 1; k++) {
      const begin = starts[k] + 3;
      let end = starts[k + 1];
      while (end > begin && buf[end - 1] === 0) end--;
      if (end <= begin) continue;
      const nal = buf.subarray(begin, end), type = nal[0] & 31;
      if (type === 7) sps = nal.slice();
      else if (type === 8) pps = nal.slice();
      else if (type === 5) decode("key", [sps, pps, nal].filter(Boolean));
      else if (type === 1) decode("delta", [nal]);
    }
    buf = buf.slice(starts[starts.length - 1]);
  }
}

async function startCamera() {
  camButtons(true);
  cam.live = false;

  if (cam.local) {
    if (!navigator.mediaDevices?.getUserMedia) {
      camSay("getUserMedia unavailable in this browser/context", "err");
      camButtons(false);
      return;
    }
    camSay("requesting PC camera...");
    try {
      const v = document.createElement("video");
      v.playsInline = true;
      v.muted = true;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { 
          width: { ideal: 1280 }, 
          height: { ideal: 720 },
          frameRate: { ideal: 30, max: 30 }
        },
        audio: false,
      });
      cam.stream = stream;
      cam.video = v;
      v.srcObject = stream;
      await v.play();
      pumpLocalCam();
    } catch (e) {
      camSay("PC camera: " + e.message, "err");
      closeCamera();
    }
    return;
  }

  if (!("VideoDecoder" in window)) { camSay("this browser has no WebCodecs (use Chrome, Edge or Safari)", "err"); camButtons(false); return; }
  camSay("starting stream...");
  try {
    const r = await fetch("/api/video/on", { method: "POST" });
    const j = await r.json();
    if (!j.ok) throw new Error(j.msg);
    cam.ctrl = new AbortController();
    const resp = await fetch("/video", { signal: cam.ctrl.signal });
    if (!resp.ok) throw new Error("video endpoint answered " + resp.status);
    camSay("waiting for the first keyframe...");
    await pumpVideo(resp.body.getReader());
  } catch (e) {
    if (e.name !== "AbortError") camSay(e.message, "err");
  } finally {
    closeCamera();
  }
}

function closeCamera() {
  if (cam.raf) { cancelAnimationFrame(cam.raf); cam.raf = 0; }
  if (cam.stream) { cam.stream.getTracks().forEach(t => t.stop()); cam.stream = null; }
  if (cam.video) { cam.video.srcObject = null; cam.video = null; }
  if (cam.ctrl) { cam.ctrl.abort(); cam.ctrl = null; }
  if (cam.dec && cam.dec.state !== "closed") { try { cam.dec.close(); } catch (e) {} }
  cam.dec = null;
  cam.live = false;
  camButtons(false);
}

async function stopCamera() {
  const wasLocal = cam.local;
  closeCamera();
  camSay("stopped");
  if (!wasLocal) {
    try { await fetch("/api/video/off", { method: "POST" }); } catch (e) {}
  }
}

$("cam-start").addEventListener("click", startCamera);
$("cam-stop").addEventListener("click", stopCamera);
/* ---------- hand landmarks (MediaPipe Tasks in the browser, no pip package) ---------- */
const hands = { lm: null, on: false, last: 0 };
const BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
               [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];

async function loadHands() {
  camSay("loading hand model...");
  const base = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  const { HandLandmarker, FilesetResolver } = await import(base + "/vision_bundle.mjs");
  const files = await FilesetResolver.forVisionTasks(base + "/wasm");
  hands.lm = await HandLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task" },
    runningMode: "VIDEO",
    numHands: 2
  });
}

// a finger counts as extended when its tip is farther from the wrist than its middle joint
// (works at any hand rotation, which matters for a tilting drone camera)
function gesture(p, w, h) {
  const P = p.map(q => ({ x: q.x * w, y: q.y * h }));
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const up = [[8, 6], [12, 10], [16, 14], [20, 18]].map(([tip, joint]) => d(P[tip], P[0]) > d(P[joint], P[0]));
  const thumb = d(P[4], P[17]) > d(P[3], P[17]);
  const n = up.filter(Boolean).length + (thumb ? 1 : 0);
  if (!up.some(Boolean)) return thumb ? "Thumb" : "Fist";
  if (n === 5) return "Open palm";
  if (up[0] && !up[1] && !up[2] && !up[3]) return "Pointing";
  if (up[0] && up[1] && !up[2] && !up[3]) return "Peace";
  return n + " fingers";
}

// called from drawFrame: the canvas holds the clean video frame, we then draw on top of it
const HAND_INTERVAL_MS = 80; // ~12.5 детекций/сек, видео при этом идёт плавно

function detectHands(c) {
  if (!hands.lm) return;
  const now = performance.now();
  if (now - hands.last < HAND_INTERVAL_MS) return;
  if (now <= hands.last) return;
  hands.last = now;
  let res;
  try { res = hands.lm.detectForVideo(c, now); } catch (e) { return; }
  const g = c.getContext("2d"), w = c.width, h = c.height;
  for (const p of res.landmarks) {
    g.strokeStyle = "#5cc8c0"; g.lineWidth = 2; g.beginPath();
    for (const [a, b] of BONES) { g.moveTo(p[a].x * w, p[a].y * h); g.lineTo(p[b].x * w, p[b].y * h); }
    g.stroke();
    g.fillStyle = "#f0b24a";
    for (const q of p) { g.beginPath(); g.arc(q.x * w, q.y * h, 4, 0, Math.PI * 2); g.fill(); }
    const label = gesture(p, w, h), x = p[0].x * w, y = Math.min(h - 8, p[0].y * h + 30);
    g.font = "bold 22px sans-serif"; g.lineWidth = 4; g.strokeStyle = "#000"; g.fillStyle = "#fff";
    g.strokeText(label, x, y); g.fillText(label, x, y);
  }
}

$("hand-toggle").addEventListener("click", async () => {
  const b = $("hand-toggle");
  if (hands.on) { hands.on = false; b.textContent = "Hand tracking: off"; return; }
  b.disabled = true;
  try {
    if (!hands.lm) await loadHands();
    hands.on = true; b.textContent = "Hand tracking: on";
    camSay(cam.live ? "live" : "", cam.live ? "ok" : "");
  } catch (e) {
    camSay("hand model failed to load: " + e.message, "err");
  } finally { b.disabled = false; }
});

drawAttitude(0, 0);
update(); 
setInterval(update, 500);