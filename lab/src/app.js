/* LitOrbit UI. Depends on window.Core (core.js). */
(function () {
  'use strict';
  const C = window.Core;
  const VERSION = '0.10.1-lab';
  const PAGE = 10;
  const OA = 'https://api.openalex.org';
  const CR = 'https://api.crossref.org';
  const ORCID_API = 'https://pub.orcid.org/v3.0';
  const EP = 'https://www.ebi.ac.uk/europepmc/webservices/rest';
  const S2 = 'https://api.semanticscholar.org';
  const OA_SELECT = 'id,doi,display_name,publication_year,publication_date,type,cited_by_count,authorships,primary_location,best_oa_location,open_access,primary_topic,keywords,abstract_inverted_index,citation_normalized_percentile,is_retracted';
  const LIBS = {
    pdfjs: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.min.mjs',
    pdfWorker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.min.mjs',
    mammoth: 'https://cdn.jsdelivr.net/npm/mammoth@1.13.0/mammoth.browser.min.js',
    tjs: 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js',
  };
  // On-device models to choose from. bge-small asks for an instruction before short search queries.
  const MODELS = {
    minilm: { id: 'Xenova/all-MiniLM-L6-v2', name: 'all-MiniLM-L6-v2', size: 'about 20 MB', license: 'Apache 2.0', qPrefix: '' },
    bge: { id: 'Xenova/bge-small-en-v1.5', name: 'bge-small-en-v1.5', size: 'about 35 MB', license: 'MIT', qPrefix: 'Represent this sentence for searching relevant passages: ' },
  };
  const model = () => MODELS[S.settings.aiModel] || MODELS.minilm;
  const CHANNEL_NAMES = { oa_kw: 'OpenAlex keyword', oa_sem: 'OpenAlex meaning-based', oa_rel: 'OpenAlex related terms', oa_recent: 'OpenAlex recent', oa_trail: 'OpenAlex citation trail', crossref: 'Crossref', epmc: 'Europe PMC' };
  const CATS = [
    ['research', 'Original articles', 'Labelled "article" by the source and not flagged as a review or commentary'],
    ['review', 'Reviews', 'Includes ones inferred from wording (marked ?)'],
    ['perspective', 'Perspectives, editorials and commentary', 'Mostly inferred from wording (marked ?)'],
    ['preprint', 'Preprints', ''],
    ['other', 'Other (books, chapters, letters, datasets…)', ''],
  ];

  // ---------------------------------------------------------------- helpers
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = u => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const fmt = n => (n == null ? '' : Number(n).toLocaleString());
  const store = {
    get(k, d) { try { const v = localStorage.getItem('paperscope-lab.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('paperscope-lab.' + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { localStorage.removeItem('paperscope-lab.' + k); } catch (e) { /* ignore */ } },
  };
  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
  }

  // ---------------------------------------------------------------- state
  const S = {
    settings: Object.assign({ apiKey: '', crossref: true, epmc: true, semantic: true, rememberProfile: false, ai: false,
      llmProvider: 'anthropic', llmKey: '', llmModel: 'claude-haiku-5-5', llmBase: 'https://api.openai.com/v1', llmConsent: false, scoring: 'v2' }, store.get('settings', {})),
    sort: 'best',
    pathway: 'topic',
    follows: store.get('follows', []) || [],
    prevSearch: null,
    profile: null,
    saved: new Map(),
    mode: 'all',
    filters: { cats: new Set(CATS.map(c => c[0])), hideInferred: false, yearFrom: '', yearTo: '', oaOnly: false, theme: null },
    search: null,
    sessionCost: 0,
    ai: { status: 'off', pipe: null, cache: new Map(), qcache: new Map(), progress: 0, lastRun: null, error: '' },
    ui: { openDetails: new Set(), openAbstracts: new Set(), grading: false },
    bench: store.get('bench', []) || [],
  };
  if (S.settings.rememberProfile) S.profile = store.get('profile', null);
  (store.get('saved', []) || []).forEach(w => { if (w && w.key) { C.prepWork(w); S.saved.set(w.key, w); } });
  S.later = new Map(); (store.get('later', []) || []).forEach(w => { if (w && w.key) { C.prepWork(w); S.later.set(w.key, w); } });
  S.taste = store.get('taste', {}) || {};
  S.quest = null; S.trails = store.get('trails', []) || [];
  const persistLater = () => store.set('later', [...S.later.values()].map(w => Object.assign(C.slim(w), { savedAt: w.savedAt || new Date().toISOString() })));
  S.mode = store.get('mode', 'all');
  S.sort = store.get('sort', 'best');
  S.pathway = store.get('pathway', 'topic') === 'author' ? 'author' : 'topic';
  { const by = new URLSearchParams(location.search).get('by'); if (by === 'author' || by === 'topic') S.pathway = by; } // app shortcuts
  function saveSettings() { store.set('settings', S.settings); }
  function persistProfile() { if (S.settings.rememberProfile && S.profile) store.set('profile', S.profile); else store.del('profile'); }
  function persistSaved() { return store.set('saved', [...S.saved.values()].map(C.slim)); }
  function persistFollows() { store.set('follows', S.follows); }
  const todayISO = () => new Date().toISOString().slice(0, 10);
  const shortId = id => String(id || '').split('/').pop();

  // ---------------------------------------------------------------- network
  async function getJSON(url, { timeout = 20000, retries = 1, headers } = {}) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      try {
        const res = await fetch(url, headers ? { signal: ctl.signal, headers } : { signal: ctl.signal });
        clearTimeout(timer);
        if (url.startsWith(OA)) noteBudget(res, url);
        if (res.status === 429 && attempt < retries) { await sleep(1300 * (attempt + 1)); continue; }
        if (!res.ok) { let body = ''; try { body = (await res.text()).slice(0, 300); } catch (e) { /* ignore */ } return { ok: false, status: res.status, error: body }; }
        return { ok: true, status: res.status, data: await res.json() };
      } catch (e) {
        clearTimeout(timer);
        if (attempt < retries) { await sleep(900 * (attempt + 1)); continue; }
        return { ok: false, status: 0, error: e.name === 'AbortError' ? 'timed out' : (e.message || String(e)) };
      }
    }
    return { ok: false, status: 0, error: 'unknown' };
  }
  // OpenAlex reports the caller's daily allowance on every response, in credits of $0.0001.
  function noteBudget(res, url) {
    const lim = Number(res.headers.get('x-ratelimit-limit')), rem = Number(res.headers.get('x-ratelimit-remaining')), reset = Number(res.headers.get('x-ratelimit-reset'));
    if (!lim || Number.isNaN(rem)) return;
    S.budget = { limit: lim / 10000, remaining: Math.max(0, rem) / 10000, resetAt: Date.now() + (reset || 0) * 1000, keyed: /[?&]api_key=/.test(url), at: Date.now() };
  }
  const SEARCH_COST = 0.0025; // typical OpenAlex cost of one LitOrbit search, measured
  function budgetText(short) {
    const b = S.budget; if (!b) return '';
    const left = Math.floor(b.remaining / SEARCH_COST);
    const at = new Date(b.resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return short ? `About ${fmt(left)} search${left === 1 ? '' : 'es'} left today${b.keyed ? '' : ' without a key'}.`
      : `Today: $${b.remaining >= 0.1 ? b.remaining.toFixed(2) : b.remaining.toFixed(3)} of $${b.limit.toFixed(2)} left, about ${fmt(left)} searches. Resets at ${at}.`;
  }
  function oaURL(params) {
    const p = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') p.set(k, v); });
    if (S.settings.apiKey) p.set('api_key', S.settings.apiKey.trim());
    return `${OA}/works?${p.toString()}`;
  }
  function oaPath(path, params = {}) {
    const p = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') p.set(k, v); });
    if (S.settings.apiKey) p.set('api_key', S.settings.apiKey.trim());
    const qs = p.toString();
    return `${OA}${path}${qs ? '?' + qs : ''}`;
  }
  function addCost(r) { if (r && r.ok && r.data && r.data.meta && typeof r.data.meta.cost_usd === 'number') { S.sessionCost += r.data.meta.cost_usd; if (S.search) S.search.cost += r.data.meta.cost_usd; } }
  function failText(src, r) {
    if (r.status === 429) return src.startsWith('OpenAlex') ? `OpenAlex refused the request: the free daily allowance is used up or requests came too fast. It resets at ${new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (midnight UTC)${S.settings.apiKey ? '.' : '; a free key gives 10× more.'}` : `${src} is limiting requests. Try again in a minute.`;
    if (r.status === 401 || r.status === 403) return `${src} refused the request (${r.status}). If you added an API key, check it in About › Settings.`;
    if (r.status === 400) return `${src} could not read this query (400). Try simpler wording.`;
    if (r.status === 0 && navigator.onLine === false) return 'You’re offline. Saved papers and your profile still work; searching needs a connection.';
    if (r.status === 0) return r.error === 'timed out' ? `${src} took too long to answer.` : `${src} did not answer (its server may be busy, or your connection dropped).`;
    if (r.status >= 500) return `${src} had a problem on its side (${r.status}).`;
    return `${src} returned an error (${r.status}).`;
  }

  // ---------------------------------------------------------------- appearance (Light / Dark / Auto, like macOS)
  const APPEARANCE_ICONS = {
    light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.1M12 19.1v2.1M2.8 12h2.1M19.1 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M5.5 18.5 7 17M17 7l1.5-1.5"/></svg>',
    dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" aria-hidden="true"><path d="M19.5 14.6A8 8 0 0 1 9.4 4.5a8 8 0 1 0 10.1 10.1z"/></svg>',
    auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></svg>',
  };
  const APPEARANCE_NAMES = { light: 'Light', dark: 'Dark', auto: 'Auto (follows your device)' };
  function currentAppearance() { const a = store.get('appearance', 'auto'); return ['light', 'dark', 'auto'].includes(a) ? a : 'auto'; }
  function applyAppearance(a) {
    const root = document.documentElement;
    if (a === 'light' || a === 'dark') root.setAttribute('data-appearance', a); else root.removeAttribute('data-appearance');
    store.set('appearance', a);
    renderAppearance(); syncThemeColor();
  }
  // The phone's status bar takes the colour of the app bar, in light and dark.
  function syncThemeColor() {
    const m = document.querySelector('meta[name="theme-color"]'); if (!m) return;
    const c = getComputedStyle(document.documentElement).getPropertyValue('--night').trim(); if (c) m.setAttribute('content', c);
  }
  if (window.matchMedia) { const mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', () => syncThemeColor()); }
  function renderAppearance() {
    const a = currentAppearance();
    const b = $('#appearance-btn');
    if (b) { b.innerHTML = APPEARANCE_ICONS[a]; b.setAttribute('aria-label', `Appearance: ${APPEARANCE_NAMES[a]}. Tap to change.`); b.title = `Appearance: ${APPEARANCE_NAMES[a]}`; }
    document.querySelectorAll('input[name="appearance"]').forEach(r => { r.checked = r.value === a; });
  }
  function goHome() {
    searchToken++;
    S.search = null; S.prevSearch = null; S.filters.theme = null; S.quest = null;
    ['#clarify', '#interp', '#interp-more', '#map-holder', '#answer-holder', '#filterbar', '#results', '#more', '#compare-holder'].forEach(id => { $(id).innerHTML = ''; });
    setLoading(null);
    $('#start').hidden = false; $('#hero').classList.remove('compact'); $('#q').value = '';
    renderModes(); renderFollows(); renderToday(); updateBack();
  }

  // ---------------------------------------------------------------- routing
  // Search, Today, Saved and Profile are the tabs at the bottom; Settings and About open from the ⋯ menu.
  const VIEWS = ['search', 'today', 'saved', 'profile', 'settings', 'about'];
  const VIEW_TITLES = { search: 'Search', today: 'Papers of the day', saved: 'Saved papers', profile: 'Your research profile', settings: 'Settings', about: 'About' };
  function showView(view) {
    if (!VIEWS.includes(view)) view = 'search';
    nav.view = view;
    VIEWS.forEach(x => { $('#view-' + x).hidden = x !== view; });
    document.querySelectorAll('.tabs a').forEach(a => { if (a.dataset.view === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    document.body.dataset.view = view;
    if (view === 'saved') { renderSaved(); renderFollows(); }
    if (view === 'search') renderFollows();
    if (view === 'today') renderToday();
    if (view === 'profile') { renderProfileEditor(); renderAI(); const tb = $('#taste-box'); if (tb) tb.innerHTML = tasteHTML(); renderBench(); }
    if (view === 'settings' || view === 'about') { renderAbout(); renderInstall(); }
    document.title = view === 'search' ? 'LitOrbit Lab: experimental copy' : `${VIEW_TITLES[view]}: LitOrbit Lab`;
    updateBack();
  }
  // Open a group in Settings (e.g. the OpenAlex key) and bring it into view.
  function openGroup(id) { const g = $(id); if (!g) return; if (g.tagName === 'DETAILS') g.open = true; setTimeout(() => g.scrollIntoView({ block: 'start' }), 0); }
  // A link to #profile, #saved, #about, #install or #key inside the app (or typed in the address bar).
  function route() {
    const v = (location.hash || '#search').slice(1);
    if (v.startsWith('trail=')) { history.replaceState(navState(), '', '#search'); showView('search'); openSharedTrail(v.slice(6)); return; }
    const view = v === 'install' ? 'about' : v === 'key' ? 'settings' : VIEWS.includes(v) ? v : 'search'; // #install → About, #key → Settings
    if (!history.state || !history.state.ps) { // the browser added this entry; give it a state like a tab tap would
      const from = nav.view; if (from === 'search') nav.searchState = nav.lastSearchState || { ps: 'home', depth: 0 };
      history.replaceState(view === 'search' ? (nav.searchState || { ps: 'home', depth: 0 }) : { ps: 'tab', view, depth: (nav.depth || 0) + 1 }, '', '#' + (v === 'install' || v === 'key' ? v : view));
      nav.tabBase = from === 'search' && view !== 'search';
    }
    showView(view);
    if (v === 'install' || v === 'key') { renderInstall(); openGroup(v === 'key' ? '#g-key' : '#install-h'); return; }
    window.scrollTo(0, nav.scroll[view] || 0);
  }

  // ---------------------------------------------------------------- app-like navigation (the back button)
  // Back works like in a phone app: it first closes an open panel (filters, swipe cards), then steps back from a
  // paper's trail or "more like this" to the results, from results to the start screen, and from another tab to
  // Search. Each place keeps its scroll position. Only from the start screen does back leave the app.
  // A back arrow in the header does the same where the device has no back button (iPhone home-screen app).
  const nav = { seq: 0, entries: new Map(), scroll: {}, homeScroll: 0, view: 'search', depth: 0, ignore: 0, popping: false, tabBase: false, searchState: null, lastSearchState: null };
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  const navState = () => (history.state && history.state.ps ? history.state : { ps: 'home', depth: 0 });
  function saveScroll() {
    const st = history.state || {}; const y = window.scrollY;
    if (nav.view !== 'search') { nav.scroll[nav.view] = y; return; }
    if ($('#start').hidden && !$('#results').children.length && !$('#clarify').children.length) return; // page is being replaced; keep what was saved
    if (st.ps === 'res' && nav.entries.has(st.id)) nav.entries.get(st.id).scrollY = y; else nav.homeScroll = y;
  }
  function navPush(state, hash = '#search') {
    saveScroll(); const cur = navState();
    const next = Object.assign({ depth: (cur.depth || 0) + 1 }, state);
    history.pushState(next, '', hash); nav.depth = next.depth;
    if (nav.view === 'search' && state.ps !== 'tab' && state.ps !== 'overlay') nav.lastSearchState = next;
    updateBack();
  }
  // Called when new results appear (a search, a trail, papers like this, an author, a DOI). Refining the same
  // search (picking an acronym's meaning or a field) replaces the entry instead of adding one.
  function navEnter() {
    if (nav.popping || !S.search) return;
    const cur = navState(); const s = S.search;
    const old = cur.ps === 'res' && nav.entries.get(cur.id);
    const id = ++nav.seq; nav.entries.set(id, { search: s, prev: S.prevSearch, scrollY: 0 });
    if (nav.entries.size > 40) nav.entries.delete(nav.entries.keys().next().value);
    if (old && old.search && old.search !== s && old.search.kind === s.kind && old.search.q === s.q) { history.replaceState({ ps: 'res', id, depth: cur.depth || 0 }, '', '#search'); nav.lastSearchState = history.state; }
    else navPush({ ps: 'res', id });
  }
  function navHome() { // the logo: back to the start screen
    if (nav.view === 'search' && !S.search) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    if (nav.view !== 'search') showView('search');
    navPush({ ps: 'home' }); goHome(); window.scrollTo(0, 0);
  }
  function goTab(view) {
    if (view === nav.view) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    saveScroll();
    if (view === 'search') {
      if (nav.tabBase && (history.state || {}).ps === 'tab') { history.back(); return; }
      history.replaceState(nav.searchState || nav.lastSearchState || { ps: 'home', depth: 0 }, '', '#search'); nav.tabBase = false;
      showView('search'); restoreSearchScroll(); return;
    }
    if (nav.view === 'search') { nav.searchState = navState(); nav.tabBase = true; navPush({ ps: 'tab', view }, '#' + view); }
    else history.replaceState({ ps: 'tab', view, depth: navState().depth || 1 }, '', '#' + view);
    showView(view); window.scrollTo(0, nav.scroll[view] || 0);
  }
  function restoreSearchScroll() {
    const st = history.state || {}; const en = st.ps === 'res' && nav.entries.get(st.id);
    const y = en ? en.scrollY : nav.homeScroll;
    requestAnimationFrame(() => window.scrollTo(0, y || 0));
  }
  // Panels on top of the page (filters sheet, swipe cards) get their own entry, so back closes them.
  function navOverlay(kind) { navPush({ ps: 'overlay', kind, view: nav.view }, location.hash || '#search'); }
  function navCloseOverlay(then) { if ((history.state || {}).ps === 'overlay') { nav.ignore++; nav.then = then || null; history.back(); } else if (then) then(); }
  function toSearchView() { if (nav.view !== 'search') { saveScroll(); showView('search'); } }
  window.addEventListener('popstate', e => {
    if (nav.ignore) { nav.ignore--; updateBack(); const f = nav.then; nav.then = null; if (f) f(); return; }
    if ($('#sheet-root').innerHTML) { closeSheet(true); updateBack(); return; }
    if (typeof S.deck !== 'undefined' && S.deck) { closeDeck(true); updateBack(); return; }
    const st = e.state && e.state.ps ? e.state : null;
    if (!st) { route(); return; }
    nav.depth = st.depth || 0; nav.popping = true;
    try {
      if (st.ps === 'overlay') { history.back(); return; }
      if (st.ps === 'tab') { if (nav.view === 'search') saveScroll(); showView(st.view); window.scrollTo(0, nav.scroll[st.view] || 0); return; }
      if (nav.view !== 'search') { saveScroll(); showView('search'); }
      nav.tabBase = false; nav.lastSearchState = st;
      const en = st.ps === 'res' && nav.entries.get(st.id);
      if (en) {
        if (S.search !== en.search) {
          searchToken++; S.search = en.search; S.prevSearch = en.prev; S.ui.grading = false;
          clearSearchUI(); $('#q').value = S.search.kind === 'like' ? '' : (S.search.q || '');
          S.pathway = S.search.kind === 'author' || S.search.kind === 'authorpick' ? 'author' : 'topic'; renderPathway();
          if (S.search.kind === 'authorpick' && S.search.cands) renderAuthorPicker(S.search.cands); else { if (S.search.pool && S.search.kind !== 'quest') rerank(); renderAll(); }
        }
      } else if (S.search) goHome();
      restoreSearchScroll();
    } finally { nav.popping = false; updateBack(); }
  });
  function updateBack() {
    const b = $('#nav-back'); if (!b) return;
    b.hidden = !(nav.view !== 'search' || !!S.search); // on the start screen, back leaves the app as usual
  }
  function navBack() {
    const st = history.state || {};
    if ((st.depth || 0) > 0) { history.back(); return; }
    if (nav.view !== 'search') { goTab('search'); return; }
    if (S.search) { goHome(); history.replaceState({ ps: 'home', depth: 0 }, '', '#search'); updateBack(); }
  }

  // ---------------------------------------------------------------- search flow
  let searchToken = 0;
  function ctx() {
    const s = S.search;
    return { analysis: s.analysis, profile: S.profile, mode: S.mode, nowYear: new Date().getFullYear(), sem: S.ai.status === 'ready' ? s.sem : null, hasProfile: hasProfile(), scoring: S.settings.scoring === 'v1' ? 'v1' : 'v2', trail: s.kind === 'trail' ? s.trail : null, like: s.kind === 'like', author: s.kind === 'author' || s.kind === 'doi' ? (s.author || true) : null };
  }
  function hasProfile() { return !!(S.profile && ((S.profile.interests || []).length + (S.profile.methods || []).length + (S.profile.areas || []).length)); }

  async function runSearch(q, opts = {}) {
    q = String(q || '').trim();
    if (!q) return;
    $('#q').value = q;
    const token = ++searchToken;
    const choices = Object.assign({}, opts.choices || {});
    const analysis = C.analyzeQuery(q, S.profile, choices);
    S.search = { kind: 'search', q, analysis, choices, sense: opts.sense || null, senseAuto: false, fieldInfo: null, allFields: !!opts.allFields,
      pool: new Map(), ranked: [], themes: null, status: {}, pages: { oa_kw: 1, oa_sem: 1, crossref: 0, epmc: '*' }, exhausted: {},
      shown: PAGE, cost: 0, serverFilters: opts.serverFilters || null, sem: new Map(), dupes: 0, fetched: 0, compare: null,
      since: opts.since || null, wantRecent: S.sort === 'newest', answer: null, followIndex: opts.followIndex != null ? opts.followIndex : null };
    S.filters.theme = null; S.prevSearch = null;
    if (S.pathway !== 'topic') { S.pathway = 'topic'; renderPathway(); }
    clearSearchUI();
    toSearchView(); navEnter();

    if (analysis.question && !opts.skipQuestion) { renderClarify({ kind: 'acronym', ...analysis.question }); return; }

    if (!S.search.sense && !S.search.allFields && !analysis.expert && analysis.shortQuery) {
      setLoading('Checking which research fields use these words…');
      const r = await getJSON(oaURL({ search: analysis.keywordQuery, group_by: 'primary_topic.field.id', per_page: 30 }));
      if (token !== searchToken) return;
      addCost(r);
      if (r.ok) {
        const amb = C.assessFieldAmbiguity(r.data.group_by, S.profile);
        S.search.fieldInfo = amb;
        if (amb.ambiguous) {
          if (amb.autoPick) { S.search.sense = { id: amb.autoPick.id, name: amb.autoPick.name }; S.search.senseAuto = true; }
          else { setLoading(null); renderClarify({ kind: 'field', amb }); return; }
        }
      } else {
        S.search.status.groupby = { ok: false, label: 'OpenAlex field check', msg: failText('OpenAlex', r) };
      }
    }
    await fetchBatch(token);
  }

  function clearSearchUI() {
    { const lp = $('#late-pill'); if (lp) lp.remove(); }
    if (!nav.popping && nav.view === 'search') saveScroll(); // remember where you were before the page empties
    $('#start').hidden = true;
    $('#hero').classList.add('compact');
    ['#clarify', '#interp', '#interp-more', '#map-holder', '#answer-holder', '#filterbar', '#results', '#more', '#compare-holder'].forEach(id => { $(id).innerHTML = ''; });
  }

  // Follow the citation trail from one paper: papers citing it, its references, or OpenAlex's related works.
  async function runTrail(seed, kind) {
    if (!seed || !seed.openalexId) return;
    const token = ++searchToken;
    const prev = S.search && (S.search.kind === 'search' || S.search.kind === 'author') ? S.search : (S.prevSearch || null);
    const analysis = C.analyzeQuery(seed.title, S.profile, {});
    S.search = { kind: 'trail', trail: { kind, seed: { key: seed.key, title: seed.title, openalexId: seed.openalexId, cites: seed.cites } },
      q: seed.title, analysis, choices: {}, sense: null, pool: new Map(), ranked: [], themes: null, status: {}, pages: { oa_trail: 1 }, exhausted: {},
      shown: PAGE, cost: 0, sem: new Map(), dupes: 0, fetched: 0, compare: null, answer: null };
    S.prevSearch = prev; S.filters.theme = null;
    clearSearchUI(); toSearchView(); navEnter();
    window.scrollTo(0, 0);
    await fetchBatch(token);
  }

  function oaFilter() {
    const s = S.search; const parts = [];
    if (s.kind === 'trail') {
      const id = shortId(s.trail.seed.openalexId);
      parts.push({ cites: `cites:${id}`, refs: `cited_by:${id}`, related: `related_to:${id}` }[s.trail.kind]);
    }
    if (s.sense) parts.push(`primary_topic.domain.id:${s.sense.id}`);
    if (s.since) parts.push(`from_publication_date:${s.since}`);
    const f = s.serverFilters;
    if (f) {
      if (f.yearFrom || f.yearTo) parts.push(`publication_year:${f.yearFrom || 1500}-${f.yearTo || new Date().getFullYear() + 1}`);
      if (f.oaOnly) parts.push('is_oa:true');
      if (f.type) parts.push(`type:${f.type}`);
    }
    return parts.join(',');
  }

  async function fetchBatch(token, opts = {}) {
    const s = S.search; const a = s.analysis;
    if (!opts.quiet) setLoading(s.fetched ? 'Getting more results…' : 'Searching OpenAlex' + (S.settings.crossref ? ', Crossref' : '') + (S.settings.epmc ? ' and Europe PMC' : '') + '…');
    const filter = oaFilter();
    const jobs = [];
    if (s.kind === 'trail') {
      const label = { cites: 'Papers citing it', refs: 'Its references', related: 'Related papers' }[s.trail.kind];
      if (!s.exhausted.oa_trail) jobs.push(['oa_trail', `OpenAlex: ${label.toLowerCase()}`, () => getJSON(oaURL({ filter, per_page: 50, page: s.pages.oa_trail, select: OA_SELECT, sort: s.trail.kind === 'related' ? '' : 'cited_by_count:desc' })), 50]);
    } else {
    if (!s.exhausted.oa_kw) jobs.push(['oa_kw', 'OpenAlex keyword search', () => getJSON(oaURL({ search: a.keywordQuery, filter, per_page: 40, page: s.pages.oa_kw, select: OA_SELECT, rerank: S.settings.oaRerank ? 'true' : '' })), 40]);
    if (S.settings.semantic && !s.exhausted.oa_sem) jobs.push(['oa_sem', 'OpenAlex meaning-based search', () => getJSON(oaURL({ 'search.semantic': a.semanticQuery, filter, per_page: 25, page: s.pages.oa_sem, select: OA_SELECT })), 25]);
    else if (!S.settings.semantic) s.status.oa_sem = { skip: true, label: 'OpenAlex meaning-based search', msg: 'off in Settings' };
    if (a.related.length && !s.exhausted.oa_rel) jobs.push(['oa_rel', 'OpenAlex related terms', () => getJSON(oaURL({ search: a.relatedQuery, filter, per_page: 25, page: 1, select: OA_SELECT })), 25]);
    if (s.wantRecent && !s.since && !s.exhausted.oa_recent) {
      const from = `${new Date().getFullYear() - 3}-01-01`;
      jobs.push(['oa_recent', 'OpenAlex recent papers', () => getJSON(oaURL({ search: a.keywordQuery, filter: [filter, `from_publication_date:${from}`].filter(Boolean).join(','), per_page: 25, page: 1, select: OA_SELECT })), 25]);
    }
    const sf = Object.assign({}, s.serverFilters || {});
    if (s.since) sf.sinceDate = s.since;
    if (S.settings.crossref && !s.exhausted.crossref) {
      const p = new URLSearchParams({ 'query.bibliographic': a.semanticQuery, rows: 20, offset: s.pages.crossref, select: 'DOI,title,abstract,type,issued,published,container-title,author,is-referenced-by-count,URL' });
      const cf = []; if (sf.sinceDate) cf.push(`from-pub-date:${sf.sinceDate}`); else if (sf.yearFrom) cf.push(`from-pub-date:${sf.yearFrom}`); if (sf.yearTo) cf.push(`until-pub-date:${sf.yearTo}`); if (cf.length) p.set('filter', cf.join(','));
      jobs.push(['crossref', 'Crossref', () => getJSON(`${CR}/works?${p}`, { timeout: 15000 })]);
    } else if (!S.settings.crossref) s.status.crossref = { skip: true, label: 'Crossref', msg: 'off in Settings' };
    if (S.settings.epmc && !s.exhausted.epmc) {
      let query = a.keywordQuery;
      if (sf.sinceDate) query += ` AND PUB_YEAR:[${sf.sinceDate.slice(0, 4)} TO ${new Date().getFullYear() + 1}]`;
      else if (sf.yearFrom || sf.yearTo) query += ` AND PUB_YEAR:[${sf.yearFrom || 1800} TO ${sf.yearTo || new Date().getFullYear() + 1}]`;
      if (sf.oaOnly) query += ' AND OPEN_ACCESS:y';
      if (sf.type === 'review') query += ' AND PUB_TYPE:"review"';
      const p = new URLSearchParams({ query, format: 'json', resultType: 'core', pageSize: 20, cursorMark: s.pages.epmc });
      jobs.push(['epmc', 'Europe PMC', () => getJSON(`${EP}/search?${p}`, { timeout: 15000 })]);
    } else if (!S.settings.epmc) s.status.epmc = { skip: true, label: 'Europe PMC', msg: 'off in Settings' };
    }

    if (opts.only) { for (let k = jobs.length - 1; k >= 0; k--) if (!opts.only.includes(jobs[k][0])) jobs.splice(k, 1); }
    // Results appear as soon as OpenAlex answers. Crossref and Europe PMC (often slower: Europe PMC took 2–18 s in
    // November 2026) get a short head start to arrive at the same time; anything later is added when it comes,
    // without moving the list under your thumb.
    const ingest = ([job, r]) => {
      const [ch, label] = job;
      if (!r.ok) {
        // Crossref and Europe PMC sometimes fail for a moment (e.g. Europe PMC briefly sent answers browsers must
        // refuse, 14 Nov 2026). Try once more a few seconds later, quietly, before reporting it.
        if ((ch === 'crossref' || ch === 'epmc') && r.status !== 400 && !(s.retried || {})[ch]) {
          s.retried = Object.assign({}, s.retried, { [ch]: true });
          s.status[ch] = { pending: true, retrying: true, label };
          setTimeout(() => { if (token === searchToken && S.search === s) { s.exhausted[ch] = false; fetchBatch(token, { only: [ch], quiet: true }); } }, 4000);
          return 0;
        }
        s.status[ch] = { ok: false, label, msg: failText(label, r) }; s.exhausted[ch] = true; return 0;
      }
      let items = [];
      if (ch.startsWith('oa_')) {
        addCost(r);
        const per = job[3];
        s.pages[ch] = s.pages[ch] || 1;
        const off = (s.pages[ch] - 1) * per;
        const res = r.data.results || [];
        items = res.map((w, k) => C.normOpenAlex(w, ch, off + k + 1));
        const total = r.data.meta ? r.data.meta.count : res.length;
        const prev = s.status[ch] && s.status[ch].n || 0;
        s.status[ch] = { ok: true, label, n: prev + res.length, total };
        s.pages[ch]++;
        if (res.length < per || off + res.length >= total || (ch === 'oa_sem' && s.pages[ch] > 2) || ch === 'oa_rel' || ch === 'oa_recent') s.exhausted[ch] = true;
      } else if (ch === 'crossref') {
        const res = (r.data.message && r.data.message.items) || [];
        const off = s.pages.crossref;
        items = res.filter(it => !/^(component|journal-issue|journal-volume|journal|peer-review|grant|database)$/.test(it.type)).map((it, k) => C.normCrossref(it, off + k + 1));
        const prev = s.status[ch] && s.status[ch].n || 0;
        s.status[ch] = { ok: true, label, n: prev + res.length, total: r.data.message && r.data.message['total-results'] };
        s.pages.crossref += 20;
        if (res.length < 20 || s.pages.crossref >= 100) s.exhausted.crossref = true;
      } else if (ch === 'epmc') {
        const res = (r.data.resultList && r.data.resultList.result) || [];
        const prevN = s.status[ch] && s.status[ch].n || 0;
        items = res.map((it, k) => C.normEPMC(it, prevN + k + 1)).filter(w => !s.since || !w.date || w.date >= s.since);
        s.status[ch] = { ok: true, label, n: prevN + res.length, total: r.data.hitCount };
        if (!res.length || !r.data.nextCursorMark || r.data.nextCursorMark === s.pages.epmc) s.exhausted.epmc = true;
        s.pages.epmc = r.data.nextCursorMark;
      }
      C.dedupeInto(s.pool, items);
      return items.length;
    };
    const run = j => j[2]().then(r => [j, r]);
    const fastJobs = jobs.filter(j => j[0].startsWith('oa_')); const slowJobs = jobs.filter(j => !j[0].startsWith('oa_'));
    slowJobs.forEach(j => { s.status[j[0]] = Object.assign({}, s.status[j[0]] || {}, { pending: true, ok: undefined, label: j[1] }); });
    const slowP = slowJobs.map(run);
    if (!fastJobs.length) { // only slower sources asked for (e.g. "Try again")
      const res = await Promise.all(slowP); if (token !== searchToken) return;
      if (!opts.quiet) setLoading(null); res.forEach(x => lateArrive(x, token, !opts.quiet)); return;
    }
    const fastRes = await Promise.all(fastJobs.map(run));
    if (token !== searchToken) return;
    const before = s.pool.size; let incoming = 0;
    fastRes.forEach(x => { incoming += ingest(x); });
    const early = slowP.length ? await Promise.race([Promise.all(slowP), sleep(2500).then(() => null)]) : [];
    if (token !== searchToken) return;
    if (early) early.forEach(x => { incoming += ingest(x); });
    else slowP.forEach(p => p.then(x => lateArrive(x, token)));
    s.ingest = ingest;
    s.fetched += incoming;
    s.dupes = s.fetched - s.pool.size;
    s.lastAdded = s.pool.size - before;
    setLoading(null);
    rerank();
    renderAll();
    if (s.since && s.followIndex != null && S.follows[s.followIndex]) { S.follows[s.followIndex].lastChecked = todayISO(); S.follows[s.followIndex].lastNew = s.pool.size; persistFollows(); }
    if (S.ai.status === 'ready') embedPool();
    else if (S.settings.ai && S.ai.status === 'off') loadAI(true);
  }

  // A slower source answered after the list was shown. At the top of the page its papers are folded in; further
  // down, a button offers to add them, so the list does not move while you read.
  function lateArrive(x, token, asked) {
    const s = S.search; if (!s || token !== searchToken || !s.ingest) return;
    const before = s.pool.size; const n = s.ingest(x);
    s.fetched += n; s.dupes = s.fetched - s.pool.size;
    const added = s.pool.size - before;
    if (added && (window.scrollY > 250 || $('#sheet-root').innerHTML) && !asked) { s.lateAdded = (s.lateAdded || 0) + added; renderInterp(); renderLatePill(); return; }
    if (added) { rerank(); renderAll(); } else renderInterp();
  }
  function renderLatePill() {
    const s = S.search; let el = $('#late-pill');
    if (!s || !s.lateAdded) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('button'); el.type = 'button'; el.id = 'late-pill'; el.className = 'late-pill'; document.body.appendChild(el); }
    el.textContent = `${s.lateAdded} more paper${s.lateAdded === 1 ? '' : 's'} arrived · Add to the list`;
  }

  function rerank() {
    const s = S.search; if (!s || !s.pool) return;
    if (s.kind === 'like') {
      s.ranked = C.rankLike([...s.pool.values()], { terms: s.orbit, sem: S.ai.status === 'ready' ? s.sem : null });
      s.ranked.forEach(w => { const why = s.likeFrom.get(w.key); if (why) w.rank.likeWhy = [...why].slice(0, 2); });
      s.themes = C.computeThemes(s.ranked, ctx()); return;
    }
    s.ranked = C.rankWorks([...s.pool.values()], ctx());
    if (s.kind === 'search' && S.saved.size >= 3 && S.settings.orbitLean !== false) {
      const ot = orbitNow();
      s.ranked.forEach(w => { if (S.saved.has(w.key)) return; const pr = C.scoreProfile(w, ot); const b = Math.min(0.06, 0.12 * pr.score); if (b > 0.005) { w.rank.orbit = { b, hits: pr.hits.slice(0, 2).map(h => h.text) }; w.rank.score += b; } });
      s.ranked.sort((a, b) => b.rank.score - a.rank.score);
    }
    if (s.aiCheck) {
      s.ranked.forEach(w => { const g = s.aiCheck.grades.get(w.key); if (g) w.rank.ai = g; });
      if (s.aiCheck.order) { const idx = new Map(s.ranked.map((w, i) => [w.key, i])); s.ranked.sort((a, b) => { const ga = a.rank.ai ? a.rank.ai.grade : -1, gb = b.rank.ai ? b.rank.ai.grade : -1; return (gb >= 0 && ga >= 0 ? gb - ga : 0) || (ga < 0) - (gb < 0) || idx.get(a.key) - idx.get(b.key); }); }
    }
    if (Object.keys(S.taste).length && s.kind !== 'author') {
      s.ranked.forEach(w => { const b = C.tasteBonus(w, S.taste); w.rank.taste = b; w.rank.score += b; });
      s.ranked.sort((a, b) => b.rank.score - a.rank.score);
    }
    s.themes = C.computeThemes(s.ranked, ctx());
  }

  function visibleWorks() {
    const s = S.search; if (!s) return [];
    const f = S.filters;
    const theme = f.theme && s.themes ? s.themes.themes.find(t => t.id === f.theme) : null;
    const tkeys = theme ? new Set(theme.keys) : null;
    return C.sortWorks(s.ranked, S.sort).filter(w => {
      const ti = w.typeInfo;
      if (!f.cats.has(ti.cat)) return false;
      if (f.hideInferred && ti.conf === 'inferred') return false;
      if (f.yearFrom && (!w.year || w.year < Number(f.yearFrom))) return false;
      if (f.yearTo && (!w.year || w.year > Number(f.yearTo))) return false;
      if (f.oaOnly && !w.isOA) return false;
      if (tkeys && !tkeys.has(w.key)) return false;
      if (s.kind === 'author' && (isAside(s, w) || isVersionDup(s, w))) return false;
      return true;
    });
  }
  function filtersActive() {
    const f = S.filters;
    return f.cats.size < CATS.length || f.hideInferred || f.yearFrom || f.yearTo || f.oaOnly || f.theme;
  }

  // ---------------------------------------------------------------- rendering: search
  function setLoading(text) {
    const el = $('#loading');
    if (!text) { el.hidden = true; return; }
    $('#loading-text').textContent = text; el.hidden = false;
  }

  function renderPathway() {
    document.querySelectorAll('.pathways [data-pathway]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.pathway === S.pathway)));
    $('#hero').dataset.searchBy = S.pathway;
    $('#q').placeholder = S.pathway === 'author' ? 'Name or ORCID iD' : 'Topic, question or DOI';
    $('#hero-lede').textContent = S.pathway === 'author' ? 'Look up a researcher by name or ORCID iD and see all their work, grouped by field.' : 'Search open scholarly databases and see, for each paper, why it may matter to you.';
    const lab = document.querySelector('label[for="q"]'); if (lab) lab.textContent = S.pathway === 'author' ? 'Author name or ORCID iD' : 'Search terms, research question or DOI';
  }
  function renderModes() {
    renderPathway();
    const hp = hasProfile();
    document.querySelectorAll('#modes button').forEach(b => {
      const m = b.dataset.mode;
      b.setAttribute('aria-checked', String((hp ? S.mode : 'all') === m));
      b.disabled = !hp && m !== 'all';
    });
    const hints = {
      close: 'Favouring papers that overlap your profile.',
      all: hp ? 'Ranked by match to your search, with a light nudge towards your profile.' : 'Add a profile to separate papers close to your work from adjacent ones.',
      adjacent: 'Favouring relevant papers outside your listed areas, and recent ones.',
    };
    $('#mode-hint').textContent = hints[hp ? S.mode : 'all']; $('#mode-hint').hidden = !hp; // without a profile, the line below says it
    const pl = $('#profile-line');
    if (hp) {
      const n = (S.profile.interests || []).length + (S.profile.methods || []).length + (S.profile.areas || []).length;
      pl.innerHTML = `Ranking with your profile: ${n} terms. <a href="#profile">Edit</a>`;
    } else pl.innerHTML = `No profile yet. <a href="#profile">Add your CV or a research statement</a> for personalised ranking.`;
  }

  function renderClarify(c) {
    const el = $('#clarify');
    const q = S.search.q;
    if (c.kind === 'acronym') {
      el.innerHTML = `<div class="panel ask" role="group" aria-labelledby="ask-h">
        <h3 id="ask-h">What does “${esc(c.acr)}” mean in your search?</h3>
        <p class="small muted">It has more than one common meaning. Your answer is used for this search only.</p>
        <div class="choices">${c.options.map(o => `<button type="button" class="btn" data-acr="${esc(c.acr)}" data-long="${esc(o)}">${esc(o)}</button>`).join('')}
          <button type="button" class="btn" data-acr="${esc(c.acr)}" data-long="">Search “${esc(c.acr)}” as typed</button></div>
        <form class="add-term" data-acr-form="${esc(c.acr)}" style="margin-top:10px"><label class="sr-only" for="acr-other">Other meaning</label><input id="acr-other" placeholder="Something else: type the full term"><button class="btn small" type="submit">Use</button></form>
      </div>`;
    } else {
      const amb = c.amb;
      el.innerHTML = `<div class="panel ask" role="group" aria-labelledby="ask-h">
        <h3 id="ask-h">“${esc(q)}” is used in quite different fields. Which do you mean?</h3>
        <p class="small muted">Share of OpenAlex papers using these words. With a profile, LitOrbit can usually pick for you.</p>
        <div class="choices">${amb.options.map(o => `<button type="button" class="btn" data-field="${o.id}" data-fname="${esc(o.name)}">${esc(o.name)} <span class="share">${Math.round(o.share * 100)}%</span><br><span class="tiny">${esc(o.fields.slice(0, 3).join(', '))}</span></button>`).join('')}
          <button type="button" class="btn" data-field="all">All fields</button></div>
      </div>`;
    }
  }

  function renderTrailHeader() {
    const s = S.search; const t = s.trail;
    if (inQuest()) { renderQuestHead(); return; }
    const what = { cites: 'Papers that cite', refs: 'Papers cited by', related: 'Papers related to' }[t.kind];
    const st = s.status.oa_trail;
    const failed = st && st.ok === false;
    $('#interp').innerHTML = `${failed ? `<div class="panel warn" role="alert"><strong>Could not follow this trail.</strong> ${esc(st.msg)}</div>` : ''}
      <div class="panel trail-head"><p class="small muted" style="margin:0">Following the citation trail</p>
      <h3 style="margin:.2em 0 .4em">${esc(what)} “${esc(t.seed.title)}”</h3>
      <p class="tiny" style="margin:0">${st && st.ok ? `${fmt(st.n)} fetched${st.total != null ? ` of ${fmt(st.total)}` : ''}. ` : ''}Ranked by overlap with that paper’s title and your profile; sort by date or citations below. OpenAlex cost: $${s.cost.toFixed(4)}.</p>
      <div class="row" style="margin-top:8px">${S.prevSearch ? `<button type="button" class="btn small" id="trail-back">Back to “${esc(S.prevSearch.q.length > 40 ? S.prevSearch.q.slice(0, 38) + '…' : S.prevSearch.q)}”</button>` : ''}
      ${['cites', 'refs', 'related'].filter(k => k !== t.kind).map(k => `<button type="button" class="btn small" data-trail-switch="${k}">${{ cites: 'Citing papers', refs: 'References', related: 'Similar papers' }[k]}</button>`).join('')}</div></div>`;
  }

  // ---------------------------------------------------------------- orbit: more like your saved papers
  // Starting from one or more papers, find papers with similar abstracts (OpenAlex meaning-based search on the
  // paper's own title and abstract), OpenAlex's related works, newer papers citing them and their references.
  // Ranked by the phrases they share with the starting papers. Saving some and tapping "Keep going" adds them as
  // starting papers for another round, which shows only papers not shown before.
  let orbitCache = null;
  function orbitNow() {
    const sig = `${S.saved.size}|${[...S.saved.values()].map(w => w.savedAt || '').sort().pop() || ''}`;
    if (!orbitCache || orbitCache.sig !== sig) orbitCache = { sig, terms: C.orbitTerms([...S.saved.values()]) };
    return orbitCache.terms;
  }
  const short = (t, n = 60) => (t.length > n ? t.slice(0, n - 2) + '…' : t);
  async function runLike(seeds, { round = 1, shownBefore = [] } = {}) {
    seeds = seeds.filter(w => w && w.title).slice(0, 8); if (!seeds.length) return;
    const token = ++searchToken;
    const prev = S.search && (S.search.kind === 'search' || S.search.kind === 'author') ? S.search : (S.prevSearch || null);
    const orbit = C.orbitTerms(seeds);
    const analysis = C.analyzeQuery(orbit.slice(0, 3).map(t => t.text).join(' ') || seeds[0].title, S.profile, {});
    S.search = { kind: 'like', q: seeds.length === 1 ? `Papers like “${short(seeds[0].title)}”` : `Papers like ${seeds.length} saved papers`, seeds, orbit, round, likeShown: new Set(shownBefore), likeFrom: new Map(),
      analysis, choices: {}, sense: null, pool: new Map(), ranked: [], themes: null, status: {}, pages: {}, exhausted: { oa_kw: true, oa_sem: true, crossref: true, epmc: true, oa_trail: true },
      shown: PAGE, cost: 0, sem: new Map(), dupes: 0, fetched: 0, compare: null, answer: null, startedAt: new Date().toISOString() };
    S.prevSearch = prev; S.filters.theme = null; S.ui.grading = false;
    clearSearchUI(); $('#q').value = ''; toSearchView(); navEnter(); window.scrollTo(0, 0);
    const s = S.search; const skip = new Set([...seeds.map(w => w.key), ...S.saved.keys(), ...shownBefore]);
    const add = (results, ch, seed, why) => {
      const ws = (results || []).map((r, i) => C.normOpenAlex(r, ch, i + 1)).filter(w => { const k = C.workKey(w); return !skip.has(k) && w.title; });
      ws.forEach(w => { const k = C.workKey(w); if (!s.likeFrom.has(k)) s.likeFrom.set(k, new Set()); s.likeFrom.get(k).add(`${why} “${short(seed.title, 70)}”.`); });
      C.dedupeInto(s.pool, ws);
    };
    let n = 0;
    for (const seed of seeds.slice(0, 5)) {
      n++; setLoading(`Looking for papers like ${seeds.length > 1 ? `your saved paper ${n} of ${Math.min(5, seeds.length)}` : 'this one'}…`);
      const text = `${seed.title}. ${seed.abstract || ''}`.slice(0, 1800);
      const jobs = [['like_sem', 'Similar abstract to', () => getJSON(oaURL({ 'search.semantic': text, per_page: 25, select: OA_SELECT }))]];
      const id = seed.openalexId && shortId(seed.openalexId);
      if (id) jobs.push(['like_rel', 'OpenAlex lists it as related to', () => getJSON(oaURL({ filter: `related_to:${id}`, per_page: 25, select: OA_SELECT }))],
        ['like_cite', 'Cites', () => getJSON(oaURL({ filter: `cites:${id}`, per_page: 25, sort: 'publication_date:desc', select: OA_SELECT }))],
        ['like_ref', 'Cited by', () => getJSON(oaURL({ filter: `cited_by:${id}`, per_page: 25, sort: 'cited_by_count:desc', select: OA_SELECT }))]);
      for (const [ch, why, job] of jobs) {
        const r = await job(); if (token !== searchToken) return;
        if (r.ok) { addCost(r); add(r.data.results, ch, seed, why); s.status[ch] = { ok: true }; } else s.status[ch] = { ok: false, msg: failText('OpenAlex', r) };
      }
      if (n < Math.min(5, seeds.length)) await sleep(1100); // meaning-based search allows one request a second
    }
    setLoading(null); s.fetched = s.pool.size;
    rerank(); renderAll();
    if (S.ai.status === 'ready') embedPool();
  }
  function renderLikeHeader() {
    const s = S.search; const failed = Object.values(s.status).filter(x => x && x.ok === false);
    const savedHere = [...S.saved.values()].filter(w => s.pool.has(w.key) && (w.savedAt || '') >= s.startedAt);
    $('#interp').innerHTML = `${failed.length && !s.pool.size ? `<div class="panel warn" role="alert"><strong>Could not search.</strong> ${esc(failed[0].msg)}</div>` : ''}
      <div class="panel trail-head"><p class="small muted" style="margin:0">More like ${s.seeds.length === 1 ? 'this paper' : 'these papers'}${s.round > 1 ? `, round ${s.round}` : ''}</p>
      <h3 style="margin:.2em 0 .4em">${esc(s.q)}</h3>
      ${s.orbit.length ? `<p class="small" style="margin:0 0 4px">What they have in common: ${esc(s.orbit.slice(0, 8).map(t => t.text).join(', '))}.</p>` : ''}
      <p class="tiny" style="margin:0">Found from similar abstracts, OpenAlex’s related works, newer papers citing them and their references; ranked by the phrases they share with ${s.seeds.length === 1 ? 'it' : 'them'}${S.ai.status === 'ready' ? ' and by meaning (on-device model)' : ''}. Papers you have saved${s.round > 1 ? ' or seen in earlier rounds' : ''} are left out. OpenAlex cost: $${s.cost.toFixed(4)}.</p>
      <div class="row" style="margin-top:8px">${S.prevSearch ? `<button type="button" class="btn small" id="trail-back">Back to “${esc(short(S.prevSearch.q, 40))}”</button>` : ''}
      <button type="button" class="btn small primary" id="like-more" ${savedHere.length ? '' : 'disabled'}>Keep going${savedHere.length ? ` with the ${savedHere.length} you saved here` : ''}</button></div>
      ${savedHere.length ? '' : '<p class="tiny" style="margin:6px 0 0">Save the papers that fit, then tap Keep going to search again from them as well.</p>'}</div>`;
  }

  function renderRelated() {
    const s = S.search; const a = s.analysis;
    if (s.kind !== 'search' || !s.ranked.length) return '';
    const sugg = C.relatedTerms(s.ranked, a, 8);
    const active = a.related.map(r => `<li class="chip on">+ ${esc(r.text)} <button type="button" data-related-rm="${esc(r.text)}" aria-label="Stop searching ${esc(r.text)}">×</button></li>`).join('');
    if (!sugg.length && !active) return '';
    return `<div class="related"><p class="small" style="margin:0"><strong>Related terms</strong> <span class="tiny">tap to add one to the search</span></p>
      <ul class="chips">${active}${sugg.map(t => `<li><button type="button" class="chip add" data-related-add="${esc(t.text)}">${esc(t.text)} <span class="tiny">${t.n}</span></button></li>`).join('')}</ul></div>`;
  }

  function followIndex(s) { return S.follows.findIndex(f => f.q === s.q && JSON.stringify(f.choices || {}) === JSON.stringify(s.choices || {}) && ((f.sense && f.sense.id) || null) === ((s.sense && s.sense.id) || null)); }

  function renderInterp() {
    const s = S.search;
    $('#interp-more').innerHTML = '';
    if (s.kind === 'trail') { renderTrailHeader(); return; }
    if (s.kind === 'like') { renderLikeHeader(); return; }
    if (s.kind === 'doi') {
      const st = s.status.doi || {};
      $('#interp').innerHTML = `<div class="panel ${st.ok === false ? 'warn' : ''}"><strong>${st.ok === false ? 'No paper found for this DOI.' : 'Paper found from its DOI.'}</strong> <code>${esc(s.q)}</code>
        <p class="tiny" style="margin:4px 0 0">${esc(st.msg || 'Use Explore on the card to see papers citing it, its references or similar papers.')}</p></div>`;
      return;
    }
    const a = s.analysis;
    const bits = [];
    bits.push(`<p>Keyword search: <code>${esc(a.keywordQuery)}</code></p>`);
    const chips = [];
    a.acronyms.forEach(x => chips.push(`<li class="chip">${esc(x.acr)} = ${esc(x.long)} <span class="tiny">(${esc(x.how)})</span> <button type="button" title="Search ${esc(x.acr)} as typed" aria-label="Remove meaning for ${esc(x.acr)}" data-unacr="${esc(x.acr)}">×</button></li>`));
    a.expansions.forEach(x => chips.push(`<li><button type="button" class="chip toggle ${x.on ? '' : 'off'}" aria-pressed="${x.on}" data-exp="${esc(x.text)}" title="${x.on ? 'Tap to stop searching this synonym' : 'Tap to include this synonym'}">${x.on ? '+' : ''} ${esc(x.text)} <span class="tiny">for ${esc(x.for)}</span></button></li>`));
    if (s.sense) chips.push(`<li class="chip">Limited to ${esc(s.sense.name)} ${s.senseAuto ? '<span class="tiny">(picked from your profile)</span>' : ''} <button type="button" data-unfield="1" aria-label="Search all fields instead">×</button></li>`);
    if (chips.length) bits.push(`<ul class="chips" aria-label="How your search was interpreted">${chips.join('')}</ul>`);
    if (S.settings.semantic) bits.push(`<p class="small">Also searched by meaning: <code>${esc(a.semanticQuery)}</code></p>`);
    const st = s.status;
    const rows = ['groupby', 'oa_kw', 'oa_sem', 'crossref', 'epmc'].filter(k => st[k]).map(k => {
      const x = st[k];
      if (x.skip) return `<li class="skip">${esc(x.label)}: ${esc(x.msg)}</li>`;
      if (x.pending) return `<li class="skip">${esc(x.label)}: ${x.retrying ? 'no answer yet, trying again…' : 'still answering…'}</li>`;
      if (!x.ok) return `<li class="fail">${esc(x.label)}: ${esc(x.msg)}</li>`;
      return `<li>${esc(x.label)}: ${fmt(x.n)} fetched${x.total != null ? ` of ${fmt(x.total)} matches` : ''}</li>`;
    });
    bits.push(`<ul class="sources">${rows.join('')}</ul>`);
    bits.push(`<p class="tiny">${fmt(s.pool.size)} unique papers after merging ${fmt(s.dupes)} duplicates. OpenAlex cost for this search: $${s.cost.toFixed(3)} (session $${S.sessionCost.toFixed(3)}; free allowance $${S.settings.apiKey ? '1.00' : '0.10'} a day${S.settings.apiKey ? ' with your key' : ' without a key'}). ${esc(budgetText(true))}${!S.settings.apiKey ? ' <a href="#key">Get a free key</a> for 10× more.' : ''}${S.ai.status === 'ready' ? ' Re-ranked with the on-device model.' : ''}</p>`);
    const failed = Object.values(st).filter(x => x && x.ok === false);
    const keyLink = !S.settings.apiKey && failed.some(x => /free daily allowance/.test(x.msg)) ? ' <a href="#key">Get a free key now</a>.' : '';
    const failedKeys = Object.keys(st).filter(k => st[k] && st[k].ok === false);
    // The main source is OpenAlex's keyword search (or the citation lookup on a trail). If it answered, a missing
    // extra source (Crossref, Europe PMC, meaning-based search, the field check) is a note, not a warning.
    const mainFailed = failedKeys.some(k => k === 'oa_kw' || k === 'oa_trail' || /free daily allowance/.test(st[k].msg));
    const retryable = failedKeys.filter(k => k === 'crossref' || k === 'epmc');
    const warn = !failed.length ? '' : !mainFailed
      ? `<div class="panel note" role="status">${failedKeys.map(k => esc(st[k].label)).join(' and ')} did not answer this time, so a few papers found only there may be missing. The main search (OpenAlex) worked. ${retryable.map(k => `<button type="button" class="btn small" data-retry="${k}">Try ${esc(st[k].label)} again</button>`).join(' ')}</div>`
      : `<div class="panel warn" role="alert"><strong>These results are incomplete.</strong> ${[...new Set(failed.map(x => x.msg))].map(esc).join(' ')}${keyLink}</div>`;
    const fi = followIndex(s);
    const since = s.since ? `<div class="panel since"><strong>Papers published since ${esc(s.since)}</strong> for “${esc(s.q)}”. ${s.pool.size ? '' : 'Nothing new yet.'} <span class="tiny">Uses publication dates, so papers indexed late with older dates can be missed.</span></div>` : '';
    const follow = `<div class="row follow-row"><button type="button" class="btn small" id="follow-toggle" aria-pressed="${fi >= 0}">${fi >= 0 ? 'Following this search' : 'Follow this search'}</button><span class="tiny">${fi >= 0 ? 'Check it for new papers from the Saved tab.' : 'Keep it on this device and check later for new papers.'}</span></div>`;
    $('#interp').innerHTML = `${warn}${since}${sourcesLine(s)}${renderRelated()}${follow}`;
    $('#interp-more').innerHTML = `<details class="panel interp"><summary class="small"><strong>How this was searched</strong></summary>${bits.join('')}</details>`;
  }

  // Always visible above the results: which databases answered this search and how many papers each gave.
  function sourcesLine(s) {
    const st = s.status || {}; const parts = [];
    const oa = ['oa_kw', 'oa_sem', 'oa_rel', 'oa_recent'].map(k => st[k]).filter(Boolean);
    if (oa.length) {
      const n = oa.filter(x => x.ok).reduce((a, x) => a + (x.n || 0), 0);
      const bad = oa.filter(x => x.ok === false).map(x => String(x.label).replace(/^OpenAlex /, ''));
      parts.push(oa.every(x => x.ok === false) ? ['fail', 'OpenAlex', 'no answer'] : oa.some(x => x.pending) ? ['wait', 'OpenAlex', 'searching…'] : ['ok', 'OpenAlex', fmt(n) + (bad.length ? ` (${bad.join(', ')} did not answer)` : '')]);
    }
    [['crossref', 'Crossref'], ['epmc', 'Europe PMC']].forEach(([k, name]) => {
      const x = st[k];
      if (!S.settings[k]) parts.push(['off', name, 'off in Settings']);
      else if (!x) return;
      else if (x.pending) parts.push(['wait', name, x.retrying ? 'trying again…' : 'searching…']);
      else if (x.ok === false) parts.push(['fail', name, 'no answer']);
      else parts.push(['ok', name, fmt(x.n || 0)]);
    });
    if (!parts.length) return '';
    const mark = { ok: '✓', wait: '…', fail: '✕', off: '–' };
    return `<p class="srcline" role="status"><span class="tiny">Searched:</span> ${parts.map(([c, name, v]) => `<span class="src ${c}"><span aria-hidden="true">${mark[c]}</span> ${esc(name)} ${c === 'ok' ? `<b>${esc(v)}</b>` : `<i>${esc(v)}</i>`}</span>`).join(' ')}</p>`;
  }
  // About › Settings: test, from this device, that each database answers (tiny requests; the OpenAlex one is free).
  let srcCheck = null;
  async function checkSources() {
    const list = [['OpenAlex', PROBE + (S.settings.apiKey ? `&api_key=${encodeURIComponent(S.settings.apiKey.trim())}` : '')], ['Crossref', `${CR}/works?rows=1&select=DOI&query.bibliographic=exciton`], ['Europe PMC', `${EP}/search?query=exciton&format=json&pageSize=1&resultType=lite`]];
    srcCheck = { running: true, rows: list.map(([name]) => ({ name })) }; renderSourceCheck();
    srcCheck.rows = await Promise.all(list.map(async ([name, url]) => {
      const t0 = performance.now(); const r = await getJSON(url, { timeout: 15000, retries: 0 });
      return { name, ok: r.ok, ms: Math.round(performance.now() - t0), msg: r.ok ? '' : failText(name, r) };
    }));
    srcCheck.running = false; srcCheck.at = new Date(); renderSourceCheck();
  }
  function renderSourceCheck() {
    const el = $('#src-check'); if (!el) return;
    if (!srcCheck) { el.innerHTML = ''; return; }
    const off = { 'Crossref': !S.settings.crossref, 'Europe PMC': !S.settings.epmc };
    el.innerHTML = `<ul class="src-check">${srcCheck.rows.map(r => `<li class="${srcCheck.running ? 'wait' : r.ok ? 'ok' : 'fail'}"><strong>${esc(r.name)}</strong>: ${srcCheck.running ? 'checking…' : r.ok ? `answering (${(r.ms / 1000).toFixed(1)} s)${off[r.name] ? ', but it is turned off below, so searches skip it' : ''}` : `${esc(r.msg.replace(r.name + ' ', ''))} Searches still use the other databases; try again in a few minutes.`}</li>`).join('')}</ul>
      ${!srcCheck.running ? `<p class="tiny">Checked from this device at ${esc(srcCheck.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}.</p>` : ''}`;
  }

  // A fixed, faint starfield behind the theme map (seeded, so it does not jump between renders).
  function stars(W, H) {
    let seed = 42; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    let out = '';
    for (let i = 0; i < 46; i++) out += `<circle cx="${(rnd() * W).toFixed(1)}" cy="${(rnd() * H).toFixed(1)}" r="${(0.4 + rnd() * 0.9).toFixed(2)}" opacity="${(0.12 + rnd() * 0.35).toFixed(2)}"/>`;
    return out;
  }
  function renderMap() {
    const s = S.search;
    if (!s.themes || !s.ranked.length || (s.kind !== 'search' && s.kind !== 'trail')) { $('#map-holder').innerHTML = ''; return; }
    const { themes, hasProfile: hp } = s.themes;
    const top = themes.filter(t => t.id !== 'none').slice(0, 12);
    if (top.length < 2) { $('#map-holder').innerHTML = ''; return; }
    // Phones get a tighter layout with numbered bubbles (the list below is the key); wider screens also get text labels.
    const narrow = ($('#map-holder').clientWidth || window.innerWidth) < 520;
    const W = narrow ? 360 : 470, H = narrow ? 290 : 330, cx = W / 2, cy = H / 2, R1 = narrow ? 64 : 74, R2 = narrow ? 120 : 132, SQ = 0.82;
    const num = new Map(top.map((t, i) => [t.id, i + 1]));
    let inner = top.filter(t => t.close), outer = top.filter(t => !t.close);
    if (inner.length > 6) { outer = inner.slice(6).concat(outer); inner = inner.slice(0, 6); } // keep the inner ring legible
    const maxC = Math.max(...top.map(t => t.count));
    const place = (arr, R, offset) => arr.map((t, i) => {
      const ang = offset + (2 * Math.PI * i) / Math.max(arr.length, 1);
      const rr = arr.length === 1 && R === R1 ? R * 0.75 : R;
      return { t, ang, x: cx + rr * Math.cos(ang), y: cy + rr * Math.sin(ang) * SQ, r: (narrow ? 10 : 8) + (narrow ? 11 : 13) * Math.sqrt(t.count / maxC) };
    });
    const nodes = [...place(inner, R1, -Math.PI / 2 + 0.3), ...place(outer, R2, -Math.PI / 2 + 0.05)];
    const sel = S.filters.theme;
    const dimFor = t => (hp && S.mode === 'close' && !t.close) || (hp && S.mode === 'adjacent' && t.close);
    const short = t => (t.name.length > 20 ? t.name.slice(0, 19).replace(/\s+\S*$/, '') + '…' : t.name);
    // Label the larger themes only; place each label on the outward side of its bubble.
    const labelled = new Set(narrow ? [] : nodes.slice().sort((a, b) => b.t.count - a.t.count).slice(0, 8).map(n => n.t.id));
    const label = n => {
      const c = Math.cos(n.ang), sn = Math.sin(n.ang);
      const lx = n.x + c * (n.r + 5), ly = n.y + sn * (n.r + 5) * SQ + 4;
      const anchor = Math.abs(c) < 0.35 ? 'middle' : (c > 0 ? 'start' : 'end');
      const dy = Math.abs(c) < 0.35 ? (sn < 0 ? -4 : 8) : 0;
      return `<text x="${lx.toFixed(1)}" y="${(ly + dy).toFixed(1)}" style="text-anchor:${anchor}">${esc(short(n.t))}</text>`;
    };
    const svg = `<svg class="map-svg${narrow ? ' narrow' : ''}" viewBox="0 0 ${W} ${H}" role="group" aria-label="Map of research themes in these results: ${inner.length} ${hp ? 'close to your profile' : 'at the core of your search'}, ${outer.length} ${hp ? 'adjacent' : 'further out'}. The same themes are listed below.">
      <g class="sky" aria-hidden="true">${stars(W, H)}</g>
      <ellipse class="ring" cx="${cx}" cy="${cy}" rx="${R1}" ry="${R1 * SQ}"/><ellipse class="ring" cx="${cx}" cy="${cy}" rx="${R2}" ry="${R2 * SQ}"/>
      <circle class="hub" cx="${cx}" cy="${cy}" r="18"/><text class="hub-label" x="${cx}" y="${cy + 3.5}">${hp ? 'you' : 'query'}</text>
      ${nodes.map(n => {
        const cls = ['node', n.t.close ? 'close' : 'adj', dimFor(n.t) ? 'dim' : '', sel === n.t.id ? 'sel' : ''].join(' ');
        return `<g class="${cls}" data-theme="${esc(n.t.id)}" tabindex="0" role="button" aria-label="${esc(n.t.name)}: ${n.t.count} papers${n.t.emerging ? ', emerging' : ''}">
          <title>${esc(n.t.name)} (${n.t.count} papers${n.t.emerging ? ', many recent' : ''})</title>
          ${n.t.emerging ? `<circle class="emerge" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${(n.r + 4).toFixed(1)}"/>` : ''}
          <circle class="b" cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r.toFixed(1)}"/>
          <text class="n" x="${n.x.toFixed(1)}" y="${(n.y + (narrow ? 4.5 : 3.5)).toFixed(1)}" aria-hidden="true">${num.get(n.t.id)}</text>
          ${labelled.has(n.t.id) ? label(n) : ''}
        </g>`;
      }).join('')}
    </svg>`;
    const legend = `<div class="legend"><span><i style="background:var(--close)"></i>${hp ? 'Close to your profile' : 'Most of the top results'}</span><span><i style="background:var(--adj)"></i>${hp ? 'Adjacent to your profile' : 'Further from the top results'}</span><span><i class="e"></i>Emerging: many papers from the last 3 years</span></div>`;
    const list = `<ul class="theme-list">${top.map(t => `<li><button type="button" data-theme="${esc(t.id)}" aria-pressed="${sel === t.id}"><span class="dot ${t.close ? 'close' : 'adj'}" aria-hidden="true">${num.get(t.id)}</span><span class="tl"><span>${esc(t.name)}</span><span class="meta">${t.count} paper${t.count === 1 ? '' : 's'}${t.field ? `, ${esc(t.field)}` : ''}${t.emerging ? ', emerging' : ''}</span></span></button></li>`).join('')}</ul>`;
    const wasOpen = $('#map-holder details') ? $('#map-holder details').open : true;
    $('#map-holder').innerHTML = `<details class="map" ${wasOpen ? 'open' : ''}><summary>Theme map <span class="map-n">${top.length} themes</span></summary>
      <p class="small muted">Themes are the OpenAlex topics of the papers found. ${hp ? 'Inner ring: themes that overlap your profile. Outer ring: adjacent themes.' : 'Inner ring: themes holding most of the top results.'} Bigger bubbles hold more papers; numbers match the list below. Tap a theme to see only its papers.</p>
      ${svg}${legend}${list}</details>`;
  }

  function renderFilterbar(vis) {
    const f = S.filters; const s = S.search;
    const chips = [];
    if (f.cats.size < CATS.length) chips.push(`<li class="chip">${[...f.cats].map(c => CATS.find(x => x[0] === c)[1].split(' ')[0]).join(', ')} <button data-clear="cats" aria-label="Clear type filter">×</button></li>`);
    if (f.hideInferred) chips.push(`<li class="chip">No inferred types <button data-clear="hideInferred" aria-label="Clear">×</button></li>`);
    if (f.yearFrom || f.yearTo) chips.push(`<li class="chip">${esc(f.yearFrom || '…')}–${esc(f.yearTo || '…')} <button data-clear="years" aria-label="Clear year filter">×</button></li>`);
    if (f.oaOnly) chips.push(`<li class="chip">Open access <button data-clear="oaOnly" aria-label="Clear">×</button></li>`);
    if (f.theme && s.themes) { const t = s.themes.themes.find(x => x.id === f.theme); if (t) chips.push(`<li class="chip">Theme: ${esc(t.name)} <button data-clear="theme" aria-label="Clear theme">×</button></li>`); }
    const canSwipe = s.kind !== 'author' && !inQuest() && vis.some(w => !S.saved.has(w.key) && !S.later.has(w.key));
    $('#filterbar').innerHTML = `<div class="filterbar">${canSwipe ? '<button type="button" class="btn small swipe-btn" id="swipe-open"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="3.5" width="12" height="17" rx="3"/><path d="M2.5 9.5 1 12l1.5 2.5M21.5 9.5 23 12l-1.5 2.5"/></svg>Swipe to sort</button>' : ''}<button type="button" class="btn small" id="open-filters"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>Filters${filtersActive() ? ' (on)' : ''}</button>${S.ui.grading && s.kind === 'search' ? '<button type="button" class="btn small" id="grade-toggle" aria-pressed="true">Done grading</button>' : ''}
      <ul class="chips" style="margin:0">${chips.join('')}</ul><div class="fb-meta"><label class="sortsel"><span class="sr-only">Sort results</span><select id="sort">${sortOptions(s)}</select></label><span class="count">${s.kind === 'author' ? `${fmt(vis.length)} works` : grading() ? `${gradingList().length} to grade` : `${Math.min(s.shown, vis.length)} of ${vis.length} shown`}</span></div></div>`;
  }

  function sortOptions(s) {
    const opt = (v, label, on) => `<option value="${v}" ${on ? 'selected' : ''}>${label}</option>`;
    if (s.kind === 'author' && !hasProfile()) return opt('best', 'Newest first', S.sort !== 'cited') + opt('cited', 'Most cited', S.sort === 'cited');
    return opt('best', s.kind === 'author' ? 'Closest to my work' : 'Best match', S.sort === 'best') + opt('newest', 'Newest first', S.sort === 'newest') + opt('cited', 'Most cited', S.sort === 'cited');
  }
  // Author names as buttons that open that author's works (when OpenAlex gives an author id).
  function authorLinks(w, n) {
    const names = w.authors || []; const ids = w.authorIds || [];
    const shown = names.slice(0, n).map((name, i) => ids[i] ? `<button type="button" class="auth" data-author-id="${esc(shortId(ids[i]))}" data-author-name="${esc(name)}">${esc(name)}</button>` : esc(name));
    return shown.join(', ') + (names.length > n ? ' et al.' : '');
  }
  function primaryLink(w) { return safeUrl(w.doi ? `https://doi.org/${w.doi}` : w.landing) || safeUrl(w.oaUrl) || safeUrl(w.openalexId); }

  function highlight(text, hset) {
    return text.split(/([\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*)/u).map((part, i) => {
      if (i % 2 === 1 && hset.has(C.stem(part)) && part.length > 2) return `<mark>${esc(part)}</mark>`;
      return esc(part);
    }).join('');
  }

  function paperHTML(w, i, c, hset) {
    const ex = C.explain(w, c);
    const ti = w.typeInfo;
    const hp = c.hasProfile;
    const closeCls = hp ? (w.rank.prof >= 0.25 ? 'close' : (w.rank.prof < 0.08 ? 'adj' : '')) : '';
    const lvl = Math.max(1, Math.min(5, Math.ceil(5 * Math.max(0, w.rank.score) / (c.topScore || 1))));
    const lvlName = ['', 'weak', 'weak', 'fair', 'good', 'strong'][lvl];
    const meter = `<span class="meter m${lvl}" role="img" aria-label="Match ${lvlName}${closeCls === 'close' ? ', close to your work' : closeCls === 'adj' ? ', outside your listed areas' : ''}" title="Match: ${lvlName}"><i></i><i></i><i></i><i></i><i></i></span>`;
    const authors = authorLinks(w, 3);
    const saved = S.saved.has(w.key);
    const link = primaryLink(w);
    const free = safeUrl(w.oaUrl) && w.isOA ? safeUrl(w.oaUrl) : '';
    const pdf = safeUrl(w.pdf);
    const open = S.ui.openDetails.has(w.key);
    const reasons = ex.reasons.map(r => `<li class="${esc(r.kind)}">${esc(r.text)}</li>`).join('')
      + (w.rank.taste > 0.025 ? '<li class="profile">Like papers you kept while swiping.</li>' : '')
      + (w.rank.orbit ? `<li class="profile">Close to papers you saved: ${esc(w.rank.orbit.hits.join(', '))}.</li>` : '');
    const ev = ex.evidence ? `<blockquote>“${highlight(ex.evidence.text, hset)}${ex.evidence.truncated ? '…' : ''}”<cite>From the abstract (${esc(ex.evidence.from)})</cite></blockquote>` : '';
    const sem = w.rank.sem ? `; model similarity to query ${w.rank.sem.q.toFixed(2)}${w.rank.sem.p != null ? `, to profile ${w.rank.sem.p.toFixed(2)}` : ''}` : '';
    const absOpen = S.ui.openAbstracts.has(w.key);
    const kid = cssId(w.key);
    // A card: what the paper is, why it is here, then four actions. Citation trails, links and the score are in ⋯.
    return `<li class="paper ${closeCls}" data-key="${esc(w.key)}">
      <div class="badges">${S.search && S.search.since && w.date && w.date >= S.search.since ? '<span class="badge new">New</span>' : ''}<span class="badge ${esc(ti.conf)}" title="${esc(ti.why)}">${esc(ti.label)}</span>${w.isOA ? '<span class="badge oa">Open access</span>' : ''}${w.retracted ? '<span class="badge warn">Retracted</span>' : ''}${w.cites ? `<span class="badge">Cited by ${fmt(w.cites)}</span>` : ''}${meter}</div>
      <h3 id="t-${kid}">${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(w.title)}</a>` : esc(w.title)}</h3>
      ${authors ? `<p class="byline">${authors}</p>` : ''}
      ${w.venue || w.year ? `<p class="publine">${w.venue ? `<span class="venue">${esc(w.venue)}</span>` : ''}${w.venue && w.year ? ', ' : ''}${w.year ? `<span class="year">${w.year}</span>` : ''}</p>` : ''}
      <div class="why"><p class="why-h">Why it’s here</p><ul>${reasons}</ul>${ev}${ex.note ? `<p class="note">${esc(ex.note)}</p>` : ''}</div>
      ${w.abstract ? `<div class="abstract" id="abs-${kid}" ${absOpen ? '' : 'hidden'}><p class="abs-h">Abstract${w.abstractFrom ? ` <span class="tiny">from ${esc(w.abstractFrom)}</span>` : ''}</p><p>${highlight(w.abstract, hset)}</p></div>` : ''}
      ${grading() ? gradeHTML(w) : ''}
      <div class="actions card-actions">
        <button type="button" class="act save" data-save="${esc(w.key)}" aria-pressed="${saved}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 3.8h11v16.7l-5.5-3.9-5.5 3.9z"/></svg><span>${saved ? 'Saved' : 'Save'}</span></button>
        ${w.abstract ? `<button type="button" class="act" data-abstract="${esc(w.key)}" aria-expanded="${absOpen}" aria-controls="abs-${kid}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 6h14M5 10.5h14M5 15h9"/></svg><span>Abstract</span></button>` : '<span class="act none" aria-hidden="true"></span>'}
        ${w.doi ? `<a class="act" href="https://doi.org/${esc(w.doi)}" target="_blank" rel="noopener" aria-label="DOI: open the publisher’s page"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg><span>DOI</span></a>` : link ? `<a class="act" href="${esc(link)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg><span>Source</span></a>` : '<span class="act none" aria-hidden="true"></span>'}
        <button type="button" class="act" data-like="${esc(w.key)}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.6"/><circle cx="12" cy="12" r="8" stroke-dasharray="3 3"/></svg><span>More like this</span></button>
        <button type="button" class="act more" data-card-menu="${esc(w.key)}" aria-haspopup="dialog" aria-label="More actions" aria-describedby="t-${kid}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg></button>
      </div>
      ${inQuest() ? questCardHTML(w) : ''}
      <div class="details" ${open ? '' : 'hidden'}><dl>
        <dt>Type</dt><dd>${esc(ti.label)}: ${esc(ti.why)}</dd>
        ${w.topic ? `<dt>Topic</dt><dd>${esc(w.topic.name)} (${esc(w.topic.field || '')})</dd>` : ''}
        ${w.doi ? `<dt>DOI</dt><dd><a href="https://doi.org/${esc(w.doi)}" target="_blank" rel="noopener">${esc(w.doi)}</a></dd>` : ''}
        <dt>Found by</dt><dd>${esc(Object.keys(w.ranks).map(k => ((CHANNEL_NAMES[k] || k) + ` #${w.ranks[k]}`)).join(', '))}</dd>
        ${w.openalexId ? `<dt>Record</dt><dd><a href="${esc(safeUrl(w.openalexId))}" target="_blank" rel="noopener">OpenAlex</a></dd>` : ''}
        <dt>Score</dt><dd>${w.rank.score.toFixed(2)} (search match ${w.rank.q.toFixed(2)}, source rank ${w.rank.rrf.toFixed(2)}${hp ? `, profile ${w.rank.prof.toFixed(2)}` : ''}${sem})</dd>
      </dl></div>
    </li>`;
  }

  const cssId = k => String(k).replace(/[^A-Za-z0-9_-]/g, '_');
  // ⋯ on a card: the citation trail, the paper's links, and the details and score.
  function openCardMenu(key) {
    const w = S.search && S.search.pool.get(key); if (!w) return;
    const link = primaryLink(w); const free = safeUrl(w.oaUrl) && w.isOA ? safeUrl(w.oaUrl) : ''; const pdf = safeUrl(w.pdf);
    const k = esc(w.key); const open = S.ui.openDetails.has(w.key);
    const item = (attrs, label, sub) => `<button type="button" class="menu-item" ${attrs}><span>${label}</span>${sub ? `<small>${sub}</small>` : ''}</button>`;
    const ext = (href, label, sub) => `<a class="menu-item" href="${esc(href)}" target="_blank" rel="noopener"><span>${label}</span>${sub ? `<small>${sub}</small>` : ''}</a>`;
    const explore = w.openalexId && !inQuest() ? `<h4 class="menu-h">Follow the citation trail</h4><div class="menu-list">
        ${w.cites ? item(`data-trail="cites" data-key="${k}"`, `Cited by ${fmt(w.cites)}`, 'Later papers that cite this one') : ''}
        ${item(`data-trail="refs" data-key="${k}"`, 'References', 'Papers this one cites')}
        ${item(`data-trail="related" data-key="${k}"`, 'Similar papers', 'Related works listed by OpenAlex')}
        ${item(`class="quest-go" data-quest-start="origin" data-key="${k}"`, 'Trace its origin', 'Step back through references to where the idea started')}
      </div>` : '';
    const links = [link ? ext(link, w.doi ? 'Publisher page' : 'Source page', w.doi ? esc(w.doi) : '') : '',
      free && free !== link ? ext(free, 'Free full text', w.oaHost ? esc(w.oaHost) : '') : '', pdf && pdf !== free ? ext(pdf, 'PDF', '') : '',
      w.openalexId ? ext(safeUrl(w.openalexId), 'OpenAlex record', '') : ''].filter(Boolean).join('');
    openSheet(`<h3 id="sheet-h" class="sheet-title">${esc(w.title)}</h3>
      ${explore}
      ${links ? `<h4 class="menu-h">Read it</h4><div class="menu-list">${links}</div>` : ''}
      <h4 class="menu-h">This result</h4><div class="menu-list">${item(`data-details="${k}" data-key="${k}"`, open ? 'Hide details and score' : 'Details and score', 'Type, topic, which databases found it, and how it was ranked')}</div>
      <button type="button" class="btn sheet-cancel" data-close-sheet>Close</button>`, 'card');
  }
  // Run what was picked in a paper's ⋯ sheet once the sheet (and its history entry) is gone.
  function cardAction(d) {
    const w = S.search && S.search.pool.get(d.key || d.details || d.like); if (!w) return;
    if (d.trail) { runTrail(w, d.trail); return; }
    if (d.questStart) { startQuest(w, d.questStart); return; }
    if (d.details) {
      const li = document.querySelector(`#results .paper[data-key="${CSS.escape(w.key)}"]`); const box = li && $('.details', li);
      if (!box) return; box.hidden = !box.hidden; box.hidden ? S.ui.openDetails.delete(w.key) : S.ui.openDetails.add(w.key);
      if (!box.hidden) box.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
    }
  }
  // The ⋯ in the header: Settings, About, appearance, install, the main app.
  function openMenu() {
    const a = currentAppearance();
    const seg = ['auto', 'light', 'dark'].map(x => `<button type="button" data-menu-appearance="${x}" aria-pressed="${a === x}">${APPEARANCE_ICONS[x]}<span>${x === 'auto' ? 'Auto' : APPEARANCE_NAMES[x]}</span></button>`).join('');
    const item = (view, label, sub) => `<button type="button" class="menu-item" data-menu="${view}"><span>${label}</span><small>${sub}</small></button>`;
    openSheet(`<h3 id="sheet-h" class="sr-only">More</h3>
      <div class="menu-list">
        ${item('settings', 'Settings', 'Databases, ranking, OpenAlex key, AI answers')}
        ${item('about', 'About LitOrbit', 'How it works, what leaves your device, costs')}
        ${isStandalone() ? '' : item('install', 'Install as an app', 'Home screen icon, opens offline')}
        <a class="menu-item" href="../"><span>Open the main app</span><small>LitOrbit without the Lab experiments</small></a>
      </div>
      <h4 class="menu-h" id="menu-appearance-h">Appearance</h4>
      <div class="seg" role="group" aria-labelledby="menu-appearance-h">${seg}</div>
      <button type="button" class="btn sheet-cancel" data-close-sheet>Close</button>`, 'menu');
  }

  function renderResults() {
    const s = S.search;
    const vis = visibleWorks();
    renderFilterbar(vis);
    const c = ctx(); const hset = C.highlightStems(c);
    if (inQuest()) { const sg = questSuggestion(); [sg.leap, sg.close].forEach(x => { if (!x) return; const i = vis.findIndex(w => w.key === x.key); if (i > 0) vis.unshift(vis.splice(i, 1)[0]); }); }
    const list = grading() ? gradingList() : vis.slice(0, s.shown);
    c.topScore = vis.reduce((m, w) => Math.max(m, w.rank ? w.rank.score : 0), 0.0001);
    $('#grade-note').innerHTML = grading() ? gradeNoteHTML(list) : '';
    if (!s.ranked.length) {
      const anyFail = Object.values(s.status).some(x => x && x.ok === false);
      $('#results').innerHTML = `<li class="panel">${anyFail ? 'No results could be fetched. See the messages above.' : 'No papers matched. Try fewer or broader words, or turn off a field restriction.'}</li>`;
    } else if (!vis.length) {
      $('#results').innerHTML = `<li class="panel">None of the ${s.ranked.length} papers fetched so far pass your filters. ${serverFilterButton()}</li>`;
    } else {
      $('#results').innerHTML = list.map((w, i) => paperHTML(w, i, c, hset)).join('');
    }
    const more = [];
    if (grading()) { $('#more').innerHTML = '<button type="button" class="btn" id="grade-done">Done grading</button>'; return; }
    if (vis.length > s.shown) more.push(`<button type="button" class="btn" id="show-more">Show ${Math.min(PAGE, vis.length - s.shown)} more</button>`);
    else if (s.ranked.length) {
      const chans = s.kind === 'trail' ? ['oa_trail'] : ['oa_kw', 'oa_sem', 'crossref', 'epmc'];
      const canFetch = chans.some(k => !s.exhausted[k] && (k !== 'oa_sem' || S.settings.semantic) && (k !== 'crossref' || S.settings.crossref) && (k !== 'epmc' || S.settings.epmc));
      if (canFetch) more.push(`<button type="button" class="btn" id="fetch-more">Get more results from the databases</button><span class="tiny">${s.kind === 'trail' ? 'A citation lookup costs very little (about $0.0001).' : 'Uses about $0.002 of the OpenAlex free allowance.'}</span>`);
      else more.push(`<span class="small muted">That is everything these sources returned for this search.</span>`);
    }
    if (s.kind === 'search' && filtersActive() && vis.length < 8 && s.ranked.length && !s.serverFilters) more.push(serverFilterButton());
    const b = S.budget;
    if (b && (!b.keyed || b.remaining < b.limit * 0.2)) more.push(`<p class="tiny allowance">${esc(budgetText(true))}${b.keyed ? '' : ' <a href="#key">Get a free key</a> for 10× more.'}</p>`);
    $('#more').innerHTML = more.join('');
  }
  function serverFilterButton() {
    const f = S.filters;
    const canServer = f.yearFrom || f.yearTo || f.oaOnly || (f.cats.size === 1 && (f.cats.has('review') || f.cats.has('preprint')));
    return canServer ? `<button type="button" class="btn small" id="server-filter">Search the databases again with these filters</button>` : '';
  }

  function renderCompare() {
    const s = S.search;
    if (!s.ranked.length || s.kind !== 'search') { $('#compare-holder').innerHTML = ''; return; }
    const gs = `https://scholar.google.com/scholar?q=${encodeURIComponent(s.q)}`;
    const cmp = s.compare;
    let out = '';
    if (cmp) {
      const found = cmp.rows.filter(r => r.found);
      out = `<p class="small"><strong>${found.length} of ${cmp.rows.length}</strong> pasted titles are in LitOrbit’s ${fmt(s.ranked.length)} fetched results${found.length ? ` (positions ${found.map(r => r.position).join(', ')} in the current ranking)` : ''}.</p>
        <ul>${cmp.rows.map(r => `<li class="${r.found ? 'found' : 'missing'}">${r.found ? `#${r.position}` : (r.oa ? esc(r.oa) : 'Not retrieved')}: ${esc(r.line)}</li>`).join('')}</ul>
        ${cmp.rows.some(r => !r.found && !r.oa) ? `<button type="button" class="btn small" id="cmp-check">Check OpenAlex for the missing titles</button> <span class="tiny">Sends those titles to OpenAlex; about $0.001 each.</span>` : ''}`;
    }
    $('#compare-holder').innerHTML = `<details class="compare panel" ${cmp ? 'open' : ''}><summary>Compare with Google Scholar</summary>
      <p class="small">LitOrbit cannot query Google Scholar. To compare coverage, <a href="${esc(gs)}" target="_blank" rel="noopener">open the same search in Google Scholar</a>, copy the result titles, and paste them here, one per line.</p>
      <label class="sr-only" for="cmp-text">Titles from Google Scholar</label><textarea id="cmp-text" placeholder="One title per line">${cmp ? esc(cmp.text) : ''}</textarea>
      <div class="row" style="margin-top:8px"><button type="button" class="btn small" id="cmp-run">Compare</button></div>${out}</details>`;
  }

  function renderAll() {
    if (!S.search || S.search.kind === 'authorpick') return;
    if (S.search.kind === 'quest') { renderQuestSummary(); return; }
    if (S.search.kind === 'author') { renderModes(); renderAuthorView(); return; }
    renderModes(); renderInterp(); renderMap(); renderAnswer(); renderResults(); renderCompare();
  }

  // ---------------------------------------------------------------- filters sheet
  function openFilters() {
    const f = S.filters;
    openSheet(`<h3 id="sheet-h">Filter results</h3>
        <fieldset><legend>Publication type</legend>
          ${CATS.map(([k, label, sub]) => `<label class="check"><input type="checkbox" name="cat" value="${k}" ${f.cats.has(k) ? 'checked' : ''}><span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</span></label>`).join('')}
          <label class="check"><input type="checkbox" id="f-inferred" ${f.hideInferred ? 'checked' : ''}><span>Hide types that are only inferred<small>Types marked with ? come from title or abstract wording, not from the database.</small></span></label>
        </fieldset>
        <fieldset><legend>Year published</legend>
          <div class="years"><label class="sr-only" for="f-y1">From year</label><input id="f-y1" inputmode="numeric" placeholder="From" value="${esc(f.yearFrom)}"> to <label class="sr-only" for="f-y2">To year</label><input id="f-y2" inputmode="numeric" placeholder="To" value="${esc(f.yearTo)}"></div>
        </fieldset>
        <fieldset><legend>Access</legend><label class="check"><input type="checkbox" id="f-oa" ${f.oaOnly ? 'checked' : ''}><span>Open access only</span></label></fieldset>
        <div class="row"><button type="button" class="btn primary" id="apply-filters">Apply</button><button type="button" class="btn" id="reset-filters">Reset</button><button type="button" class="btn link" data-close-sheet>Cancel</button></div>
        <p class="tiny" style="margin-top:12px">Filters apply to the papers already fetched. If few remain, you can search the databases again with them.</p>
        ${S.search && S.search.kind === 'search' ? `<h4 class="menu-h">Benchmark (Lab)</h4><button type="button" class="btn" id="grade-toggle" aria-pressed="${S.ui.grading}">${S.ui.grading ? 'Done grading' : 'Grade these results'}</button><p class="tiny">Mark how relevant each paper is. Your grades measure how well the ranking works (Profile › Graded searches).</p>` : ''}`, 'filters');
  }
  // Bottom sheets (filters, the ⋯ menu, a paper's actions) have their own history entry, so back closes them.
  // `then` runs once that entry is gone, so an action picked in a sheet adds its own entry in the right place.
  let sheetOpener = null;
  function openSheet(html, kind, label) {
    sheetOpener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
    $('#sheet-root').innerHTML = `<div class="sheet-backdrop" data-close-sheet></div><div class="sheet" data-kind="${kind}" role="dialog" aria-modal="true" aria-labelledby="sheet-h"><div class="sheet-grip" aria-hidden="true"></div>${html}</div>`;
    document.body.classList.add('sheet-open');
    const first = $('#sheet-root .sheet [data-autofocus]') || $('#sheet-root .sheet button, #sheet-root .sheet a, #sheet-root .sheet input');
    if (first) first.focus({ preventScroll: true });
    navOverlay(kind || 'sheet');
  }
  // Grading mode (Lab benchmark): offered in the Filters sheet; “Done grading” sits in the toolbar while it is on.
  function setGrading(on) {
    S.ui.grading = on; gradingCache = null; renderResults();
    if (!S.ui.grading) toast(benchEntry(S.search) ? 'Grades saved on this device' : 'Grading off');
    else $('#grade-note').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  }
  function closeSheet(fromBack, then) {
    if (!$('#sheet-root').innerHTML) { if (then) then(); return; }
    $('#sheet-root').innerHTML = ''; document.body.classList.remove('sheet-open');
    const o = sheetOpener; sheetOpener = null;
    if (o && document.contains(o) && !then) o.focus({ preventScroll: true }); else if (!then) { const b = $('#open-filters'); if (b) b.focus({ preventScroll: true }); }
    if (!fromBack) navCloseOverlay(then); else if (then) then();
  }
  function applyFilters() {
    const f = S.filters;
    f.cats = new Set([...document.querySelectorAll('.sheet input[name="cat"]:checked')].map(i => i.value));
    if (!f.cats.size) f.cats = new Set(CATS.map(c => c[0]));
    f.hideInferred = $('#f-inferred').checked;
    const y = v => (/^\d{4}$/.test(v.trim()) ? v.trim() : '');
    f.yearFrom = y($('#f-y1').value); f.yearTo = y($('#f-y2').value);
    f.oaOnly = $('#f-oa').checked;
    S.search.shown = PAGE;
    closeSheet(); S.search.kind === 'author' ? renderAuthorView() : renderResults();
  }

  // ---------------------------------------------------------------- saving
  function toggleSave(key) {
    if (S.saved.has(key)) { S.saved.delete(key); toast('Removed from saved'); }
    else {
      const w = S.search && S.search.pool.get(key);
      if (!w) return;
      const copy = C.slim(w); C.prepWork(copy); S.saved.set(key, copy);
      toast(store.set('__probe', 1) ? 'Saved on this device' : 'Saved for this session only (browser storage is unavailable)');
    }
    persistSaved(); updateSavedCount();
    document.querySelectorAll(`[data-save="${CSS.escape(key)}"]`).forEach(b => { const on = S.saved.has(key); b.setAttribute('aria-pressed', on); const sp = b.querySelector('span'); (sp || b).textContent = on ? 'Saved' : 'Save'; });
    if (S.search && S.search.kind === 'like') renderLikeHeader();
  }
  function updateSavedCount() { $('#saved-count').textContent = S.saved.size ? String(S.saved.size) : ''; }
  function renderSaved() {
    const list = [...S.saved.values()].sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
    if (!list.length) { $('#saved-body').innerHTML = `${skyHTML()}${trailsHTML()}<p class="muted">Papers you save appear here. They are kept in this browser, not in an account.</p>${laterHTML()}`; return; }
    const ot = orbitNow();
    $('#saved-body').innerHTML = `${skyHTML()}${trailsHTML()}<section class="panel orbit" aria-labelledby="orbit-h"><h3 id="orbit-h">Your orbit</h3>
        ${ot.length ? `<p class="small">What your saved papers have in common: ${esc(ot.slice(0, 10).map(t => t.text).join(', '))}.</p>` : `<p class="small">${list.length < 2 ? 'Save a few more papers and LitOrbit will show what they have in common.' : 'Your saved papers share no phrases yet.'}</p>`}
        <div class="row"><button type="button" class="btn small primary" id="like-saved">Find more like my saved papers</button></div>
        <label class="switch small"><input type="checkbox" id="orbit-lean" ${S.settings.orbitLean !== false ? 'checked' : ''}><span>Lean searches a little towards these phrases<br><span class="tiny">Adds at most 0.06 to a paper’s score (from 3 saved papers on), and says so on the paper. Recent saves count more.</span></span></label></section>
      <h3 class="list-h">List</h3><div class="row" style="margin-bottom:10px">
        <button class="btn small" data-export="bib">Copy BibTeX</button><button class="btn small" data-export="ris">Copy RIS</button>
        <button class="btn small" data-download="bib">Download .bib</button><button class="btn small" data-download="ris">Download .ris</button><button class="btn small" data-download="csv">Download .csv</button>
      </div>
      <ul class="saved-list">${list.map(w => `<li><div class="badges"><span class="badge ${esc(w.typeInfo.conf)}">${esc(w.typeInfo.label)}</span>${w.isOA ? '<span class="badge oa">Open access</span>' : ''}</div>
        <h3><a href="${esc(primaryLink(w))}" target="_blank" rel="noopener">${esc(w.title)}</a></h3>
        <p class="byline">${esc(w.authors.slice(0, 3).join(', '))}${w.authors.length > 3 ? ' et al.' : ''}${w.venue ? `. <span class="venue">${esc(w.venue)}</span>` : ''}${w.year ? ` (${w.year})` : ''}</p>
        <div class="actions"><button type="button" class="btn small quiet" data-unsave="${esc(w.key)}">Remove</button><button type="button" class="btn link" data-like-saved="${esc(w.key)}">More like this</button>${safeUrl(w.oaUrl) && w.isOA ? `<a href="${esc(w.oaUrl)}" target="_blank" rel="noopener">Free full text</a>` : ''}</div></li>`).join('')}</ul>
      <p style="margin-top:16px"><button class="btn small" id="clear-saved">Remove all saved papers</button></p>${laterHTML()}`;
  }
  function exportText(kind) {
    const list = [...S.saved.values()];
    return kind === 'bib' ? C.toBibTeX(list) : kind === 'ris' ? C.toRIS(list) : C.toCSV(list);
  }
  async function copyText(t, what) {
    try { await navigator.clipboard.writeText(t); toast(`${what} copied`); }
    catch (e) { toast('Copying is blocked here. Use Download instead.'); }
  }
  function download(kind) {
    const t = exportText(kind);
    const type = kind === 'csv' ? 'text/csv' : 'text/plain';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([t], { type })); a.download = `litorbit-saved.${kind}`;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------------------------------------------------------------- profile
  async function readFile(file) {
    const status = $('#parse-status');
    status.textContent = `Reading ${file.name}…`;
    try {
      let text = '';
      const name = file.name.toLowerCase();
      if (name.endsWith('.pdf') || file.type === 'application/pdf') {
        status.textContent = 'Loading the PDF reader…';
        const pdfjs = await import(LIBS.pdfjs);
        pdfjs.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
        const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
        const pages = [];
        for (let p = 1; p <= Math.min(doc.numPages, 40); p++) {
          status.textContent = `Reading page ${p} of ${doc.numPages}…`;
          const page = await doc.getPage(p);
          const tc = await page.getTextContent();
          pages.push(tc.items.map(it => (it.str || '') + (it.hasEOL ? '\n' : ' ')).join(''));
        }
        text = pages.join('\n');
      } else if (name.endsWith('.docx')) {
        status.textContent = 'Loading the Word reader…';
        if (!window.mammoth) await loadScript(LIBS.mammoth);
        const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
        text = r.value;
      } else if (name.endsWith('.doc')) {
        throw new Error('Old .doc files cannot be read here. Save it as .docx or PDF, or paste the text.');
      } else {
        text = await file.text();
      }
      if (text.replace(/\s/g, '').length < 80) throw new Error('Very little text was found. If this is a scanned PDF, paste the text instead.');
      buildProfile(text, file.name);
    } catch (e) {
      status.textContent = e.message && /Could not load|Failed to fetch|import/i.test(e.message) ? 'The file reader could not be downloaded. Check your connection, or paste the text instead.' : (e.message || 'Could not read that file.');
    }
  }
  function buildProfile(text, sourceName) {
    const p = C.extractProfile(text);
    p.source = sourceName || 'pasted text';
    S.profile = p; persistProfile();
    const n = p.interests.length + p.methods.length + p.areas.length;
    $('#parse-status').textContent = n ? `Found ${n} terms. Check them below and remove anything that is not research.` : 'No research terms were found. Try pasting a research statement.';
    renderProfileEditor(); renderModes();
    if (S.search) { S.search.sem = new Map(); rerank(); renderAll(); if (S.ai.status === 'ready') embedPool(); }
  }
  function renderProfileEditor() {
    const el = $('#profile-editor');
    if (!S.profile) { el.innerHTML = ''; return; }
    const p = S.profile;
    const group = (k, title, hint) => `<div class="term-group"><h3>${title} <small>${hint}</small></h3>
      <ul class="chips">${(p[k] || []).map((t, i) => `<li class="chip">${esc(t.text)}${t.expansion ? ` <span class="tiny">(${esc(t.expansion)})</span>` : ''}<button type="button" data-rmterm="${k}:${i}" aria-label="Remove ${esc(t.text)}">×</button></li>`).join('') || '<li class="tiny">None found</li>'}</ul>
      <form class="add-term" data-addterm="${k}"><label class="sr-only" for="add-${k}">Add to ${title}</label><input id="add-${k}" placeholder="Add a term"><button class="btn small" type="submit">Add</button></form></div>`;
    const gl = Object.entries(p.glossary || {});
    el.innerHTML = `<h2>What LitOrbit found</h2>
      <p class="small muted">From ${esc(p.source || 'your text')}. These terms are used to rank results and to resolve acronyms. They are never sent anywhere.</p>
      ${group('interests', 'Research interests', 'topics you work on')}
      ${group('methods', 'Methods and techniques', 'how you work')}
      ${group('areas', 'Areas of expertise', 'broad fields')}
      ${gl.length ? `<div class="term-group"><h3>Acronyms <small>used to read your searches</small></h3><ul class="chips">${gl.map(([a, l]) => `<li class="chip">${esc(a)} = ${esc(l)}<button type="button" data-rmacr="${esc(a)}" aria-label="Remove ${esc(a)}">×</button></li>`).join('')}</ul></div>` : ''}
      <label class="switch"><input type="checkbox" id="remember" ${S.settings.rememberProfile ? 'checked' : ''}><span>Remember my profile on this device<br><span class="tiny">Stored in this browser’s local storage. Off: the profile is forgotten when you close the page.</span></span></label>
      <button class="btn small" type="button" id="clear-profile">Delete profile</button>`;
  }
  function profileChanged() {
    persistProfile(); renderProfileEditor(); renderModes();
    S.ai.qcache.delete('__profile');
    if (S.search) { rerank(); renderAll(); if (S.ai.status === 'ready') embedPool(); }
  }

  // ---------------------------------------------------------------- on-device model
  function deviceInfo() {
    const wasm = typeof WebAssembly === 'object';
    const mem = navigator.deviceMemory ? `${navigator.deviceMemory} GB` : 'not reported';
    return { wasm, mem, webgpu: !!navigator.gpu };
  }
  function renderAI() {
    const d = deviceInfo();
    const a = S.ai;
    const m = model();
    let body = `<p class="small">A small open-weight language model (${esc(m.name)}, ${esc(m.license)}) can run in this browser to judge meaning, not just shared words: it re-ranks results and compares them with your profile. It does not write text, so it cannot invent findings.</p>
      <fieldset class="scoring"><legend>Model</legend>
        <label class="radio"><input type="radio" name="ai-model" value="minilm" ${S.settings.aiModel !== 'bge' ? 'checked' : ''}><span><strong>all-MiniLM-L6-v2</strong>: smaller and faster, general purpose (about 20 MB).</span></label>
        <label class="radio"><input type="radio" name="ai-model" value="bge" ${S.settings.aiModel === 'bge' ? 'checked' : ''}><span><strong>bge-small-en-v1.5</strong>: scores better on retrieval benchmarks (about 35 MB).</span></label>
        <p class="tiny">Measure either on your own graded searches (Graded searches, above).</p></fieldset>
      <ul class="small"><li>Download: ${esc(m.size)} once, plus the runtime (about 14 MB before compression), from Hugging Face and jsDelivr. Stored in the browser cache; clear it by clearing this site’s data.</li>
      <li>Speed: roughly a few seconds per search on a recent phone, faster on a laptop. Runs on the processor (WebAssembly).</li>
      <li>This device: WebAssembly ${d.wasm ? 'available' : '<strong>not available (the model cannot run here)</strong>'}; memory ${esc(d.mem)}.</li></ul>`;
    if (a.status === 'off') body += `<button class="btn primary" id="ai-on" ${d.wasm ? '' : 'disabled'}>Download and turn on</button>`;
    if (a.status === 'loading') body += `<p class="small" role="status">Downloading and starting the model… ${Math.round(a.progress)}%</p><div class="progress"><i style="width:${Math.round(a.progress)}%"></i></div>`;
    if (a.status === 'ready') body += `<p class="small"><strong>On.</strong> ${a.lastRun ? `Last search: ${a.lastRun.n} papers embedded in ${(a.lastRun.ms / 1000).toFixed(1)} s on this device.` : 'Results will be re-ranked on the next search.'}</p><button class="btn" id="ai-off">Turn off</button>`;
    if (a.status === 'error') body += `<p class="small" style="color:var(--warn)">The model could not start: ${esc(a.error)}</p><button class="btn" id="ai-on">Try again</button>`;
    $('#ai-panel').innerHTML = body;
  }
  async function loadAI(silent) {
    if (S.ai.status === 'loading' || S.ai.status === 'ready') return;
    S.ai.status = 'loading'; S.ai.progress = 0; renderAI();
    const files = new Map();
    try {
      const t = await import(LIBS.tjs);
      t.env.allowLocalModels = false;
      try {
        const onnx = t.env.backends.onnx;
        const v = onnx && onnx.versions && onnx.versions.web;
        if (v && onnx.wasm) onnx.wasm.wasmPaths = { mjs: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${v}/dist/ort-wasm-simd-threaded.mjs`, wasm: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${v}/dist/ort-wasm-simd-threaded.wasm` };
      } catch (e) { /* keep library default */ }
      S.ai.pipe = await t.pipeline('feature-extraction', model().id, {
        dtype: 'q8', device: 'wasm',
        progress_callback: p => {
          if (p.status === 'progress' && p.file) { files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 }); }
          const tot = [...files.values()].reduce((s, f) => s + f.total, 0); const ld = [...files.values()].reduce((s, f) => s + f.loaded, 0);
          S.ai.progress = tot ? (100 * ld) / tot : S.ai.progress;
          if (!$('#view-profile').hidden) renderAI();
        },
      });
      S.ai.status = 'ready'; S.settings.ai = true; saveSettings();
      if (!silent) toast('On-device model ready');
      renderAI();
      if (S.search && S.search.ranked.length) embedPool();
    } catch (e) {
      S.ai.status = 'error'; S.ai.error = e.message || String(e); S.ai.pipe = null; renderAI();
      if (!silent) toast('The model could not start');
    }
  }
  async function embedTexts(texts) {
    const out = await S.ai.pipe(texts, { pooling: 'mean', normalize: true });
    return out.tolist();
  }
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  let embedRun = 0;
  async function embedPool() {
    const s = S.search; if (!s || S.ai.status !== 'ready') return;
    const run = ++embedRun; const token = searchToken;
    const t0 = performance.now();
    const qtext = s.analysis.semanticQuery;
    if (!S.ai.qcache.has('q:' + qtext)) S.ai.qcache.set('q:' + qtext, (await embedTexts([model().qPrefix + qtext]))[0]);
    const ptext = hasProfile() ? C.profileText(S.profile) : '';
    if (ptext && !S.ai.qcache.has('p:' + ptext)) S.ai.qcache.set('p:' + ptext, (await embedTexts([ptext]))[0]);
    const todo = [...s.pool.values()].filter(w => !S.ai.cache.has(w.key));
    for (let i = 0; i < todo.length; i += 8) {
      const batch = todo.slice(i, i + 8);
      const vecs = await embedTexts(batch.map(w => `${w.title}. ${C.splitSentences(w.abstract).slice(0, 2).join(' ')}`.slice(0, 700)));
      batch.forEach((w, k) => S.ai.cache.set(w.key, vecs[k]));
      if (run !== embedRun || token !== searchToken) return;
      await sleep(0);
    }
    const qv = S.ai.qcache.get('q:' + qtext); const pv = ptext ? S.ai.qcache.get('p:' + ptext) : null;
    s.sem = new Map();
    for (const w of s.pool.values()) { const v = S.ai.cache.get(w.key); if (v) s.sem.set(w.key, { q: dot(qv, v), p: pv ? dot(pv, v) : null }); }
    if (todo.length) S.ai.lastRun = { n: todo.length, ms: performance.now() - t0 };
    rerank(); renderAll();
  }

  // ---------------------------------------------------------------- author pathway
  function newAuthorState(kind, q) {
    return { kind, q, analysis: C.analyzeQuery('', S.profile, {}), choices: {}, sense: null, pool: new Map(), ranked: [], themes: null,
      status: {}, pages: { oa_author: 1 }, exhausted: {}, shown: PAGE, cost: 0, sem: new Map(), dupes: 0, fetched: 0, answer: null };
  }
  async function runAuthorSearch(raw) {
    raw = String(raw || '').trim(); if (!raw) return;
    $('#q').value = raw;
    const token = ++searchToken;
    toSearchView();
    S.prevSearch = null; S.filters.theme = null;
    S.search = newAuthorState('authorpick', raw); navEnter();
    clearSearchUI(); setLoading('Looking up authors…');
    const orcid = /\d{4}/.test(raw) ? C.normOrcid(raw) : null;
    const r = orcid ? await getJSON(oaPath(`/authors/orcid:${orcid}`)) : await getJSON(oaPath('/authors', { search: raw, per_page: 8 }));
    if (token !== searchToken) return;
    addCost(r); setLoading(null);
    if (!r.ok) {
      $('#clarify').innerHTML = `<div class="panel warn" role="alert">${r.status === 404 && orcid ? `OpenAlex has no author linked to ORCID ${esc(orcid)}.` : esc(failText('OpenAlex', r))}</div>`;
      return;
    }
    const cands = (orcid ? [r.data] : (r.data.results || [])).map(C.normAuthor).filter(Boolean);
    S.search.candidates = cands;
    if (!cands.length) { $('#clarify').innerHTML = `<div class="panel">No authors named “${esc(raw)}” in OpenAlex. Check the spelling or try initials (e.g. “P. Blom”).<div class="row" style="margin-top:8px"><button type="button" class="btn small" data-topic-search="${esc(raw)}">Search topics for “${esc(raw.length > 40 ? raw.slice(0, 38) + '…' : raw)}”</button></div></div>`; return; }
    if (cands.length === 1) { openAuthor(cands); return; }
    renderAuthorPicker(cands);
  }
  function renderAuthorPicker(cands) {
    const q = S.search.q; S.search.cands = cands;
    $('#clarify').innerHTML = `<div class="panel ask" role="group" aria-labelledby="ap-h">
      <h3 id="ap-h">Which “${esc(q)}”?</h3>
      <p class="small muted">OpenAlex sometimes splits one person into several profiles. Tick every profile that is the same person, then show their works.</p>
      <ul class="authors">${cands.map((c, i) => `<li><label class="acand"><input type="checkbox" name="acand" value="${i}" ${i === 0 ? 'checked' : ''}>
        <span class="avatar" aria-hidden="true">${esc(C.initials(c.name))}</span>
        <span class="ainfo"><span class="aname"><strong>${esc(c.name)}</strong>${c.orcid ? ' <span class="badge oa">ORCID</span>' : ''}</span>
          <span class="small muted">${esc(c.inst || 'Institution not listed')}${c.country ? `, ${esc(c.country)}` : ''}</span>
          <span class="tiny">${fmt(c.works)} works, cited ${fmt(c.cites)} times${c.h != null ? `, h‑index ${c.h}` : ''}</span>
          ${c.topics.length ? `<span class="tiny">${esc(c.topics.slice(0, 2).map(t => t.name).join('; '))}</span>` : ''}</span></label></li>`).join('')}</ul>
      <div class="row" style="margin-top:10px"><button type="button" class="btn primary" id="author-open">Show works</button><span class="tiny">Profiles are listed by how well the name matches.</span></div></div>`;
  }
  // Open one or more author profiles (combined) and load their works grouped by field.
  async function openAuthor(cands, opts = {}) {
    const token = ++searchToken;
    const prev = S.search && (S.search.kind === 'search' || S.search.kind === 'trail' || S.search.kind === 'author') && !opts.noBack ? S.search : S.prevSearch;
    const ids = cands.map(c => shortId(c.id));
    const s = newAuthorState('author', cands[0].name);
    s.author = { cands, ids, name: cands[0].name };
    s.openFields = new Set(); s.fieldShown = {}; s.fieldCounts = null; s.fieldDone = {}; s.hiddenFields = new Set();
    S.search = s; S.prevSearch = prev && prev !== s ? prev : null; S.filters.theme = null; navEnter();
    S.pathway = 'author'; renderPathway();
    $('#q').value = cands[0].name;
    toSearchView();
    clearSearchUI(); window.scrollTo(0, 0);
    setLoading(`Loading works by ${cands[0].name}…`);
    const jobs = [getJSON(oaURL({ filter: `author.id:${ids.join('|')}`, group_by: 'primary_topic.field.id' })),
      getJSON(oaURL({ filter: `author.id:${ids.join('|')}`, sort: 'publication_year:asc', per_page: 1, select: 'publication_year' }))];
    const needDetails = cands.filter(c => !c.full);
    needDetails.forEach(c => jobs.push(getJSON(oaPath(`/authors/${shortId(c.id)}`))));
    const [gb, first, ...details] = await Promise.all(jobs);
    if (token !== searchToken) return;
    addCost(gb); addCost(first);
    if (first.ok && first.data.results && first.data.results[0]) s.firstYear = first.data.results[0].publication_year || null;
    if (gb.ok) {
      s.fieldCounts = (gb.data.group_by || []).map(g => {
        const known = g.key_display_name && g.key_display_name !== 'unknown' && g.key !== 'unknown';
        return { name: known ? g.key_display_name : 'Not classified', count: g.count, id: known ? shortId(g.key) : null };
      });
      s.totalWorks = gb.data.meta ? gb.data.meta.count : null;
      const summed = s.fieldCounts.reduce((t, f) => t + f.count, 0);
      if (s.totalWorks && s.totalWorks > summed && !s.fieldCounts.some(f => f.name === 'Not classified')) s.fieldCounts.push({ name: 'Not classified', count: s.totalWorks - summed, id: null });
    } else s.status.groupby = { ok: false, label: 'OpenAlex field counts', msg: failText('OpenAlex', gb) };
    details.forEach((d, i) => { if (d.ok) { const full = C.normAuthor(d.data); const idx = cands.indexOf(needDetails[i]); if (full && idx >= 0) cands[idx] = full; } });
    await fetchAuthorBatch(token);
    if (token === searchToken) await verifyAuthor(token);
  }
  async function fetchAuthorBatch(token) {
    const s = S.search; if (!s || s.kind !== 'author' || s.exhausted.oa_author) return;
    setLoading(s.fetched ? 'Loading more works…' : `Loading works by ${s.author.name}…`);
    const page = s.pages.oa_author;
    const r = await getJSON(oaURL({ filter: `author.id:${s.author.ids.join('|')}`, per_page: 200, page, sort: 'publication_date:desc', select: OA_SELECT }), { timeout: 30000 });
    if (token !== searchToken) return;
    setLoading(null);
    if (!r.ok) { s.status.oa_author = { ok: false, label: 'OpenAlex works', msg: failText('OpenAlex', r) }; s.exhausted.oa_author = true; rerank(); renderAll(); return; }
    addCost(r);
    const res = r.data.results || [];
    const items = res.map((w, k) => C.normOpenAlex(w, 'oa_author', (page - 1) * 200 + k + 1));
    C.dedupeInto(s.pool, items);
    s.fetched = s.pool.size;
    const total = r.data.meta ? r.data.meta.count : res.length;
    s.status.oa_author = { ok: true, label: 'OpenAlex works', n: s.fetched, total };
    if (!s.totalWorks) s.totalWorks = total;
    s.pages.oa_author++;
    if (res.length < 200 || s.fetched >= total) s.exhausted.oa_author = true;
    recheck(); rerank(); renderAll();
  }
  // Fetch all of the author's works in one field (used when the first pages did not include them all).
  async function loadField(name) {
    const s = S.search; if (!s || s.kind !== 'author' || s.exhausted.oa_author) return false;
    const fc = (s.fieldCounts || []).find(f => f.name === name);
    if (!fc || !fc.id || s.fieldDone[name]) return false;
    const have = [...s.pool.values()].filter(w => (w.topic && w.topic.field) === name).length;
    if (have >= fc.count) { s.fieldDone[name] = true; return false; }
    const token = searchToken;
    setLoading(`Loading all ${fmt(fc.count)} works in ${name}…`);
    for (let page = 1; page <= 5; page++) {
      const r = await getJSON(oaURL({ filter: `author.id:${s.author.ids.join('|')},primary_topic.field.id:${fc.id}`, per_page: 200, page, sort: 'publication_date:desc', select: OA_SELECT }), { timeout: 30000 });
      if (token !== searchToken) return false;
      if (!r.ok) { s.status.field = { ok: false, label: 'OpenAlex field works', msg: failText('OpenAlex', r) }; break; }
      addCost(r);
      const res = r.data.results || [];
      C.dedupeInto(s.pool, res.map((w, k) => C.normOpenAlex(w, 'oa_author', 100000 + (page - 1) * 200 + k)));
      if (res.length < 200) break;
    }
    s.fieldDone[name] = true; s.fetched = s.pool.size;
    setLoading(null); recheck(); rerank();
    return true;
  }
  // ---- ORCID cross-check: the person's ORCID record and publisher ORCID tags (Crossref) decide which papers are theirs.
  async function verifyAuthor(token) {
    const s = S.search; if (!s || s.kind !== 'author') return;
    const orcids = [...new Set(s.author.cands.map(c => C.orcidOf(c.orcid)).filter(Boolean))];
    if (!orcids.length) { s.verify = { state: 'none' }; renderAuthorView(); return; }
    s.verify = { state: 'loading', orcids, showAside: false }; renderAuthorView();
    const jobs = [];
    orcids.forEach(o => {
      jobs.push(getJSON(`${ORCID_API}/${o}/record`, { headers: { Accept: 'application/json' }, timeout: 20000 }));
      jobs.push(getJSON(`${CR}/works?filter=orcid:${o}&rows=1000&select=DOI,title,issued,published,container-title,author,type,URL,is-referenced-by-count`, { timeout: 20000 }));
    });
    const res = await Promise.all(jobs);
    if (token !== searchToken) return;
    const v = s.verify; v.records = []; v.crossref = []; v.errors = [];
    res.forEach((r, i) => {
      const isOrcid = i % 2 === 0;
      if (!r.ok) { v.errors.push(isOrcid ? `ORCID could not be read (${r.status === 0 ? r.error : r.status}).` : failText('Crossref', r)); return; }
      if (isOrcid) v.records.push(C.parseOrcidRecord(r.data));
      else v.crossref.push(...((r.data.message && r.data.message.items) || []));
    });
    if (!v.records.length && !v.crossref.length) { v.state = 'failed'; renderAuthorView(); return; }
    // what the ORCID record and Crossref say this person wrote
    const orcidWorks = v.records.flatMap(rec => rec.works);
    const listed = new Map(); // version key -> {from, doi}
    orcidWorks.forEach(w => w.dois.forEach(d => listed.set(C.versionKey(d), { from: 'ORCID', doi: d })));
    v.crossref.forEach(it => { const d = C.cleanDoi(it.DOI); const k = C.versionKey(d); if (d && !listed.has(k)) listed.set(k, { from: 'Crossref', doi: d }); });
    const have = new Set([...s.pool.values()].map(w => w.doi ? C.versionKey(w.doi) : '').filter(Boolean));
    // fetch papers OpenAlex did not link to this profile, every listed version, by DOI
    const wanted = [...new Set([...orcidWorks.flatMap(w => w.dois), ...v.crossref.map(it => C.cleanDoi(it.DOI)).filter(Boolean)])]
      .filter(d => !have.has(C.versionKey(d)));
    const missingKeys = new Set(wanted.map(C.versionKey).filter(k => !have.has(k)));
    const found = [];
    for (let i = 0; i < wanted.length; i += 50) {
      const chunk = wanted.slice(i, i + 50);
      const r = await getJSON(oaURL({ filter: `doi:${chunk.join('|')}`, per_page: 100, select: OA_SELECT }), { timeout: 30000 });
      if (token !== searchToken) return;
      if (!r.ok) { v.errors.push(failText('OpenAlex', r)); continue; }
      addCost(r);
      found.push(...(r.data.results || []).map((w, k) => C.normOpenAlex(w, 'oa_orcid', i + k + 1)));
    }
    const foundKeys = new Set(found.map(w => C.versionKey(w.doi)));
    const extra = [];
    v.crossref.forEach((it, k) => { const d = C.cleanDoi(it.DOI); if (d && missingKeys.has(C.versionKey(d)) && !foundKeys.has(C.versionKey(d))) { extra.push(C.normCrossref(it, k + 1)); foundKeys.add(C.versionKey(d)); } });
    orcidWorks.forEach((w, k) => {
      const key = w.dois[0] ? C.versionKey(w.dois[0]) : '';
      if (key ? !missingKeys.has(key) || foundKeys.has(key) : [...s.pool.values(), ...found, ...extra].some(x => C.titleSimilarity(x.title, w.title) >= 0.9)) return;
      extra.push(C.normOrcidWork(w, k + 1)); if (key) foundKeys.add(key);
    });
    [...found, ...extra].forEach(w => { w.addedFrom = listed.get(C.versionKey(w.doi)) ? listed.get(C.versionKey(w.doi)).from : 'ORCID'; });
    const before = new Set(s.pool.keys());
    C.dedupeInto(s.pool, [...found, ...extra]);
    v.added = new Set([...s.pool.keys()].filter(k => !before.has(k)));
    // papers with the person's full name that neither OpenAlex's profile nor ORCID has (kept only with other evidence)
    const rec0 = v.records.find(r => r.given && r.family);
    v.nameFound = new Set();
    if (rec0 && C.nameForm(`${rec0.given} ${rec0.family}`, [rec0]) === 'full' && rec0.given.replace(/[^\p{L}]/gu, '').length > 2) {
      const r = await getJSON(oaURL({ filter: `raw_author_name.search:${rec0.given} ${rec0.family}`, per_page: 50, select: OA_SELECT }), { timeout: 30000 });
      if (token !== searchToken) return;
      if (r.ok) {
        addCost(r);
        const cand = (r.data.results || []).map((w, k) => C.normOpenAlex(w, 'oa_name', k + 1))
          .filter(w => (w.ships || []).some(a => C.nameForm(a.raw || a.name, v.records) === 'full'))
          .filter(w => !s.pool.has(C.workKey(w)) && ![...s.pool.values()].some(x => x.doi && w.doi && C.versionKey(x.doi) === C.versionKey(w.doi)));
        cand.forEach(w => { w.key = C.workKey(w); });
        v.nameCandidates = cand;
      }
    }
    v.state = 'done';
    recheck(); rerank(); renderAuthorView();
  }
  // Re-run the evidence check over everything loaded (after more works arrive).
  function recheck() {
    const s = S.search; const v = s && s.verify; if (!v || v.state !== 'done') return;
    const ev = {
      persons: v.records.filter(r => r.family).map(r => ({ given: r.given, family: r.family, others: [r.credit, ...r.others].filter(Boolean) })),
      ids: new Set(s.author.ids.map(id => `https://openalex.org/${id}`)), orcids: new Set(v.orcids),
      orcidDOIs: new Set(v.records.flatMap(r => r.works.flatMap(w => w.dois.map(C.versionKey)))),
      orcidWorks: v.records.flatMap(r => r.works), crossrefDOIs: new Set(v.crossref.map(it => C.versionKey(it.DOI)).filter(Boolean)),
      orgs: v.records.flatMap(r => r.orgs),
    };
    if (!ev.persons.length) ev.persons = s.author.cands.map(c => { const t = String(c.name).split(/\s+/); return { given: t.slice(0, -1).join(' '), family: t.slice(-1)[0] || '', others: [] }; });
    // name-search finds join only if the evidence says they are likely theirs
    if (v.nameCandidates && v.nameCandidates.length) {
      const trial = C.verifyAuthorWorks([...s.pool.values(), ...v.nameCandidates], ev);
      const keep = v.nameCandidates.filter(w => { const r = trial.get(w.key); return r && r.status === 'likely'; });
      keep.forEach(w => { w.addedFrom = 'name'; });
      const before = new Set(s.pool.keys());
      C.dedupeInto(s.pool, keep);
      [...s.pool.keys()].filter(k => !before.has(k)).forEach(k => { v.added.add(k); v.nameFound.add(k); });
      v.nameCandidates = null;
    }
    v.status = C.verifyAuthorWorks([...s.pool.values()], ev);
    v.versions = C.collapseVersions([...s.pool.values()]);
    const n = { orcid: 0, publisher: 0, likely: 0, unconfirmed: 0 };
    s.pool.forEach((w, k) => { if (v.versions.hide.has(k)) return; const st = v.status.get(k); if (st) n[st.status]++; });
    v.counts = n;
    v.onRecord = ev.orcidWorks.length;
    // Only set papers aside when the ORCID record or publishers confirmed at least one paper; otherwise there is nothing to compare with.
    v.active = n.orcid + n.publisher > 0;
  }
  const isAside = (s, w) => !!(s.verify && s.verify.active && !s.verify.showAside && s.verify.status && (s.verify.status.get(w.key) || {}).status === 'unconfirmed');
  const isVersionDup = (s, w) => !!(s.verify && s.verify.versions && s.verify.versions.hide.has(w.key));
  function authorSorted(list) {
    const by = S.sort === 'cited' ? (a, b) => (b.cites || 0) - (a.cites || 0)
      : S.sort === 'best' && hasProfile() ? (a, b) => (b.rank.prof - a.rank.prof) || String(b.date || b.year).localeCompare(String(a.date || a.year))
      : (a, b) => String(b.date || b.year || '').localeCompare(String(a.date || a.year || ''));
    return list.slice().sort(by);
  }
  const fieldSlug = f => 'fg-' + f.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const VBADGE = { orcid: ['ok', 'On ORCID'], publisher: ['ok', 'ORCID on paper'], likely: ['likely', 'Likely theirs'], unconfirmed: ['warn', 'Not confirmed'] };
  function verifyBits(w) {
    const s = S.search; const v = s && s.verify;
    if (!v || v.state !== 'done' || !v.status || !v.active) return { badge: '', note: '' };
    const st = v.status.get(w.key); if (!st) return { badge: '', note: '' };
    const [cls, label] = VBADGE[st.status];
    const added = v.added && v.added.has(w.key) ? `<span class="badge added">${w.addedFrom === 'name' ? 'Found by full name' : 'Added from ' + esc(w.addedFrom === 'Crossref' ? 'publisher record' : 'ORCID')}</span>` : '';
    const vers = v.versions && v.versions.count.get(w.key) ? `<span class="badge">${v.versions.count.get(w.key)} versions</span>` : '';
    const showWhy = st.status === 'likely' || st.status === 'unconfirmed';
    return { badge: `<span class="badge v-${cls}">${label}</span>${added}${vers}`, note: showWhy ? `<p class="vwhy">${st.why.map(esc).join('. ')}.</p>` : '' };
  }
  function verifyPanel(s) {
    const v = s.verify; if (!v) return '';
    if (v.state === 'none') return `<p class="tiny ah-note">OpenAlex links papers to people automatically and sometimes merges people with similar names. This profile has no ORCID iD, so its papers can’t be cross-checked; a field that looks out of place may hold someone else’s papers, and you can hide it below.</p>`;
    if (v.state === 'loading') return `<p class="vpanel tiny" role="status">Checking these papers against ORCID ${esc(v.orcids.join(', '))}…</p>`;
    if (v.state === 'failed') return `<p class="vpanel warn tiny" role="alert">Could not check against ORCID: ${esc(v.errors.join(' '))} Papers by people with similar names may be mixed in.</p>`;
    if (!v.active) return `<p class="vpanel tiny" role="status">Checked ORCID <a href="https://orcid.org/${esc(v.orcids[0])}" target="_blank" rel="noopener">${esc(v.orcids[0])}</a>: ${v.onRecord ? `none of the ${fmt(v.onRecord)} papers on the ORCID record match this profile` : 'the ORCID record lists no papers'}, and no publisher has tagged these papers with the iD, so they can’t be cross-checked. Papers by people with similar names may be mixed in; a field that looks out of place can be hidden below.${v.errors.length ? ` ${esc(v.errors.join(' '))}` : ''}</p>`;
    const n = v.counts; const addedN = v.added ? [...v.added].filter(k => s.pool.has(k) && !isVersionDup(s, s.pool.get(k))).length : 0;
    const confirmed = n.orcid + n.publisher;
    const parts = [`<strong>${fmt(confirmed)}</strong> confirmed`, n.likely ? `<strong>${fmt(n.likely)}</strong> likely theirs` : '', n.unconfirmed ? `<strong>${fmt(n.unconfirmed)}</strong> not confirmed` : ''].filter(Boolean);
    return `<div class="vpanel" role="status"><p><strong>Checked against ORCID</strong> <a href="https://orcid.org/${esc(v.orcids[0])}" target="_blank" rel="noopener">${esc(v.orcids[0])}</a>: ${parts.join(', ')}${addedN ? `; <strong>${fmt(addedN)}</strong> added that OpenAlex had not linked to this profile` : ''}.</p>
      <p class="tiny">Confirmed means the paper is on their ORCID record (${fmt(v.onRecord)} entries) or the publisher lists their ORCID iD on it. Likely means it shares co-authors, the study or their full name with confirmed papers.${v.errors.length ? ` ${esc(v.errors.join(' '))}` : ''}</p>
      ${v.active && n.unconfirmed ? `<button type="button" class="btn small" id="verify-toggle" aria-pressed="${v.showAside}">${v.showAside ? 'Hide the papers that were not confirmed' : `Show the ${fmt(n.unconfirmed)} papers that were not confirmed`}</button>` : ''}</div>`;
  }
  function wrowHTML(w) {
    const ti = w.typeInfo; const link = primaryLink(w); const saved = S.saved.has(w.key);
    const co = (w.authors || []).length ? `<div class="wco">${authorLinks(w, 4)}</div>` : '';
    const vb = verifyBits(w);
    return `<li class="wrow${vb.note && /Not confirmed/.test(vb.badge) ? ' unconf' : ''}" data-key="${esc(w.key)}">
      <div class="badges">${vb.badge}<span class="badge ${esc(ti.conf)}" title="${esc(ti.why)}">${esc(ti.label)}</span>${w.isOA ? '<span class="badge oa">Open access</span>' : ''}${w.retracted ? '<span class="badge warn">Retracted</span>' : ''}</div>
      ${link ? `<a class="wt" href="${esc(link)}" target="_blank" rel="noopener">${esc(w.title)}</a>` : `<span class="wt">${esc(w.title)}</span>`}
      <div class="wmeta">${w.venue ? `<span class="venue">${esc(w.venue)}</span>, ` : ''}${w.year || 'n.d.'}${w.cites ? `, cited by ${fmt(w.cites)}` : ''}${w.topic ? `. ${esc(w.topic.name)}` : ''}</div>
      ${co}${vb.note}
      <div class="actions"><button type="button" class="save" data-save="${esc(w.key)}" aria-pressed="${saved}">${saved ? 'Saved' : 'Save'}</button>
        ${w.cites ? `<button type="button" class="btn link" data-trail="cites" data-key="${esc(w.key)}">Cited by ${fmt(w.cites)}</button>` : ''}
        ${w.openalexId ? `<button type="button" class="btn link" data-trail="refs" data-key="${esc(w.key)}">References</button>` : ''}
        ${w.openalexId ? `<button type="button" class="btn link" data-trail="related" data-key="${esc(w.key)}">Similar</button>` : ''}</div></li>`;
  }
  function renderAuthorView() {
    const s = S.search; const a = s.author; const c0 = a.cands[0];
    const vis = visibleWorks();
    const years = [...s.pool.values()].map(w => w.year).filter(Boolean);
    const y0 = s.exhausted.oa_author || !s.firstYear ? (years.length ? Math.min(...years) : null) : s.firstYear;
    const y1 = years.length ? Math.max(...years) : null;
    const v = s.verify || null;
    const rec0 = v && v.state === 'done' && v.records && v.records.find(r => r.given && r.family);
    const orcidName = rec0 ? (rec0.credit || `${rec0.given} ${rec0.family}`) : '';
    const checked = v && v.state === 'done' && v.active && s.exhausted.oa_author;
    const kept = checked ? [...s.pool.values()].filter(w => !isVersionDup(s, w) && (v.status.get(w.key) || {}).status !== 'unconfirmed') : null;
    const cites = checked ? kept.reduce((t, w) => t + (w.cites || 0), 0) : a.cands.reduce((t, c) => t + (c.cites || 0), 0);
    const hs = checked ? [C.hIndex(kept.map(w => w.cites || 0))] : a.cands.map(c => c.h).filter(h => h != null);
    const fails = Object.values(s.status).filter(x => x && x.ok === false);
    $('#interp').innerHTML = `${fails.length ? `<div class="panel warn" role="alert"><strong>Incomplete.</strong> ${fails.map(f => esc(f.msg)).join(' ')}</div>` : ''}
      <div class="panel author-head">
        <div class="ah-top"><span class="avatar big" aria-hidden="true">${esc(C.initials(orcidName || a.name))}</span>
          <div><h2 class="ah-name">${esc(orcidName || a.name)}</h2>${orcidName && orcidName !== a.name ? `<p class="tiny" style="margin:0">Name from ORCID; OpenAlex lists “${esc(a.name)}”</p>` : ''}<p class="small muted" style="margin:0">${esc(c0.inst || '')}${c0.country ? `, ${esc(c0.country)}` : ''}</p>
          ${c0.orcid ? `<p class="tiny" style="margin:2px 0 0">ORCID <a href="https://orcid.org/${esc(c0.orcid)}" target="_blank" rel="noopener">${esc(c0.orcid)}</a></p>` : ''}</div></div>
        <dl class="ah-stats">
          <div><dt>Works</dt><dd>${checked ? fmt(kept.length) : s.totalWorks != null ? fmt(s.totalWorks) : '–'}</dd></div>
          <div><dt>Citations</dt><dd>${fmt(cites)}</dd></div>
          <div><dt>h-index</dt><dd>${hs.length ? Math.max(...hs) : '–'}</dd></div>
          <div><dt>Active</dt><dd>${y0 && y1 ? (y0 === y1 ? y0 : `${y0}–${y1}`) : '–'}</dd></div></dl>
        ${checked ? `<p class="tiny ah-note">Figures count only papers that passed the ORCID check. OpenAlex’s own profile lists ${fmt(s.totalWorks || 0)} works and ${fmt(a.cands.reduce((t, c) => t + (c.cites || 0), 0))} citations.</p>` : ''}
        ${verifyPanel(s)}
        ${a.cands.length > 1 && !checked ? `<p class="tiny">Combining ${a.cands.length} OpenAlex profiles: ${esc(a.cands.map(c => c.name).join('; '))}. Citations are summed; the h-index shown is the largest single profile’s.</p>` : ''}
        <div class="row">${S.prevSearch ? `<button type="button" class="btn small" id="trail-back">Back to “${esc(S.prevSearch.q.length > 32 ? S.prevSearch.q.slice(0, 30) + '…' : S.prevSearch.q)}”</button>` : ''}
          <a class="small" href="${esc(safeUrl(c0.id))}" target="_blank" rel="noopener">OpenAlex profile</a></div>
        <p class="tiny" style="margin:6px 0 0">${s.status.oa_author && s.status.oa_author.ok ? `${fmt(s.fetched)} of ${fmt(s.status.oa_author.total)} works loaded. ` : ''}OpenAlex cost: $${s.cost.toFixed(4)}.</p></div>`;
    // field bars: counts over all works (group_by), else over loaded works
    const fromChecked = !!(v && v.state === 'done' && v.active);
    const rows = s.fieldCounts && s.fieldCounts.length && !fromChecked ? s.fieldCounts.slice() : C.groupByField(vis).map(g => ({ name: g.field, count: g.count }));
    rows.sort((x, y) => (x.name === 'Not classified') - (y.name === 'Not classified') || y.count - x.count);
    const total = rows.reduce((t, r) => t + r.count, 0) || 1; const max = Math.max(1, ...rows.map(r => r.count));
    $('#map-holder').innerHTML = rows.length ? `<section class="panel fields" aria-labelledby="fields-h"><h3 id="fields-h">Works by field</h3>
      <p class="tiny" style="margin-top:0">${fromChecked ? `The ${fmt(total)} papers that passed the ORCID check${s.exhausted.oa_author ? '' : ' among those loaded so far'}, by the field of each paper’s main topic.` : s.fieldCounts ? `All ${fmt(total)} works, by the field of each work’s main topic in OpenAlex.` : 'Works loaded so far, by the field of each work’s main topic.'} Tap a field to open it.</p>
      <ul class="fbars">${rows.map(r => `<li><button type="button" data-field-jump="${esc(r.name)}"><span class="fb-label"><span>${esc(r.name)}</span><span class="fb-n">${fmt(r.count)} <span class="tiny">${Math.round(100 * r.count / total)}%</span></span></span><span class="fb-track" aria-hidden="true"><span class="fb-bar" style="width:${(100 * r.count / max).toFixed(1)}%"></span></span></button></li>`).join('')}</ul></section>` : '';
    $('#answer-holder').innerHTML = ''; $('#compare-holder').innerHTML = '';
    renderFilterbar(vis);
    const allGroups = C.groupByField(vis);
    const groups = allGroups.filter(g => !s.hiddenFields.has(g.field));
    const hidden = allGroups.filter(g => s.hiddenFields.has(g.field));
    const serverField = name => (s.fieldCounts || []).find(x => x.name === name) || null;
    if (!s.openFields.size && groups.length) s.openFields.add(groups[0].field);
    $('#results').innerHTML = groups.length ? groups.map(g => {
      const n = s.fieldShown[g.field] || 8; const list = authorSorted(g.works);
      const sf = serverField(g.field); const all = sf ? sf.count : null;
      const missing = !s.exhausted.oa_author && !s.fieldDone[g.field] && sf && sf.id && all > g.count && !filtersActive();
      const more = g.count > n ? `Show all ${fmt(missing ? all : g.count)} in ${esc(g.field)}` : missing ? `Load the other ${fmt(all - g.count)} in ${esc(g.field)}` : '';
      return `<li class="fgroup" id="${fieldSlug(g.field)}"><details ${s.openFields.has(g.field) ? 'open' : ''} data-field-group="${esc(g.field)}">
        <summary><span class="fg-name">${esc(g.field)}</span> <span class="fg-n">${fmt(g.count)}${missing ? ` <span class="tiny">of ${fmt(all)}</span>` : ''}</span><span class="fg-sub tiny">${g.years ? (g.years[0] === g.years[1] ? g.years[0] : `${g.years[0]}–${g.years[1]}`) : ''}${g.topTopics.length ? `${g.years ? '. ' : ''}${esc(g.topTopics.map(t => t.name).join('; '))}` : ''}</span></summary>
        <ol class="wlist">${list.slice(0, n).map(wrowHTML).join('')}</ol>
        <div class="row fg-foot">${more ? `<button type="button" class="btn small fg-more" data-fg-more="${esc(g.field)}">${more}</button>` : ''}
          <button type="button" class="btn link" data-fg-hide="${esc(g.field)}">Hide this field</button></div></details></li>`;
    }).join('') + (hidden.length ? `<li class="fg-hidden small muted">Hidden: ${hidden.map(g => `${esc(g.field)} (${fmt(g.count)}) <button type="button" class="btn link" data-fg-show="${esc(g.field)}">Show</button>`).join('; ')}</li>` : '')
      : `<li class="panel">${s.status.oa_author && s.status.oa_author.ok ? 'No works match your filters.' : 'No works loaded.'}</li>`;
    const aside = v && v.state === 'done' && v.active && !v.showAside ? authorSorted([...s.pool.values()].filter(w => !isVersionDup(s, w) && (v.status.get(w.key) || {}).status === 'unconfirmed')) : [];
    if (aside.length) {
      $('#results').insertAdjacentHTML('beforeend', `<li class="fgroup aside" id="fg-aside"><details data-field-group="__aside" ${s.openFields.has('__aside') ? 'open' : ''}>
        <summary><span class="fg-name">Not confirmed</span> <span class="fg-n">${fmt(aside.length)}</span><span class="fg-sub tiny">Linked to this profile by OpenAlex, but not on the ORCID record and with no other evidence. They may be someone else’s.</span></summary>
        <ol class="wlist">${aside.map(wrowHTML).join('')}</ol>
        <div class="row fg-foot"><button type="button" class="btn small" data-verify-show="1">Count them as theirs after all</button></div></details></li>`);
    }
    $('#more').innerHTML = !s.exhausted.oa_author ? `<button type="button" class="btn" id="author-more">Load more works</button><span class="tiny">${fmt(s.fetched)} of ${fmt(s.status.oa_author ? s.status.oa_author.total : 0)} loaded.${fromChecked ? ' Papers are checked against ORCID as they load.' : ' Field counts above already cover all works.'}</span>` : '';
  }
  const doiPath = doi => encodeURI(doi).replace(/[#?]/g, c => encodeURIComponent(c));
  async function runDOI(doi) {
    const token = ++searchToken;
    $('#q').value = doi;
    S.prevSearch = null; S.filters.theme = null;
    const s = newAuthorState('doi', doi); S.search = s; toSearchView(); navEnter();
    clearSearchUI(); setLoading('Looking up the DOI…');
    let r = await getJSON(oaPath(`/works/doi:${doiPath(doi)}`));
    if (token !== searchToken) return;
    let w = null;
    if (r.ok) w = C.normOpenAlex(r.data, 'oa_doi', 1);
    else {
      const c = await getJSON(`${CR}/works/${doiPath(doi)}`, { timeout: 15000 });
      if (token !== searchToken) return;
      if (c.ok && c.data && c.data.message) { w = C.normCrossref(c.data.message, 1); s.status.doi = { ok: true, msg: 'Not in OpenAlex; found in Crossref, so citation links are not available.' }; }
    }
    setLoading(null);
    if (!w) { s.status.doi = { ok: false, msg: r.status === 404 ? 'Neither OpenAlex nor Crossref has a record of it. Check the DOI.' : failText('OpenAlex', r) }; renderInterp(); return; }
    s.analysis = C.analyzeQuery(w.title, S.profile, {});
    C.dedupeInto(s.pool, [w]); s.fetched = 1;
    rerank(); renderAll();
  }

  // ---------------------------------------------------------------- answer mode (user's own AI key)
  function llmReady() {
    const st = S.settings;
    if (!st.llmConsent) return false;
    return st.llmProvider === 'anthropic' ? !!st.llmKey : !!(st.llmBase && st.llmModel);
  }
  function answerPapers() { return visibleWorks().filter(w => w.abstract && w.abstract.length > 80).slice(0, 8); }
  function renderAnswer() {
    const s = S.search; const el = $('#answer-holder');
    if (!s || !s.ranked.length || s.kind !== 'search') { el.innerHTML = ''; return; }
    const a = s.answer;
    const ck = s.aiCheck;
    const checkLine = ck ? (ck.loading ? `<p class="small" role="status"><span class="spinner" aria-hidden="true"></span> AI is checking the top ${ck.n} papers…</p>`
      : ck.error ? `<p class="small warn-text" role="alert">AI check failed: ${esc(ck.error)}</p>`
      : `<p class="small">AI checked the top ${ck.n} papers (${esc(ck.model)}${ck.usage ? `, ${esc(ck.usage)} tokens, billed to your account` : ''}): ${ck.counts[3]} directly address your search, ${ck.counts[2]} relevant, ${ck.counts[1] + ck.counts[0]} only touch it or not.${ck.missing ? ` ${ck.missing} got no grade.` : ''} <button type="button" class="btn link" id="ai-order">${ck.order ? 'Show the usual order' : 'Order by the AI check'}</button></p>`) : '';
    if (!a) {
      const n = answerPapers().length;
      const inner = `<div class="row"><button type="button" class="btn" id="answer-run" ${llmReady() && n >= 2 ? '' : 'disabled'}>Write a short answer from the top papers</button><button type="button" class="btn" id="ai-check" ${llmReady() && !(ck && ck.loading) ? '' : 'disabled'}>Check the top 30 with AI</button></div>${checkLine}
        <p class="tiny" style="margin:6px 0 0">${llmReady() ? `Sends your search and the titles and abstracts of the top papers to ${S.settings.llmProvider === 'anthropic' ? 'Anthropic' : esc(S.settings.llmBase)}, billed to your account. The check asks the model whether each paper studies what you searched for, not just whether it uses the words. Your CV and profile are not sent.` : 'Optional. Uses an AI model with your own key; set it up in <a href="#settings">Settings</a>. Off by default.'}</p>`;
      // Not set up: a folded line, so it does not push the papers down.
      el.innerHTML = llmReady() || ck ? `<div class="panel answer">${inner}</div>` : `<details class="panel answer ai-off"><summary class="small"><strong>AI answer and check</strong> <span class="tiny">off: needs your own key</span></summary>${inner}</details>`;
      return;
    }
    if (a.loading) { el.innerHTML = `<div class="panel answer loading"><span class="spinner" aria-hidden="true"></span> Writing an answer from ${a.papers.length} abstracts…</div>`; return; }
    if (a.error) { el.innerHTML = `<div class="panel warn answer" role="alert"><strong>No answer.</strong> ${esc(a.error)} <button type="button" class="btn small" id="answer-run">Try again</button></div>`; return; }
    const chk = a.check;
    const body = chk.sentences.map(x => {
      const t = esc(x.text).replace(/\[(\d+(?:\s*[,;–-]\s*\d+)*)\]/g, (m, refs) => '[' + C.expandRefs(refs).map(r => r >= 1 && r <= a.papers.length ? `<a href="#ans-src-${r}">${r}</a>` : `<span class="bad-ref">${r}?</span>`).join(', ') + ']');
      return x.uncited ? `<span class="uncited" title="No source cited for this sentence">${t}</span>` : t;
    }).join(' ');
    const warns = [];
    if (chk.uncited) warns.push(`${chk.uncited} sentence${chk.uncited > 1 ? 's cite' : ' cites'} no source (underlined); treat ${chk.uncited > 1 ? 'them' : 'it'} with care.`);
    if (chk.invalid.length) warns.push(`It cited paper number${chk.invalid.length > 1 ? 's' : ''} ${chk.invalid.join(', ')}, which ${chk.invalid.length > 1 ? 'were' : 'was'} not supplied.`);
    el.innerHTML = `<div class="panel answer"><p class="small muted" style="margin:0 0 6px">AI-written from the abstracts listed below. Check each claim against its source.</p>
      <p class="answer-text">${body}</p>
      ${warns.length ? `<p class="small" style="color:var(--warn)">${esc(warns.join(' '))}</p>` : ''}
      <ol class="ans-src">${a.papers.map((w, i) => `<li id="ans-src-${i + 1}"><a href="${esc(primaryLink(w))}" target="_blank" rel="noopener">${esc(w.title)}</a> <span class="tiny">(${w.year || 'n.d.'}${chk.cited.includes(i + 1) ? '' : ', not cited'})</span></li>`).join('')}</ol>
      <p class="tiny">Model: ${esc(a.model)}. ${a.usage ? `Tokens: ${esc(a.usage)}, billed to your account.` : ''} <button type="button" class="btn link" id="answer-clear">Hide</button></p></div>`;
  }
  async function callLLM(system, user, maxTokens = 700) {
    const st = S.settings;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 60000);
    try {
      if (st.llmProvider === 'anthropic') {
        const res = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: ctl.signal,
          headers: { 'content-type': 'application/json', 'x-api-key': st.llmKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
          body: JSON.stringify({ model: st.llmModel || 'claude-haiku-5-5', max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }) });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error((data && data.error && data.error.message) || `The provider returned HTTP ${res.status}.`);
        return { text: (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n'), usage: data.usage ? `${data.usage.input_tokens} in, ${data.usage.output_tokens} out` : '' };
      }
      const base = String(st.llmBase || '').replace(/\/+$/, '');
      const headers = { 'content-type': 'application/json' };
      if (st.llmKey) headers.authorization = `Bearer ${st.llmKey}`;
      const send = async lenKey => {
        const body = { model: st.llmModel, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
        body[lenKey] = maxTokens;
        const res = await fetch(`${base}/chat/completions`, { method: 'POST', signal: ctl.signal, headers, body: JSON.stringify(body) });
        const data = await res.json().catch(() => null);
        return { res, data };
      };
      let { res, data } = await send('max_tokens');
      if (!res.ok && data && JSON.stringify(data).includes('max_completion_tokens')) ({ res, data } = await send('max_completion_tokens'));
      if (!res.ok) throw new Error((data && data.error && (data.error.message || data.error)) || `The provider returned HTTP ${res.status}.`);
      const u = data.usage;
      return { text: (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '', usage: u ? `${u.prompt_tokens} in, ${u.completion_tokens} out` : '' };
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('The provider took too long (over 60 s).');
      if (e instanceof TypeError) throw new Error('Could not reach the provider. Check the address, your connection, and that it allows requests from web pages (CORS).');
      throw e;
    } finally { clearTimeout(timer); }
  }
  // The AI answer and check sit in the “Theme map and search details” fold; open it when one is asked for.
  function showSearchMore() { const m = $('#search-more'); if (m) m.open = true; }
  async function runAnswer() {
    const s = S.search; if (!s || !llmReady()) return;
    const papers = answerPapers();
    if (papers.length < 2) { toast('Need at least two papers with abstracts'); return; }
    showSearchMore();
    const token = searchToken;
    s.answer = { loading: true, papers }; renderAnswer();
    const { system, user } = C.buildAnswerPrompt(s.q, papers);
    try {
      const out = await callLLM(system, user);
      if (token !== searchToken) return;
      if (!out.text.trim()) throw new Error('The model returned an empty answer.');
      s.answer = { papers, text: out.text, usage: out.usage, model: S.settings.llmModel || 'claude-haiku-5-5', check: C.checkAnswer(out.text, papers.length) };
    } catch (e) {
      if (token !== searchToken) return;
      s.answer = { papers, error: e.message || String(e) };
    }
    renderAnswer();
  }

  // The AI check: the model grades the top 30 papers 0–3 with a reason; you can order the list by its grades. On a
  // graded search, its order is kept so Graded searches can show how it compares with your own grades.
  async function runAICheck() {
    const s = S.search; if (!s || !llmReady()) return;
    const papers = visibleWorks().slice(0, 30); if (!papers.length) return;
    const token = searchToken;
    s.aiCheck = { loading: true, n: papers.length }; showSearchMore(); renderAnswer();
    const { system, user } = C.buildCheckPrompt(s.q, papers);
    try {
      const out = await callLLM(system, user, 1500);
      if (token !== searchToken) return;
      const parsed = C.parseCheck(out.text, papers.length);
      if (!parsed.size) throw new Error('The model’s reply could not be read as grades.');
      const grades = new Map(); const counts = [0, 0, 0, 0];
      parsed.forEach((g, i) => { grades.set(papers[i - 1].key, g); counts[g.grade]++; });
      s.aiCheck = { n: papers.length, grades, counts, missing: papers.length - parsed.size, model: S.settings.llmModel || 'claude-haiku-5-5', usage: out.usage, order: true };
      const e = benchEntry(s);
      if (e) {
        const graded = papers.filter(w => grades.has(w.key)).sort((a, b) => grades.get(b.key).grade - grades.get(a.key).grade);
        e.ai = { at: new Date().toISOString(), model: s.aiCheck.model, order: [...graded.map(w => w.key), ...s.ranked.map(w => w.key).filter(k => !grades.has(k))] };
        const map = new Map(e.pool.map(w => [w.key, w])); papers.forEach(w => { if (!map.has(w.key)) map.set(w.key, benchSlim(w)); }); e.pool = [...map.values()];
        persistBench();
      }
    } catch (err) {
      if (token !== searchToken) return;
      s.aiCheck = { n: papers.length, error: err.message || String(err) };
    }
    rerank(); renderAll();
  }

  // ---------------------------------------------------------------- followed searches
  function followsHTML() {
    if (!S.follows.length) return '';
    return `<div class="follows"><h3>Searches you follow</h3><ul class="saved-list">${S.follows.map((f, i) => `<li><strong>${esc(f.q)}</strong>${f.sense ? ` <span class="tiny">(${esc(f.sense.name)})</span>` : ''}<br>
      <span class="tiny">Last checked ${esc(f.lastChecked)}</span>
      <div class="actions"><button type="button" class="save" data-check-follow="${i}">Check for new papers</button><button type="button" class="btn link" data-open-follow="${i}">Run full search</button><button type="button" class="btn link" data-unfollow="${i}">Unfollow</button></div></li>`).join('')}</ul></div>`;
  }
  function renderFollows() {
    const html = followsHTML();
    const a = $('#follows-start'); if (a) a.innerHTML = html;
    const b = $('#follows-saved'); if (b) b.innerHTML = html;
  }
  function toggleFollow() {
    const s = S.search; const i = followIndex(s);
    if (i >= 0) { S.follows.splice(i, 1); toast('Stopped following'); }
    else { S.follows.push({ q: s.q, choices: s.choices || {}, sense: s.sense || null, created: todayISO(), lastChecked: todayISO() }); toast('Following. Check it later from the Saved tab'); }
    persistFollows(); renderFollows(); renderInterp();
  }

  // ---------------------------------------------------------------- ORCID import
  async function importOrcid(raw) {
    const status = $('#orcid-status');
    const id = C.normOrcid(raw);
    if (!id) { status.textContent = 'That is not a valid ORCID iD. It has 16 digits in four groups, and the last can be X.'; return; }
    status.textContent = 'Finding you in OpenAlex…';
    const keyQ = S.settings.apiKey ? `?api_key=${encodeURIComponent(S.settings.apiKey.trim())}` : '';
    const a = await getJSON(`${OA}/authors/orcid:${id}${keyQ}`);
    if (!a.ok) { status.textContent = a.status === 404 ? `OpenAlex has no author linked to ORCID ${id} yet. Try uploading your CV instead.` : failText('OpenAlex', a); return; }
    const author = a.data;
    status.textContent = `Found ${author.display_name || 'you'} (${fmt(author.works_count)} works). Reading your publications…`;
    const w = await getJSON(oaURL({ filter: `author.id:${shortId(author.id)}`, per_page: 100, sort: 'publication_date:desc', select: 'id,display_name,publication_year,keywords,primary_topic,abstract_inverted_index' }));
    addCost(w);
    if (!w.ok) { status.textContent = failText('OpenAlex', w); return; }
    const works = w.data.results || [];
    if (!works.length) { status.textContent = 'No publications are linked to this ORCID iD in OpenAlex.'; return; }
    const p = C.profileFromWorks(works, { source: `ORCID ${id} (${works.length} works in OpenAlex)`, orcid: id });
    const had = !!S.profile;
    S.profile = C.mergeProfiles(S.profile, p);
    persistProfile();
    const n = p.interests.length + p.methods.length + p.areas.length;
    status.textContent = `${had ? 'Added terms from' : 'Built your profile from'} ${works.length} of your publications (${n} terms). Check the list below.`;
    renderProfileEditor(); renderModes();
    if (S.search) { rerank(); renderAll(); }
  }

  // ---------------------------------------------------------------- About
  const FEATURES = [
    ['Profile from CV or statement', 'ok', 'Rule-based extraction in the browser (PDF, .docx, text). Editable. Works best on English CVs with section headings.'],
    ['Profile from ORCID', 'ok', 'Reads your publications in OpenAlex: their keywords, topics, titles and abstracts.'],
    ['Author search', 'ok', 'Search by name or ORCID iD; pick or combine profiles; all works grouped by field with counts. Tap any author name on a result to open their works.'],
    ['ORCID check of an author’s papers', 'ok', 'When an author has an ORCID iD, their papers are checked against their ORCID record and publisher ORCID tags. Papers that don’t match and have no other evidence are set aside with the reasons; papers OpenAlex missed are added.'],
    ['Install as an app', 'ok', 'Add to the home screen, dock or Start menu from the browser: own icon and window, opens offline, updates by itself. Not in app stores.'],
    ['DOI lookup', 'ok', 'Paste a DOI in the search box to open that paper (OpenAlex, then Crossref).'],
    ['Related terms from the results', 'ok', 'Works in any field: terms OpenAlex attaches to many top results. Tap to search them too.'],
    ['Citation trail', 'ok', 'Citing papers, references and similar papers for any result.'],
    ['Sort by best match, newest or most cited', 'ok', 'Newest first also fetches recent papers (last 3 years).'],
    ['Follow a search', 'ok', 'Saved on this device; “Check for new papers” shows what was published since your last check. No emails yet.'],
    ['Answers written from top abstracts', 'proto', 'Optional and off by default. Uses your own Anthropic key, or an OpenAI-compatible service or local model. Sentences without a citation are flagged.'],
    ['Acronym and field questions', 'ok', 'Asks when an acronym has several meanings or a short query spans unrelated fields; uses your profile to answer when it can.'],
    ['Synonym and related-term expansion', 'ok', 'A small curated synonym list plus OpenAlex meaning-based search. Not a full thesaurus.'],
    ['Search OpenAlex, Crossref, Europe PMC; merge duplicates', 'ok', 'By DOI, then by title and year.'],
    ['Ranking with explanations', 'ok', 'Explanations only cite words found in the title or abstract, and quote the abstract verbatim.'],
    ['Publication type filter', 'ok', 'Reviews and perspectives are partly inferred from wording and marked with ?.'],
    ['Theme map', 'ok', 'Based on OpenAlex topics; “close” means overlap with your profile terms.'],
    ['Appearance: Light, Dark or Auto', 'ok', 'Auto follows your device setting. Switch from the header button or here in Settings.'],
    ['Save and export (BibTeX, RIS, CSV)', 'ok', 'Stored in this browser only; no sync between devices.'],
    ['On-device relevance model', 'proto', 'Optional. Tested in desktop Chrome (about 0.8 s for 24 papers); not yet measured on a phone.'],
    ['Google Scholar comparison', 'proto', 'Manual: paste titles from Scholar. Automated comparison is not possible (Scholar blocks automated access).'],
    ['Answers without your own key', 'plan', 'Would need a paid server-side model; planned for a Pro tier.'],
    ['Email alerts and jobs matched to your CV', 'plan', 'Need a small server; next step.'],
    ['Accounts and sync', 'plan', 'Not built; would need a server.'],
  ];
  const LIMITS = [
    'Coverage is that of OpenAlex, Crossref and Europe PMC. Google Scholar also indexes many web pages, theses, books and grey literature these sources miss, and its ranking leans heavily on citations.',
    'OpenAlex’s keyword search covers full text for some papers, so a few results match only in the body text; LitOrbit ranks title and abstract matches higher.',
    'About a third of papers have no abstract in these sources; their explanations rely on the title and metadata.',
    'Publication types are only as good as the sources: OpenAlex labels many reviews as “article”. LitOrbit adds wording-based guesses, marked with ?.',
    'Profile extraction is rule-based. It can miss terms or pick up names of places and institutions. Check and edit the list.',
    'OpenAlex’s free allowance without a key is small (about 30–50 searches a day here, possibly shared by everyone on the same network). A free key gives 300–500.',
    'Field labels come from OpenAlex’s topic classifier and can be wrong for interdisciplinary papers.',
  ];
  function renderAbout() {
    $('#version').textContent = VERSION;
    $('#api-key').value = S.settings.apiKey || '';
    renderKey(); if (S.settings.pendingKey) checkKey(false); else if (!S.budget || Date.now() - S.budget.at > 60000) refreshBudget();
    $('#set-semantic').checked = S.settings.semantic; $('#set-crossref').checked = S.settings.crossref; $('#set-epmc').checked = S.settings.epmc; $('#set-rerank').checked = !!S.settings.oaRerank;
    document.querySelectorAll('input[name="scoring"]').forEach(i => { i.checked = i.value === (S.settings.scoring === 'v1' ? 'v1' : 'v2'); });
    $('#llm-provider').value = S.settings.llmProvider; $('#llm-key').value = S.settings.llmKey || ''; $('#llm-model').value = S.settings.llmModel || '';
    $('#llm-base').value = S.settings.llmBase || ''; $('#llm-consent').checked = !!S.settings.llmConsent;
    $('#llm-base-field').hidden = S.settings.llmProvider === 'anthropic';
    const lab = { ok: ['Working', 'status-ok'], proto: ['Prototype', 'status-proto'], plan: ['Planned', 'status-plan'] };
    $('#feature-table tbody').innerHTML = FEATURES.map(([f, s, n]) => `<tr><td>${esc(f)}</td><td class="${lab[s][1]}">${lab[s][0]}</td><td>${esc(n)}</td></tr>`).join('');
    $('#limits').innerHTML = LIMITS.map(l => `<li>${esc(l)}</li>`).join('');
  }

  // ---------------------------------------------------------------- compare with Scholar
  function runCompare() {
    const s = S.search;
    const text = $('#cmp-text').value;
    const lines = C.parseScholarLines(text).slice(0, 30);
    if (!lines.length) { toast('Paste at least one title'); return; }
    s.compare = { text, rows: C.compareWithList(lines, s.ranked) };
    renderCompare();
  }
  async function checkMissing() {
    const s = S.search; const rows = s.compare.rows.filter(r => !r.found && !r.oa).slice(0, 10);
    const btn = $('#cmp-check'); if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
    for (const r of rows) {
      const res = await getJSON(oaURL({ 'search.title': r.line.slice(0, 250), per_page: 3, select: 'id,display_name,publication_year' }), { retries: 0 });
      addCost(res);
      if (!res.ok) { r.oa = 'OpenAlex check failed'; continue; }
      const hit = (res.data.results || []).find(x => C.titleSimilarity(x.display_name, r.line) >= 0.8);
      r.oa = hit ? 'In OpenAlex but not retrieved by this search' : 'Not found in OpenAlex';
      await sleep(150);
    }
    renderCompare();
  }

  // ---------------------------------------------------------------- events
  document.addEventListener('click', e => {
    const tab = e.target.closest('.tabs a[data-view]');
    if (tab) { e.preventDefault(); goTab(tab.dataset.view); return; }
    if (e.target.classList && e.target.classList.contains('sheet-backdrop')) { closeSheet(); return; } // tap outside a sheet
    const t = e.target.closest('button, [data-theme], [data-exp], [data-star], a[href^="#"]');
    if (!t) return;
    const d = t.dataset;
    { const h = t.tagName === 'A' && t.getAttribute('href'); const m = h && /^#(search|today|saved|profile|settings|about)$/.exec(h);
      if (m && !t.closest('.tabs') && t.id !== 'home-link') { e.preventDefault(); const go = () => goTab(m[1]); $('#sheet-root').innerHTML ? closeSheet(false, go) : go(); return; } }
    if (t.id === 'menu-btn') { openMenu(); return; }
    if (d.menu) { const v = d.menu; closeSheet(false, () => { if (v === 'install') { goTab('about'); openGroup('#install-h'); } else goTab(v); }); return; }
    if (d.menuAppearance) {
      applyAppearance(d.menuAppearance);
      document.querySelectorAll('[data-menu-appearance]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.menuAppearance === d.menuAppearance)));
      return;
    }
    if (d.cardMenu) { openCardMenu(d.cardMenu); return; }
    if (t.closest('.sheet[data-kind="card"]') && (d.trail || d.questStart || d.details)) { const ds = Object.assign({}, d); closeSheet(false, () => cardAction(ds)); return; }
    if (d.abstract) {
      const k = d.abstract; const box = document.getElementById('abs-' + cssId(k)); if (!box) return;
      box.hidden = !box.hidden; t.setAttribute('aria-expanded', String(!box.hidden));
      box.hidden ? S.ui.openAbstracts.delete(k) : S.ui.openAbstracts.add(k);
      return;
    }
    if (d.mode && t.closest('#modes')) {
      if (t.disabled) return;
      S.mode = d.mode; store.set('mode', S.mode); renderModes();
      if (S.search) { S.search.shown = PAGE; rerank(); renderAll(); }
      return;
    }
    if (t.closest('#examples') && !d.authorExample) { S.pathway = 'topic'; store.set('pathway', 'topic'); renderPathway(); runSearch(t.textContent); return; }
    if (d.acr !== undefined && d.long !== undefined) { runSearch(S.search.q, { choices: { ...S.search.choices, [d.acr]: d.long } }); return; }
    if (d.field) {
      if (d.field === 'all') runSearch(S.search.q, { choices: S.search.choices, allFields: true });
      else runSearch(S.search.q, { choices: S.search.choices, sense: { id: Number(d.field), name: d.fname } });
      return;
    }
    if (d.unacr) { runSearch(S.search.q, { choices: { ...S.search.choices, [d.unacr]: '' }, sense: S.search.sense, allFields: S.search.allFields }); return; }
    if (d.unfield) { runSearch(S.search.q, { choices: S.search.choices, allFields: true }); return; }
    if (d.exp !== undefined) {
      const dis = new Set(S.search.choices.disabledExpansions || []);
      dis.has(d.exp) ? dis.delete(d.exp) : dis.add(d.exp);
      runSearch(S.search.q, { choices: { ...S.search.choices, disabledExpansions: [...dis] }, sense: S.search.sense, allFields: S.search.allFields });
      return;
    }
    if (d.theme) {
      S.filters.theme = S.filters.theme === d.theme ? null : d.theme; S.search.shown = PAGE;
      renderMap(); renderResults();
      if (S.filters.theme) $('#filterbar').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (t.id === 'appearance-btn') {
      const order = ['auto', 'light', 'dark']; const next = order[(order.indexOf(currentAppearance()) + 1) % 3];
      applyAppearance(next); toast(`Appearance: ${APPEARANCE_NAMES[next]}`); return;
    }
    if (d.retry && S.search && S.search.status[d.retry]) { const ch = d.retry; S.search.exhausted[ch] = false; S.search.status[ch] = { pending: true, label: S.search.status[ch].label }; renderInterp(); fetchBatch(searchToken, { only: [ch] }); return; }
    if (t.id === 'late-pill') { const s = S.search; if (s) { s.lateAdded = 0; rerank(); renderAll(); const r = $('#results'); if (r) r.scrollIntoView({ block: 'start' }); } renderLatePill(); return; }
    if (t.id === 'home-link') { e.preventDefault(); navHome(); return; }
    if (t.id === 'check-sources') { checkSources(); return; }
    if (t.id === 'nav-back') { navBack(); return; }
    if (t.id === 'lab-import') { labImport(); return; }
    if (t.id === 'lab-note-hide') { store.set('labNoteHidden', true); const n = $('.lab-note'); if (n) n.hidden = true; return; }
    if (t.id === 'swipe-open') { openDeck(); return; }
    if (t.id === 'grade-toggle' || t.id === 'grade-done') { const on = t.id === 'grade-toggle' ? !S.ui.grading : false; t.closest('.sheet') ? closeSheet(false, () => setGrading(on)) : setGrading(on); return; }
    if (d.grade !== undefined && d.key) {
      gradeWork(d.key, Number(d.grade));
      const e = benchEntry(S.search); const g = e && e.grades[d.key];
      t.closest('.grade').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.grade) === g)));
      const note = $('#grade-note'); if (note) note.innerHTML = gradeNoteHTML(gradingList());
      return;
    }
    if (t.id === 'bench-export') { exportBench(); return; }
    if (d.like) { const w = S.search && S.search.pool.get(d.like); if (w) runLike([w]); return; }
    if (d.likeSaved) { const w = S.saved.get(d.likeSaved); if (w) runLike([w]); return; }
    if (t.id === 'like-saved') { const list = [...S.saved.values()].sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || ''))); if (!list.length) { toast('Save some papers first'); return; } runLike(list.slice(0, 8)); return; }
    if (t.id === 'like-more') {
      const s = S.search; if (!s || s.kind !== 'like') return;
      const fresh = [...S.saved.values()].filter(w => s.pool.has(w.key) && (w.savedAt || '') >= s.startedAt);
      const seeds = [...fresh, ...s.seeds].slice(0, 8);
      runLike(seeds, { round: s.round + 1, shownBefore: [...s.likeShown, ...s.ranked.slice(0, s.shown).map(w => w.key)] }); return;
    }
    if (t.id === 'ai-check') { runAICheck(); return; }
    if (t.id === 'ai-order') { const s = S.search; if (s && s.aiCheck) { s.aiCheck.order = !s.aiCheck.order; rerank(); renderAll(); } return; }
    if (t.id === 'bench-model') { t.disabled = true; benchMeasureModel().finally(() => { t.disabled = false; }); return; }
    if (t.id === 'bench-rerank') { t.disabled = true; benchMeasureRerank().finally(() => { t.disabled = false; }); return; }
    if (d.benchOpen !== undefined) { const e = benchResults().rows[Number(d.benchOpen)].e; S.ui.grading = true; S.mode = e.mode || S.mode; renderModes(); runSearch(e.q, { choices: e.choices, sense: e.sense, allFields: e.allFields }); return; }
    if (d.benchDel !== undefined) {
      const e = benchResults().rows[Number(d.benchDel)].e;
      if (S.ui.benchDel !== e.id) { S.ui.benchDel = e.id; t.textContent = 'Tap again to delete'; return; }
      S.ui.benchDel = null;
      S.bench = S.bench.filter(x => x !== e); persistBench(); renderBench(); toast('Grades deleted'); return;
    }
    if (t.id === 'today-refresh') { fetchToday(true); return; }
    if (t.id === 'today-swipe') { todayDeck(); return; }
    if (t.id === 'today-more') { todayShowAll = !todayShowAll; renderToday(); return; }
    if (t.id === 'today-save') {
      S.settings.todayTopics = $('#today-topics').value.trim();
      const on = [...document.querySelectorAll('input[name="today-pub"]:checked')].map(i => i.value);
      if (!on.length) { toast('Choose at least one publisher'); return; }
      S.settings.todayPubs = on; S.settings.todayS2 = !!($('#today-s2') && $('#today-s2').checked); saveSettings();
      if (!todayTermsNow().length) { toast('Add a topic or a profile first'); return; }
      fetchToday(true); return;
    }
    if (d.todaySave) {
      const w = S.today && S.today.items.find(x => x.key === d.todaySave); if (!w) return;
      if (S.saved.has(w.key)) S.saved.delete(w.key); else { const copy = Object.assign({}, w); C.prepWork(copy); copy.savedAt = new Date().toISOString(); S.saved.set(w.key, copy); S.taste = C.learnTaste(S.taste, w, 1); store.set('taste', S.taste); }
      persistSaved(); updateSavedCount(); renderToday(); return;
    }
    if (d.questStart) { const w = S.search && S.search.pool.get(d.key); if (w) startQuest(w, d.questStart); return; }
    if (d.questStep) { questStepTo(d.questStep); return; }
    if (t.id === 'quest-finish') { finishQuest(); return; }
    if (t.id === 'quest-undo') { questUndo(); return; }
    if (t.id === 'quest-quit') { leaveQuest(); return; }
    if (t.id === 'trail-replay') { replayTrail(); return; }
    if (t.id === 'trail-share') { shareTrail(S.search.trail); return; }
    if (t.id === 'trail-continue') { const tr = S.search.trail; S.quest = { goal: tr.goal, steps: tr.steps.slice(), startedFrom: S.prevSearch }; runTrail(tr.steps[tr.steps.length - 1], QUEST[tr.goal].kind); return; }
    if (t.id === 'trail-forward') { const tr = S.search.trail; S.quest = { goal: 'forward', steps: [Object.assign({}, tr.steps[0], { via: 'start' })], startedFrom: S.prevSearch }; runTrail(tr.steps[0], 'cites'); return; }
    if (d.trailOpen) { const tr = S.trails.find(x => x.id === d.trailOpen); if (tr) showTrail(tr, { replay: true }); return; }
    if (d.trailShare) { const tr = S.trails.find(x => x.id === d.trailShare); if (tr) shareTrail(tr); return; }
    if (d.trailRm) { S.trails = S.trails.filter(x => x.id !== d.trailRm); store.set('trails', S.trails); renderSaved(); return; }
    if (d.deck) { if (d.deck === 'undo') undoDeck(); else fly(d.deck); return; }
    if (t.id === 'deck-close' || t.id === 'deck-close2') { closeDeck(); return; }
    if (t.id === 'deck-undo') { undoDeck(); return; }
    if (t.id === 'deck-sky') { closeDeck(false, () => goTab('saved')); return; }
    if (d.star) { S.ui.skySel = S.ui.skySel === d.star ? null : d.star; renderSaved(); const g = document.querySelector(`[data-star="${CSS.escape(d.star)}"]`); if (g) g.focus({ preventScroll: true }); return; }
    if (d.laterSave) { const w = S.later.get(d.laterSave); if (w) { w.savedAt = new Date().toISOString(); S.saved.set(w.key, w); S.later.delete(w.key); persistSaved(); persistLater(); updateSavedCount(); S.taste = C.learnTaste(S.taste, w, 0.5); store.set('taste', S.taste); toast('Kept: it’s a bright star now'); renderSaved(); } return; }
    if (d.laterRm) { S.later.delete(d.laterRm); persistLater(); if (S.ui.skySel === d.laterRm) S.ui.skySel = null; renderSaved(); return; }
    if (d.skySimilar) { const w = S.saved.get(d.skySimilar) || S.later.get(d.skySimilar); if (w) { toSearchView(); runTrail(w, 'related'); } return; }
    if (t.id === 'sky-png') { skyImage(); return; }
    if (t.id === 'taste-reset') { S.taste = {}; store.set('taste', S.taste); toast('Swipe learning cleared'); const b = $('#taste-box'); if (b) b.innerHTML = ''; if (S.search) { rerank(); renderAll(); } return; }
    if (t.id === 'install-btn' || t.id === 'install-btn2') { promptInstall(); return; }
    if (t.id === 'key-check') { checkKey(true); return; }
    if (t.id === 'key-cancel') { S.settings.pendingKey = null; saveSettings(); keyMsg = null; renderKey(); return; }
    if (t.id === 'key-remove') { S.settings.apiKey = ''; saveSettings(); S.budget = null; keyMsg = { text: 'Key removed from this browser. You can paste it again any time.' }; renderKey(); refreshBudget(); return; }
    if (t.id === 'key-copy') { copyText(S.settings.apiKey, 'Key'); return; }
    if (t.id === 'install-dismiss') { store.set('installHintDismissed', true); renderInstall(); return; }
    if (d.pathway && t.closest('.pathways')) {
      S.pathway = d.pathway; store.set('pathway', S.pathway); renderPathway(); $('#q').focus(); return;
    }
    if (d.authorExample) { S.pathway = 'author'; store.set('pathway', 'author'); renderPathway(); runAuthorSearch(d.authorExample); return; }
    if (d.topicSearch) { S.pathway = 'topic'; store.set('pathway', 'topic'); renderPathway(); runSearch(d.topicSearch); return; }
    if (t.id === 'author-open') {
      const picked = [...document.querySelectorAll('input[name="acand"]:checked')].map(i => S.search.candidates[Number(i.value)]).filter(Boolean);
      if (!picked.length) { toast('Tick at least one profile'); return; }
      openAuthor(picked, { noBack: true }); return;
    }
    if (d.authorId) { openAuthor([{ id: `https://openalex.org/${d.authorId}`, name: d.authorName || 'Author', topics: [], full: false }]); return; }
    if (d.fieldJump !== undefined) {
      const s = S.search; const name = d.fieldJump; s.openFields.add(name);
      const go = () => { renderAuthorView(); const el = document.getElementById(fieldSlug(name)); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); const sm = el.querySelector('summary'); if (sm) sm.focus({ preventScroll: true }); } };
      const has = [...s.pool.values()].some(w => (w.topic && w.topic.field || 'Not classified') === name);
      if (!has) loadField(name).then(go); else go();
      return;
    }
    if (d.fgMore !== undefined) {
      const s = S.search; const name = d.fgMore; s.fieldShown[name] = 100000; s.openFields.add(name);
      loadField(name).then(() => renderAuthorView()); return;
    }
    if (d.fgHide !== undefined) { S.search.hiddenFields.add(d.fgHide); renderAuthorView(); toast(`Hid ${d.fgHide}`); return; }
    if (d.fgShow !== undefined) { S.search.hiddenFields.delete(d.fgShow); S.search.openFields.add(d.fgShow); renderAuthorView(); return; }
    if (t.id === 'author-more') { fetchAuthorBatch(searchToken); return; }
    if (t.id === 'verify-toggle' || d.verifyShow) { const v = S.search.verify; v.showAside = !v.showAside; renderAuthorView(); toast(v.showAside ? 'Showing papers that were not confirmed' : 'Not-confirmed papers set aside'); return; }
    if (d.trail && d.key) { const w = S.search && S.search.pool.get(d.key); if (w) runTrail(w, d.trail); return; }
    if (d.trailSwitch) { runTrail(S.search.trail.seed, d.trailSwitch); return; }
    if (t.id === 'trail-back' && (history.state || {}).ps === 'res' && (history.state.depth || 0) > 1) { history.back(); return; }
    if (t.id === 'trail-back' && S.prevSearch) {
      searchToken++; S.search = S.prevSearch; S.prevSearch = null; $('#q').value = S.search.q;
      S.pathway = S.search.kind === 'author' ? 'author' : 'topic'; renderPathway();
      clearSearchUI(); rerank(); renderAll(); window.scrollTo(0, 0); return;
    }
    if (d.relatedAdd !== undefined || d.relatedRm !== undefined) {
      const s = S.search; const cur = (s.choices.related || []).slice();
      if (d.relatedAdd !== undefined) { if (!cur.includes(d.relatedAdd)) cur.push(d.relatedAdd); while (cur.length > 3) cur.shift(); }
      else cur.splice(cur.indexOf(d.relatedRm), 1);
      s.choices = { ...s.choices, related: cur };
      s.analysis = C.analyzeQuery(s.q, S.profile, s.choices);
      s.exhausted.oa_rel = false; s.answer = null;
      if (d.relatedAdd !== undefined) fetchBatch(searchToken, { only: ['oa_rel'] });
      else { rerank(); renderAll(); }
      return;
    }
    if (t.id === 'follow-toggle') { toggleFollow(); return; }
    if (d.checkFollow !== undefined) {
      const i = Number(d.checkFollow); const f = S.follows[i]; if (!f) return;
      runSearch(f.q, { choices: f.choices, sense: f.sense, allFields: !f.sense, skipQuestion: true, since: f.lastChecked, followIndex: i });
      return;
    }
    if (d.openFollow !== undefined) { const f = S.follows[Number(d.openFollow)]; if (f) { runSearch(f.q, { choices: f.choices, sense: f.sense, allFields: !f.sense, skipQuestion: true }); } return; }
    if (d.unfollow !== undefined) { S.follows.splice(Number(d.unfollow), 1); persistFollows(); renderFollows(); if (S.search && S.search.kind === 'search') renderInterp(); return; }
    if (t.id === 'answer-run') { runAnswer(); return; }
    if (t.id === 'answer-clear') { S.search.answer = null; renderAnswer(); return; }
    if (t.id === 'open-filters') { openFilters(); return; }
    if (d.closeSheet !== undefined) { closeSheet(); return; }
    if (t.id === 'apply-filters') { applyFilters(); return; }
    if (t.id === 'reset-filters') { S.filters = { cats: new Set(CATS.map(c => c[0])), hideInferred: false, yearFrom: '', yearTo: '', oaOnly: false, theme: S.filters.theme }; closeSheet(); S.search.kind === 'author' ? renderAuthorView() : renderResults(); return; }
    if (d.clear) {
      const f = S.filters;
      if (d.clear === 'cats') f.cats = new Set(CATS.map(c => c[0]));
      else if (d.clear === 'years') { f.yearFrom = ''; f.yearTo = ''; }
      else if (d.clear === 'theme') { f.theme = null; renderMap(); }
      else f[d.clear] = false;
      S.search.kind === 'author' ? renderAuthorView() : renderResults(); return;
    }
    if (t.id === 'show-more') { S.search.shown += PAGE; renderResults(); return; }
    if (t.id === 'fetch-more') { S.search.shown += PAGE; fetchBatch(searchToken); return; }
    if (t.id === 'server-filter') {
      const f = S.filters;
      const sf = { yearFrom: f.yearFrom, yearTo: f.yearTo, oaOnly: f.oaOnly, type: f.cats.size === 1 && f.cats.has('review') ? 'review' : (f.cats.size === 1 && f.cats.has('preprint') ? 'preprint' : '') };
      runSearch(S.search.q, { choices: S.search.choices, sense: S.search.sense, allFields: true, skipQuestion: true, serverFilters: sf });
      return;
    }
    if (d.save) { toggleSave(d.save); return; }
    if (d.unsave) { S.saved.delete(d.unsave); persistSaved(); updateSavedCount(); if (S.ui.skySel === d.unsave) S.ui.skySel = null; renderSaved(); return; }
    if (d.details) {
      const k = d.details; const li = t.closest('.paper'); const box = $('.details', li);
      box.hidden = !box.hidden; t.setAttribute('aria-expanded', String(!box.hidden));
      box.hidden ? S.ui.openDetails.delete(k) : S.ui.openDetails.add(k);
      return;
    }
    if (d.export) { copyText(exportText(d.export), d.export === 'bib' ? 'BibTeX' : 'RIS'); return; }
    if (d.download) { download(d.download); return; }
    if (t.id === 'clear-saved') { S.saved.clear(); persistSaved(); updateSavedCount(); renderSaved(); return; }
    if (t.id === 'cmp-run') { runCompare(); return; }
    if (t.id === 'cmp-check') { checkMissing(); return; }
    if (t.id === 'read-text') { const v = $('#cv-text').value; if (v.trim().length < 40) { $('#parse-status').textContent = 'Paste a bit more text: a paragraph at least.'; return; } buildProfile(v, 'pasted text'); return; }
    if (d.rmterm) { const [k, i] = d.rmterm.split(':'); S.profile[k].splice(Number(i), 1); profileChanged(); return; }
    if (d.rmacr) { delete S.profile.glossary[d.rmacr]; profileChanged(); return; }
    if (t.id === 'clear-profile') { S.profile = null; store.del('profile'); $('#parse-status').textContent = 'Profile deleted.'; profileChanged(); return; }
    if (t.id === 'ai-on') { loadAI(false); return; }
    if (t.id === 'ai-off') { S.ai.status = 'off'; S.ai.pipe = null; S.settings.ai = false; saveSettings(); renderAI(); if (S.search) { S.search.sem = new Map(); rerank(); renderAll(); } return; }
  });
  document.addEventListener('toggle', e => {
    const dg = e.target && e.target.dataset && e.target.dataset.fieldGroup;
    if (dg !== undefined && S.search && S.search.openFields) { e.target.open ? S.search.openFields.add(dg) : S.search.openFields.delete(dg); }
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && $('#sheet-root').innerHTML) closeSheet();
    if (e.key === 'Tab' && $('#sheet-root').innerHTML) { // keep the keyboard inside an open sheet
      const f = [...document.querySelectorAll('#sheet-root .sheet button, #sheet-root .sheet a[href], #sheet-root .sheet input, #sheet-root .sheet select, #sheet-root .sheet textarea')].filter(x => !x.disabled && x.offsetParent !== null);
      if (f.length) { const first = f[0], last = f[f.length - 1];
        if (!document.querySelector('#sheet-root .sheet').contains(document.activeElement)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
    }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-theme], [data-exp], [data-star]')) { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
  });
  document.addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'key-form') { requestKey($('#key-email').value); return; }
    if (f.id === 'search-form') {
      const q = $('#q').value.trim(); $('#q').blur();
      if (!q) return;
      if (S.pathway === 'author') { runAuthorSearch(q); return; }
      const doi = C.isDOI(q);
      if (doi) runDOI(doi); else runSearch(q);
      return;
    }
    if (f.id === 'orcid-form') { importOrcid($('#orcid').value); return; }
    if (f.dataset.acrForm) { const v = $('input', f).value.trim(); if (v) runSearch(S.search.q, { choices: { ...S.search.choices, [f.dataset.acrForm]: v } }); return; }
    if (f.dataset.addterm) {
      const v = $('input', f).value.trim(); if (!v) return;
      if (!S.profile) S.profile = { interests: [], methods: [], areas: [], glossary: {}, source: 'typed terms' };
      S.profile[f.dataset.addterm].push({ text: v, score: 0, added: true }); profileChanged();
      const inp = $(`#add-${f.dataset.addterm}`); if (inp) inp.focus();
    }
  });
  document.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'cv-file' && t.files[0]) readFile(t.files[0]);
    if (t.name === 'appearance') { applyAppearance(t.value); return; }
    if (t.id === 'remember') { S.settings.rememberProfile = t.checked; saveSettings(); persistProfile(); toast(t.checked ? 'Profile will be remembered on this device' : 'Profile removed from this device’s storage'); }
    if (t.id === 'api-key') { S.settings.apiKey = t.value.trim(); if (S.settings.apiKey) S.settings.pendingKey = null; saveSettings(); S.budget = null; keyMsg = null; toast(S.settings.apiKey ? 'API key saved in this browser' : 'API key removed'); refreshBudget(); }
    if (t.id === 'set-semantic') { S.settings.semantic = t.checked; saveSettings(); }
    if (t.id === 'bench-import' && t.files[0]) { importBench(t.files[0]); t.value = ''; }
    if (t.id === 'set-rerank') { S.settings.oaRerank = t.checked; saveSettings(); }
    if (t.id === 'orbit-lean') { S.settings.orbitLean = t.checked; saveSettings(); }
    if (t.name === 'ai-model') {
      S.settings.aiModel = t.value === 'bge' ? 'bge' : 'minilm'; saveSettings();
      const was = S.ai.status === 'ready';
      S.ai = { status: 'off', pipe: null, cache: new Map(), qcache: new Map(), progress: 0, lastRun: null, error: '' }; benchExtra.model.clear();
      if (S.search) { S.search.sem = new Map(); rerank(); renderAll(); }
      renderAI(); renderBench(); if (was) loadAI(false);
    }
    if (t.name === 'scoring') { S.settings.scoring = t.value === 'v1' ? 'v1' : 'v2'; saveSettings(); gradingCache = null; if (S.search && S.search.pool) { rerank(); } toast(S.settings.scoring === 'v1' ? 'Using the previous ranking' : 'Using the new ranking'); }
    if (t.id === 'set-crossref') { S.settings.crossref = t.checked; saveSettings(); renderSourceCheck(); }
    if (t.id === 'set-epmc') { S.settings.epmc = t.checked; saveSettings(); renderSourceCheck(); }
    if (t.id === 'sort') {
      S.sort = t.value; store.set('sort', S.sort);
      const s = S.search; if (!s) return;
      s.shown = PAGE;
      if (S.sort === 'newest' && s.kind === 'search' && !s.wantRecent && !s.since) { s.wantRecent = true; fetchBatch(searchToken, { only: ['oa_recent'] }); }
      else if (s.kind === 'author') renderAuthorView();
      else renderResults();
    }
    if (t.id === 'llm-provider') {
      const was = S.settings.llmProvider; S.settings.llmProvider = t.value;
      if (t.value === 'anthropic' && (!S.settings.llmModel || was !== 'anthropic')) S.settings.llmModel = 'claude-haiku-5-5';
      if (t.value !== 'anthropic' && was === 'anthropic') S.settings.llmModel = '';
      saveSettings(); renderAbout(); if (S.search) renderAnswer();
    }
    if (['llm-key', 'llm-model', 'llm-base'].includes(t.id)) { S.settings[{ 'llm-key': 'llmKey', 'llm-model': 'llmModel', 'llm-base': 'llmBase' }[t.id]] = t.value.trim(); saveSettings(); if (S.search) renderAnswer(); }
    if (t.id === 'llm-consent') { S.settings.llmConsent = t.checked; saveSettings(); if (S.search) renderAnswer(); }
  });
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) readFile(f); });
  // Moving back or forward between the app's own entries is handled by popstate; hashchange is for links and typed addresses.
  window.addEventListener('hashchange', () => { if (history.state && history.state.ps) return; route(); });

  // ---------------------------------------------------------------- free OpenAlex key, requested from inside the app
  // OpenAlex creates a key for an email address and emails an activation link; the key works once the link is clicked.
  const PROBE = `${OA}/works/W2741809807?select=id`; // a single-record lookup: free, and it tells whether a key is active
  let keyMsg = null; let checking = false; let lastCheck = 0;
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'p-' + Math.random().toString(36).slice(2) + Date.now().toString(36));
  async function requestKey(email) {
    email = String(email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { keyMsg = { warn: true, text: 'That doesn’t look like an email address. Check for typos.' }; renderKey(); return; }
    const pend = S.settings.pendingKey && S.settings.pendingKey.email === email ? S.settings.pendingKey : null;
    const idem = pend ? pend.idem : uuid();
    keyMsg = { text: 'Asking OpenAlex for a key…' }; renderKey();
    let res, body = {};
    try {
      res = await fetch(`${OA}/api-keys`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idem }, body: JSON.stringify({ email, agent: 'LitOrbit (https://branadeb.github.io/Paperscope/)' }) });
      try { body = await res.json(); } catch (e) { /* no body */ }
    } catch (e) {
      keyMsg = { warn: true, text: navigator.onLine === false ? 'You’re offline. Try again when you’re connected.' : 'OpenAlex could not be reached. Try again in a moment.' }; renderKey(); return;
    }
    const code = body.code || body.error || '';
    if (res.status === 201 && body.api_key) {
      S.settings.pendingKey = { key: body.api_key, email, idem, at: Date.now() };
      saveSettings(); keyMsg = null; renderKey(); return;
    }
    if (res.status === 409 && /account_exists/.test(JSON.stringify(body))) {
      keyMsg = { warn: true, text: 'This address already has an OpenAlex account with a key. Sign in at openalex.org, copy the key from Settings › API key, and paste it under “Use a key you already have”.', own: true };
    } else if (res.status === 409) {
      keyMsg = pend ? null : { warn: true, text: 'A key for this address is already waiting. Click the link in OpenAlex’s email “Activate your OpenAlex API key” (check spam). If you asked on another device, finish there.' };
    } else if (res.status === 400) {
      keyMsg = { warn: true, text: body.message || 'OpenAlex says that address is not valid. Use your real email address.' };
    } else if (res.status === 429) {
      keyMsg = { warn: true, text: 'OpenAlex has given out as many keys to this network or email domain as it allows today. Try tomorrow, or sign up at openalex.org/signup and paste your key below.', own: true };
    } else {
      keyMsg = { warn: true, text: `OpenAlex could not create a key (${res.status}${code ? ', ' + code : ''}). Try again later, or sign up at openalex.org/signup.` };
    }
    renderKey();
  }
  // Is the pending key active yet? Once it is, LitOrbit starts using it.
  async function checkKey(force) {
    const pend = S.settings.pendingKey; if (!pend || checking) return;
    if (!force && Date.now() - lastCheck < 15000) return;
    checking = true; lastCheck = Date.now();
    try {
      const res = await fetch(`${PROBE}&api_key=${encodeURIComponent(pend.key)}`);
      if (res.ok) {
        noteBudget(res, `?api_key=${pend.key}`);
        S.settings.apiKey = pend.key; S.settings.pendingKey = null; saveSettings();
        keyMsg = null; toast('Your free OpenAlex key is active');
      } else if (res.status === 401) {
        S.settings.pendingKey = null; saveSettings();
        keyMsg = { warn: true, text: 'OpenAlex no longer recognises that key (it may have been revoked or expired). Ask for a new one.' };
      } else if (force) keyMsg = { text: 'Not active yet. Click the link in the email from OpenAlex, then check again.' };
    } catch (e) { if (force) keyMsg = { warn: true, text: 'Could not reach OpenAlex to check. Try again in a moment.' }; }
    checking = false; renderKey();
  }
  async function refreshBudget() {
    const k = S.settings.apiKey;
    try { const res = await fetch(k ? `${PROBE}&api_key=${encodeURIComponent(k)}` : PROBE); if (res.ok || res.status === 429) noteBudget(res, k ? '?api_key=1' : ''); } catch (e) { /* ignore */ }
    renderKey();
  }
  function renderKey() {
    const box = $('#key-status'); if (!box) return;
    const st = S.settings; const pend = st.pendingKey;
    const form = $('#key-form'), note = $('#key-note');
    let html = '';
    if (st.apiKey) {
      html = `<p class="small"><strong>Your free key is active:</strong> $1 a day of OpenAlex use, about 300–500 searches.${S.budget && S.budget.keyed ? ` ${esc(budgetText(false))}` : ''}</p>
        <div class="row"><button type="button" class="btn small" id="key-copy">Copy key</button><button type="button" class="btn small quiet" id="key-remove">Remove key</button></div>
        <p class="tiny">To use it on another phone or computer, copy it here and paste it there under “Use a key you already have”.</p>`;
    } else if (pend) {
      html = `<div class="key-pending"><p class="small"><strong>Check your email.</strong> OpenAlex sent “Activate your OpenAlex API key” to <strong>${esc(pend.email)}</strong>. Click the link in it (look in spam too), then come back: LitOrbit switches to the key by itself.</p>
        <div class="row"><button type="button" class="btn small primary" id="key-check">I clicked the link</button><button type="button" class="btn small quiet" id="key-cancel">Cancel</button></div>
        <p class="tiny">The link works for 7 days. Until then LitOrbit keeps using the no-key allowance.</p></div>`;
    } else {
      html = `<p class="small">Without a key you get about $0.10 of OpenAlex use a day, roughly 30–50 searches${S.budget && !S.budget.keyed ? `. ${esc(budgetText(false))}` : '.'} A free key gives 10× that, just for you.</p>`;
    }
    if (keyMsg) html += `<p class="small ${keyMsg.warn ? 'key-warn' : ''}">${esc(keyMsg.text)}</p>`;
    box.innerHTML = html;
    const showForm = !st.apiKey && !pend;
    form.hidden = !showForm; note.hidden = !showForm;
    const own = $('.key-own'); if (own) { own.hidden = !!st.apiKey; if (keyMsg && keyMsg.own) own.open = true; }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.settings.pendingKey) checkKey(false); });
  window.addEventListener('focus', () => { if (S.settings.pendingKey) checkKey(false); });

  // ---------------------------------------------------------------- Lab: papers of the day
  // When the app opens (once a day, or on request), new papers from chosen publishers are fetched from Crossref
  // and ranked against your topics and profile. Nothing runs in the background: the browser does it when you open the app.
  const localDay = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const pubsOn = () => C.PUBLISHERS.filter(p => (S.settings.todayPubs || C.PUBLISHERS.filter(x => x.on).map(x => x.id)).includes(p.id));
  const todayTermsNow = () => C.todayTerms(S.profile, S.settings.todayTopics || '');
  let todayBusy = false; let todayShowAll = false; let todayProgress = '';
  // Papers of the day, in four steps like a search:
  // 1. your topics, their related wording and synonyms; 2. new papers from the last 5 days: Crossref (titles, listed
  // the day the DOI is registered), OpenAlex keyword search (titles and abstracts, a day or two behind) and, if you
  // turn it on, Semantic Scholar's suggestions from your saved papers; 3. score each against your topics;
  // 4. combine with the sources' ranks, label (your topic / your method / nearby) and pick a varied list.
  async function fetchToday(force) {
    const terms = todayTermsNow(); if (!terms.length || todayBusy) { renderToday(); return; }
    const prev = store.get('today', null);
    if (!force && prev && prev.day === localDay() && prev.sig === todaySig()) { S.today = prev; renderToday(); return; }
    todayBusy = true; renderToday();
    const since = C.todayWindow();
    const queries = C.todayQueries(terms);
    const pubs = pubsOn(); const pool = new Map(); const counts = { crossref: 0, openalex: 0, s2: 0, old: 0 }; const errors = []; let cost = 0;
    const bySrc = { crossref: new Set(), openalex: new Set(), s2: new Set() }; const oldDois = new Set();
    const add = (works, src) => { const ok = works.filter(w => w.pub); ok.forEach(w => bySrc[src].add(w.doi || w.title)); counts[src] = bySrc[src].size; C.dedupeInto(pool, ok); };
    // OpenAlex and Semantic Scholar run alongside Crossref (each service has its own limits).
    const phrases = [...new Set([...terms.filter(t => t.kind !== 'related'), ...terms.filter(t => t.kind === 'related')].map(t => t.text.replace(/"/g, '')))].slice(0, 24);
    const oaJob = getJSON(oaURL({ search: phrases.map(x => /\s|-/.test(x) ? `"${x}"` : x).join(' OR '), filter: `primary_location.source.host_organization_lineage:${pubs.map(p => p.oa).join('|')},from_publication_date:${since},type:article`, per_page: 100, select: OA_SELECT }));
    const seeds = S.settings.todayS2 ? [...S.saved.values()].filter(w => w.doi).sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || ''))).slice(0, 10) : [];
    const s2Job = seeds.length ? fetch(`${S2}/recommendations/v1/papers?fields=title,externalIds,publicationDate,year,venue,journal,abstract,authors,citationCount,url&limit=100`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ positivePaperIds: seeds.map(w => `DOI:${w.doi}`) }) })
      .then(async res => ({ res, data: await res.json().catch(() => null) })).catch(() => null) : null;
    // Crossref: one request at a time (its public service allows only one at a time per user).
    let first = true;
    for (const p of pubs) {
      todayProgress = `Looking through new papers from ${p.name} (Crossref)…`; renderToday();
      for (const q of queries) {
        if (!first) await sleep(300); first = false;
        const r = await getJSON(`${CR}/works?${new URLSearchParams({ filter: `${p.filter},from-created-date:${since},type:journal-article`, 'query.bibliographic': q, rows: 40,
          select: 'DOI,title,abstract,type,issued,published,published-online,created,container-title,author,is-referenced-by-count,URL,subject' })}`, { timeout: 25000, retries: 2 });
        if (!r.ok) { errors.push(`${p.name}: ${failText('Crossref', r)}`); break; }
        const items = (r.data.message && r.data.message.items) || [];
        const fresh = items.filter(it => C.crossrefRecent(it, since)); items.filter(it => !fresh.includes(it)).forEach(it => oldDois.add(it.DOI)); counts.old = oldDois.size;
        add(fresh.map((it, j) => Object.assign(C.normCrossref(it, j + 1), { pub: p.id, created: it.created && it.created['date-time'] || '' })), 'crossref');
      }
    }
    todayProgress = 'Adding papers found through their abstracts (OpenAlex)…'; renderToday();
    const oa = await oaJob;
    if (oa.ok) { cost += (oa.data.meta && oa.data.meta.cost_usd) || 0; add((oa.data.results || []).map((r, i) => { const w = C.normOpenAlex(r, 'oa_kw', i + 1); w.pub = C.pubOfDoi(w.doi, pubs); w.created = w.date || ''; return w; }), 'openalex'); }
    else errors.push(`OpenAlex: ${failText('OpenAlex', oa)}`);
    if (s2Job) {
      const out = await s2Job;
      if (!out) errors.push('Semantic Scholar: could not be reached.');
      else if (!out.res.ok) errors.push(`Semantic Scholar: ${out.res.status === 429 ? 'busy right now (its free service is shared); try again later.' : (out.data && out.data.error) || `HTTP ${out.res.status}`}`);
      else add(((out.data && out.data.recommendedPapers) || []).filter(x => x.publicationDate && x.publicationDate >= since).map((x, i) => { const w = C.normS2(x, i + 1); w.pub = C.pubOfDoi(w.doi, pubs); w.created = w.date; return w; }), 's2');
    }
    const seen = new Set(prev && prev.day !== localDay() ? (prev.seen || []) : (prev && prev.seenBefore) || []);
    const picked = C.rankTodayV2([...pool.values()].filter(w => !seen.has(w.doi)), terms);
    const items = picked.map(x => Object.assign(C.slim(x.w), { pub: x.w.pub, created: x.w.created, ranks: x.w.ranks, score: Math.round(x.score * 100) / 100, label: x.label,
      hits: x.hits.slice(0, 3).map(h => h.text), via: Object.keys(x.w.ranks || {}) }));
    const seenBefore = [...seen];
    S.today = { v: 3, day: localDay(), at: new Date().toISOString(), since, sig: todaySig(), pubs: pubs.map(p => p.id), considered: pool.size, counts, cost, items, errors, seenBefore, seeds: seeds.length,
      seen: [...new Set([...seenBefore, ...items.map(w => w.doi)])].slice(-600) };
    if (!errors.length || items.length) store.set('today', S.today);
    todayBusy = false; renderToday();
  }
  // The leading number changes when the way papers are found changes, so the day's list is fetched again.
  const todaySig = () => `3|${pubsOn().map(p => p.id).join(',')}|${C.todayQuery(todayTermsNow())}|${S.settings.todayS2 ? 's2' : ''}`;
  function todayWork(w) { if (!w._prep) C.prepWork(w); return w; }
  const VIA = { crossref: 'Crossref', oa_kw: 'OpenAlex', s2: 'Semantic Scholar' };
  function renderToday() { renderTodayBox(); renderTodayExtras(); }
  // The Today tab shows how many new papers there are; the start screen shows a one-line pointer to them.
  function renderTodayExtras() {
    const t = S.today; const n = t && t.day === localDay() ? (t.items || []).length : 0;
    const c = $('#today-count'); if (c) c.textContent = n ? String(n) : '';
    const tz = $('#today-teaser'); if (!tz) return;
    const terms = todayTermsNow();
    const body = !terms.length ? 'Choose journals and topics to get new papers each day.'
      : todayBusy && !n ? '<span class="spinner" aria-hidden="true"></span> Checking for new papers…'
      : n ? `${n} new: ${esc(short(t.items[0].title))}` : 'Nothing new on your topics yet today.';
    tz.innerHTML = `<a class="teaser" href="#today"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/></svg><span><strong>Papers of the day</strong><span class="teaser-s">${body}</span></span></a>`;
  }
  function renderTodayBox() {
    const box = $('#today'); if (!box) return;
    const terms = todayTermsNow(); const pubs = pubsOn(); const t = S.today; const related = C.todayRelated(terms);
    const names = pubs.map(p => p.name); const pubList = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || 'no publishers';
    const settings = `<details class="today-set"${!terms.length ? ' open' : ''}><summary>Choose journals and topics</summary>
        <fieldset class="pubs"><legend class="small">Publishers</legend>${C.PUBLISHERS.map(p => `<label class="pub"><input type="checkbox" name="today-pub" value="${p.id}" ${pubs.some(x => x.id === p.id) ? 'checked' : ''}><span><strong>${esc(p.name)}</strong> <span class="tiny">${esc(p.full)}</span></span></label>`).join('')}</fieldset>
        <label for="today-topics" class="small">Your topics, separated by commas</label>
        <textarea id="today-topics" rows="3" placeholder="e.g. exciton diffusion, transient absorption, perylene diimide">${esc(S.settings.todayTopics || '')}</textarea>
        ${related.length ? `<p class="tiny" id="today-related">Related wording that also counts: ${esc(related.slice(0, 10).join(', '))}${related.length > 10 ? ` and ${related.length - 10} more` : ''}.</p>` : ''}
        <label class="switch small"><input type="checkbox" id="today-s2" ${S.settings.todayS2 ? 'checked' : ''}><span>Also suggest papers like my saved ones<br><span class="tiny">Sends the DOIs of your 10 most recently saved papers to Semantic Scholar, which suggests similar new papers. ${S.saved.size ? `You have ${S.saved.size} saved.` : 'Save some papers first.'}</span></span></label>
        <p class="tiny">${hasProfile() ? 'Your profile’s terms are used too.' : 'Tip: a profile (the Profile tab, or “Bring over my saved papers and profile” on Search) adds your terms automatically.'} Your topics and the publishers are sent to Crossref and OpenAlex to find new papers.</p>
        <button type="button" class="btn small primary" id="today-save">Save and check now</button></details>`;
    if (!terms.length) {
      box.innerHTML = `<section class="today" aria-labelledby="today-h"><h2 id="today-h">Papers of the day</h2>
        <p class="small">Tell LitOrbit what you work on, and each day it picks new papers for you from ${esc(pubList)} when you open the app.</p>${settings}</section>`;
      return;
    }
    // While checking, keep showing the last list (or placeholders the first time), so the page does not jump.
    const busyLine = todayBusy ? `<p class="small today-busy" role="status"><span class="spinner" aria-hidden="true"></span> ${esc(todayProgress || `Looking through new papers from ${pubList}…`)}</p>` : '';
    if (todayBusy && !(t && t.items && t.items.length)) { box.innerHTML = `<section class="today" aria-labelledby="today-h" aria-busy="true"><h2 id="today-h">Papers of the day</h2>${busyLine}<div class="skel" aria-hidden="true"></div><div class="skel" aria-hidden="true"></div><div class="skel" aria-hidden="true"></div></section>`; return; }
    if (!t) { box.innerHTML = `<section class="today" aria-labelledby="today-h"><h2 id="today-h">Papers of the day</h2><p class="small">Not checked yet.</p><button type="button" class="btn small primary" id="today-refresh">Check now</button>${settings}</section>`; return; }
    const items = t.items || [];
    const shown = todayShowAll ? items : items.slice(0, 5);
    const pubName = id => (C.PUBLISHERS.find(p => p.id === id) || {}).name || '';
    const n = k => items.filter(w => (w.label || 'direct') === k).length;
    const parts = [[n('direct'), 'on your topics'], [n('method'), 'using your methods'], [n('adjacent'), 'nearby']].filter(([k]) => k).map(([k, x]) => `${k} ${x}`);
    const days = Math.round((Date.now() - Date.parse((t.since || localDay()) + 'T12:00:00Z')) / 864e5);
    const src = t.counts ? `Looked at ${fmt(t.considered)} new papers: ${fmt(t.counts.crossref)} from Crossref, ${fmt(t.counts.openalex)} from OpenAlex${t.seeds ? `, ${fmt(t.counts.s2)} from Semantic Scholar` : ''}${t.counts.old ? `; ${fmt(t.counts.old)} older papers with new DOI records were left out` : ''}.` : '';
    box.innerHTML = `<section class="today" aria-labelledby="today-h"${todayBusy ? ' aria-busy="true"' : ''}>
      <div class="today-head"><h2 id="today-h">Papers of the day</h2><span class="tiny">${esc(new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }))}</span></div>
      ${busyLine}<p class="small">${todayBusy ? 'Last check: ' : ''}${items.length ? `${items.length} new paper${items.length === 1 ? '' : 's'} from ${esc(pubList)} in the last ${days} days${parts.length ? `: ${parts.join(', ')}` : ''}.` : `Nothing new matching your topics in ${esc(pubList)} in the last ${days} days. Try adding topics or publishers.`}</p>
      ${src ? `<p class="tiny">${esc(src)}</p>` : ''}
      ${t.errors && t.errors.length ? `<p class="small warn-text" role="alert">${esc(t.errors.join(' '))}</p>` : ''}
      ${items.length ? `<ol class="today-list">${shown.map(w => { todayWork(w); const link = primaryLink(w); const saved = S.saved.has(w.key); const lab = w.label || 'direct'; return `<li>
          <p class="tj tiny"><span class="tlabel ${esc(lab)}">${esc(C.TODAY_LABELS[lab])}</span> ${esc(w.venue || pubName(w.pub))}${w.date ? ` · ${esc(new Date(w.date + 'T12:00:00Z').toLocaleDateString([], { day: 'numeric', month: 'short' }))}` : ''}</p>
          <h3>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(w.title)}</a>` : esc(w.title)}</h3>
          <p class="byline">${esc((w.authors || []).slice(0, 3).join(', '))}${(w.authors || []).length > 3 ? ' et al.' : ''}</p>
          <p class="tw small">${w.hits && w.hits.length ? `Mentions ${esc(w.hits.join(', '))}${w.abstract ? '' : '. No abstract yet, so this is from the title'}.` : (w.via || []).includes('s2') ? 'Suggested by Semantic Scholar as similar to your saved papers; it shares none of your topic words.' : ''}</p>
          <div class="actions"><button type="button" class="save" data-today-save="${esc(w.key)}" aria-pressed="${saved}">${saved ? 'Saved' : 'Save'}</button>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">Read it</a>` : ''}<span class="tiny via">Found by ${esc((w.via || []).map(v => VIA[v] || v).join(' and '))}</span></div></li>`; }).join('')}</ol>
        ${items.length > 5 ? `<button type="button" class="btn link" id="today-more">${todayShowAll ? 'Show fewer' : `Show all ${items.length}`}</button>` : ''}` : ''}
      <div class="row today-btns">${items.length ? '<button type="button" class="btn small primary" id="today-swipe">Swipe through them</button>' : ''}<button type="button" class="btn small" id="today-refresh" ${todayBusy ? 'disabled' : ''}>Check again</button></div>
      ${settings}</section>`;
  }
  function todayDeck() {
    const t = S.today; if (!t || !t.items.length) return;
    const pool = new Map(t.items.map(w => [w.key, todayWork(w)]));
    openDeck({ pool, keys: t.items.map(w => w.key), title: 'Papers of the day', onClose: renderToday,
      explain: w => ({ reasons: [{ kind: w.label === 'adjacent' ? 'adjacent' : 'profile', text: `${C.TODAY_LABELS[w.label || 'direct']}.` }, w.hits && w.hits.length ? { kind: 'profile', text: `Mentions ${w.hits.join(', ')}.` } : null, { kind: '', text: `New in ${w.venue || 'a journal'}${w.created ? `, ${new Date(w.created).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : ''}.` }].filter(Boolean),
        evidence: w.abstract ? { text: C.splitSentences(w.abstract).slice(0, 2).join(' '), truncated: C.splitSentences(w.abstract).length > 2 } : null }) });
  }

  // ---------------------------------------------------------------- Lab: trail quests
  // Follow references back to where an idea started (or citing papers forward to where it led), then replay or share the path.
  const QUEST = {
    origin: { kind: 'refs', title: 'Find where this idea started', step: 'Step back to this', dir: 'earlier', via: 'cites', far: 'back' },
    forward: { kind: 'cites', title: 'See where this idea led', step: 'Step forward to this', dir: 'later', via: 'is cited by', far: 'forward' },
  };
  const inQuest = () => !!(S.quest && S.search && S.search.kind === 'trail' && S.quest.steps.length && S.search.trail.seed.key === S.quest.steps[S.quest.steps.length - 1].key);
  function startQuest(w, goal) {
    if (!w || !w.openalexId) return;
    S.quest = { goal, steps: [C.questStep(w, 'start')], startedFrom: S.search && S.search.kind === 'search' ? S.search : (S.prevSearch || null) };
    toSearchView();
    runTrail(w, QUEST[goal].kind);
  }
  function questStepTo(key) {
    const w = S.search.pool.get(key); if (!w || !S.quest) return;
    S.quest.steps.push(C.questStep(w, QUEST[S.quest.goal].via));
    runTrail(w, QUEST[S.quest.goal].kind);
  }
  function questUndo() {
    const q = S.quest; if (!q) return;
    if (q.steps.length <= 1) { leaveQuest(); return; }
    q.steps.pop(); runTrail(q.steps[q.steps.length - 1], QUEST[q.goal].kind);
  }
  function leaveQuest() {
    const back = S.quest && S.quest.startedFrom; S.quest = null;
    searchToken++;
    if (back) { S.search = back; S.prevSearch = null; $('#q').value = back.q; clearSearchUI(); rerank(); renderAll(); }
    else goHome();
    window.scrollTo(0, 0);
  }
  function questSuggestion() {
    const s = S.search; if (!inQuest() || !s.ranked.length) return { close: null, leap: null };
    if (!s.suggest || s.suggest.n !== s.ranked.length) s.suggest = Object.assign({ n: s.ranked.length }, C.questSuggest(s.ranked, S.quest.steps, S.quest.goal));
    return s.suggest;
  }
  function questCardHTML(w) {
    const q = S.quest; const here = q.steps[q.steps.length - 1].year; const both = questSuggestion();
    const sg = both.close && both.close.key === w.key ? both.close : both.leap && both.leap.key === w.key ? both.leap : null;
    const gap = w.year && here ? (q.goal === 'origin' ? here - w.year : w.year - here) : null;
    const when = gap == null ? '' : gap === 0 ? 'Same year' : gap > 0 ? `${gap} year${gap === 1 ? '' : 's'} ${QUEST[q.goal].dir}` : `${-gap} year${gap === -1 ? '' : 's'} ${q.goal === 'origin' ? 'later' : 'earlier'}`;
    const isSg = !!sg;
    const label = !sg ? '' : sg.kind === 'leap' ? `Big leap ${QUEST[q.goal].far}` : both.leap ? 'Closest match' : 'Suggested next step';
    return `<div class="quest-act${isSg ? ' sg' + (sg.kind === 'leap' ? ' leap' : '') : ''}">${isSg ? `<p class="small sg-why"><strong>${label}.</strong> ${esc(sg.gap ? `${sg.gap} year${sg.gap === 1 ? '' : 's'} ${QUEST[q.goal].dir}` : 'Same year')}${w.cites ? `, cited ${fmt(w.cites)} times` : ''}${sg.shared.length ? `, and shares “${esc(sg.shared.slice(0, 3).join('”, “'))}” with your trail` : ''}.</p>` : ''}
      <div class="row">${w.openalexId ? `<button type="button" class="btn small ${isSg ? 'primary' : ''}" data-quest-step="${esc(w.key)}">${QUEST[q.goal].step}</button>` : ''}${when ? `<span class="tiny">${esc(when)}</span>` : ''}</div></div>`;
  }
  function pathHTML(steps, goal, { mini = false } = {}) {
    if (mini) return `<ol class="qcrumbs" aria-label="Your trail so far">${steps.map((x, i) => `<li${i === steps.length - 1 ? ' aria-current="step"' : ''}>${x.year || '?'}</li>`).join('')}</ol>`;
    return `<ol class="tpath">${steps.map((x, i) => {
      const next = steps[i + 1];
      const gap = next && x.year && next.year ? Math.abs(x.year - next.year) : 0;
      const link = safeUrl(x.doi ? `https://doi.org/${x.doi}` : x.openalexId);
      return `<li class="tstep${i === 0 ? ' first' : ''}${i === steps.length - 1 ? ' last' : ''}" style="--gap:${Math.min(140, 26 + gap * 4)}px">
        <span class="ty">${x.year || '?'}</span><span class="tnode" aria-hidden="true"></span>
        <div class="tbody"><p class="tlabel tiny">${i === 0 ? 'Start' : i === steps.length - 1 ? (goal === 'origin' ? 'Where it started' : 'Where it led') : `Step ${i}`}</p>
          <h4>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)}</h4>
          <p class="byline">${esc(x.authors.join(', '))}${x.more ? ' et al.' : ''}${x.venue ? `. <span class="venue">${esc(x.venue)}</span>` : ''}${x.cites ? `. Cited ${fmt(x.cites)} times` : ''}</p>
          ${next ? `<p class="tvia tiny">${goal === 'origin' ? 'cites' : 'is cited by'}${gap ? `, ${gap} year${gap === 1 ? '' : 's'} ${goal === 'origin' ? 'earlier' : 'later'}` : ''}</p>` : ''}</div></li>`;
    }).join('')}</ol>`;
  }
  function renderQuestHead() {
    const s = S.search; const q = S.quest; const Q = QUEST[q.goal];
    const here = q.steps[q.steps.length - 1]; const st = s.status.oa_trail;
    const none = st && st.ok && !s.ranked.length;
    const start = q.steps[0];
    const span = start.year && here.year ? Math.abs(start.year - here.year) : 0;
    $('#interp').innerHTML = `${st && st.ok === false ? `<div class="panel warn" role="alert"><strong>Could not follow this trail.</strong> ${esc(st.msg)}</div>` : ''}
      <div class="panel quest-head"><p class="small qkicker">Quest: ${esc(Q.title.toLowerCase())}</p>
        <h3>${q.steps.length === 1 ? `Start: ${here.year || 'year unknown'}` : `Step ${q.steps.length - 1}: you’re in ${here.year || 'an unknown year'}`}${span ? `, ${span} year${span === 1 ? '' : 's'} ${Q.far}` : ''}</h3>
        <p class="small qhere">“${esc(here.title.length > 110 ? here.title.slice(0, 108) + '…' : here.title)}”</p>
        ${pathHTML(q.steps, q.goal, { mini: true })}
        <p class="small">${none ? (q.goal === 'origin' ? 'OpenAlex lists no references for this paper, so this is as far back as the data goes.' : 'No papers in OpenAlex cite this one yet, so this is as far as the trail goes.')
          : q.goal === 'origin' ? 'Below are the papers it cites. Take a small step to the closest match, a big leap to an older landmark, or pick any paper that looks like the root of the idea.' : 'Below are papers that cite it. Take a small step to the closest match, a big leap to a later landmark, or pick any paper to follow the idea forward.'}</p>
        <div class="row qbtns">${q.steps.length > 1 ? `<button type="button" class="btn small primary" id="quest-finish">${q.goal === 'origin' ? 'This is where it started' : 'This is where it led'}</button>` : ''}
          <button type="button" class="btn small" id="quest-undo">${q.steps.length > 1 ? 'Undo last step' : 'Cancel'}</button>
          ${q.steps.length > 1 ? '<button type="button" class="btn link" id="quest-quit">Leave the quest</button>' : ''}</div>
        <p class="tiny" style="margin:6px 0 0">Each step uses about $0.0001 of the OpenAlex allowance.</p></div>`;
  }
  function finishQuest() {
    const q = S.quest; if (!q) return;
    const trail = { id: Date.now().toString(36), goal: q.goal, steps: q.steps, at: new Date().toISOString() };
    if (q.steps.length > 1) {
      const code = C.trailCode(trail.goal, trail.steps);
      S.trails = [trail, ...S.trails.filter(t => C.trailCode(t.goal, t.steps) !== code)].slice(0, 20); store.set('trails', S.trails);
    }
    showTrail(trail, { from: q.startedFrom, replay: q.steps.length > 1 });
  }
  function showTrail(trail, { from = null, replay = false, shared = false } = {}) {
    searchToken++;
    S.quest = null;
    S.search = { kind: 'quest', trail, shared, q: trail.steps[0].title, pool: new Map(), ranked: [], status: {}, analysis: C.analyzeQuery('', S.profile, {}) };
    S.prevSearch = from;
    toSearchView(); clearSearchUI(); renderQuestSummary(); navEnter(); window.scrollTo(0, 0);
    if (replay) replayTrail();
  }
  function renderQuestSummary() {
    const s = S.search; const t = s.trail; const st = C.trailStats(t.steps);
    const first = t.steps[0], last = t.steps[t.steps.length - 1];
    const head = st.hops === 0 ? 'A trail of one paper'
      : `${st.span ? `${st.span} year${st.span === 1 ? '' : 's'} ${t.goal === 'origin' ? 'back' : 'forward'}` : 'Same year'} in ${st.hops} step${st.hops === 1 ? '' : 's'}`;
    $('#interp').innerHTML = `<section class="panel trail-summary" aria-labelledby="ts-h">
        <p class="small qkicker">${s.shared ? 'A trail someone shared with you' : t.goal === 'origin' ? 'Where this idea started' : 'Where this idea led'}</p>
        <h3 id="ts-h">${esc(head)}</h3>
        ${st.hops ? `<p class="small">From “${esc(first.title.length > 70 ? first.title.slice(0, 68) + '…' : first.title)}” (${first.year || '?'}) to “${esc(last.title.length > 70 ? last.title.slice(0, 68) + '…' : last.title)}” (${last.year || '?'}).</p>` : ''}
        <p class="replay-year" aria-hidden="true" hidden></p>
        ${pathHTML(t.steps, t.goal)}
        <div class="row tbtns">${st.hops ? '<button type="button" class="btn small" id="trail-replay">Replay</button><button type="button" class="btn small primary" id="trail-share">Share this trail</button>' : ''}
          <button type="button" class="btn small" id="trail-continue">${s.shared ? 'Follow it further yourself' : 'Keep going from the last paper'}</button>
          ${t.goal === 'origin' ? '<button type="button" class="btn small" id="trail-forward">See where the first paper led</button>' : ''}
          ${S.prevSearch ? `<button type="button" class="btn link" id="trail-back">Back to “${esc(S.prevSearch.q.length > 30 ? S.prevSearch.q.slice(0, 28) + '…' : S.prevSearch.q)}”</button>` : ''}</div>
        ${s.shared ? '' : '<p class="tiny">Saved under Saved › Your trails, on this device.</p>'}</section>`;
    ['#map-holder', '#answer-holder', '#filterbar', '#results', '#more', '#compare-holder', '#clarify'].forEach(sel => { const el = $(sel); if (el) el.innerHTML = ''; });
  }
  let replayTimer = null;
  function replayTrail() {
    const ol = $('.trail-summary .tpath'); if (!ol) return;
    const items = [...ol.children]; const yearEl = $('.trail-summary .replay-year');
    clearTimeout(replayTimer);
    if (reduceMotion()) { items.forEach(li => li.classList.remove('pending')); yearEl.hidden = true; return; }
    items.forEach(li => li.classList.add('pending'));
    yearEl.hidden = false;
    let i = 0;
    const steps = S.search.trail.steps;
    const next = () => {
      if (!document.contains(ol)) return;
      if (i >= items.length) { yearEl.hidden = true; return; }
      items[i].classList.remove('pending'); items[i].classList.add('arrive');
      yearEl.textContent = steps[i].year || '';
      i++; replayTimer = setTimeout(next, 750);
    };
    next();
  }
  async function shareTrail(trail) {
    const code = C.trailCode(trail.goal, trail.steps);
    const url = `${location.origin}${location.pathname}#trail=${code}`;
    const st = C.trailStats(trail.steps); const first = trail.steps[0], last = trail.steps[trail.steps.length - 1];
    const text = trail.goal === 'origin'
      ? `I traced “${first.title}” (${first.year || '?'}) back ${st.span} years to “${last.title}” (${last.year || '?'}) in ${st.hops} steps.`
      : `I followed “${first.title}” (${first.year || '?'}) forward ${st.span} years to “${last.title}” (${last.year || '?'}) in ${st.hops} steps.`;
    if (navigator.share) { try { await navigator.share({ title: 'A LitOrbit trail', text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Trail link copied'); }
    catch (e) {
      const row = $('.trail-summary .tbtns') || $('.trail-list'); if (!row) return;
      let box = $('.share-link'); if (!box) { row.insertAdjacentHTML('afterend', '<p class="share-link small"><label>Copy this link to share the trail <input readonly></label></p>'); box = $('.share-link'); }
      const inp = box.querySelector('input'); inp.value = url; inp.focus(); inp.select();
    }
  }
  async function openSharedTrail(code) {
    const p = C.parseTrailCode(decodeURIComponent(code));
    if (!p) { toast('That trail link is not complete'); return; }
    const token = ++searchToken; clearSearchUI(); setLoading('Opening the shared trail…');
    const r = await getJSON(oaURL({ filter: `openalex:${p.ids.join('|')}`, per_page: Math.min(50, p.ids.length), select: OA_SELECT }));
    if (token !== searchToken) return;
    setLoading(null);
    if (!r.ok) { $('#interp').innerHTML = `<div class="panel warn" role="alert">Could not open the shared trail. ${esc(failText('OpenAlex', r))}</div>`; return; }
    addCost(r);
    const pool = new Map(); C.dedupeInto(pool, (r.data.results || []).map((w, k) => C.normOpenAlex(w, 'oa_trail', k + 1)));
    const byId = new Map([...pool.values()].map(w => [shortId(w.openalexId), w]));
    const steps = p.ids.map((id, i) => byId.get(id) ? C.questStep(byId.get(id), i ? (p.goal === 'origin' ? 'cites' : 'is cited by') : 'start') : null).filter(Boolean);
    if (!steps.length) { $('#interp').innerHTML = '<div class="panel warn" role="alert">None of the papers in this trail were found in OpenAlex.</div>'; return; }
    showTrail({ id: 'shared', goal: p.goal, steps, at: '' }, { shared: true, replay: steps.length > 1 });
  }
  function trailsHTML() {
    if (!S.trails.length) return '';
    return `<h3 class="list-h">Your trails</h3><ul class="trail-list">${S.trails.map(t => {
      const st = C.trailStats(t.steps); const first = t.steps[0], last = t.steps[t.steps.length - 1];
      return `<li><p class="small"><strong>${st.span} year${st.span === 1 ? '' : 's'} ${t.goal === 'origin' ? 'back' : 'forward'} in ${st.hops} step${st.hops === 1 ? '' : 's'}</strong></p>
        <p class="byline">${esc(first.title.length > 60 ? first.title.slice(0, 58) + '…' : first.title)} (${first.year || '?'}) to ${esc(last.title.length > 60 ? last.title.slice(0, 58) + '…' : last.title)} (${last.year || '?'})</p>
        <div class="row"><button type="button" class="btn small" data-trail-open="${esc(t.id)}">Replay</button><button type="button" class="btn small" data-trail-share="${esc(t.id)}">Share</button><button type="button" class="btn small quiet" data-trail-rm="${esc(t.id)}">Remove</button></div></li>`;
    }).join('')}</ul>`;
  }

  // ---------------------------------------------------------------- Lab: swipe to sort
  // Right keeps (saves) a paper, left skips it, up puts it on a read-later list. Every choice nudges future ranking a little.
  const DELTA = { save: 1, later: 0.5, skip: -0.25 };
  const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function openDeck(src) {
    let pool, keys, explain = null, onClose = null, title = 'Swipe to sort';
    if (src) ({ pool, keys, explain, onClose, title = title } = src);
    else { const s = S.search; if (!s) return; pool = s.pool; keys = visibleWorks().map(w => w.key); }
    const list = keys.filter(k => !S.saved.has(k) && !S.later.has(k));
    if (!list.length) { toast('Everything here is already sorted'); return; }
    S.deck = { list, i: 0, history: [], counts: { save: 0, later: 0, skip: 0 }, returnTo: document.activeElement, pool, explain, onClose, title };
    document.body.classList.add('deck-open');
    $('#deck').hidden = false;
    renderDeck(); navOverlay('deck');
  }
  function closeDeck(fromBack, then) {
    const d = S.deck; if (!d) return;
    if (!fromBack) navCloseOverlay(then);
    $('#deck').hidden = true; $('#deck').innerHTML = ''; document.body.classList.remove('deck-open');
    S.deck = null;
    if (d.onClose) d.onClose(); else { renderResults(); renderFilterbar(visibleWorks()); }
    if (d.returnTo && document.contains(d.returnTo)) d.returnTo.focus(); else { const b = $('#swipe-open'); if (b) b.focus(); }
  }
  function deckCardHTML(w, c, behind) {
    const ex = S.deck.explain ? S.deck.explain(w) : C.explain(w, c); const ti = w.typeInfo; const link = primaryLink(w);
    const names = (w.authors || []); const authors = names.slice(0, 3).join(', ') + (names.length > 3 ? ' et al.' : '');
    const reasons = ex.reasons.slice(0, 3).map(r => `<li class="${esc(r.kind)}">${esc(r.text)}</li>`).join('');
    const quote = ex.evidence ? `<blockquote>“${esc(ex.evidence.text)}${ex.evidence.truncated ? '…' : ''}”</blockquote>` : (w.abstract ? '' : '<p class="tiny">No abstract available.</p>');
    return `<article class="dcard${behind ? ' behind' : ''}" ${behind ? 'aria-hidden="true"' : `aria-labelledby="dcard-t"`} data-key="${esc(w.key)}">
      ${behind ? '' : '<span class="stamp s-save" aria-hidden="true">Keep</span><span class="stamp s-skip" aria-hidden="true">Skip</span><span class="stamp s-later" aria-hidden="true">Later</span>'}
      <div class="badges"><span class="badge ${esc(ti.conf)}">${esc(ti.label)}</span>${w.isOA ? '<span class="badge oa">Open access</span>' : ''}${w.cites ? `<span class="badge">Cited by ${fmt(w.cites)}</span>` : ''}</div>
      <h3 id="${behind ? '' : 'dcard-t'}">${esc(w.title)}</h3>
      <p class="byline">${esc(authors)}${authors ? '. ' : ''}${w.venue ? `<span class="venue">${esc(w.venue)}</span>` : ''}${w.year ? ` (${w.year})` : ''}</p>
      <ul class="why">${reasons}</ul>${quote}
      ${link && !behind ? `<a class="dopen" href="${esc(link)}" target="_blank" rel="noopener">Open the paper</a>` : ''}
    </article>`;
  }
  function renderDeck() {
    const d = S.deck; if (!d) return;
    let c = null;
    if (!d.explain) { const s = S.search; c = ctx(); c.topScore = s.ranked.length ? s.ranked[0].rank.score : 1; }
    const total = d.list.length; const done = d.i >= total;
    const cur = done ? null : d.pool.get(d.list[d.i]); const next = d.i + 1 < total ? d.pool.get(d.list[d.i + 1]) : null;
    const t = C.topTaste(S.taste, 5);
    $('#deck').innerHTML = `<div class="deck-top">
        <button type="button" class="icon-btn deck-close" id="deck-close" aria-label="Close and go back to the results"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
        <h2 id="deck-h">${esc(d.title)}</h2>
        <span class="deck-count" aria-live="polite">${done ? 'Done' : `${d.i + 1} of ${total}`}</span>
        <span class="deck-progress" aria-hidden="true"><i style="width:${(100 * Math.min(d.i, total) / total).toFixed(1)}%"></i></span>
      </div>
      ${done ? `<div class="deck-done" role="status">
          <p class="dd-big">All sorted</p>
          <p class="dd-counts"><span><b>${d.counts.save}</b> kept</span><span><b>${d.counts.later}</b> for later</span><span><b>${d.counts.skip}</b> skipped</span></p>
          ${t.liked.length ? `<p class="small">Future searches lean a little towards <em>${esc(t.liked.join(', '))}</em>.</p>` : ''}
          <div class="row"><button type="button" class="btn primary" id="deck-sky">See your sky</button><button type="button" class="btn" id="deck-close2">${d.onClose ? 'Done' : 'Back to results'}</button></div>
          ${d.history.length ? '<button type="button" class="btn link" id="deck-undo">Undo the last one</button>' : ''}
        </div>`
      : `<div class="deck-stage">${next ? deckCardHTML(next, c, true) : ''}${deckCardHTML(cur, c, false)}</div>
      <p class="deck-hint" id="deck-hint">Swipe right to keep, left to skip, up for later. Or use the buttons${matchMedia('(pointer: fine)').matches ? ' or the arrow keys' : ''}.</p>
      <div class="deck-actions" role="group" aria-label="Sort this paper">
        <button type="button" class="dbtn skip" data-deck="skip" aria-describedby="deck-hint"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg><span>Skip</span></button>
        <button type="button" class="dbtn undo" data-deck="undo" ${d.history.length ? '' : 'disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg><span>Undo</span></button>
        <button type="button" class="dbtn later" data-deck="later"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg><span>Later</span></button>
        <button type="button" class="dbtn save" data-deck="save"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h10a1 1 0 0 1 1 1v16l-6-4-6 4v-16a1 1 0 0 1 1-1z"/></svg><span>Keep</span></button>
      </div>`}`;
    if (!done) bindCard($('#deck .dcard:not(.behind)'));
    const f = done ? $('#deck-sky') : $('#deck [data-deck="save"]'); if (f) f.focus({ preventScroll: true });
  }
  function bindCard(card) {
    if (!card) return;
    let st = null;
    const stamps = { save: card.querySelector('.s-save'), skip: card.querySelector('.s-skip'), later: card.querySelector('.s-later') };
    const setStamps = (dx, dy) => {
      const up = -dy > Math.abs(dx) ? Math.min(1, -dy / 90) : 0;
      stamps.save.style.opacity = up ? 0 : Math.max(0, Math.min(1, dx / 100));
      stamps.skip.style.opacity = up ? 0 : Math.max(0, Math.min(1, -dx / 100));
      stamps.later.style.opacity = up;
    };
    card.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target.closest('a')) return;
      st = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, moved: false };
    });
    card.addEventListener('pointermove', e => {
      if (!st || e.pointerId !== st.id) return;
      const dx = e.clientX - st.x, dy = e.clientY - st.y;
      if (!st.moved && Math.hypot(dx, dy) < 6) return;
      if (!st.moved) { st.moved = true; card.setPointerCapture(e.pointerId); card.classList.add('dragging'); }
      card.style.transform = `translate(${dx}px, ${dy}px) rotate(${reduceMotion() ? 0 : dx * 0.05}deg)`;
      setStamps(dx, dy);
    });
    const end = e => {
      if (!st || e.pointerId !== st.id) return;
      const dx = e.clientX - st.x, dy = e.clientY - st.y, dt = Math.max(1, performance.now() - st.t);
      const moved = st.moved; st = null; card.classList.remove('dragging');
      if (!moved) return;
      const vx = dx / dt, vy = dy / dt;
      let act = null;
      if (-dy > Math.abs(dx) && (-dy > 90 || vy < -0.6)) act = 'later';
      else if (dx > 100 || vx > 0.6) act = 'save';
      else if (dx < -100 || vx < -0.6) act = 'skip';
      if (act) fly(act, card, dx, dy);
      else { card.style.transition = 'transform .22s ease'; card.style.transform = ''; setStamps(0, 0); setTimeout(() => { card.style.transition = ''; }, 240); }
    };
    card.addEventListener('pointerup', end); card.addEventListener('pointercancel', end);
  }
  let flying = false;
  function fly(act, card, dx = 0, dy = 0) {
    if (flying || !S.deck || S.deck.i >= S.deck.list.length) return;
    card = card || $('#deck .dcard:not(.behind)'); if (!card) return;
    flying = true;
    const st = card.querySelector('.s-' + act); if (st) st.style.opacity = 1;
    const W = window.innerWidth, H = window.innerHeight;
    const to = act === 'save' ? `translate(${W * 1.1}px, ${dy}px) rotate(18deg)` : act === 'skip' ? `translate(${-W * 1.1}px, ${dy}px) rotate(-18deg)` : `translate(${dx}px, ${-H}px)`;
    const ms = reduceMotion() ? 0 : 260;
    card.style.transition = `transform ${ms}ms ease-in, opacity ${ms}ms ease-in`;
    card.style.transform = reduceMotion() ? '' : to; if (reduceMotion()) card.style.opacity = '0';
    setTimeout(() => { flying = false; commit(act); }, ms + 10);
  }
  function commit(act) {
    const d = S.deck; const key = d.list[d.i]; const w = d.pool.get(key); if (!w) return;
    const before = S.taste;
    if (act === 'save' && !S.saved.has(key)) { const copy = C.slim(w); C.prepWork(copy); S.saved.set(key, copy); persistSaved(); updateSavedCount(); }
    if (act === 'later' && !S.later.has(key)) { const copy = C.slim(w); C.prepWork(copy); S.later.set(key, copy); persistLater(); }
    S.taste = C.learnTaste(S.taste, w, DELTA[act]); store.set('taste', S.taste);
    d.history.push({ key, act, taste: before }); d.counts[act]++; d.i++;
    if (navigator.vibrate) { try { navigator.vibrate(act === 'save' ? 12 : 6); } catch (e) { /* ignore */ } }
    renderDeck();
  }
  function undoDeck() {
    const d = S.deck; if (!d || !d.history.length) return;
    const h = d.history.pop();
    if (h.act === 'save') { S.saved.delete(h.key); persistSaved(); updateSavedCount(); }
    if (h.act === 'later') { S.later.delete(h.key); persistLater(); }
    S.taste = h.taste; store.set('taste', S.taste);
    d.counts[h.act]--; d.i--;
    renderDeck();
  }
  document.addEventListener('keydown', e => {
    if (!S.deck) return;
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); closeDeck(); return; }
    if (k === 'Tab') { // keep focus inside the deck
      const f = [...$('#deck').querySelectorAll('button:not([disabled]), a[href]')]; if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && (i <= 0)) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
      return;
    }
    if (S.deck.i >= S.deck.list.length) return;
    if (k === 'ArrowRight') { e.preventDefault(); fly('save'); } else if (k === 'ArrowLeft') { e.preventDefault(); fly('skip'); }
    else if (k === 'ArrowUp') { e.preventDefault(); fly('later'); } else if (k === 'z' || k === 'Backspace') { e.preventDefault(); undoDeck(); }
  }, true);

  // ---------------------------------------------------------------- Lab: your night sky
  // Saved papers are bright stars, read-later papers faint ones; each field is a constellation.
  function skyItems() {
    const items = [...S.saved.values()].map(w => ({ key: w.key, field: w.topic && w.topic.field, cites: w.cites, date: w.savedAt || w.date || String(w.year || ''), faint: false }));
    S.later.forEach(w => { if (!S.saved.has(w.key)) items.push({ key: w.key, field: w.topic && w.topic.field, cites: w.cites, date: w.savedAt || '', faint: true }); });
    return items;
  }
  function skyHTML() {
    const items = skyItems();
    const narrow = window.innerWidth < 600;
    const W = narrow ? 360 : 720, H = narrow ? 440 : 400;
    const bg = C.skyBackground(W, H, narrow ? 60 : 110).map(b => `<circle cx="${b.x}" cy="${b.y}" r="${b.r}" fill="#eef2ff" opacity="${b.o}"/>`).join('');
    if (!items.length) {
      return `<section class="sky-panel" aria-labelledby="sky-h"><h3 id="sky-h">Your sky</h3>
        <svg class="sky-svg" viewBox="0 0 ${W} ${Math.round(H * 0.55)}" role="img" aria-label="An empty night sky"><rect width="${W}" height="${H}" fill="#0c1430"/>${bg}</svg>
        <p class="small sky-empty">Every paper you keep becomes a star here, and each field becomes a constellation. Search for something and tap <strong>Swipe to sort</strong> to start your sky.</p></section>`;
    }
    const L = C.skyLayout(items, { W, H });
    const byKey = k => S.saved.get(k) || S.later.get(k);
    const now = Date.now();
    const sel = S.ui.skySel;
    const short = t => (t.length > (narrow ? 24 : 34) ? t.slice(0, (narrow ? 23 : 33)).replace(/\s+\S*$/, '') + '…' : t);
    const stars = L.stars.map((st, i) => {
      const w = byKey(st.key); if (!w) return '';
      const fresh = w.savedAt && now - Date.parse(w.savedAt) < 48 * 3600 * 1000;
      const label = `${w.title}${w.year ? ` (${w.year})` : ''}. ${st.field}${st.faint ? '. Read later' : ''}`;
      return `<g class="star${st.faint ? ' faint' : ''}${fresh ? ' fresh' : ''}${sel === st.key ? ' sel' : ''}${i % 3 === 0 ? ' tw' : ''}" data-star="${esc(st.key)}" tabindex="0" role="button" aria-label="${esc(label)}" style="--d:${((C.hash32(st.key) % 4000) / 1000).toFixed(2)}s">
        <circle class="hit" cx="${st.x}" cy="${st.y}" r="${Math.max(11, st.r + 7)}" fill="transparent"/>
        ${st.faint ? '' : `<circle class="glow" cx="${st.x}" cy="${st.y}" r="${(st.r * 3).toFixed(1)}" fill="url(#starglow)"/>`}
        ${fresh ? `<circle class="pulse" cx="${st.x}" cy="${st.y}" r="${(st.r + 5).toFixed(1)}" fill="none" stroke="#f0ac4b" stroke-width="1.2"/>` : ''}
        <circle class="core" cx="${st.x}" cy="${st.y}" r="${st.r}" fill="${st.faint ? 'none' : '#f4f6ff'}" stroke="${st.faint ? '#c9d2ff' : 'none'}" stroke-width="${st.faint ? 1 : 0}" opacity="${st.faint ? 0.75 : 1}"/>
      </g>`;
    }).join('');
    const lines = L.lines.map(l => `<line x1="${l[0]}" y1="${l[1]}" x2="${l[2]}" y2="${l[3]}" stroke="#c9d2ff" stroke-opacity=".32" stroke-width="1"/>`).join('');
    const labels = L.labels.map(l => `<text x="${l.x}" y="${l.y}" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="${narrow ? 11 : 12}" fill="#c9d2ff" opacity=".9">${esc(short(l.field))} <tspan fill="#8f9bc8">${l.count}${l.later ? ` (+${l.later} later)` : ''}</tspan></text>`).join('');
    const saved = [...S.saved.values()];
    const brightest = saved.slice().sort((a, b) => (b.cites || 0) - (a.cites || 0))[0];
    const newest = saved.slice().sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')))[0];
    const nConst = new Set(L.stars.filter(x => !x.faint).map(x => x.field)).size;
    const w0 = sel && byKey(sel);
    return `<section class="sky-panel" aria-labelledby="sky-h"><h3 id="sky-h">Your sky</h3>
      <p class="small sky-stats">${fmt(saved.length)} paper${saved.length === 1 ? '' : 's'} in ${nConst} constellation${nConst === 1 ? '' : 's'}${(() => { const n = [...S.later.keys()].filter(k => !S.saved.has(k)).length; return n ? `, plus ${fmt(n)} faint star${n === 1 ? '' : 's'} to read later` : ''; })()}.${brightest && brightest.cites ? ` Brightest: “${esc(short(brightest.title))}”, cited ${fmt(brightest.cites)} times.` : ''}</p>
      <svg class="sky-svg" id="sky-svg" viewBox="0 0 ${W} ${H}" role="group" aria-label="Your saved papers as stars, grouped into constellations by field. The same papers are listed below.">
        <defs><radialGradient id="starglow"><stop offset="0" stop-color="#eef2ff" stop-opacity=".55"/><stop offset="1" stop-color="#eef2ff" stop-opacity="0"/></radialGradient>
          <radialGradient id="skybg" cx="50%" cy="35%" r="80%"><stop offset="0" stop-color="#1c2b5e"/><stop offset=".6" stop-color="#0f1838"/><stop offset="1" stop-color="#0a1129"/></radialGradient></defs>
        <rect width="${W}" height="${H}" fill="url(#skybg)"/><g aria-hidden="true">${bg}</g><g aria-hidden="true">${lines}</g><g aria-hidden="true">${labels}</g>${stars}
      </svg>
      <div id="sky-detail">${w0 ? skyDetailHTML(w0) : `<p class="tiny">Tap a star to see its paper.${newest ? ` Newest star: “${esc(short(newest.title))}”.` : ''}</p>`}</div>
      <div class="row"><button type="button" class="btn small" id="sky-png">Save the sky as an image</button></div></section>`;
  }
  function skyDetailHTML(w) {
    const later = S.later.has(w.key) && !S.saved.has(w.key); const link = primaryLink(w);
    return `<div class="sky-card"><p class="tiny">${later ? 'Read later' : 'Saved'}${w.topic && w.topic.field ? `, ${esc(w.topic.field)}` : ''}</p>
      <h4>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(w.title)}</a>` : esc(w.title)}</h4>
      <p class="byline">${esc((w.authors || []).slice(0, 3).join(', '))}${(w.authors || []).length > 3 ? ' et al.' : ''}${w.venue ? `. <span class="venue">${esc(w.venue)}</span>` : ''}${w.year ? ` (${w.year})` : ''}${w.cites ? `, cited ${fmt(w.cites)} times` : ''}</p>
      <div class="row">${later ? `<button type="button" class="btn small primary" data-later-save="${esc(w.key)}">Keep it</button><button type="button" class="btn small quiet" data-later-rm="${esc(w.key)}">Remove</button>` : `<button type="button" class="btn small quiet" data-unsave="${esc(w.key)}">Remove</button>`}
        ${w.openalexId ? `<button type="button" class="btn small" data-sky-similar="${esc(w.key)}">Find similar papers</button>` : ''}</div></div>`;
  }
  async function skyImage() {
    const svg = $('#sky-svg'); if (!svg) return;
    const vb = svg.viewBox.baseVal; const scale = 2; const foot = 46;
    const clone = svg.cloneNode(true); clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); clone.setAttribute('width', vb.width); clone.setAttribute('height', vb.height);
    clone.querySelectorAll('.hit').forEach(n => n.remove());
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
    try { await img.decode(); } catch (e) { toast('Could not draw the image here'); return; }
    const cv = document.createElement('canvas'); cv.width = vb.width * scale; cv.height = (vb.height + foot) * scale;
    const g = cv.getContext('2d'); g.scale(scale, scale);
    g.fillStyle = '#0a1129'; g.fillRect(0, 0, vb.width, vb.height + foot); g.drawImage(img, 0, 0, vb.width, vb.height);
    g.fillStyle = '#eef2ff'; g.font = '600 15px Georgia, serif'; g.fillText(`My LitOrbit sky: ${S.saved.size} paper${S.saved.size === 1 ? '' : 's'}`, 16, vb.height + 28);
    g.fillStyle = '#8f9bc8'; g.font = '12px system-ui, sans-serif'; g.textAlign = 'right'; g.fillText('branadeb.github.io/Paperscope', vb.width - 16, vb.height + 28);
    cv.toBlob(b => { if (!b) { toast('Could not make the image'); return; } const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'my-litorbit-sky.png'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast('Sky saved as an image'); }, 'image/png');
  }
  function laterHTML() {
    const list = [...S.later.values()].filter(w => !S.saved.has(w.key)).sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')));
    if (!list.length) return '';
    return `<h3 class="later-h">Read later <span class="tiny">${list.length}</span></h3><ul class="saved-list later">${list.map(w => `<li><div class="badges"><span class="badge ${esc(w.typeInfo.conf)}">${esc(w.typeInfo.label)}</span>${w.isOA ? '<span class="badge oa">Open access</span>' : ''}</div>
      <h3><a href="${esc(primaryLink(w))}" target="_blank" rel="noopener">${esc(w.title)}</a></h3>
      <p class="byline">${esc(w.authors.slice(0, 3).join(', '))}${w.authors.length > 3 ? ' et al.' : ''}${w.venue ? `. <span class="venue">${esc(w.venue)}</span>` : ''}${w.year ? ` (${w.year})` : ''}</p>
      <div class="actions"><button type="button" class="btn small primary" data-later-save="${esc(w.key)}">Keep it</button><button type="button" class="btn small quiet" data-later-rm="${esc(w.key)}">Remove</button></div></li>`).join('')}</ul>`;
  }
  // ---------------------------------------------------------------- grading and the benchmark (Lab)
  // Grade the top papers of a search 0–3. To grade fairly, the list mixes the top 12 of the new ranking, the previous
  // ranking and the databases' own order, in a fixed shuffled order, so neither version decides what gets graded.
  const GRADES = [[0, 'No'], [1, 'Slightly'], [2, 'Yes'], [3, 'Exactly']];
  const GRADE_HELP = 'No: not relevant. Slightly: touches the topic. Yes: relevant. Exactly: what you were looking for.';
  const grading = () => !!(S.ui.grading && S.search && S.search.kind === 'search');
  function benchId(s) { return JSON.stringify([String(s.q).toLowerCase(), s.choices || {}, s.sense ? s.sense.id : null, !!s.allFields]); }
  const benchEntry = s => S.bench.find(e => e.id === benchId(s));
  const rrfOf = w => Object.entries(w.ranks || {}).reduce((a, [ch, r]) => a + (ch === 'oa_rel' ? 0.6 : 1) / (20 + r), 0);
  function rankAs(works, scoring, extra = {}) {
    return C.rankWorks(works.map(w => Object.assign({}, w)), Object.assign({}, ctx(), { scoring }, extra));
  }
  let gradingCache = null;
  function gradingList() {
    const s = S.search; const base = visibleWorks();
    const sig = `${searchToken}|${base.length}|${S.mode}|${S.settings.scoring}`;
    if (gradingCache && gradingCache.sig === sig) return gradingCache.list.map(k => s.pool.get(k)).filter(Boolean);
    const keys = new Set([...rankAs(base, 'v2').slice(0, 12), ...rankAs(base, 'v1').slice(0, 12), ...base.slice().sort((a, b) => rrfOf(b) - rrfOf(a)).slice(0, 12)].map(w => w.key));
    const list = base.filter(w => keys.has(w.key)).sort((a, b) => C.hash32(a.key + '|' + s.q) - C.hash32(b.key + '|' + s.q)).map(w => w.key);
    gradingCache = { sig, list };
    return list.map(k => s.pool.get(k)).filter(Boolean);
  }
  function gradeHTML(w) {
    const e = benchEntry(S.search); const g = e && e.grades[w.key];
    return `<div class="grade" role="group" aria-label="How relevant is this paper to your search?"><span class="tiny grade-q" aria-hidden="true">How relevant is it to your search?</span>${GRADES.map(([v, label]) => `<button type="button" data-grade="${v}" data-key="${esc(w.key)}" aria-pressed="${g === v}">${label}</button>`).join('')}</div>`;
  }
  function gradeNoteHTML(list) {
    const e = benchEntry(S.search); const n = e ? list.filter(w => e.grades[w.key] != null).length : 0;
    return `<div class="panel grade-note" role="status"><p class="small"><strong>Grading: ${n} of ${list.length} done.</strong> These are the top papers from the new ranking, the previous one and the databases’ own order, mixed so the order doesn’t sway you. ${GRADE_HELP}</p>
      <p class="tiny">Grades stay on this device. See how each ranking does under <a href="#profile">Profile › Graded searches</a>.</p></div>`;
  }
  function benchSlim(w) {
    const o = Object.assign(C.slim(w), { ranks: w.ranks, keywords: w.keywords, pct: w.pct, abstract: String(w.abstract || '').slice(0, 900) });
    delete o.savedAt; return o;
  }
  function persistBench() {
    if (!store.set('bench', S.bench)) { toast('Storage is full: export your grades, then delete some graded searches'); return false; }
    return true;
  }
  function gradeWork(key, g) {
    const s = S.search; if (!s || s.kind !== 'search') return;
    let e = benchEntry(s);
    if (!e) { e = { id: benchId(s), q: s.q, choices: s.choices || {}, sense: s.sense || null, allFields: !!s.allFields, mode: S.mode, at: new Date().toISOString(), pool: [], grades: {} }; S.bench.push(e); }
    // Keep the candidates (the current top 60 and every graded paper), so later ranking versions are compared on the same papers.
    const map = new Map(e.pool.map(w => [w.key, w]));
    s.ranked.slice(0, 60).concat(gradingList()).forEach(w => { if (!map.has(w.key)) map.set(w.key, benchSlim(w)); });
    if (e.grades[key] === g) delete e.grades[key]; else e.grades[key] = g;
    e.pool = [...map.values()]; e.mode = S.mode; e.at = new Date().toISOString();
    persistBench();
  }
  function benchRank(e, how, extra = {}) {
    const works = e.pool.map(w => { const c = Object.assign({}, w, { ranks: Object.assign({}, w.ranks) }); delete c._prep; C.prepWork(c); return c; });
    if (how === 'source') return works.sort((a, b) => rrfOf(b) - rrfOf(a)).map(w => w.key);
    if (extra.rr) { const pos = new Map(extra.rr.map((k, i) => [k, i + 1])); works.forEach(w => { if (pos.has(w.key)) w.ranks.oa_kw = pos.get(w.key); else delete w.ranks.oa_kw; }); }
    const analysis = C.analyzeQuery(e.q, S.profile, e.choices || {});
    return C.rankWorks(works, { analysis, profile: S.profile, mode: e.mode || 'all', nowYear: new Date().getFullYear(), scoring: how, sem: extra.sem || null }).map(w => w.key);
  }
  // Extra measurements, made on request: the on-device model (needs it downloaded) and OpenAlex's reranker (costs a request per search).
  const benchExtra = { model: new Map(), modelName: '' };
  function benchResults() {
    const rows = S.bench.filter(e => Object.keys(e.grades).length).map(e => {
      const m = { source: C.benchMetrics(benchRank(e, 'source'), e.grades), v1: C.benchMetrics(benchRank(e, 'v1'), e.grades), v2: C.benchMetrics(benchRank(e, 'v2'), e.grades) };
      const sem = benchExtra.model.get(e.id); if (sem) m.model = C.benchMetrics(benchRank(e, 'v2', { sem }), e.grades);
      if (e.rr && e.rr.order) { m.rrAlone = C.benchMetrics(e.rr.order, e.grades); m.rr = C.benchMetrics(benchRank(e, 'v2', { rr: e.rr.order }), e.grades); }
      if (e.ai && e.ai.order) m.ai = C.benchMetrics(e.ai.order, e.grades);
      return { e, n: Object.keys(e.grades).length, m };
    });
    const mean = k => { const l = rows.filter(r => r.m[k]).map(r => r.m[k]); return l.length ? Object.assign(C.meanMetrics(l), { n: l.length }) : null; };
    return { rows, mean: rows.length ? { source: mean('source'), v1: mean('v1'), v2: mean('v2'), model: mean('model'), rr: mean('rr'), rrAlone: mean('rrAlone'), ai: mean('ai') } : null };
  }
  async function benchMeasureModel() {
    if (S.ai.status !== 'ready') { toast('Turn on the on-device model first (below)'); return; }
    const list = S.bench.filter(e => Object.keys(e.grades).length); let done = 0;
    for (const e of list) {
      const qtext = C.analyzeQuery(e.q, S.profile, e.choices || {}).semanticQuery;
      const qv = (await embedTexts([model().qPrefix + qtext]))[0];
      const ptext = hasProfile() ? C.profileText(S.profile) : ''; const pv = ptext ? (await embedTexts([ptext]))[0] : null;
      const todo = e.pool.filter(w => !S.ai.cache.has(w.key));
      for (let i = 0; i < todo.length; i += 8) {
        const batch = todo.slice(i, i + 8);
        const vecs = await embedTexts(batch.map(w => `${w.title}. ${C.splitSentences(w.abstract).slice(0, 2).join(' ')}`.slice(0, 700)));
        batch.forEach((w, k) => S.ai.cache.set(w.key, vecs[k])); await sleep(0);
      }
      const sem = new Map(); e.pool.forEach(w => { const v = S.ai.cache.get(w.key); if (v) sem.set(w.key, { q: dot(qv, v), p: pv ? dot(pv, v) : null }); });
      benchExtra.model.set(e.id, sem); done++;
      const b = $('#bench-progress'); if (b) b.textContent = `Measuring the on-device model: ${done} of ${list.length} searches…`;
    }
    benchExtra.modelName = model().name; renderBench();
  }
  async function benchMeasureRerank() {
    const list = S.bench.filter(e => Object.keys(e.grades).length && !(e.rr && e.rr.order)); let done = 0, failed = 0;
    for (const e of list) {
      const a = C.analyzeQuery(e.q, S.profile, e.choices || {});
      const r = await getJSON(oaURL({ search: a.keywordQuery, filter: e.sense ? `primary_topic.domain.id:${e.sense.id}` : '', per_page: 100, rerank: 'true', select: 'id,doi,display_name,publication_year' }));
      if (!r.ok) { failed++; continue; }
      const byDoi = new Map(e.pool.filter(w => w.doi).map(w => [w.doi, w.key])); const byTitle = new Map(e.pool.map(w => [C.normTitle(w.title), w.key]));
      e.rr = { at: new Date().toISOString(), order: (r.data.results || []).map(x => { const w = C.normOpenAlex(x, 'oa_kw', 1); return byDoi.get(w.doi) || byTitle.get(C.normTitle(w.title)) || C.workKey(w); }) };
      done++; const b = $('#bench-progress'); if (b) b.textContent = `Asking OpenAlex’s reranker: ${done} of ${list.length} searches…`;
    }
    persistBench(); renderBench();
    if (failed) toast(`OpenAlex refused ${failed} request${failed === 1 ? '' : 's'}; try again later`);
  }
  const pct = x => `${Math.round(100 * x)}%`;
  function benchHTML() {
    const { rows, mean } = benchResults();
    const intro = `<p class="small">Grade the results of searches you know well, and LitOrbit measures which ranking puts the papers you rate highly near the top. Run a search and tap <strong>Grade results</strong>. About 20 searches with 15–30 grades each is enough to compare the rankings. ${GRADE_HELP}</p>`;
    const tools = `<div class="row"><button type="button" class="btn small" id="bench-export" ${S.bench.length ? '' : 'disabled'}>Export grades</button><label class="btn small" for="bench-import">Import grades</label><input id="bench-import" type="file" accept=".json,application/json" class="sr-only"></div>`;
    if (!rows.length) return `<section class="panel bench" aria-labelledby="bench-h"><h3 id="bench-h">Graded searches</h3>${intro}<p class="small muted">No graded searches yet.</p>${tools}</section>`;
    const cell = (m, k) => `${k === 'p5' ? pct(m[k]) : m[k].toFixed(2)}`;
    const better = (a, b) => (b - a > 0.005 ? ' class="up"' : a - b > 0.005 ? ' class="down"' : '');
    return `<section class="panel bench" aria-labelledby="bench-h"><h3 id="bench-h">Graded searches</h3>${intro}
      <p class="small"><strong>Across ${rows.length} search${rows.length === 1 ? '' : 'es'}:</strong> quality of the top 10 (nDCG, 0–1): databases’ order ${mean.source.ndcg10.toFixed(2)}, previous ranking ${mean.v1.ndcg10.toFixed(2)}, new ranking <strong>${mean.v2.ndcg10.toFixed(2)}</strong>. Relevant papers in the top 5: ${pct(mean.source.p5)}, ${pct(mean.v1.p5)}, <strong>${pct(mean.v2.p5)}</strong>.</p>
      <ul class="bench-list">${rows.map(({ e, n, m }, i) => `<li><p class="bq">${esc(e.q)} <span class="tiny">${n} graded</span></p>
        <p class="small">Top 10 quality: previous ${cell(m.v1, 'ndcg10')} → new <span${better(m.v1.ndcg10, m.v2.ndcg10)}>${cell(m.v2, 'ndcg10')}</span>. Relevant in top 5: ${cell(m.v1, 'p5')} → <span${better(m.v1.p5, m.v2.p5)}>${cell(m.v2, 'p5')}</span>.</p>
        <div class="row bench-act"><button type="button" class="btn link" data-bench-open="${i}">Open and grade more</button><button type="button" class="btn link" data-bench-del="${i}" aria-label="Delete grades for ${esc(e.q)}">Delete</button></div></li>`).join('')}</ul>
      <h4>Models</h4>
      ${mean.model ? `<p class="small">New ranking with the on-device model (${esc(benchExtra.modelName)}): top 10 <strong>${mean.model.ndcg10.toFixed(2)}</strong> (without it ${mean.v2.ndcg10.toFixed(2)}), relevant in top 5 ${pct(mean.model.p5)}. Graded share of its top 10: ${pct(mean.model.judged10)}.</p>` : ''}
      ${mean.rr ? `<p class="small">OpenAlex’s reranker on its own: top 10 ${mean.rrAlone.ndcg10.toFixed(2)}; new ranking using the reranked order: <strong>${mean.rr.ndcg10.toFixed(2)}</strong> (without it ${mean.v2.ndcg10.toFixed(2)}), over ${mean.rr.n} search${mean.rr.n === 1 ? '' : 'es'}. Graded share of the reranker’s top 10: ${pct(mean.rrAlone.judged10)}; papers it ranks that you have not graded count as not relevant, so grade more of them before trusting this.</p>` : ''}
      ${mean.ai ? `<p class="small">AI check (your own key), over ${mean.ai.n} search${mean.ai.n === 1 ? '' : 'es'} where you ran it: top 10 <strong>${mean.ai.ndcg10.toFixed(2)}</strong> (new ranking on the same searches: ${C.meanMetrics(rows.filter(r => r.m.ai).map(r => r.m.v2)).ndcg10.toFixed(2)}), relevant in top 5 ${pct(mean.ai.p5)}. Run “Check the top 30 with AI” on a graded search to add it.</p>` : ''}
      <div class="row"><button type="button" class="btn small" id="bench-model">${mean.model ? 'Measure the on-device model again' : 'Measure the on-device model'}</button><button type="button" class="btn small" id="bench-rerank">${mean.rr ? 'Ask the reranker for new searches' : 'Measure OpenAlex’s reranker'}</button></div>
      <p class="tiny" id="bench-progress" role="status">${S.ai.status === 'ready' ? 'The model runs on this device; nothing is sent.' : 'The on-device model must be turned on first (below).'} The reranker costs about $0.002 of your OpenAlex allowance per graded search, once.</p>
      <p class="tiny">nDCG compares each ranking’s top 10 with the best possible order of your grades; ungraded papers count as not relevant. Graded share of each top 10: previous ${pct(mean.v1.judged10)}, new ${pct(mean.v2.judged10)}. Grades are kept on this device.</p>${tools}</section>`;
  }
  function renderBench() { const b = $('#bench-box'); if (b) b.innerHTML = benchHTML(); }
  function exportBench() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ app: 'LitOrbit Lab', kind: 'graded-searches', version: 1, exported: new Date().toISOString(), searches: S.bench }, null, 1)], { type: 'application/json' }));
    a.download = 'litorbit-graded-searches.json'; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  async function importBench(file) {
    try {
      const data = JSON.parse(await file.text()); const list = Array.isArray(data) ? data : data.searches;
      if (!Array.isArray(list)) throw new Error('not a grades file');
      let added = 0;
      list.forEach(x => {
        if (!x || !x.q || !x.grades || !Array.isArray(x.pool)) return;
        const id = x.id || benchId(x); const e = S.bench.find(y => y.id === id);
        if (!e) { S.bench.push(Object.assign({}, x, { id })); added++; return; }
        const map = new Map(e.pool.map(w => [w.key, w])); x.pool.forEach(w => { if (w && w.key && !map.has(w.key)) map.set(w.key, w); });
        e.pool = [...map.values()]; Object.assign(e.grades, x.grades); added++;
      });
      persistBench(); renderBench(); toast(`Imported grades for ${added} search${added === 1 ? '' : 'es'}`);
    } catch (err) { toast('That file is not a LitOrbit grades file'); }
  }

  function tasteHTML() {
    const t = C.topTaste(S.taste, 10);
    if (!t.liked.length && !t.disliked.length) return '';
    return `<section class="panel taste" aria-labelledby="taste-h"><h3 id="taste-h">Learned from your swipes</h3>
      <p class="small">Searches lean a little towards papers with these words. This stays on this device.</p>
      ${t.liked.length ? `<p class="chips-line">${t.liked.map(x => `<span class="chip up">${esc(x)}</span>`).join('')}</p>` : ''}
      ${t.disliked.length ? `<p class="small" style="margin-bottom:2px">and a little away from:</p><p class="chips-line">${t.disliked.map(x => `<span class="chip down">${esc(x)}</span>`).join('')}</p>` : ''}
      <button type="button" class="btn small quiet" id="taste-reset">Forget what my swipes taught</button></section>`;
  }

  // ---------------------------------------------------------------- Lab: one-way copy from the main app (it is only read, never changed)
  function labImport() {
    const main = k => { try { const v = localStorage.getItem('paperscope.' + k); return v == null ? null : JSON.parse(v); } catch (e) { return null; } };
    const saved = main('saved') || []; const profile = main('profile'); const settings = main('settings') || {};
    let n = 0;
    saved.forEach(w => { if (w && w.key && !S.saved.has(w.key)) { C.prepWork(w); S.saved.set(w.key, w); n++; } });
    persistSaved(); updateSavedCount();
    const bits = [`${n} saved paper${n === 1 ? '' : 's'}`];
    if (profile && !hasProfile()) { S.profile = profile; S.settings.rememberProfile = true; persistProfile(); bits.push('your profile'); renderModes(); }
    if (settings.apiKey && !S.settings.apiKey) { S.settings.apiKey = settings.apiKey; bits.push('your OpenAlex key'); }
    saveSettings();
    toast(`Brought over ${bits.join(', ')}`);
    if (!saved.length && !profile) toast('Nothing to bring over: the main app has no saved papers or remembered profile in this browser.');
  }

  // ---------------------------------------------------------------- install as an app (progressive web app)
  let installEvent = null;
  const isStandalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  function platform() {
    const ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
    if (/Android/.test(ua)) return 'android';
    if (/Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua)) return 'mac-safari';
    return 'desktop';
  }
  const INSTALL_STEPS = {
    ios: 'Tap the Share button, then “Add to Home Screen”.',
    android: 'In Chrome, open the ⋮ menu and choose “Install app” or “Add to Home screen”.',
    'mac-safari': 'In Safari, choose File › Add to Dock.',
    desktop: 'In Chrome or Edge, click the install icon at the right of the address bar, or choose “Install LitOrbit” in the browser menu.',
  };
  function renderInstall() {
    const panel = $('#install-panel'); const hint = $('#install-hint'); if (!panel || !hint) return;
    if (isStandalone()) {
      panel.innerHTML = '<p class="small">You are using LitOrbit as an installed app. It opens offline; searching needs a connection. Updates arrive by themselves.</p>';
      hint.innerHTML = ''; return;
    }
    const p = platform();
    panel.innerHTML = `<p class="small">Put LitOrbit on your home screen, dock or Start menu. It opens in its own window without browser bars, opens even when you’re offline (searching still needs a connection), and updates by itself. Nothing to download from a store.</p>
      ${installEvent ? '<button type="button" class="btn primary" id="install-btn">Install LitOrbit</button>' : `<p class="small"><strong>How:</strong> ${esc(INSTALL_STEPS[p])}</p>`}
      ${p === 'ios' ? '<p class="tiny">On iPhone and iPad the Home Screen app keeps its own storage, separate from Safari, so saved papers and your profile don’t carry over.</p>' : ''}`;
    const show = !store.get('installHintDismissed', false) && (installEvent || p === 'ios');
    hint.innerHTML = show ? `<div class="install-hint" role="note">
        <img src="icons/icon-192.png" alt="" width="40" height="40">
        <span>${installEvent ? 'Use LitOrbit as an app, with its own icon and window.' : 'Use LitOrbit as an app: tap Share, then “Add to Home Screen”.'}</span>
        <span class="row">${installEvent ? '<button type="button" class="btn small primary" id="install-btn2">Install</button>' : ''}<button type="button" class="btn link" id="install-dismiss">Not now</button></span></div>` : '';
  }
  async function promptInstall() {
    if (!installEvent) return;
    const ev = installEvent; installEvent = null;
    ev.prompt();
    try { await ev.userChoice; } catch (e) { /* ignore */ }
    renderInstall();
  }
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; renderInstall(); });
  window.addEventListener('appinstalled', () => { installEvent = null; store.set('installHintDismissed', true); toast('LitOrbit installed'); renderInstall(); });
  if ('serviceWorker' in navigator && window.isSecureContext && !/[?&]nosw\b/.test(location.search)) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(() => { /* the page still works without offline support */ });
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!hadController) return; const first = !store.get('renameNoticeShown'); store.set('renameNoticeShown', true); toast(first ? 'Paperscope is now called LitOrbit. Your saved papers and settings are kept. Reopen it to use the new version.' : 'LitOrbit was updated. Reopen it to use the new version.'); });
  }

  // ---------------------------------------------------------------- init
  { const st = history.state || {}; if (st.ps === 'res' || st.ps === 'overlay') history.replaceState({ ps: 'home', depth: st.depth || 0 }, '', '#search'); nav.depth = (history.state || {}).depth || 0; }
  { const m = $('#search-more'); if (m) m.open = !(window.matchMedia && window.matchMedia('(max-width: 759px), (max-height: 500px)').matches); } // folded on phones, either way up
  updateSavedCount(); renderModes(); route(); renderFollows(); renderAppearance(); syncThemeColor(); renderInstall();
  { const n = $('.lab-note'); if (n && store.get('labNoteHidden', false)) n.hidden = true; }
  S.today = store.get('today', null); renderToday(); if (!location.hash.startsWith('#trail=')) fetchToday(false);
  if (S.settings.pendingKey) checkKey(true);
  if (S.settings.ai) loadAI(true);
  window.Paperscope = { S, runSearch, benchResults, version: VERSION }; // for debugging and tests
  window.LitOrbit = window.Paperscope; // the app was called Paperscope until November 2026
})();
