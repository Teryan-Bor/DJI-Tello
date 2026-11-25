/* script.js: телеметрия, авиагоризонт, графики, таблица и пульт управления.
   Камера и распознавание рук здесь не трогаются: см. camera.js и hands.js. */
const $ = id => document.getElementById(id);
const hist = [];            // {t, bat, h, temp, spd}
const WINDOW_MS = 60000;

/* ---------- карточки сверху ---------- */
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

/* ---------- авиагоризонт ---------- */
const cssCache = {};
function getCss(n) { return cssCache[n] ||= getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }

function drawAttitude(pitch, roll) {
  const c = $("att"), g = c.getContext("2d"), W = c.width, R = W / 2 - 8, k = R / 45; // пикселей на градус
  g.clearRect(0, 0, W, W);
  g.save();
  g.translate(W / 2, W / 2);
  g.beginPath(); g.arc(0, 0, R, 0, Math.PI * 2); g.clip();

  g.rotate(-roll * Math.PI / 180);
  const off = pitch * k;                       // нос вверх -> горизонт опускается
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

  // шкала крена и указатель (поворачиваются вместе с горизонтом)
  g.save(); g.translate(W / 2, W / 2); g.rotate(-roll * Math.PI / 180);
  g.strokeStyle = "#fff"; g.lineWidth = 3;
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    g.save(); g.rotate(a * Math.PI / 180);
    g.beginPath(); g.moveTo(0, -R + 4); g.lineTo(0, -R + (a % 30 === 0 ? 24 : 15)); g.stroke(); g.restore();
  }
  g.restore();

  // неподвижная метка сверху и символ самолёта
  g.save(); g.translate(W / 2, W / 2);
  g.fillStyle = getCss("--warn");
  g.beginPath(); g.moveTo(0, -R + 28); g.lineTo(-9, -R + 46); g.lineTo(9, -R + 46); g.closePath(); g.fill();
  g.strokeStyle = getCss("--warn"); g.lineWidth = 6; g.lineCap = "round";
  g.beginPath(); g.moveTo(-90, 0); g.lineTo(-30, 0); g.lineTo(-30, 14);
  g.moveTo(90, 0); g.lineTo(30, 0); g.lineTo(30, 14); g.stroke();
  g.beginPath(); g.arc(0, 0, 5, 0, Math.PI * 2); g.fillStyle = getCss("--warn"); g.fill();
  g.restore();

  // внешнее кольцо
  g.strokeStyle = "#3b4756"; g.lineWidth = 6;
  g.beginPath(); g.arc(W / 2, W / 2, R + 2, 0, Math.PI * 2); g.stroke();
}

/* ---------- графики ---------- */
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

/* ---------- таблица справа ---------- */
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

/* ---------- опрос телеметрии ---------- */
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

/* ---------- управление полётом ---------- */
const btns = [...document.querySelectorAll("button[data-cmd]")];
function say(text, cls) { const m = $("msg"); m.textContent = text; m.className = cls || ""; }

async function send(btn) {
  const cmd = btn.dataset.cmd, kind = btn.dataset.kind;
  const value = kind === "dist" ? +$("dist").value : kind === "angle" ? +$("angle").value : 0;
  const urgent = "urgent" in btn.dataset;
  if (!urgent) btns.forEach(b => { if (!("urgent" in b.dataset)) b.disabled = true; });  // emergency и hover всегда доступны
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

drawAttitude(0, 0);
update();
setInterval(update, 500);