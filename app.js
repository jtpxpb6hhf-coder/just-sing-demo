/* Just Sing – prototyp narzędzi (etap 2). Czysty JavaScript + Web Audio API. */
{
'use strict';

/* ---------- ustawienia (pamiętane w przeglądarce) ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem('js.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('js.' + k, JSON.stringify(v)); } catch {} }
};
const S = {
  a4: store.get('a4', 440),
  names: store.get('names', 'pl'),
  tol: store.get('tol', 'easy'),
  bpm: store.get('bpm', 80),
  meter: store.get('meter', 4),
  timbre: store.get('timbre', 'sine'),
  pianoStart: store.get('pianoStart', 48), // c (C3)
  labels: store.get('labels', true),
  range: store.get('range', null)
};
const TOL = { easy: [15, 30], strict: [5, 12] }; // [trafione (niebieski), blisko (jasnoniebieski)] w centach – do weryfikacji przez Monikę

const $ = id => document.getElementById(id);
const toast = (msg, ms = 3500) => { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, ms); };

/* ---------- nazwy nut ---------- */
const INT = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const PL = ['c', 'cis', 'd', 'dis', 'e', 'f', 'fis', 'g', 'gis', 'a', 'b', 'h'];
const SUP = ['', '¹', '²', '³', '⁴', '⁵'];
const SUB = ['', '₁', '₂'];
const isBlack = m => [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);
function nameInt(m) { return INT[m % 12] + (Math.floor(m / 12) - 1); }
function namePl(m) {
  const o = Math.floor(m / 12) - 1, n = PL[m % 12];
  if (o >= 4) return n + SUP[o - 3];
  if (o === 3) return n;
  const up = n[0].toUpperCase() + n.slice(1);
  if (o === 2) return up;
  return up + SUB[Math.min(2 - o, 2)];
}
const noteName = m => S.names === 'pl' ? namePl(m) : nameInt(m);
const altName = m => S.names === 'pl' ? nameInt(m) : namePl(m);
const midiToHz = m => S.a4 * Math.pow(2, (m - 69) / 12);
const hzToMidi = f => 69 + 12 * Math.log2(f / S.a4);

/* ---------- audio ---------- */
let ctx = null, master = null;
function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    master = ctx.createGain(); master.gain.value = 0.8;
    master.connect(comp).connect(ctx.destination);
  }
  if (ctx.state !== 'running') ctx.resume();
  return ctx;
}
// fortepianopodobna barwa: harmoniczne z opadającą amplitudą
let pianoWave = null;
function getPianoWave() {
  if (pianoWave) return pianoWave;
  const n = 12, re = new Float32Array(n), im = new Float32Array(n);
  const amps = [0, 1, 0.55, 0.32, 0.18, 0.12, 0.08, 0.05, 0.035, 0.02, 0.012, 0.008];
  for (let i = 1; i < n; i++) im[i] = amps[i];
  return pianoWave = ctx.createPeriodicWave(re, im);
}
function pianoNote(m, when) {
  const c = audio(), t = when || c.currentTime;
  const f = midiToHz(m);
  const o = c.createOscillator(), o2 = c.createOscillator();
  o.setPeriodicWave(getPianoWave()); o.frequency.value = f;
  o2.type = 'sine'; o2.frequency.value = f * 2.001; // lekkie „bicie” dla żywszego brzmienia
  const lp = c.createBiquadFilter(); lp.type = 'lowpass';
  lp.frequency.setValueAtTime(Math.min(f * 10, 9000), t);
  lp.frequency.exponentialRampToValueAtTime(Math.max(f * 2.5, 600), t + 1.2);
  const g = c.createGain(), g2 = c.createGain();
  const peak = 0.38 * Math.min(1, 300 / f + 0.45);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.006);
  g.gain.exponentialRampToValueAtTime(peak * 0.35, t + 0.5);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
  g2.gain.value = 0.08;
  o.connect(lp); o2.connect(g2).connect(lp); lp.connect(g).connect(master);
  o.start(t); o2.start(t); o.stop(t + 3.3); o2.stop(t + 3.3);
  return {
    release() {
      const r = c.currentTime;
      g.gain.cancelScheduledValues(r);
      g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), r);
      g.gain.exponentialRampToValueAtTime(0.0001, r + 0.35);
      o.stop(r + 0.4); o2.stop(r + 0.4);
    }
  };
}

