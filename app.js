(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const store = {
    get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  };
  const session = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } },
    del(k) { try { sessionStorage.removeItem(k); } catch { /* ignore */ } },
  };

  // SHA-256 of the default access key. The key itself is not stored in the code.
  const DEFAULT_HASH = '46ec20ab4f89c48e988852534a011228ea035fbbd5c632a8a8330defc97365df';
  const DEFAULT_MODELS = 'gemini-2.5-flash, gemini-2.5-flash-lite';
  const API = 'https://generativelanguage.googleapis.com/v1beta';

  // ------------------------------------------------------------------ helpers
  function h(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else n.setAttribute(k, v);
    }
    kids.flat().forEach(c => { if (c != null && c !== false) n.append(c); });
    return n;
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function sha256(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function parseTs(value) {
    const s = String(value ?? '').trim();
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    const parts = s.split(':');
    if (parts.length < 2 || parts.length > 3 || parts.some(p => p === '' || isNaN(p))) return NaN;
    return parts.reduce((t, p) => t * 60 + parseFloat(p), 0);
  }
  function fmtTs(sec) {
    sec = Math.round(sec);
    const hh = Math.floor(sec / 3600), mm = Math.floor(sec % 3600 / 60), ss = sec % 60;
    return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
  }
  function fmtHms(sec) {
    sec = Math.floor(sec);
    return [Math.floor(sec / 3600), Math.floor(sec % 3600 / 60), sec % 60].map(n => String(n).padStart(2, '0')).join(':');
  }

  function videoId(raw) {
    let u;
    try { u = new URL(raw.trim()); } catch { return null; }
    const host = u.hostname.replace(/^(www\.|m\.|music\.)/, '');
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com') {
      if (u.pathname === '/watch') id = u.searchParams.get('v');
      else { const m = u.pathname.match(/^\/(live|shorts|embed|v)\/([^/?]+)/); if (m) id = m[2]; }
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  }

  // ------------------------------------------------------------------ elements
  const el = {
    form: $('#form'), url: $('#url'), paste: $('#pasteBtn'), duration: $('#duration'), count: $('#count'),
    from: $('#from'), to: $('#to'), submit: $('#submit'), alert: $('#alert'),
    status: $('#status'), statusMsg: $('#statusMsg'), statusHint: $('#statusHint'),
    results: $('#results'), videoMeta: $('#videoMeta'), resultCount: $('#resultCount'), copyAll: $('#copyAll'),
    notice: $('#notice'), grid: $('#grid'),
    sheet: $('#sheet'), openSettings: $('#openSettings'), sheetClose: $('#sheetClose'),
    lockView: $('#lockView'), settingsView: $('#settingsView'), accessKey: $('#accessKey'), lockErr: $('#lockErr'),
    keys: $('#keys'), toggleKeys: $('#toggleKeys'), models: $('#models'), testBtn: $('#testBtn'), saveBtn: $('#saveBtn'),
    server: $('#server'), filePick: $('#filePick'), settingsMsg: $('#settingsMsg'), newAccessKey: $('#newAccessKey'), changeKeyBtn: $('#changeKeyBtn'), lockBtn: $('#lockBtn'),
  };

  const showAlert = msg => { el.alert.textContent = msg; el.alert.classList.remove('hidden'); el.alert.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  const hideAlert = () => el.alert.classList.add('hidden');

  // ------------------------------------------------------------------ form niceties
  el.duration.value = store.get('cs_duration', '30');
  el.count.value = store.get('cs_count', '5');

  function syncChips() {
    $$('.chips[data-target]').forEach(group => {
      const input = $('#' + group.dataset.target);
      $$('button', group).forEach(b => b.classList.toggle('active', b.dataset.value === String(input.value)));
    });
  }
  $$('.chips[data-target]').forEach(group => {
    const input = $('#' + group.dataset.target);
    group.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      input.value = b.dataset.value;
      syncChips();
    });
    input.addEventListener('input', syncChips);
  });
  $$('[data-step]').forEach(b => b.addEventListener('click', () => {
    el.count.value = clamp((parseInt(el.count.value, 10) || 1) + parseInt(b.dataset.step, 10), 1, 20);
    syncChips();
  }));
  syncChips();
  let ratio = store.get('cs_ratio', '9:16');
  function syncRatio() { $$('#ratioChips button').forEach(b => b.classList.toggle('active', b.dataset.value === ratio)); }
  $('#ratioChips').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    ratio = b.dataset.value; store.set('cs_ratio', ratio); syncRatio();
    $$('.media').forEach(m => { m.classList.remove('r-9-16', 'r-1-1'); const c = ratioClass(); if (c) m.classList.add(c); });
  });
  syncRatio();
  const ratioClass = () => ratio === '9:16' ? 'r-9-16' : ratio === '1:1' ? 'r-1-1' : '';

  el.paste.addEventListener('click', async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t) { el.url.value = t.trim(); return; }
    } catch { /* permission denied */ }
    el.url.focus();
  });

  // ------------------------------------------------------------------ API settings (locked)
  const getKeys = () => (store.get('cs_keys', '') || '').split('\n').map(k => k.trim()).filter(Boolean);
  const getModels = () => (store.get('cs_models', DEFAULT_MODELS) || DEFAULT_MODELS).split(',').map(m => m.trim()).filter(Boolean);
  const currentHash = () => store.get('cs_hash', DEFAULT_HASH);
  let failedTries = 0, lockedUntil = 0;

  function showSheetView() {
    const unlocked = session.get('cs_unlocked') === '1';
    el.lockView.classList.toggle('hidden', unlocked);
    el.settingsView.classList.toggle('hidden', !unlocked);
    if (unlocked) {
      el.keys.value = getKeys().join('\n');
      el.models.value = getModels().join(', ');
      el.server.value = store.get('cs_server', '');
      el.settingsMsg.textContent = '';
    } else {
      el.accessKey.value = '';
      el.lockErr.classList.add('hidden');
    }
  }
  function openSheet() { showSheetView(); if (!el.sheet.open) el.sheet.showModal(); }

  el.openSettings.addEventListener('click', openSheet);
  el.sheetClose.addEventListener('click', () => el.sheet.close());
  el.sheet.addEventListener('click', e => { if (e.target === el.sheet) el.sheet.close(); });

  el.lockView.addEventListener('submit', async e => {
    e.preventDefault();
    const wait = Math.ceil((lockedUntil - Date.now()) / 1000);
    if (wait > 0) { el.lockErr.textContent = `Too many attempts. Try again in ${wait}s.`; el.lockErr.classList.remove('hidden'); return; }
    let ok = false;
    try { ok = (await sha256(el.accessKey.value.trim())) === currentHash(); } catch { ok = false; }
    if (ok) { failedTries = 0; session.set('cs_unlocked', '1'); showSheetView(); return; }
    failedTries += 1;
    if (failedTries >= 5) { lockedUntil = Date.now() + 30000; failedTries = 0; }
    el.lockErr.textContent = 'Wrong access key.';
    el.lockErr.classList.remove('hidden');
    el.accessKey.select();
  });

  el.toggleKeys.addEventListener('click', () => {
    const masked = el.keys.classList.toggle('mask');
    el.toggleKeys.textContent = masked ? 'Show' : 'Hide';
  });

  el.saveBtn.addEventListener('click', () => {
    const keys = el.keys.value.split('\n').map(k => k.trim()).filter(Boolean);
    const models = el.models.value.split(',').map(m => m.trim()).filter(Boolean);
    store.set('cs_keys', [...new Set(keys)].join('\n'));
    store.set('cs_server', el.server.value.trim().replace(/\/+$/, ''));
    store.set('cs_models', (models.length ? models : DEFAULT_MODELS.split(', ')).join(', '));
    el.settingsMsg.textContent = `Saved ${new Set(keys).size} key(s).`;
  });

  el.testBtn.addEventListener('click', async () => {
    const keys = el.keys.value.split('\n').map(k => k.trim()).filter(Boolean);
    if (!keys.length) { el.settingsMsg.textContent = 'Add a key first.'; return; }
    el.testBtn.disabled = true;
    const lines = [];
    for (let i = 0; i < keys.length; i++) {
      el.settingsMsg.textContent = `Testing key ${i + 1} of ${keys.length}…`;
      try {
        const res = await fetch(`${API}/models?pageSize=1`, { headers: { 'x-goog-api-key': keys[i] } });
        lines.push(`Key ${i + 1}: ${res.ok ? 'works' : res.status === 429 ? 'limit reached right now' : 'not valid'}`);
      } catch { lines.push(`Key ${i + 1}: could not connect`); }
    }
    el.settingsMsg.textContent = lines.join(' · ');
    el.testBtn.disabled = false;
  });

  el.changeKeyBtn.addEventListener('click', async () => {
    const v = el.newAccessKey.value.trim();
    if (v.length < 6) { el.settingsMsg.textContent = 'Access key must be at least 6 characters.'; return; }
    store.set('cs_hash', await sha256(v));
    el.newAccessKey.value = '';
    el.settingsMsg.textContent = 'Access key updated.';
  });

  el.lockBtn.addEventListener('click', () => { session.del('cs_unlocked'); el.sheet.close(); });

  // ------------------------------------------------------------------ Gemini
  const RESPONSE_SCHEMA = {
    type: 'ARRAY',
    items: {
      type: 'OBJECT',
      properties: {
        start: { type: 'STRING' }, title: { type: 'STRING' }, reason: { type: 'STRING' }, score: { type: 'INTEGER' },
      },
      required: ['start', 'title', 'reason', 'score'],
    },
  };

  function buildPrompt(duration, ask, win) {
    const scope = win
      ? `Only consider the part of the video between ${fmtHms(win[0])} and ${fmtHms(win[1])}. Timestamps must still be measured from the very beginning of the original video.\n\n`
      : '';
    return `You are a senior short-form video editor. Watch this video carefully (picture and audio) and pick the ${ask} best moments to turn into standalone clips.

${scope}Rules:
- Every clip is exactly ${duration} seconds long and starts at the timestamp you give. Choose the start so the whole ${duration} seconds holds one complete, self-contained moment: a hook in the first seconds, a clear payoff, and no cut-off sentences.
- Never pick the same moment twice. Starts must be at least ${duration} seconds apart.
- Prioritise the most interesting, suspenseful and tense moments (cliffhangers, build-up to a reveal, high stakes, shocking twists), then funny, emotional or high-energy ones. Skip intros, outros, sponsor reads, ads, waiting screens, long silences and idle chit-chat.
- Use HH:MM:SS timestamps measured from the beginning of the video.
- "title": a punchy title of at most 8 words. "reason": one sentence on why the moment works. "score": 1-100, how likely it is to hold viewers.
- Return ${ask} items if the video has enough good material, otherwise fewer. Return only JSON.`;
  }

  function gErr(kind, message) { const e = new Error(message); e.kind = kind; return e; }

  async function geminiRequest(key, model, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10 * 60 * 1000);
    let res;
    try {
      res = await fetch(`${API}/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch {
      throw gErr('transient', 'Network problem. Check your internet connection.');
    } finally { clearTimeout(timer); }

    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      if (!text) throw gErr('fatal', data.promptFeedback?.blockReason ? `Gemini blocked this request (${data.promptFeedback.blockReason}).` : 'Gemini returned an empty answer. Try again.');
      let arr;
      try { arr = JSON.parse(text); } catch {
        const m = text.match(/\[[\s\S]*\]/);
        try { arr = m ? JSON.parse(m[0]) : null; } catch { arr = null; }
      }
      if (!Array.isArray(arr)) throw gErr('transient', 'Gemini sent an unreadable answer.');
      return arr;
    }
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 429) throw gErr('rate', msg);
    if (res.status === 401 || res.status === 403 || /api key not valid|api_key_invalid/i.test(msg)) throw gErr('badkey', msg);
    if (res.status === 404 || (/model/i.test(msg) && /not found|not supported/i.test(msg))) throw gErr('model', msg);
    if (res.status >= 500) throw gErr('transient', msg);
    throw gErr('fatal', msg);
  }

  // Tries every key x model combination. Limit reached -> next key/model, then waits once and retries.
  async function callGemini(keys, models, body, onStatus) {
    const rateHit = new Set(), badKeys = new Set(), badModels = new Set();
    let lastRate = null;
    for (let round = 0; round < 2; round++) {
      for (const model of models) {
        if (badModels.has(model)) continue;
        for (let ki = 0; ki < keys.length; ki++) {
          const id = `${ki}|${model}`;
          if (badKeys.has(ki) || badModels.has(model) || rateHit.has(id)) continue;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              return await geminiRequest(keys[ki], model, body);
            } catch (e) {
              if (e.kind === 'rate') { rateHit.add(id); lastRate = e; onStatus(`Limit reached on key ${ki + 1} (${model}). Switching…`); break; }
              if (e.kind === 'badkey') { badKeys.add(ki); onStatus(`Key ${ki + 1} was rejected. Trying the next one…`); break; }
              if (e.kind === 'model') { badModels.add(model); onStatus(`Model ${model} is not available. Trying the next one…`); break; }
              if (e.kind === 'transient' && attempt < 2) { onStatus('Gemini is busy. Retrying…'); await sleep(3000 * (attempt + 1)); continue; }
              throw e;
            }
          }
        }
      }
      const alive = keys.some((_, ki) => !badKeys.has(ki)) && models.some(m => !badModels.has(m));
      if (!alive) break;
      if (round === 0 && rateHit.size) {
        for (let s = 30; s > 0; s--) { onStatus(`All keys are at their limit. Waiting ${s}s and trying again…`); await sleep(1000); }
        rateHit.clear();
      }
    }
    if (badKeys.size === keys.length) throw new Error('Gemini rejected your API key(s). Open API settings and check them.');
    if (lastRate) throw new Error('Gemini limit reached on every key and model. Wait a few minutes, add another key in API settings, or analyze a shorter part of the video.');
    throw new Error('Could not get an answer from Gemini. Check your model names in API settings.');
  }

  function shiftIfRelative(items, win) {
    if (!win || win[0] === 0 || !items.length) return items;
    const inside = items.filter(m => m.start >= win[0] - 5 && m.start <= win[1] + 5).length;
    if (inside >= items.length / 2) return items;
    items.forEach(m => { m.start += win[0]; });
    return items;
  }

  function selectClips(items, duration, count, win) {
    const lo = win ? win[0] : 0;
    const hi = win ? Math.max(lo, win[1] - duration) : Infinity;
    const cands = items.map(m => ({ ...m, start: Math.min(Math.max(lo, m.start), hi) })).sort((a, b) => b.score - a.score);
    const chosen = [];
    for (const c of cands) {
      if (chosen.every(x => Math.abs(c.start - x.start) >= duration)) chosen.push(c);
      if (chosen.length === count) break;
    }
    return chosen.map((c, i) => ({ id: i + 1, title: c.title || `Clip ${i + 1}`, reason: c.reason, score: c.score, start: c.start, end: c.start + duration }));
  }

  // ------------------------------------------------------------------ generate
  let wake = null, ticker = null, running = false;

  function setStatus(msg) { el.statusMsg.textContent = msg; }
  function setBusy(busy) {
    running = busy;
    el.submit.disabled = busy;
    el.submit.textContent = busy ? 'Working…' : 'Generate clips';
    el.status.classList.toggle('hidden', !busy);
    clearInterval(ticker);
    if (busy) {
      const t0 = Date.now();
      ticker = setInterval(() => {
        const s = Math.floor((Date.now() - t0) / 1000);
        el.statusHint.textContent = `Keep the app open. Long videos can take a few minutes. (${fmtTs(s)})`;
      }, 1000);
      navigator.wakeLock?.request('screen').then(w => { wake = w; }).catch(() => {});
    } else {
      try { wake?.release(); } catch { /* ignore */ }
      wake = null;
    }
  }

  el.form.addEventListener('submit', async e => {
    e.preventDefault();
    if (running) return;
    hideAlert();

    const id = videoId(el.url.value);
    const duration = parseInt(el.duration.value, 10);
    const count = parseInt(el.count.value, 10);
    if (!id) return showAlert('Please paste a valid YouTube video or livestream link.');
    if (!(duration >= 5 && duration <= 300)) return showAlert('Clip length must be between 5 and 300 seconds.');
    if (!(count >= 1 && count <= 20)) return showAlert('Number of clips must be between 1 and 20.');

    let win = null;
    if (el.from.value.trim() || el.to.value.trim()) {
      const f = el.from.value.trim() ? parseTs(el.from.value) : 0;
      const t = parseTs(el.to.value);
      if (!Number.isFinite(f) || !Number.isFinite(t)) return showAlert('Enter both From and To like 0:00 and 1:30:00.');
      if (t - f < duration * 2) return showAlert('The part you picked is too short for this clip length.');
      win = [f, t];
    }

    const keys = getKeys();
    if (!keys.length) { showAlert('Add your Gemini API key first: tap the gear icon at the top.'); return; }

    store.set('cs_duration', duration); store.set('cs_count', count);

    const url = `https://www.youtube.com/watch?v=${id}`;
    const part = { fileData: { fileUri: url } };
    if (win) part.videoMetadata = { startOffset: `${Math.floor(win[0])}s`, endOffset: `${Math.ceil(win[1])}s` };
    const ask = Math.min(count + 2, 25);
    const body = {
      contents: [{ parts: [part, { text: buildPrompt(duration, ask, win) }] }],
      generationConfig: {
        responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA,
        temperature: 0.4, mediaResolution: 'MEDIA_RESOLUTION_LOW',
      },
    };

    el.results.classList.add('hidden');
    setBusy(true);
    setStatus('Gemini is watching the video…');

    const info = { id, title: 'YouTube video', channel: '' };
    const infoReq = fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`)
      .then(r => r.ok ? r.json() : null).then(j => { if (j) { info.title = j.title; info.channel = j.author_name; } }).catch(() => {});

    try {
      const raw = await callGemini(keys, getModels(), body, setStatus);
      await infoReq;
      let items = raw.map(m => ({
        title: String(m.title || '').trim().slice(0, 90), reason: String(m.reason || '').trim().slice(0, 300),
        score: clamp(parseInt(m.score, 10) || 0, 0, 100), start: parseTs(m.start),
      })).filter(m => Number.isFinite(m.start));
      items = shiftIfRelative(items, win);
      const clips = selectClips(items, duration, count, win);
      if (!clips.length) throw new Error('Gemini could not find usable moments. Try another video or a shorter clip length.');

      const last = {
        video: info, requested: count, duration, clips,
        notice: clips.length < count ? `Gemini found ${clips.length} strong, non-overlapping moments (you asked for ${count}).` : '',
      };
      store.set('cs_last', JSON.stringify(last));
      renderResults(last);
      el.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showAlert(err.message || 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  });

  // ------------------------------------------------------------------ results
  const shortLink = (id, t) => `https://youtu.be/${id}?t=${Math.floor(t)}`;

  function renderResults(last) {
    const v = last.video;
    el.videoMeta.replaceChildren(
      h('img', { src: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, alt: '', referrerpolicy: 'no-referrer' }),
      h('div', {}, h('div', { class: 't', text: v.title }), v.channel ? h('div', { class: 's', text: v.channel }) : null),
    );
    el.resultCount.textContent = `${last.clips.length} clip${last.clips.length === 1 ? '' : 's'}`;
    el.notice.textContent = last.notice || '';
    el.notice.classList.toggle('hidden', !last.notice);
    el.grid.replaceChildren(...last.clips.map(c => clipCard(v, c)));
    el.results.classList.remove('hidden');
    el.copyAll.onclick = () => copyText(allText(last), el.copyAll, 'Copy all');
  }

  function allText(last) {
    const v = last.video;
    const lines = [v.title, `https://youtu.be/${v.id}`, ''];
    last.clips.forEach(c => {
      lines.push(`${c.id}. ${fmtTs(c.start)} - ${fmtTs(c.end)} · ${c.title} (score ${c.score})`, `   ${shortLink(v.id, c.start)}`);
    });
    return lines.join('\n');
  }

  async function copyText(text, btn, label) {
    try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied ✓'; } catch { btn.textContent = 'Copy failed'; }
    setTimeout(() => { btn.textContent = label; }, 1600);
  }

  function clipCard(v, c) {
    const media = h('div', { class: 'media ' + ratioClass() },
      h('img', { src: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }),
      h('button', { class: 'play', type: 'button', 'aria-label': 'Play clip' },
        h('span', {}, svgPlay())),
      h('span', { class: 'badge', text: `${fmtTs(c.start)} – ${fmtTs(c.end)}` }));

    const play = () => {
      const src = `https://www.youtube.com/embed/${v.id}?start=${Math.floor(c.start)}&end=${Math.ceil(c.end)}&autoplay=1&rel=0&playsinline=1&modestbranding=1&controls=0&iv_load_policy=3&fs=0&disablekb=1`;
      media.replaceChildren(h('iframe', {
        src, title: c.title, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowfullscreen: '',
        referrerpolicy: 'strict-origin-when-cross-origin',
      }));
      media.style.cursor = 'default';
    };
    media.addEventListener('click', e => { if (!media.querySelector('iframe')) { e.preventDefault(); play(); } });

    const share = h('button', { class: 'btn secondary small', type: 'button', text: navigator.share ? 'Share' : 'Copy link' });
    share.addEventListener('click', async () => {
      const link = shortLink(v.id, c.start);
      if (navigator.share) { try { await navigator.share({ title: c.title, text: c.title, url: link }); } catch { /* cancelled */ } }
      else copyText(link, share, 'Copy link');
    });

    const dl = h('button', { class: 'btn primary small', type: 'button', text: 'Download' });
    const bar = h('i'); const barWrap = h('div', { class: 'dl-bar hidden' }, bar);
    dl.addEventListener('click', async () => {
      dl.disabled = true; barWrap.classList.remove('hidden'); bar.style.width = '3%';
      try {
        const blob = await getClipBlob(v, c, p => { bar.style.width = Math.round(p * 100) + '%'; dl.textContent = Math.round(p * 100) + '%'; });
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        const a = h('a', { href: URL.createObjectURL(blob), download: `${c.title.replace(/[^\w]+/g, '_')}_${c.id}.${ext}` });
        document.body.append(a); a.click(); a.remove();
        dl.textContent = 'Downloaded ✓';
      } catch (err) { showAlert(err.message || 'Download fail ho gaya.'); dl.textContent = 'Download'; }
      dl.disabled = false; setTimeout(() => barWrap.classList.add('hidden'), 1500);
    });

    return h('article', { class: 'clip' },
      media,
      h('div', { class: 'body' },
        h('div', { class: 'meta' },
          h('span', { class: 'rank', text: `#${c.id}` }),
          h('span', { class: 'score', text: `Score ${c.score}` }),
          h('span', { text: `${c.end - c.start}s` })),
        h('h3', { text: c.title }),
        c.reason ? h('p', { class: 'reason', text: c.reason }) : null,
        h('div', { class: 'actions' },
          h('a', { class: 'btn secondary small', href: shortLink(v.id, c.start), target: '_blank', rel: 'noopener', text: 'Open in YouTube' }),
          dl, share),
        barWrap));
  }

  // ------------------------------------------------------------------ download / cut
  const SIZE = { '9:16': [720, 1280], '1:1': [720, 720], '16:9': [1280, 720] };

  async function getClipBlob(v, c, onProg) {
    const server = store.get('cs_server', '');
    if (server) {
      onProg(0.1);
      const res = await fetch(server + '/clip', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: v.id, start: c.start, end: c.end, ratio }) });
      if (!res.ok) throw new Error('Server error: ' + (await res.text().catch(() => res.status)).slice(0, 120));
      onProg(1); return res.blob();
    }
    alert('Is video ki apni file chuniye (wahi YouTube video jo aapne analyze kiya). Clip phone par hi cut hoga, clip ki length jitna time lagega. Screen on rakhna.');
    const file = await new Promise((resolve, reject) => {
      el.filePick.value = '';
      el.filePick.onchange = () => el.filePick.files[0] ? resolve(el.filePick.files[0]) : reject(new Error('File nahi chuni.'));
      el.filePick.click();
    });
    return cutLocal(file, c, onProg);
  }

  async function cutLocal(file, c, onProg) {
    const [W, H] = SIZE[ratio];
    const vid = document.createElement('video');
    vid.src = URL.createObjectURL(file); vid.playsInline = true; vid.preload = 'auto';
    await new Promise((ok, no) => { vid.onloadedmetadata = ok; vid.onerror = () => no(new Error('Ye video file khul nahi rahi.')); });
    if (c.end > vid.duration + 1) throw new Error('Ye file chhoti hai. Poori original video chuniye.');
    vid.currentTime = c.start; await new Promise(r => { vid.onseeked = r; });
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    const ac = new AudioContext(); await ac.resume();
    const dest = ac.createMediaStreamDestination();
    ac.createMediaElementSource(vid).connect(dest);
    const stream = cv.captureStream(30);
    dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
    const mime = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m));
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5e6 });
    const chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const done = new Promise(r => { rec.onstop = r; });
    rec.start(500); await vid.play();
    await new Promise(resolve => {
      const draw = () => {
        const sc = Math.max(W / vid.videoWidth, H / vid.videoHeight), w = vid.videoWidth * sc, hh = vid.videoHeight * sc;
        ctx.drawImage(vid, (W - w) / 2, (H - hh) / 2, w, hh);
        onProg(clamp((vid.currentTime - c.start) / (c.end - c.start), 0, 1));
        if (vid.currentTime >= c.end || vid.ended) return resolve();
        requestAnimationFrame(draw);
      };
      draw();
    });
    vid.pause(); rec.stop(); await done; ac.close(); URL.revokeObjectURL(vid.src);
    return new Blob(chunks, { type: mime.split(';')[0] });
  }

  function svgPlay() {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '26'); s.setAttribute('height', '26');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', 'M8 5.5v13l11-6.5z'); p.setAttribute('fill', 'currentColor');
    s.append(p);
    return s;
  }

  // ------------------------------------------------------------------ restore last results + service worker
  try {
    const last = JSON.parse(store.get('cs_last', 'null'));
    if (last && last.video && Array.isArray(last.clips) && last.clips.length) renderResults(last);
  } catch { /* ignore */ }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
