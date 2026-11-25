/* Hand tracking in the browser (MediaPipe Tasks from a CDN, no pip package).
   Reads the #cam canvas and draws on #hand-overlay: green bones, red points,
   gesture name + hold bar at the top-left, status line at the bottom-left.
   Display only, it does not send any drone commands. */
(() => {
  const cam = document.getElementById("cam");
  const ov = document.getElementById("hand-overlay");
  const btn = document.getElementById("hand-toggle");
  const msg = document.getElementById("cam-msg");

  const BONES = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 4],
    [0, 5],
    [5, 6],
    [6, 7],
    [7, 8],
    [5, 9],
    [9, 10],
    [10, 11],
    [11, 12],
    [9, 13],
    [13, 14],
    [14, 15],
    [15, 16],
    [13, 17],
    [17, 18],
    [18, 19],
    [19, 20],
    [0, 17],
  ];
  const HOLD_MS = 1000; // how long a gesture must stay stable to count as confirmed
  const INFO_MS = 2500; // how long the bottom-left message stays

  let landmarker = null,
    on = false,
    lastTs = 0;
  let cur = "none",
    since = 0,
    fired = false,
    info = "",
    infoUntil = 0;

  const say = (t, c) => {
    msg.textContent = t;
    msg.className = c || "";
  };

  async function load() {
    camSay("loading hand model...");
    const localBase = "/vendor";
    const { HandLandmarker, FilesetResolver } = await import(
      localBase + "/vision_bundle.mjs"
    );
    const files = await FilesetResolver.forVisionTasks(localBase + "/wasm");
    hands.lm = await HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: localBase + "/hand_landmarker.task" },
      runningMode: "VIDEO",
      numHands: 2,
    });
  }

  // finger extended = tip farther from the wrist than its middle joint (works at any hand rotation)
  function gesture(p, w, h) {
    const P = p.map((q) => ({ x: q.x * w, y: q.y * h }));
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const up = [
      [8, 6],
      [12, 10],
      [16, 14],
      [20, 18],
    ].map(([tip, joint]) => d(P[tip], P[0]) > d(P[joint], P[0]));
    const thumb = d(P[4], P[17]) > d(P[3], P[17]);
    const n = up.filter(Boolean).length + (thumb ? 1 : 0);

    if (!up.some(Boolean)) {
      if (!thumb) return "fist";
      const size = d(P[0], P[9]),
        dy = P[2].y - P[4].y,
        dx = P[4].x - P[2].x;
      if (Math.abs(dy) > 0.4 * size && Math.abs(dy) > Math.abs(dx))
        return dy > 0 ? "thumbs_up" : "thumbs_down";
      return "thumb_side";
    }
    if (n === 5) return "open_palm";
    if (up[0] && !up[1] && !up[2] && !up[3]) return "pointing";
    if (up[0] && up[1] && !up[2] && !up[3]) return "peace";
    return n + "_fingers";
  }

  function draw(g, w, h, pts, label, progress) {
    // bones
    g.strokeStyle = "#2ecc40";
    g.lineWidth = 3;
    g.lineCap = "round";
    g.beginPath();
    if (pts)
      for (const [a, b] of BONES) {
        g.moveTo(pts[a].x * w, pts[a].y * h);
        g.lineTo(pts[b].x * w, pts[b].y * h);
      }
    g.stroke();
    // points
    g.fillStyle = "#e53935";
    if (pts)
      for (const q of pts) {
        g.beginPath();
        g.arc(q.x * w, q.y * h, 5, 0, Math.PI * 2);
        g.fill();
      }

    // gesture name, top-left
    g.font = "300 52px 'Segoe UI', system-ui, sans-serif";
    g.textAlign = "left";
    g.textBaseline = "top";
    g.lineWidth = 5;
    g.strokeStyle = "rgba(0,0,0,.55)";
    g.fillStyle = "#fff";
    if (label) {
      g.strokeText(label, 18, 14);
      g.fillText(label, 18, 14);
    }

    // hold bar under the name
    const bx = 18,
      by = 78,
      bw = 340,
      bh = 18;
    g.fillStyle = "rgba(0,0,0,.35)";
    g.fillRect(bx, by, bw, bh);
    g.fillStyle = "#2ecc40";
    g.fillRect(bx, by, bw * progress, bh);
    g.lineWidth = 2;
    g.strokeStyle = "#fff";
    g.strokeRect(bx, by, bw, bh);

    // status line, bottom-left
    if (performance.now() < infoUntil) {
      g.font = "600 28px 'Segoe UI', system-ui, sans-serif";
      g.textBaseline = "bottom";
      g.lineWidth = 5;
      g.strokeStyle = "rgba(0,0,0,.6)";
      g.fillStyle = "#fff";
      g.strokeText(info, 18, h - 14);
      g.fillText(info, 18, h - 14);
    }
  }

  function loop() {
    const g = ov.getContext("2d");
    if (!on) {
      g.clearRect(0, 0, ov.width, ov.height);
      return;
    }
    const now = performance.now();
    if (now - lastTs >= 50) {
      // about 20 detections per second at most
      lastTs = now;
      if (ov.width !== cam.width || ov.height !== cam.height) {
        ov.width = cam.width;
        ov.height = cam.height;
      }
      const w = ov.width,
        h = ov.height;
      g.clearRect(0, 0, w, h);

      let res = null;
      try {
        res = landmarker.detectForVideo(cam, now);
      } catch (e) {
        /* skip this frame */
      }
      const pts = res && res.landmarks.length ? res.landmarks[0] : null;
      const label = pts ? gesture(pts, w, h) : "none";

      if (label !== cur) {
        cur = label;
        since = now;
        fired = false;
      }
      const progress =
        label === "none" ? 0 : Math.min(1, (now - since) / HOLD_MS);
      if (progress >= 1 && !fired) {
        fired = true;
        info = "Gesture " + label + " confirmed";
        infoUntil = now + INFO_MS;
      }
      draw(g, w, h, pts, label === "none" ? "" : label, progress);
    }
    requestAnimationFrame(loop);
  }

  btn.addEventListener("click", async () => {
    if (on) {
      on = false;
      btn.textContent = "Hand tracking: off";
      say("");
      return;
    }
    btn.disabled = true;
    try {
      if (!landmarker) await load();
      on = true;
      cur = "none";
      fired = false;
      btn.textContent = "Hand tracking: on";
      requestAnimationFrame(loop);
    } catch (e) {
      say("hand model failed to load: " + e.message, "err");
    } finally {
      btn.disabled = false;
    }
  });
})();