/* ---------- nawigacja ---------- */
const views = ['monitor', 'range', 'fork', 'metro'];
function show(v) {
  if (!views.includes(v)) v = 'monitor';
  views.forEach(x => $('v-' + x).hidden = x !== v);
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  if (location.hash.slice(1) !== v) history.replaceState(null, '', '#' + v);
  if (v === 'monitor') requestAnimationFrame(sizeGraph);
}
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => show(b.dataset.v)));
window.addEventListener('hashchange', () => show(location.hash.slice(1)));

/* segmenty */
function seg(id, value, onPick) {
  const el = $(id);
  const mark = v => el.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v == v));
  mark(value);
  el.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; mark(b.dataset.v); onPick(b.dataset.v); });
  return mark;
}

/* ---------- strój a¹ ---------- */
let markA4;
function setA4(v) {
  S.a4 = +v; store.set('a4', S.a4);
  $('a4Val').textContent = S.a4; $('forkHz').textContent = S.a4 + ' Hz';
  markA4(S.a4);
  if (fork.osc) fork.osc.frequency.setTargetAtTime(S.a4, ctx.currentTime, 0.02);
}
markA4 = seg('a4Seg', S.a4, setA4);
$('a4Pill').addEventListener('click', () => { setA4(S.a4 === 440 ? 442 : 440); toast('Strój: a¹ = ' + S.a4 + ' Hz'); });

/* ---------- ustawienia ---------- */
$('setBtn').addEventListener('click', () => $('sheet').hidden = false);
$('sheetClose').addEventListener('click', () => $('sheet').hidden = true);
$('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') $('sheet').hidden = true; });
seg('nameSeg', S.names, v => { S.names = v; store.set('names', v); buildPiano(); renderRangeResult(); });
seg('tolSeg', S.tol, v => { S.tol = v; store.set('tol', v); paintZones(); });

