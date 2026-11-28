// More of what she can do (0.4.0): mini Lyra's abilities, brought over as plain code that matches what was said.
//   shopping list · diary · news · moving a reminder · opening apps · reading messages · hands-free · Share → Lyra
// It uses app.js's helpers (say, hear, handle, S, save…) and is loaded first, so nothing here runs until app.js asks.
'use strict';

const FEED_PRESETS = [
  { name: 'BBC News', url: 'https://feeds.bbci.co.uk/news/rss.xml' },
  { name: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { name: 'BBC Sport', url: 'https://feeds.bbci.co.uk/sport/rss.xml' },
  { name: 'BBC Health', url: 'https://feeds.bbci.co.uk/news/health/rss.xml' },
];
const MORE_HELP = 'Add milk to my shopping list. Write in my diary. What\'s the news. Move my pills reminder to ten. Open WhatsApp. Any new messages. Or: keep listening, so you don\'t have to tap me each time.';

function moreDefaults() {
  S.list ??= []; S.diary ??= []; S.apps ??= []; S.msgApps ??= []; S.msgSeen ??= 0;
  S.feeds ??= [FEED_PRESETS[0]];
}
const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const andList = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
// "some ham, bread and two pints of milk" -> ["ham", "bread", "two pints of milk"]
const splitItems = (s) => String(s).split(/\s*(?:,|\band\b|\balso\b|\bplus\b)\s*/).map((x) => x.replace(/^(some|a|an|the|more|of)\s+/, '').trim()).filter((x) => x && x.length < 40);
const sameItem = (a, b) => { const x = a.toLowerCase().replace(/s$/, ''), y = b.toLowerCase().replace(/s$/, ''); return x === y || x.includes(y) || y.includes(x); };

// Called from handle() in app.js. Returns 'pass' when it isn't one of these; true when she asked something back.
async function more(said, t) {
  moreDefaults();
  let m;

  // ---- hands-free: she keeps listening, so they don't have to tap her each time ----
  if (/\b(keep listening|hands[ -]?free|listen (to me )?all the time|always listen|don't stop listening)\b/.test(t)) { startHandsFree(); return false; }

  // anything about reminders (other than moving one) is app.js's: "remind me to read my messages" is a reminder
  const reminding = /\bremind me\b|\bset (a |an )?(reminder|alarm)\b/.test(t);

  // ---- moving a reminder ("move my pills reminder to ten", "change the doctor reminder to 3 pm") ----
  m = t.match(/\b(?:move|change|put|make|set|shift)\s+(?:the |my )?(.*?)\s*reminder\s+(?:to|for|at|till|until)\s+(.+)$/);
  if (m) return await moveReminder(m[1], m[2]);

  if (reminding) return 'pass';

  // ---- the shopping list ----
  // (app.js takes the commas out of t, but "bread, milk and eggs" needs them to come apart)
  const tc = said.toLowerCase().replace(/[.!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/\b(what'?s|what is|read( me)?|tell me( what'?s)?|check)\b.*\b(shopping )?list\b|^(my )?shopping list$|\bwhat (do|did) i need to buy\b/.test(t) && !/\b(add|put)\b/.test(t)) { await readList(); return false; }
  if (/\b(clear|empty|wipe|delete)\s+(?:my |the )?(?:whole )?(?:shopping )?list\b/.test(t)) {
    if (!S.list.length) { await say('Your shopping list is already empty.'); return false; }
    pending = { kind: 'x:clearList' }; await say('Shall I clear your whole shopping list?'); return true;
  }
  m = tc.match(/^(?:please |can you |could you )?(?:add|put|write)\s+(.+?)\s+(?:to|on|onto|in)\s+(?:my |the )?(?:shopping )?list(?: please)?$/) || tc.match(/\b(?:i|we) (?:need|have) to buy\s+(.+)$/) || tc.match(/\b(?:i|we)(?:'re| are) (?:out of|running out of|low on)\s+(.+)$/);
  if (m) return await addToList(splitItems(m[1]));
  m = tc.match(/^(?:please )?(?:take|remove|delete|cross)\s+(.+?)\s+(?:off|from|out of)\s+(?:my |the )?(?:shopping )?list$/);
  if (m) return await offList(splitItems(m[1]), false);
  m = tc.match(/^(?:i(?:'ve| have)? (?:bought|got|picked up)|tick off|cross off|we(?:'ve| have) got)\s+(?:the |some )?(.+)$/);
  if (m && S.list.some((x) => !x.done && splitItems(m[1]).some((i) => sameItem(x.text, i)))) return await offList(splitItems(m[1]), true);

  // ---- the diary ----
  m = said.match(/^(?:please )?(?:write|put|note|add)(?: this| that| it)?(?: down)? (?:in|into|to) (?:my |the )?diary(?:,|:| that)?\s*(.*)$/i)
    || said.match(/^dear diary[,:]?\s*(.*)$/i) || said.match(/^(?:make a note|note down|write down)(?: that|:)?\s+(.+)$/i);
  if (m) {
    const text = m[1].trim();
    if (!text) { pending = { kind: 'x:diaryWhat' }; await say('Of course. What would you like me to write?'); return true; }
    await writeDiary(text); return false;
  }
  if (/\b(read|what'?s in|what is in|what did i write in|show)( me)? (my |the )?diary\b|\bwhat did i (do|write) (yesterday|today|last)\b/.test(t)) { await readDiary(t); return false; }

  // ---- the news ----
  if (/\b(the news|any news|news today|today'?s news|latest news|news (about|on|from)|headlines|what'?s (happening|going on) in the world|sport(s)? news|more news)\b/.test(t)) return await readNews(t);

  // ---- their messages (from the apps a helper allowed) ----
  if (/\b(any|new|my|read( me)?|check|got)\b.*\b(messages?|texts?|whatsapps?)\b|\bdid (anyone|anybody|someone) (text|message|write|send|call)\b|\bwho (texted|messaged|wrote to) me\b/.test(t)) return await readMessages(t);

  // ---- opening other apps ----
  m = t.match(/^(?:please |can you |could you )?(?:open|start|launch|go to|go into)\s+(?:the |my |up )?(.+?)(?:\s+app)?(?: for me)?(?: please)?$/);
  if (m && /^(your |the )?settings$/.test(m[1])) { renderHelper(); showScreen('helper'); await say('Here are my settings.'); return false; }
  if (m && !/\b(camera|your eyes|eyes|radio|story|diary|list|news|settings)\b/.test(m[1])) { const r = await openApp(m[1]); if (r !== 'pass') return r; }

  return 'pass';
}

// her own questions from here, answered (called from answerPending in app.js)
async function answerMore(p, said, t) {
  if (p.kind === 'x:clearList') {
    if (YES.test(t)) { S.list = []; save(); renderMore(); await say('Done. Your shopping list is empty.'); return false; }
    await say('All right, I left it as it is.'); return false;
  }
  if (p.kind === 'x:diaryWhat') {
    if (NO.test(t) && t.split(' ').length < 3) { await say('All right.'); return false; }
    await writeDiary(said); return false;
  }
  if (p.kind === 'x:newsMore') {
    if (YES.test(t) || /\bmore\b/.test(t)) return await readNews('more news');
    if (NO.test(t)) { await say('All right.'); return false; }
    return 'pass';
  }
  return 'pass';
}

// ---------------- shopping list ----------------
async function addToList(items) {
  if (!items.length) { await say('What would you like me to add?'); return false; }
  const added = [];
  for (const i of items) {
    const old = S.list.find((x) => sameItem(x.text, i));
    if (old) { old.done = false; continue; }
    S.list.push({ text: i, done: false, at: Date.now() }); added.push(i);
  }
  save(); renderMore();
  const n = S.list.filter((x) => !x.done).length;
  await say(added.length ? `I've added ${andList(added)}. That's ${n === 1 ? 'one thing' : `${n} things`} on your list.` : `${cap1(andList(items))} ${items.length > 1 ? 'are' : 'is'} already on your list.`);
  return false;
}
async function offList(items, bought) {
  const hit = [];
  for (const i of items) {
    const x = S.list.find((y) => !y.done && sameItem(y.text, i));
    if (!x) continue;
    hit.push(x.text);
    if (bought) x.done = true; else S.list = S.list.filter((y) => y !== x);
  }
  S.list = S.list.filter((x) => !x.done || Date.now() - x.at < 7 * 864e5); // ticked-off things go after a week
  save(); renderMore();
  if (!hit.length) { await say(`I couldn't find ${andList(items)} on your list.`); return false; }
  const left = S.list.filter((x) => !x.done).map((x) => x.text);
  await say(`${bought ? 'Ticked off' : 'Taken off'}: ${andList(hit)}. ${left.length ? `Still to get: ${andList(left)}.` : 'That\'s everything on your list.'}`);
  return false;
}
async function readList() {
  const left = S.list.filter((x) => !x.done).map((x) => x.text);
  await say(left.length ? `You have ${left.length === 1 ? 'one thing' : `${left.length} things`} on your shopping list: ${andList(left)}.` : 'Your shopping list is empty. Say, for example: add bread and milk to my shopping list.');
}

// ---------------- diary ----------------
async function writeDiary(text) {
  S.diary.push({ date: dayKey(), text: text.trim().replace(/^./, (c) => c.toUpperCase()), kind: 'note', at: Date.now() });
  S.diary = S.diary.slice(-400); save(); renderMore();
  await say("I've written it in your diary.");
}
async function readDiary(t) {
  const d = new Date();
  let day = null;
  if (/\byesterday\b/.test(t)) { d.setDate(d.getDate() - 1); day = dayKey(d); }
  else if (/\btoday\b/.test(t)) day = dayKey(d);
  else {
    const wd = WD.findIndex((w) => t.includes(w.toLowerCase()));
    if (wd >= 0) { do d.setDate(d.getDate() - 1); while (d.getDay() !== wd); day = dayKey(d); }
  }
  const days = [...new Set(S.diary.map((e) => e.date))].sort();
  if (!day) day = days[days.length - 1];
  const list = S.diary.filter((e) => e.date === day);
  if (!list.length) { await say(days.length ? "There's nothing in your diary for that day." : 'Your diary is empty. Say: write in my diary, and then what you want to write.'); return; }
  const [y, mo, dd] = day.split('-').map(Number), when = new Date(y, mo - 1, dd);
  const label = day === dayKey() ? 'Today' : `On ${WD[when.getDay()]} the ${ordinal(dd)} of ${MO[mo - 1]}`;
  await say(`${label} you wrote: ${list.map((e) => e.text.replace(/([^.!?])$/, '$1.')).join(' ')}`);
}
// once a day, with NVIDIA and the internet: a few lines about the day before, from what they talked about
async function autoDiary() {
  moreDefaults();
  if (!(typeof usingNvidia === 'function' && usingNvidia())) return;
  const y = new Date(Date.now() - 864e5), day = dayKey(y);
  if (S.diary.some((e) => e.date === day && e.kind === 'auto')) return;
  const said = S.turns.filter((x) => dayKey(new Date(x.at)) === day);
  if (said.length < 4) return;
  try {
    const lines = said.map((x) => `${x.role === 'her' ? 'Lyra' : who()}: ${x.text}`).join('\n').slice(-5000);
    const out = await nvChat([{ role: 'user', content: `Write 2 or 3 short, warm diary sentences, in the first person as ${who()} ("I"), about their day from this conversation with Lyra. Only what was really said; no invented names or events.\n\n${lines}` }], 220);
    if (out) { S.diary.push({ date: day, text: tidy(out).trim(), kind: 'auto', at: Date.now() }); save(); renderMore(); }
  } catch (e) { console.warn('diary', e); }
}

// ---------------- news (any RSS feed: no account) ----------------
async function httpText(url) {
  if (native && Http) {
    const r = await Http.request({ url, method: 'GET', headers: { 'User-Agent': 'LyraLocal/0.4' }, connectTimeout: 10000, readTimeout: 15000, responseType: 'text' });
    if (r.status >= 400) throw new Error(String(r.status));
    return String(r.data);
  }
  const r = await fetch(url); if (!r.ok) throw new Error(String(r.status)); return r.text();
}
const unHtml = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;|&rsquo;|&lsquo;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#\d+;/g, '').replace(/\s+/g, ' ').trim();
function parseFeed(xml) {
  const tag = (b, t) => { const m = b.match(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'i')); return m ? m[1] : ''; };
  return (String(xml).match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || [])
    .map((b) => ({ title: unHtml(tag(b, 'title')), when: Date.parse(unHtml(tag(b, 'pubDate') || tag(b, 'updated') || tag(b, 'published'))) || 0 }))
    .filter((x) => x.title);
}
let news = { feed: '', items: [], next: 0, at: 0 };
async function readNews(t) {
  if (!S.feeds.length) { await say('There are no news sources yet. Someone can add one for me in Settings.'); return false; }
  const wanted = S.feeds.find((f) => f.name.toLowerCase().split(/\s+/).some((w) => w.length > 3 && w !== 'news' && t.includes(w))) || (/\bsport/.test(t) && S.feeds.find((f) => /sport/i.test(f.name)));
  const more = /\bmore\b/.test(t) && news.items.length && !wanted;
  if (!more) {
    const f = wanted || S.feeds[0];
    try { news = { feed: f.name, items: parseFeed(await httpText(f.url)).sort((a, b) => b.when - a.when).slice(0, 15), next: 0, at: Date.now() }; }
    catch (e) { console.warn('news', e); await say("Sorry, I couldn't get the news just now. Is the internet on?"); return false; }
  }
  const batch = news.items.slice(news.next, news.next + 4);
  if (!batch.length) { await say(`That's all the news from ${news.feed} for now.`); return false; }
  news.next += batch.length;
  const words = ['First', 'Next', 'Then', 'And'];
  await say(`${more ? 'More' : 'The latest'} from ${news.feed}. ${batch.map((x, i) => `${words[i]}: ${x.title.replace(/([^.!?])$/, '$1.')}`).join(' ')}`);
  if (news.next < news.items.length) { pending = { kind: 'x:newsMore' }; await say('Would you like to hear more?'); return true; }
  return false;
}

// ---------------- moving a reminder ----------------
async function moveReminder(what, when) {
  const n = normName(what);
  let r = n ? S.reminders.find((x) => normName(x.text).includes(n) || n.split(' ').some((w) => w.length > 3 && normName(x.text).includes(w))) : null;
  if (!r && S.reminders.length === 1) r = S.reminders[0];
  if (!r) { await say(S.reminders.length ? "I'm not sure which reminder you mean. Say, for example: move my pills reminder to ten." : 'You have no reminders to move.'); return false; }
  // a daily one stays daily; "to ten" is read as "at ten"
  const daily = r.daily && !/\b(today|tomorrow|tonight|once|just)\b/.test(when) ? ' every day' : '';
  const w = parseWhen(`at ${when.replace(/^(at|for)\s+/, '')}${daily}`) || parseWhen(`${when}${daily}`);
  if (!w) { await say("Sorry, I didn't catch the new time. Say something like: move my pills reminder to nine in the morning."); return false; }
  if (native) await Notes.cancel({ notifications: [{ id: r.id }, { id: r.id + 7 }] }).catch(() => {});
  delete r.at; delete r.hour; delete r.minute;
  Object.assign(r, w); save();
  await schedule(r); renderHelper();
  await say(`Done. I'll remind you to ${yourify(r.text)} ${whenWords(r)} instead.`);
  return false;
}

// ---------------- other apps (only the ones allowed in Settings) ----------------
let installed = null;
async function appList() {
  if (!native) return [];
  if (!installed) installed = ((await Lyra.listApps().catch(() => ({ apps: [] }))).apps || []).sort((a, b) => a.name.localeCompare(b.name));
  return installed;
}
const looseName = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
async function openApp(name) {
  const q = looseName(name);
  if (!q) return 'pass';
  const ok = S.apps.find((a) => looseName(a.name) === q) || S.apps.find((a) => looseName(a.name).includes(q) || q.includes(looseName(a.name)));
  if (ok) {
    await say(`Opening ${ok.name}.`);
    try { await Lyra.openApp({ package: ok.package }); } catch { await say(`Sorry, ${ok.name} isn't on this phone any more.`); }
    return false;
  }
  const there = (await appList()).find((a) => looseName(a.name) === q || looseName(a.name).includes(q));
  if (there) { await say(`I'm not allowed to open ${there.name} yet. Someone can switch it on for me in Settings, under "Apps I can open".`); return false; }
  return 'pass'; // not an app: maybe they meant something else ("open the window")
}

// ---------------- their messages ----------------
async function readMessages(t) {
  if (!native) { await say('I can read your messages on the phone.'); return false; }
  const { granted } = await Lyra.notificationAccess().catch(() => ({ granted: false }));
  if (!granted || !S.msgApps.length) { await say('I can\'t see your messages yet. Someone needs to switch that on for me in Settings, under "Messages she reads out".'); return false; }
  const all = ((await Lyra.messages().catch(() => ({ items: [] }))).items || []).filter((x) => S.msgApps.some((a) => a.package === x.package));
  const again = /\bagain\b|\b(last|old|earlier)\b/.test(t);
  const list = (again ? all : all.filter((x) => x.at > S.msgSeen)).slice(-5);
  if (!list.length) { await say(again || !all.length ? 'There are no messages for me to read.' : "There's nothing new. Say: read my messages again, to hear the last ones."); return false; }
  S.msgSeen = Date.now(); save();
  const ago = (at) => { const m = Math.round((Date.now() - at) / 60e3); return m < 2 ? 'just now' : m < 60 ? `${m} minutes ago` : m < 120 ? 'an hour ago' : m < 1440 ? `${Math.round(m / 60)} hours ago` : 'yesterday'; };
  await say(`${list.length === 1 ? 'One message' : `${list.length} messages`}. ${list.map((x) => `From ${x.title || 'someone'} on ${x.app}, ${ago(x.at)}: ${x.text.slice(0, 300).replace(/([^.!?])$/, '$1.')}`).join(' ')}`);
  return false;
}

// ---------------- hands-free ----------------
let handsFree = false;
async function startHandsFree() {
  if (handsFree) return;
  handsFree = true;
  await say('All right, I\'ll keep listening. Just talk to me. Say "stop listening" when you want me to stop.');
  let misses = 0;
  while (handsFree) {
    while (busy && handsFree) await sleep(200);
    if (!handsFree) break;
    const said = await hear();
    if (!handsFree) break;
    if (!said) { if (++misses >= 4) { handsFree = false; toast('Tap Lyra to talk again'); break; } await sleep(document.hidden ? 1500 : 300); continue; }
    misses = 0;
    if (/\b(stop listening|stop hands[ -]?free|that'?s all|goodbye|good night|bye)\b/i.test(said)) { handsFree = false; await say(/night/i.test(said) ? `Good night, ${who()}.` : 'All right. Tap me when you want to talk.'); break; }
    await handle(said);
    await sleep(300); // let her voice fade before the microphone opens again
  }
}
function stopHandsFree() { handsFree = false; }

// ---------------- Share → Lyra (a message or a photo sent to her from another app) ----------------
async function shrink(b64, mime) {
  const img = new Image();
  await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = `data:${mime || 'image/jpeg'};base64,${b64}`; });
  const w = Math.min(1024, img.width), h = Math.round((img.height * w) / img.width);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.82).split(',')[1];
}
async function takeShared(sh) {
  if (!sh || (!sh.text && !sh.image)) return;
  while (busy) await sleep(300);
  showHome(); hush(); busy = true;
  try {
    if (sh.image) {
      let pic = null; try { pic = await shrink(sh.image, sh.mime); } catch { /* not a picture she can open */ }
      if (!pic) { await say("Sorry, I couldn't open that picture."); return; }
      await converse('Someone has shared this picture with me. What is in it?\n(Describe only what you can really see, simply. If there is writing, read it out.)', pic);
    } else {
      const text = sh.text.trim();
      const yt = text.match(/https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)[\w-]+/);
      if (yt) { await say("Someone sent you a video. I'll play it."); Lyra.openVideo({ url: yt[0] }).catch(() => Lyra.openUrl({ url: yt[0] }).catch(() => {})); return; }
      await say(`You've shared this with me${sh.subject ? `, called ${sh.subject}` : ''}. ${text.replace(/https?:\/\/\S+/g, 'a link').slice(0, 900)}`);
    }
  } finally { busy = false; }
}
function startMore() {
  moreDefaults();
  if (!native) return;
  Lyra.getShared().then(takeShared).catch(() => {});
  Lyra.addListener('shared', takeShared);
  Lyra.setMessageApps({ packages: S.msgApps.map((a) => a.package) }).catch(() => {});
}

// ---------------- Settings ----------------
function renderMore() {
  if (!$('hList')) return;
  moreDefaults();
  const hl = $('hList'); hl.replaceChildren(...S.list.map((x, i) => item(`${x.done ? '✓ ' : ''}${cap1(x.text)}`, () => { S.list.splice(i, 1); save(); renderMore(); })));
  if (!S.list.length) hl.textContent = 'Empty.';
  const hd = $('hDiary'); const days = [...S.diary].reverse().slice(0, 30);
  hd.replaceChildren(...days.map((e) => item(`${e.date}${e.kind === 'auto' ? ' (her summary)' : ''}: ${e.text}`, () => { S.diary = S.diary.filter((x) => x !== e); save(); renderMore(); })));
  if (!S.diary.length) hd.textContent = 'Empty. Say: write in my diary…';
  const hf = $('hFeeds'); hf.replaceChildren(...S.feeds.map((f, i) => item(f.name, () => { S.feeds.splice(i, 1); save(); renderMore(); })));
  if (!S.feeds.length) hf.textContent = 'No news sources.';
  $('hFeedPresets').replaceChildren(...FEED_PRESETS.filter((p) => !S.feeds.some((f) => f.url === p.url)).map((p) => {
    const b = document.createElement('button'); b.className = 'btn'; b.textContent = `+ ${p.name}`;
    b.onclick = () => { S.feeds.push(p); save(); renderMore(); }; return b;
  }));
  renderAppChoices();
}
async function renderAppChoices() {
  const apps = await appList();
  const pick = (box, chosen, onChange) => {
    if (!native) { box.textContent = 'On the phone, the apps are listed here.'; return; }
    box.replaceChildren(...apps.map((a) => {
      const l = document.createElement('label'); l.className = 'check pick';
      const c = document.createElement('input'); c.type = 'checkbox'; c.checked = chosen.some((x) => x.package === a.package);
      c.onchange = () => onChange(a, c.checked);
      l.append(c, document.createTextNode(` ${a.name}`)); return l;
    }));
  };
  pick($('hApps'), S.apps, (a, on) => { S.apps = on ? [...S.apps, a] : S.apps.filter((x) => x.package !== a.package); save(); });
  pick($('hMsgApps'), S.msgApps, (a, on) => {
    S.msgApps = on ? [...S.msgApps, a] : S.msgApps.filter((x) => x.package !== a.package); save();
    Lyra.setMessageApps({ packages: S.msgApps.map((x) => x.package) }).catch(() => {});
  });
  if (native) {
    const { granted } = await Lyra.notificationAccess().catch(() => ({ granted: false }));
    $('hMsgAccess').textContent = granted ? '✓ Lyra may read notifications' : 'Allow Lyra to read notifications';
    $('hMsgAccess').classList.toggle('go', !granted);
  }
}
function wireMore() {
  if (!$('hFeedForm')) return;
  $('hListForm').onsubmit = (e) => { e.preventDefault(); const v = $('hListText').value.trim(); if (!v) return; moreDefaults(); for (const i of splitItems(v.toLowerCase())) if (!S.list.some((x) => sameItem(x.text, i))) S.list.push({ text: i, done: false, at: Date.now() }); save(); $('hListText').value = ''; renderMore(); };
  $('hFeedForm').onsubmit = (e) => {
    e.preventDefault(); const url = $('hFeedUrl').value.trim(); if (!/^https?:\/\//.test(url)) { toast('That should start with https://'); return; }
    S.feeds.push({ name: $('hFeedName').value.trim() || new URL(url).hostname.replace(/^www\./, ''), url }); save(); $('hFeedUrl').value = ''; $('hFeedName').value = ''; renderMore();
  };
  $('hMsgAccess').onclick = async () => { if (!native) return; toast('Find Lyra in the list and switch it on, then come back'); await Lyra.askNotificationAccess().catch(() => {}); };
}
