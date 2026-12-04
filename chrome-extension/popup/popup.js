const STORAGE_KEYS = ['lang', 'script', 'serverBase'];
const DEFAULT_SERVER = 'https://meow-lang.vercel.app';

let activeTabId = null;
let activeVideoId = null;

function extractVideoId(rawUrl) {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (!host.endsWith('youtube.com')) return null;
    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (['shorts', 'live', 'embed'].includes(parts[0]) && /^[a-zA-Z0-9_-]{11}$/.test(parts[1] || '')) {
      return parts[1];
    }
  } catch {
    return null;
  }
  return null;
}

function getSelectedValue(name, fallback) {
  const checked = document.querySelector(`input[name="${name}"]:checked`);
  return checked ? checked.value : fallback;
}

function setSelectedValue(name, value) {
  const target = document.querySelector(`input[name="${name}"][value="${CSS.escape(value)}"]`);
  if (target) target.checked = true;
}

function syncChineseScriptVisibility() {
  const isZh = getSelectedValue('lang', 'en') === 'zh';
  const box = document.getElementById('zh-script-box');
  box.hidden = !isZh;
}

function showStatus(text, tone = '') {
  const el = document.getElementById('status-msg');
  el.textContent = text;
  el.className = `status-box${tone ? ` ${tone}` : ''}`;
  el.hidden = false;
}

function parseTimedTextXml(xmlText) {
  if (!xmlText || !xmlText.includes('<')) return [];
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  const items = [];

  for (const node of doc.querySelectorAll('text')) {
    const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    items.push({
      start: Number.parseFloat(node.getAttribute('start') || '0') || 0,
      duration: Number.parseFloat(node.getAttribute('dur') || '2.5') || 2.5,
      text,
    });
  }
  if (items.length > 0) return items;

  for (const node of doc.querySelectorAll('p')) {
    const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const startMs = Number.parseFloat(node.getAttribute('t') || '0') || 0;
    const durMs = Number.parseFloat(node.getAttribute('d') || '2500') || 2500;
    items.push({
      start: startMs / 1000,
      duration: durMs / 1000,
      text,
    });
  }
  return items;
}

