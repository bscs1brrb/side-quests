// Side Quests web app. Open source: MapLibre GL JS + OpenFreeMap/OpenStreetMap + Supabase + ntfy.
import * as maplibregl from './maplibre-gl.mjs';

const CFG = window.SQ_CONFIG || {};
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const show = (el, on = true) => { el.hidden = !on; };

const TYPES = {
  coffee: ['☕', 'Coffee'], laundry: ['👕', 'Laundry'], food: ['🍜', 'Food'], shop: ['🛍️', 'Shopping'],
  home: ['🏠', 'Chores'], ride: ['🏍️', 'Ride'], date: ['💗', 'Date'], misc: ['⭐', 'Other'],
};
const typeOf = (t) => TYPES[t] || TYPES.misc;
const RANKS = [[0, 'Rookie'], [5, 'Errand Runner'], [15, 'Reliable'], [30, 'Boyfriend Material'], [60, 'Fan Favourite'], [100, 'Legend']];
const TAG = { open: 'NEW QUEST', active: 'IN PROGRESS', review: 'NEEDS APPROVAL', done: 'PASSED' };
const START = [120.9367, 14.4297]; // Imus, Cavite until GPS answers
const NTFY = CFG.ntfyServer || 'https://ntfy.sh';

if (!CFG.supabaseUrl || CFG.supabaseUrl.includes('YOUR-PROJECT')) {
  document.body.innerHTML = '<div class="screen"><h1>SETUP NEEDED</h1><p class="mut">Put your Supabase URL and anon key in config.js.</p></div>';
  throw new Error('config.js not filled in');
}
const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);

// ───────── state ─────────
const S = {
  session: null, me: null, partner: null, couple: null,
  quests: [], rewards: [], redemptions: [], myLoc: null, partnerLoc: null,
  sel: null, filter: null, tab: 'map', prevStatus: {}, openQuest: null, msgs: [],
};
const giver = () => S.me?.role === 'giver';
const giverName = () => (giver() ? S.me : S.partner)?.name || 'She';
const playerName = () => (giver() ? S.partner : S.me)?.name || 'Player';

function km(a, b) {
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b[1] - a[1]) / 2) ** 2 + Math.cos(r(a[1])) * Math.cos(r(b[1])) * Math.sin(r(b[0] - a[0]) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
function dist(q) {
  if (!S.myLoc) return '';
  const d = km(S.myLoc, [q.lng, q.lat]);
  return d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(d < 10 ? 2 : 1)} km`;
}
function toast(t) {
  const el = $('#toast'); el.textContent = t; show(el);
  clearTimeout(toast.t); toast.t = setTimeout(() => show(el, false), 3500);
}

// ───────── notifications (ntfy) ─────────
const topicFor = (id) => `sidequests-${id}`;
function ping(title, message, questId) {
  if (!S.partner) return;
  const click = location.origin + location.pathname + (questId ? `#quest-${questId}` : '#map');
  fetch(NTFY, {
    method: 'POST',
    body: JSON.stringify({ topic: topicFor(S.partner.id), title, message, tags: ['heart'], priority: 4, click }),
  }).catch(() => {});
}

// ───────── auth ─────────
let signUp = false;
$('#authSwitch').onclick = () => {
  signUp = !signUp;
  show($('#nameRow'), signUp);
  $('#authTitle').textContent = signUp ? 'CREATE ACCOUNT' : 'SIGN IN';
  $('#authBtn').textContent = signUp ? 'Create account' : 'Start game';
  $('#authSwitch').textContent = signUp ? 'Have an account? Sign in' : 'New here? Create an account';
  $('#authMsg').textContent = '';
};
$('#authForm').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('#authBtn'); btn.disabled = true; $('#authMsg').textContent = '';
  const email = $('#aEmail').value.trim(), password = $('#aPw').value;
  const res = signUp
    ? await sb.auth.signUp({ email, password, options: { data: { name: $('#aName').value.trim() || 'Player' } } })
    : await sb.auth.signInWithPassword({ email, password });
  btn.disabled = false;
  if (res.error) $('#authMsg').textContent = res.error.message;
  else if (signUp && !res.data.session) $('#authMsg').textContent = 'Check your email to confirm, then sign in.';
};
document.addEventListener('click', (e) => { if (e.target.closest('[data-signout]')) sb.auth.signOut(); });

