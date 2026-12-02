/* Strikes — personal live lightning map.
 * Lightning data © Blitzortung.org contributors (private / entertainment use only).
 * Plain JS, no build step. */
'use strict';
(() => {
  // ---------------------------------------------------------------- config
  const SERVERS = ['wss://ws1.blitzortung.org', 'wss://ws7.blitzortung.org', 'wss://ws8.blitzortung.org'];
  const MIN = 60e3;
  const MAX_AGE = 60 * MIN;          // strikes fade out over an hour
  const KEEP_RADIUS_MI = 300;        // strikes kept around home
  const NEAR_CAP = 4000;             // max strikes kept near home
  const FAR_CAP = 4000;              // max extra strikes kept in worldwide mode
  const PULSE_MS = 1600;
  const STALE_MS = 90e3;             // no messages for this long => reconnect (global quiet spells can last ~30 s)
  const CONNECT_TIMEOUT_MS = 15e3;
  const DEFAULT_HOME = { lat: 34.3, lon: -111.8, label: 'Central Arizona', source: 'default' };
  const DEBUG = /[?&]debug\b/.test(location.search);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  // ---------------------------------------------------------------- storage (never required to work)
  const store = {
    get(k, fallback) { try { const v = localStorage.getItem('strikes.' + k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(k, v) { try { localStorage.setItem('strikes.' + k, JSON.stringify(v)); } catch { /* private mode, quota, etc. */ } },
    del(k) { try { localStorage.removeItem('strikes.' + k); } catch { /* ignore */ } },
  };

  // ---------------------------------------------------------------- Blitzortung LZW-style decoder
  function decode(b) {
    const e = {};
    const d = b.split('');
    let c = d[0];
    let f = c;
    const g = [c];
    const h = 256;
    let o = h;
    for (let i = 1; i < d.length; i++) {
      let a = d[i].charCodeAt(0);
      a = h > a ? d[i] : (e[a] ? e[a] : f + c);
      g.push(a);
      c = a.charAt(0);
      e[o] = f + c;
      o++;
      f = a;
    }
    return g.join('');
  }

  // ---------------------------------------------------------------- geo helpers
  const R_MI = 3958.8;
  const rad = (x) => x * Math.PI / 180;
  function distMi(lat1, lon1, lat2, lon2) {
    const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function bearing(lat1, lon1, lat2, lon2) {
    const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
    const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const compass = (deg) => COMPASS[Math.round(deg / 45) % 8];

  // ---------------------------------------------------------------- formatting
  const fmtMi = (d) => (d < 10 ? d.toFixed(1) : Math.round(d).toString()) + ' mi';
  function fmtAgo(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 45) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return m + ' min ago';
    return '1 h ago';
  }
  const fmtClock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const fmtInt = (n) => n.toLocaleString();

  // ---------------------------------------------------------------- state
  let home = store.get('home', null);
  const homeIsDefault = !home;
  if (!home || !isFinite(home.lat) || !isFinite(home.lon)) home = { ...DEFAULT_HOME };
  let worldwide = !!store.get('worldwide', false);
  let alertsOn = !!store.get('alerts', false);

  let near = [];   // strikes within KEEP_RADIUS_MI of home: {lat, lon, t, rx, d}
  let far = [];    // worldwide mode only: strikes in/near the visible map
  const worldMinutes = new Map(); // minute -> strike count (worldwide)
  let sessionStart = 0;           // when the first message of this page load arrived
  let lastMsg = store.get('lastMsg', 0); // last time any message arrived (persists across launches)
  let gap = store.get('gap', null);       // {from, to} most recent data gap
  let stormWasClose = false;
  let lastAlertAt = 0;
  let viewBounds = null;
  let selected = null;     // strike shown in the details card
  let selectedOthers = 0;  // other strikes within the same tap

  // ---------------------------------------------------------------- DOM
  const $ = (id) => document.getElementById(id);
  const el = {
    sheet: $('sheet'), status: $('status'), statusText: $('status-text'),
    locBtn: $('btn-loc'), locLabel: $('loc-label'),
    storm: $('storm'), stormText: $('storm-text'),
    nearestValue: $('nearest-value'), nearestSub: $('nearest-sub'),
    trend: $('trend'), trendArrow: $('trend-arrow'), trendText: $('trend-text'),
    empty: $('empty'), emptySub: $('empty-sub'),
    c10: $('c10'), c25: $('c25'), c50: $('c50'), gap: $('gap'),
    btnWorld: $('btn-world'), btnAlert: $('btn-alert'), btnHome: $('btn-home'), btnInfo: $('btn-info'),
    pickBanner: $('pick-banner'), pickCancel: $('pick-cancel'),
    locDialog: $('loc-dialog'), locGps: $('loc-gps'), locPick: $('loc-pick'), locQ: $('loc-q'),
    locSearch: $('loc-search'), locResults: $('loc-results'), locMsg: $('loc-msg'), locReset: $('loc-reset'),
    infoDialog: $('info-dialog'),
    detail: $('detail'), detailClose: $('detail-close'), detailMain: $('detail-main'), detailTime: $('detail-time'),
    detailFacts: $('detail-facts'), detailMore: $('detail-more'),
  };

  // ---------------------------------------------------------------- map
  const map = L.map('map', { zoomControl: false, worldCopyJump: true, minZoom: 2, maxZoom: 13 });
  // OpenStreetMap standard tiles, darkened with a CSS filter (see .dark-tiles in styles.css).
  // CARTO's dark basemap now requires an API key; OSM needs none for light personal use.
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    className: 'dark-tiles',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  map.attributionControl.addAttribution('Lightning data &copy; <a href="https://www.blitzortung.org/">Blitzortung.org</a> contributors');

  function sheetHeight() {
    return window.innerWidth >= 600 ? 0 : el.sheet.getBoundingClientRect().height;
  }
  // Center `latlng` in the part of the map not covered by the bottom sheet.
  function centerOn(lat, lon, zoom) {
    map.setView([lat, lon], zoom, { animate: false });
    const off = sheetHeight() / 2;
    if (off) map.panBy([0, off], { animate: false });
  }

  // Bottom-sheet height drives where Leaflet's attribution sits.
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--sheet-h', el.sheet.getBoundingClientRect().height + 'px');
  }).observe(el.sheet);

  // ---------------------------------------------------------------- canvas strike layer
  const canvas = document.createElement('canvas');
  canvas.className = 'strike-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  map.getContainer().appendChild(canvas);
  const ctx = canvas.getContext('2d');
  let cw = 0, ch = 0, dpr = 1;

  function resizeCanvas() {
    const s = map.getSize();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cw = s.x; ch = s.y;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    canvas.style.width = cw + 'px';
    canvas.style.height = ch + 'px';
    requestDraw();
  }

  // Color ramp by age fraction: white -> yellow -> orange -> red -> gone.
  const STOPS = [
    [0.00, 255, 255, 255, 1.0],
    [0.05, 255, 236, 110, 1.0],
    [0.25, 255, 160, 40, 0.95],
    [0.50, 238, 56, 36, 0.85],
    [0.80, 170, 20, 20, 0.5],
    [1.00, 120, 10, 10, 0.0],
  ];
  const NB = 60; // one color bucket per minute
  const COLORS = Array.from({ length: NB }, (_, i) => {
    const x = (i + 0.5) / NB;
    let k = 0;
    while (k < STOPS.length - 2 && x > STOPS[k + 1][0]) k++;
    const [x0, r0, g0, b0, a0] = STOPS[k], [x1, r1, g1, b1, a1] = STOPS[k + 1];
    const u = (x - x0) / (x1 - x0);
    const m = (p, q) => p + (q - p) * u;
    return `rgba(${Math.round(m(r0, r1))},${Math.round(m(g0, g1))},${Math.round(m(b0, b1))},${m(a0, a1).toFixed(3)})`;
  });
  const buckets = Array.from({ length: NB }, () => []);

  let drawQueued = false;
  function requestDraw() {
    if (!drawQueued) { drawQueued = true; requestAnimationFrame(frame); }
  }
  function frame() {
    drawQueued = false;
    if (draw(Date.now())) requestDraw(); // keep animating while pulses are running
  }

  function draw(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const z = map.getZoom();
    const worldPx = 256 * Math.pow(2, z);
    const base = z <= 3 ? 1.6 : z <= 5 ? 2.2 : z <= 8 ? 3 : 3.6;
    const pad = 30;
    for (const b of buckets) b.length = 0;

    const pulses = [];
    const lists = worldwide ? [far, near] : [near];
    for (const list of lists) {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        const age = now - s.t;
        if (age >= MAX_AGE) continue;
        const p = map.latLngToContainerPoint([s.lat, s.lon]);
        // Draw on whichever world copy is on screen (matters when zoomed out).
        for (let k = -1; k <= 1; k++) {
          const x = p.x + k * worldPx;
          if (x < -pad || x > cw + pad || p.y < -pad || p.y > ch + pad) continue;
          buckets[Math.min(NB - 1, Math.floor(age / MIN))].push(x, p.y);
          if (now - s.rx < PULSE_MS) pulses.push(x, p.y, now - s.rx);
          if (worldPx >= cw) break;
        }
      }
    }

    drawRings();

    // Oldest first so fresh strikes land on top.
    for (let bi = NB - 1; bi >= 0; bi--) {
      const pts = buckets[bi];
      if (!pts.length) continue;
      const r = bi < 2 ? base * 1.35 : base;
      ctx.fillStyle = COLORS[bi];
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        ctx.moveTo(pts[i] + r, pts[i + 1]);
        ctx.arc(pts[i], pts[i + 1], r, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    drawSelected(now);
    drawHome();

    if (!pulses.length || reduceMotion.matches) return false;
    ctx.lineWidth = 2;
    for (let i = 0; i < pulses.length; i += 3) {
      const k = pulses[i + 2] / PULSE_MS;
      ctx.strokeStyle = `rgba(255,255,255,${(1 - k).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(pulses[i], pulses[i + 1], base + 2 + k * 18, 0, Math.PI * 2);
      ctx.stroke();
    }
    return true;
  }

  function ringPx(center, miles) {
    const north = map.latLngToContainerPoint([home.lat + miles / 69.05, home.lon]);
    return Math.abs(center.y - north.y);
  }
  function drawRings() {
    const c = map.latLngToContainerPoint([home.lat, home.lon]);
    if (stormWasClose) {
      ctx.fillStyle = 'rgba(255,60,40,0.12)';
      ctx.beginPath(); ctx.arc(c.x, c.y, ringPx(c, 10), 0, Math.PI * 2); ctx.fill();
    }
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 1.5;
    ctx.font = '600 12px -apple-system, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const mi of [10, 25, 50]) {
      const r = ringPx(c, mi);
      if (r < 6) continue;
      ctx.strokeStyle = mi === 10 && stormWasClose ? 'rgba(255,90,79,0.9)' : 'rgba(76,195,255,0.55)';
      ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, Math.PI * 2); ctx.stroke();
      if (r > 28) {
        const label = mi + ' mi';
        const w = ctx.measureText(label).width + 8;
        ctx.fillStyle = 'rgba(11,13,18,0.75)';
        ctx.fillRect(c.x - w / 2, c.y - r - 8, w, 16);
        ctx.fillStyle = 'rgba(200,232,255,0.95)';
        ctx.fillText(label, c.x, c.y - r);
      }
    }
    ctx.restore();
  }
  function drawSelected(now) {
    if (!selected || now - selected.t >= MAX_AGE) return;
    const c = map.latLngToContainerPoint([home.lat, home.lon]);
    const p = map.latLngToContainerPoint([selected.lat, selected.lon]);
    ctx.save();
    ctx.setLineDash([2, 5]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#4cc3ff';
    ctx.beginPath(); ctx.arc(p.x, p.y, 11, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
  function drawHome() {
    const c = map.latLngToContainerPoint([home.lat, home.lon]);
    ctx.beginPath(); ctx.arc(c.x, c.y, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#4cc3ff'; ctx.fill();
    ctx.lineWidth = 2.5; ctx.strokeStyle = '#ffffff'; ctx.stroke();
  }

  map.on('move', requestDraw);
  map.on('resize', resizeCanvas);
  map.on('zoomanim', () => canvas.classList.add('zooming'));
  map.on('zoomend', () => { canvas.classList.remove('zooming'); requestDraw(); });
  map.on('moveend', () => { viewBounds = map.getBounds().pad(0.25); });

  // ---------------------------------------------------------------- strike store
  function inView(lat, lon) {
    if (!viewBounds) return false;
    return viewBounds.contains([lat, lon]) || viewBounds.contains([lat, lon + 360]) || viewBounds.contains([lat, lon - 360]);
  }

  function addStrike(lat, lon, t, rx, n = 0) {
    const d = distMi(home.lat, home.lon, lat, lon);
    const s = { lat, lon, t, rx, d, n }; // n = number of detecting stations
    if (d <= KEEP_RADIUS_MI) {
      near.push(s);
      if (near.length > NEAR_CAP * 1.25) prune();
      return s;
    }
    if (worldwide && inView(lat, lon)) {
      far.push(s);
      if (far.length > FAR_CAP * 1.25) prune();
    }
    return s;
  }

  // Over the cap, drop the oldest strikes beyond 50 mi first so nearby ones survive.
  function capNear(list) {
    let excess = list.length - NEAR_CAP;
    if (excess <= 0) return list;
    const out = [];
    for (const s of list) {
      if (excess > 0 && s.d > 50) { excess--; continue; }
      out.push(s);
    }
    return excess > 0 ? out.slice(excess) : out;
  }

  function prune() {
    const cutoff = Date.now() - MAX_AGE;
    near = capNear(near.filter((s) => s.t >= cutoff));
    if (worldwide) {
      far = far.filter((s) => s.t >= cutoff && inView(s.lat, s.lon));
      if (far.length > FAR_CAP) far = far.slice(far.length - FAR_CAP);
    } else {
      far = [];
    }
    const minNow = Math.floor(Date.now() / MIN);
    for (const k of worldMinutes.keys()) if (k < minNow - 60) worldMinutes.delete(k);
  }

  function rebucketForHome() {
    const all = near.concat(far);
    near = []; far = [];
    for (const s of all) addStrike(s.lat, s.lon, s.t, s.rx, s.n);
    if (selected && !near.includes(selected) && !far.includes(selected)) selectStrike(null);
    prune();
  }

  function saveCache() {
    const cutoff = Date.now() - MAX_AGE;
    store.set('cache', near.filter((s) => s.t >= cutoff).map((s) => [+s.lat.toFixed(4), +s.lon.toFixed(4), s.t, s.n, s.rx]));
    store.set('lastMsg', lastMsg);
  }
  function loadCache() {
    const cutoff = Date.now() - MAX_AGE;
    const arr = store.get('cache', []);
    if (!Array.isArray(arr)) return;
    for (const r of arr) {
      if (Array.isArray(r) && r[2] >= cutoff) addStrike(r[0], r[1], r[2], 0, r[3] || 0);
    }
  }

  // ---------------------------------------------------------------- message handling
  let debugLogged = 0;
  function handleMessage(raw) {
    if (typeof raw !== 'string') return;
    let obj;
    try { obj = JSON.parse(decode(raw)); } catch (err) {
      if (DEBUG) console.warn('[strikes] decode/parse failed', err, raw.slice(0, 80));
      return;
    }
    if (DEBUG && debugLogged < 3) { debugLogged++; console.log('[strikes] decoded message', obj); }
    const lat = Number(obj.lat), lon = Number(obj.lon);
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    const now = Date.now();
    // `time` is nanoseconds since the epoch; precision loss in a JS number is far below 1 ms.
    let t = Number(obj.time) / 1e6;
    if (!isFinite(t) || t < now - MAX_AGE) t = now;
    t = Math.min(t, now); // device clock behind the network: treat as "now"

    const minute = Math.floor(now / MIN);
    worldMinutes.set(minute, (worldMinutes.get(minute) || 0) + 1);

    const s = addStrike(lat, lon, t, now, Array.isArray(obj.sig) ? obj.sig.length : 0);
    if (s.d <= 10) maybeAlert(s);
    if (s.d <= KEEP_RADIUS_MI || worldwide) requestDraw();
    scheduleUi();
  }

  // ---------------------------------------------------------------- websocket with failover + backoff
  const servers = SERVERS.slice().sort(() => Math.random() - 0.5);
  let serverIdx = 0;
  let ws = null;
  let attempt = 0;
  let reconnectTimer = 0;
  let reconnectAt = 0;
  let connectStarted = 0;
  let gotData = false;
  let paused = document.hidden;

  function setStatus(kind, text) {
    el.status.className = 'status ' + kind;
    el.statusText.textContent = text;
  }

  function connect() {
    clearTimeout(reconnectTimer);
    reconnectAt = 0;
    if (ws || paused) return;
    if (!navigator.onLine) { setStatus('down', 'Offline — waiting for network'); return; }
    const url = servers[serverIdx % servers.length];
    setStatus('connecting', 'Connecting…');
    let sock;
    try { sock = new WebSocket(url); } catch { serverIdx++; scheduleReconnect(); return; }
    ws = sock;
    gotData = false;
    connectStarted = Date.now();
    sock.onopen = () => { if (ws === sock) sock.send(JSON.stringify({ a: 111 })); };
    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      const now = Date.now();
      if (!gotData) {
        gotData = true;
        attempt = 0;
        if (!sessionStart) sessionStart = now;
        if (lastMsg && now - lastMsg > 20e3) { gap = { from: lastMsg, to: now }; store.set('gap', gap); }
        if (DEBUG) console.log('[strikes] live via', url);
        lastMsg = now;
        updateStatus();
      }
      lastMsg = now;
      handleMessage(ev.data);
    };
    sock.onerror = () => { /* onclose follows */ };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      serverIdx++; // fail over to the next server
      if (!paused) scheduleReconnect();
    };
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    const delay = Math.min(30e3, 1000 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
    attempt = Math.min(attempt + 1, 6);
    reconnectAt = Date.now() + delay;
    reconnectTimer = setTimeout(connect, delay);
    updateStatus();
  }

  function disconnect() {
    clearTimeout(reconnectTimer);
    reconnectAt = 0;
    if (ws) { const s = ws; ws = null; try { s.close(1000); } catch { /* ignore */ } }
  }

  function updateStatus() {
    if (paused) return setStatus('paused', 'Paused');
    if (!navigator.onLine) return setStatus('down', 'Offline — waiting for network');
    if (reconnectAt) return setStatus('down', `Reconnecting in ${Math.max(1, Math.ceil((reconnectAt - Date.now()) / 1000))}s…`);
    if (ws && gotData) {
      const host = new URL(servers[serverIdx % servers.length]).hostname.split('.')[0];
      const perMin = worldMinutes.get(Math.floor(Date.now() / MIN) - 1) || 0;
      return setStatus('live', `Live · ${host}${perMin ? ` · ${fmtInt(perMin)}/min worldwide` : ''}`);
    }
    setStatus('connecting', 'Connecting…');
  }

  // Watchdog: stuck handshakes and silent sockets.
  setInterval(() => {
    if (!ws || paused) return;
    const now = Date.now();
    const stuck = !gotData && now - connectStarted > CONNECT_TIMEOUT_MS;
    const silent = gotData && now - lastMsg > STALE_MS;
    if (stuck || silent) {
      if (DEBUG) console.log('[strikes] watchdog reconnect', { stuck, silent });
      const s = ws; ws = null;
      try { s.close(); } catch { /* ignore */ }
      serverIdx++;
      scheduleReconnect();
    }
  }, 5e3);

  function pause() {
    if (paused) return;
    paused = true;
    disconnect();
    saveCache();
    updateStatus();
  }
  function resume() {
    if (!paused) return;
    paused = false;
    attempt = 0;
    prune();
    requestDraw();
    connect();
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? pause() : resume()));
  window.addEventListener('pagehide', saveCache);
  window.addEventListener('online', () => { attempt = 0; if (!ws) connect(); });
  window.addEventListener('offline', () => { disconnect(); updateStatus(); });

  // ---------------------------------------------------------------- stats + bottom sheet
  let uiQueued = false;
  function scheduleUi() {
    if (uiQueued) return;
    uiQueued = true;
    setTimeout(() => { uiQueued = false; updateUi(); }, 250);
  }

  function computeTrend(now) {
    // Nearest distance per minute over the last 15 min (strikes within 100 mi), then a linear fit.
    const best = new Array(15).fill(Infinity);
    for (const s of near) {
      const age = now - s.t;
      if (age >= 15 * MIN || s.d > 100) continue;
      const b = Math.floor(age / MIN);
      if (s.d < best[b]) best[b] = s.d;
    }
    const xs = [], ys = [];
    best.forEach((d, i) => { if (d < Infinity) { xs.push(-i); ys.push(d); } });
    if (xs.length < 3 || Math.max(...xs) - Math.min(...xs) < 5) return null;
    const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
    let num = 0, den = 0;
    for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
    const change15 = (num / den) * 15; // miles over 15 minutes
    if (change15 < -3) return { kind: 'approaching', arrow: '↓', text: 'Approaching' };
    if (change15 > 3) return { kind: 'away', arrow: '↑', text: 'Moving away' };
    return { kind: 'steady', arrow: '→', text: 'Steady' };
  }

  function updateUi() {
    const now = Date.now();
    let c10 = 0, c25 = 0, c50 = 0, within50hour = 0;
    let nearest15 = null, nearest60 = null, lastClose = null;
    for (const s of near) {
      const age = now - s.t;
      if (age >= MAX_AGE) continue;
      if (s.d <= 50) within50hour++;
      if (!nearest60 || s.d < nearest60.d) nearest60 = s;
      if (age < 15 * MIN) {
        if (!nearest15 || s.d < nearest15.d) nearest15 = s;
        if (s.d <= 50) { c50++; if (s.d <= 25) { c25++; if (s.d <= 10) c10++; } }
      }
      if (s.d <= 10 && age < 30 * MIN && (!lastClose || s.t > lastClose.t)) lastClose = s;
    }

    el.c10.textContent = fmtInt(c10);
    el.c25.textContent = fmtInt(c25);
    el.c50.textContent = fmtInt(c50);

    // Storm close (30-30 rule)
    const close = !!lastClose;
    if (close) {
      const clearIn = Math.max(0, lastClose.t + 30 * MIN - now);
      const m = Math.ceil(clearIn / MIN);
      el.stormText.textContent =
        `Lightning ${fmtMi(lastClose.d)} ${compass(bearing(home.lat, home.lon, lastClose.lat, lastClose.lon))}, ${fmtAgo(now - lastClose.t)}. ` +
        `Stay indoors until 30 min after the last strike within 10 mi (~${m} min).`;
    }
    el.storm.hidden = !close;
    if (close !== stormWasClose) {
      stormWasClose = close;
      document.title = close ? '⚡ Storm close · Strikes' : 'Strikes';
      requestDraw();
    }

    // Nearest / empty state
    const empty = within50hour === 0;
    el.sheet.classList.toggle('is-empty', empty);
    el.empty.hidden = !empty;
    el.sheet.querySelector('.counts').hidden = empty;
    if (empty) {
      const parts = [];
      if (nearest60) {
        parts.push(`Nearest: ${fmtMi(nearest60.d)} ${compass(bearing(home.lat, home.lon, nearest60.lat, nearest60.lon))}, ${fmtAgo(now - nearest60.t)}.`);
      }
      parts.push(worldwideSummary(now));
      el.emptySub.textContent = parts.join(' ');
      el.trend.hidden = true;
    } else {
      const n = nearest15 || nearest60;
      el.nearestValue.textContent = `${fmtMi(n.d)} ${compass(bearing(home.lat, home.lon, n.lat, n.lon))}`;
      el.nearestSub.textContent = `${fmtAgo(now - n.t)}${nearest15 ? '' : ' · none in last 15 min'}`;
      const tr = computeTrend(now);
      el.trend.hidden = !tr;
      if (tr) {
        el.trend.className = 'trend ' + tr.kind;
        el.trendArrow.textContent = tr.arrow;
        el.trendText.textContent = tr.text;
        el.trend.setAttribute('aria-label', 'Trend: ' + tr.text);
      }
    }

    // Data gap notice (background, network loss, app relaunch)
    if (gap && now - gap.to < MAX_AGE) {
      el.gap.hidden = false;
      el.gap.textContent = `No data ${fmtClock(gap.from)}–${fmtClock(gap.to)} (app in background or offline). Strikes from then are missing.`;
    } else {
      el.gap.hidden = true;
    }

    updateStatus();
  }

  function worldwideSummary(now) {
    const minNow = Math.floor(now / MIN);
    let total = 0;
    for (const [k, v] of worldMinutes) if (k > minNow - 60) total += v;
    if (!sessionStart) return 'Waiting for live data…';
    const span = now - sessionStart;
    if (span < 59 * MIN) {
      const m = Math.max(1, Math.round(span / MIN));
      return `${fmtInt(total)} strikes worldwide in the last ${m} min, so the feed is working.`;
    }
    return `${fmtInt(total)} strikes worldwide in the last hour, so the feed is working.`;
  }

  setInterval(() => { if (!paused) { updateUi(); if (selected) renderDetail(); } }, 1000);
  setInterval(() => { if (!paused) { prune(); requestDraw(); } }, 4000);
  setInterval(() => { if (!paused) saveCache(); }, 60e3);

  // ---------------------------------------------------------------- alerts (only while open)
  let audioCtx = null;
  function beep(times) {
    if (!audioCtx) return;
    try {
      audioCtx.resume();
      const t0 = audioCtx.currentTime;
      for (let i = 0; i < times; i++) {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine';
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, t0 + i * 0.3);
        g.gain.exponentialRampToValueAtTime(0.4, t0 + i * 0.3 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.3 + 0.22);
        o.connect(g).connect(audioCtx.destination);
        o.start(t0 + i * 0.3);
        o.stop(t0 + i * 0.3 + 0.25);
      }
    } catch { /* ignore */ }
  }
  function maybeAlert(s) {
    if (!alertsOn || document.hidden) return;
    const now = Date.now();
    if (now - s.t > 5 * MIN || now - lastAlertAt < 2 * MIN) return;
    lastAlertAt = now;
    if (navigator.vibrate) navigator.vibrate([250, 120, 250]);
    beep(3);
  }
  function setAlerts(on) {
    alertsOn = on;
    store.set('alerts', on);
    el.btnAlert.setAttribute('aria-pressed', String(on));
    el.btnAlert.setAttribute('aria-label', on ? 'Storm-close alerts on' : 'Alert me when a storm is close');
  }
  el.btnAlert.addEventListener('click', () => {
    const on = !alertsOn;
    if (on) {
      // Audio must be unlocked by a user gesture (iOS).
      try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); } catch { audioCtx = null; }
      beep(1);
      if (navigator.vibrate) navigator.vibrate(40);
    }
    setAlerts(on);
  });
  // Re-unlock audio after a reload on the first tap anywhere.
  document.addEventListener('pointerdown', () => {
    if (alertsOn && !audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch { /* ignore */ } }
  }, { once: true });

  // ---------------------------------------------------------------- worldwide toggle
  function setWorldwide(on, moveMap) {
    worldwide = on;
    store.set('worldwide', on);
    el.btnWorld.setAttribute('aria-pressed', String(on));
    el.btnWorld.setAttribute('aria-label', on ? 'Showing worldwide strikes; tap for near me only' : 'Show worldwide strikes');
    if (!on) far = [];
    if (moveMap) centerOn(home.lat, home.lon, on ? 2 : 8);
    viewBounds = map.getBounds().pad(0.25);
    requestDraw();
  }
  el.btnWorld.addEventListener('click', () => setWorldwide(!worldwide, true));
  el.btnHome.addEventListener('click', () => centerOn(home.lat, home.lon, worldwide ? Math.max(map.getZoom(), 3) : 8));
  el.btnInfo.addEventListener('click', () => el.infoDialog.showModal());

  // ---------------------------------------------------------------- tap a strike for details
  const TAP_RADIUS_PX = 22; // ~44px touch target

  function strikeAt(point) {
    const now = Date.now();
    const z = map.getZoom();
    const worldPx = 256 * Math.pow(2, z);
    let best = null, bestD = Infinity, hits = 0;
    for (const list of worldwide ? [far, near] : [near]) {
      for (const s of list) {
        if (now - s.t >= MAX_AGE) continue;
        const p = map.latLngToContainerPoint([s.lat, s.lon]);
        let dx = p.x - point.x;
        dx -= Math.round(dx / worldPx) * worldPx; // nearest world copy
        const dist = Math.hypot(dx, p.y - point.y);
        if (dist > TAP_RADIUS_PX) continue;
        hits++;
        if (dist < bestD - 0.5 || (Math.abs(dist - bestD) <= 0.5 && s.t > best.t)) { best = s; bestD = dist; }
      }
    }
    return { strike: best, others: Math.max(0, hits - 1) };
  }

  function selectStrike(s, others = 0) {
    selected = s;
    selectedOthers = others;
    el.detail.hidden = !s;
    el.sheet.classList.toggle('is-detail', !!s);
    if (s) {
      renderDetail();
      // Once the sheet has resized, make sure the strike isn't hidden behind it or the buttons.
      requestAnimationFrame(() => {
        if (selected !== s) return;
        map.panInside([s.lat, s.lon], { paddingTopLeft: [24, 24], paddingBottomRight: [80, sheetHeight() + 24] });
      });
    }
    requestDraw();
  }

  function renderDetail() {
    const s = selected;
    const now = Date.now();
    if (!s || now - s.t >= MAX_AGE) { selectStrike(null); return; }
    const d = distMi(home.lat, home.lon, s.lat, s.lon);
    el.detailMain.textContent = `${fmtMi(d)} ${compass(bearing(home.lat, home.lon, s.lat, s.lon))} of you`;
    const time = new Date(s.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    el.detailTime.textContent = `${time} · ${fmtAgo(now - s.t)}`;
    el.detailFacts.textContent = [
      s.n ? `${s.n} detector stations` : '',
      s.rx ? `arrived ${Math.max(0, Math.round((s.rx - s.t) / 1000))} s after the strike` : '',
      coordLabel(s.lat, s.lon),
    ].filter(Boolean).join(' · ');
    el.detailMore.textContent = selectedOthers
      ? `+${selectedOthers} more strike${selectedOthers === 1 ? '' : 's'} at this spot. Zoom in to pick another.`
      : '';
  }

  map.on('click', (e) => {
    if (!el.pickBanner.hidden) return; // choosing a home location
    const { strike, others } = strikeAt(e.containerPoint);
    selectStrike(strike, others);
  });
  el.detailClose.addEventListener('click', () => selectStrike(null));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected) selectStrike(null); });

  // ---------------------------------------------------------------- location
  function renderHomeLabel() {
    el.locLabel.textContent = home.source === 'default' ? 'Central AZ · set location' : home.label;
    el.locBtn.classList.toggle('needs-set', home.source === 'default');
  }
  function setHome(h, { recenter = true } = {}) {
    home = { lat: +(+h.lat).toFixed(4), lon: +(+h.lon).toFixed(4), label: h.label, source: h.source };
    if (h.source === 'default') store.del('home'); else store.set('home', home);
    renderHomeLabel();
    rebucketForHome();
    stormWasClose = false;
    if (recenter) centerOn(home.lat, home.lon, worldwide ? Math.max(map.getZoom(), 3) : 8);
    requestDraw();
    updateUi();
  }
  const coordLabel = (lat, lon) => `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;

  function useGps({ silent = false } = {}) {
    if (!('geolocation' in navigator)) { if (!silent) el.locMsg.textContent = 'Location is not available in this browser.'; return; }
    if (!silent) el.locMsg.textContent = 'Getting your location…';
    navigator.geolocation.getCurrentPosition((pos) => {
      setHome({ lat: pos.coords.latitude, lon: pos.coords.longitude, label: 'My location', source: 'gps' }, { recenter: !silent });
      if (!silent) { el.locMsg.textContent = ''; el.locDialog.close(); }
    }, (err) => {
      if (silent) return;
      el.locMsg.textContent = err.code === 1
        ? 'Location permission was denied. Search for a city or tap the map instead.'
        : 'Couldn’t get your location. Try again, search for a city, or tap the map.';
    }, { enableHighAccuracy: false, timeout: 15e3, maximumAge: 5 * MIN });
  }

  function startPick() {
    el.locDialog.close();
    el.pickBanner.hidden = false;
    map.getContainer().style.cursor = 'crosshair';
    map.once('click', onPick);
  }
  function endPick() {
    el.pickBanner.hidden = true;
    map.getContainer().style.cursor = '';
    map.off('click', onPick);
  }
  function onPick(e) {
    const ll = e.latlng.wrap();
    endPick();
    setHome({ lat: ll.lat, lon: ll.lng, label: coordLabel(ll.lat, ll.lng), source: 'pick' }, { recenter: false });
  }

  async function searchCity() {
    const q = el.locQ.value.trim();
    el.locResults.replaceChildren();
    if (!q) return;
    el.locMsg.textContent = 'Searching…';
    try {
      const url = 'https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=' + encodeURIComponent(q);
      const res = await fetch(url, { referrerPolicy: 'no-referrer', credentials: 'omit' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const results = (data.results || []).filter((r) => isFinite(r.latitude) && isFinite(r.longitude));
      el.locMsg.textContent = results.length ? '' : 'No places found. Try a different spelling.';
      for (const r of results) {
        const li = document.createElement('li');
        const b = document.createElement('button');
        b.type = 'button';
        const name = document.createElement('strong');
        name.textContent = r.name;
        const where = document.createElement('small');
        where.textContent = ' ' + [r.admin1, r.country_code].filter(Boolean).join(', ');
        b.append(name, where);
        b.addEventListener('click', () => {
          setHome({ lat: r.latitude, lon: r.longitude, label: r.admin1 && r.country_code === 'US' ? `${r.name}, ${abbrevState(r.admin1)}` : r.name, source: 'city' });
          el.locDialog.close();
        });
        li.append(b);
        el.locResults.append(li);
      }
    } catch {
      el.locMsg.textContent = 'Search failed. Check your connection or tap the map instead.';
    }
  }
  function abbrevState(s) { return s === 'Arizona' ? 'AZ' : s; }

  el.locBtn.addEventListener('click', () => { el.locMsg.textContent = ''; el.locDialog.showModal(); });
  el.locGps.addEventListener('click', () => useGps());
  el.locPick.addEventListener('click', startPick);
  el.pickCancel.addEventListener('click', endPick);
  el.locSearch.addEventListener('click', searchCity);
  el.locQ.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchCity(); } });
  el.locReset.addEventListener('click', () => { setHome(DEFAULT_HOME); el.locDialog.close(); });
  for (const d of [el.locDialog, el.infoDialog]) {
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); }); // tap backdrop to close
  }

  // ---------------------------------------------------------------- boot
  renderHomeLabel();
  setAlerts(alertsOn);
  el.btnWorld.setAttribute('aria-pressed', String(worldwide));
  resizeCanvas();
  centerOn(home.lat, home.lon, worldwide ? 3 : 8);
  viewBounds = map.getBounds().pad(0.25);
  loadCache();
  updateUi();
  if (!paused) connect(); else updateStatus();

  // Refresh a GPS-based home quietly if permission was already granted.
  if (home.source === 'gps' && navigator.permissions) {
    navigator.permissions.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') useGps({ silent: true }); }).catch(() => {});
  }
  if (homeIsDefault && DEBUG) console.log('[strikes] using default home (central Arizona)');

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  if (DEBUG) {
    window.__strikes = {
      decode,
      state: () => ({
        near: near.length, far: far.length, worldwide, home,
        connected: !!ws && gotData, server: servers[serverIdx % servers.length],
        worldLastHour: [...worldMinutes.values()].reduce((a, b) => a + b, 0),
        status: el.statusText.textContent,
      }),
      onScreen: () => near.filter((s) => Date.now() - s.t < MAX_AGE).map((s) => { const pt = map.latLngToContainerPoint([s.lat, s.lon]); return { x: pt.x, y: pt.y, n: s.n, rx: s.rx }; }),
      tapAt: (lat, lon) => { const pt = map.latLngToContainerPoint([lat, lon]); map.fire('click', { latlng: L.latLng(lat, lon), containerPoint: pt }); return !!selected; },
      inject: (lat, lon, agoMin = 0) => { addStrike(lat, lon, Date.now() - agoMin * MIN, Date.now()); requestDraw(); updateUi(); },
    };
  }
})();