/* ---------- klawiatura ---------- */
const PIANO_SPAN = 25; // 2 oktawy + 1
const active = new Map(); // pointerId -> {m, voice, el}
function buildPiano() {
  const box = $('piano');
  const lo = S.pianoStart, hi = lo + PIANO_SPAN - 1;
  let whites = 0, html = '';
  const keyW = 46, blkW = 30;
  for (let m = lo; m <= hi; m++) {
    const lbl = `<span>${noteName(m)}</span>`;
    if (isBlack(m)) html += `<div class="k b" data-m="${m}" style="left:${whites * keyW - blkW / 2}px">${''}</div>`;
    else { html += `<div class="k" data-m="${m}">${lbl}</div>`; whites++; }
  }
  box.innerHTML = `<div class="keys" style="width:${whites * keyW}px">${html}</div>`;
  box.classList.toggle('nolabels', !S.labels);
  $('octLbl').textContent = noteName(lo) + ' – ' + noteName(hi);
}
function keyDown(el, pid) {
  const m = +el.dataset.m;
  const voice = pianoNote(m);
  el.classList.add('down');
  active.set(pid, { m, voice, el });
}
function keyUp(pid) {
  const a = active.get(pid); if (!a) return;
  a.voice.release(); a.el.classList.remove('down'); active.delete(pid);
}
{
  const box = $('piano');
  box.addEventListener('pointerdown', e => {
    const el = e.target.closest('.k'); if (!el) return;
    e.preventDefault();
    try { e.target.releasePointerCapture(e.pointerId); } catch {}
    keyDown(el, e.pointerId);
  });
  box.addEventListener('pointerover', e => { // przeciąganie palcem po klawiszach (glissando)
    if (!active.has(e.pointerId)) return;
    const el = e.target.closest('.k'); const a = active.get(e.pointerId);
    if (el && el !== a.el) { keyUp(e.pointerId); keyDown(el, e.pointerId); }
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => box.addEventListener(t, e => keyUp(e.pointerId)));
  box.addEventListener('contextmenu', e => e.preventDefault());
}
$('octDown').addEventListener('click', () => { S.pianoStart = Math.max(24, S.pianoStart - 12); store.set('pianoStart', S.pianoStart); buildPiano(); });
$('octUp').addEventListener('click', () => { S.pianoStart = Math.min(72, S.pianoStart + 12); store.set('pianoStart', S.pianoStart); buildPiano(); });
$('labelsChk').checked = S.labels;
$('labelsChk').addEventListener('change', e => { S.labels = e.target.checked; store.set('labels', S.labels); $('piano').classList.toggle('nolabels', !S.labels); });
$('drawerBtn').addEventListener('click', () => {
  const d = $('drawer'), open = !d.classList.contains('open');
  d.classList.toggle('open', open); $('drawerBtn').setAttribute('aria-expanded', open);
  document.body.classList.toggle('piano-open', open);
  if (open) audio();
});
let sungEl = null;
function markSung(m) {
  const el = m == null ? null : $('piano').querySelector(`.k[data-m="${m}"]`);
  if (el === sungEl) return;
  if (sungEl) sungEl.classList.remove('sung');
  sungEl = el; if (el) el.classList.add('sung');
}

/* ---------- kamerton ---------- */
const fork = { osc: null, gain: null };
seg('timbreSeg', S.timbre, v => { S.timbre = v; store.set('timbre', v); if (fork.osc) { stopFork(); startFork(); } });
function startFork() {
  const c = audio();
  if (S.timbre === 'piano') { // pojedyncze uderzenie, powtarzane co 2,5 s
    const hit = () => pianoNote(69);
    hit(); fork.timer = setInterval(hit, 2500); fork.osc = { frequency: { setTargetAtTime() {} }, stop() {} };
  } else {
    const o = c.createOscillator(), g = c.createGain();
    o.type = 'sine'; o.frequency.value = S.a4;
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.35, c.currentTime + 0.05);
    o.connect(g).connect(master); o.start();
    fork.osc = o; fork.gain = g;
  }
  $('forkBtn').setAttribute('aria-pressed', 'true'); $('forkState').textContent = 'Gra… dotknij, aby zatrzymać';
}
function stopFork() {
  clearInterval(fork.timer);
  if (fork.gain) {
    const t = ctx.currentTime; fork.gain.gain.cancelScheduledValues(t);
    fork.gain.gain.setValueAtTime(fork.gain.gain.value, t); fork.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    fork.osc.stop(t + 0.2);
  }
  fork.osc = fork.gain = null;
  $('forkBtn').setAttribute('aria-pressed', 'false'); $('forkState').textContent = 'Dotknij, aby zagrać';
}
$('forkBtn').addEventListener('click', () => fork.osc ? stopFork() : startFork());