/* Self-contained function executed inside the active YouTube tab (MAIN world). */
async function extractCaptionsInYouTubeTab(videoId, targetLang) {
  const VARIANTS = {
    es: ['es', 'es-419', 'es-mx', 'es-es', 'es-co'],
    fr: ['fr', 'fr-ca', 'fr-fr'],
    en: ['en', 'en-gb', 'en-us', 'en-au', 'en-ca'],
    zh: ['zh-hans', 'zh-cn', 'zh', 'zh-sg', 'zh-hant', 'zh-tw', 'zh-hk'],
  };
  const wanted = VARIANTS[targetLang] || [targetLang];

  function findBestTrack(renderer) {
    const tracks = Array.isArray(renderer?.captionTracks) ? renderer.captionTracks : [];
    if (!tracks.length) return null;

    const manual = tracks.filter((t) => t.kind !== 'asr');
    const asr = tracks.filter((t) => t.kind === 'asr');

    for (const pool of [manual, asr]) {
      for (const code of wanted) {
        const hit = pool.find((t) => (t.languageCode || '').toLowerCase() === code);
        if (hit?.baseUrl) return { baseUrl: hit.baseUrl, tlang: '' };
      }
      const prefixHit = pool.find((t) => (t.languageCode || '').toLowerCase().split('-')[0] === targetLang);
      if (prefixHit?.baseUrl) return { baseUrl: prefixHit.baseUrl, tlang: '' };
    }

    const transLangs = Array.isArray(renderer?.translationLanguages) ? renderer.translationLanguages : [];
    const targetTrans = wanted
      .map((code) => transLangs.find((tl) => (tl.languageCode || '').toLowerCase() === code)?.languageCode)
      .find(Boolean);

    if (targetTrans) {
      const translatable = tracks
        .filter((t) => t.baseUrl && (t.isTranslatable || transLangs.length > 0))
        .sort((a, b) => {
          const genDiff = (a.kind === 'asr' ? 1 : 0) - (b.kind === 'asr' ? 1 : 0);
          if (genDiff !== 0) return genDiff;
          const aEn = (a.languageCode || '').toLowerCase().startsWith('en') ? 0 : 1;
          const bEn = (b.languageCode || '').toLowerCase().startsWith('en') ? 0 : 1;
          return aEn - bEn;
        });
      if (translatable[0]) {
        return { baseUrl: translatable[0].baseUrl, tlang: targetTrans };
      }
    }

    const fallback = manual[0] || asr[0];
    return fallback?.baseUrl ? { baseUrl: fallback.baseUrl, tlang: '' } : null;
  }

  function parseTimestampSec(ts) {
    const parts = (ts || '').trim().split(':').map((n) => Number.parseInt(n, 10));
    if (!parts.length || parts.some(Number.isNaN)) return 0;
    return parts.reduce((acc, val) => acc * 60 + val, 0);
  }

  async function extractFromTranscriptPanel() {
    const expandedSelector =
      'ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"] transcript-segment-view-model, ' +
      'ytd-engagement-panel-section-list-renderer[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"] ytd-transcript-segment-renderer';

    let nodes = Array.from(document.querySelectorAll(expandedSelector));
    let openedByUs = false;

    if (!nodes.length) {
      let openBtn = document.querySelector('ytd-video-description-transcript-section-renderer button');
      if (!openBtn) {
        document.querySelector('#description-inline-expander #expand, tp-yt-paper-button#expand')?.click();
        for (let i = 0; i < 8; i++) {
          await new Promise((r) => setTimeout(r, 80));
          openBtn = document.querySelector('ytd-video-description-transcript-section-renderer button');
          if (openBtn) break;
        }
      }
      if (!openBtn) return [];

      openBtn.click();
      openedByUs = true;
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 120));
        nodes = Array.from(document.querySelectorAll(expandedSelector));
        if (nodes.length > 0) break;
      }
    }

    const raw = [];
    for (const el of nodes) {
      const ts = el.querySelector('.ytwTranscriptSegmentViewModelTimestamp, .segment-timestamp')?.textContent || '0:00';
      const txt = el.querySelector('.ytAttributedStringHost, span[role="text"], .segment-text')?.textContent || '';
      const cleanTxt = txt.replace(/\s+/g, ' ').trim();
      if (!cleanTxt) continue;
      raw.push({ start: parseTimestampSec(ts), text: cleanTxt });
    }

    if (openedByUs && nodes[0]) {
      const panel = nodes[0].closest('ytd-engagement-panel-section-list-renderer');
      panel?.querySelector('#visibility-button button')?.click();
    }

    return raw.map((row, idx) => {
      const nextStart = idx + 1 < raw.length ? raw[idx + 1].start : row.start + 4.0;
      const duration = Math.max(1.2, Math.min(12.0, Number((nextStart - row.start).toFixed(2))));
      return { start: row.start, duration, text: row.text };
    });
  }

  function readRendererFrom(resp) {
    if (!resp || resp?.videoDetails?.videoId !== videoId) return null;
    const renderer = resp?.captions?.playerCaptionsTracklistRenderer;
    return Array.isArray(renderer?.captionTracks) && renderer.captionTracks.length ? renderer : null;
  }

  let renderer = null;
  try {
    const playerEl = document.getElementById('movie_player');
    if (playerEl && typeof playerEl.getPlayerResponse === 'function') {
      renderer = readRendererFrom(playerEl.getPlayerResponse());
    }
    if (!renderer && typeof window !== 'undefined' && window.ytInitialPlayerResponse) {
      renderer = readRendererFrom(window.ytInitialPlayerResponse);
    }
  } catch {
    renderer = null;
  }

  if (!renderer) {
    let apiKey = '';
    let clientVersion = '2.20261202.10.00';
    try {
      apiKey = window.ytcfg?.get?.('INNERTUBE_API_KEY') || '';
      clientVersion = window.ytcfg?.get?.('INNERTUBE_CLIENT_VERSION') || clientVersion;
    } catch {
      apiKey = '';
    }
    if (!apiKey) {
      const m = document.documentElement.innerHTML.match(/"INNERTUBE_API_KEY":\s*"([a-zA-Z0-9_-]+)"/);
      apiKey = m ? m[1] : '';
    }
    if (!apiKey) {
      try {
        const htmlRes = await fetch(`/watch?v=${encodeURIComponent(videoId)}`, { credentials: 'include' });
        const html = await htmlRes.text();
        const m = html.match(/"INNERTUBE_API_KEY":\s*"([a-zA-Z0-9_-]+)"/);
        apiKey = m ? m[1] : '';
      } catch {
        apiKey = '';
      }
    }
    if (apiKey) {
      const clients = [
        { clientName: 'WEB', clientVersion },
        { clientName: 'ANDROID', clientVersion: '20.10.38' },
      ];
      for (const client of clients) {
        try {
          const res = await fetch(`/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ context: { client }, videoId }),
          });
          if (!res.ok) continue;
          const json = await res.json();
          const candidate = json?.captions?.playerCaptionsTracklistRenderer;
          if (Array.isArray(candidate?.captionTracks) && candidate.captionTracks.length) {
            renderer = candidate;
            break;
          }
        } catch {
          /* try next client */
        }
      }
    }
  }

  const picked = renderer ? findBestTrack(renderer) : null;
  const tracksCount = renderer?.captionTracks?.length || 0;

  if (picked?.baseUrl && !picked.baseUrl.includes('exp=xpe')) {
    const trackUrl = new URL(picked.baseUrl, 'https://www.youtube.com');
    trackUrl.searchParams.delete('fmt');
    if (picked.tlang) trackUrl.searchParams.set('tlang', picked.tlang);

    try {
      const jsonUrl = new URL(trackUrl.toString());
      jsonUrl.searchParams.set('fmt', 'json3');
      const jsonRes = await fetch(jsonUrl.toString(), { credentials: 'include' });
      if (jsonRes.ok) {
        const text = await jsonRes.text();
        if (text.trim().startsWith('{')) {
          const payload = JSON.parse(text);
          const items = [];
          for (const ev of payload.events || []) {
            if (!Array.isArray(ev.segs)) continue;
            const line = ev.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
            if (!line) continue;
            items.push({
              start: (Number(ev.tStartMs) || 0) / 1000,
              duration: Math.max(0.5, (Number(ev.dDurationMs) || 2500) / 1000),
              text: line,
            });
          }
          if (items.length > 0) {
            return { items, rawXml: '', tracksCount };
          }
        }
      }
    } catch {
      /* fallback to XML or DOM transcript panel below */
    }

    try {
      const xmlRes = await fetch(trackUrl.toString(), { credentials: 'include' });
      if (xmlRes.ok) {
        const rawXml = await xmlRes.text();
        if (rawXml.includes('<')) {
          return { items: [], rawXml, tracksCount };
        }
      }
    } catch {
      /* fallback to DOM transcript panel */
    }
  }

  // Tier B: Read YouTube's native Transcript Panel (handles exp=xpe / PO-token tracks natively)
  const domItems = await extractFromTranscriptPanel();
  return { items: domItems, rawXml: '', tracksCount };
}

function buildDirectPlayUrl(serverBase, videoId, lang, script) {
  const qs = new URLSearchParams({ video: videoId });
  if (lang === 'zh' && script === 'hant') qs.set('script', 'hant');
  return `${serverBase}/${lang}?${qs.toString()}`;
}

async function handleSubmit(event) {
  event.preventDefault();
  if (!activeTabId || !activeVideoId) {
    showStatus('Abre primero un video en YouTube para poder enviarlo a MeowLang.', 'is-err');
    return;
  }

  const btn = document.getElementById('practice-btn');
  const lang = getSelectedValue('lang', 'en');
  const script = getSelectedValue('script', 'hans');
  const serverBase = getSelectedValue('serverBase', DEFAULT_SERVER);

  btn.disabled = true;
  showStatus('Extrayendo subtítulos desde tu pestaña de YouTube...');

  try {
    const injected = await chrome.scripting.executeScript({
      target: { tabId: activeTabId },
      world: 'MAIN',
      func: extractCaptionsInYouTubeTab,
      args: [activeVideoId, lang],
    });
    const extracted = injected?.[0]?.result || { items: [], rawXml: '', tracksCount: 0 };
    let items = Array.isArray(extracted.items) ? extracted.items : [];
    if (!items.length && extracted.rawXml) {
      items = parseTimedTextXml(extracted.rawXml);
    }

    if (!items.length) {
      showStatus('Sin subtítulos CC en YouTube; abriendo MeowLang para intentar con letra musical...');
      await chrome.tabs.create({ url: buildDirectPlayUrl(serverBase, activeVideoId, lang, script) });
      return;
    }

    showStatus(`Guardando ${items.length} líneas en MeowLang...`);
    const resp = await fetch(`${serverBase}/api/extension/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video_id: activeVideoId,
        lang,
        script,
        items,
      }),
    });
    let data = null;
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
    if (!resp.ok || !data?.ok || !data.play_url) {
      throw new Error(data?.error || `HTTP ${resp.status}`);
    }

    showStatus(`Listo (${data.count} frases). Abriendo práctica...`, 'is-ok');
    await chrome.tabs.create({ url: `${serverBase}${data.play_url}` });
  } catch (err) {
    showStatus(`No se pudo enviar al servidor (${err?.message || 'error inesperado'}).`, 'is-err');
  } finally {
    btn.disabled = false;
  }
}