// ───────── pairing ─────────
document.querySelectorAll('[data-create]').forEach((b) => (b.onclick = async () => {
  b.disabled = true;
  const { error } = await sb.rpc('create_couple', { p_role: b.dataset.create });
  b.disabled = false;
  if (error) $('#pairMsg').textContent = error.message; else loadProfile();
}));
$('#joinCode').oninput = (e) => { e.target.value = e.target.value.toUpperCase(); };
$('#joinForm').onsubmit = async (e) => {
  e.preventDefault();
  const { error } = await sb.rpc('join_couple', { p_code: $('#joinCode').value });
  if (error) $('#pairMsg').textContent = error.message; else loadProfile();
};

// ───────── loading ─────────
async function loadProfile() {
  const uid = S.session?.user.id;
  if (!uid) return route();
  const { data } = await sb.from('profiles').select('*');
  S.me = (data || []).find((p) => p.id === uid) || null;
  S.partner = (data || []).find((p) => p.id !== uid) || null;
  if (S.me?.couple_id) {
    const { data: c } = await sb.from('couples').select('*').eq('id', S.me.couple_id).single();
    S.couple = c;
  } else S.couple = null;
  route();
}
async function loadQuests() {
  const { data } = await sb.from('quests').select('*').order('created_at', { ascending: false });
  S.quests = data || [];
  for (const q of S.quests) {
    const before = S.prevStatus[q.id];
    if (before && before !== 'done' && q.status === 'done' && !giver()) missionPassed(q);
    if (before === undefined && Object.keys(S.prevStatus).length && q.status === 'open' && !giver()) toast(`New quest from ${giverName()}: ${q.title}`);
    if (before && before !== 'review' && q.status === 'review' && giver()) toast(`${playerName()} sent proof for: ${q.title}`);
    S.prevStatus[q.id] = q.status;
  }
  if (!Object.keys(S.prevStatus).length) S.prevStatus.__init = 'done';
  renderAll();
}
async function loadRewards() {
  const [r, d] = await Promise.all([
    sb.from('rewards').select('*').order('cost'),
    sb.from('redemptions').select('*').order('created_at', { ascending: false }).limit(20),
  ]);
  S.rewards = r.data || []; S.redemptions = d.data || [];
  renderRewards();
}
async function loadCouple() {
  const { data } = await sb.from('couples').select('*').eq('id', S.couple.id).single();
  if (data) { S.couple = data; renderHud(); renderRewards(); }
}
async function loadPartnerLoc() {
  if (!S.partner) { S.partnerLoc = null; return drawPartner(); }
  const { data } = await sb.from('locations').select('*').eq('user_id', S.partner.id).maybeSingle();
  S.partnerLoc = data || null;
  drawPartner(); if (S.tab === 'profile') renderProfile();
}

let channel = null;
function subscribe() {
  if (channel) sb.removeChannel(channel);
  const f = `couple_id=eq.${S.couple.id}`;
  channel = sb.channel(`couple-${S.couple.id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'quests', filter: f }, loadQuests)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'rewards', filter: f }, loadRewards)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'redemptions', filter: f }, loadRewards)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'couples', filter: `id=eq.${S.couple.id}` }, loadCouple)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles', filter: f }, async () => {
      const had = !!S.partner; await loadProfile(); if (!had && S.partner) toast(`${S.partner.name} joined the game!`);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'locations', filter: f }, loadPartnerLoc)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: f }, (p) => {
      if (S.openQuest === p.new.quest_id) loadMsgs();
      else if (p.new.sender !== S.me?.id) toast(`💬 ${S.partner?.name || 'Partner'}: ${p.new.body}`);
    })
    .subscribe();
}

// ───────── routing between screens ─────────
let started = false;
function route() {
  show($('#boot'), false);
  show($('#auth'), !S.session);
  show($('#pair'), !!S.session && !S.couple);
  show($('#game'), !!S.session && !!S.couple);
  if (S.session && !S.couple) $('#pairHi').textContent = `HEY ${(S.me?.name || 'player').toUpperCase()}`;
  if (S.session && S.couple) {
    if (!started) { started = true; startGame(); } else renderAll();
  }
}
function startGame() {
  S.filter = giver() ? 'review' : 'open';
  initMap(); subscribe(); loadQuests(); loadRewards(); loadPartnerLoc(); watchGps();
  onHash();
}

// ───────── tabs / hash ─────────
function onHash() {
  const h = location.hash.slice(1);
  if (h.startsWith('quest-')) { setTab(S.tab || 'map'); openQuest(h.slice(6)); return; }
  if (!$('#sheet').hidden && S.openQuest) { show($('#sheet'), false); $('#sheetBody').innerHTML = ''; S.openQuest = null; }
  setTab(['map', 'quests', 'rewards', 'profile'].includes(h) ? h : 'map');
}
window.addEventListener('hashchange', () => { if (started) onHash(); });
function setTab(t) {
  S.tab = t;
  for (const v of ['map', 'quests', 'rewards', 'profile']) show($(`#v-${v}`), v === t);
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === t));
  if (t === 'map') map?.resize();
  renderAll();
}