/* ---------- metronom ---------- */
const metro = { on: false, next: 0, beat: 0, timer: null, queue: [], taps: [] };
const TEMPI = [[40, 'Grave'], [60, 'Largo'], [66, 'Larghetto'], [76, 'Adagio'], [108, 'Andante'], [120, 'Moderato'], [156, 'Allegro'], [176, 'Vivace'], [200, 'Presto'], [999, 'Prestissimo']];
function setBpm(v) {
  S.bpm = Math.max(30, Math.min(240, Math.round(v))); store.set('bpm', S.bpm);
  $('bpmVal').textContent = S.bpm; $('bpmRange').value = S.bpm;
  $('tempoName').textContent = TEMPI.find(t => S.bpm < t[0])[1];
}
function drawBeats() {
  const n = S.meter;
  $('beats').innerHTML = Array.from({ length: n }, (_, i) => `<i class="${i === 0 || (n === 6 && i === 3) ? 'acc' : ''}"></i>`).join('');
}
function click(t, level) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = level === 2 ? 1600 : level === 1 ? 1200 : 900;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(level === 2 ? 0.9 : 0.55, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  o.connect(g).connect(master); o.start(t); o.stop(t + 0.06);
}
function schedule() {
  const spb = 60 / S.bpm; // w 6/8 tempo liczone w ósemkach, akcent na 1 i 4
  while (metro.next < ctx.currentTime + 0.12) {
    const b = metro.beat % S.meter;
    const level = b === 0 ? 2 : (S.meter === 6 && b === 3) ? 1 : 0;
    click(metro.next, level);
    metro.queue.push({ t: metro.next, b });
    metro.next += spb; metro.beat++;
  }
}
function metroFrame() {
  if (!metro.on) return;
  let cur = null;
  while (metro.queue.length && metro.queue[0].t <= ctx.currentTime) cur = metro.queue.shift();
  if (cur) { const dots = $('beats').children; [...dots].forEach((d, i) => d.classList.toggle('hit', i === cur.b)); }
  requestAnimationFrame(metroFrame);
}
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
function metroStart() {
  audio(); metro.on = true; metro.beat = 0; metro.queue = []; metro.next = ctx.currentTime + 0.06;
  schedule(); metro.timer = setInterval(schedule, 25); requestAnimationFrame(metroFrame);
  $('metroBtn').textContent = 'Stop'; $('metroBtn').classList.add('stop'); keepAwake(true);
}
function metroStop() {
  metro.on = false; clearInterval(metro.timer);
  [...$('beats').children].forEach(d => d.classList.remove('hit'));
  $('metroBtn').textContent = 'Start'; $('metroBtn').classList.remove('stop'); if (!mic.on) keepAwake(false);
}
$('metroBtn').addEventListener('click', () => metro.on ? metroStop() : metroStart());
$('bpmMinus').addEventListener('click', () => setBpm(S.bpm - 1));
$('bpmPlus').addEventListener('click', () => setBpm(S.bpm + 1));
$('bpmRange').addEventListener('input', e => setBpm(+e.target.value));
$('tapBtn').addEventListener('click', () => {
  const now = performance.now(), t = metro.taps.filter(x => now - x < 2500); t.push(now); metro.taps = t;
  if (t.length >= 2) { const avg = (t[t.length - 1] - t[0]) / (t.length - 1); setBpm(60000 / avg); }
});
seg('meterSeg', S.meter, v => { S.meter = +v; store.set('meter', S.meter); drawBeats(); });

