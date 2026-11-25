/* hands.js: распознавание руки (MediaPipe Tasks, локально из /vendor, без интернета).
   Читает кадр из #cam, рисует скелет и жест только на #hand-overlay.
   #cam и камеру не трогает (этим занимается camera.js).
   Только отображение: команды дрону не отправляет. */
(() => {
  const cam = document.getElementById("cam");
  const ov = document.getElementById("hand-overlay");
  const btn = document.getElementById("hand-toggle");
  const msg = document.getElementById("cam-msg");

  const LOCAL_BASE = "/vendor";
  const INTERVAL_MS = 50;          // не чаще ~20 детекций в секунду
  const HOLD_MS = 1000;            // жест должен держаться столько, чтобы считаться подтверждённым
  const INFO_MS = 2500;            // сколько показывать сообщение о подтверждении

  const BONES = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17],
  ];

  let landmarker = null;   // загруженная модель
  let loading = null;      // промис загрузки, чтобы не грузить дважды
  let on = false;          // включён ли трекинг пользователем
  let raf = 0;
  let lastTs = 0;
  let cur = "none", since = 0, fired = false, info = "", infoUntil = 0;

  // сообщение о подтверждении жеста: пишем в свой элемент, #cam-msg не трогаем
  const hint = document.createElement("span");
  hint.id = "hand-msg";
  msg.insertAdjacentElement("afterend", hint);
  const say = (text, cls = "") => { hint.textContent = text; hint.className = cls; };

  function loadModel() {
    if (landmarker) return Promise.resolve();
    if (loading) return loading;
    loading = (async () => {
      const { HandLandmarker, FilesetResolver } = await import(LOCAL_BASE + "/vision_bundle.mjs");
      const files = await FilesetResolver.forVisionTasks(LOCAL_BASE + "/wasm");
      landmarker = await HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: LOCAL_BASE + "/hand_landmarker.task" },
        runningMode: "VIDEO",
        numHands: 2,
      });
    })();
    loading.catch(() => { loading = null; });   // при ошибке можно попробовать ещё раз
    return loading;
  }

  // палец считается вытянутым, если кончик дальше от запястья, чем средний сустав
  // (работает при любом повороте руки, что важно для наклонённой камеры дрона)
  function gesture(p, w, h) {
    const P = p.map(q => ({ x: q.x * w, y: q.y * h }));
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const up = [[8, 6], [12, 10], [16, 14], [20, 18]].map(([tip, joint]) => d(P[tip], P[0]) > d(P[joint], P[0]));
    const thumb = d(P[4], P[17]) > d(P[3], P[17]);
    const n = up.filter(Boolean).length + (thumb ? 1 : 0);

    if (!up.some(Boolean)) {
      if (!thumb) return "fist";
      const size = d(P[0], P[9]), dy = P[2].y - P[4].y, dx = P[4].x - P[2].x;
      if (Math.abs(dy) > 0.4 * size && Math.abs(dy) > Math.abs(dx))
        return dy > 0 ? "thumbs_up" : "thumbs_down";
      return "thumb_side";
    }
    if (n === 5) return "open_palm";
    if (up[0] && !up[1] && !up[2] && !up[3]) return "pointing";
    if (up[0] && up[1] && !up[2] && !up[3]) return "peace";
    return n + "_fingers";
  }

  function drawHand(g, w, h, pts, label, progress) {
    g.strokeStyle = "#2ecc40"; g.lineWidth = 3; g.lineCap = "round";
    g.beginPath();
    for (const [a, b] of BONES) {
      g.moveTo(pts[a].x * w, pts[a].y * h);
      g.lineTo(pts[b].x * w, pts[b].y * h);
    }
    g.stroke();

    g.fillStyle = "#e53935";
    for (const q of pts) {
      g.beginPath(); g.arc(q.x * w, q.y * h, 5, 0, Math.PI * 2); g.fill();
    }

    if (!label || label === "none") return;

    // название жеста, левый верхний угол
    g.font = "300 52px 'Segoe UI', system-ui, sans-serif";
    g.textAlign = "left"; g.textBaseline = "top";
    g.lineWidth = 5; g.strokeStyle = "rgba(0,0,0,.55)"; g.fillStyle = "#fff";
    g.strokeText(label, 18, 14);
    g.fillText(label, 18, 14);

    // полоска удержания под названием
    const bx = 18, by = 78, bw = 340, bh = 18;
    g.fillStyle = "rgba(0,0,0,.35)"; g.fillRect(bx, by, bw, bh);
    g.fillStyle = "#2ecc40"; g.fillRect(bx, by, bw * progress, bh);
    g.lineWidth = 2; g.strokeStyle = "#fff"; g.strokeRect(bx, by, bw, bh);
  }

  function drawInfo(g, h) {
    if (performance.now() >= infoUntil || !info) return;
    g.font = "600 28px 'Segoe UI', system-ui, sans-serif";
    g.textAlign = "left"; g.textBaseline = "bottom";
    g.lineWidth = 5; g.strokeStyle = "rgba(0,0,0,.6)"; g.fillStyle = "#fff";
    g.strokeText(info, 18, h - 14);
    g.fillText(info, 18, h - 14);
  }

  function clearOverlay() {
    const g = ov.getContext("2d");
    g.clearRect(0, 0, ov.width, ov.height);
  }

  function loop() {
    raf = 0;
    if (!on) { clearOverlay(); return; }
    raf = requestAnimationFrame(loop);

    // пока камера не выдаёт кадры, ничего не детектируем
    if (!window.Camera || !window.Camera.isLive() || !landmarker) {
      clearOverlay();
      return;
    }

    const now = performance.now();
    if (now - lastTs < INTERVAL_MS) return;
    lastTs = now;

    // оверлей совпадает по размеру с видео
    if (ov.width !== cam.width || ov.height !== cam.height) {
      ov.width = cam.width;
      ov.height = cam.height;
    }
    const w = ov.width, h = ov.height;
    const g = ov.getContext("2d");
    g.clearRect(0, 0, w, h);

    let res = null;
    try {
      res = landmarker.detectForVideo(cam, now);
    } catch (e) {
      return;                                  // пропускаем кадр, не падаем
    }

    const pts = res && res.landmarks.length ? res.landmarks[0] : null;
    const label = pts ? gesture(pts, w, h) : "none";

    if (label !== cur) {
      cur = label; since = now; fired = false;
    }
    const progress = label === "none" ? 0 : Math.min(1, (now - since) / HOLD_MS);
    if (progress >= 1 && !fired) {
      fired = true;
      info = "Жест «" + label + "» подтверждён";
      infoUntil = now + INFO_MS;
      say(info, "ok");
    }

    if (pts) drawHand(g, w, h, pts, label, progress);
    drawInfo(g, h);
  }

  btn.addEventListener("click", async () => {
    if (on) {
      on = false;
      btn.textContent = "Hand tracking: off";
      cur = "none"; fired = false;
      clearOverlay();
      return;
    }
    btn.disabled = true;
    say("Загружаю модель руки...");
    try {
      await loadModel();
      on = true;
      cur = "none"; fired = false; lastTs = 0;
      btn.textContent = "Hand tracking: on";
      say("");
      if (!raf) raf = requestAnimationFrame(loop);
    } catch (e) {
      console.error(e);
      say("Модель руки не загрузилась: " + e.message, "err");
    } finally {
      btn.disabled = false;
    }
  });
})();