// ───────── HUD ─────────
function renderHud() {
  const earned = S.quests.filter((q) => q.status === 'done').reduce((a, q) => a + q.hearts, 0);
  let i = 0; while (i < RANKS.length - 1 && earned >= RANKS[i + 1][0]) i++;
  const cur = RANKS[i], nx = RANKS[i + 1];
  $('#hHearts').textContent = S.couple?.hearts ?? 0;
  $('#hRank').textContent = `${playerName()} · ${cur[1]}`;
  $('#hNext').textContent = nx ? `${nx[0] - earned} ❤ to ${nx[1]}` : 'Max rank';
  $('#hBar').style.width = `${nx ? ((earned - cur[0]) / (nx[0] - cur[0])) * 100 : 100}%`;
  const n = S.quests.filter((q) => q.status === (giver() ? 'review' : 'open')).length;
  $('#badge').textContent = n; show($('#badge'), n > 0);
}

// ───────── quest card ─────────
function card(q, compact) {
  const [ico] = typeOf(q.type);
  return `<button class="q" data-quest="${esc(q.id)}">
    <div class="top"><div class="av">${esc(giverName()[0]?.toUpperCase() || '?')}</div>
      <div style="display:grid;gap:3px">
        <h3>${esc(q.title)} <span class="tag t-${esc(q.status)}">${TAG[q.status] || ''}</span></h3>
        <div class="rw">+${'❤'.repeat(q.hearts)}  ${esc(giverName())} will appreciate this</div>
        ${q.note && !compact ? `<div class="nt">${esc(q.note)}</div>` : ''}
      </div></div>
    <div class="meta"><span>${ico}</span><span>${esc(q.place || 'Pinned on map')}</span><span class="dist">${dist(q)}</span></div>
  </button>`;
}
document.addEventListener('click', (e) => {
  const q = e.target.closest('[data-quest]');
  if (q) { e.stopPropagation(); location.hash = `quest-${q.dataset.quest}`; }
});

// ───────── map ─────────
let map = null, meMarker = null, partnerMarker = null, placing = null;
const qMarkers = new Map();
function initMap() {
  map = new maplibregl.Map({
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/dark',
    center: START, zoom: 13, attributionControl: { compact: true },
  });
  map.on('error', (e) => {
    if (!initMap.fellBack && String(e?.error?.message || '').match(/style|fetch/i)) {
      initMap.fellBack = true; map.setStyle('https://tiles.openfreemap.org/styles/positron');
    }
  });
  map.on('click', () => { if (!placing) { S.sel = null; renderMap(); } });
  // long-press (touch) or right-click to drop a quest
  let pressT = null;
  const startPress = (e) => {
    if (!giver() || placing) return;
    clearTimeout(pressT);
    pressT = setTimeout(() => newQuestAt(e.lngLat), 550);
  };
  const cancelPress = () => clearTimeout(pressT);
  map.on('touchstart', (e) => { if (e.originalEvent.touches.length === 1) startPress(e); else cancelPress(); });
  ['touchend', 'touchmove', 'dragstart', 'zoomstart'].forEach((ev) => map.on(ev, cancelPress));
  map.on('contextmenu', (e) => { if (giver() && !placing) newQuestAt(e.lngLat); });
  map.on('move', () => { if (placing) $('#placeLbl').textContent = 'Move the map to place the quest'; });
  map.on('moveend', () => { if (placing) lookupPlace(map.getCenter()); });
}
$('#fitBtn').onclick = () => {
  const pts = S.quests.filter((q) => q.status !== 'done').map((q) => [q.lng, q.lat]);
  if (S.myLoc) pts.push(S.myLoc);
  if (S.partnerLoc) pts.push([S.partnerLoc.lng, S.partnerLoc.lat]);
  if (!pts.length) return;
  const b = new maplibregl.LngLatBounds(pts[0], pts[0]); pts.forEach((p) => b.extend(p));
  map.fitBounds(b, { padding: { top: 90, bottom: 240, left: 60, right: 70 }, maxZoom: 16, duration: 600 });
};
$('#meBtn').onclick = () => {
  if (S.myLoc) map.flyTo({ center: S.myLoc, zoom: 16 });
  else toast('Waiting for GPS… allow location for this site.');
};