/* ---------- mikrofon + detekcja wysokości (YIN) ---------- */
const mic = { on: false, stream: null, an: null, buf: null, hist: [], raf: 0, listeners: new Set() };
function yin(buf, sr) {
  let rms = 0; for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i];
  rms = Math.sqrt(rms / buf.length);
  if (rms < 0.012) return null;
  const W = Math.floor(buf.length / 2);
  const tauMin = Math.floor(sr / 1400), tauMax = Math.min(W - 1, Math.floor(sr / 65));
  const d = yin.d && yin.d.length === tauMax + 2 ? yin.d : (yin.d = new Float32Array(tauMax + 2));
  d[0] = 1; let run = 0;
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; s += x * x; }
    run += s; d[tau] = run ? s * tau / run : 1;
  }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (d[t] < 0.12) { while (t + 1 <= tauMax && d[t + 1] < d[t]) t++; tau = t; break; }
  }
  if (tau < 0) { // brak wyraźnego minimum: weź globalne, jeśli wystarczająco dobre
    let best = 1, bt = -1;
    for (let t = tauMin; t <= tauMax; t++) if (d[t] < best) { best = d[t]; bt = t; }
    if (best > 0.25) return null; tau = bt;
  }
  const a = d[tau - 1], b = d[tau], c = d[tau + 1];
  const den = a + c - 2 * b;
  const shift = den ? (a - c) / (2 * den) : 0;
  return { hz: sr / (tau + shift), clarity: 1 - b, rms };
}
async function micStart() {
  const c = audio();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('Ta przeglądarka nie daje dostępu do mikrofonu. Otwórz stronę w Safari lub Chrome przez https.', 6000); return false;
  }
  try {
    mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) {
    toast('Brak dostępu do mikrofonu. Zezwól na mikrofon w ustawieniach przeglądarki i spróbuj ponownie.', 6000); return false;
  }
  wireMic(c);
  mic.stream.getAudioTracks().forEach(t => t.addEventListener('ended', () => { if (mic.on) { micStop(); toast('Mikrofon został wyłączony przez system. Włącz go ponownie.', 5000); } }));
  mic.on = true; mic.recent = []; mic.zeroSince = 0; keepAwake(true);
  loop();
  document.querySelectorAll('[data-mic]').forEach(b => b.classList.add('stop'));
  $('micBtn').textContent = 'Wyłącz mikrofon'; $('micBtn').classList.add('stop');
  return true;
}
// Węzły trzymamy w obiekcie mic: niektóre przeglądarki (Safari) potrafią „posprzątać”
// nieprzypisane źródło mikrofonu i analiza dostaje wtedy samą ciszę.
function wireMic(c) {
  try { if (mic.src) mic.src.disconnect(); } catch {}
  mic.src = c.createMediaStreamSource(mic.stream);
  mic.hp = c.createBiquadFilter(); mic.hp.type = 'highpass'; mic.hp.frequency.value = 55;
  mic.an = c.createAnalyser(); mic.an.fftSize = 2048;
  mic.src.connect(mic.hp).connect(mic.an);
  // cichy odpływ do wyjścia – w Safari graf bez połączenia z wyjściem bywa wstrzymywany
  mic.sink = c.createGain(); mic.sink.gain.value = 0; mic.an.connect(mic.sink).connect(c.destination);
  mic.buf = new Float32Array(mic.an.fftSize);
}
function micStop() {
  mic.on = false; cancelAnimationFrame(mic.raf);
  if (mic.stream) mic.stream.getTracks().forEach(t => t.stop());
  mic.stream = null;
  $('micBtn').textContent = 'Włącz mikrofon'; $('micBtn').classList.remove('stop');
  if (!metro.on) keepAwake(false);
  showPitch.last = 0; showPitch(null); markSung(null);
}
function loop() {
  if (!mic.on) return;
  mic.raf = requestAnimationFrame(loop); // zawsze planuj następną klatkę, nawet gdy coś pójdzie nie tak
  try { analyse(); } catch (e) { console.error(e); }
}
let lastAnalysis = 0;
function analyse() {
  const now = performance.now();
  if (now - lastAnalysis < 30) return; // ok. 30 pomiarów na sekundę wystarcza i oszczędza baterię
  lastAnalysis = now;
  if (ctx.state !== 'running') ctx.resume(); // iOS potrafi wstrzymać dźwięk (np. po powiadomieniu)
  mic.an.getFloatTimeDomainData(mic.buf);
  // strażnik: jeśli przez 1,5 s przychodzą same zera, podłącz mikrofon na nowo
  let silent = true; for (let i = 0; i < mic.buf.length; i += 16) if (mic.buf[i] !== 0) { silent = false; break; }
  if (silent) { if (!mic.zeroSince) mic.zeroSince = now; else if (now - mic.zeroSince > 1500) { mic.zeroSince = 0; wireMic(ctx); } }
  else mic.zeroSince = 0;
  const r = yin(mic.buf, ctx.sampleRate);
  let midi = null;
  if (r && r.hz > 60 && r.hz < 1400) {
    const m = hzToMidi(r.hz);
    // odrzuć pojedyncze skoki oktawowe: mediana z ostatnich 5 odczytów
    mic.recent.push(m); if (mic.recent.length > 5) mic.recent.shift();
    const sorted = [...mic.recent].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    midi = Math.abs(m - med) > 1 ? med : m;
  } else mic.recent = [];
  mic.hist.push({ t: now, m: midi });
  while (mic.hist.length && now - mic.hist[0].t > 8000) mic.hist.shift();
  showPitch(midi);
  mic.listeners.forEach(f => { try { f(midi); } catch (e) { console.error(e); } });
  drawGraph();
}

