/* camera.js: единственный владелец видео в дашборде.
   Два режима:
   - Tello (по умолчанию): POST /api/video/on, GET /video, сырой H.264 -> WebCodecs -> <canvas id="cam">
   - ?cam=local: веб-камера ПК (или камера телефона через "Связь с телефоном") -> <canvas id="cam">
   Автозапуска нет: камера стартует только по кнопке #cam-start.
   Для других скриптов: window.Camera = { start, stop, isLive } */
(() => {
  const canvas = document.getElementById("cam");
  const ctx = canvas.getContext("2d");
  const btnStart = document.getElementById("cam-start");
  const btnStop = document.getElementById("cam-stop");
  const msg = document.getElementById("cam-msg");

  const params = new URLSearchParams(location.search);
  const LOCAL = params.get("cam") === "local" || params.get("source") === "webcam";

  let running = false;   // запуск идёт или камера работает
  let live = false;      // пришёл хотя бы один кадр
  let stale = false;     // кадры перестали приходить
  let lastFrame = 0;
  let session = 0;       // номер текущего запуска; старые циклы его проверяют и выходят

  let stream = null, video = null, rafId = 0;          // локальная камера
  let ctrl = null;                                     // отмена HTTP-потока дрона
  let decoder = null, sps = null, pps = null, haveKey = false, ts = 0;
  let buf = new Uint8Array(0);

  const say = (text, cls = "") => { msg.textContent = text; msg.className = cls; };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let pos = 0;
    for (const p of parts) { out.set(p, pos); pos += p.length; }
    return out;
  }
  // позиция следующего 00 00 00 01 начиная с from, или -1
  function findStart(b, from) {
    for (let i = from; i + 3 < b.length; i++) {
      if (b[i + 3] === 1 && b[i + 2] === 0 && b[i + 1] === 0 && b[i] === 0) return i;
    }
    return -1;
  }

  function setButtons() {
    btnStart.disabled = running;
    btnStop.disabled = !running;
  }

  function markFrame() {
    lastFrame = Date.now();
    if (!live || stale) {
      live = true;
      stale = false;
      say("Live", "ok");
    }
  }

  // ---------- локальная камера (?cam=local) ----------
  async function startLocal(id) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia)
      throw new Error("getUserMedia недоступен: откройте страницу через 127.0.0.1 или localhost");
    say("Запрашиваю камеру...");
    const s = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
      audio: false,
    });
    if (id !== session) {                       // остановили, пока ждали разрешение
      s.getTracks().forEach(t => t.stop());
      return;
    }
    stream = s;
    video = document.createElement("video");
    video.playsInline = true;
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    if (id !== session) return;

    const tick = () => {
      if (id !== session) return;
      if (video.readyState >= 2 && video.videoWidth > 0) {
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        markFrame();
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  // ---------- декодер дрона (H.264 -> WebCodecs) ----------
  function closeDecoder() {
    if (decoder && decoder.state !== "closed") { try { decoder.close(); } catch (e) {} }
    decoder = null;
    haveKey = false;
  }

  function openDecoder() {
    const hex = n => n.toString(16).padStart(2, "0");
    decoder = new VideoDecoder({
      output: frame => {
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width = frame.displayWidth;
          canvas.height = frame.displayHeight;
        }
        ctx.drawImage(frame, 0, 0);
        frame.close();
        markFrame();
      },
      error: e => {
        console.warn("decoder:", e);
        say("Ошибка декодера, жду следующий ключевой кадр", "err");
        closeDecoder();
      },
    });
    // codec string: profile, constraint flags, level из байтов SPS (после 4-байтового старт-кода)
    decoder.configure({
      codec: `avc1.${hex(sps[5])}${hex(sps[6])}${hex(sps[7])}`,
      optimizeForLatency: true,
    });
  }

  function decode(kind, data) {
    if (!decoder || decoder.state !== "configured") return;
    if (decoder.decodeQueueSize > 5) { haveKey = false; return; }   // отстаём: ждём ключевой кадр
    decoder.decode(new EncodedVideoChunk({ type: kind, timestamp: (ts += 33333), data }));
  }

  // один NAL-блок, начинается с 00 00 00 01
  function handleNal(nal) {
    const type = nal[4] & 31;   // 7 SPS, 8 PPS, 5 ключевой кадр, 1 обычный кадр
    if (type === 7) {
      if (!sps || !same(sps, nal)) { sps = nal.slice(); closeDecoder(); }
    } else if (type === 8) {
      pps = nal.slice();
    } else if (type === 5 && sps && pps) {
      if (!decoder) openDecoder();
      haveKey = true;
      decode("key", concat(sps, pps, nal));
    } else if (type === 1 && haveKey) {
      decode("delta", nal);
    }
  }

  // поток байтов -> NAL-блоки
  function feed(chunk) {
    buf = concat(buf, chunk);
    let start = findStart(buf, 0);
    if (start < 0) { buf = buf.slice(-3); return; }     // старт-код мог разорваться на границе
    for (;;) {
      const next = findStart(buf, start + 4);
      if (next < 0) break;                               // последний блок ещё не дошёл
      handleNal(buf.subarray(start, next));
      start = next;
    }
    buf = buf.slice(start);
  }

  async function startTello(id) {
    if (typeof VideoDecoder === "undefined")
      throw new Error("нет WebCodecs: откройте в Chrome или Edge");
    say("Запускаю видео дрона...");
    const on = await (await fetch("/api/video/on", { method: "POST" })).json();
    if (!on.ok) throw new Error(on.msg);
    if (id !== session) return;

    ctrl = new AbortController();
    const res = await fetch("/video", { signal: ctrl.signal });
    if (!res.ok) throw new Error("/video ответил " + res.status);
    say("Жду первый ключевой кадр...");

    const reader = res.body.getReader();
    buf = new Uint8Array(0);
    closeDecoder();
    while (id === session) {
      const { done, value } = await reader.read();
      if (done) break;
      feed(value);
    }
    if (id === session) {                 // поток закончился сам, а не по кнопке
      teardown();
      say("Поток с дрона закончился, нажмите Start camera", "err");
    }
  }

  // ---------- общее ----------
  // освобождает всё, что занято камерой; безопасно вызывать несколько раз
  function teardown() {
    session++;
    running = false;
    live = false;
    stale = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (ctrl) { ctrl.abort(); ctrl = null; }
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    if (video) { video.srcObject = null; video = null; }
    closeDecoder();
    setButtons();
  }

  async function start() {
    if (running) return;
    running = true;
    live = false;
    stale = false;
    const id = ++session;
    setButtons();
    try {
      if (LOCAL) await startLocal(id);
      else await startTello(id);
    } catch (e) {
      if (id !== session) return;         // остановили вручную, ошибку не показываем
      console.error(e);
      teardown();
      say("Камера: " + e.message, "err");
    }
  }

  async function stop() {
    if (!running) return;
    const wasLocal = LOCAL;
    teardown();
    say("Камера остановлена");
    if (!wasLocal) {
      try { await fetch("/api/video/off", { method: "POST" }); } catch (e) {}
    }
  }

  // кадры перестали приходить -> показываем это
  setInterval(() => {
    if (running && live && !stale && Date.now() - lastFrame > 3000) {
      stale = true;
      say("Нет видеосигнала", "err");
    }
  }, 1000);

  btnStart.addEventListener("click", start);
  btnStop.addEventListener("click", stop);

  window.Camera = {
    start,
    stop,
    isLive: () => running && live && !stale,
  };

  setButtons();
})();