function renderMap() {
  if (!map) return;
  const live = S.quests.filter((q) => q.status !== 'done');
  const ids = new Set(live.map((q) => q.id));
  for (const [id, m] of qMarkers) if (!ids.has(id)) { m.remove(); qMarkers.delete(id); }
  for (const q of live) {
    const ring = q.status === 'open' ? 'var(--pink)' : q.status === 'active' ? 'var(--cyan)' : 'var(--purple)';
    const html = `<div class="c" style="border-color:${ring};color:${ring}">${typeOf(q.type)[0]}</div>${S.myLoc ? `<div class="d">${dist(q)}</div>` : ''}`;
    let m = qMarkers.get(q.id);
    if (!m) {
      const el = document.createElement('div'); el.className = 'qpin';
      el.addEventListener('click', (e) => { e.stopPropagation(); S.sel = q.id; renderMap(); });
      m = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([q.lng, q.lat]).addTo(map);
      qMarkers.set(q.id, m);
    }
    m.setLngLat([q.lng, q.lat]);
    const el = m.getElement(); el.innerHTML = html; el.classList.toggle('on', S.sel === q.id);
    el.setAttribute('aria-label', q.title);
  }
  const sel = live.find((q) => q.id === S.sel);
  $('#mapBottom').innerHTML = placing ? '' : (sel ? card(sel, true) : (giver() ? '<button class="btn pink" id="newBtn">＋ New quest</button>' : ''));
  const nb = $('#newBtn'); if (nb) nb.onclick = startPlacing;
  const ban = $('#banner');
  if (!S.partner) { ban.innerHTML = `Waiting for your partner. Invite code: <b>${esc(S.couple?.code)}</b>`; show(ban); }
  else if (giver() && !live.length && !placing) { ban.textContent = 'Tap New quest, or long-press the map, to drop a quest pin.'; show(ban); }
  else show(ban, false);
}
function drawPartner() {
  if (!map) return;
  if (!S.partnerLoc || !S.partner) { partnerMarker?.remove(); partnerMarker = null; return; }
  if (!partnerMarker) {
    const el = document.createElement('div'); el.className = 'ppin';
    partnerMarker = new maplibregl.Marker({ element: el }).setLngLat([S.partnerLoc.lng, S.partnerLoc.lat]).addTo(map);
  }
  partnerMarker.getElement().textContent = S.partner.name[0]?.toUpperCase() || '?';
  partnerMarker.setLngLat([S.partnerLoc.lng, S.partnerLoc.lat]);
}

// ───────── GPS ─────────
let lastSent = 0, firstFix = true;
function watchGps() {
  if (!('geolocation' in navigator)) return;
  navigator.geolocation.watchPosition((p) => {
    S.myLoc = [p.coords.longitude, p.coords.latitude];
    if (!meMarker) {
      const el = document.createElement('div'); el.className = 'mepin';
      meMarker = new maplibregl.Marker({ element: el }).setLngLat(S.myLoc).addTo(map);
    } else meMarker.setLngLat(S.myLoc);
    if (firstFix) { firstFix = false; map.flyTo({ center: S.myLoc, zoom: 14 }); }
    if (S.me?.share_location && Date.now() - lastSent > 10000) {
      lastSent = Date.now();
      sb.from('locations').upsert({ user_id: S.me.id, couple_id: S.me.couple_id, lng: S.myLoc[0], lat: S.myLoc[1], updated_at: new Date().toISOString() }).then(() => {});
    }
    renderMap();
  }, () => toast('Location is off. Allow it in your browser to see distances.'), { enableHighAccuracy: true, maximumAge: 10000 });
}