/* ---------- monitor intonacji ---------- */
let smooth = null;
function paintZones() {
  const [g, y] = TOL[S.tol];
  const zg = document.querySelector('.z-g'), zy = document.querySelector('.z-y');
  zg.style.left = (50 - g) + '%'; zg.style.width = (2 * g) + '%';
  zy.style.left = (50 - y) + '%'; zy.style.width = (2 * y) + '%';
}
function colorFor(c) { const [g, y] = TOL[S.tol], a = Math.abs(c); return a <= g ? 'var(--g)' : a <= y ? 'var(--y)' : 'var(--r)'; }
function showPitch(midi) {
  if (midi == null) {
    if (smooth != null && performance.now() - (showPitch.last || 0) < 350) return; // krótka przerwa: trzymaj odczyt
    smooth = null;
    $('mNote').textContent = '–'; $('mAlt').textContent = ''; $('mHz').textContent = '— Hz';
    $('mCents').textContent = '0 ct'; $('mNeedle').style.left = '50%'; $('mNeedle').style.background = '#fff6';
    if (mic.on) $('mHint').textContent = 'Słucham… zaśpiewaj dźwięk.';
    markSung(null); return;
  }
  showPitch.last = performance.now();
  smooth = smooth == null || Math.abs(midi - smooth) > 0.7 ? midi : smooth * 0.7 + midi * 0.3;
  const n = Math.round(smooth), cents = Math.round((smooth - n) * 100);
  $('mNote').textContent = noteName(n); $('mAlt').textContent = altName(n);
  $('mHz').textContent = midiToHz(smooth).toFixed(1) + ' Hz';
  $('mCents').textContent = (cents > 0 ? '+' : '') + cents + ' ct';
  const col = colorFor(cents);
  $('mNeedle').style.left = (50 + cents) + '%'; $('mNeedle').style.background = col;
  const [g] = TOL[S.tol];
  $('mHint').textContent = Math.abs(cents) <= g ? 'Czysto. Trzymaj dźwięk.' : cents > 0 ? 'Trochę za wysoko, opuść minimalnie.' : 'Trochę za nisko, podnieś minimalnie.';
  markSung(n);
}
$('micBtn').addEventListener('click', () => mic.on ? micStop() : micStart());