async function storageGet(keys) {
  if (globalThis.chrome?.storage?.local) {
    return chrome.storage.local.get(keys);
  }
  return {};
}

async function storageSet(values) {
  if (globalThis.chrome?.storage?.local) {
    await chrome.storage.local.set(values);
  }
}

async function initPopup() {
  const saved = await storageGet(STORAGE_KEYS);
  if (saved.lang) setSelectedValue('lang', saved.lang);
  if (saved.script) setSelectedValue('script', saved.script);
  if (saved.serverBase) setSelectedValue('serverBase', saved.serverBase);
  syncChineseScriptVisibility();

  document.getElementById('practice-form').addEventListener('change', async (e) => {
    const { name, value } = e.target;
    if (STORAGE_KEYS.includes(name)) {
      await storageSet({ [name]: value });
    }
    if (name === 'lang') syncChineseScriptVisibility();
  });

  document.querySelector('.server-details').addEventListener('change', async (e) => {
    if (e.target.name === 'serverBase') {
      await storageSet({ serverBase: e.target.value });
    }
  });

  document.getElementById('practice-form').addEventListener('submit', handleSubmit);

  try {
    if (!globalThis.chrome?.tabs?.query) {
      throw new Error('Preview mode');
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const badgeEl = document.getElementById('video-badge');
    const titleEl = document.getElementById('video-title');
    activeTabId = tab?.id ?? null;
    activeVideoId = extractVideoId(tab?.url);

    if (activeVideoId) {
      badgeEl.textContent = 'Video de YouTube detectado';
      badgeEl.classList.remove('is-warn');
      titleEl.textContent = (tab?.title || `Video ${activeVideoId}`).replace(/\s*-\s*YouTube$/, '');
    } else {
      badgeEl.textContent = 'No hay un video de YouTube activo';
      badgeEl.classList.add('is-warn');
      titleEl.textContent = 'Abre un video en youtube.com y vuelve a abrir esta ventana.';
    }
  } catch {
    document.getElementById('video-badge').textContent = 'No se pudo leer la pestaña actual';
  }
}

document.addEventListener('DOMContentLoaded', initPopup);