// ───────── new quest ─────────
let placeName = '', geoT = null;
function startPlacing() {
  placing = true; S.sel = null;
  show($('#placing')); renderMap(); lookupPlace(map.getCenter());
}
$('#placeCancel').onclick = () => { placing = null; show($('#placing'), false); renderMap(); };
$('#placeOk').onclick = () => { const c = map.getCenter(); placing = null; show($('#placing'), false); newQuestAt(c); };
function lookupPlace(ll, cb) {
  clearTimeout(geoT);
  geoT = setTimeout(async () => {
    try {
      // OpenStreetMap Nominatim: fair use is max 1 request per second, so we wait for the map to settle
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${ll.lat}&lon=${ll.lng}&accept-language=en`);
      const j = await r.json(); const a = j.address || {};
      placeName = [j.name, a.road].filter((x, i, arr) => x && arr.indexOf(x) === i).join(', ') || a.neighbourhood || a.suburb || a.city || a.town || '';
    } catch { placeName = ''; }
    if (placing) $('#placeLbl').textContent = placeName ? `📍 ${placeName}` : 'Move the map to place the quest';
    cb?.(placeName);
  }, 1100);
}
function newQuestAt(ll) {
  let type = 'coffee', hearts = 2;
  openSheet(`
    <h2 class="pinkT">NEW QUEST</h2>
    <div class="mini" id="miniNew"></div>
    <label>Objective<input id="nqT" maxlength="60" placeholder="Bring her coffee"></label>
    <label>Message<input id="nqN" maxlength="120" placeholder="Iced americano please. I'm so sleepy"></label>
    <label>Quest type</label><div class="types" id="nqTypes"></div>
    <label>Location<input id="nqP" maxlength="60" placeholder="Looking up the street…"></label>
    <label>Reward</label><div class="hearts" id="nqH"></div>
    <p class="warn" id="nqErr"></p>
    <button class="btn pink" id="nqGo">Post quest</button>`);
  miniMap('miniNew', [ll.lng, ll.lat]);
  const drawT = () => {
    $('#nqTypes').innerHTML = Object.entries(TYPES).map(([k, [i, l]]) => `<button type="button" data-t="${k}" class="${k === type ? 'on' : ''}"><span>${i}</span>${l}</button>`).join('');
    $('#nqH').innerHTML = [1, 2, 3, 4, 5].map((n) => `<button type="button" data-h="${n}" class="${n <= hearts ? 'on' : ''}" aria-label="${n} hearts">❤️</button>`).join('');
  };
  drawT();
  $('#nqTypes').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) { type = b.dataset.t; drawT(); } };
  $('#nqH').onclick = (e) => { const b = e.target.closest('[data-h]'); if (b) { hearts = +b.dataset.h; drawT(); } };
  let edited = false; $('#nqP').oninput = () => { edited = true; };
  lookupPlace(ll, (name) => { const p = $('#nqP'); if (p && !edited) { p.value = name; p.placeholder = 'Hudson Street'; } });
  $('#nqGo').onclick = async () => {
    const title = $('#nqT').value.trim(); if (!title) return ($('#nqErr').textContent = 'Give the quest an objective.');
    $('#nqGo').disabled = true;
    const note = $('#nqN').value.trim();
    const { data, error } = await sb.from('quests').insert({
      couple_id: S.me.couple_id, created_by: S.me.id, title, note, type, place: $('#nqP').value.trim(),
      lat: ll.lat, lng: ll.lng, hearts,
    }).select('id').single();
    $('#nqGo').disabled = false;
    if (error) return ($('#nqErr').textContent = error.message);
    ping(`New quest from ${S.me.name} 💗`, note ? `${title} — ${note}` : title, data.id);
    closeSheet(); S.sel = data.id; loadQuests();
  };
}
function miniMap(id, center) {
  const m = new maplibregl.Map({ container: id, style: initMap.fellBack ? 'https://tiles.openfreemap.org/styles/positron' : 'https://tiles.openfreemap.org/styles/dark', center, zoom: 15, interactive: false, attributionControl: false });
  const el = document.createElement('div'); el.className = 'qpin'; el.innerHTML = '<div class="c" style="color:var(--pink)">📍</div>';
  new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(center).addTo(m);
  return m;
}

// ───────── sheet ─────────
function openSheet(html) { $('#sheetBody').innerHTML = html; show($('#sheet')); $('#sheet').scrollTop = 0; }
function closeSheet() {
  show($('#sheet'), false); $('#sheetBody').innerHTML = ''; S.openQuest = null;
  if (location.hash.startsWith('#quest-')) history.replaceState(null, '', `#${S.tab}`);
}
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet' || e.target.closest('[data-close]')) closeSheet(); });

// ───────── quest detail ─────────
async function openQuest(id) {
  const q = S.quests.find((x) => x.id === id);
  if (!q) { await loadQuests(); if (!S.quests.find((x) => x.id === id)) return toast('That quest is gone.'); }
  S.openQuest = id; S.msgs = [];
  renderQuest(true); loadMsgs();
}
async function loadMsgs() {
  if (!S.openQuest) return;
  const { data } = await sb.from('messages').select('*').eq('quest_id', S.openQuest).order('created_at');
  S.msgs = data || []; renderChat();
}
let proofCache = {};
async function renderQuest(fresh) {
  const q = S.quests.find((x) => x.id === S.openQuest); if (!q) return closeSheet();
  const g = giver(), st = q.status;
  let acts = '';
  if (!g && st === 'open') acts += '<button class="btn pink" data-act="accept">⚔️ Accept quest</button>';
  if (!g && st === 'active') acts += `<label class="btn cyan" style="cursor:pointer">📸 Snap photo proof<input type="file" accept="image/*" capture="environment" id="proofIn" hidden></label><button class="btn ghost" data-act="abandon">Abandon</button>`;
  if (!g && st === 'review') acts += `<p class="cyanT" style="margin:0">Proof sent. Waiting for ${esc(giverName())} to approve…</p>`;
  if (g && st === 'review') acts += `<button class="btn pink" data-act="approve">✅ Approve  +${q.hearts} ❤</button><button class="btn ghost" data-act="redo">Not good enough, redo it</button>`;
  if (g && st !== 'done') acts += '<button class="btn ghost" data-act="cancel">✕ Cancel quest</button>';
  if (st !== 'done') acts += `<a class="btn ghost" href="geo:${q.lat},${q.lng}?q=${q.lat},${q.lng}(${encodeURIComponent(q.title)})">🧭 Directions</a>`;
  const html = `
    ${card(q)}
    <div class="mini" id="miniQ"></div>
    <div id="proofBox"></div>
    <div style="display:grid;gap:10px" id="acts">${acts}</div>
    <h2>QUEST CHAT</h2>
    <div class="chat" id="chat"></div>
    <form class="compose" id="compose"><input id="msgIn" maxlength="500" placeholder="Message ${esc(S.partner?.name || '')}" autocomplete="off"><button class="btn pink">SEND</button></form>`;
  if (fresh || $('#sheet').hidden) { openSheet(html); miniMap('miniQ', [q.lng, q.lat]); }
  else {
    $('#sheetBody .q').outerHTML = card(q);
    $('#acts').innerHTML = acts;
  }
  $('#sheetBody .q').removeAttribute('data-quest');
  // proof photo
  if (q.proof_path) {
    const url = proofCache[q.proof_path] || (await sb.storage.from('proofs').createSignedUrl(q.proof_path, 3600)).data?.signedUrl;
    if (url) { proofCache[q.proof_path] = url; $('#proofBox').innerHTML = `<label>PHOTO PROOF</label><img class="proof" alt="Photo proof" src="${esc(url)}">`; }
  } else if ($('#proofBox')) $('#proofBox').innerHTML = '';
  const pin = $('#proofIn'); if (pin) pin.onchange = () => uploadProof(q, pin.files[0]);
  $('#acts').onclick = (e) => { const b = e.target.closest('[data-act]'); if (b) act(q, b.dataset.act, b); };
  $('#compose').onsubmit = sendMsg;
  renderChat();
}
function renderChat() {
  const c = $('#chat'); if (!c) return;
  c.innerHTML = S.msgs.length
    ? S.msgs.map((m) => `<div class="msg ${m.sender === S.me.id ? 'me' : 'them'}">${esc(m.body)}<small>${new Date(m.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small></div>`).join('')
    : '<p class="mut" style="font-size:13px">No messages yet. Ask questions, send updates, beg for more hearts.</p>';
}
async function sendMsg(e) {
  e.preventDefault();
  const inp = $('#msgIn'), body = inp.value.trim(); if (!body) return;
  inp.value = '';
  const q = S.quests.find((x) => x.id === S.openQuest);
  const { error } = await sb.from('messages').insert({ quest_id: q.id, couple_id: q.couple_id, sender: S.me.id, body });
  if (error) { inp.value = body; return toast(error.message); }
  ping(`${S.me.name} · ${q.title}`, body, q.id); loadMsgs();
}
async function setStatus(q, status, extra = {}) {
  const { error } = await sb.from('quests').update({ status, ...extra }).eq('id', q.id);
  if (error) throw error;
  await loadQuests();
}
async function act(q, a, btn) {
  btn.disabled = true;
  try {
    if (a === 'accept') { await setStatus(q, 'active'); ping(`${S.me.name} accepted a quest`, q.title, q.id); }
    if (a === 'abandon') { await setStatus(q, 'open'); ping(`${S.me.name} abandoned a quest`, q.title, q.id); }
    if (a === 'redo') { await setStatus(q, 'active'); ping(`${S.me.name} wants a redo`, q.title, q.id); }
    if (a === 'approve') {
      const { error } = await sb.rpc('approve_quest', { p_id: q.id }); if (error) throw error;
      ping('MISSION PASSED', `${q.title}  +${q.hearts} ❤`, q.id); await loadQuests(); loadCouple();
    }
    if (a === 'cancel') {
      if (btn.dataset.sure !== '1') { btn.dataset.sure = '1'; btn.textContent = 'Tap again to cancel this quest'; btn.disabled = false; return; }
      await sb.from('quests').delete().eq('id', q.id); closeSheet(); loadQuests(); return;
    }
    renderQuest();
  } catch (e) { toast(e.message || String(e)); btn.disabled = false; }
}
async function uploadProof(q, file) {
  if (!file) return;
  toast('Uploading proof…');
  try {
    const blob = await shrink(file);
    const path = `${q.couple_id}/${q.id}-${Date.now()}.jpg`;
    const up = await sb.storage.from('proofs').upload(path, blob, { contentType: 'image/jpeg' });
    if (up.error) throw up.error;
    await setStatus(q, 'review', { proof_path: path });
    ping(`${S.me.name} completed: ${q.title}`, 'Check the photo proof and approve it 👀', q.id);
    toast('Proof sent!'); renderQuest();
  } catch (e) { toast(e.message || 'Upload failed'); }
}
function shrink(file) { // resize to max 1280px JPEG so uploads stay small
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1280 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k;
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? res(b) : rej(new Error('Could not read photo'))), 'image/jpeg', 0.75);
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => rej(new Error('Could not read photo'));
    img.src = URL.createObjectURL(file);
  });
}

