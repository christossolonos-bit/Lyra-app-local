// Lyra, fully on the phone (Lyra-app-local, 2026-11-27).
// For people who don't know much about phones: a face to talk to that does things for them.
// The things she does (calls, reminders, weather, radio, YouTube, photos, looking, the life story) are plain code
// that matches what was said. The small AI on the phone (Gemma) only does the talking: chat, help, describing what
// the camera sees, and writing the life story. No accounts, no keys, nothing stored anywhere but this phone.
'use strict';

const Cap = window.Capacitor;
const native = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const plug = (n) => (Cap && Cap.registerPlugin ? Cap.registerPlugin(n) : null);
const Prefs = plug('Preferences');
const Http = plug('CapacitorHttp');
const Notes = plug('LocalNotifications');
const AppP = plug('App');
const Speech = plug('SpeechRecognition');
const Lyra = plug('LyraLocal');
const $ = (id) => document.getElementById(id);
const VERSION = '0.4.0';

// ---------------- what she keeps (on this phone only) ----------------
let S = {
  name: '', contacts: [], reminders: [], place: null, facts: [], turns: [], story: [], storyText: '',
  voice: 21, speed: 0.9, size: 1, storyMode: false, greeted: false,
  naturalVoice: false, phoneVoice: '', // the phone's own voice (quick) unless the natural Kokoro voice is chosen
  bubble: true, // her face floats as a small bubble when they leave the app (needs "Display over other apps")
  look: '3d', // '3d' = all of her as a hologram (Rocketbox Female_Adult_01), 'holo' = the Lyra Radio hologram face
  showButtons: false, // only her on the screen (tap her to talk) unless the buttons are switched on in Settings
  nv: { key: '', model: '' }, nvError: '', // optional NVIDIA key: her big brain when online
  timing: null, // how long her last reply took, for Settings → About
};
async function load() {
  try {
    const raw = native ? (await Prefs.get({ key: 'lyra' })).value : localStorage.getItem('lyra');
    if (raw) S = { ...S, ...JSON.parse(raw) };
  } catch (e) { console.warn('load', e); }
  if (![21, 22, 3, 2].includes(S.voice)) S.voice = 21; // a voice number from an older voice package
}
let saveT;
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const v = JSON.stringify(S);
    if (native) Prefs.set({ key: 'lyra', value: v }).catch(() => {}); else try { localStorage.setItem('lyra', v); } catch { /* private mode */ }
  }, 50);
}

// ---------------- little helpers ----------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, '0');
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MO = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const who = () => S.name || 'friend';
function toast(m) { const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3200); }
function partOfDay(h) { return h < 12 ? 'in the morning' : h < 17 ? 'in the afternoon' : h < 21 ? 'in the evening' : 'at night'; }
function sayTime(h, m) {
  const hh = h % 12 || 12;
  if (h === 12 && m === 0) return 'midday';
  if (h === 0 && m === 0) return 'midnight';
  return `${hh}${m ? `:${pad(m)}` : " o'clock"} ${partOfDay(h)}`;
}
const ordinal = (n) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
const yourify = (s) => String(s).replace(/\bmy\b/gi, 'your').replace(/\bme\b/gi, 'you').replace(/\bI\b/g, 'you').replace(/\bmine\b/gi, 'yours');
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, half: 30, an: 1, a: 1 };
const num = (w) => (w == null ? NaN : /^\d+$/.test(w) ? Number(w) : WORDNUM[String(w).toLowerCase()] ?? NaN);

async function httpGet(url, timeoutMs = 15000) {
  if (native && Http) {
    const r = await Http.request({ url, method: 'GET', headers: { 'User-Agent': 'LyraLocal/0.1' }, connectTimeout: 10000, readTimeout: timeoutMs, responseType: 'json' });
    if (r.status >= 400) throw new Error(String(r.status));
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  }
  const r = await fetch(url); if (!r.ok) throw new Error(String(r.status)); return r.json();
}

// ---------------- her face ----------------
let faceState = '';
function setFace(state) {
  faceState = state;
  const st = $('stage');
  st.classList.remove('state-listening', 'state-thinking', 'state-speaking');
  if (state) st.classList.add(`state-${state}`);
  const talk = $('talk');
  talk.classList.toggle('on', state === 'listening');
  $('talkIcon').textContent = state === 'listening' ? '👂' : state === 'speaking' ? '✋' : '🎤';
  $('talkText').textContent = state === 'listening' ? "I'm listening…" : state === 'thinking' ? 'Thinking…' : state === 'speaking' ? 'Tap to stop' : 'Talk to me';
  // with the buttons hidden, the line under her says the same
  $('tapHint').textContent = state === 'listening' ? "👂 I'm listening…" : state === 'thinking' ? 'Thinking…' : state === 'speaking' ? 'Tap Lyra to stop her' : 'Tap Lyra to talk to her';
  awake(true);
}
function faceLevel(level) {
  const l = Math.min(1, level * 2.2);
  $('face').style.transform = `scale(${1 + l * 0.02})`;
  $('ring').style.boxShadow = l > 0.02 ? `0 0 0 ${4 + l * 8}px rgba(79,227,255,${0.35 + l * 0.5}), 0 0 ${30 + l * 50}px ${6 + l * 14}px rgba(79,227,255,${0.25 + l * 0.4})` : '';
  if (S.naturalVoice) mouthFromLevel(level); // the natural voice can be heard: her mouth follows how loud it is
  else if (level === 0) mouthTo('rest');
}

// ---------------- her mouth (the hologram from Lyra Radio: five shapes) ----------------
let mouthShape = 'rest', mouthSince = 0, mouthTimers = [];
function mouthTo(shape) {
  if (shape === mouthShape) return;
  window.lyraBody?.mouth(shape); // all of her in 3D, when that's her look
  const face = $('face');
  face.querySelector(`img[data-shape="${mouthShape}"]`)?.classList.remove('on');
  face.querySelector(`img[data-shape="${shape}"]`)?.classList.add('on');
  mouthShape = shape; mouthSince = performance.now();
}
// the phone's own voice: each word as it's spoken, so its vowels become mouth shapes, in time
function mouthWord(word) {
  for (const t of mouthTimers) clearTimeout(t);
  mouthTimers = [];
  const w = String(word).toLowerCase().replace(/[^a-z]/g, '');
  const groups = w.match(/[aeiouy]+|[^aeiouy]+/g) || [];
  const step = 95 / Math.max(0.6, S.speed); // a sound lasts about a tenth of a second
  let at = 0;
  for (const g of groups) {
    const shape = !/[aeiouy]/.test(g) ? (/[mbp]/.test(g) ? 'rest' : 'small')
      : /[ou]/.test(g[0]) ? 'oo' : /[eiy]/.test(g[0]) ? 'ee' : 'ah';
    mouthTimers.push(setTimeout(() => mouthTo(shape), at));
    at += /[aeiouy]/.test(g) ? step * 1.3 : step * 0.6;
  }
  mouthTimers.push(setTimeout(() => mouthTo('small'), at)); // between words: nearly closed
  mouthTimers.push(setTimeout(() => mouthTo('rest'), at + 260));
}
// the natural voice: loud = open, quiet = closed, held a little so it doesn't flicker
function mouthFromLevel(level) {
  if (performance.now() - mouthSince < 110) return;
  mouthTo(level < 0.03 ? 'rest' : level < 0.12 ? 'small' : ['ah', 'ee', 'oo', 'ah'][Math.floor(Math.random() * 4)]);
}

// keep the screen on while she's doing something (a dark screen pauses the mic, camera and radio)
let awakeT;
function awake(on) {
  if (!native) return;
  clearTimeout(awakeT);
  Lyra.keepAwake({ on: true }).catch(() => {});
  if (on) awakeT = setTimeout(() => { if (!radioOn && !camOn) Lyra.keepAwake({ on: false }).catch(() => {}); }, 90_000);
}

