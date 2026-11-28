// The free online services mini Lyra uses, for Lyra Local too (0.4.0). All optional: each needs a key typed into
// Settings on the phone (never in this code), works only with the internet, and falls back to the phone by itself.
//   Fish Audio: her natural cloud voice (the free s2.1-pro-free model), with her mouth following the sound
//   NVIDIA embeddings: smart memory. She keeps up to 400 things about them and recalls the ones that matter now.
// Loaded before app.js; nothing here runs until app.js calls it.
'use strict';

// ---------------- Fish Audio voice ----------------
const FISH_URL = 'https://api.fish.audio/v1/tts';
const FISH_MODEL = 's2.1-pro-free';
let fishChain = Promise.resolve(), fishGen = 0, fishDownUntil = 0, fishCtx = null, fishSrcNode = null, fishAnalyser = null;
const fishOn = () => !!(native && S.fish?.key && S.fish?.voice && navigator.onLine && Date.now() > fishDownUntil);

async function fishClip(text) {
  const r = await Http.request({ url: FISH_URL, method: 'POST', responseType: 'blob', connectTimeout: 10000, readTimeout: 45000,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.fish.key}`, model: S.fish.model || FISH_MODEL },
    data: { text, format: 'mp3', latency: 'balanced', reference_id: S.fish.voice } });
  if (r.status >= 400) throw new Error(`Fish ${r.status}${r.status === 401 || r.status === 402 || r.status === 403 ? ' (the key was not accepted, or the free use ran out)' : ''}`);
  return `data:audio/mpeg;base64,${r.data}`;
}
// her mouth follows how loud the voice is (a WebAudio analyser on the player)
function fishLevels() {
  const a = $('fish');
  if (!fishCtx) {
    try {
      fishCtx = new AudioContext();
      fishSrcNode = fishCtx.createMediaElementSource(a);
      fishAnalyser = fishCtx.createAnalyser(); fishAnalyser.fftSize = 512;
      fishSrcNode.connect(fishAnalyser); fishAnalyser.connect(fishCtx.destination);
    } catch (e) { console.warn('fish levels', e); return; }
  }
  fishCtx.resume().catch(() => {});
  const buf = new Uint8Array(fishAnalyser.fftSize);
  const step = () => {
    if (a.paused || a.ended) { faceLevel(0); mouthTo('rest'); return; }
    fishAnalyser.getByteTimeDomainData(buf);
    let sum = 0; for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
    const level = Math.min(1, Math.sqrt(sum / buf.length) * 3);
    faceLevel(level); mouthFromLevel(level);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function playFish(src, gen) {
  const a = $('fish');
  return new Promise((done) => {
    if (gen !== fishGen) { done(); return; }
    a.onended = a.onerror = () => done();
    a.src = src;
    a.play().then(fishLevels).catch(() => done());
    const check = setInterval(() => { if (gen !== fishGen) { clearInterval(check); a.pause(); done(); } else if (a.ended || a.error) clearInterval(check); }, 200);
  });
}
// one sentence: made now (so the next is ready while this one plays), spoken in order
function fishSpeak(id, text) {
  const gen = fishGen;
  const clip = fishClip(text); clip.catch(() => {});
  fishChain = fishChain.then(async () => {
    if (gen !== fishGen) { onSpoken(id); return; }
    try { setFace('speaking'); await playFish(await clip, gen); onSpoken(id); }
    catch (e) {
      console.warn('fish', e);
      S.fishError = `${new Date().toLocaleString()}: ${e.message || e}`; save();
      fishDownUntil = Date.now() + 10 * 60e3; // the phone's own voice for the next ten minutes
      Lyra.speak({ id, text }).catch(() => onSpoken(id));
    }
  });
}
function stopFish() { fishGen++; const a = $('fish'); if (a) { a.pause(); a.removeAttribute('src'); } fishChain = Promise.resolve(); }

// ---------------- NVIDIA smart memory (embeddings) ----------------
const NV_EMBED = 'nvidia/nemotron-3.5-embed-1b';
const vecCache = new Map();
async function embed(texts, kind) {
  const r = await Http.request({ url: `${NV}/embeddings`, method: 'POST', connectTimeout: 10000, readTimeout: 20000,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${S.nv.key}` },
    data: { model: NV_EMBED, input: texts, input_type: kind, encoding_format: 'float', truncate: 'END' } });
  if (r.status >= 400) throw new Error(`NVIDIA memory ${r.status}`);
  const d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  return [...(d.data || [])].sort((a, b) => (a.index || 0) - (b.index || 0)).map((x) => x.embedding);
}
// stored small: 1 byte a number, as text
function quant(v) {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  const b = new Uint8Array(v.length);
  for (let i = 0; i < v.length; i++) b[i] = Math.max(-127, Math.min(127, Math.round((v[i] / n) * 127))) & 0xff;
  let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  return btoa(s);
}
function vecOf(f) {
  if (!f.q) return null;
  let v = vecCache.get(f.q);
  if (!v) { const s = atob(f.q); v = new Float32Array(s.length); for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); v[i] = (c > 127 ? c - 256 : c) / 127; } vecCache.set(f.q, v); }
  return v;
}
const cosine = (a, b) => { let s = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return s / (Math.sqrt(x * y) || 1); };
// what she remembers that matters right now: the closest ten, plus the newest few
async function recallFacts(text) {
  if (S.facts.length <= 15) return null; // few enough to give her all of them
  try {
    const todo = S.facts.filter((f) => !f.q).slice(0, 50);
    if (todo.length) (await embed(todo.map((f) => f.t), 'passage')).forEach((v, i) => { todo[i].q = quant(v); });
    const [q] = await embed([text], 'query');
    const close = S.facts.filter((f) => f.q).map((f) => ({ f, s: cosine(q, vecOf(f)) })).filter((x) => x.s >= 0.25).sort((a, b) => b.s - a.s).slice(0, 10).map((x) => x.f);
    const recent = S.facts.slice(-5).filter((f) => !close.includes(f));
    save();
    return [...close, ...recent].map((f) => f.t);
  } catch (e) { console.warn('memory', e); return null; }
}
const factLimit = () => (S.nv?.key ? 400 : 80);

// ---------------- Settings ----------------
function renderFish() {
  if (!$('hFishKey')) return;
  S.fish ??= { key: '', voice: '', model: '' };
  $('hFishKey').value = S.fish.key; $('hFishVoice').value = S.fish.voice; $('hFishModel').value = S.fish.model;
  $('hFishState').textContent = !S.fish.key ? 'Not set: she uses the phone\'s voice.'
    : !S.fish.voice ? 'Add the voice ID too.'
      : S.fishError && Date.now() < fishDownUntil ? `Not working just now, so she uses the phone's voice. ${S.fishError}` : 'On: she speaks with this voice when there\'s internet.';
}
function wireFish() {
  if (!$('hFishSave')) return;
  $('hFishSave').onclick = async () => {
    S.fish = { key: $('hFishKey').value.trim(), voice: $('hFishVoice').value.trim(), model: $('hFishModel').value.trim() };
    S.fishError = ''; fishDownUntil = 0; save();
    if (!S.fish.key || !S.fish.voice) { renderFish(); return; }
    $('hFishState').textContent = 'Testing…';
    try { await fishClip('Hello.'); toast('Her Fish voice works'); await say(`Hello ${who()}. This is my new voice.`); }
    catch (e) { S.fishError = String(e.message || e); save(); toast(S.fishError); }
    renderFish();
  };
  $('hFishClear').onclick = () => { S.fish = { key: '', voice: '', model: '' }; S.fishError = ''; save(); renderFish(); };
}