/* wykres wysokości w czasie (piano roll z linią głosu) */
const cv = $('graph'); let g2 = null, view = { lo: 50, hi: 66 };
function sizeGraph() {
  const r = cv.getBoundingClientRect(); if (!r.width) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  g2 = cv.getContext('2d'); g2.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawGraph(true);
}
new ResizeObserver(sizeGraph).observe(cv);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { drawGraph.col = null; drawGraph(true); });
function drawGraph(force) {
  if (!g2 || $('v-monitor').hidden) return;
  const W = cv.clientWidth, H = cv.clientHeight, now = performance.now();
  // dopasuj zakres do ostatnich odczytów (płynnie)
  const vals = mic.hist.filter(p => p.m != null).map(p => p.m);
  if (vals.length) {
    const last = vals[vals.length - 1];
    const tail = vals.slice(-120); let lo = tail[0], hi = tail[0]; for (const v of tail) { if (v < lo) lo = v; if (v > hi) hi = v; }
    let tlo = Math.min(lo - 2, last - 6), thi = Math.max(hi + 2, last + 6);
    if (thi - tlo > 24) { tlo = last - 12; thi = last + 12; }
    view.lo += (tlo - view.lo) * 0.08; view.hi += (thi - view.hi) * 0.08;
  }
  const y = m => H - (m - view.lo) / (view.hi - view.lo) * H;
  if (!drawGraph.col || force) drawGraph.col = [getComputedStyle($('probeMute')).color, getComputedStyle($('probeLine')).color];
  const [ink, line] = drawGraph.col;
  g2.clearRect(0, 0, W, H);
  g2.font = '12px "Schibsted Grotesk", system-ui, sans-serif'; g2.textBaseline = 'middle';
  for (let m = Math.ceil(view.lo); m <= Math.floor(view.hi); m++) {
    const yy = y(m);
    g2.fillStyle = isBlack(m) ? 'rgba(127,127,127,.10)' : 'rgba(127,127,127,0)';
    const h = H / (view.hi - view.lo);
    g2.fillRect(44, yy - h / 2, W - 44, h);
    g2.strokeStyle = line; g2.lineWidth = m % 12 === 0 ? 1.5 : 0.5;
    g2.beginPath(); g2.moveTo(44, yy); g2.lineTo(W, yy); g2.stroke();
    if (!isBlack(m)) { g2.fillStyle = ink; g2.fillText(noteName(m), 8, yy); }
  }
  // linia głosu
  g2.lineWidth = 3; g2.lineCap = 'round'; g2.lineJoin = 'round';
  let prev = null;
  for (const p of mic.hist) {
    const x = 44 + (W - 52) * (1 - (now - p.t) / 8000);
    if (p.m == null) { prev = null; continue; }
    const yy = y(p.m);
    if (prev) {
      const c = Math.round((p.m - Math.round(p.m)) * 100);
      const [gT, yT] = TOL[S.tol], a = Math.abs(c);
      g2.strokeStyle = a <= gT ? '#4f6bff' : a <= yT ? '#8c9dff' : '#ff7a1a';
      g2.beginPath(); g2.moveTo(prev.x, prev.y); g2.lineTo(x, yy); g2.stroke();
    }
    prev = { x, y: yy };
  }
  if (!mic.on && !mic.hist.length) {
    g2.fillStyle = ink; g2.textAlign = 'center';
    g2.fillText('Tu pojawi się linia Twojego głosu', W / 2 + 22, H / 2); g2.textAlign = 'start';
  }
}