// ───────── mission passed ─────────
function missionPassed(q) {
  $('#passedT').textContent = q.title;
  $('#passedH').textContent = `+${q.hearts} ❤  ${giverName()} appreciates this`;
  show($('#passed')); navigator.vibrate?.([80, 60, 80, 60, 200]);
}
$('#passedOk').onclick = () => show($('#passed'), false);

// ───────── quests tab ─────────
function renderQuests() {
  const F = [['open', 'New'], ['active', 'In progress'], ['review', 'Approval'], ['done', 'Passed']];
  const list = S.quests.filter((q) => q.status === S.filter);
  const empty = { open: giver() ? 'No open quests. Post one!' : 'No new quests. Enjoy the peace while it lasts.', active: 'Nothing in progress.', review: giver() ? 'No proofs to check.' : 'Nothing waiting for approval.', done: 'No passed quests yet.' };
  $('#v-quests').innerHTML = `
    <div class="head"><h1 style="font-size:34px">${giver() ? 'YOUR QUESTS' : 'QUEST LOG'}</h1>${giver() ? '<button class="btn pink" id="qNew">＋ New</button>' : ''}</div>
    <div class="filters">${F.map(([k, t]) => { const n = S.quests.filter((q) => q.status === k).length; return `<button data-f="${k}" class="${S.filter === k ? 'on' : ''}">${t}${n ? ` ${n}` : ''}</button>`; }).join('')}</div>
    ${list.length ? list.map((q) => card(q)).join('') : `<div class="empty">${empty[S.filter]}</div>`}`;
  $('#v-quests .filters').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { S.filter = b.dataset.f; renderQuests(); } };
  const n = $('#qNew'); if (n) n.onclick = () => { location.hash = 'map'; setTimeout(startPlacing, 50); };
}