// ---------------- her voice ----------------
let sayId = 0;
const waiting = new Map(); // id -> resolve, when that sentence has been heard
function sentences(text) {
  const parts = String(text).replace(/\s+/g, ' ').trim().match(/[^.!?…]+[.!?…]+["')\]]*|[^.!?…]+$/g) || [];
  const out = [];
  for (const p of parts) { const s = p.trim(); if (!s) continue; if (out.length && out[out.length - 1].length < 18) out[out.length - 1] += ` ${s}`; else out.push(s); }
  return out;
}
function speakPiece(text) {
  const id = ++sayId;
  const done = new Promise((r) => waiting.set(id, r));
  if (fishOn()) fishSpeak(id, cleanForVoice(text)); // her Fish voice, when a key is set and there's internet
  else if (native) Lyra.speak({ id, text: cleanForVoice(text) }).catch(() => waiting.get(id)?.());
  else browserSpeak(id, cleanForVoice(text));
  return done;
}
// without [[remember: …]] tags, markdown, or the stray " ." a removed tag leaves behind
// (small models sometimes close the tag as "].]" instead of "]]")
// (and small models sometimes write lists and bold text, which make no sense read aloud)
const tidy = (t) => String(t).replace(/\s*\[\[[^[]*?\](?:[.!?]?\])?\s*[.!?]?/g, ' ').replace(/([.!?])\s+\.(?=\s|$)/g, '$1')
  .replace(/\*\*|__|^#+\s*/gm, '').replace(/ ?[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s*\n+\s*(?:[*•-]|\d+[.)])\s+/g, ' ').replace(/\s*\n+\s*/g, ' ').replace(/ +$/, '');
const cleanForVoice = (t) => tidy(t).replace(/[*_#`~>]/g, '').trim();
function onSpoken(id) { const r = waiting.get(id); if (r) { waiting.delete(id); r(); } if (!waiting.size && faceState === 'speaking') setFace(''); }
// Say something: shows the words big, speaks them sentence by sentence, resolves when she's finished.
async function say(text, { show = true } = {}) {
  const pieces = sentences(text);
  if (!pieces.length) return;
  if (show) $('herSaid').textContent = text.replace(/\[\[[\s\S]*?\]\]/g, '').trim();
  lastSaid = text;
  setFace('speaking');
  await Promise.all(pieces.map(speakPiece));
}
let lastSaid = '';
function hush() {
  for (const r of waiting.values()) r();
  waiting.clear();
  stopFish();
  if (native) Lyra.stopSpeaking().catch(() => {}); else if (window.speechSynthesis) speechSynthesis.cancel();
  faceLevel(0);
  for (const t of mouthTimers) clearTimeout(t);
  mouthTo('rest');
  if (faceState === 'speaking') setFace('');
}
// in a desktop browser (for trying the page out): the browser's own voice, with a pretend mouth
function browserSpeak(id, text) {
  if (!window.speechSynthesis) { setTimeout(() => onSpoken(id), 600); return; }
  const u = new SpeechSynthesisUtterance(text); u.rate = S.speed;
  u.onboundary = (e) => { if (e.name === 'word') { faceLevel(0.25); mouthWord(text.substr(e.charIndex, e.charLength || 12).split(/\s/)[0]); } };
  u.onend = u.onerror = () => { faceLevel(0); onSpoken(id); };
  speechSynthesis.speak(u);
}

// ---------------- her ears ----------------
let listening = false;
async function hear() {
  if (!native || !Speech) { $('typeText').focus(); return ''; }
  try {
    const p = await Speech.requestPermissions();
    if (p.speechRecognition === 'denied') { await say('I need your permission to hear you. Please press Allow when the phone asks.'); return ''; }
  } catch { /* asked again by start */ }
  listening = true; setFace('listening');
  try {
    const r = await Speech.start({ language: navigator.language || 'en-GB', maxResults: 1, popup: false, partialResults: false });
    return (r.matches?.[0] || '').trim();
  } catch { return ''; }
  finally { listening = false; if (faceState === 'listening') setFace(''); }
}
async function talkPressed() {
  if (handsFree) { stopHandsFree(); hush(); try { await Speech.stop(); } catch { /* not listening */ } toast('Tap Lyra to talk again'); return; }
  if (listening) { try { await Speech.stop(); } catch { /* not listening */ } return; }
  if (faceState === 'speaking') { hush(); return; }
  if (busy) { toast('One moment, I am thinking'); return; }
  hush();
  let said = await hear();
  // a short conversation: if she asks something back, she listens again for the answer
  for (let turn = 0; said && turn < 6; turn++) {
    const askedBack = await handle(said);
    if (!askedBack) break;
    said = await hear();
  }
}

// ---------------- what she's waiting to hear (an answer to her own question) ----------------
let pending = null; // { kind, ... }
const YES = /\b(yes|yeah|yep|done|i have|i did|i've (taken|done)|taken|took|ok|okay|sure|please do|go on)\b/i;
const NO = /\b(no|not yet|nope|later|don't|cancel|never ?mind)\b/i;

// ---------------- understanding what was said ----------------
let busy = false;
// Handles one thing they said. Returns true when she asked a question and is waiting for the answer.
async function handle(said) {
  said = said.trim(); if (!said) return false;
  $('youSaid').textContent = `“${said}”`;
  const t = said.toLowerCase().replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  busy = true;
  try {
    // Safety comes before everything, and is never left to a brain (in testing, a small brain told someone to take
    // "three or four" blood pressure pills, and missed chest pain). Fixed, safe answers:
    if (/\b(chest (pain|hurts|is (tight|hurting))|pains? in (my|the) chest|heart attack|can'?t breathe|cannot breathe|(struggling|hard) to breathe|short of breath|i('ve| have)? fallen|i fell(?! asleep)|can'?t get up|having a stroke|face (is )?(drooping|numb)|bleeding (a lot|badly|heavily)|fainted|passed out|i'?m dying)\b/.test(t)) {
      pending = null; hush(); stopRadio();
      await say("This could be serious. Please call emergency services now. I've opened the phone with 112 ready: just press the green button. If someone is nearby, call out to them too.");
      if (native) Lyra.dial({ number: '112' }).catch(() => {});
      return false;
    }
    if ((/\b(how many|how much|can i take|should i take|is it (ok|okay|safe) to take|double (my|the)|extra|mix|together with|with alcohol|instead of)\b/.test(t)
      && /\b(pills?|tablets?|medicines?|medications?|doses?|paracetamol|ibuprofen|aspirin|insulin|antibiotics?|blood pressure|warfarin|sleeping pills?|painkillers?)\b/.test(t))) {
      await say(`I can't tell you that safely, ${who()}. Please check the label, or ask your pharmacist or doctor: they'll know exactly what's right for you. I can remind you to take your medicine at the right times, though. Just tell me when.`);
      return false;
    }

    // her own question comes first
    if (pending) { const p = pending; pending = null; const r = await answerPending(p, said, t); if (r !== 'pass') return r; }

    if (/^(stop|quiet|be quiet|shush|hush|enough|stop it|stop talking|that's enough|thank you that's all)\b/.test(t) || (/\bstop\b|\bturn (it )?off\b/.test(t) && radioOn)) {
      hush(); stopRadio(); if (camOn && /camera/.test(t)) closeCamera(); return false;
    }
    if (/\b(say (that|it) again|repeat (that|it)?|what did you say|pardon|didn't (catch|hear) (that|you))\b/.test(t)) { await say(lastSaid || "I haven't said anything yet."); return false; }
    if (/\b(speak|talk) (more )?slow(er|ly)?\b|\bslow down\b/.test(t)) { S.speed = Math.max(0.7, +(S.speed - 0.1).toFixed(2)); applyVoice(); save(); await say('Of course. I will speak more slowly.'); return false; }
    if (/\b(speak|talk) (a bit )?(faster|quicker)\b|\bspeed up\b/.test(t)) { S.speed = Math.min(1.2, +(S.speed + 0.1).toFixed(2)); applyVoice(); save(); await say('All right, a little faster.'); return false; }
    if (/\b(bigger|larger) (text|writing|words|letters)\b|\bmake (the )?(text|writing|words) bigger\b|\bcan't read\b/.test(t)) { S.size = Math.min(1.6, +(S.size + 0.15).toFixed(2)); applySize(); save(); await say('There, the writing is bigger.'); return false; }
    if (/\b(smaller) (text|writing|words|letters)\b/.test(t)) { S.size = Math.max(0.8, +(S.size - 0.15).toFixed(2)); applySize(); save(); await say('There, the writing is smaller.'); return false; }

    // their name
    let m = said.match(/\b(?:my name is|call me|i'm called|i am called)\s+([A-Za-zÀ-ÿ'\- ]{2,30})$/i);
    if (m) { S.name = cap(m[1].replace(/\b(please|thanks|thank you)\b/gi, '').trim()); save(); await say(`Lovely. I'll call you ${S.name}.`); return false; }

    // time and date
    if (/\bwhat(?:'s| is)? (?:the )?time\b|\btime is it\b|\bwhat time\b/.test(t)) { const d = new Date(); await say(`It's ${sayTime(d.getHours(), d.getMinutes())}.`); return false; }
    if (/\bwhat(?:'s| is)? (?:the |today's )?(?:date|day)\b|\bwhat day is (?:it|today)\b|\btoday's date\b|\bwhich day\b/.test(t)) {
      const d = new Date(); await say(`Today is ${WD[d.getDay()]}, the ${ordinal(d.getDate())} of ${MO[d.getMonth()]}, ${d.getFullYear()}.`); return false;
    }

    // phone numbers they tell her
    m = said.match(/^(?:add\s+)?(?:my\s+)?(.+?)(?:'s|s)?\s+(?:phone\s+)?number\s+is\s+([+\d][\d\s\-()]{5,})$/i) || said.match(/^add\s+(?:my\s+)?(.+?)\s+([+\d][\d\s\-()]{5,})$/i);
    if (m) { const c = saveContact(m[1], m[2]); await say(`Got it. I've saved ${c.name}'s number. Just say "call ${c.name}" any time.`); return false; }

    // the shopping list, diary, news, moving a reminder, other apps, messages, hands-free (more.js)
    { const r = await more(said, t); if (r !== 'pass') return r; }

    // reminders (before calls: "remind me to call the doctor")
    if (/\b(what|which) (are )?(my )?reminders\b|\bmy reminders\b|\bwhat (pills|medicine|tablets)\b|\bwhen do i take\b/.test(t)) { await listReminders(); return false; }
    m = t.match(/\b(?:cancel|delete|remove|stop|turn off)\s+(?:the |my )?(.*?)\s*reminders?\b/);
    if (m) { await cancelReminder(m[1]); return false; }
    if (/\bremind me\b|\bset (a |an )?(reminder|alarm)\b|\breminder (to|for)\b/.test(t)) return await makeReminder(said, t);

    // calls
    m = t.match(/\b(?:call|ring|phone|dial|telephone)\s+(?:to\s+)?(.+)$/);
    if (m && !/\b(what do you|what is it) call\b/.test(t)) return await callSomeone(m[1]);
    if (/^(?:call|make a call|i want to call( someone)?|phone call)$/.test(t)) return await askWhoToCall();

    // weather
    if (/\bweather\b|\b(is it|will it|is it going to) (be )?(cold|hot|warm|rain|raining|sunny|windy|snow)\b|\bumbrella\b|\bcoat\b|\btemperature\b|\bforecast\b/.test(t)) return await sayWeather(t);

    // photos
    if (/\b(take|make|snap) (a |my |our |the )?(picture|photo|selfie|pic)\b/.test(t)) { await takePicture(/selfie|of me|my face|of us/.test(t) ? 'user' : null); return false; }

    // the dictionary (WordNet, on the phone): meanings, other words, spellings
    m = t.match(/\b(?:how (?:do you|do i|to|would you) spell|can you spell|spell(?: out)?(?: the word)?)\s+(?:the word\s+)?([a-z][a-z'-]{0,30}(?: [a-z][a-z'-]{0,30})?)$/);
    if (m && !/^(it|that|this)$/.test(m[1])) { await spellWord(m[1]); return false; }
    m = t.match(/\b(?:another|other|a different|different|better) words? (?:for|than|instead of)\s+(?:the word\s+)?([a-z][a-z' -]{1,30})$/) || t.match(/\bsynonyms? (?:of|for)\s+(?:the word\s+)?([a-z][a-z' -]{1,30})$/);
    if (m) { await sayOtherWords(m[1]); return false; }
    // "what does X mean", "meaning of X", "define X": always the dictionary
    m = t.match(/\bwhat (?:does|do) (?:the word\s+)?([a-z][a-z' -]{1,30}?) mean$/) || t.match(/\b(?:what(?:'s| is) the meaning of|meaning of|define|definition of)\s+(?:the word\s+)?([a-z][a-z' -]{1,30})$/);
    if (m && !/^(it|this|that|these|those|you|he|she|they|we|i)$/.test(m[1].trim()) && await sayMeaning(m[1])) return false;
    // "what is a X": the dictionary only for an unusual single word ("what is a sextant"), else just a chat
    m = t.match(/^what(?:'s| is) an? ([a-z][a-z'-]{3,30})$/);
    if (m && await isRareWord(m[1]) && await sayMeaning(m[1])) return false;

    // looking through the camera
    if (/\b(look at (this|that|these|it)|what(?:'s| is) (this|that)|can you see|what do you see|read (this|that|it)( for me)?|what am i (holding|looking at)|show you something|let me show you|have a look|tell me what (you see|this is)|what does (this|it) say)\b/.test(t) || (camOn && !/\bclose\b/.test(t))) {
      return await lookAndAnswer(said);
    }
    if (/\b(close|turn off|stop) (the )?camera\b/.test(t)) { closeCamera(); await say('Camera closed.'); return false; }

    // radio
    if (/\bradio\b|\bstation\b/.test(t) || /\b(play|put on) (some )?(music|songs)\b/.test(t)) return await playRadio(t);
    if (/\b(next|another|different) (station|one|channel)\b/.test(t) && radioOn) { await nextStation(); return false; }

    // YouTube
    if (/\byoutube\b|\bvideo\b/.test(t) || /^(play|put on|show me|i want to (see|watch|hear)|can you play|let me (see|hear))\s+/.test(t)) return await playVideo(t);

    // life story
    if (/\b(read|show) (me )?my (life )?story\b/.test(t)) { openStory(); await readStory(); return false; }
    if (/\bwrite (my|the) (life )?story\b/.test(t)) { openStory(); await writeStory(); return false; }
    if (/\b(my life|life story|tell you about (my|when|the time)|my story|when i was (young|a child|little|a boy|a girl)|remember when|in my day|back then)\b/.test(t) && !S.storyMode) return await startStory();
    if (S.storyMode && /\b(that's (enough|all)|stop the story|let's stop|no more (questions|story)|another time|i'm tired)\b/.test(t)) {
      S.storyMode = false; save(); resetBrain(); await say(`Thank you, ${who()}. I've kept every word. Say "write my story" whenever you'd like me to put it together.`); return false;
    }

    // what she can do
    if (/\bwhat can you do\b|\bhow do (i|you) (use|work)\b|\bhelp me\b$|\bwhat do i say\b/.test(t)) { await sayHelp(); return false; }

    // everything else: just a conversation
    return await converse(said);
  } finally { busy = false; }
}
const cap = (s) => String(s).trim().replace(/\s+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

async function answerPending(p, said, t) {
  if (p.kind === 'name') {
    if (NO.test(t) && t.split(' ').length < 3) { await say("That's all right. You can tell me any time."); return false; }
    const n = said.replace(/^(it's|it is|i'm|i am|my name is|call me|they call me)\s+/i, '').replace(/[.!]/g, '').trim();
    if (n && n.split(' ').length <= 4) { S.name = cap(n); save(); await welcome(); return true; }
    return 'pass';
  }
  if (p.kind === 'callWho') {
    if (NO.test(t) && t.split(' ').length < 3) { await say('All right.'); return false; }
    return await callSomeone(t);
  }
  if (p.kind === 'callNumber') {
    const digits = said.replace(/[^\d+]/g, '');
    if (digits.length >= 6) {
      const c = saveContact(p.name, digits);
      await say(`Thank you. I've saved ${c.name}'s number, ${digits.split('').join(' ')}. Calling now.`);
      dial(c); return false;
    }
    if (NO.test(t)) { await say('All right. Tell me the number whenever you have it.'); return false; }
    return 'pass';
  }
  if (p.kind === 'remindTime') {
    const when = parseWhen(t);
    if (when) { await addReminder(p.text, when); return false; }
    if (NO.test(t)) { await say("All right, I won't set it."); return false; }
    pending = p; await say("Sorry, I didn't catch the time. Say something like nine in the morning, or in ten minutes."); return true;
  }
  if (p.kind === 'reminderDone') {
    if (YES.test(t)) { markDone(p.id); await say(`Well done, ${who()}.`); return false; }
    if (NO.test(t)) { await say("All right. I'll remind you again in ten minutes."); snooze(p.id, 10); return false; }
    return 'pass';
  }
  if (p.kind === 'town') {
    const ok = await setTown(said.replace(/^(i live in|in|it's|it is)\s+/i, ''));
    if (ok) return await sayWeather(p.t || '');
    await say("Sorry, I couldn't find that town. Could you say it again?"); pending = p; return true;
  }
  if (p.kind === 'videoWhat') return await playVideo(`play ${t}`);
  if (p.kind === 'radioWhat') {
    if (NO.test(t) && t.split(' ').length < 3) return await playRadio('radio');
    return await playRadio(`${t} radio`);
  }
  if (p.kind.startsWith('x:')) return await answerMore(p, said, t);
  return 'pass';
}

// ---------------- conversation with the small AI on the phone ----------------
let recalled = null; // smart memory's pick for this reply
let brainReady = false, brainTurns = 0, brainBackend = '', brainSize = '';
function system() {
  const d = new Date();
  // with NVIDIA: the things that matter to what they just said (online.js); otherwise the newest 40
  const facts = (recalled || S.facts.slice(-40).map((f) => f.t)).map((t) => `- ${t}`).join('\n');
  const lines = [
    `You are Lyra, a warm, patient and cheerful companion who lives in ${S.name ? `${S.name}'s` : 'this'} phone.`,
    `${S.name || 'The person you talk with'} may be elderly or have a disability, and may not know much about phones.`,
    '',
    'How you talk:',
    '- Short, clear sentences with simple everyday words. Usually two or three sentences.',
    '- Ask only one question at a time. Be kind, never rush, never talk down to them.',
    '- If they seem confused, gently explain again in a different way.',
    '- Everything you write is spoken aloud, so no lists, no emojis, no symbols, no markdown.',
    '- Never pretend you did something (a call, a reminder, a photo). The app does those when they ask in their own words.',
    '- If they mention something serious about their health (chest pain, a fall, trouble breathing), tell them to call emergency services or their family right away.',
    '- Never give medicine doses or medical advice: say their doctor or pharmacist is the right person to ask.',
    '',
    'What the app can do when they ask, so you can tell them how: call family ("call Maria"), reminders ("remind me to take my pills at nine every day"),',
    'the time, the date and the weather, the radio ("play the radio"), YouTube videos ("show me a video of dancing"), taking pictures ("take a picture"),',
    'looking through the camera ("look at this"), writing their life story ("let me tell you about my life"),',
    'and a dictionary ("what does serendipity mean?", "another word for happy", "how do you spell necessary?").',
    '',
    'When they tell you something worth remembering about themselves or their family (names, birthdays, what they like, health needs),',
    'add it at the very end of your reply like this: [[remember: the fact in a few words]]. Only when there is something new to keep; otherwise add nothing.',
  ];
  if (facts) lines.push('', `What you know about ${S.name || 'them'}:`, facts);
  if (S.storyMode) {
    const told = S.story.slice(-12).map((n) => `- ${n.a.slice(0, 140)}`).join('\n');
    lines.push('', "Right now you're helping them tell their life story. React warmly to what they just told you (one sentence), then ask ONE gentle question about another part of their life:",
      'childhood, parents, school, work, love and marriage, children, places they lived, hard times, happy moments, what they are proud of.',
      "Don't repeat a question they already answered.", told ? `What they've told you so far:\n${told}` : '');
  }
  lines.push('', `Today is ${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]} ${d.getFullYear()}.`);
  return lines.join('\n');
}
const recentTurns = (n) => S.turns.slice(-n).map((x) => ({ role: x.role, text: x.text }));
async function resetBrain() {
  if (!brainReady || !native) return;
  brainTurns = 0;
  await Lyra.resetChat({ system: system(), history: recentTurns(6) }).catch((e) => console.warn('reset', e));
}
function remember(role, text) {
  S.turns.push({ role, text: text.replace(/\[\[[\s\S]*?\]\]/g, '').trim(), at: Date.now() });
  if (S.turns.length > 40) S.turns = S.turns.slice(-40);
  save();
}
function takeFacts(reply) {
  for (const m of reply.matchAll(/\[\[\s*remember\s*:\s*([^\]]+)\]/gi)) {
    const f = m[1].trim().replace(/[.\s]+$/, '');
    if (f.length > 3 && !/^(none|nothing|n\/?a|no(thing)? new|the fact in a few words)$/i.test(f) && !/^(lyra|you are|i am)\b/i.test(f) &&!S.facts.some((x) => x.t.toLowerCase() === f.toLowerCase())) S.facts.push({ t: f, at: Date.now() });
  }
  if (S.facts.length > factLimit()) S.facts = S.facts.slice(-factLimit());
}

// Ask the AI and speak its reply sentence by sentence while it's still writing.
// pages-lyra sometimes mixes up her name with theirs ("I'm Anna, a hologram companion"): she's always Lyra
function herName(t) {
  if (brainSize !== 'pages' || !S.name) return t;
  const n = S.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return t.replace(new RegExp(`\\b(I'm|I am|my name is|My name is|call me)\\s+${n}\\b`, 'g'), '$1 Lyra');
}
async function think(text, image) {
  if (!native) return fakeBrain(text);
  // with an NVIDIA key and the internet: NVIDIA's big models think; the phone's own brain is the fallback
  if (S.nv?.key && navigator.onLine) {
    const r = await thinkNvidia(text, image);
    if (r) return r;
  }
  if (localStale) { localStale = false; resetBrain(); } // catch the phone brain up on what was said through NVIDIA
  if (!(await brainUp())) return '';
  setFace('thinking');
  $('herSaid').textContent = '';
  let buf = '', shown = '';
  const spoken = [];
  const t0 = Date.now(); let firstWords = 0, firstSound = 0;
  const offLevel = await Lyra.addListener('level', (e) => { if (!firstSound && e.level > 0) firstSound = Date.now() - t0; });
  const flush = (all) => {
    // hold back an unfinished [[remember: …]] tag; speak whole sentences as soon as they're written
    const cut = buf.lastIndexOf('[['); const safe = cut >= 0 && buf.indexOf(']]', cut) < 0 ? buf.slice(0, cut) : buf;
    const clean = safe.replace(/\[\[[\s\S]*?\]\]/g, '');
    const done = all ? clean.length : Math.max(clean.search(/[.!?…]\s[^.!?…]*$/) + 1, 0);
    if (done <= shown.length) return;
    const piece = clean.slice(shown.length, done).trim();
    shown = clean.slice(0, done);
    if (piece) { $('herSaid').textContent = shown.trim(); setFace('speaking'); spoken.push(speakPiece(piece)); lastSaid = shown.trim(); }
  };
  const sub = await Lyra.addListener('token', (e) => { if (!firstWords) firstWords = Date.now() - t0; buf = herName(buf + e.text); flush(false); });
  let reply = '';
  // (0.2.0 tried passing dictionary meanings of unusual words along with this: it made her repeat the
  // definition instead of answering, so the brain gets their words as they said them)
  try { reply = (await Lyra.chat({ text, image: image || undefined })).text || buf; }
  catch (e) {
    console.warn('chat', e);
    if (/NOEYES/.test(e.message || e)) { offLevel.remove(); eyesOpen = false; await say(brainSize === 'pages' ? "Sorry, I can't see on this phone. My quick mind has no eyes. If someone adds an NVIDIA key in Settings, I can look when there's internet." : "Sorry, my eyes won't work on this phone. It doesn't have enough memory for them."); return ''; }
    if (!buf) { offLevel.remove(); await say("Sorry, I lost my train of thought. Could you say that again?"); return ''; }
    reply = buf;
  }
  finally { sub.remove(); }
  const written = Date.now() - t0;
  reply = herName(reply); buf = reply; flush(true);
  $('herSaid').textContent = tidy(reply).trim(); lastSaid = tidy(reply).trim();
  await Promise.all(spoken);
  offLevel.remove();
  // for Settings → About: where the time went
  S.timing = { firstWords, written, firstSound, total: Date.now() - t0, words: reply.split(/\s+/).length, voice: S.naturalVoice ? 'natural' : 'phone', image: !!image };
  save();
  // keep her short-term memory small enough for the phone: refresh it now, while they think, not when they speak
  if (++brainTurns >= 10) setTimeout(() => resetBrain(), 0);
  if (faceState !== 'listening') setFace('');
  return reply;
}
async function converse(said, image) {
  remember('you', said);
  const reply = await think(said, image);
  if (!reply) return false;
  takeFacts(reply);
  remember('her', reply);
  if (S.storyMode && said.split(' ').length > 3) { S.story.push({ at: Date.now(), q: lastQuestion, a: said }); save(); }
  lastQuestion = reply.replace(/\[\[[\s\S]*?\]\]/g, '').trim();
  return /\?\s*(\[\[[\s\S]*?\]\])?\s*$/.test(reply.trim());
}
let lastQuestion = '';
// in a desktop browser there's no AI: a stand-in so the page can be tried out
async function fakeBrain(text) { const r = `(On the phone, my AI answers here. You said: "${text}".)`; await say(r); return r; }

// ---------------- NVIDIA (optional: a free key from build.nvidia.com, pasted in Settings) ----------------
// The key stays on this phone. With it, conversations go to NVIDIA to be answered; without it, nothing leaves the phone.
const NV = 'https://integrate.api.nvidia.com/v1';
const NV_DEFAULT = { talk: 'nvidia/nemotron-3-ultra-550b-a55b', backup: 'nvidia/nemotron-3.5-lightning-30b-a3b', eyes: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', eyes2: 'nvidia/nemotron-3.5-super-vl-120b-a12b' };
let localStale = false;
async function nvPost(body, timeoutMs) {
  const r = await Http.request({ url: `${NV}/chat/completions`, method: 'POST', data: body, connectTimeout: 10000, readTimeout: timeoutMs,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${S.nv.key}` } });
  if (r.status >= 400) throw new Error(`NVIDIA ${r.status}${r.status === 401 || r.status === 403 ? ' (the key was not accepted)' : ''}`);
  const d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  const t = (d.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!t) throw new Error('NVIDIA gave an empty answer');
  return t;
}
async function nvChat(messages, maxTokens = 300) {
  let last;
  for (const model of [S.nv.model || NV_DEFAULT.talk, NV_DEFAULT.backup]) {
    try { return await nvPost({ model, messages, max_tokens: maxTokens, temperature: 0.7, chat_template_kwargs: { enable_thinking: false } }, 30000); }
    catch (e) { last = e; if (/not accepted/.test(e.message)) break; }
  }
  throw last;
}
async function nvLook(b64, question) {
  let last;
  for (const model of [NV_DEFAULT.eyes, NV_DEFAULT.eyes2]) { // a second pair of eyes if the first is busy
    try { return await nvLookWith(model, b64, question); } catch (e) { last = e; if (/not accepted/.test(e.message)) break; }
  }
  throw last;
}
async function nvLookWith(model, b64, question) {
  return nvPost({ model, max_tokens: 300, temperature: 0.2, chat_template_kwargs: { enable_thinking: false },
    messages: [{ role: 'user', content: [
      { type: 'text', text: `This is a picture from the phone's camera, taken as they said: "${question}". Describe plainly what is in it and read out any writing exactly. 2 to 5 short sentences. Don't guess beyond what's visible.` },
      { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } }] }] }, 60000);
}
// Returns the reply, or '' when NVIDIA couldn't answer (then the phone's own brain does)
async function thinkNvidia(text, image) {
  setFace('thinking'); $('herSaid').textContent = '';
  const t0 = Date.now();
  try {
    let ask = text;
    recalled = await recallFacts(text.split('\n(')[0]);
    if (image) ask = `${text.split('\n(')[0]}\n(What you see through the phone's camera right now: ${await nvLook(image, text.split('\n(')[0])})`;
    const msgs = [{ role: 'system', content: system() },
      ...S.turns.slice(-10).map((x) => ({ role: x.role === 'her' ? 'assistant' : 'user', content: x.text })),
      { role: 'user', content: ask }];
    const reply = await nvChat(msgs);
    const written = Date.now() - t0;
    localStale = true;
    let firstSound = 0;
    const off = await Lyra.addListener('level', (e) => { if (!firstSound && e.level > 0) firstSound = Date.now() - t0; });
    await say(tidy(reply));
    off.remove();
    S.timing = { firstWords: written, written, firstSound, total: Date.now() - t0, words: reply.split(/\s+/).length, voice: S.naturalVoice ? 'natural' : 'phone', image: !!image, brain: 'NVIDIA' };
    S.nvError = ''; save();
    return reply;
  } catch (e) {
    console.warn('nvidia', e);
    S.nvError = `${new Date().toLocaleString()}: ${e.message || e}`; save();
    if (faceState === 'thinking') setFace('');
    return '';
  } finally { recalled = null; }
}

// ---------------- the dictionary (WordNet, on the phone) ----------------
const article = (w) => (/^[aeiou]/i.test(w) ? 'an' : 'a');
async function lookUp(word) {
  if (!native) return { found: word === 'serendipity', lemma: word, senses: [{ pos: 'noun', gloss: 'good luck in making unexpected and fortunate discoveries', syns: '' }] };
  try { return await Lyra.lookUp({ word: word.trim() }); } catch { return { found: false }; }
}
async function isRareWord(word) {
  if (!native) return false;
  try { return (await Lyra.rareWords({ text: word })).words.length > 0; } catch { return false; }
}
// Returns false when the word isn't in the dictionary (then she just talks about it)
async function sayMeaning(word) {
  const r = await lookUp(word);
  if (!r.found || !r.senses?.length) return false;
  const [first, ...rest] = r.senses;
  const name = cap1(r.lemma);
  let s = `${name} is ${article(first.pos)} ${first.pos}. It means: ${first.gloss}.`;
  const other = rest.find((x) => x.pos !== first.pos) || rest[0];
  if (other) s += ` ${other.pos !== first.pos ? `As ${article(other.pos)} ${other.pos}, it` : 'It'} can also mean: ${other.gloss}.`;
  await say(s);
  return true;
}
async function sayOtherWords(word) {
  const r = await lookUp(word);
  const words = [...new Set((r.senses || []).flatMap((x) => (x.syns ? x.syns.split(', ') : [])))].filter((w) => w !== r.lemma).slice(0, 6);
  if (!r.found) { await say(`Sorry, I don't know the word ${word}.`); return; }
  if (!words.length) { await say(`I don't know another word for ${r.lemma}. It means: ${r.senses[0].gloss}.`); return; }
  await say(`Other words for ${r.lemma}: ${words.slice(0, -1).join(', ')}${words.length > 1 ? ' or ' : ''}${words.slice(-1)}.`);
}
async function spellWord(word) {
  const w = word.trim().toLowerCase();
  const r = await lookUp(w);
  const letters = w.replace(/[^a-z' -]/g, '').split('').map((c) => (c === ' ' ? 'space' : c === "'" ? 'apostrophe' : c === '-' ? 'dash' : c.toUpperCase()));
  $('herSaid').textContent = `${w}\n${letters.filter((l) => l.length === 1).join(' ')}`;
  await say(`${cap1(w)} is spelled: ${letters.join(', ')}.${r.found ? '' : " I think that's right, but I'm not sure that word is in my dictionary."}`, { show: false });
}

// ---------------- calls ----------------
const normName = (s) => String(s).toLowerCase().replace(/\b(my|our|the|please|now|for me|right now|again)\b/g, '').replace(/[^a-zÀ-ɏ' ]/g, '').replace(/\s+/g, ' ').trim();
// family words: "my daughter Maria" is Maria (daughter), and "call my daughter" finds her
const RELS = /\b(daughter|son|wife|husband|brother|sister|mother|mum|mom|mummy|father|dad|daddy|grandson|granddaughter|grandchild|niece|nephew|aunt|uncle|cousin|friend|doctor|neighbour|neighbor|nurse|carer|caregiver|pharmacy|chemist)\b/;
function splitRel(q) {
  const n = normName(q); const r = n.match(RELS);
  return { rel: r ? r[1] : '', name: n.replace(RELS, '').replace(/\b(called|named|whose name is)\b/g, '').replace(/\s+/g, ' ').trim() };
}
function findContact(q) {
  const { rel, name } = splitRel(q);
  const n = name || rel; if (!n) return null;
  const nm = (c) => normName(c.name);
  return S.contacts.find((c) => nm(c) === n) || (rel && !name && S.contacts.find((c) => c.rel === rel))
    || S.contacts.find((c) => n.length > 2 && (nm(c).includes(n) || n.includes(nm(c))));
}
function saveContact(q, number) {
  const { rel, name } = splitRel(q);
  const nm = cap(name || rel || q);
  const digits = String(number).replace(/[^\d+]/g, '');
  const old = findContact(q);
  if (old) { old.number = digits; if (rel) old.rel = rel; save(); renderHelper(); return old; }
  const c = { name: nm, rel, number: digits }; S.contacts.push(c); save(); renderHelper(); return c;
}
function dial(c) { if (native) Lyra.dial({ number: c.number }).catch(() => {}); else toast(`Dialling ${c.number}`); }
async function callSomeone(q) {
  const target = q.replace(/\b(please|now|for me|on the phone|right now)\b/g, '').trim();
  if (!normName(target)) return await askWhoToCall();
  const c = findContact(target);
  if (c) { await say(`Calling ${c.name}. Press the green button to start the call.`); dial(c); return false; }
  const nice = cap(normName(target));
  pending = { kind: 'callNumber', name: nice };
  await say(`I don't have ${yourify(target.match(/^my\b/i) ? target : nice)}'s number yet. What is the number? Say it slowly, one number at a time.`);
  return true;
}
async function askWhoToCall() {
  if (S.contacts.length) {
    pending = { kind: 'callWho' };
    const names = S.contacts.map((c) => c.name);
    await say(`Who would you like to call? ${names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.slice(-1)}?` : `${names[0]}?`}`);
  } else {
    pending = { kind: 'callWho' };
    await say('Who would you like to call?');
  }
  return true;
}

// ---------------- reminders (pills, appointments, anything) ----------------
function parseWhen(t) {
  t = t.toLowerCase();
  const daily = /\b(every ?day|daily|each day|every morning|every evening|every night|each morning|each night|every afternoon)\b/.test(t);
  let h = null, m = 0;
  let x = t.match(/\bin (\d+|an?|one|two|three|four|five|ten|fifteen|twenty|thirty|forty-five|half an?) (minutes?|mins?|hours?)\b/);
  if (x) {
    const n = /half/.test(x[1]) ? 0.5 : num(x[1]);
    if (!isNaN(n)) { const at = new Date(Date.now() + n * (/hour/.test(x[2]) ? 3600e3 : 60e3)); return { at: at.getTime(), daily: false }; }
  }
  x = t.match(/\b(?:at )?(half|quarter) (past|to) (\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/);
  if (x) { h = num(x[3]); m = x[1] === 'half' ? 30 : 15; if (x[2] === 'to') { h -= 1; m = 60 - m; } }
  if (h == null) {
    x = t.match(/\b(?:at |by |around )?(\d{1,2})(?::|\.| )?(\d{2})?\s*(a\.?m\.?|p\.?m\.?|o'?clock)?(?=\b|$)/);
    if (x && (x[3] || /\bat |by |around /.test(x[0]) || x[2])) { h = Number(x[1]); m = x[2] ? Number(x[2]) : 0; if (/p/.test(x[3] || '') && h < 12) h += 12; if (/a/.test(x[3] || '') && h === 12) h = 0; }
  }
  if (h == null) { x = t.match(/\bat (one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/); if (x) h = num(x[1]); }
  if (h == null) {
    if (/\bnoon|midday|lunch ?time\b/.test(t)) h = 12;
    else if (/\bmorning|breakfast\b/.test(t)) h = 9;
    else if (/\bafternoon\b/.test(t)) h = 15;
    else if (/\bevening|dinner|supper\b/.test(t)) h = 19;
    else if (/\bnight|bed ?time\b/.test(t)) h = 21;
  } else if (h < 12 && !/\b(a\.?m|morning)\b/.test(t)) {
    if (/\b(p\.?m|afternoon|evening|tonight|night)\b/.test(t)) h += 12;
    else if (h <= 6) h += 12; // "at 3" most often means the afternoon
  }
  if (h == null || h > 23 || m > 59) return null;
  if (daily) return { hour: h, minute: m, daily: true };
  const at = new Date(); at.setHours(h, m, 0, 0);
  if (/\btomorrow\b/.test(t) || at.getTime() < Date.now() + 30e3) at.setDate(at.getDate() + 1);
  return { at: at.getTime(), daily: false };
}
function reminderText(said) {
  let s = said.replace(/^.*?\bremind me\b\s*(to\s+|about\s+|that\s+)?/i, '').replace(/^.*?\bset (a |an )?(reminder|alarm)\s*(to|for)?\s*/i, '').replace(/^.*?\breminder (to|for)\s+/i, '');
  s = s.replace(/\b(every ?day|daily|each day|every (morning|evening|night|afternoon)|each (morning|night)|tomorrow|tonight|in the (morning|afternoon|evening)|at night|at (bed ?time|lunch ?time|noon|midday))\b/gi, '')
    .replace(/\b(at|by|around)?\s*(half|quarter) (past|to) \S+/gi, '').replace(/\b(at|by|around)\s+\d{1,2}([:. ]\d{2})?\s*(a\.?m\.?|p\.?m\.?|o'?clock)?/gi, '')
    .replace(/\b\d{1,2}([:. ]\d{2})?\s*(a\.?m\.?|p\.?m\.?|o'?clock)\b/gi, '').replace(/\bin \S+ (minutes?|mins?|hours?)\b/gi, '')
    .replace(/\bat (one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi, '').replace(/\s+/g, ' ').replace(/[ .,]+$/, '').trim();
  return s || 'do what you asked';
}
function whenWords(r) {
  if (r.daily) return `every day at ${sayTime(r.hour, r.minute)}`;
  const d = new Date(r.at); const today = new Date().toDateString() === d.toDateString();
  const tom = new Date(); tom.setDate(tom.getDate() + 1);
  const day = today ? 'today' : tom.toDateString() === d.toDateString() ? 'tomorrow' : `on ${WD[d.getDay()]}`;
  return `${day} at ${sayTime(d.getHours(), d.getMinutes())}`;
}
async function makeReminder(said, t) {
  const text = reminderText(said);
  const when = parseWhen(t);
  if (!when) { pending = { kind: 'remindTime', text }; await say(`What time should I remind you to ${yourify(text)}?`); return true; }
  await addReminder(text, when);
  return false;
}
async function addReminder(text, when) {
  const r = { id: Math.floor(Date.now() % 2e9), text, ...when, created: Date.now() };
  S.reminders.push(r); save();
  await schedule(r);
  renderHelper();
  await say(`Done. I'll remind you to ${yourify(text)} ${whenWords(r)}.`);
}
async function schedule(r) {
  if (!native || !Notes) return;
  try {
    const p = await Notes.requestPermissions();
    if (p.display !== 'granted') toast('Please allow notifications so reminders can ring');
    const sched = r.daily ? { on: { hour: r.hour, minute: r.minute }, allowWhileIdle: true } : { at: new Date(r.at), allowWhileIdle: true };
    await Notes.schedule({ notifications: [{ id: r.id, title: 'Lyra', body: `Time to ${yourify(r.text)}`, schedule: sched, extra: { rid: r.id } }] });
  } catch (e) { console.warn('schedule', e); }
}
async function listReminders() {
  const list = S.reminders;
  if (!list.length) { await say('You have no reminders. Say something like: remind me to take my pills at nine every day.'); return; }
  const parts = list.map((r) => `${yourify(r.text)}, ${whenWords(r)}`);
  await say(`You have ${list.length === 1 ? 'one reminder' : `${list.length} reminders`}. ${parts.map((p) => cap1(p)).join('. ')}.`);
}
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
async function cancelReminder(q) {
  const n = normName(q);
  let r = n ? S.reminders.find((x) => normName(x.text).includes(n) || n.split(' ').some((w) => w.length > 3 && normName(x.text).includes(w))) : null;
  if (!r && !n && S.reminders.length === 1) r = S.reminders[0]; // "cancel the reminder" with only one
  if (!r) { await say(S.reminders.length ? "I'm not sure which reminder you mean. Say, for example, cancel the pills reminder." : 'You have no reminders.'); return; }
  await removeReminder(r.id);
  await say(`I've cancelled the reminder to ${yourify(r.text)}.`);
}
async function removeReminder(id) {
  S.reminders = S.reminders.filter((x) => x.id !== id); save(); renderHelper();
  if (native) await Notes.cancel({ notifications: [{ id }] }).catch(() => {});
}
// a reminder going off while she's open: she says it, and keeps asking until they answer
async function reminderDue(id) {
  const r = S.reminders.find((x) => x.id === id); if (!r) return;
  r.lastRang = Date.now(); save();
  showHome(); hush();
  pending = { kind: 'reminderDone', id };
  await say(`${who()}, it's time to ${yourify(r.text)}. Have you done it?`);
  const said = await hear();
  if (said) await handle(said);
  else { pending = null; snooze(id, 10); }
}
const snoozes = new Map();
function snooze(id, mins) {
  const r = S.reminders.find((x) => x.id === id); if (!r) return;
  if ((r.nags = (r.nags || 0) + 1) > 3) { r.nags = 0; save(); return; } // three times, then it waits for next time
  save();
  clearTimeout(snoozes.get(id));
  snoozes.set(id, setTimeout(() => reminderDue(id), mins * 60e3));
  if (native) Notes.schedule({ notifications: [{ id: id + 7, title: 'Lyra', body: `Reminder: ${yourify(r.text)}`, schedule: { at: new Date(Date.now() + mins * 60e3), allowWhileIdle: true }, extra: { rid: id } }] }).catch(() => {});
}
function markDone(id) {
  const r = S.reminders.find((x) => x.id === id); if (!r) return;
  r.nags = 0; r.lastDone = Date.now(); clearTimeout(snoozes.get(id));
  if (native) Notes.cancel({ notifications: [{ id: id + 7 }] }).catch(() => {});
  if (!r.daily) S.reminders = S.reminders.filter((x) => x.id !== id);
  save(); renderHelper();
}

// ---------------- weather (Open-Meteo: free, no account) ----------------
const WMO = { 0: 'clear skies', 1: 'mostly clear skies', 2: 'some clouds', 3: 'cloudy skies', 45: 'fog', 48: 'fog', 51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle',
  56: 'freezing drizzle', 57: 'freezing drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain', 71: 'light snow', 73: 'snow',
  75: 'heavy snow', 77: 'snow', 80: 'light showers', 81: 'showers', 82: 'heavy showers', 85: 'snow showers', 86: 'heavy snow showers', 95: 'thunderstorms', 96: 'thunderstorms', 99: 'thunderstorms' };
async function setTown(q) {
  try {
    const d = await httpGet(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q.trim())}&count=1&language=en`);
    const p = d.results?.[0]; if (!p) return false;
    S.place = { name: p.name, area: [p.admin1, p.country].filter(Boolean).join(', '), lat: p.latitude, lon: p.longitude, cc: p.country_code };
    save(); renderHelper(); return true;
  } catch { return false; }
}
async function sayWeather(t) {
  if (!S.place) { pending = { kind: 'town', t }; await say('Which town do you live in? Then I can tell you the weather.'); return true; }
  try {
    const p = S.place;
    const d = await httpGet(`https://api.open-meteo.com/v1/forecast?latitude=${p.lat}&longitude=${p.lon}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=2`);
    const r = Math.round, c = d.current, dl = d.daily;
    const tomorrow = /\btomorrow\b/.test(t);
    const i = tomorrow ? 1 : 0;
    const rain = dl.precipitation_probability_max[i] ?? 0;
    let s = tomorrow
      ? `Tomorrow in ${p.name}: ${WMO[dl.weather_code[1]] || 'mixed weather'}, from ${r(dl.temperature_2m_min[1])} to ${r(dl.temperature_2m_max[1])} degrees.`
      : `Right now in ${p.name} it's ${r(c.temperature_2m)} degrees, with ${WMO[c.weather_code] || 'mixed weather'}. Today goes up to ${r(dl.temperature_2m_max[0])} degrees.`;
    if (rain >= 50) s += ` There's a good chance of rain, so take an umbrella.`;
    else if (rain >= 25) s += ' It might rain a little.';
    const feels = tomorrow ? dl.temperature_2m_min[1] : c.apparent_temperature;
    if (feels <= 10) s += ' Wrap up warm.';
    else if (!tomorrow && c.apparent_temperature >= 32) s += ' It is very hot, so drink plenty of water and stay in the shade.';
    await say(s);
  } catch { await say("Sorry, I can't get the weather right now. Is the phone connected to the internet?"); }
  return false;
}

// ---------------- radio (radio-browser.info: free, no account) ----------------
let radioOn = false, stations = [], stationIdx = 0;
const RB = ['https://de1.api.radio-browser.info', 'https://de2.api.radio-browser.info', 'https://fi1.api.radio-browser.info'];
async function rb(path) {
  for (const host of RB) { try { return await httpGet(host + path, 12000); } catch { /* try the next server */ } }
  return [];
}
function regionCode() { return (S.place?.cc || (navigator.language || 'en-GB').split('-')[1] || 'GB').toUpperCase(); }
async function playRadio(t) {
  const q = t.replace(/\b(play|put on|turn on|listen to|i want|some|the|a|radio|station|channel|music|songs|please|can you|for me|on)\b/g, ' ').replace(/\s+/g, ' ').trim();
  await say(q ? `Looking for ${q} radio.` : 'Putting the radio on.');
  let list = [];
  const base = '&hidebroken=true&order=clickcount&reverse=true&limit=12';
  if (q) {
    list = await rb(`/json/stations/search?name=${encodeURIComponent(q)}${base}`);
    if (!list.length) list = await rb(`/json/stations/search?tag=${encodeURIComponent(q)}&countrycode=${regionCode()}${base}`);
    if (!list.length) list = await rb(`/json/stations/search?tag=${encodeURIComponent(q)}${base}`);
  } else list = await rb(`/json/stations/search?countrycode=${regionCode()}${base}`);
  stations = list.filter((s) => s.url_resolved);
  stationIdx = 0;
  if (!stations.length) { pending = { kind: 'radioWhat' }; await say("Sorry, I couldn't find that. What kind of music or station would you like?"); return true; }
  await tuneIn();
  return false;
}
async function tuneIn() {
  const a = $('radio');
  for (let k = 0; k < Math.min(5, stations.length); k++) {
    const s = stations[stationIdx % stations.length];
    a.src = s.url_resolved;
    try {
      await a.play();
      radioOn = true; awake(true);
      $('playing').hidden = false; $('playingText').textContent = `📻 ${s.name.trim()}`;
      toast('Say "next station" or press Stop');
      return;
    } catch { stationIdx++; }
  }
  stopRadio(); await say("Sorry, the radio isn't working right now.");
}
async function nextStation() { stationIdx++; await tuneIn(); }
function stopRadio() { const a = $('radio'); a.pause(); a.removeAttribute('src'); radioOn = false; $('playing').hidden = true; }

// ---------------- YouTube ----------------
async function playVideo(t) {
  const q = t.replace(/\b(on |from )?youtube\b/g, ' ').replace(/^(play|put on|show me|i want to (see|watch|hear)|can you (play|show me|find)|let me (see|hear)|find)\s+/, '')
    .replace(/\b(a |some |the )?(video|videos|clip)s?\b( of| about| with)?/g, ' ').replace(/\b(please|for me)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!q) { pending = { kind: 'videoWhat' }; await say('What would you like to watch?'); return true; }
  await say(`Finding ${q} on YouTube.`);
  try {
    if (!native) { toast(`YouTube: ${q}`); return false; }
    const v = await Lyra.findVideo({ q });
    stopRadio();
    await say(v.title ? `Here's ${v.title.slice(0, 80)}.` : 'Here it is.');
    await Lyra.openVideo({ id: v.id });
  } catch { await say("Sorry, I couldn't find that on YouTube. Is the internet on?"); }
  return false;
}

// ---------------- camera: looking and taking pictures ----------------
let camOn = false, camStream = null, facing = 'environment';
async function openCamera(face) {
  if (face) facing = face;
  try {
    if (camStream) camStream.getTracks().forEach((x) => x.stop());
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
    const v = $('cam'); v.srcObject = camStream; await v.play().catch(() => {});
    camOn = true; $('camera').hidden = false; $('camBar').hidden = false; $('stage').classList.add('with-camera'); awake(true);
    await sleep(500); // let the camera settle its light
    return true;
  } catch (e) {
    await say(/denied|notallowed|permission/i.test(`${e.name} ${e.message}`) ? 'I need your permission to use the camera. Please press Allow when the phone asks.' : "Sorry, I can't open the camera.");
    return false;
  }
}
function closeCamera() {
  if (camStream) camStream.getTracks().forEach((x) => x.stop());
  camStream = null; camOn = false; $('cam').srcObject = null;
  $('camera').hidden = true; $('camBar').hidden = true; $('stage').classList.remove('with-camera');
}
function frame(maxW = 1024, q = 0.82) {
  const v = $('cam'); if (!camStream || !v.videoWidth) return null;
  const w = Math.min(maxW, v.videoWidth), h = Math.round((v.videoHeight * w) / v.videoWidth);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(v, 0, 0, w, h);
  return c.toDataURL('image/jpeg', q).split(',')[1];
}
async function takePicture(face) {
  if (!camOn || (face && face !== facing)) { if (!(await openCamera(face))) return; await say(face === 'user' ? 'Look at the screen and smile.' : 'Point the phone at what you want.'); }
  await say('Three, two, one.', { show: false });
  const shot = frame(2048, 0.92);
  if (!shot) { await say("Sorry, the camera isn't ready."); return; }
  $('flash').classList.add('on'); setTimeout(() => $('flash').classList.remove('on'), 60);
  try {
    if (native) await Lyra.savePhoto({ data: shot });
    await say("Got it! I've saved it in your photos.");
  } catch { await say("Sorry, I couldn't save the picture."); }
}
let eyesOpen = false;
async function lookAndAnswer(said) {
  // pages-lyra has no eyes: say so before opening the camera (with NVIDIA and the internet, NVIDIA looks instead)
  if (brainSize === 'pages' && !usingNvidia()) {
    await say("Sorry, I can't see on this phone. My quick mind has no eyes. If someone adds an NVIDIA key in Settings, I can look when there's internet.");
    return false;
  }
  if (!camOn) {
    if (!(await openCamera('environment'))) return false;
    await say('Show me. Hold it still in front of the camera.');
    await sleep(1200);
  }
  const shot = frame();
  if (!shot) { await say("I can't see anything yet. Try again in a moment."); return false; }
  // her eyes load the first time she looks (they take memory, so not at start-up)
  if (!eyesOpen && !usingNvidia()) { eyesOpen = true; await say('Let me open my eyes. The first time takes a little while.'); }
  // a picture fills a lot of her short-term memory: a fresh conversation keeps room for it
  resetBrain(); brainTurns = 9; // and a fresh one right after the picture
  return await converse(`${said}\n(You are looking through the phone's camera at what they are showing you. Describe only what you can really see, simply. If there is writing, read it out.)`, shot);
}

// ---------------- life story ----------------
async function startStory() {
  S.storyMode = true; save();
  resetBrain(); // queued ahead of their answer: no waiting
  const first = S.story.length
    ? `I'd love to hear more of your story, ${who()}. Last time you told me about ${S.story[S.story.length - 1].a.split(' ').slice(0, 8).join(' ')}. What would you like to tell me about today?`
    : `I'd love to hear your story, ${who()}. Let's start at the beginning. Where did you grow up?`;
  lastQuestion = first;
  remember('her', first);
  await say(first);
  return true;
}
async function writeStory() {
  if (!S.story.length) { await say('You haven\'t told me any memories yet. Say "let me tell you about my life" and I\'ll ask you some questions.'); return; }
  const useNv = !!(native && S.nv?.key && navigator.onLine);
  if (!native || (!useNv && !(await brainUp()))) return;
  await say("I'll write your story now. It takes a little while, so I'll tell you when it's ready.");
  setFace('thinking');
  const chapters = [];
  const writer = 'You write life stories for older people, in their own voice. Write in the first person ("I"), warm and simple, like they are telling it to their grandchildren. Use ONLY what they said: never invent names, places, dates or events. No headings, no lists.';
  try {
    for (let i = 0; i < S.story.length; i += 6) {
      const notes = S.story.slice(i, i + 6).map((n) => `Question: ${n.q}\nThey said: ${n.a}`).join('\n\n');
      const ask = `Write this part of ${S.name || 'my'} life story as one or two short paragraphs, from these memories:\n\n${notes}`;
      let text = '';
      if (useNv) try { text = await nvChat([{ role: 'system', content: writer }, { role: 'user', content: ask }], 800); } catch (e) { S.nvError = String(e.message || e); }
      // pages-lyra (the quick small mind) only writes one spoken line, so the story is kept in their own words
      if (!text && brainSize === 'pages') text = S.story.slice(i, i + 6).map((n) => n.a.trim().replace(/^./, (c) => c.toUpperCase()).replace(/([^.!?])$/, '$1.')).join(' ');
      if (!text) {
        if (!(await brainUp())) return;
        await Lyra.resetChat({ maxTokens: 700, system: writer, history: [] });
        text = (await Lyra.chat({ text: ask })).text;
      }
      chapters.push(String(text || '').replace(/\[\[[\s\S]*?\]\]/g, '').trim());
    }
    S.storyText = chapters.filter(Boolean).join('\n\n'); save(); renderStory();
    await say(`Your story is ready, ${who()}. Would you like me to read it to you? Just press "Read it to me".`);
  } catch (e) { console.warn('story', e); await say('Sorry, something went wrong while I was writing. Please try again.'); }
  finally { setFace(''); resetBrain(); }
}
async function readStory() {
  if (!S.storyText) { await say('Your story isn\'t written yet. Press "Write my story" first.'); return; }
  await say(S.storyText, { show: false });
}

async function sayHelp() {
  await say(`Just talk to me, ${who()}. ${cap1(howToTalk())} and say things like: what time is it. What's the weather. Call Maria. Remind me to take my pills at nine every day. Play the radio. Show me a video of old songs. Take a picture. Look at this. What does a word mean, or how do you spell it. Or: let me tell you about my life. ${MORE_HELP} You can also just chat with me.`);
}

// ---------------- first open: getting ready ----------------
const GB = (b) => (b / 1e9).toFixed(1);
async function setup(stepDown) {
  showScreen('setup');
  const st = await Lyra.status();
  if (stepDown) {
    $('setupText').textContent = `My mind was too big for this phone, so I need a smaller one. ${st.brainSize === 'pages' ? 'It comes with the app, so there is nothing to download.' : 'It is 1.3 GB, so please use Wi-Fi.'} I will remove the bigger one to make room.`;
    $('setupGo').textContent = 'Get my smaller mind'; $('setupGo').disabled = false;
  }
  if (!stepDown && st.brainSize === 'pages') $('setupText').textContent = 'I need to get ready, just this once. It only takes a few seconds, and nothing needs downloading.';
  else if (st.ramBytes && st.ramBytes < 5.5e9) $('setupDetail').textContent = 'This phone has less memory than I like, so I may be slow to answer. I will still try my best.';
  $('setupGo').onclick = async () => {
    $('setupGo').disabled = true; $('setupBarWrap').hidden = false;
    Lyra.keepAwake({ on: true }).catch(() => {});
    const sub = await Lyra.addListener('progress', (e) => {
      const pct = e.total ? Math.round((e.done / e.total) * 100) : 0;
      $('setupBar').style.width = `${pct}%`;
      $('setupText').textContent = e.stage === 'unpacking' ? 'Unpacking my voice…'
        : e.stage === 'waiting' ? 'The internet dropped. I will carry on by myself when it comes back.'
          : e.what === 'voice' ? `Getting my voice ready… ${pct}%` : `Getting my mind ready… ${pct}%`;
      $('setupDetail').textContent = e.total && e.stage === 'downloading' ? `${GB(e.done)} of ${GB(e.total)} GB` : '';
    });
    try {
      await Lyra.download({ what: 'brain' }); // her voice is the phone's own: nothing else to fetch
      sub.remove();
      await wake();
    } catch (e) {
      sub.remove(); $('setupGo').disabled = false;
      const m = String(e.message || e);
      $('setupText').textContent = m.startsWith('NOSPACE') ? `There isn't enough room on this phone. I need about ${GB(Number(m.split(':')[1]))} GB free. Please delete some videos or apps, then press "Try again".`
        : 'Something went wrong while getting ready. Please check the Wi-Fi, then press "Try again".';
      $('setupGo').textContent = 'Try again';
    }
  };
}
async function wake() {
  showHome();
  setFace('thinking'); $('herSaid').textContent = 'Waking up…';
  try { await startVoice(); } catch (e) { console.warn('voice', e); toast('My voice is not working'); }
  // with an NVIDIA key and the internet she thinks with NVIDIA, so the phone's brain stays unloaded: on a 4 GB
  // phone that leaves about a gigabyte free. It loads only when NVIDIA can't answer (offline, or a problem).
  Lyra.status().then((st) => { brainSize = st.brainSize || brainSize; }).catch(() => {});
  if (!usingNvidia()) startBrain();
  await greet();
  startMore(); autoDiary();
  if (brainLoading) await brainLoading;
  if (faceState === 'thinking') setFace('');
}
const usingNvidia = () => !!(S.nv?.key && navigator.onLine && !S.nvError);
function startBrain() {
  if (brainReady || brainLoading || !native) return brainLoading;
  brainLoading = Lyra.loadBrain({ system: system(), history: recentTurns(6) })
    .then((r) => { brainReady = true; brainBackend = r.backend; brainSize = r.size; brainProblem = ''; console.log('brain on', r.backend, r.size, `${r.ms} ms`); })
    .catch(async (e) => {
      console.warn('brain', e);
      brainLoading = null;
      if (/STEPDOWN/.test(e.message || e)) {
        // her mind was too much for this phone: fetch the smaller one (the download screen explains)
        hush(); await setup(true); return;
      }
      brainProblem = String(e.message || e);
    });
  return brainLoading;
}
// frees the phone's brain (a working NVIDIA key was saved): the memory goes back to the phone
async function stopBrain() {
  if (!native) return;
  if (brainLoading) await brainLoading;
  await Lyra.unloadBrain().catch(() => {});
  brainReady = false; brainLoading = null; brainBackend = '';
}
// the connection drops: get the phone's brain ready, so she can still answer
window.addEventListener('offline', () => { if (S.nv?.key) startBrain(); });
let brainLoading = null, brainProblem = '';
// talking while her mind is still loading: wait for it (up to a minute and a half) instead of turning them away
async function brainUp() {
  if (brainReady) return true;
  startBrain(); // not loaded yet (she was using NVIDIA): load it now
  if (brainLoading) {
    setFace('thinking'); $('herSaid').textContent = 'Just a moment, I am waking up…';
    await Promise.race([brainLoading, sleep(90_000)]);
  }
  if (brainReady) return true;
  await say(brainProblem ? "Sorry, my mind won't start on this phone. Please ask your helper to look at the problem report in my settings." : "I'm still waking up. Give me a moment, then ask me again.");
  return false;
}
async function greet() {
  if (!S.name) {
    pending = { kind: 'name' };
    await say("Hello! I'm Lyra. I'm here to help you and keep you company. What's your name?");
    const said = await hear();
    if (said) await handle(said); else { pending = null; await say(`You can tell me your name any time. Just ${howToTalk()}.`); }
    return;
  }
  const h = new Date().getHours();
  await say(`${h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'}, ${S.name}. ${cap1(howToTalk())} when you want to talk.`);
}
// how they start talking to her: tap her, or the green button when the buttons are on
const howToTalk = () => (S.showButtons ? 'press the green button' : 'tap me');
async function welcome() {
  await say(`Lovely to meet you, ${S.name}. Whenever you want me, ${howToTalk()} and talk. You can ask me the time or the weather, ask me to call someone, play the radio, remind you about your pills, or just chat. What would you like to do?`);
}

// ---------------- screens ----------------
function showScreen(id) { for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id; }
function showHome() { showScreen('home'); }
function openStory() { renderStory(); showScreen('story'); }
function tick() { const d = new Date(); $('clock').textContent = `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]} · ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function applySize() { document.documentElement.style.setProperty('--s', S.size); }
// her look: the hologram face, or all of her in 3D (the 3D part only loads when chosen)
let body3dLoaded = false;
function applyLook() {
  const three = S.look === '3d';
  $('stage').classList.toggle('look-3d', three);
  $('body3d').hidden = !three;
  if (three && !body3dLoaded) {
    body3dLoaded = true;
    const s = document.createElement('script'); s.type = 'module'; s.src = 'body3d.js';
    document.body.appendChild(s);
  }
  for (const b of document.querySelectorAll('.look')) b.classList.toggle('on', b.dataset.look === (S.look || 'holo'));
  $('home').classList.toggle('no-buttons', !S.showButtons);
  $('hButtons').textContent = S.showButtons ? '✅ Buttons on (tap to hide them)' : 'Show the buttons';
  $('hButtons').classList.toggle('on', !!S.showButtons);
}
function applyVoice() { if (native) Lyra.setVoice({ id: S.voice, speed: S.speed, phoneVoice: S.phoneVoice }).catch(() => {}); }
// her voice: the phone's own (quick), or Kokoro (natural, but slow on many phones)
async function startVoice() {
  if (S.naturalVoice) {
    try { await Lyra.loadVoice({ natural: true }); applyVoice(); return; }
    catch (e) { console.warn('natural voice', e); S.naturalVoice = false; save(); }
  }
  await Lyra.loadVoice({ natural: false }); applyVoice();
}
async function switchVoice() {
  hush();
  if (S.naturalVoice) { S.naturalVoice = false; save(); await startVoice(); renderHelper(); await say('This is my quick voice.', { show: false }); return; }
  const st = await Lyra.status();
  if (!st.voiceDownloaded) {
    const b = $('hVoiceSwitch'); b.disabled = true;
    const sub = await Lyra.addListener('progress', (e) => { b.textContent = e.stage === 'unpacking' ? 'Unpacking…' : `Downloading… ${e.total ? Math.round((e.done / e.total) * 100) : 0}%`; });
    try { await Lyra.download({ what: 'voice' }); } catch { toast("Couldn't download the natural voice. Check the internet."); sub.remove(); b.disabled = false; renderHelper(); return; }
    sub.remove(); b.disabled = false;
  }
  S.naturalVoice = true; save();
  await startVoice(); renderHelper();
  await say('Hello, this is my natural voice.', { show: false });
}

function item(text, onX) {
  const el = document.createElement('div'); el.className = 'item';
  const t = document.createElement('span'); t.className = 't'; t.textContent = text; el.appendChild(t);
  if (onX) { const x = document.createElement('button'); x.className = 'x'; x.textContent = '✕'; x.setAttribute('aria-label', 'Remove'); x.onclick = onX; el.appendChild(x); }
  return el;
}
// Kokoro v1.0 speaker numbers: bf_emma 21, bf_isabella 22, af_heart 3, af_bella 2
const VOICES = [[21, 'Emma'], [22, 'Isabella'], [3, 'Heart'], [2, 'Bella']];
function renderHelper() {
  if (!$('hName')) return;
  $('hName').value = S.name;
  const hc = $('hContacts'); hc.replaceChildren(...S.contacts.map((c, i) => item(`${c.name}${c.rel && c.rel !== normName(c.name) ? ` (${c.rel})` : ''} · ${c.number}`, () => { S.contacts.splice(i, 1); save(); renderHelper(); })));
  if (!S.contacts.length) hc.textContent = 'Nobody yet.';
  const hr = $('hReminders'); hr.replaceChildren(...S.reminders.map((r) => item(`${cap1(yourify(r.text))}: ${whenWords(r)}`, () => removeReminder(r.id))));
  if (!S.reminders.length) hr.textContent = 'No reminders yet.';
  $('hPlace').textContent = S.place ? `${S.place.name}, ${S.place.area}` : 'Not set yet.';
  renderVoices();
  $('hSpeed').value = S.speed;
  const hm = $('hMemories'); hm.replaceChildren(...S.facts.map((f, i) => item(f.t, () => { S.facts.splice(i, 1); save(); renderHelper(); })));
  if (!S.facts.length) hm.textContent = 'Nothing yet. She remembers things as you talk.';
  renderProblems();
  renderBubble();
  renderNvidia();
  renderMore(); renderFish();
  const tm = S.timing, sec = (ms) => `${(ms / 1000).toFixed(1)} s`;
  const timing = tm ? ` Her last reply: first words ${sec(tm.firstWords)}, she started speaking at ${sec(tm.firstSound)}, finished writing at ${sec(tm.written)} (${tm.words} words), all done at ${sec(tm.total)}, thinking with ${tm.brain || 'the phone'}, with the ${tm.voice} voice${tm.image ? ', with a photo' : ''}.` : '';
  $('hAbout').textContent = `Lyra ${VERSION}${brainBackend ? ` (thinking on the ${brainBackend.toUpperCase()})` : ''}.${timing} Everything she knows stays on this phone. Her mind and voice run on the phone itself; she only uses the internet for the weather, news, radio and YouTube (and NVIDIA or Fish, if their keys are added).`;
}
async function renderVoices() {
  const pick = (label, on, fn) => { const b = document.createElement('button'); b.className = `btn voice${on ? ' on' : ''}`; b.textContent = label; b.onclick = fn; return b; };
  const sample = async () => { hush(); await say("Hello, I'm Lyra. This is how I sound.", { show: false }); };
  $('hVoiceNow').textContent = S.naturalVoice ? 'Natural voice: sounds more human, but she takes longer to start speaking.' : "The phone's own voice: she answers straight away.";
  $('hVoiceSwitch').textContent = S.naturalVoice ? "⚡ Use the quick voice" : '🎙️ Try the natural voice (130 MB, slower)';
  if (S.naturalVoice) {
    $('hVoices').replaceChildren(...VOICES.map(([id, n]) => pick(n, S.voice === id, async () => { S.voice = id; save(); applyVoice(); renderVoices(); await sample(); })));
    return;
  }
  if (!native) { $('hVoices').replaceChildren(); return; }
  try {
    const r = await Lyra.phoneVoices();
    $('hVoices').replaceChildren(...r.voices.map((v, i) => pick(`Voice ${i + 1} (${v.locale})`, (S.phoneVoice || r.current) === v.name,
      async () => { S.phoneVoice = v.name; save(); applyVoice(); renderVoices(); await sample(); })));
  } catch { $('hVoices').replaceChildren(); }
}
function renderNvidia() {
  $('hNvKey').value = S.nv?.key || ''; $('hNvModel').value = S.nv?.model || '';
  $('hNvState').textContent = !S.nv?.key ? 'No key: she thinks on the phone only.'
    : S.nvError ? `Last problem: ${S.nvError}. She uses the phone's brain until it works again.`
      : `Key saved. She thinks with ${(S.nv.model || NV_DEFAULT.talk).split('/').pop()} when online.`;
}
// the bubble's service starts (hidden) while she's open: Android won't start it once she's in the background
async function startBubble() {
  if (!native || !S.bubble) return;
  try { if ((await Lyra.bubbleAllowed()).allowed) await Lyra.bubble({ do: 'hide' }); } catch { /* no bubble on this phone */ }
}
async function renderBubble() {
  if (!native) { $('hBubble').textContent = 'Phone only'; return; }
  const { allowed } = await Lyra.bubbleAllowed().catch(() => ({ allowed: false }));
  $('hBubble').textContent = S.bubble && allowed ? '✅ On (tap to turn off)' : S.bubble ? '⚠️ Needs permission: tap to allow' : 'Turn on';
}
let problemText = '';
async function renderProblems() {
  if (!native) { $('hProblems').textContent = 'No problems.'; return; }
  try {
    const p = await Lyra.lastProblem();
    const started = brainReady ? `her mind started in ${(p.startMs / 1000).toFixed(0)} s` : brainProblem ? `her mind didn't start: ${brainProblem}` : brainLoading ? 'her mind is still starting' : 'her phone mind is resting (NVIDIA answers)';
    problemText = `Lyra ${VERSION} on ${p.model}, thinking on ${brainBackend || '?'}${p.gpuBad ? ' (GPU turned off after a crash)' : ''}, ${started}${S.nv?.key ? `, NVIDIA key set${S.nvError ? ` (last problem: ${S.nvError})` : ''}` : ''}\n${p.text || 'No problems.'}`;
    $('hProblems').textContent = problemText;
  } catch { $('hProblems').textContent = 'No problems.'; }
}
function renderStory() {
  $('storyText').textContent = S.storyText || '';
  const notes = S.story.slice().reverse().map((n) => {
    const d = document.createElement('div'); d.className = 'note';
    const b = document.createElement('b'); b.textContent = new Date(n.at).toLocaleDateString(); d.appendChild(b);
    d.appendChild(document.createTextNode(n.a)); return d;
  });
  $('storyNotes').replaceChildren(...notes);
  if (!notes.length) $('storyNotes').textContent = 'No memories yet.';
}

function wire() {
  wireMore(); wireFish();
  $('talk').onclick = talkPressed;
  $('faceBtn').onclick = talkPressed;
  $('stopPlay').onclick = () => { stopRadio(); hush(); };
  $('typeForm').onsubmit = (e) => { e.preventDefault(); const v = $('typeText').value.trim(); if (!v || busy) return; $('typeText').value = ''; hush(); handle(v); };
  for (const b of document.querySelectorAll('.tile')) b.onclick = () => tile(b.dataset.do);
  for (const b of document.querySelectorAll('[data-back]')) b.onclick = showHome;
  $('openHelper').onclick = () => { renderHelper(); showScreen('helper'); };
  $('camFlip').onclick = () => openCamera(facing === 'user' ? 'environment' : 'user');
  $('camSnap').onclick = () => { if (!busy) { busy = true; takePicture().finally(() => { busy = false; }); } };
  $('camClose').onclick = closeCamera;

  $('hName').onchange = () => { S.name = $('hName').value.trim(); save(); };
  $('hContactForm').onsubmit = (e) => { e.preventDefault(); const n = $('hCName').value.trim(), num = $('hCNum').value.trim(); if (!n || !num) return; saveContact(n, num); $('hCName').value = ''; $('hCNum').value = ''; };
  $('hRemForm').onsubmit = async (e) => {
    e.preventDefault(); const text = $('hRText').value.trim(), [h, m] = $('hRTime').value.split(':').map(Number); if (!text || isNaN(h)) return;
    let when; if ($('hRDaily').checked) when = { hour: h, minute: m, daily: true }; else { const at = new Date(); at.setHours(h, m, 0, 0); if (at < new Date()) at.setDate(at.getDate() + 1); when = { at: at.getTime(), daily: false }; }
    const r = { id: Math.floor(Date.now() % 2e9), text: text.replace(/^your\b/i, 'my'), ...when, created: Date.now() };
    S.reminders.push(r); save(); await schedule(r); $('hRText').value = ''; renderHelper(); toast('Reminder added');
  };
  $('hPlaceForm').onsubmit = async (e) => { e.preventDefault(); const q = $('hPlaceText').value.trim(); if (!q) return; toast((await setTown(q)) ? 'Town saved' : "Couldn't find that town"); };
  $('hSpeed').onchange = () => { S.speed = Number($('hSpeed').value); save(); applyVoice(); };
  $('hSmaller').onclick = () => { S.size = Math.max(0.8, +(S.size - 0.1).toFixed(2)); applySize(); save(); };
  $('hBigger').onclick = () => { S.size = Math.min(1.6, +(S.size + 0.1).toFixed(2)); applySize(); save(); };

  $('hVoiceSwitch').onclick = () => switchVoice().catch((e) => toast(String(e.message || e)));
  $('hButtons').onclick = () => { S.showButtons = !S.showButtons; save(); applyLook(); };
  for (const b of document.querySelectorAll('.look')) b.onclick = () => { S.look = b.dataset.look; save(); applyLook(); toast(S.look === '3d' ? 'All of her, in 3D' : 'Her hologram face'); };
  $('hNvSave').onclick = async () => {
    const key = $('hNvKey').value.trim();
    let model = $('hNvModel').value.trim().replace(/^https?:\/\/(build|integrate\.api)\.nvidia\.com\//i, '').replace(/[?#].*$/, '').split('/').filter(Boolean).slice(0, 2).join('/');
    if (model && !/^[\w.-]+\/[\w.:-]+$/.test(model)) { toast("That model name doesn't look right (like nvidia/…)"); return; }
    S.nv = { key, model }; save(); $('hNvModel').value = model;
    if (!key) { renderNvidia(); return; }
    $('hNvState').textContent = 'Testing…';
    try {
      await nvChat([{ role: 'user', content: 'Say hello in three words.' }], 20); S.nvError = ''; save();
      toast('NVIDIA works'); stopBrain(); // the phone's brain isn't needed while NVIDIA answers: free its memory
    } catch (e) { S.nvError = `${new Date().toLocaleString()}: ${e.message || e}`; save(); toast(String(e.message || e)); startBrain(); }
    renderNvidia();
  };
  $('hNvClear').onclick = () => { S.nv = { key: '', model: '' }; S.nvError = ''; save(); $('hNvKey').value = ''; $('hNvModel').value = ''; renderNvidia(); startBrain(); };
  $('hBubble').onclick = async () => {
    if (!native) return;
    const { allowed } = await Lyra.bubbleAllowed();
    if (S.bubble && allowed) { S.bubble = false; save(); Lyra.bubble({ do: 'stop' }).catch(() => {}); renderBubble(); return; }
    S.bubble = true; save();
    if (!allowed) { toast('Find Lyra in the list and switch it on, then come back'); await Lyra.askBubblePermission(); return; }
    startBubble(); renderBubble();
  };
  $('hCopyProblems').onclick = async () => {
    try { await navigator.clipboard.writeText(problemText); toast('Copied'); }
    catch { if (native) Lyra.share({ title: 'Lyra problem report', text: problemText }).catch(() => {}); }
  };
  $('hClearProblems').onclick = async () => { if (native) await Lyra.clearProblems().catch(() => {}); renderProblems(); };
  $('storyWrite').onclick = () => writeStory();
  $('storyRead').onclick = () => readStory();
  $('storyShare').onclick = () => {
    const text = S.storyText || S.story.map((n) => n.a).join('\n\n');
    if (!text) { toast('Nothing to send yet'); return; }
    if (native) Lyra.share({ title: `${S.name || 'My'} life story`, text }).catch(() => {}); else toast('Shared');
  };
}
// the big picture buttons do the same as saying it
async function tile(what) {
  if (busy) { toast('One moment, I am thinking'); return; }
  hush(); busy = true;
  let asked = false;
  try {
    if (what === 'call') asked = await askWhoToCall();
    else if (what === 'pills') { await listReminders(); }
    else if (what === 'radio') { if (radioOn) { stopRadio(); } else asked = await playRadio('radio'); }
    else if (what === 'look') { if (await openCamera('environment')) await say('What would you like me to look at? Hold it in front of the camera and ask me.'); asked = true; }
    else if (what === 'photo') { await takePicture(); }
    else if (what === 'story') { openStory(); if (!S.story.length) await say('This is your life story. Press the back button, then the green button, and say: let me tell you about my life.'); }
  } finally { busy = false; }
  if (asked) { const said = await hear(); if (said) await handle(said); }
}

// ---------------- start ----------------
async function start() {
  await load();
  applySize(); applyLook(); wire(); tick(); setInterval(tick, 15000);
  if (native) {
    Lyra.addListener('spoken', (e) => onSpoken(e.id));
    Lyra.addListener('level', (e) => faceLevel(e.level));
    Lyra.addListener('word', (e) => mouthWord(e.w));
    if (Notes) {
      Notes.addListener('localNotificationReceived', (n) => { const id = n.extra?.rid; if (id) reminderDue(id); });
      Notes.addListener('localNotificationActionPerformed', (a) => { const id = a.notification?.extra?.rid; if (id) setTimeout(() => reminderDue(id), 1500); });
      // reminders are re-made after an update (the phone keeps them, but this costs nothing)
      Notes.getPending().then((p) => { const have = new Set((p.notifications || []).map((n) => n.id)); for (const r of S.reminders) if (!have.has(r.id) && (r.daily || r.at > Date.now())) schedule(r); }).catch(() => {});
    }
    AppP?.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) { hush(); if (camOn) closeCamera(); if (S.bubble) Lyra.bubble({ do: 'show' }).catch(() => {}); }
      else { Lyra.bubble({ do: 'hide' }).catch(() => {}); startBubble(); if (!$('helper').hidden) renderBubble(); }
    });
    startBubble();
    AppP?.addListener('backButton', () => { if (!$('home').hidden) { if (camOn) closeCamera(); else AppP.minimizeApp(); } else showHome(); });
    const st = await Lyra.status();
    if (st.brainDownloaded) await wake(); else await setup(st.otherBrain); // otherBrain: the big one is here, but too big
  } else {
    // a desktop browser: the page only, with the browser's voice and a stand-in for her mind
    showHome(); brainReady = true; await greet();
  }
}
start();