/* ---------- test skali głosu ---------- */
const RT = { step: 0, lo: null, hi: null, holdStart: 0, holdNote: null, cand: null };
const HOLD_MS = 1500;
// typowe skale głosów (MIDI), orientacyjne – do weryfikacji przez Monikę
const VOICES = [
  ['bas', 40, 64], ['baryton', 43, 67], ['tenor', 48, 72],
  ['alt', 53, 77], ['mezzosopran', 57, 81], ['sopran', 60, 84]
];
function voiceType(lo, hi) {
  let best = null, bd = 1e9;
  for (const [n, a, b] of VOICES) { const d = Math.abs(lo - a) + Math.abs(hi - b) * 0.8 + Math.abs((lo + hi) / 2 - (a + b) / 2) * 1.5; if (d < bd) { bd = d; best = n; } }
  return best;
}
function rangeListener(midi) {
  if (RT.step !== 1 && RT.step !== 2) return;
  $('rLive').textContent = midi == null ? '–' : noteName(Math.round(midi));
  const now = performance.now();
  if (midi == null) { RT.holdNote = null; $('rHold').style.width = '0'; return; }
  if (RT.holdNote == null || Math.abs(midi - RT.holdNote) > 0.6) { RT.holdNote = midi; RT.holdStart = now; }
  else RT.holdNote = RT.holdNote * 0.9 + midi * 0.1;
  const p = Math.min(1, (now - RT.holdStart) / HOLD_MS);
  $('rHold').style.width = (p * 100) + '%';
  if (p >= 1) {
    const n = Math.round(RT.holdNote);
    if (RT.step === 1 && (RT.cand == null || n < RT.cand)) RT.cand = n;
    if (RT.step === 2 && (RT.cand == null || n > RT.cand)) RT.cand = n;
    $('rBest').textContent = noteName(RT.cand);
    $('rNext').disabled = false;
  }
}
mic.listeners.add(rangeListener);
function rangeStep(s) {
  RT.step = s; RT.cand = null; RT.holdNote = null;
  ['rs1', 'rs2', 'rs3'].forEach((id, i) => { $(id).classList.toggle('cur', i + 1 === s); $(id).classList.toggle('done', i + 1 < s); });
  $('rBest').textContent = '–'; $('rHold').style.width = '0'; $('rNext').disabled = true;
  $('rTargetLbl').textContent = s === 1 ? 'Najniższy' : 'Najwyższy';
  $('rNext').hidden = s === 3;
}
$('rStart').addEventListener('click', async () => {
  if (!mic.on && !(await micStart())) return;
  $('rResult').hidden = true; rangeStep(1); $('rNext').hidden = false;
  $('rStart').hidden = true;
  toast('Zaśpiewaj najniższy wygodny dźwięk i trzymaj chwilę, aż pasek się zapełni.');
});
$('rNext').addEventListener('click', () => {
  if (RT.step === 1) { RT.lo = RT.cand; rangeStep(2); }
  else if (RT.step === 2) {
    RT.hi = RT.cand; rangeStep(3);
    if (RT.hi < RT.lo) [RT.lo, RT.hi] = [RT.hi, RT.lo];
    S.range = { lo: RT.lo, hi: RT.hi, date: new Date().toLocaleDateString('pl-PL') }; store.set('range', S.range);
    $('rStart').hidden = false; $('rStart').textContent = 'Zacznij test ponownie';
    renderRangeResult(); micStop();
  }
});
$('rAgain').addEventListener('click', () => $('rStart').click());
$('rPlayLo').addEventListener('click', () => S.range && pianoNote(S.range.lo));
$('rPlayHi').addEventListener('click', () => S.range && pianoNote(S.range.hi));
function renderRangeResult() {
  const r = S.range; if (!r) return;
  $('rResult').hidden = false;
  $('rRange').textContent = noteName(r.lo) + ' – ' + noteName(r.hi);
  const span = r.hi - r.lo;
  $('rSpan').textContent = span + ' półtonów' + (span >= 12 ? ` (${(span / 12).toFixed(1).replace('.', ',')} okt.)` : '');
  $('rType').textContent = voiceType(r.lo, r.hi);
  // mini klawiatura: od C2 do C6
  const lo = 36, hi = 84; let whites = 0, html = '';
  const total = [...Array(hi - lo + 1)].filter((_, i) => !isBlack(lo + i)).length;
  for (let m = lo; m <= hi; m++) {
    const inR = m >= r.lo && m <= r.hi ? ' in' : '';
    if (isBlack(m)) html += `<i class="blk${inR}" style="left:${(whites / total * 100 - 0.9)}%;width:1.8%"></i>`;
    else { html += `<i class="${inR.trim()}"></i>`; whites++; }
  }
  $('rKeys').innerHTML = html;
}

/* ---------- start ---------- */
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (mic.on) micStop(); if (fork.osc) stopFork(); } });
setA4(S.a4); setBpm(S.bpm); drawBeats(); buildPiano(); paintZones();
if (S.range) { renderRangeResult(); $('rStart').textContent = 'Zacznij test ponownie'; }
show(location.hash.slice(1) || 'monitor');
// odblokuj audio na iOS przy pierwszym dotknięciu
window.addEventListener('pointerdown', () => audio(), { once: true });
// dla testów automatycznych
window.__js = { yin, hzToMidi, noteName, S };
}