// ───────── rewards tab ─────────
function renderRewards() {
  if (S.tab !== 'rewards') return;
  const h = S.couple?.hearts ?? 0;
  $('#v-rewards').innerHTML = `
    <h1 style="font-size:34px">REWARDS SHOP</h1>
    <p class="mut">${giver() ? `${esc(S.partner?.name || 'Your player')} has ${h} hearts to spend. Add rewards they can buy.` : `You have ${h} hearts to spend.`}</p>
    <div class="grid">${S.rewards.map((r) => `<div class="rw-c"><strong>${esc(r.title)}</strong><span class="cost">❤ ${r.cost} hearts</span>
      ${giver() ? `<button class="btn ghost" data-rdel="${esc(r.id)}">Remove</button>` : `<button class="btn pink" data-buy="${esc(r.id)}" ${h < r.cost ? 'disabled' : ''}>Redeem</button>`}</div>`).join('')}</div>
    ${giver() ? `<form class="card" id="addR"><h2 class="cyanT">ADD A REWARD</h2><input id="rT" maxlength="50" placeholder="I pick the movie"><div class="row"><input id="rC" type="number" min="1" max="99" value="5" style="width:90px"><span class="mut">hearts</span><button class="btn pink" style="width:auto">Add</button></div></form>` : ''}
    ${S.redemptions.length ? `<h2>REDEEMED</h2>${S.redemptions.map((d) => `<div class="hist">🎁<span>${esc(d.title)}</span><small>${new Date(d.created_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}</small></div>`).join('')}` : ''}`;
  $('#v-rewards').onclick = async (e) => {
    const buy = e.target.closest('[data-buy]'), del = e.target.closest('[data-rdel]');
    if (buy) {
      const r = S.rewards.find((x) => x.id === buy.dataset.buy); buy.disabled = true;
      const { error } = await sb.rpc('redeem_reward', { p_id: r.id });
      if (error) { toast(error.message); buy.disabled = false; return; }
      ping(`${S.me.name} redeemed a reward`, `${r.title} (${r.cost} ❤)`); toast(`Unlocked: ${r.title} 😎`); loadCouple(); loadRewards();
    }
    if (del) {
      if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = 'Tap again'; return; }
      await sb.from('rewards').delete().eq('id', del.dataset.rdel); loadRewards();
    }
  };
  const f = $('#addR');
  if (f) f.onsubmit = async (e) => {
    e.preventDefault(); const title = $('#rT').value.trim(); if (!title) return;
    const cost = Math.max(1, Math.min(99, parseInt($('#rC').value, 10) || 1));
    const { error } = await sb.from('rewards').insert({ couple_id: S.couple.id, title, cost });
    if (error) toast(error.message); else loadRewards();
  };
}

// ───────── profile tab ─────────
function renderProfile() {
  if (S.tab !== 'profile') return;
  const done = S.quests.filter((q) => q.status === 'done');
  const topic = topicFor(S.me.id);
  const ntfyHost = NTFY.replace(/^https?:\/\//, '');
  $('#v-profile').innerHTML = `
    <h1 style="font-size:34px">PROFILE</h1>
    <form class="card" id="nameF"><label>Your name<input id="pName" maxlength="16" value="${esc(S.me.name)}"></label><button class="btn ghost">Save name</button>
      <p class="mut">Role: <b class="pinkT">${giver() ? 'Quest giver' : 'Player'}</b><br>Partner: <b>${S.partner ? esc(S.partner.name) : `not joined yet, code <span class="cyanT">${esc(S.couple.code)}</span>`}</b></p></form>
    <div class="card"><div class="switch"><div><strong>Share my live location</strong><span class="mut" style="font-size:13px">${esc(S.partner?.name || 'Your partner')} sees your dot on the map while the app is open. Turning it off deletes your last location.</span></div>
      <input type="checkbox" class="tog" id="shareT" ${S.me.share_location ? 'checked' : ''} aria-label="Share my live location"></div>
      <p class="mut" style="font-size:13px">${esc(S.partner?.name || 'Partner')}: ${S.partnerLoc ? `sharing, last seen ${new Date(S.partnerLoc.updated_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'not sharing'}</p></div>
    <div class="card"><strong>Get notifications</strong>
      <p class="mut" style="font-size:13px">Alerts come through ntfy, a free open-source notification app. Install it, then tap Subscribe (or add this topic in ntfy by hand).</p>
      <div class="topic">${esc(topic)}</div>
      <a class="btn cyan" href="ntfy://${esc(ntfyHost)}/${esc(topic)}">🔔 Subscribe in ntfy</a>
      <a class="btn ghost" href="https://f-droid.org/packages/io.heckel.ntfy/" target="_blank" rel="noopener">Get ntfy (F-Droid)</a></div>
    <div class="card"><strong>Stats</strong><p class="mut">${done.length} quests passed · ${done.reduce((a, q) => a + q.hearts, 0)} hearts earned all time</p></div>
    <button class="btn ghost" data-signout>Sign out</button>
    <p class="mut" style="font-size:12px;text-align:center">Open source · Map © OpenStreetMap contributors, OpenFreeMap, OpenMapTiles</p>`;
  $('#nameF').onsubmit = async (e) => {
    e.preventDefault(); const name = $('#pName').value.trim(); if (!name) return;
    await sb.from('profiles').update({ name }).eq('id', S.me.id); toast('Saved'); loadProfile();
  };
  $('#shareT').onchange = async (e) => {
    const on = e.target.checked;
    await sb.from('profiles').update({ share_location: on }).eq('id', S.me.id);
    if (!on) await sb.from('locations').delete().eq('user_id', S.me.id);
    else if (S.myLoc) await sb.from('locations').upsert({ user_id: S.me.id, couple_id: S.me.couple_id, lng: S.myLoc[0], lat: S.myLoc[1], updated_at: new Date().toISOString() });
    else toast('Allow location for this site so your dot can be shared.');
    loadProfile();
  };
}

function renderAll() {
  if (!started) return;
  renderHud(); renderMap(); drawPartner();
  if (S.tab === 'quests') renderQuests();
  if (S.tab === 'rewards') renderRewards();
  if (S.tab === 'profile') renderProfile();
  if (S.openQuest && !$('#sheet').hidden) renderQuest();
}

// ───────── boot ─────────
sb.auth.getSession().then(({ data }) => { S.session = data.session; loadProfile(); });
sb.auth.onAuthStateChange((ev, session) => {
  const was = S.session?.user.id; S.session = session;
  if (!session) { if (started) location.reload(); else route(); }
  else if (session.user.id !== was) loadProfile();
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
