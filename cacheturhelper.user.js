// ==UserScript==
// @name            The Cachetur Assistant
// @name:no         Cacheturassistenten
// @author          cachetur.no, thomfre
// @namespace       http://cachetur.no/
// @version         4.0.8
// @description     Companion script for cachetur.no
// @description:no  Hjelper deg å legge til cacher i cachetur.no
// @icon            https://cachetur.net/img/logo_top.png
// @match           https://www.geocaching.com/play/map*
// @match           https://www.geocaching.com/map/*
// @match           https://www.geocaching.com/live/play/map*
// @match           https://www.geocaching.com/geocache/*
// @match           https://www.geocaching.com/seek/cache_details.aspx*
// @match           https://www.geocaching.com/plan/*
// @match           https://www.geocaching.com/play/geotours*
// @match           https://project-gc.com/*
// @match           https://cachetur.no/bobilplasser
// @connect         cachetur.no
// @connect         raw.githubusercontent.com
// @connect         self
// @grant           GM_xmlhttpRequest
// @grant           GM_info
// @grant           GM_setValue
// @grant           GM_getValue
// @grant           GM_openInTab
// @grant           GM_registerMenuCommand
// @grant           GM_unregisterMenuCommand
// @grant           GM_deleteValue
// @grant           GM_addStyle
// @grant           unsafeWindow
// @run-at          document-end
// @copyright       2017+, cachetur.no
// @require         https://code.jquery.com/jquery-3.7.1.min.js#sha256-/JqT3SQfawRcv/BIHPThkBvs0OEvtFFmqPF/lYI/Cxo=
// @require         https://cdn.jsdelivr.net/npm/i18next@22.4.9/i18next.min.js#sha256-tDDMktxs9DbkYRFPruNzdRtJMQITfnIsf9wYxbgk7vM=
// @require         https://cdn.jsdelivr.net/npm/i18next-xhr-backend@3.2.2/i18nextXHRBackend.js#sha256-XqGl/AmtYWC7HXDBo3qLWyLe9QvgNcbYXIkAW86/AQw=
// @updateURL       https://raw.githubusercontent.com/cachetur-no/cachetur-assistant/master/cacheturhelper.meta.js
// @downloadURL     https://raw.githubusercontent.com/cachetur-no/cachetur-assistant/master/cacheturhelper.user.js
// @supportURL      https://github.com/cachetur-no/cachetur-assistant/issues
// ==/UserScript==

function ctInsert(data, $target, mode) {
    try {
        if ($target && typeof $target[mode] === 'function') {
            $target[mode](data);
        }
    } catch (e) {
        console.log("ctInsert error:", e);
    }
}

// Calls callback($element) once for every element matching `selector`: those already in the page and those added later.
// options.once: stop after the first element; options.timeout: stop watching after that many ms (0/absent: keep watching).
// Returns { disconnect() }. Replaces the unpinned waitForKeyElements @require.
function ctWaitForElements(selector, callback, options) {
    const opts = options || {};
    const seen = new WeakSet();
    let observer = null;
    let timer = null;
    let pending = false;
    let stopped = false;
    const stop = function () {
        stopped = true;
        if (observer) observer.disconnect();
        if (timer) clearTimeout(timer);
        observer = null;
        timer = null;
    };
    const scan = function () {
        pending = false;
        if (stopped) return;
        let nodes;
        try { nodes = document.querySelectorAll(selector); } catch (e) { console.warn("[Cachetur] Bad selector " + selector, e); stop(); return; }
        for (const el of nodes) {
            if (seen.has(el)) continue;
            seen.add(el);
            try { callback($(el)); } catch (e) { console.warn("[Cachetur] Callback for " + selector + " failed:", e); }
            if (opts.once) { stop(); return; }
        }
    };
    scan();
    if (!stopped) {
        observer = new MutationObserver(function () {
            if (pending) return;
            pending = true;
            setTimeout(scan, 50); // one scan per burst of DOM changes
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
        if (opts.timeout > 0) timer = setTimeout(stop, opts.timeout);
    }
    return { disconnect: stop };
}

// HTML-escapes a value for text or a quoted attribute value. Use it for every value from cachetur.no, the page or
// storage that is concatenated into HTML.
function ctEsc(value) {
    return String(value === null || value === undefined ? "" : value).replace(/[&<>"'`]/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" }[c];
    });
}

// A translated text, HTML-escaped (the language files come from cachetur.no).
function ctTH(key, defaultValue) {
    return ctEsc(i18next.t(key, defaultValue));
}

// Plain text of a value that may contain HTML character references (cache_get_lists sends names htmlentities()-encoded).
// DOMParser documents are inert: nothing in them runs or loads.
function ctDecodeEntities(value) {
    const text = String(value === null || value === undefined ? "" : value);
    if (text.indexOf("&") === -1 && text.indexOf("<") === -1) return text;
    try {
        return new DOMParser().parseFromString("<!doctype html><body>" + text, "text/html").body.textContent || "";
    } catch (e) {
        return text;
    }
}

// A value for a quoted CSS attribute selector, e.g. '[data-code="' + ctCss(code) + '"]'.
function ctCss(value) {
    const text = String(value === null || value === undefined ? "" : value);
    try { return CSS.escape(text); } catch (e) { return text.replace(/[^A-Za-z0-9_-]/g, ""); }
}

/* globals jQuery, $, L, i18next, i18nextXHRBackend, cloneInto, exportFunction */

this.$ = this.jQuery = jQuery.noConflict(true);
let _ctCacheturUser = "";
let _ctLanguage = "";
let _ctCodesAdded = [];
let _ctCodesTrip = null;   // the trip _ctCodesAdded belongs to
let _ctPage = "unknown";
let _routeLayer = [];
let _waypointLayer = [];
let _cacheLayer = [];
let _initialized = false;
let _ctStarted = false;
let _ctNewMapActiveCache = "";
let _ctBrowseMapActiveCache = "";
let optionsHtml = "";
// Project-GC Leaflet map capture state (see ctWhenLeafletMap)
const CT_MAP_WAIT_MS = 15000;  // how long callers wait for the PGC map before giving up
const _ctPgcMaps = [];         // every Leaflet map instance captured on the page (main map, minimaps, ...)
const _ctPgcMapsVia = [];      // how each of them was captured (for the support log)
const _ctLeafletWaiters = [];  // pending ctWhenLeafletMap callbacks
let _ctPgcSniffer = null;      // active L.Map.prototype sniffer ({proto, saved}) or null
let _ctPgcInitHookAdded = false;
let _ctPgcCaptureTimer = null;
let _ctPgcCaptureDeadline = 0;
let _ctPgcFlushTimer = null;
let _ctPgcMapLogged = false;

console.log("Starting Cacheturassistenten V. " + GM_info.script.version);

// Left behind by the "search this area" rate limiter removed in 4.0.0
try { GM_deleteValue("search_this_area_times"); } catch (e) { /* ignore */ }


// --- page detection ---

function ctDetectPage() {
  const host   = (window.location.hostname || "").toLowerCase();
  const path   = (window.location.pathname || "").toLowerCase();
  const search = (window.location.search   || "").toLowerCase();

// Geocaching.com (with/without www)
  if (host === "geocaching.com" || host === "www.geocaching.com") {
    if (path.includes("/seek/") || path.includes("/geocache/")) return "gc_geocache";
    if (path.includes("/plan/lists") || path.includes("/plan/")) return "gc_bmlist";
    if (path.includes("/live/play/map") || path.includes("/play/map")) return "gc_map_new";
    if (path === "/map" || path.includes("/map/")) return "gc_map";
    if (path.includes("/play/geotours")) return "gc_gctour";
  }

  // cachetur.no (all subdomains)
  if (host.endsWith("cachetur.no")) {
    if (/^\/bobilplasser\/?/.test(path)) return "bobil";
  }

  // Project-GC (with/without www) – case-insensitive
  if (host === "project-gc.com" || host === "www.project-gc.com") {
    // The Virtual GPS has a table and a map. A map found on the table's page works too (ctWatchVgpsMap), so the
    // assistant doesn't depend on how Project-GC writes the map's address.
    if (path.includes("/user/virtualgps")) return search.includes("map=") ? "pgc_map2" : "pgc_vgps";
    if (path.includes("/livemap/") || path.includes("/tools/"))       return "pgc_map";
    if (path.includes("/maps/")|| path.includes("/challenges/")) return "pgc_map2";

  }

  return "unknown";
}

// Whether this page has a Project-GC map: the map pages, and the Virtual GPS once there is a map in it.
function ctIsPgcMapPage() {
  return _ctPage === "pgc_map" || _ctPage === "pgc_map2" || (_ctPage === "pgc_vgps" && !!document.querySelector(".leaflet-container"));
}

// Set the page EARLY (before logging and before page-specific hooks):
_ctPage = ctDetectPage();
console.log("Detected page:", _ctPage);


// --- continue startup ---
window.onload = function () {
  // Note: _ctPage is already set above.
  console.log("Running in " + _ctPage + " mode");

  $(document).ready(function () {
    loadTranslations();
  });

// Loads the browser's language (the user's cachetur.no language replaces it after login, ctCheckLogin) with English as
// fallback for texts a language lacks. cachetur.no answers every language file name (closest language, else English).
// A failed file is retried once (maxRetries), and the assistant starts either way.
function loadTranslations() {
    i18next
        .use(i18nextXHRBackend)
        .init({
            lng: navigator.language || navigator.userLanguage || "en",
            fallbackLng: "en",
            load: "currentOnly",
            maxRetries: 1,
            ns: ['cachetur'],
            defaultNS: 'cachetur',
            backend: {
                loadPath: 'https://cachetur.no/monkey/language/{{ns}}.{{lng}}.json',
                crossDomain: true
            }
        }, (err) => {
            if (err) console.warn("[Cachetur] Error occurred when loading language data", err);
            else console.log("Translation fetched successfully " + i18next.language);
            if (_ctStarted) return;
            _ctStarted = true;
            ctStart();
            ctStartmenu();
        });
}

/// --- Dirty trick: multi-context hook + property spy + prototype sniffer ---
if (typeof _ctPage !== 'undefined' && (_ctPage === 'gc_map_new' || _ctPage === 'gc_gctour')) (function(){
  const log = (...a)=>console.info('[cachetur]', ...a);

  // 0) Property spy on gcMap – captures when the page sets it (now or later)
  (function installGcMapSpy(){
    try {
      const d = Object.getOwnPropertyDescriptor(unsafeWindow, 'gcMap');
      if (!d || d.configurable) {
        let _v = d && 'value' in d ? d.value : undefined;
        Object.defineProperty(unsafeWindow, 'gcMap', {
          configurable: true, enumerable: true,
          get(){ return _v; },
          set(v){
            _v = v;
            try { unsafeWindow.cacheturGCMap = v; } catch {}
            unsafeWindow.__cacheturMapHookInstalled = true;
            console.info('[cachetur] gcMap property spy captured a map instance');
          }
        });
        console.debug('[cachetur] Installed gcMap property spy');
      } else {
        console.debug('[cachetur] gcMap not configurable; skipping property spy');
      }
    } catch (e) {
      console.warn('[cachetur] Failed installing gcMap property spy', e);
    }
  })();

  // 1) Find all Leaflet contexts (unsafeWindow, userscript window, same-origin iframes)
  function findLeafletContexts(rootDoc = document) {
    const out = [];
    const tryAdd = (win, label) => {
      try { if (win && win.L && win.L.Map) out.push({ win, label }); } catch {}
    };
    tryAdd(unsafeWindow, 'unsafeWindow');
    tryAdd(window, 'userscript window');
    const ifr = rootDoc.querySelectorAll('iframe');
    for (const f of ifr) {
      try { tryAdd(f.contentWindow, `iframe:${f.id||f.name||'(anon)'}`); } catch {}
    }
    return out;
  }

  // 2) Install hook in ONE context (ctor+factory wrap + prototype sniffer)
  function hookContext(ctx) {
    const { win, label } = ctx;
    try {
      const L = win.L;
      if (!L || !L.Map || win.__cacheturMapHookInstalled) return;

      const OriginalMap = L.Map;
      const OriginalFactory = typeof L.map === 'function' ? L.map : null;

      // Prototype sniffer to capture already-existing maps on next interaction
      try {
        const onceExpose = (fn) => {
          let done = false;
          return function(...args){
            if (!done) {
              done = true;
              try {
                unsafeWindow.cacheturGCMap = this;
                unsafeWindow.gcMap = this;
                unsafeWindow.__cacheturMapHookInstalled = true;
                console.info('[cachetur] Prototype sniffer captured existing map instance');
              } catch (e) { console.warn('[cachetur] Failed to expose captured map', e); }
            }
            return fn.apply(this, args);
          };
        };
        const p = L.Map.prototype;
        ['setView','fitBounds','addLayer','panTo','invalidateSize','remove'].forEach(m=>{
          if (typeof p[m] === 'function' && !p[m].__ctWrapped) {
            const orig = p[m];
            p[m] = onceExpose(orig);
            p[m].__ctWrapped = true;
          }
        });
        console.debug('[cachetur] Prototype sniffer installed on', label);
      } catch (e) {
        console.warn('[cachetur] Prototype sniffer failed on', label, e);
      }

      // Wrap constructor and factory – decorate the instance, but return the real Leaflet Map
      L.Map = function(div, options){
        const map = new OriginalMap(div, options);
        try { decorateMap(win, L, map); } catch(e){ console.warn('[cachetur] decorate failed', e); }
        try { unsafeWindow.cacheturGCMap = map; } catch {}
        try { unsafeWindow.gcMap = map; } catch {}
        unsafeWindow.__cacheturMapHookInstalled = true;
        console.info('[cachetur] Map created & decorated in', label);
        // Restore after first init in THIS context
        L.Map = OriginalMap;
        if (OriginalFactory) L.map = OriginalFactory;
        return map;
      };
      Object.setPrototypeOf(L.Map, OriginalMap);
      L.Map.prototype = OriginalMap.prototype;
      for (const k of Object.getOwnPropertyNames(OriginalMap)) {
        if (!(k in L.Map)) { try { L.Map[k] = OriginalMap[k]; } catch {} }
      }
      if (OriginalFactory) {
        L.map = function(div, opts){ return new L.Map(div, opts); };
      }

      console.info('[cachetur] L.Map/L.map wrapped in', label, '; awaiting first initialization.');
    } catch (e) {
      console.warn('[cachetur] hookContext failed for', ctx.label, e);
    }
  }

  // 3) Decoration: our pane + FeatureGroup + helper API (careful not to break page layers)
  function decorateMap(win, L, map) {
    if (!map.getPanes || !map.createPane) return;
    if (!map.getPanes()['ct-pane']) {
      const pane = map.createPane('ct-pane'); pane.style.zIndex = '420'; pane.style.pointerEvents = 'none';
        }
    const ctRoot = L.featureGroup([]).addTo(map);
    const defaultStyle = { pane: 'ct-pane' };
    const orig = {
      addLayer: map.addLayer, removeLayer: map.removeLayer,
      setView: map.setView, fitBounds: map.fitBounds,
    };
    map.addLayer = function(layer){ try { map.__ct._seen.add(layer); } catch{} return orig.addLayer.call(this, layer); };
    map.removeLayer = function(layer){ try { map.__ct._seen.delete(layer); } catch{} return orig.removeLayer.call(this, layer); };
    map.setView = function(c,z,o){ return orig.setView.call(this,c,z,o); };
    map.fitBounds = function(b,o){ return orig.fitBounds.call(this,b,o); };

    Object.defineProperty(map, '__ct', { configurable:true, enumerable:false, value: {
      _seen: new WeakSet(), root: ctRoot, pane: 'ct-pane',
      addMarker(lat,lng,opts={}){ const m=L.marker([lat,lng],{...defaultStyle,...opts}); ctRoot.addLayer(m); return m; },
      addCircle(lat,lng,opts={radius:50}){ const c=L.circle([lat,lng],{...defaultStyle,...opts}); ctRoot.addLayer(c); return c; },
      addPolyline(latlngs,opts={}){ const pl=L.polyline(latlngs,{...defaultStyle,...opts}); ctRoot.addLayer(pl); return pl; },
      addGeoJSON(geojson,opts={}){ const gj=L.geoJSON(geojson,{...opts,pane:opts.pane??'ct-pane'}); ctRoot.addLayer(gj); return gj; },
      clear(){ ctRoot.clearLayers(); },
      bringToFront(){ try { (map.getPane('ct-pane')||{}).style.zIndex='650'; } catch {} ctRoot.eachLayer(l=>l.bringToFront&&l.bringToFront()); },
      sendToBack(){ try { (map.getPane('ct-pane')||{}).style.zIndex='350'; } catch {} ctRoot.eachLayer(l=>l.bringToBack&&l.bringToBack()); },
      listPageLayers(){ const arr=[]; map.eachLayer(l=>{ if(!ctRoot.hasLayer(l)) arr.push(l); }); return arr; }
    }});
    try { unsafeWindow.cacheturAddMarker = (lat,lng,opts)=>map.__ct.addMarker(lat,lng,opts); } catch {}
  }

  // 4) Hook in all current contexts + auto-hook new iframes
  function hookAllContexts() {
    const ctxs = findLeafletContexts();
    ctxs.forEach(hookContext);
  }
  hookAllContexts();

  // When new iframes appear (GC often builds late), hook them as well
  const mo = new MutationObserver((muts)=>{
    let need = false;
    for (const m of muts) for (const n of m.addedNodes) if (n.tagName === 'IFRAME') need = true;
    if (need) hookAllContexts();
  });
  try { mo.observe(document.documentElement, { childList:true, subtree:true }); } catch {}
})();
/// --- end ---

/// Check for new version of the assistant (with README changelog toast + snooze)
(function () {
  // Use the RAW host to avoid redirect blocks (remember @connect raw.githubusercontent.com)
  const README_RAW_URL = "https://raw.githubusercontent.com/cachetur-no/cachetur-assistant/refs/heads/master/README.md";
  // Fallbacks for managers whose GM_info lacks the URLs (same as @updateURL/@downloadURL)
  const META_URL = "https://raw.githubusercontent.com/cachetur-no/cachetur-assistant/master/cacheturhelper.meta.js";
  const DOWNLOAD_URL = "https://raw.githubusercontent.com/cachetur-no/cachetur-assistant/master/cacheturhelper.user.js";
  const CHECK_INTERVAL = 24 * 60 * 60 * 1000; // at most once a day, shared by all tabs
  const LAST_CHECK_KEY = "ct_last_update_check"; // timestamp of the last check in any tab
  const LAST_NOTIFIED_KEY = "ct_last_notified_ver"; // {version:string, at:number}
  const REMIND_AFTER_MS = 24 * 60 * 60 * 1000; // remind again after 24h

  function isNewerVersion(latest, current){
    if(!latest || !current) return false;
    const a = latest.split(".").map(Number), b = current.split(".").map(Number);
    for (let i=0, len=Math.max(a.length,b.length); i<len; i++){
      const x=a[i]||0, y=b[i]||0; if(x>y) return true; if(x<y) return false;
    }
    return false;
  }

  function getVersionFromMeta(metaStr){
    const m = /@version\s+([0-9.]+)/i.exec(metaStr || "");
    return m ? m[1] : null;
  }

  function gmFetch(url){
    return new Promise((resolve,reject)=>{
      GM_xmlhttpRequest({
        method:"GET", url,
        headers: { "Accept": "text/plain; charset=utf-8" },
        timeout: 30000,
        onload:res=>res.status===200 ? resolve(res.responseText) : reject(new Error("HTTP "+res.status)),
        onerror:e=>reject(e),
        ontimeout:()=>reject(new Error("timeout"))
      });
    });
  }

 // --- robust README parser (exact section + date) ---
function extractReleaseNotes(mdText, version) {
  try {
    let txt = String(mdText || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");

    // Work line-by-line to get clean boundaries
    const lines = txt.split("\n");

    // Match headings like "##/###/#### Version 3.5.2.4"
    const escVer   = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const thisHdr  = new RegExp("^\\s{0,3}#{2,6}\\s*Version\\s*" + escVer + "\\b.*$", "i");
    const anyHdr   = /^\s{0,3}#{2,6}\s*Version\s*\d[\d.]*/i;

    // Find start of the requested version, else fall back to first "Version ..." section
    let start = lines.findIndex(l => thisHdr.test(l));
    if (start === -1) start = lines.findIndex(l => anyHdr.test(l));
    if (start === -1) return "";

    // Find end at next "Version ..." heading
    let end = lines.slice(start + 1).findIndex(l => anyHdr.test(l));
    if (end !== -1) end = start + 1 + end; else end = lines.length;

    // Content between headings
    const block = lines.slice(start + 1, end).map(l => l.trim());

    // First non-empty, non-bullet line is treated as the date line
    const dateLine = block.find(l => l && !/^[-*]\s+/.test(l));
    const bullets  = block.filter(l => /^[-*]\s+/.test(l)).map(l => l.replace(/^[-*]\s+/, ""));

    // Build HTML (include date if present)
    let html = "";
    if (dateLine) html += `<div class="ct-date">${ctEsc(dateLine)}</div>`;
    if (bullets.length) {
      html += "<ul>" + bullets.map(li => "<li>" + ctEsc(li) + "</li>").join("") + "</ul>";
    } else {
      // Fallback: show up to 6 lines of plain text if there are no bullet points
      const snippet = block.filter(Boolean).slice(dateLine ? 1 : 0, 6).join("\n");
      if (snippet) html += "<pre style='white-space:pre-wrap;margin:0'>" + ctEsc(snippet) + "</pre>";
    }
    return html;
  } catch (e) {
    console.warn("[Cachetur/update] extractReleaseNotes failed:", e);
    return "";
  }
}

	function ensureToastCss(){
    if(window.__ctToastCss) return;
    window.__ctToastCss = true;
    GM_addStyle(`
      .ct-toast { position:fixed; right:16px; bottom:16px; z-index:999999;
        max-width:420px; padding:14px 14px 12px; border-radius:10px;
        background:#1f2937; color:#e5e7eb; box-shadow:0 10px 30px rgba(0,0,0,.35);
        font:14px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
      .ct-toast h4{ margin:0 0 6px; font-size:16px; color:#fff; }
      .ct-toast p{ margin:0 0 8px; color:#cbd5e1; }
      .ct-toast ul{ margin:6px 0 10px 18px; padding:0; }
      .ct-toast li{ margin:4px 0; }
	  .ct-toast .ct-date { font-size:12px; color:#9ca3af; margin:2px 0 6px; }
      .ct-toast .ct-actions{ display:flex; gap:8px; margin-top:10px; }
      .ct-toast button{ border:0; border-radius:8px; padding:8px 12px; cursor:pointer;
        background:#10b981; color:#001; font-weight:600; }
      .ct-toast button.ct-secondary{ background:#374151; color:#e5e7eb; }
      .ct-toast .ct-close{ position:absolute; right:10px; top:8px; cursor:pointer; color:#9ca3af; }
      @media (max-width:600px){ .ct-toast{ left:16px; right:16px; } }
    `);
  }

  function showUpdateToast(version, htmlNotes, downloadUrl, onLater, onUpdate){
    ensureToastCss();
    const wrap = document.createElement("div");
    wrap.className = "ct-toast";
    wrap.innerHTML =
      `<div class="ct-close" aria-label="Close">✕</div>
       <h4>The Cachetur Assistant ${ctEsc(version)} is available</h4>
       <p><strong>What's new</strong></p>
       <div class="ct-notes">${htmlNotes || "<em>(No notes)</em>"}</div>
       <div class="ct-actions">
         <button class="ct-update">Update</button>
         <button class="ct-secondary ct-later">Later</button>
       </div>`;
    document.body.appendChild(wrap);

    const close = ()=>wrap.remove();
    wrap.querySelector(".ct-later").onclick = ()=>{ onLater && onLater(); close(); };
    wrap.querySelector(".ct-close").onclick = ()=>{ onLater && onLater(); close(); }; // treat X as Later
    wrap.querySelector(".ct-update").onclick = ()=>{
      onUpdate && onUpdate();
      GM_openInTab(downloadUrl, {active:true});
      close();
    };
  }

  function getLastNotified(){
    const v = GM_getValue(LAST_NOTIFIED_KEY, null);
    if (typeof v === "string") return { version: v, at: 0 }; // migration from old format
    if (v && typeof v === "object" && v.version) return v;
    return null;
  }

  async function checkForUpdates(){
    try{
      const updateURL   = GM_info.script.updateURL || META_URL;
      const downloadURL = GM_info.script.downloadURL || DOWNLOAD_URL;
      const current     = GM_info.script.version;
      console.log(`[Cachetur/update] Checking… current=${current}`);
      if (!updateURL){ console.warn("[Cachetur/update] No updateURL in metadata"); return; }

      const meta   = await gmFetch(updateURL);
      const latest = getVersionFromMeta(meta);
      console.log(`[Cachetur/update] Latest in meta: ${latest}`);
      if (!latest || !isNewerVersion(latest, current)) return;

      // Snooze logic: don't nag again within REMIND_AFTER_MS for the same version
      const last = getLastNotified();
      if (last && last.version === latest && (Date.now() - last.at) < REMIND_AFTER_MS) {
        const left = Math.ceil((REMIND_AFTER_MS - (Date.now() - last.at)) / (60*60*1000));
        console.debug(`[Cachetur/update] Snoozed ${latest}, ~${left}h left`);
        return;
      }

      let notesHtml = "";
      try{
        const readme = await gmFetch(README_RAW_URL);
        notesHtml = extractReleaseNotes(readme, latest);
        if (!notesHtml) console.debug("[Cachetur/update] README fetched but notes parsed empty");
      } catch(e){
        console.warn("[Cachetur/update] README fetch failed:", e);
      }

      const snooze = ()=>GM_setValue(LAST_NOTIFIED_KEY, { version: latest, at: Date.now() });
      const silenceNow = ()=>GM_setValue(LAST_NOTIFIED_KEY, { version: latest, at: Date.now() });

      try{
        showUpdateToast(latest, notesHtml, downloadURL, snooze, silenceNow);
      } catch(e){
        console.warn("[Cachetur/update] Toast failed, fallback to confirm():", e);
        if (confirm(`A new version (${latest}) of The Cachetur Assistant is available.\nDo you want to update now?`)) {
          GM_openInTab(downloadURL, {active:true});
          silenceNow();
        } else {
          snooze();
        }
      }
    } catch (err){
      console.warn("[Cachetur/update] Update check failed:", err);
    }
  }

  // Check when the last check in any tab is a day old. The timestamp is claimed before fetching, so other tabs
  // (and this one) skip until the next day; a tab that stays open looks again every hour (no request until due).
  function checkIfDue(){
    const last = Number(GM_getValue(LAST_CHECK_KEY, 0)) || 0;
    const now = Date.now();
    if (now - last < CHECK_INTERVAL && last <= now) return;
    GM_setValue(LAST_CHECK_KEY, now);
    checkForUpdates();
  }

  // small delay so <body> exists
  setTimeout(checkIfDue, 2000);
  setInterval(checkIfDue, 60 * 60 * 1000);
})();
/// End of version check/update

// --- Settings (userscript manager menu) ---
// Stored like GM_config stored them (one JSON object under "MyConfig"), so users keep their choices.
// All settings default to off.
const CT_SETTINGS_KEY = "MyConfig";
const CT_SETTINGS = [
    { id: "uc1", labels: ["edit.toggle"] },              // copy posted coordinates button (cache page)
    { id: "uc2", labels: ["edit.open", "edit.warning"] }, // open description links in new tabs (cache page)
    { id: "uc3", labels: ["edit.dt"] }                   // D/T info
];
const _ctMenuIds = [];

function ctReadSettings() {
    try {
        const raw = GM_getValue(CT_SETTINGS_KEY, "{}");
        const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
        return obj && typeof obj === "object" ? obj : {};
    } catch (e) {
        return {};
    }
}

function ctSetting(id) {
    return ctReadSettings()[id] === true;
}

function ctSaveSetting(id, value) {
    const obj = ctReadSettings();
    obj[id] = !!value;
    GM_setValue(CT_SETTINGS_KEY, JSON.stringify(obj));
}

// One menu entry per setting, "☑"/"☐" showing its state; a click toggles it (applies on the next page load).
function ctRegisterSettingsMenu() {
    if (typeof GM_registerMenuCommand !== "function") return;
    if (typeof GM_unregisterMenuCommand === "function") {
        _ctMenuIds.splice(0).forEach(function (id) {
            try { GM_unregisterMenuCommand(id); } catch (e) { /* ignore */ }
        });
    }
    CT_SETTINGS.forEach(function (setting) {
        const on = ctSetting(setting.id);
        const label = (on ? "☑ " : "☐ ") + setting.labels.map(function (key) { return i18next.t(key); }).join(" ");
        const id = GM_registerMenuCommand(label, function () {
            ctSaveSetting(setting.id, !ctSetting(setting.id));
            console.log("[Cachetur] Setting " + setting.id + " is now " + (ctSetting(setting.id) ? "on" : "off") + " (applies on the next page load)");
            ctRegisterSettingsMenu();
        });
        if (id !== undefined) _ctMenuIds.push(id);
    });
}

function ctStartmenu() {
    ctRegisterSettingsMenu();
    if (ctSetting("uc1")) updatecoord();
    if (ctSetting("uc2")) open_new_page();
    // uc3 (D/T info) is applied by tvinfostart() on the pages that show it.
}

// open links in the cache description in new tabs (setting uc2)
function open_new_page() {
    ctWaitForElements("#cachetur-tur-valg", function () {
        const addresses = document.querySelectorAll("#ctl00_ContentBody_LongDescription a");
        for (let i = 0; i < addresses.length; i++) {
            addresses[i].addEventListener("click", function (evt) {
                evt.stopImmediatePropagation();
            }, true);
            addresses[i].setAttribute('target', '_blank');
        }
    }, { once: true, timeout: 60000 });
}


function ctStart() {


    let lastUse = GM_getValue("cachetur_last_action", 0);
    let timeSinceLastUse = (Date.now() - lastUse) / 1000;
    console.log("The Cachetur Assistant was last used " + timeSinceLastUse + " seconds ago");

    if (timeSinceLastUse > 3600) {

        ctInitInactive();

    } else {
        ctPreInit();
    }
}

function ctPreInit() {
    console.log("Continuing init of Cacheturassistenten");
    // Pages without a handler (e.g. other Project-GC pages) get nothing, so don't call the API there.
    if (_ctPage === "unknown") return;
    ctCheckLogin();
}


function ctCheckLogin() {
  console.log("Checking login");
  let loginError = null;
  ctApiCall("user_get_current", "", function(data, error) {
    loginError = error;
    const response = data && typeof data === "object" ? data : {};
    _ctCacheturUser = response.username || "";
    // Use the language chosen on cachetur.no (when known), and build the header once its texts are loaded
    _ctLanguage = response.language || "";
    const browserLanguage = i18next.language;
    if (!_ctLanguage || ctSameLanguage(_ctLanguage, browserLanguage)) {
      continueLogin();
      return;
    }
    i18next.changeLanguage(_ctLanguage, function (err) {
      // The file could not be loaded: keep the browser's language (already loaded) instead of falling back to English
      if (err) {
        console.warn("[Cachetur] Could not load the language " + _ctLanguage + ", keeping " + browserLanguage, err);
        i18next.changeLanguage(browserLanguage, continueLogin);
      } else continueLogin();
    });
  });

  function continueLogin() {
    console.log("[Cachetur] Language " + i18next.language + " (browser: " + (navigator.language || "?") + ", cachetur.no account: " + (_ctLanguage || "not set") + ")");
    if (!_ctCacheturUser) {
      console.log("Not logged in" + (loginError ? " (" + loginError.code + ")" : ""));
      _initialized = false;            // ikke lås
      ctInitNotLoggedIn(loginError);
    } else {
      console.log("Login OK");
      _initialized = false;            // tving reinit på SPA (gc_gctour)
      ctInit(true);
    }
  }
}



// Whether two language codes get the same texts from cachetur.no (nb_NO, nb-NO, nb, no and nn are all Norwegian).
function ctSameLanguage(a, b) {
    const norm = function (code) {
        const c = String(code || "").toLowerCase().replace("_", "-");
        return /^(nb|no|nn)(-|$)/.test(c) ? "nb" : c;
    };
    return norm(a) === norm(b);
}

function ctInvalidateLogin() {
    _ctCacheturUser = '';
    $("#cachetur-header").remove();
}

const CT_API_TIMEOUT_MS = 30000;
const CT_LOGIN_URL = "https://cachetur.no/login";

// POSTs to the cachetur.no API and calls back exactly once: callback(data, error).
// Success: data is the response's data and error is null. Failure: data is "" (what callers have always got) and
// error is { code, message, status }: code is the server's error ("UNAUTHORIZED", "BASIC_NOT_ALLOWED", "INVALID",
// "RATE_LIMITED", ...) or "NETWORK", "TIMEOUT", "BAD_RESPONSE"; message is the server's own text; status the HTTP status.
function ctApiCall(call, params, callback) {
    const appId = "Cacheturassistenten " + GM_info.script.version + " - " + _ctPage;
    let done = false;
    const finish = function (data, error) {
        if (done) return;
        done = true;
        if (error) console.warn("[Cachetur] API call " + call + " failed: " + error.code + (error.message && error.message !== error.code ? " (" + error.message + ")" : "") + (error.status ? ", HTTP " + error.status : ""));
        try { callback(data, error); } catch (e) { console.error("[Cachetur] Callback for " + call + " failed:", e); }
    };

    GM_xmlhttpRequest({
        method: "POST",
        url: "https://cachetur.no/api/" + call,
        data: "appid=" + encodeURIComponent(appId) + "&json=" + encodeURIComponent(JSON.stringify(params)),
        headers: {
            "Content-Type": "application/x-www-form-urlencoded"
        },
        timeout: CT_API_TIMEOUT_MS,
        onload: function (res) {
            const status = res.status || 0;
            let response = null;
            try { response = JSON.parse(res.responseText); } catch (e) { /* not JSON */ }
            if (!response || typeof response !== "object" || Array.isArray(response)) {
                finish("", { code: status === 429 ? "RATE_LIMITED" : "BAD_RESPONSE", message: "", status: status });
                return;
            }
            const error = typeof response.error === "string" ? response.error : "";
            if (!error && status < 400) {
                finish(response.data, null);
                return;
            }
            if (error === "UNAUTHORIZED") ctInvalidateLogin();
            finish("", { code: error || (status === 429 ? "RATE_LIMITED" : "HTTP_" + status), message: error, status: status });
        },
        onerror: function () {
            finish("", { code: "NETWORK", message: "", status: 0 });
        },
        ontimeout: function () {
            finish("", { code: "TIMEOUT", message: "", status: 0 });
        },
        onabort: function () {
            finish("", { code: "NETWORK", message: "", status: 0 });
        }
    });
}

// A short, translated explanation of an API error (plain text).
function ctApiErrorText(error) {
    if (!error) return "";
    switch (error.code) {
        case "UNAUTHORIZED":
            return i18next.t("menu.notloggedin");
        case "BASIC_NOT_ALLOWED":
            return i18next.t("errors.premium", "The Cachetur Assistant requires a premium membership on geocaching.com");
        case "RATE_LIMITED":
            return i18next.t("errors.ratelimited", "Too many requests to cachetur.no. Wait a moment and try again.");
        case "INVALID":
        case "NOTSUPPORTED":
            return i18next.t("errors.noteditable", "The selected trip or list can't be changed. Refresh the trip list and try again.");
        case "NETWORK":
        case "TIMEOUT":
            return i18next.t("errors.network", "Could not reach cachetur.no. Check your connection and try again.");
    }
    if (!error.message && (error.status === 0 || error.status >= 500)) {
        return i18next.t("errors.network", "Could not reach cachetur.no. Check your connection and try again.");
    }
    // Other reasons: the server's own text (e.g. "Du har ikke rettigheter til dette", already in the user's language)
    return i18next.t("errors.generic", "cachetur.no could not complete the request:") + " " + (error.message || (error.status ? "HTTP " + error.status : error.code));
}

// Errors worth telling the user about when a read fails (not an empty trip or list, which reads answer with an error too).
function ctIsServiceError(error) {
    if (!error) return false;
    if (["UNAUTHORIZED", "BASIC_NOT_ALLOWED", "RATE_LIMITED", "INVALID", "NOTSUPPORTED", "NETWORK", "TIMEOUT"].indexOf(error.code) !== -1) return true;
    return error.status === 0 || error.status >= 500;
}

// Shows the reason for a failed API call to the user. contextText (optional) says what failed.
function ctNotifyApiError(error, contextText) {
    if (!error) return;
    const reason = ctApiErrorText(error);
    const link = error.code === "UNAUTHORIZED" ? { href: CT_LOGIN_URL, text: i18next.t("errors.login", "Log in on cachetur.no") } : null;
    ctNotify(contextText ? contextText + ": " + reason : reason, { type: "error", link: link });
}

// A small notice in the bottom left corner, built from text nodes (never HTML). The same text is shown only once at a time.
const _ctNotices = new Map();
function ctNotify(text, options) {
    const opts = options || {};
    if (!text || !document.body) return;
    const key = (opts.type || "") + "\n" + text;
    const shown = _ctNotices.get(key);
    if (shown) {
        shown.restart();
        return;
    }

    let host = document.getElementById("cachetur-notices");
    if (!host) {
        host = document.createElement("div");
        host.id = "cachetur-notices";
        host.style.cssText = "position:fixed; left:16px; bottom:16px; z-index:2147483000; display:flex; flex-direction:column; gap:8px; max-width:min(420px, calc(100vw - 32px));";
        document.body.appendChild(host);
    }

    const el = document.createElement("div");
    el.setAttribute("role", opts.type === "error" ? "alert" : "status");
    el.style.cssText = "position:relative; margin:0; padding:10px 34px 10px 12px; border-radius:8px; box-shadow:0 6px 20px rgba(0,0,0,.3); " +
        "font:14px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif; text-align:left; color:#fff; background:" + (opts.type === "error" ? "#b42318" : "#1f7a4d") + ";";
    const icon = document.createElement("img");
    icon.src = "https://cachetur.no/api/img/cachetur-15.png";
    icon.alt = "";
    icon.style.cssText = "display:inline; width:15px; height:15px; margin:0 6px 0 0; vertical-align:-2px;";
    el.appendChild(icon);
    el.appendChild(document.createTextNode(text));
    if (opts.link) {
        el.appendChild(document.createTextNode(" "));
        const a = document.createElement("a");
        a.href = opts.link.href;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = opts.link.text;
        a.style.cssText = "color:#fff; font-weight:600; text-decoration:underline;";
        el.appendChild(a);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "✕";
    close.setAttribute("aria-label", i18next.t("buttons.close"));
    close.style.cssText = "position:absolute; right:6px; top:6px; margin:0; padding:2px 4px; background:none; border:0; color:#fff; cursor:pointer; font-size:14px; line-height:1;";
    el.appendChild(close);

    let timer = null;
    const remove = function () {
        clearTimeout(timer);
        _ctNotices.delete(key);
        el.remove();
    };
    const restart = function () {
        clearTimeout(timer);
        timer = setTimeout(remove, opts.type === "error" ? 12000 : 6000);
    };
    close.addEventListener("click", function (evt) {
        evt.preventDefault();
        evt.stopPropagation();
        remove();
    });
    _ctNotices.set(key, { restart: restart });
    host.appendChild(el);
    restart();
}

function ctInit(force) {
  if (_initialized && !force) return;
  console.log("Initializing Cacheturassistenten");
  console.log("-> calling ctCreateTripList");
  ctCreateTripList();
  console.log("-> calling ctInitAddLinks");
  ctInitAddLinks();
  _initialized = true;
}

// The header when the assistant can't be used: not logged in (with a link to log in), or why not (error from user_get_current).
function ctInitNotLoggedIn(error) {
    if (_initialized) return;
    const notLoggedIn = !error || error.code === "UNAUTHORIZED";
    const headerHtml = '<li id="cachetur-header"><span id="cachetur-header-text">' +
        '<a href="' + (notLoggedIn ? CT_LOGIN_URL : 'https://cachetur.no/') + '" target="_blank" rel="noopener"><img src="https://cachetur.net/img/logo_top.png" alt="cachetur.no" /> ' +
        (notLoggedIn
            ? ctTH('menu.notloggedin') + '<br>' + ctTH('errors.login', 'Log in on cachetur.no')
            : ctEsc(ctApiErrorText(error)) + '<br>' + ctTH('menu.deactivated')) +
        '</a></span></li>';
        if (_ctPage === "gc_geocache" || _ctPage === "gc_bmlist" || _ctPage === "bobil") GM_addStyle("nav .wrapper { max-width: unset; } #cachetur-header { padding: 8px 1em 18px 2em; } #gc-header nav {align-items: center; box-sizing: border-box; display: flex; max-width: fit-content; min-height: 80px; overflow: visible; padding: 0 12px; position: relative !important; width: 100vw;} #cachetur-tur-valg { float:left; width: 200px; height: 24px; overflow: hidden; background: #eee; color: black; border: 1px solid #ccc; } #cachetur-header-text { padding-right: 3px; float:left; margin-top: -12px;  } ");
        else if (_ctPage === "gc_map_new" || _ctPage === "gc_gctour") GM_addStyle("#cachetur-header button { width: 26px; } #cachetur-header { ;padding-top:8px; } #cachetur-header-text { padding-right: 3px; float:left; margin-top: -12px; }");
        else if (_ctPage === "gc_map") GM_addStyle("#cachetur-header button { width: 26px; } #cachetur-header { ;padding-top:8px; } #cachetur-header-text { padding-right: 3px; float:left; margin-top: -12px; }");
        else if (_ctPage === "pgc_map" || _ctPage === "pgc_map2" || _ctPage === "pgc_vgps") GM_addStyle("#cachetur-header { margin-top: 7px; }");
        if ($('#GClh_II_running')[0] && $('gclh_nav#ctl00_gcNavigation')[0]) {
            ctPrependToHeader2(headerHtml);
            var liText = '',
                liList = $('#ctl00_uxLoginStatus_divSignedIn li'),
                listForRemove = [];

            $(liList).each(function() {

                var text = $(this).text();

                if (liText.indexOf('|' + text + '|') == -1)
                    liText += '|' + text + '|';
                else
                    listForRemove.push($(this));

            });

            $(listForRemove).each(function() {
                $(this).remove();
            });
        } else {
            ctPrependToHeader(headerHtml);
            var liText2 = '',
                liList2 = $('.user-menu li'),
                listForRemove2 = [];

            $(liList2).each(function() {

                var text = $(this).text();

                if (liText2.indexOf('|' + text + '|') == -1)
                    liText2 += '|' + text + '|';
                else
                    listForRemove2.push($(this));

            });

            $(listForRemove2).each(function() {
                $(this).remove();
            });
        }


        _initialized = true;

}

function ctInitInactive() {

        if (_initialized) return;
        console.log("Assistant not being actively used, disabling");
        if (_ctPage === "gc_geocache" || _ctPage === "gc_bmlist" || _ctPage === "bobil") GM_addStyle("nav .wrapper { max-width: unset; } #gc-header {background-color: #02874d; color: white; font-size: 16px; height: fit-content; width: 100%;} .player-profile {width: fit-content;} #gc-header nav {align-items: center; height: fit-content; box-sizing: border-box; display: flex; max-width: fit-content; min-height: 80px; overflow: visible; padding: 0 12px; position: relative !important; width: 100vw;} #cachetur-header { padding: 8px 1em 22px 2em; } #cachetur-tur-valg { float:left; width: 200px; height: 24px; overflow: hidden; background: #eee; color: black; border: 1px solid #ccc; } #cachetur-header-text { padding-right: 3px; float:left;  } ");
        else if (_ctPage === "gc_map") GM_addStyle("#cachetur-header button { width: 26px; } #cachetur-header { ;padding-top:8px; } #gc-header {background-color: #02874d; color: white; font-size: 16px; height: fit-content; width: 100%;} .player-profile {width: fit-content;} #cachetur-header-text { padding-right: 3px; float:left; }");
        else if (_ctPage === "gc_map_new"  || _ctPage === "gc_gctour") GM_addStyle("#cachetur-header button { width: 26px; } #cachetur-header { ;padding-top:8px; } #gc-header {background-color: #02874d; color: white; font-size: 16px; height: fit-content; width: 100%;} .player-profile {width: fit-content;} #cachetur-header-text { padding-right: 3px; float:left; }");
        else if (_ctPage === "pgc_map" || _ctPage === "pgc_map2" || _ctPage === "pgc_vgps") GM_addStyle("#cachetur-header { margin-top: 12px; }");

        if ($('#GClh_II_running')[0] && $('gclh_nav#ctl00_gcNavigation')[0]) {

            ctPrependToHeader2('<li id="cachetur-header"><span id="cachetur-header-text"><img src="https://cachetur.net/img/logo_top.png" alt="cachetur.no" /> <a href id="cachetur-activate">' + ctTH("activate.button") + '</a></li>');
            $('#cachetur-activate')[0].onclick = function() {
                GM_setValue("cachetur_last_action", Date.now());
            };

            $("#cachetur-activate").click(function(e) {
                GM_setValue("cachetur_last_action", Date.now());
            });
        } else {

            ctPrependToHeader('<li id="cachetur-header"><span id="cachetur-header-text"><img src="https://cachetur.net/img/logo_top.png" alt="cachetur.no" /> <a href id="cachetur-activate">' + ctTH("activate.button") + '</a></li>');
            $('#cachetur-activate')[0].onclick = function() {
                GM_setValue("cachetur_last_action", Date.now());
            };

            $("#cachetur-activate").click(function(e) {
                GM_setValue("cachetur_last_action", Date.now());
            });
        }
        _initialized = true;

}


function ctPrependToHeader(data) {
  console.log("Injecting cachetur.no in menu");
  $(".hamburger--squeeze").remove();

  let header = null;
  if (["gc_map","gc_gctour","gc_map_new","gc_bmlist","gc_geocache"].includes(_ctPage)) {
    header = $('.user-menu');
  } else if (_ctPage === "bobil") {
    header = $('.navbar-right');
  } else if (["pgc_map","pgc_map2","pgc_vgps"].includes(_ctPage)) {
    header = $('#pgc-navbar-body > ul.navbar-nav').last();
  }

  if (header && header.length) {
    ctInsert(data, header, 'prepend');
  }
}

function ctPrependToHeader2(data) {
  console.log("Injecting cachetur.no in menu (GClh-nav)");

  // Find GClh wrapper + both lists
  const $wrap  = $('gclh_nav#ctl00_gcNavigation .wrapper');
  const $menu  = $wrap.find('ul.menu').first();
  const $login = $wrap.find('ul#ctl00_uxLoginStatus_divSignedIn').first();

  // Only do the "between" placement on gc_map / gc_gctour when GClh II is present
  const onGcOldTopbar =
    $('#GClh_II_running').length > 0 &&
    $wrap.length > 0 && $menu.length > 0 && $login.length > 0 &&
    (_ctPage === 'gc_map' || _ctPage === 'gc_gctour');

  if (onGcOldTopbar) {
    if (!document.getElementById('cachetur-header')) {
      // Insert Cachetur <li> right AFTER the main menu list (i.e. between menu and login area)
      $menu.after(data);
    }

    // Layout + theme fixes for classic GClh topbar
    GM_addStyle(`
      /* Make the outer nav and wrapper span the full width and start from the very left */
      gclh_nav {
        width: 100% !important;
        display: block !important;
        height: auto !important;            /* auto height, we keep min-height on wrapper */
        position: static !important;
      }

      gclh_nav .wrapper {
        display: flex !important;
        flex-direction: row !important;
        align-items: center !important;
        justify-content: flex-start !important; /* start everything at the left edge */
        gap: 10px !important;
        flex-wrap: nowrap !important;

        width: 100% !important;
        height: auto !important;
        min-height: 80px !important;

        /* kill any centering/max-width from site CSS */
        max-width: none !important;
        margin: 0 !important;
        padding: 0 !important;

        overflow: visible !important;
        background-color: #02874d !important; /* keep GC green */
        box-sizing: border-box !important;
      }

      /* Main menu as a horizontal row */
      gclh_nav ul.menu {
        display: flex !important;
        align-items: center !important;
        gap: 12px !important;
        margin: 0 !important;
        padding: 0 !important;
      }
      gclh_nav ul.menu > li { list-style: none !important; }
      gclh_nav ul.menu > li::marker { content: none !important; }

      /* User panel on the far right */
      gclh_nav #ctl00_uxLoginStatus_divSignedIn {
        display: flex !important;
        align-items: center !important;
        gap: 12px !important;
        margin-left: auto !important; /* push to the right */
        padding: 0 !important;
      }
      gclh_nav #ctl00_uxLoginStatus_divSignedIn > li { list-style: none !important; }
      gclh_nav #ctl00_uxLoginStatus_divSignedIn > li::marker { content: none !important; }

      /* Our injected Cachetur header (<li>) */
      gclh_nav #cachetur-header {
        list-style: none !important;
        display: inline-flex !important;
        align-items: center !important;
        gap: 8px !important;
        margin: 0 6px !important;
        padding: 0 !important;
        height: auto !important;            /* never force 80px height here */
        line-height: 1.3 !important;
      }
      gclh_nav #cachetur-header::marker { content: none !important; }
      gclh_nav #cachetur-header select { height: 28px !important; }

      /* Prevent clipping of any dropdowns/menus */
      gclh_nav .wrapper, gclh_nav { overflow: visible !important; }
    `);

  } else {
    // Fallback for other pages
    let header = null;
    if (["gc_map","gc_gctour","gc_map_new","gc_bmlist","gc_geocache"].includes(_ctPage)) {
      header = $('#ctl00_uxLoginStatus_divSignedIn');
      GM_addStyle(`
        /* Full-width, left-aligned on React/new pages too */
        gclh_nav { width: 100% !important; display: block !important; height: auto !important; }
        gclh_nav .wrapper {
          display: flex !important;
          align-items: center !important;
          justify-content: flex-start !important;
          gap: 10px !important;
          width: 100% !important;
          height: auto !important;
          min-height: 80px !important;
          max-width: none !important;
          margin: 0 !important;
          padding: 0 !important;
          overflow: visible !important;
          background-color: #02874d !important;
          box-sizing: border-box !important;
        }
      `);
    } else if (_ctPage === "bobil") {
      header = $('.navbar-right');
    } else if (["pgc_map","pgc_map2","pgc_vgps"].includes(_ctPage)) {
      header = $('#pgcMainMenu ul.navbar-right');
    }

    if (header && header.length && !document.getElementById('cachetur-header')) {
      // Keep it a <li> inside the existing <ul>
      header.prepend(data);
      GM_addStyle(`
        #cachetur-header { list-style: none !important; display: inline-flex !important; align-items: center !important; gap: 8px !important; }
        #cachetur-header::marker { content: none !important; }
      `);
    }
  }
}

// ---- the trip toolbar in the site's header ----
// One compact row: logo, label, trip, count and four icon buttons. All of its CSS is scoped under
// #cachetur-header.ct-toolbar, so nothing else on geocaching.com or Project-GC changes; ct-theme-dark/-light picks
// light-on-dark colours (geocaching.com's green header) or dark-on-light ones (Project-GC's light navbar).

// 24x24 line icons, drawn with the text colour.
const CT_TOOLBAR_ICONS = {
  open: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
  showonmap: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  fitroute: '<path d="M4 9V5a1 1 0 0 1 1-1h4"/><path d="M15 4h4a1 1 0 0 1 1 1v4"/><path d="M20 15v4a1 1 0 0 1-1 1h-4"/><path d="M9 20H5a1 1 0 0 1-1-1v-4"/><path d="M8 15.5l2.5-3.5 3 2 2.5-3.5"/>'
};

// A toolbar button; `label` is already HTML-escaped (ctTH) and is both the tooltip and the accessible name.
function ctToolbarButton(id, icon, label) {
  return '<button id="' + id + '" type="button" class="cachetur-menu-button ct-btn" title="' + label + '" aria-label="' + label + '">' +
    '<svg class="ct-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + CT_TOOLBAR_ICONS[icon] + '</svg></button>';
}

// The full name of the selected trip as the select's tooltip (a long name is cut off with an ellipsis).
function ctSyncTripTitle() {
  const sel = document.getElementById("cachetur-tur-valg");
  if (!sel) return;
  const option = sel.options[sel.selectedIndex];
  sel.title = option ? option.text : "";
}

// "dark" for a dark header behind the toolbar, else "light". geocaching.com's header is always green; elsewhere
// (Project-GC in its light or dark theme, cachetur.no) the first opaque background behind the toolbar decides.
function ctToolbarTheme(el) {
  if (_ctPage.indexOf("gc_") === 0) return "dark";
  for (let node = el ? el.parentElement : null; node && node !== document.documentElement; node = node.parentElement) {
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(getComputedStyle(node).backgroundColor || "");
    if (!m) continue;
    const alpha = m[4] === undefined ? 1 : parseFloat(m[4]) / (m[5] ? 100 : 1);
    if (alpha < 0.5) continue;
    const luminance = (0.299 * parseFloat(m[1]) + 0.587 * parseFloat(m[2]) + 0.114 * parseFloat(m[3])) / 255;
    return luminance < 0.5 ? "dark" : "light";
  }
  return "light";
}

// Gives the injected toolbar its theme (and its CSS, once).
function ctStyleToolbar() {
  ctInstallToolbarCss();
  const el = document.getElementById("cachetur-header");
  if (!el) return;
  el.classList.add("ct-toolbar");
  el.classList.remove("ct-theme-dark", "ct-theme-light");
  el.classList.add("ct-theme-" + ctToolbarTheme(el));
}

let _ctToolbarCss = false;
function ctInstallToolbarCss() {
  if (_ctToolbarCss || document.getElementById("cachetur-toolbar-css")) return;
  _ctToolbarCss = true;
  // !important where the host's own rules (navbar, button and select styles, older #cachetur-header rules) would win.
  const style = GM_addStyle(`
    #cachetur-header.ct-toolbar {
      display: inline-flex !important; flex-wrap: nowrap !important; align-items: center !important; align-self: center !important;
      gap: 8px !important; box-sizing: border-box !important; min-width: 0 !important; max-width: 100% !important;
      height: auto !important; margin: 0 8px !important; padding: 4px 0 !important; float: none !important;
      list-style: none !important; white-space: nowrap !important; vertical-align: middle;
      font-size: 13px !important; line-height: 1.2 !important; font-weight: 400;
    }
    #cachetur-header.ct-toolbar::marker { content: none; }
    #cachetur-header.ct-toolbar *, #cachetur-header.ct-toolbar *::before, #cachetur-header.ct-toolbar *::after { box-sizing: border-box; }
    #cachetur-header.ct-toolbar #cachetur-header-text {
      display: inline-flex !important; align-items: center !important; gap: 6px !important; flex: 0 0 auto;
      float: none !important; margin: 0 !important; padding: 0 !important;
    }
    #cachetur-header.ct-toolbar .ct-logo { display: block !important; height: 20px !important; width: auto !important; max-width: none !important; margin: 0 !important; padding: 0 !important; border: 0 !important; }
    #cachetur-header.ct-toolbar .ct-label { font-weight: 600; }
    #cachetur-header.ct-toolbar .ct-select-wrap { position: relative; display: inline-flex !important; align-items: center; flex: 0 1 auto; min-width: 0; margin: 0 !important; padding: 0 !important; }
    #cachetur-header.ct-toolbar .ct-select-wrap::after {
      content: ""; position: absolute; right: 11px; top: 50%; width: 6px; height: 6px; margin-top: -5px;
      border-right: 2px solid #6b7280; border-bottom: 2px solid #6b7280; transform: rotate(45deg); pointer-events: none;
    }
    #cachetur-header.ct-toolbar #cachetur-tur-valg {
      -webkit-appearance: none !important; -moz-appearance: none !important; appearance: none !important;
      display: block !important; float: none !important; flex: 1 1 auto; width: auto !important; min-width: 90px !important; max-width: 240px !important;
      height: 30px !important; margin: 0 !important; padding: 0 28px 0 10px !important;
      border: 1px solid #d1d5db !important; border-radius: 8px !important; box-shadow: none !important;
      background: #fff !important; color: #1f2937 !important; font: inherit !important; line-height: 28px !important;
      overflow: hidden !important; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; outline: none;
    }
    #cachetur-header.ct-toolbar #cachetur-tur-valg option { color: #1f2937; background: #fff; }
    #cachetur-header.ct-toolbar #cachetur-tur-valg:hover { border-color: #9ca3af !important; }
    #cachetur-header.ct-toolbar #cachetur-tur-valg:focus-visible { border-color: #1f7a4d !important; box-shadow: 0 0 0 2px rgba(31,122,77,.35) !important; }
    #cachetur-header.ct-toolbar .ct-count {
      display: inline-flex !important; align-items: center; justify-content: center; flex: 0 0 auto;
      min-width: 22px; height: 20px; margin: 0 !important; padding: 0 7px !important; border-radius: 10px;
      font-size: 12px !important; font-weight: 700; line-height: 1 !important; font-variant-numeric: tabular-nums;
    }
    #cachetur-header.ct-toolbar .ct-count:has(> #cachetur-tur-antall:empty) { display: none !important; }
    #cachetur-header.ct-toolbar .ct-actions { display: inline-flex !important; align-items: center; gap: 4px; flex: 0 0 auto; margin: 0 !important; padding: 0 !important; }
    #cachetur-header.ct-toolbar .ct-btn {
      display: inline-flex !important; align-items: center !important; justify-content: center !important; flex: 0 0 auto;
      width: 30px !important; height: 30px !important; min-width: 0 !important; margin: 0 !important; padding: 0 !important;
      border: 1px solid transparent !important; border-radius: 8px !important; box-shadow: none !important; float: none !important;
      background: transparent !important; line-height: 0 !important; cursor: pointer; outline: none;
      transition: background-color .15s ease, border-color .15s ease, color .15s ease;
    }
    #cachetur-header.ct-toolbar .ct-btn .ct-icon { display: block !important; width: 16px !important; height: 16px !important; margin: 0 !important; }
    #cachetur-header.ct-toolbar .ct-btn .ct-icon, #cachetur-header.ct-toolbar .ct-btn .ct-icon * { fill: none !important; stroke: currentColor !important; }
    #cachetur-header.ct-toolbar .ct-btn:disabled { opacity: .4; cursor: default; }

    /* Dark header (geocaching.com): light on dark */
    #cachetur-header.ct-toolbar.ct-theme-dark #cachetur-header-text { color: #fff !important; }
    #cachetur-header.ct-toolbar.ct-theme-dark #cachetur-tur-valg { border-color: transparent !important; }
    #cachetur-header.ct-toolbar.ct-theme-dark #cachetur-tur-valg:focus-visible { box-shadow: 0 0 0 2px #fff !important; }
    #cachetur-header.ct-toolbar.ct-theme-dark .ct-count { background: #fff; color: #02663a; }
    #cachetur-header.ct-toolbar.ct-theme-dark .ct-btn { color: #fff !important; background: rgba(255,255,255,.08) !important; border-color: rgba(255,255,255,.45) !important; }
    #cachetur-header.ct-toolbar.ct-theme-dark .ct-btn:hover:not(:disabled) { background: rgba(255,255,255,.22) !important; border-color: rgba(255,255,255,.8) !important; }
    #cachetur-header.ct-toolbar.ct-theme-dark .ct-btn:focus-visible { outline: 2px solid #fff !important; outline-offset: 1px; }

    /* Light header (Project-GC, cachetur.no): dark on light */
    #cachetur-header.ct-toolbar.ct-theme-light #cachetur-header-text { color: #1f2937 !important; }
    #cachetur-header.ct-toolbar.ct-theme-light .ct-count { background: #1f7a4d; color: #fff; }
    #cachetur-header.ct-toolbar.ct-theme-light .ct-btn { color: #374151 !important; background: #fff !important; border-color: #d1d5db !important; }
    #cachetur-header.ct-toolbar.ct-theme-light .ct-btn:hover:not(:disabled) { color: #111827 !important; background: #f3f4f6 !important; border-color: #9ca3af !important; }
    #cachetur-header.ct-toolbar.ct-theme-light .ct-btn:focus-visible { outline: 2px solid #1f7a4d !important; outline-offset: 1px; }

    /* Narrow windows: drop the label, then make the trip list and buttons smaller */
    @media (max-width: 1200px) {
      #cachetur-header.ct-toolbar .ct-label { display: none !important; }
    }
    @media (max-width: 900px) {
      #cachetur-header.ct-toolbar { gap: 6px !important; margin: 0 4px !important; }
      #cachetur-header.ct-toolbar #cachetur-tur-valg { max-width: 160px !important; }
    }
    @media (max-width: 600px) {
      #cachetur-header.ct-toolbar #cachetur-tur-valg { max-width: 120px !important; min-width: 70px !important; height: 28px !important; line-height: 26px !important; }
      #cachetur-header.ct-toolbar .ct-btn { width: 28px !important; height: 28px !important; }
      #cachetur-header.ct-toolbar .ct-actions { gap: 2px; }
    }
  `);
  try { if (style && style.nodeType === 1) style.id = "cachetur-toolbar-css"; } catch (e) { /* not an element in this manager */ }
}

function ctCreateTripList() {
  console.log("ctCreateTripList: start; user =", _ctCacheturUser || "(empty)", "page =", _ctPage);

  if (!_ctCacheturUser) {
    console.log("ctCreateTripList: abort (not logged in)");
    return;
  }

  ctApiCall("planlagt_list_editable", {}, function (available, error) {
    // No trips is an error answer too ("Ingen turer funnet"): only report real failures
    if (ctIsServiceError(error)) ctNotifyApiError(error);
    const hasTrips = Array.isArray(available) && available.length > 0;

    // build the <option> list robustly
    if (hasTrips) {
      optionsHtml = available.map(function (item) {
        return '<option value="' + ctEsc(item.id) + '">' + ctEsc(item.turnavn) + '</option>';
      }).join("");
    } else {
      // fallback when no trips are found
      optionsHtml = '<option value="" disabled selected>' + ctTH('menu.notrips', 'No trips or lists to add caches to') + '</option>';
    }

    // If the select already exists in the DOM, update it. Remember the trip selected on this page first:
    // re-rendering the options resets the selection.
    const $sel = $("#cachetur-tur-valg");
    const currentTrip = $sel.length ? $sel.val() : null;
    if ($sel.length) {
      $sel.html(optionsHtml);
    }

    // HTML for the header (markup only): logo and label, trip, count, buttons in one row (ctInstallToolbarCss)
    const addTo = ctTH('menu.addto');
    const headerHtml =
      '<li id="cachetur-header" class="ct-toolbar">' +
      '<span id="cachetur-header-text">' +
      '<img class="ct-logo" src="https://cachetur.net/img/logo_top.png" alt="cachetur.no" title="' + ctTH('menu.loggedinas') + ' ' + ctEsc(_ctCacheturUser) + '"/>' +
      '<span class="ct-label">' + addTo + '</span>' +
      '</span>' +
      '<span class="ct-select-wrap"><select id="cachetur-tur-valg" aria-label="' + addTo + '">' + optionsHtml + '</select></span>' +
      '<span id="cachetur-tur-antall-container" class="ct-count" aria-live="polite"><span id="cachetur-tur-antall"></span></span>' +
      '<span class="ct-actions">' +
        ctToolbarButton('cachetur-tur-open', 'open', ctTH('menu.opentrip')) +
        ctToolbarButton('cachetur-tur-refresh', 'refresh', ctTH('menu.refresh')) +
        ctToolbarButton('cachetur-tur-add-ct-caches', 'showonmap', ctTH('menu.showonmap')) +
        ctToolbarButton('cachetur-tur-fitbounds', 'fitroute', ctTH('menu.fitroute')) +
      '</span>' +
      '</li>';

    function bindHeaderEvents() {
      const $tripSelector = $("#cachetur-tur-valg");
      if (!$tripSelector.length) return;

      /// no trips → disable buttons and done
      ctSyncTripTitle();
      if (!hasTrips) {
        $("#cachetur-tur-open,#cachetur-tur-refresh,#cachetur-tur-add-ct-caches,#cachetur-tur-fitbounds").prop('disabled', true);
        $("#cachetur-tur-antall").text("0");
        return;
      }

      // Keep the trip already selected on this page (a refresh, e.g. right after adding a cache). The stored value
      // is shared by all tabs, so another tab may have changed it; only use it on first load (or first option).
      let storedTrip = (currentTrip && $tripSelector.find('option[value="' + ctCss(currentTrip) + '"]').length)
        ? currentTrip
        : GM_getValue("cachetur_selected_trip", 0);
      if ($tripSelector.find('option[value="' + ctCss(storedTrip) + '"]').length === 0) {
        storedTrip = $tripSelector.children("option").first().val() || 0;
        GM_setValue("cachetur_selected_trip", storedTrip);
      }
      $tripSelector.val(storedTrip);
      ctSyncTripTitle();

      // load data for selected trip
      ctGetAddedCodes(storedTrip);
      ctGetTripRoute(storedTrip);

      // avoid double binding
      $("#cachetur-tur-open,#cachetur-tur-refresh,#cachetur-tur-add-ct-caches,#cachetur-tur-fitbounds").off("click");
      $tripSelector.off("change");

      $tripSelector.on("change", function () {
        const id = $tripSelector.val();
        ctSyncTripTitle();
        ctGetAddedCodes(id);
        ctGetTripRoute(id);
        GM_setValue("cachetur_selected_trip", id);
        GM_setValue("cachetur_last_action", Date.now());
      });

      $("#cachetur-tur-open").on("click", function () {
        const selected = $tripSelector.val();
        let url = "https://cachetur.no/";
        if (selected.endsWith("L")) url += "liste/" + selected.slice(0, -1);
        else url += "fellestur/" + selected;
        GM_openInTab(url);
      });

      $("#cachetur-tur-refresh").on("click", function () {
        const id = $tripSelector.val();
        $("#cachetur-tur-antall").text("\u2026");

        ctApiCall("planlagt_list_editable", {}, function (avail, error) {
          if (ctIsServiceError(error)) ctNotifyApiError(error);
          const ok = Array.isArray(avail) && avail.length > 0;
          let opts = ok ? avail.map(it => '<option value="' + ctEsc(it.id) + '">' + ctEsc(it.turnavn) + '</option>').join("") :
                          '<option value="" disabled selected>' + ctTH('menu.notrips', 'No trips or lists to add caches to') + '</option>';

          $tripSelector.empty().append(opts);
          if (ok) {
            // Keep the selected trip; if it is gone, select the first one (as on first load)
            let next = id;
            if (!$tripSelector.find('option[value="' + ctCss(next) + '"]').length) {
              next = $tripSelector.children("option").first().val();
              GM_setValue("cachetur_selected_trip", next);
            }
            $tripSelector.val(next);
            ctSyncTripTitle();
            $("#cachetur-tur-open,#cachetur-tur-add-ct-caches").prop('disabled', false);
            ctGetAddedCodes(next);
            ctGetTripRoute(next);
          } else {
            // No trips any more: forget the previous trip's codes
            $("#cachetur-tur-open,#cachetur-tur-add-ct-caches,#cachetur-tur-fitbounds").prop('disabled', true);
            _ctCodesAdded = [];
            _ctCodesTrip = null;
            ctUpdateAddImage();
            ctSyncTripTitle();
            $("#cachetur-tur-antall").text("0");
          }
          GM_setValue("cachetur_last_action", Date.now());
        });
      });

      $("#cachetur-tur-add-ct-caches").on("click", function () {
        const id = $tripSelector.val();
        ctAddCacheMarkersToMap(id);
      });

      $("#cachetur-tur-fitbounds").on("click", function () {
        const map = ctGetUnsafeLeafletObject();
        if (map && unsafeWindow.cacheturRouteLayer) {
          map.fitBounds(unsafeWindow.cacheturRouteLayer.getBounds());
        }
        if (_ctPage === "gc_map_new") {
          $("#clear-map-control").trigger("click");
        }
      });
    }

    // inject header (avoid duplicates)
 function injectHeaderOnce() {
      if (document.getElementById("cachetur-header")) {
        bindHeaderEvents();
        return;
      }
      const useOldTopbar = ($('#GClh_II_running')[0] && $('gclh_nav#ctl00_gcNavigation')[0]);
      if (useOldTopbar) ctPrependToHeader2(headerHtml);
      else ctPrependToHeader(headerHtml);
      ctStyleToolbar();
      bindHeaderEvents();
    }

    injectHeaderOnce();

    // Re-inject on SPA updates (map_new/geotours/live)
    if (["gc_gctour","gc_map_new"].includes(_ctPage) && !window.__cacheturHeaderWatcher) {
      window.__cacheturHeaderWatcher = true;
      const mo = new MutationObserver(function () {
        if (_ctCacheturUser && !document.getElementById("cachetur-header")) {
          injectHeaderOnce();
        }
      });
      try { mo.observe(document.body, { childList: true, subtree: true }); } catch {}
    }
  });
}


function ctGetAddedCodes(id) {
    ctApiCall("planlagt_get_codes", {
            "tur": id,
            "useid": false
        },
        function(codes, error) {
            if (ctIsServiceError(error)) ctNotifyApiError(error);
            // Another trip was selected while this was loading: its own answer will follow
            const $sel = $("#cachetur-tur-valg");
            if ($sel.length && String($sel.val()) !== String(id)) return;
            // A failed read keeps what we know about this trip; anything else replaces it. An empty trip answers
            // with an error and no codes, so switching to it clears the previous trip's codes.
            if (ctIsServiceError(error) && _ctCodesTrip === String(id)) return;

            _ctCodesTrip = String(id);
            _ctCodesAdded = [];
            if (Array.isArray(codes)) codes.forEach(ctRememberCode);

            ctUpdateAddImage();
            ctPGCMarkFound();
            ctPGCCheckVgps();
            ctCheckList();

            $('#cachetur-tur-antall').text(_ctCodesAdded.length);
        }
    );
}

// Counts route requests, so an answer for a trip/list that is no longer selected is ignored.
let _ctRouteRequest = 0;

// Removes the previous trip's route, waypoints and cache markers from the map.
function ctClearTripLayers(unsafeLeafletObject) {
    ["cacheturRouteLayer", "cacheturWaypointsLayer", "cacheturCacheLayer"].forEach(function (name) {
        try {
            if (unsafeWindow[name]) {
                unsafeLeafletObject.removeLayer(unsafeWindow[name]);
            }
        } catch (e) {
            console.warn("[Cachetur] Could not remove " + name + ":", e);
        }
        unsafeWindow[name] = null;
    });
}

function ctGetTripRoute(id) {
    const request = ++_ctRouteRequest;
    if (!id || id.endsWith('L')) {
        // A list (or nothing) is selected: it has no route, so clear the previous trip's layers.
        $("#cachetur-tur-fitbounds").prop('disabled', true);
        $("#cachetur-tur-add-ct-caches").prop('disabled', true);
        ctWhenLeafletMap(function (unsafeLeafletObject) {
            if (unsafeLeafletObject && request === _ctRouteRequest) {
                ctClearTripLayers(unsafeLeafletObject);
            }
        });
        return;
    }

    // On Project-GC the map may only be captured shortly after page load, so wait for it
    // (on all other pages ctWhenLeafletMap answers immediately, as before).
    ctWhenLeafletMap(function (unsafeLeafletObject) {
        if (!unsafeLeafletObject) {
            $("#cachetur-tur-fitbounds").prop('disabled', true);
            $("#cachetur-tur-add-ct-caches").prop('disabled', true);
            console.log("ERROR: Can't find leaflet object");
            return;
        }
        if (request !== _ctRouteRequest) return;
        ctDrawTripRoute(id, unsafeLeafletObject, request);
    });
}

function ctDrawTripRoute(id, unsafeLeafletObject, request) {
    // Clear the previous trip at once, also when the new one has no route or waypoints.
    ctClearTripLayers(unsafeLeafletObject);
    const isCurrent = function () {
        return request === undefined || request === _ctRouteRequest;
    };

    console.log("Attempting to fetch route for selected trip");

    ctApiCall("planlagt_get_route", {
            "tur": id
        },
        function(data) {
            if (!isCurrent()) return;
            if (unsafeWindow.cacheturRouteLayer) {
                unsafeLeafletObject.removeLayer(unsafeWindow.cacheturRouteLayer);
                unsafeWindow.cacheturRouteLayer = null;
            }

            if (data.length <= 0) {
                console.log("Couldn't find any route for given trip/list");
                $("#cachetur-tur-fitbounds").prop('disabled', true);
                return;
            }

            console.log("Route data received, constructing route");

            _routeLayer = L.polyline(data, {
                color: 'purple'
            });
            _routeLayer.getAttribution = function() {
                return 'Directions powered by <a href="https://www.graphhopper.com/" target="_blank">GraphHopper API</a>, delivered by <a href="https://cachetur.no">cachetur.no</a>';
            };
            unsafeWindow.cacheturRouteLayer = cloneInto(_routeLayer, unsafeWindow);

            console.log("Injecting route");
            unsafeLeafletObject.addLayer(unsafeWindow.cacheturRouteLayer);

            $("#cachetur-tur-fitbounds").prop('disabled', false);
            $("#cachetur-tur-add-ct-caches").prop('disabled', false);
        });

    ctApiCall("planlagt_get_noncaches", {
            "tur": id
        },
        function(data) {
            if (!isCurrent()) return;
            if (unsafeWindow.cacheturWaypointsLayer) {
                unsafeLeafletObject.removeLayer(unsafeWindow.cacheturWaypointsLayer);
                unsafeWindow.cacheturWaypointsLayer = null;
            }

            if (data.length <= 0) {
                console.log("Couldn't find any waypoints for given trip/list");
                return;
            }

            let markers = [];
            data.forEach(function(item) {
                markers.push(L.marker([item.lat, item.lon], {
                    icon: L.divIcon({
                        className: 'cachetur-map_marker',
                        iconSize: [18, 18],
                        riseOnHover: true,
                        html: '<div class="cachetur-map_marker_symbol " title="' + ctEsc(item.name) + '"><img src="' + ctEsc(item.typeicon) + '" /></div><span class="label label-default"></span>'
                    })
                }));
            });

            _waypointLayer = L.layerGroup(markers);
            unsafeWindow.cacheturWaypointsLayer = cloneInto(_waypointLayer, unsafeWindow);

            console.log("Injecting waypoints");
            unsafeLeafletObject.addLayer(unsafeWindow.cacheturWaypointsLayer);

            $("#cachetur-tur-fitbounds").prop('disabled', false);
            $("#cachetur-tur-add-ct-caches").prop('disabled', false);
        });
}

function ctAddCacheMarkersToMap(id) {
    console.log("Attempting to fetch cache coordinates for selected trip");

    // Wait for the map on Project-GC (immediate on all other pages)
    ctWhenLeafletMap(function (unsafeLeafletObject) {
        if (!unsafeLeafletObject) {
            $("#cachetur-tur-fitbounds").prop('disabled', true);
            $("#cachetur-tur-add-ct-caches").prop('disabled', true);
            console.log("ERROR: Can't find leaflet object");
            return;
        }
        ctAddCacheMarkersToLeafletMap(id, unsafeLeafletObject);
    });
}

function ctAddCacheMarkersToLeafletMap(id, unsafeLeafletObject) {
    ctApiCall("planlagt_get_cachecoordinates", {
            "tur": id
        },
        function(data, error) {
            if (ctIsServiceError(error)) ctNotifyApiError(error);
            if (unsafeWindow.cacheturCacheLayer) {
                unsafeLeafletObject.removeLayer(unsafeWindow.cacheturCacheLayer);
            }

            if (data.length <= 0) {
                console.log("Couldn't find any cache data for given trip/list");
                $("#cachetur-tur-fitbounds").prop('disabled', true);
                return;
            }

            console.log("Cache data received, constructing markers");

            let markers = [];
            data.forEach(function(item) {
                markers.push(L.marker([item.lat, item.lon], {
                    icon: L.divIcon({
                        className: 'cachetur-map_marker',
                        iconSize: [18, 18],
                        riseOnHover: true,
                        html: '<div class="cachetur-map_marker_symbol " title="' + ctEsc(item.name) + '"><img src="' + ctEsc(item.typeicon) + '" /></div><span class="label label-default"></span>'
                    })
                }));
            });

            _cacheLayer = L.layerGroup(markers);
            unsafeWindow.cacheturCacheLayer = cloneInto(_cacheLayer, unsafeWindow);

            console.log("Injecting caches");
            unsafeLeafletObject.addLayer(unsafeWindow.cacheturCacheLayer);

            $("#cachetur-tur-fitbounds").prop('disabled', false);
        });
}

function ctGetPublicLists(cache) {
    ctApiCall("cache_get_lists", {
            "code": cache
        },
        function(data) {
            if (data.length <= 0) {
                console.log("Couldn't find any lists or trip templates for the given cache");
                return;
            }

            console.log("Injecting list of lists");
            let alternate = false;
            let listHtml = '<div class="CacheDetailNavigationWidget"><h3 class="WidgetHeader"><img src="https://cachetur.no/api/img/cachetur-15.png" /> Cachetur.no</h3><div class="WidgetBody"><ul class="BookmarkList">';
            data.forEach(function(list) {
                let listElement = '<li class="' + (alternate ? 'AlternatingRow' : '') + '"><a href="https://cachetur.no/' + (list.source === 'trip' ? 'fellestur' : 'liste') + '/' + ctEsc(encodeURIComponent(list.id)) + '">' + ctEsc(ctDecodeEntities(list.name)) + '</a><br>' + ctTH('template.by') + ' ' + ctEsc(ctDecodeEntities(list.owner)) + '</li>';
                alternate = !alternate;
                listHtml = listHtml + listElement;
            });
            listHtml = listHtml + '</ul></div></div>';

            $('.sidebar').append(listHtml);
        });
}

function ctGetPublicLists_gc_map_new(cache) {
    const activeCache = _ctNewMapActiveCache;
    ctApiCall("cache_get_lists", {
            "code": cache
        },
        function(data) {
            if (activeCache !== _ctNewMapActiveCache) return; // a late answer: another cache is open now
            if (data.length <= 0) {
                console.log("Couldn't find any lists or trip templates for the given cache");
                return;
            }

            console.log("Injecting list of lists to geocache ");
            let alternate = false;
            let listHtml = '<div class="cachetur-controls-container"><h3 class="WidgetHeader"><img src="https://cachetur.no/api/img/cachetur-15.png" /> Cachetur.no</h3><div class="WidgetBody"><h5>' + ctTH('lists.in') + '</h5>';
            data.forEach(function(list) {
                let listElement = '<li class="' + (alternate ? 'AlternatingRow' : '') + '"><a href="https://cachetur.no/' + (list.source === 'trip' ? 'fellestur' : 'liste') + '/' + ctEsc(encodeURIComponent(list.id)) + '">' + ctEsc(ctDecodeEntities(list.name)) + '</a><br>' + ctTH('template.by') + ' ' + ctEsc(ctDecodeEntities(list.owner)) + '</li>';
                alternate = !alternate;
                listHtml = listHtml + listElement;
            });
            listHtml = listHtml + '</ul></div></div>';

            $('.cachetur-controls-container').remove(); // the same cache was opened again before this answer
            $('.cache-preview-action-menu').prepend(listHtml);
        });
}

function ctGetUnsafeLeafletObject() {
    const resolvers = {
        "gc_map": () => unsafeWindow.MapSettings ? unsafeWindow.MapSettings.Map : null,
        "gc_map_new": () => unsafeWindow.cacheturGCMap || null,
        "gc_gctour":   () => unsafeWindow.cacheturGCMap || null,  // NY
        "bobil": () => unsafeWindow.map || null,
        // Old PGC globals first (backwards compatibility), then the map captured from Leaflet itself
        "pgc_map": () => (unsafeWindow.PGC_LiveMap ? unsafeWindow.PGC_LiveMap.map : (unsafeWindow.freeDraw && unsafeWindow.freeDraw.map ? unsafeWindow.freeDraw.map : null)) || ctPgcPickMap(),
        "pgc_map2": () => (unsafeWindow.PGC_LiveMap ? unsafeWindow.PGC_LiveMap.map : (unsafeWindow.freeDraw && unsafeWindow.freeDraw.map ? unsafeWindow.freeDraw.map : null)) || ctPgcPickMap(),
        "pgc_vgps": () => ctPgcPickMap()
    };
    const fn = resolvers[_ctPage];
    return fn ? fn() : null;
}

// --- Project-GC: capture the Leaflet map from Leaflet itself ---
// Since Nov 2026 Project-GC keeps its map in a closure (no PGC_LiveMap / freeDraw globals), so it
// can't be read from window. We get the instance through the page's own Leaflet (unsafeWindow.L):
//  - L.Map.addInitHook() catches maps created after we start;
//  - a short-lived sniffer on L.Map.prototype (fire/fireEvent/hasEventListeners, and listens for
//    Leaflet 1.x) catches an existing map the next time it handles an event. To make that happen
//    at once we dispatch a synthetic, non-bubbling mousemove on each .leaflet-container: Leaflet
//    0.7 listens for it on the container (Map._initEvents -> _fireMouseEvent), which calls
//    this.hasEventListeners('mousemove') and, only if the page listens, this.fire('mousemove').
//    That is the least invasive event (no click/drag/zoom side effects).
// The sniffer is removed again as soon as a map is found (or after CT_MAP_WAIT_MS).

// ctWhenLeafletMap(cb): calls cb(map) once the Leaflet map is known, or cb(null) after
// CT_MAP_WAIT_MS. Only waits on PGC map pages; elsewhere it answers immediately, as before.
function ctWhenLeafletMap(cb) {
    const call = function (map) {
        try { cb(map || null); } catch (e) { console.error("[Cachetur] Leaflet map callback failed:", e); }
    };
    const map = ctGetUnsafeLeafletObject();
    if (map || !ctIsPgcMapPage()) {
        if (map && !_ctPgcMapLogged && ctIsPgcMapPage()) {
            _ctPgcMapLogged = true;
            console.log("[Cachetur] Leaflet map found via " + (_ctPgcMaps.indexOf(map) !== -1 ? "Leaflet capture" : "PGC_LiveMap/freeDraw global"));
        }
        call(map);
        return;
    }
    const waiter = { call: call, timer: null };
    waiter.timer = setTimeout(function () {
        const i = _ctLeafletWaiters.indexOf(waiter);
        if (i !== -1) _ctLeafletWaiters.splice(i, 1);
        call(ctGetUnsafeLeafletObject()); // null -> caller logs "ERROR: Can't find leaflet object"
    }, CT_MAP_WAIT_MS);
    _ctLeafletWaiters.push(waiter);
    ctPgcStartMapCapture();
}

// Firefox content-script sandbox (Greasemonkey 4, some Firefox setups): page objects may reach us
// as Xray wrappers that hide page-defined methods; waive them. Elsewhere this is a no-op.
function ctPageObj(o) {
    try { return (o && o.wrappedJSObject) ? o.wrappedJSObject : o; } catch (e) { return o; }
}

// Functions installed into page objects must be exported to the page in the Firefox sandbox.
function ctPageFn(fn) {
    try { if (typeof exportFunction === "function") return exportFunction(fn, unsafeWindow); } catch (e) { /* fall through */ }
    return fn;
}

// Best captured map: still in the document, not a minimap (those live inside a map control),
// largest container (the Live map fills the page).
function ctPgcPickMap() {
    let best = null, bestArea = -1;
    for (const m of _ctPgcMaps) {
        try {
            const c = m._container;
            if (!c || !c.isConnected) continue;
            if (c.closest(".leaflet-control, .leaflet-control-container")) continue;
            const area = (c.offsetWidth || 0) * (c.offsetHeight || 0);
            if (area > bestArea) { best = m; bestArea = area; }
        } catch (e) { /* ignore dead maps */ }
    }
    return best;
}

function ctPgcRememberMap(map, via) {
    map = ctPageObj(map);
    if (!map || !map._container || _ctPgcMaps.indexOf(map) !== -1) return;
    _ctPgcMaps.push(map);
    _ctPgcMapsVia.push(via);
    // Let the current Leaflet call finish, then resolve (never do work inside Leaflet's own call)
    if (!_ctPgcFlushTimer) _ctPgcFlushTimer = setTimeout(ctPgcFlush, 0);
}

function ctPgcFlush() {
    _ctPgcFlushTimer = null;
    if (_ctPgcSniffer) ctPgcPokeContainers(); // same pass: capture any other loaded map too, so we pick the right one
    const map = ctPgcPickMap();
    if (!map) return;      // e.g. only a minimap so far - keep sniffing
    ctPgcStopMapCapture();
    if (!_ctPgcMapLogged) {
        _ctPgcMapLogged = true;
        console.log("[Cachetur] Leaflet map found via " + (_ctPgcMapsVia[_ctPgcMaps.indexOf(map)] || "Leaflet capture") + " (Leaflet " + ((ctPageObj(unsafeWindow.L) || {}).version || "?") + ", " + _ctPgcMaps.length + " map(s) seen)");
    }
    _ctLeafletWaiters.splice(0).forEach(function (w) {
        clearTimeout(w.timer);
        w.call(map);
    });
}

// Synthetic, non-bubbling mousemove in the middle of each map container (see comment above).
function ctPgcPokeContainers() {
    document.querySelectorAll(".leaflet-container").forEach(function (el) {
        try {
            const r = el.getBoundingClientRect();
            el.dispatchEvent(new MouseEvent("mousemove", {
                bubbles: false,
                cancelable: true,
                clientX: r.left + r.width / 2,
                clientY: r.top + r.height / 2
            }));
        } catch (e) { /* ignore */ }
    });
}

function ctPgcStartSniffer(PL) {
    if (_ctPgcSniffer) return;
    const proto = PL.Map.prototype;
    const saved = [];
    ["fire", "fireEvent", "hasEventListeners", "listens"].forEach(function (name) {
        try {
            const orig = proto[name];
            if (typeof orig !== "function") return;
            const own = Object.prototype.hasOwnProperty.call(proto, name);
            proto[name] = ctPageFn(function () {
                try { ctPgcRememberMap(this, "Leaflet event sniffer"); } catch (e) { /* never break the page */ }
                return orig.apply(this, arguments);
            });
            saved.push({ name: name, orig: orig, own: own });
        } catch (e) { /* ignore */ }
    });
    _ctPgcSniffer = { proto: proto, saved: saved };
}

function ctPgcStopSniffer() {
    if (!_ctPgcSniffer) return;
    const proto = _ctPgcSniffer.proto;
    _ctPgcSniffer.saved.forEach(function (s) {
        try {
            if (s.own) proto[s.name] = s.orig;
            else delete proto[s.name]; // was inherited (Leaflet 1.x): drop our own copy again
        } catch (e) { /* ignore */ }
    });
    _ctPgcSniffer = null;
}

function ctPgcStopMapCapture() {
    if (_ctPgcCaptureTimer) clearInterval(_ctPgcCaptureTimer);
    _ctPgcCaptureTimer = null;
    ctPgcStopSniffer();
}

// Start (or extend) capturing; retried every second until a map is found or CT_MAP_WAIT_MS passes.
function ctPgcStartMapCapture() {
    _ctPgcCaptureDeadline = Date.now() + CT_MAP_WAIT_MS;
    if (_ctPgcCaptureTimer) return;
    const tick = function () {
        if (ctPgcPickMap()) { ctPgcFlush(); return; } // resolves waiters and stops capturing
        if (Date.now() > _ctPgcCaptureDeadline) { ctPgcStopMapCapture(); return; }
        try {
            const PL = ctPageObj(unsafeWindow.L);
            if (!PL || !PL.Map || !PL.Map.prototype) return; // Leaflet not loaded yet
            if (!_ctPgcInitHookAdded && typeof PL.Map.addInitHook === "function") {
                PL.Map.addInitHook(ctPageFn(function () {
                    try { ctPgcRememberMap(this, "L.Map init hook"); } catch (e) { /* never break the page */ }
                }));
                _ctPgcInitHookAdded = true; // stays installed (cheap); catches maps created later
            }
            ctPgcStartSniffer(PL);
            ctPgcPokeContainers();
        } catch (e) {
            console.warn("[Cachetur] Leaflet map capture failed:", e);
        }
    };
    _ctPgcCaptureTimer = setInterval(tick, 1000);
    tick();
}

function ctInitAddLinks() {
  if (_ctCacheturUser === "") return;

  switch (_ctPage) {
    case "gc_geocache":
      ctAddToCoordInfoLink($("#ctl00_ContentBody_CoordInfoLinkControl1_uxCoordInfoCode"));
      tvinfostart();
      break;

    case "gc_bmlist":
      ctAddSendListButton();
      break;

    case "gc_map":
      // If Google Maps is loaded -> show warning and stop further processing
      if (document.querySelector("script[src*='//maps.googleapis.com/']")) {
        ctWaitForElements(".map-cta", function () {
          $(".map-wrapper").append(
            '<large style="color:red; position:absolute; top:62px; right:25px;">' +
              ctTH("alerts.google") +
            "</large>"
          );
        }, { once: true, timeout: 30000 });
        tvinfostart();
        return;
      }
      ctInstallGcPopupWatcher();
      tvinfostart();
      break;

    case "gc_gctour":
      ctInstallGcPopupWatcher();
      tvinfostart();
      break;

    case "gc_map_new":
      ctWatchNewMap();
      break;

   case "pgc_map":
        ctInitPGCMap();
    break;

    case "pgc_map2":
        ctInitPGCMap();
    break;

    case "pgc_vgps":
      ctAddSendPgcVgpsButton();
      ctWatchVgpsMap();
      break;
  }
}

// Shared watcher for gc_map and gc_gctour (with loop protection)
function ctInstallGcPopupWatcher() {
 console.log("start mutationobserver");
    let targetNode = document.body;
    let config = {
        attributes: true,
        childList: true,
        subtree: true
    };

    // Callback function to execute when mutations are observed
    let callback = function(mutationsList, observer) {
        // Check if there are any .code elements present
        let codeElements = targetNode.getElementsByClassName("code");
        if (codeElements.length === 0) {
            return; // Exit if no .code elements are found
        }

        // Get the cache code from the first .code element
        let cacheCode = codeElements[0].innerText;

        // If the cache code hasn't changed, exit
        if (cacheCode === _ctBrowseMapActiveCache) {
            return;
        }

        // Update the active cache code
        _ctBrowseMapActiveCache = cacheCode;

        // Update the data attribute and call the necessary functions
        $(".cachetur-add-code").data("code", cacheCode);
        ctAddToCoordInfoLink($('.code'));
        ctUpdateAddImage();
    };

    // Create an instance of MutationObserver with the callback
    let observer = new MutationObserver(callback);

    // Start observing the target node for configured mutations
    if (targetNode) {
        observer.observe(targetNode, config);
        console.log("MutationObserver is set up to watch for changes on browse map.");
    } else {
        console.error("Target node #gmCacheInfo not found.");
    }

    // Event listener for clicks on .cachetur-add-code elements
    $("body").on("click", ".cachetur-add-code", function(evt) {
        evt.stopImmediatePropagation();
        evt.preventDefault();

        let tur = $("#cachetur-tur-valg").val();
        let img = $(this);
        let code = img.data("code");

        ctApiCall("planlagt_add_codes", {
            tur: tur,
            code: code
        }, function(data, error) {
            if (data === "Ok") {
                ctRememberCode(code);
                ctNoteAddedToTrip(tur, code);
                ctUpdateAddImage(true);
                $('#cachetur-tur-antall').text(_ctCodesAdded.length);
            } else {
                ctNotifyApiError(error);
                if (_ctPage === "gc_geocache") {
                    img.addClass("cachetur-add-code-error");
                } else if (_ctPage === "gc_map") {
                    img.html('<img src="https://cachetur.no/api/img/cachetur-15-error.png" /> ' + ctTH('send'));
                } else {
                    img.attr("src", "https://cachetur.no/api/img/cachetur-15-error.png");
                }
            }
        });
    });
}

function ctWatchNewMap() {
    console.log("start mutationobserver on new search map");
    let targetNode = document.body;
    let config = {
        attributes: true,
        childList: true,
        subtree: true
    };
    let callback = function(mutationsList, observer) {

        if (document.getElementsByClassName("primary log-geocache").length === 0) {
            return;
        }
        let cacheCode = document.getElementsByClassName("cache-metadata-code")[0].innerText;

        if (cacheCode === _ctNewMapActiveCache) {
            return;
        }
        _ctNewMapActiveCache = cacheCode;
        // The panel may be reused for the next cache: remove our blocks for the previous one, and let D/T run again
        $("ul#cachetur-controls-container").prev("br").remove();
        $("ul#cachetur-controls-container, ul#cachetur-found-by-container, .cachetur-controls-container, .ct-dtinfo").remove();
        $(".cache-preview-attributes").removeAttr("data-ct-dt");
        $(".cachetur-add-code").data("code", cacheCode);
        ctAddToCoordInfoLink($('.cache-metadata-code'));
        ctUpdateAddImage();

    };


    let observer = new MutationObserver((callback));
    observer.observe(targetNode, config);

    $("body").on("click", ".cachetur-add-code", function(evt) {
        evt.stopImmediatePropagation();
        evt.preventDefault();

        let tur = $("#cachetur-tur-valg").val();
        let img = $(this);
        let code = img.data("code");
        ctApiCall("planlagt_add_codes", {
            tur: tur,
            code: code

        }, function(data, error) {
            if (data === "Ok") {
                ctRememberCode(code);
                ctNoteAddedToTrip(tur, code);
                ctUpdateAddImage(true);
                $('#cachetur-tur-antall').text(_ctCodesAdded.length);
            } else {
                ctNotifyApiError(error);
                if (_ctPage === "gc_geocache") {
                    img.addClass("cachetur-add-code-error");
                } else if (_ctPage === "gc_map") {
                    img.html('<img src="https://cachetur.no/api/img/cachetur-15-error.png" /> ' + ctTH('send'));
                } else {
                    img.attr("src", "https://cachetur.no/api/img/cachetur-15-error.png");
                }
            }
        });

    });

}

// --- PGC init: put our icon in every cache popup ---
// Project-GC's own "Add to Virtual GPS" icon in the popup (our row goes below it): "addtovgps" until Dec 2026,
// "add-to-vgps" since. The popup is recognised by its coord.info link, so another rename only moves our row.
const CT_PGC_VGPS_ICON = ".addtovgps, .add-to-vgps";

function ctInitPGCMap() {
    if (!ctIsPgcMapPage()) return;
    if (window.__ctPGCInitDone) return;
    window.__ctPGCInitDone = true;

    // Caches that are on the trip: a green ring and tint. No border or size, which would move the marker.
    GM_addStyle(".cachetur-marker-added { background-color: rgba(26, 156, 60, 0.5) !important; box-shadow: 0 0 0 3px #1a9c3c, 0 0 0 4px #fff !important; border-radius: 6px; }");

    // The marker behind an open pop-up gets the pop-up's code
    function rememberMarkerCode(code) {
        const map = ctGetUnsafeLeafletObject();
        const marker = map && map._popup && map._popup._source;
        if (!marker || !marker._icon) return;
        _ctPgcMarkerCodes.set(marker, code);
        ctPGCCheckAndMarkLayer(marker);
    }

    function injectIntoPopup(content) {
        try {
            if (!content.isConnected) return;
            const link = content.querySelector("a[href*='//coord.info/']");
            if (!link) return;
            const code = (link.href.split(".info/")[1] || "").toUpperCase();
            rememberMarkerCode(code);
            const own = content.querySelector(".cachetur-add-code");
            if (own) {
                if (String(own.getAttribute("data-code") || "").toUpperCase() === code) return;
                // Project-GC reused the popup for another cache: our controls belong to the previous one
                $(content).find(".cachetur-pgc-toolbar, .cachetur-add-code, .cachetur-found-by-container, .cachetur-pgc-break").remove();
            }
            ctAddToVGPSLink($(link).parent());
        } catch (err) {
            console.error("[Cachetur] Injection error:", err);
        }
    }

    // Batch: Project-GC changes a popup in several steps, and our own changes to it are seen here too
    const pending = new Set();
    let flushTimer = null;
    function schedule(content) {
        if (!content) return;
        pending.add(content);
        if (flushTimer) return;
        flushTimer = setTimeout(function () {
            flushTimer = null;
            const contents = Array.from(pending);
            pending.clear();
            contents.forEach(injectIntoPopup);
        }, 60);
    }

    // New popups, popups whose content is loaded or replaced later, and popups reused for another cache
    new MutationObserver(function (mutations) {
        for (const m of mutations) {
            const inside = m.target.closest?.(".leaflet-popup-content");
            if (inside) {
                schedule(inside);
                continue;
            }
            m.addedNodes?.forEach(function (n) {
                if (n.nodeType !== 1) return;
                if (n.matches(".leaflet-popup-content")) schedule(n);
                else n.querySelectorAll(".leaflet-popup-content").forEach(schedule);
            });
        }
    }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-cacheid", "href"]
    });
    document.querySelectorAll(".leaflet-popup-content").forEach(schedule); // already open
    console.log("[Cachetur] Watching Project-GC cache popups");

    // Marking caches that are on the trip needs the map itself, which may only be captured shortly after page load
    ctWhenLeafletMap(function (map) {
        if (!map) return;
        map.on("layeradd", function (layer) {
            setTimeout(function () {
                try { ctPGCCheckAndMarkLayer(layer); } catch (err) {
                    console.error("[Cachetur] layeradd error:", err);
                }
            }, 50);
        });
    });
}

function ctAddToVGPSLink(vgps) {
  // Guard: ensure we have a jQuery object
  if (!vgps || !vgps.length) return;

  // Inject only if the Cachetur button is not already present
  if (vgps.find(".cachetur-add-code").length === 0) {
    // Prefer the coord.info link when extracting the GC code
    const cacheLink = vgps.find("a[href*='//coord.info/']")[0] || vgps.find("a")[0];
    if (!cacheLink) return;

    // Extract GC code robustly
    let gcCode = "";
    try {
      gcCode = (cacheLink.href.split(".info/")[1] || "").toUpperCase();
      if (!gcCode) {
        const m = (cacheLink.text || "").match(/GC[A-Z0-9]+/i);
        if (m) gcCode = m[0].toUpperCase();
      }
    } catch (e) {
      console.warn("[Cachetur] Failed to extract GC code:", e);
      return;
    }
    if (!gcCode) return;

    // Clean any stale controls if popup DOM was reused
    vgps.find(".cachetur-controls-container").remove();

    // Inject Cachetur button (same look & feel as before)
    vgps.append(
      '<br class="cachetur-pgc-break"><img src="https://cachetur.no/api/img/cachetur-15.png" ' +
      'title="' + ctTH("send") + '" class="cachetur-add-code" ' +
      'style="cursor: pointer; left:20px;" data-code="' + ctEsc(gcCode) + '" /><br class="cachetur-pgc-break"> '
    );

    console.log("[Cachetur] Injected Cachetur button for", gcCode);
    ctUpdateAddImage();
  }

  // Bind delegated click handler once (prevents duplicate bindings across popups)
  if (!window.__ctAddCodeClickBound) {
    window.__ctAddCodeClickBound = true;

    $(document)
      .off("click.ct", ".cachetur-add-code")
      .on("click.ct", ".cachetur-add-code", function (evt) {
        evt.stopImmediatePropagation();
        evt.preventDefault();

        const tur  = $("#cachetur-tur-valg").val();
        const $btn = $(this);
        const code = String($btn.data("code") || "").toUpperCase();

        ctApiCall("planlagt_add_codes", { tur: tur, code: code }, function (data, error) {
          if (data === "Ok") {
            ctRememberCode(code);
            ctNoteAddedToTrip(tur, code);
            ctUpdateAddImage(true);
            $("#cachetur-tur-antall").text(_ctCodesAdded.length);

            // Refresh the Cachetur header/select/count immediately (no page reload)
            try { ctCreateTripList(); } catch (e) { console.warn("[Cachetur] ctCreateTripList refresh failed:", e); }
          } else {
            ctNotifyApiError(error);
            // Show error state on the button icon
            $btn.attr("src", "https://cachetur.no/api/img/cachetur-15-error.png");
          }
        });

        GM_setValue("cachetur_last_action", Date.now());
      });
  }
}

function ctAddToCoordInfoLink(code) {
    if (!code || !code.length) return;

    // Extract GC code from element text or coord.info href
    function extractGcCode($el) {
        try {
            if ($el.is("a[href*='//coord.info/']")) {
                const href = String($el.attr("href") || "");
                return href.split("/").pop().trim().toUpperCase();
            }
            const txt = ($el.text() || $el.html() || "").trim();
            const m = txt.match(/GC[A-Z0-9]+/i);
            return (m ? m[0] : txt).toUpperCase();
        } catch(_) { return ""; }
    }

    // Find a stable root for the popup (varies across views)
    function findRoot($from) {
        return $from.closest(".map-item, #gmCacheInfo, .geotour-cache-info, #box, .leaflet-popup-content");
    }

    // Insert AFTER the last ".links Clear" if present; otherwise after heading or at the end
    function insertAfterLinks($root, html) {
        if (!$root || !$root.length) return;

        // Remove stale controls (popups often reuse DOM)
        $root.find("> .cachetur-controls-container, .links.Clear > .cachetur-controls-container").remove();

        const $lastLinks = $root.find("> .links.Clear").last();
        if ($lastLinks.length) { $lastLinks.after(html); return; }

        const $heading = $root.find("> h3, > h4").last();
        if ($heading.length) { $heading.after(html); return; }

        $root.append(html);
    }

    const gcCode = extractGcCode(code);
    if (!gcCode) return;

    if (_ctPage === "gc_map") {
        // === Revert to 3.5.1.4 behaviour for classic browse map ===
        // 1) Place our control as a new ".links Clear" block inside the map-item (same spot as 3.5.1.4)
        const $root = findRoot(code);
        if (!$root || !$root.length) return;

        // Clean old control (same as 3.5.1.4 did implicitly by re-render)
        $root.find(".cachetur-controls-container").remove();

        const html =
            '<div class="links Clear cachetur-controls-container">' +
              '<a href="#" class="cachetur-add-code" style="cursor:pointer;" data-code="' + ctEsc(gcCode) + '">' +
                '<img src="https://cachetur.no/api/img/cachetur-15.png" /> ' + ctTH("send") +
              '</a>' +
            '</div>';

        // Append (3.5.1.4 used "code.parent().append(...)" which resolved to the same map-item container)
        $root.append(html);

        // 2) Bind a DIRECT click handler like 3.5.1.4 (avoid relying on delegated bubbling)
        const $btn = $root.find(".cachetur-controls-container .cachetur-add-code");
        $btn.off("click.ctaMap").on("click.ctaMap", function (evt) {
            evt.preventDefault();
            evt.stopImmediatePropagation();

            const tur = $("#cachetur-tur-valg").val();
            const $self = $(this);
            const gc    = String($self.data("code") || "").toUpperCase();

            // Basic busy guard to avoid double-send on rapid clicks
            if ($self.data("ctaBusy")) return false;
            $self.data("ctaBusy", true);

            ctApiCall("planlagt_add_codes", { tur: tur, code: gc }, function (res, error) {
                // Accept both legacy "Ok" and object {ok:true}
                const success = (res === "Ok") || (res && res.ok === true);

                if (success) {
                    ctRememberCode(gc);
                    ctNoteAddedToTrip(tur, gc);
                    ctUpdateAddImage(true);
                    $("#cachetur-tur-antall").text(_ctCodesAdded.length);
                } else {
                    ctNotifyApiError(error);
                    // Keep the old visual error for gc_map (as in 3.5.1.4)
                    $self.html('<img src="https://cachetur.no/api/img/cachetur-15-error.png" /> ' + ctTH("send"));
                }

                // Release lock shortly after response
                setTimeout(() => $self.data("ctaBusy", false), 600);
            });

            GM_setValue("cachetur_last_action", Date.now());
            return false;
        });

        // Update icon to reflect current state
        ctUpdateAddImage();
        return; // leave all other pages untouched

    } else if (_ctPage === "gc_geocache") {
        // Cache details page (unchanged)
        ctGetPublicLists(gcCode);
        $(".CacheDetailNavigation").append(
            '<ul id="cachetur-controls-container"><li>' +
            '<a href class="cachetur-add-code" style="cursor:pointer;" data-code="' + ctEsc(gcCode) + '">' +
            ctTH("send") + '</a></li></ul>'
        );

   } else if (_ctPage === "gc_gctour") {
    // Geotour: place control as the last child of #box (fallback to root if #box is missing)
    const $root = findRoot(code);
    if (!$root || !$root.length) return;

    // Prefer #box if present
    const $host = $root.find("#box").first().length ? $root.find("#box").first() : $root;

    // Remove any previous Cachetur controls (popup DOM is often reused)
    $host.find("> .cachetur-controls-container, .links.Clear > .cachetur-controls-container").remove();

    // Build control (button avoids anchor default navigation/refresh)
    const html =
      '<div class="links Clear cachetur-controls-container">' +
        '<button type="button" class="cachetur-add-code" ' +
                'style="cursor:pointer; background:none; border:none; padding:0;" ' +
                'data-code="' + ctEsc(gcCode) + '">' +
          '<img src="https://cachetur.no/api/img/cachetur-15.png" /> ' + ctTH("send") +
        '</button>' +
      '</div>';

    // Always append as last child of #box (or root fallback)
    $host.append(html);

    // Direct click binding (not dependent on delegated bubbling)
    const $btn = $host.find(".cachetur-controls-container .cachetur-add-code");
    $btn.off("click.ctaGctour").on("click.ctaGctour", function(evt){
        evt.preventDefault();
        evt.stopImmediatePropagation();

        const tur = $("#cachetur-tur-valg").val();
        const $self = $(this);
        const gc    = String($self.data("code") || "").toUpperCase();

        // Simple in-flight guard
        if ($self.data("ctaBusy")) return false;
        $self.data("ctaBusy", true);

        ctApiCall("planlagt_add_codes", { tur: tur, code: gc }, function(res, error){
            const success = (res === "Ok") || (res && res.ok === true);
            if (success) {
                ctRememberCode(gc);
                ctNoteAddedToTrip(tur, gc);
                ctUpdateAddImage(true);
                $("#cachetur-tur-antall").text(_ctCodesAdded.length);
            } else {
                ctNotifyApiError(error);
                // Use same error visual as gc_map/gctour
                $self.html('<img src="https://cachetur.no/api/img/cachetur-15-error.png" /> ' + ctTH("send"));
            }
            setTimeout(() => $self.data("ctaBusy", false), 600);
        });

        GM_setValue("cachetur_last_action", Date.now());
        return false;
    });

    // Refresh UI state/icons
    ctUpdateAddImage();


    } else if (_ctPage === "pgc_map") {
        // Project-GC (unchanged)
        const $root = findRoot(code);
        insertAfterLinks($root,
            '<div class="links Clear cachetur-controls-container">' +
              '<a href="#" class="cachetur-add-code" style="cursor:pointer;" data-code="' + ctEsc(gcCode) + '">' +
                '<img src="https://cachetur.no/api/img/cachetur-15.png" /> ' + ctTH("send") +
              '</a>' +
            '</div>'
        );
        ctUpdateAddImage();

    } else if (_ctPage === "pgc_map2") {
        // Project-GC (unchanged)
        const $root = findRoot(code);
        insertAfterLinks($root,
            '<div class="links Clear cachetur-controls-container">' +
              '<a href="#" class="cachetur-add-code" style="cursor:pointer;" data-code="' + ctEsc(gcCode) + '">' +
                '<img src="https://cachetur.no/api/img/cachetur-15.png" /> ' + ctTH("send") +
              '</a>' +
            '</div>'
        );
        ctUpdateAddImage();

    } else if (_ctPage === "gc_map_new") {
        // New GC map (unchanged)
        $(".cache-preview-action-menu").prepend(
            '<br><ul id="cachetur-controls-container"><li>' +
            '<img src="https://cachetur.no/api/img/cachetur-15.png" />' +
            '<a href class="cachetur-add-code" style="cursor:pointer;" data-code="' + ctEsc(gcCode) + '"> ' +
            ctTH("send") + '</a></li></ul>'
        );
        ctGetPublicLists_gc_map_new(gcCode);
        tvinfostart();
        ctUpdateAddImage();

    } else {
        // Fallback (unchanged)
        const img =
            '<img src="https://cachetur.no/api/img/cachetur-15.png" title="' + ctTH("send") + '" ' +
            'class="cachetur-add-code" style="cursor:pointer;" data-code="' + ctEsc(gcCode) + '" /> ';
        code.prepend(img);
        ctUpdateAddImage();
    }

    // Keep the global delegated handler as a safety net for other pages/new nodes
    if (!window.__ctAddCodeClickBound) {
        window.__ctAddCodeClickBound = true;
        $(document)
            .off("click.cacheturAddCode")
            .on("click.cacheturAddCode", ".cachetur-add-code", function (evt) {
                // Only use the delegated path if no direct handler is bound
                const $self = $(this);
                const hasDirect = $._data(this, "events")?.click?.some(h => h.namespace === "ctaMap");
                if (hasDirect) return; // gc_map uses direct binding

                evt.preventDefault();
                evt.stopImmediatePropagation();

                const tur = $("#cachetur-tur-valg").val();
                const gc  = String($self.data("code") || "").toUpperCase();

                ctApiCall("planlagt_add_codes", { tur: tur, code: gc }, function (res, error) {
                    const success = (res === "Ok") || (res && res.ok === true);
                    if (success) {
                        ctRememberCode(gc);
                        ctNoteAddedToTrip(tur, gc);
                        ctUpdateAddImage(true);
                        $("#cachetur-tur-antall").text(_ctCodesAdded.length);
                    } else {
                        ctNotifyApiError(error);
                        if (_ctPage === "gc_geocache" || _ctPage === "gc_map_new") {
                            $self.addClass("cachetur-add-code-error").text(i18next.t("send"));
                        } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
                            $self.html('<img src="https://cachetur.no/api/img/cachetur-15-error.png" /> ' + ctTH("send"));
                        } else {
                            $self.attr("src", "https://cachetur.no/api/img/cachetur-15-error.png");
                        }
                    }
                });

                GM_setValue("cachetur_last_action", Date.now());
                return false;
            });
    }
}

    //fake update posted coordinates
function updatecoord() {
    if (_ctPage !== "gc_geocache") return;
    ctWaitForElements("#cachetur-tur-valg", function () {
        $('.LocationData').append('<span class="cachetur-header" id="copy"> <button id="cp_btn" title="' + ctTH('corrected.title') + '"><img src="https://raw.githubusercontent.com/cghove/bobil/main/l1515.png">' + ctTH('corrected.button') + '<img src="https://raw.githubusercontent.com/cghove/bobil/main/1515.png"></button> </span>');
        const button = document.getElementById("cp_btn");
        if (button) button.addEventListener("click", clipboard);
    }, { once: true, timeout: 60000 });

    function clipboard(evt) {
        evt.preventDefault();
        const text = $("#uxLatLon").text();
        const $temp = $("<input>");
        $("body").append($temp);
        $temp.val(text).select();
        document.execCommand("copy");
        $temp.remove();
        $("#uxLatLon").trigger("click");
        ctWaitForElements("#newCoordinates", function () {
            $('#newCoordinates').val(text);
            $(".btn-cc-parse").trigger("click");
        }, { once: true, timeout: 10000 });
    }
}



//end fake update posted coordinates

// A map on the Virtual GPS page itself, there from the start or opened later: the selected trip's route, the marks on
// the caches that are on the trip, and our icon in the pop-ups, as on Project-GC's other maps.
function ctWatchVgpsMap() {
    ctWaitForElements(".leaflet-container", function ($map) {
        if ($map.closest(".leaflet-control-container").length) return; // a minimap
        console.log("[Cachetur] Map found on the Virtual GPS page");
        ctInitPGCMap();
        const trip = $("#cachetur-tur-valg").val();
        if (!trip) return; // the trip list is still loading and draws the route itself
        $("#cachetur-tur-add-ct-caches").prop("disabled", false); // off while there was no map
        ctGetTripRoute(trip);
        ctPGCMarkFound();
    });
}

function ctAddSendPgcVgpsButton() {
    let container = $("#vgps_newList").parent();
    container.append('<button  type="button" class="btn btn-default btn-xs cachetur-send-vgps"><img src="https://cachetur.no/api/img/cachetur-15.png" title="' + ctTH('send') + '" style="cursor: pointer;" /> ' + ctTH('vgps.sendmarked') + '</button> ');
    container.append('<button  type="button" class="btn btn-default btn-xs cachetur-select-vgps"><img src="https://cachetur.no/api/img/cachetur-15.png" title="' + ctTH('vgps.markfromtrip') + '" style="cursor: pointer;" /> ' + ctTH('vgps.markfromtrip') + '</button> ');

    $(".cachetur-send-vgps").click(function(evt) {
        evt.stopImmediatePropagation();
        evt.preventDefault();

        ctPGCSendVGPSSelected();
    });

    $(".cachetur-select-vgps").click(function(evt) {
        evt.stopImmediatePropagation();
        evt.preventDefault();

        ctPGCSelectVGPS();
    });
}

function ctPGCSendVGPSSelected() {
    let selected = $("#vgpsTable").find(".jqgrow.ui-row-ltr.ui-widget-content.ui-state-highlight").find("[aria-describedby*='vgpsTable_gccode']").find("a").toArray();

    if (selected.length === 0) {
        return;
    }

    let tur = $("#cachetur-tur-valg").val();
    let codes = [];
    selected.forEach(function(item) {
        codes.push(item.text);
    });

    ctApiCall("planlagt_add_codes", {
        tur: tur,
        code: codes
    }, function(data, error) {
        if (data === "Ok") {
            ctGetAddedCodes(tur);
            ctGetTripRoute(tur);
            ctNotify(i18next.t('vgps.sent'), { type: "success" });
        } else {
            ctNotifyApiError(error, i18next.t('vgps.error'));
        }
    });

    GM_setValue("cachetur_last_action", Date.now());
}

function ctPGCSelectVGPS() {
    let inCachetur = $('.cachetur-pgc-added').closest('tr').toArray();

    if (inCachetur.length === 0) {
        return;
    }

    inCachetur.forEach(function(item) {
        $('#jqg_vgpsTable_' + item.id).prop('checked', true).trigger('click');
    });
}

function ctPGCMarkFound() {
  // Run on both PGC Live Map and other Tools maps that use Leaflet
  if (!ctIsPgcMapPage()) return;

  // The map may only be captured shortly after page load, so wait for it
  ctWhenLeafletMap(function (map) {
    if (!map) {
      console.warn("[Cachetur] ctPGCMarkFound: Leaflet map not found");
      return;
    }

    // Iterate over all layers and apply marker logic
    map.eachLayer(function (layer) {
      try {
        ctPGCCheckAndMarkLayer(layer);
      } catch (err) {
        console.error("[Cachetur] ctPGCMarkFound: error while marking layer:", err);
      }
    });
  });
}


// Codes read from an open pop-up, for markers that do not carry the code themselves
const _ctPgcMarkerCodes = new WeakMap();

// The GC code of a marker on a Project-GC map, from whatever carries it: the label (Leaflet 0.7 with the label plugin),
// the tooltip (Leaflet 1.x), the title or the pop-up. Labels start with the code ("GC123 - Name").
function ctPgcMarkerCode(marker) {
    const text = function (value) { return typeof value === "string" ? value : (value && value.outerHTML) || ""; };
    const options = marker.options || {};
    for (const value of [marker.label && marker.label._content, marker._tooltip && marker._tooltip._content, options.title, options.alt]) {
        const m = text(value).replace(/<[^>]*>/g, " ").match(/^\s*(GC[A-Z0-9]+\b|[A-Z0-9]+(?= - ))/i);
        if (m) return m[1];
    }
    const link = text(marker._popup && marker._popup._content).match(/coord\.info\/(GC[A-Z0-9]+)/i);
    return link ? link[1] : _ctPgcMarkerCodes.get(marker) || "";
}

function ctPGCCheckAndMarkLayer(layer) {
    const marker = layer.layer ? layer.layer : layer;
    const icon = marker._icon; // only markers have one, and only while they are on the map
    if (!icon || !icon.classList || icon.classList.contains("cachetur-map_marker")) return; // our own markers

    if (ctCodeAlreadyAdded(ctPgcMarkerCode(marker))) icon.classList.add("cachetur-marker-added");
    else icon.classList.remove("cachetur-marker-added");
}


function ctPGCCheckVgps() {
    if (_ctPage !== "pgc_vgps") return;

    $(".cachetur-pgc-added").remove();

    $("#vgpsTable").find(".jqgrow.ui-row-ltr.ui-widget-content").each(function() {
        let code = $(this).find("[aria-describedby*='vgpsTable_gccode']").find("a").html();
        if (ctCodeAlreadyAdded(code)) {
            $(this).find("[aria-describedby*='vgpsTable_name']").prepend('<img class="cachetur-pgc-added" src="https://cachetur.no/api/img/cachetur-15-success.png" title="' + ctTH('sent') + '"> ');
        }
    });
}

function ctAddSendListButton() {
    // The list page is a single-page app: add the button to every action bar it renders
    ctWaitForElements(".actions", function ($actions) {
        if ($actions.find(".cachetur-send-bmlist").length) return;
        console.log("Injecting send to cachetur button");
        const $button = $('<button type="button" class="cachetur-send-bmlist gc-button multi-select-action-bar-button gc-button-has-type gc-button-primary" style="margin-left: 5px;"><img src="https://cachetur.no/api/img/cachetur-15.png" title="' + ctTH('send') + '" style="cursor: pointer;" /> ' + ctTH('vgps.sendmarked') + '</button>');
        $actions.append($button);
        $button.on("click", function (evt) {
            evt.stopImmediatePropagation();
            evt.preventDefault();
            ctListSendSelected();
        });
    });
}

function ctListSendSelected() {
    if (_ctPage === "gc_bmlist") {
        console.log("Sending selected geocaches from gc_bmlist");
        let selected = $('.list-details-table tbody tr input[type="checkbox"]:checked');

        if (selected.length > 0) {
            let codes = [];
            let names = []; // Array to hold the names of the geocaches

            selected.each(function() {
                let code = $(this).closest("tr").find(".geocache-meta span").last().text().trim();
                codes.push(code);

                // Extract the geocache name from the anchor tag
                let name = $(this).closest("tr").find("a.text-grey-600").text().trim();
                names.push(name); // Add the name to the names array
            });

            let tur = $("#cachetur-tur-valg").val();

            ctApiCall("planlagt_add_codes", {
                tur: tur,
                code: codes
            }, function(data, error) {
                if (data === "Ok") {
                    ctGetAddedCodes(tur);
                    ctGetTripRoute(tur);

                    // Confirm with the names of the sent caches
                    ctNotify(i18next.t('vgps.sent') + ": " + names.join(", "), { type: "success" });

                    // Update the UI to reflect the sent status
                    selected.each(function() {
                        let code = $(this).closest("tr").find(".geocache-meta span").last().text().trim();
                        let correspondingRow = $(".list-details-table tbody tr").filter(function() {
                            return $(this).find(".geocache-meta span").last().text().trim() === code;
                        });

                        if (correspondingRow.length) {
                            correspondingRow.find(".sent-status").remove(); // Remove any existing status
                            correspondingRow.find("td.geocache-details").append('<span class="sent-status" style="color: green;"> - ' + ctTH('sent') + '</span>');
                        }
                    });
                } else {
                    ctNotifyApiError(error, i18next.t('vgps.error'));
                }
            });

            GM_setValue("cachetur_last_action", Date.now());
        }
    }
}

function ctCheckList() {
    if (_ctPage !== "gc_bmlist") return;

    ctWaitForElements(".list-details-table", function() {
        console.log("Checking list for added caches");
        $(".cachetur-bmlist-added").remove(); // Remove existing indicators

        $("table.list-details-table").find("tr").each(function() {
            let codeInfo = $(this).find(".geocache-meta span").last().text().trim();
            if (ctCodeAlreadyAdded(codeInfo)) {
                $(this).find(".geocache-meta").prepend('<img class="cachetur-bmlist-added" src="https://cachetur.no/api/img/cachetur-15-success.png" title="' + ctTH('sent') + '"> ');
            }
        });
    }, { once: true, timeout: 30000 });
}

function ctUpdateAddImage(codeAddedTo) {
    // Update all "send to cachetur" controls in the current popup(s)
    const imgs = $(".cachetur-add-code");
    if (imgs.length <= 0) return;

    imgs.each(function () {
        const img = $(this);
        const code = img.data("code");

        // Added just now OR previously added
        const codeIsAdded = codeAddedTo === code || ctCodeAlreadyAdded(code);

        // Keep existing behavior (e.g., found-by text on GC pages)
        ctSetIconForCode(code);

        // ---------- PGC: ensure a dedicated toolbar row placed BELOW vGPS ----------
        if (ctIsPgcMapPage()) {
            const content = img.closest('.leaflet-popup-content');
            const vgpsBr = content.find(CT_PGC_VGPS_ICON).first().next('br');

            // Create/find toolbar row
            let toolbar = content.find(".cachetur-pgc-toolbar");
            if (toolbar.length === 0) {
                toolbar = $('<div class="cachetur-pgc-toolbar" ' +
                    'style="display:block; clear:both; position:relative; height:18px; margin-top:4px; z-index:2;"></div>');
                if (vgpsBr.length) vgpsBr.after(toolbar); else toolbar.insertBefore(img);
            }

            // Move the "send" icon into the toolbar and position it (left: 20px)
            toolbar.append(img);
            img.css({ position: "absolute", top: 0, left: "20px", cursor: "pointer", zIndex: 2 });
            img.attr("title", codeIsAdded ? i18next.t('sent') : i18next.t('send'));
            img.attr("src", codeIsAdded
                ? "https://cachetur.no/api/img/cachetur-15-success.png"
                : "https://cachetur.no/api/img/cachetur-15.png");

            // If added → ensure comment + priorities exist (idempotent)
            if (codeIsAdded) {
                // Comment icon (left: 60px)
                if (toolbar.find('.cachetur-add-comment[data-code="' + ctCss(code) + '"]').length === 0) {
                    const commentControl = $(
                        '<img src="https://cachetur.no/api/img/cachetur-comment.png" ' +
                        ' data-code="' + ctEsc(code) + '" title="' + ctTH('comments.add') + '" ' +
                        ' class="cachetur-add-comment" ' +
                        ' style="position:absolute; top:0; left:60px; cursor:pointer; z-index:2;" />'
                    );
                    toolbar.append(commentControl);

                    // Dedicated click handler for PGC image button
                    commentControl.on("click", function (evt) {
                        // Prevent closing of Leaflet popup and default behavior
                        evt.stopImmediatePropagation();
                        evt.preventDefault();

                        const tur = $("#cachetur-tur-valg").val();
                        const commentImg = $(this);
                        const commentCode = commentImg.data("code");
                        const comment = prompt(i18next.t('comments.description'));
                        if (comment == null) return false; // User cancelled

                        ctApiCall("planlagt_add_code_comment", { tur: tur, code: commentCode, comment: comment }, function (data, error) {
                            if (data === "Ok" || (data && data.ok === true)) {
                                commentImg.attr("src", "https://cachetur.no/api/img/cachetur-comment-success.png")
                                          .attr("title", i18next.t('comments.saved'));
                            } else {
                                ctNotifyApiError(error, i18next.t('comments.error'));
                                commentImg.attr("src", "https://cachetur.no/api/img/cachetur-comment-error.png")
                                          .attr("title", i18next.t('comments.error'));
                            }
                        });

                        try { GM_setValue("cachetur_last_action", Date.now()); } catch (_) {}
                        return false;
                    });
                }

                // Priority icons (ctCreatePriorityControl skips the ones already there)
                ctCreatePriorityControl(img, code, 1);
                ctCreatePriorityControl(img, code, 2);
                ctCreatePriorityControl(img, code, 3);
                ctCreateBackupControl(img, code);
            } else {
                // Not added → keep only the send icon inside the toolbar on PGC
                const toolbarParent = img.parent();
                toolbarParent.find('.cachetur-add-comment, .cachetur-set-pri-1, .cachetur-set-pri-2, .cachetur-set-pri-3, .cachetur-set-backup').remove();
            }

            // Do NOT return; geocaching.com branches below should still execute for their pages
        }
        // ---------- /PGC toolbar handling ----------

        if (codeIsAdded) {
            if (_ctPage === "gc_geocache") {
                img.removeClass("cachetur-add-code-error");
                img.addClass("cachetur-add-code-success");
                img.html(ctTH('sent'));
            } else if (_ctPage === "gc_map_new") {
                img.html('<img src="https://cachetur.no/api/img/cachetur-15-success.png" /> ' + ctTH('sent'));
            } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
                img.html('<img src="https://cachetur.no/api/img/cachetur-15-success.png" /> ' + ctTH('sent'));
            } else {
                // PGC handled above; keep as-is here for other IMG-only pages
                img.attr("src", "https://cachetur.no/api/img/cachetur-15-success.png");
                img.attr("title", i18next.t('sent'));
            }

            // Only create GC comment/priority controls on GC pages (PGC handled above)
            if (_ctPage === "gc_geocache") {
                if ($("#cachetur-controls-container .cachetur-add-comment[data-code='" + ctCss(code) + "']").length === 0) {
                    const li = $('<li></li>');
                    // Use href="#" to avoid navigation; delegated handler will catch clicks
                    const commentControl = $('<a href="#" class="cachetur-add-comment" data-code="' + ctEsc(code) + '">' + ctTH('comments.add') + '</a>');
                    li.append(commentControl);
                    $("#cachetur-controls-container").append(li);
                }
                ctCreatePriorityControl(img, code, 1);
                ctCreatePriorityControl(img, code, 2);
                ctCreatePriorityControl(img, code, 3);
                ctCreateBackupControl(img, code);
            } else if (_ctPage === "gc_map_new") {
                if ($("#cachetur-controls-container .cachetur-add-comment[data-code='" + ctCss(code) + "']").length === 0) {
                    const li = $('<li></li>');
                    const commentControl = $('<a href="#" class="cachetur-add-comment" data-code="' + ctEsc(code) + '"><img src="https://cachetur.no/api/img/cachetur-comment.png" /> ' + ctTH('comments.add') + ' </a>');
                    li.append(commentControl);
                    $("#cachetur-controls-container").append(li);
                }
                ctCreatePriorityControl(img, code, 1);
                ctCreatePriorityControl(img, code, 2);
                ctCreatePriorityControl(img, code, 3);
                ctCreateBackupControl(img, code);
            } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
                if (img.parent().find(".cachetur-add-comment[data-code='" + ctCss(code) + "']").length === 0) {
                    const commentControl = $('<a href="#" class="cachetur-add-comment" data-code="' + ctEsc(code) + '"><img src="https://cachetur.no/api/img/cachetur-comment.png" /> ' + ctTH('comments.add') + ' </a>');
                    img.parent().append(commentControl);

                    // IMPORTANT: bind a direct click handler here (popup may live in another document)
                    commentControl.on("click", function (evt) {
                        // Prevent default navigation and stop bubbling to Leaflet
                        evt.preventDefault();
                        evt.stopImmediatePropagation();

                        const $link = $(this);
                        const commentCode = String($link.data("code") || "").toUpperCase();
                        const tur = $("#cachetur-tur-valg").val();

                        const comment = prompt(i18next.t("comments.description"));
                        if (comment == null) return false; // User cancelled

                        ctApiCall("planlagt_add_code_comment", { tur: tur, code: commentCode, comment: comment }, function (res, error) {
                            const ok = (res === "Ok") || (res && res.ok === true);
                            if (!ok) ctNotifyApiError(error, i18next.t('comments.error'));
                            $link.html(
                                '<img src="https://cachetur.no/api/img/cachetur-comment' +
                                (ok ? '-success' : '-error') + '.png" /> ' +
                                ctTH(ok ? "comments.saved" : "comments.error")
                            );
                        });

                        try { GM_setValue("cachetur_last_action", Date.now()); } catch (_) {}
                        return false;
                    });
                }
                ctCreatePriorityControl(img, code, 1);
                ctCreatePriorityControl(img, code, 2);
                ctCreatePriorityControl(img, code, 3);
                ctCreateBackupControl(img, code);
            }
        } else {
            if (_ctPage === "gc_geocache") {
                img.removeClass("cachetur-add-code-success").removeClass("cachetur-add-code-error").html(ctTH('send'));
                img.parent().parent().find(".cachetur-add-comment").parent().remove();
                img.parent().parent().find(".cachetur-set-pri-1").parent().remove();
                img.parent().parent().find(".cachetur-set-pri-2").parent().remove();
                img.parent().parent().find(".cachetur-set-pri-3").parent().remove();
                img.parent().parent().find(".cachetur-set-backup").parent().remove();
                $("#cachetur-found-by-container").remove();
            } else if (_ctPage === "gc_map_new") {
                img.removeClass("cachetur-add-code-success").removeClass("cachetur-add-code-error").html(ctTH('send'));
                img.parent().parent().find(".cachetur-add-comment").parent().remove();
                img.parent().parent().find(".cachetur-set-pri-1").parent().remove();
                img.parent().parent().find(".cachetur-set-pri-2").parent().remove();
                img.parent().parent().find(".cachetur-set-pri-3").parent().remove();
                img.parent().parent().find(".cachetur-set-backup").parent().remove();
            } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
                img.html('<img src="https://cachetur.no/api/img/cachetur-15.png" /> ' + ctTH('send'));
                img.parent().find(".cachetur-add-comment, .cachetur-set-pri-1, .cachetur-set-pri-2, .cachetur-set-pri-3, .cachetur-set-backup, .cachetur-found-by").remove();
            } else {
                // PGC: already removed extras above; ensure default send icon
                img.attr("src", "https://cachetur.no/api/img/cachetur-15.png").attr("title", i18next.t('send'));
                img.parent().find(".cachetur-found-by").remove();
            }
        }
    });

    // ---------- One-time delegated handler for GC comment links (works for same-document popups) ----------
    // On gc_map, popup may live in a different document; we also bind direct handlers above when creating the link.
    if (!window.__ctAddCommentBound) {
        window.__ctAddCommentBound = true;

        $(document)
            .off("click.cacheturAddComment")
            .on("click.cacheturAddComment", ".cachetur-add-comment", function (evt) {
                // Prevent default navigation and stop bubbling to Leaflet
                evt.preventDefault();
                evt.stopImmediatePropagation();

                const $link = $(this);
                const code = String($link.data("code") || "").toUpperCase();
                const tur  = $("#cachetur-tur-valg").val();

                const comment = prompt(i18next.t("comments.description"));
                if (comment == null) return false; // User cancelled

                ctApiCall("planlagt_add_code_comment", { tur: tur, code: code, comment: comment }, function (res, error) {
                    const ok = (res === "Ok") || (res && res.ok === true);
                    if (!ok) ctNotifyApiError(error, i18next.t('comments.error'));

                    // Visual feedback depending on current GC page
                    if (_ctPage === "gc_geocache" || _ctPage === "gc_map_new") {
                        $link.text(i18next.t(ok ? "comments.saved" : "comments.error"));
                    } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
                        $link.html(
                            '<img src="https://cachetur.no/api/img/cachetur-comment' +
                            (ok ? '-success' : '-error') + '.png" /> ' +
                            ctTH(ok ? "comments.saved" : "comments.error")
                        );
                    } else {
                        // Fallback
                        $link.attr("title", i18next.t(ok ? "comments.saved" : "comments.error"));
                    }
                });

                try { GM_setValue("cachetur_last_action", Date.now()); } catch (_) {}
                return false;
            });
    }
}

function ctCreatePriorityControl(img, code, priority) {
    let control;

    if (_ctPage === "gc_geocache") {
        // GC cache page: use the controls container and avoid duplicates
        const container = $("#cachetur-controls-container");
        const selector = '.cachetur-set-pri-' + priority + '[data-code="' + ctCss(code) + '"]';
        if (container.find(selector).length > 0) return;

        const li = $('<li></li>');
        control = $('<a href class="cachetur-set-pri-' + priority + '" data-code="' + ctEsc(code) + '">' +
                    ctTH('priority.set' + priority) + '</a>');
        li.append(control);
        container.append(li);

    } else if (_ctPage === "gc_map_new") {
        // GC new/live map: use the controls container and avoid duplicates
        const container = $("#cachetur-controls-container");
        const selector = '.cachetur-set-pri-' + priority + '[data-code="' + ctCss(code) + '"]';
        if (container.find(selector).length > 0) return;

        const li = $('<li></li>').insertAfter(".cachetur-add-comment");
        control = $('<a href class="cachetur-set-pri-' + priority + '" data-code="' + ctEsc(code) + '">' +
                    '<img src="https://cachetur.no/api/img/p' + priority + '.png" /> ' +
                    ctTH('priority.set' + priority) + '</a>');
        li.append(control);
        container.append(li);

    } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
        // GC classic map / GCTour: append next to the "sent" label and avoid duplicates
        const container = img.parent(); // same parent as the "sent" link
        const selector = '.cachetur-set-pri-' + priority + '[data-code="' + ctCss(code) + '"]';
        if (container.find(selector).length > 0) return;

        control = $('<a href class="cachetur-set-pri-' + priority + '" data-code="' + ctEsc(code) + '">' +
                    '<img src="https://cachetur.no/api/img/p' + priority + '.png" /> ' +
                    ctTH('priority.set' + priority) + '</a>');
        container.append(control);

    } else {
        // PGC: add to the toolbar (row 1) at 80/100/120px; avoid duplicates
        let toolbar = img.parent(); // on PGC, img.parent() should already be the toolbar
        if (!toolbar.hasClass('cachetur-pgc-toolbar')) {
            // Fallback: create toolbar below vGPS if missing, then move img into it
            const content = img.closest('.leaflet-popup-content');
            const vgpsBr = content.find(CT_PGC_VGPS_ICON).first().next('br');
            toolbar = $('<div class="cachetur-pgc-toolbar" ' +
                        'style="display:block; clear:both; position:relative; height:18px; margin-top:4px; z-index:2;"></div>');
            if (vgpsBr.length) vgpsBr.after(toolbar); else toolbar.insertBefore(img);
            toolbar.append(img);
            img.css({ position: "absolute", top: 0, left: "20px", cursor: "pointer", zIndex: 2 });
        }

        const selector = '.cachetur-set-pri-' + priority + '[data-code="' + ctCss(code) + '"]';
        if (toolbar.find(selector).length > 0) return;

        const left = 60 + priority * 20; // p1=80, p2=100, p3=120
        control = $('<img src="https://cachetur.no/api/img/p' + priority + '.png" data-code="' + ctEsc(code) + '"' +
                    ' title="' + ctTH('priority.set' + priority) + '" class="cachetur-set-pri-' + priority + '"' +
                    ' style="position:absolute; top:0; left:' + left + 'px; cursor:pointer; z-index:2;" />');
        toolbar.append(control);
    }

    // Click handler (unchanged semantics)
    control.click(function (evt) {
        evt.stopImmediatePropagation();
        evt.preventDefault();

        const tur = $("#cachetur-tur-valg").val();
        const priorityImg = $(this);
        const priorityCode = priorityImg.data('code');

        ctApiCall("planlagt_set_code_priority", { tur: tur, code: priorityCode, priority: priority }, function (data, error) {
            if (data === "Ok") {
                if (_ctPage === "gc_geocache" || _ctPage === "gc_map_new") {
                    priorityImg.addClass("cachetur-set-pri-" + priority + "-success").html(ctTH('priority.saved'));
                } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
                    priorityImg.html('<img src="https://cachetur.no/api/img/p' + priority + '_success.png" /> ' + ctTH('priority.saved'));
                } else {
                    priorityImg.attr("src", "https://cachetur.no/api/img/p" + priority + "_success.png")
                               .attr("title", i18next.t('priority.saved'));
                }
            } else {
                ctNotifyApiError(error, i18next.t('priority.error'));
                if (_ctPage === "gc_geocache" || _ctPage === "gc_map_new") {
                    priorityImg.addClass("cachetur-set-pri-" + priority + "-error").html(ctTH('priority.error'));
                } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
                    priorityImg.html('<img src="https://cachetur.no/api/img/p' + priority + '_error.png" /> ' + ctTH('priority.error'));
                } else {
                    priorityImg.attr("src", "https://cachetur.no/api/img/p" + priority + "_error.png")
                               .attr("title", i18next.t('priority.error'));
                }
            }
        });

        GM_setValue("cachetur_last_action", Date.now());
    });
}

// Backups are for trips only (a list's value ends with "L"): cachetur.no has no backups in lists.
function ctTripSelected() {
    return /^\d+$/.test(String($("#cachetur-tur-valg").val() || ""));
}

// The caches last added to a trip with the Assistant, newest first ({code, at}), remembered in this browser per trip
// for the backup suggestion (ctBackupSuggestion). Only single adds count, not the trip's codes loaded from cachetur.no.
const CT_ADDED_KEEP = 10;

function ctAddedToTrip(tur) {
    try {
        const parsed = JSON.parse(GM_getValue("cachetur_added_" + tur, "[]") || "[]");
        return Array.isArray(parsed) ? parsed.filter(function (entry) {
            return entry && typeof entry.code === "string" && typeof entry.at === "number";
        }) : [];
    } catch (_) {
        return [];
    }
}

function ctNoteAddedToTrip(tur, code) {
    const trip = String(tur || "");
    const gc = String(code === null || code === undefined ? "" : code).trim().toUpperCase();
    if (!/^\d+$/.test(trip) || !gc) return;
    try {
        const list = ctAddedToTrip(trip).filter(function (entry) { return entry.code !== gc; });
        list.unshift({ code: gc, at: Date.now() });
        GM_setValue("cachetur_added_" + trip, JSON.stringify(list.slice(0, CT_ADDED_KEEP)));
    } catch (_) {}
}

// The main cache to suggest when a cache is marked as backup on a trip (Slack 14.12.2026): the more recent of the main
// cache last used for a backup on the trip and the cache last added to the trip with the Assistant, so adding the main
// cache and then its backup suggests the main cache. Never the backup itself; "" when there is nothing to suggest.
function ctBackupSuggestion(tur, backupCode) {
    let primary = "";
    let primaryAt = 0;
    try {
        primary = String(GM_getValue("cachetur_backup_primary_" + tur, "") || "").toUpperCase();
        primaryAt = Number(GM_getValue("cachetur_backup_primary_at_" + tur, 0)) || 0;
    } catch (_) {}
    if (primary === backupCode) primary = "";
    const added = ctAddedToTrip(tur).filter(function (entry) { return entry.code !== backupCode; })[0];
    if (added && (!primary || added.at > primaryAt)) return added.code;
    return primary;
}

// "Mark as backup": makes the cache the backup of another cache on the same trip (asks for the main cache's GC code,
// suggesting one, ctBackupSuggestion); an empty answer removes the mark. Placed after the priority controls.
function ctCreateBackupControl(img, code) {
    const selector = '.cachetur-set-backup[data-code="' + ctCss(code) + '"]';
    if (!ctTripSelected()) {
        // A list is selected: drop a control left from a trip chosen earlier.
        $(selector).each(function () {
            const el = $(this);
            if (el.parent().is("li")) el.parent().remove(); else el.remove();
        });
        return;
    }
    const icon = function (state) {
        return "https://cachetur.no/api/img/cachetur-backup" + (state ? "-" + state : "") + ".png";
    };
    let control;

    if (_ctPage === "gc_geocache" || _ctPage === "gc_map_new") {
        const container = $("#cachetur-controls-container");
        if (container.find(selector).length > 0) return;
        const li = $('<li></li>');
        control = $('<a href class="cachetur-set-backup" data-code="' + ctEsc(code) + '">' +
                    (_ctPage === "gc_map_new" ? '<img src="' + icon("") + '" /> ' : '') +
                    ctTH('backup.add', 'Mark as backup') + '</a>');
        li.append(control);
        container.append(li);
    } else if (_ctPage === "gc_map" || _ctPage === "gc_gctour") {
        const container = img.parent();
        if (container.find(selector).length > 0) return;
        control = $('<a href class="cachetur-set-backup" data-code="' + ctEsc(code) + '">' +
                    '<img src="' + icon("") + '" /> ' + ctTH('backup.add', 'Mark as backup') + '</a>');
        container.append(control);
    } else {
        // PGC: the toolbar row, after priority 3 (left: 140px)
        const toolbar = img.parent();
        if (!toolbar.hasClass('cachetur-pgc-toolbar') || toolbar.find(selector).length > 0) return;
        control = $('<img src="' + icon("") + '" data-code="' + ctEsc(code) + '"' +
                    ' title="' + ctTH('backup.add', 'Mark as backup') + '" class="cachetur-set-backup"' +
                    ' style="position:absolute; top:0; left:140px; cursor:pointer; z-index:2;" />');
        toolbar.append(control);
    }

    control.click(function (evt) {
        evt.stopImmediatePropagation();
        evt.preventDefault();

        const tur = String($("#cachetur-tur-valg").val() || "");
        if (!/^\d+$/.test(tur)) return false;
        const backupControl = $(this);
        const backupCode = String(backupControl.data('code') || "").toUpperCase();
        const rememberKey = "cachetur_backup_primary_" + tur;
        const suggestion = ctBackupSuggestion(tur, backupCode);
        const answer = prompt(i18next.t('backup.description', 'GC code of the main cache this cache is a backup for (an empty field removes the mark)'), suggestion);
        if (answer == null) return false; // User cancelled
        const primary = answer.trim().toUpperCase();

        ctApiCall("planlagt_set_code_backup", { tur: tur, code: backupCode, backup_for: primary }, function (data, error) {
            const ok = data === "Ok";
            const text = ok ? i18next.t(primary ? 'backup.saved' : 'backup.removed', primary ? 'The backup is saved' : 'The backup mark is removed')
                            : i18next.t('backup.error', 'An error occurred when sending the backup to cachetur.no');
            if (ok && primary) {
                try {
                    GM_setValue(rememberKey, primary);
                    GM_setValue("cachetur_backup_primary_at_" + tur, Date.now());
                } catch (_) {}
            }
            if (!ok) ctNotifyApiError(error, text);
            const state = ok ? "success" : "error";
            if (_ctPage === "gc_geocache") {
                backupControl.text(text);
            } else if (_ctPage === "gc_map_new" || _ctPage === "gc_map" || _ctPage === "gc_gctour") {
                backupControl.empty()
                    .append($('<img />').attr("src", icon(state)))
                    .append(document.createTextNode(" " + text));
            } else {
                backupControl.attr("src", icon(state)).attr("title", text);
            }
        });

        try { GM_setValue("cachetur_last_action", Date.now()); } catch (_) {}
        return false;
    });
}

// Adds a code to the selected trip's list once (adding the same cache twice must not raise the counter).
function ctRememberCode(code) {
    const normalized = String(code === null || code === undefined ? "" : code).trim().toUpperCase();
    if (normalized && _ctCodesAdded.indexOf(normalized) === -1) _ctCodesAdded.push(normalized);
}

function ctCodeAlreadyAdded(code) {
    return _ctCodesAdded.indexOf(String(code === null || code === undefined ? "" : code).toUpperCase()) > -1;
}

function ctSetIconForCode(code) {
    // Query backend for "found by" info for this code in the selected trip
    const id = $("#cachetur-tur-valg").val();

    // includefriends: also name the user's friends who found the cache, marked as friends by the server
    ctApiCall("planlagt_check_find", { tur: id, code: code, includefriends: "true" }, function(foundBy, error) {

        const img = $(".cachetur-add-code[data-code='" + ctCss(code) + "']");
        if (foundBy === "") {
            // New map: nobody found it on the trip selected now, so the previous trip's names must go
            if (_ctPage === "gc_map_new" && !error && img.length > 0 && id === $("#cachetur-tur-valg").val()) $("#cachetur-found-by-container").remove();
            return "";
        }

        if (img.length <= 0) return;

        // Avoid duplicates globally and per-popup
        if ($(".cachetur-found-by[data-code='" + ctCss(code) + "']").length > 0) return;
        const content = img.closest('.leaflet-popup-content');
        if (content.find(".cachetur-found-by-container").length > 0) return;

        // ----- Keep existing GC behavior unchanged -----
        if (_ctPage === "gc_geocache") {
            $("#cachetur-found-by-container").remove();
            $("#cachetur-controls-container").parent().append(
                '<ul id="cachetur-found-by-container">' +
                    '<li><b><img src="https://cachetur.no/api/img/attfind.png" /> ' + ctTH('foundby') + '</b></li>' +
                    '<li>' + ctEsc(foundBy) + '</li>' +
                '</ul>'
            );
            return;
        }
        if (_ctPage === "gc_map_new") {
            $("#cachetur-found-by-container").remove();
            $("#cachetur-controls-container").parent().append(
                '<ul id="cachetur-found-by-container">' +
                    '<li><b><img src="https://cachetur.no/api/img/attfind.png" /> ' + ctTH('foundby') + '</b></li>' +
                    '<li>' + ctEsc(foundBy) + '</li>' +
                '</ul>'
            );
            return;
        }
        if (_ctPage === "gc_map") {
            img.closest(".map-item").find(".cachetur-found-by-container").remove();
            img.closest(".map-item").append(
                // A long list scrolls, so the pop-up doesn't grow off the map
                '<div class="links Clear cachetur-found-by-container"' + (foundBy.length > 250 ? ' style="max-height:7em; overflow:auto;"' : '') + '>' +
                    '<b><img src="https://cachetur.no/api/img/attfind.png" /> ' + ctTH('foundby') + '</b> ' + ctEsc(foundBy) +
                '</div>'
            );
            return;
        }
        // ----- /GC behavior -----

        // ----- PGC: put "Found by" on its own row BELOW the toolbar (and below vGPS) -----
        const vgpsBr  = content.find(CT_PGC_VGPS_ICON).first().next('br');
        const toolbar = content.find('.cachetur-pgc-toolbar').last();

        const foundLine = $(
            '<div class="cachetur-found-by-container" ' +
            '     style="display:block; clear:both; margin-top:4px; position:relative; z-index:2; ' +
            '            white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="' + ctEsc(foundBy) + '">' +
                '<b><img src="https://cachetur.no/api/img/attfind.png" style="vertical-align:text-bottom; margin-right:4px;" /> ' +
                ctTH('foundby') + '</b> ' + ctEsc(foundBy) +
            '</div>'
        );

        if (toolbar.length) {
            foundLine.insertAfter(toolbar);
        } else if (vgpsBr.length) {
            foundLine.insertAfter(vgpsBr);
        } else {
            foundLine.insertAfter(img);
        }
        // ----- /PGC -----
    });
}

// Add D/T info on a cache page

/*
Fork of Geocaching - Add D/T info on a cache page.
By Francois Crevola

Copyright (c) 2014-2018, Francois Crevola
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

*/


function tvinfostart() {
  // Only when the D/T setting (uc3) is on
  if (!ctSetting("uc3")) return;

  function isReady() {
    if (_ctPage === "gc_gctour")   return !!document.querySelector("#gmCacheInfo .geotour-cache-info");
    if (_ctPage === "gc_map")      return !!document.querySelector("#gmCacheInfo .code");
    if (_ctPage === "gc_map_new")
                                   return !!document.querySelector(".cache-preview-attributes");
    if (_ctPage === "gc_geocache") return !!document.querySelector("#ctl00_ContentBody_diffTerr");
    return true;
  }

  (function wait() {
    if (isReady()) { tvinfo(); return; }
    setTimeout(wait, 250);
  })();
}

function tvinfo(){

      if (_ctPage === "gc_geocache") {

           var resultDifficultyTerrainCaches = "";

GM_xmlhttpRequest({
    method: "GET",
    url: "https://www.geocaching.com/my/statistics.aspx",
    onload: function(response) {
	const obj = $.parseHTML(response.responseText);
        resultDifficultyTerrainCaches = $(obj).find("#DifficultyTerrainCaches");

        let D = $("#ctl00_ContentBody_uxLegendScale").html();
        D = D.substring(D.indexOf("stars/stars")+11,D.indexOf(".gif"));
        D = D.replace("_",".");

        let T = $("#ctl00_ContentBody_Localize12").html();
        T = T.substring(T.indexOf("stars/stars")+11,T.indexOf(".gif"));
        T = T.replace("_",".");

        var nbDT = "0";
        if (resultDifficultyTerrainCaches!=="") {
            nbDT = resultDifficultyTerrainCaches.find("#"+(((D-1)*2)+1)+"_"+(((T-1)*2)+1)).text();
        }

        if (nbDT != "0") {
            $("#ctl00_ContentBody_diffTerr").before("<div> " + ctTH('dt.you') + "   " + ctEsc(nbDT) + " " + ctTH('dt.caches') + "</div><br>");
        } else {
            $("#ctl00_ContentBody_diffTerr").before('<div><strong>' + ctTH('dt.new') + '</strong></p></div><br>');
            $("#ctl00_ContentBody_uxLegendScale").attr("style","background-color: lightgreen");
            $("#ctl00_ContentBody_Localize12").attr("style","background-color: lightgreen");
        }
    }
});
    } else if (_ctPage === "gc_map_new") {
// tvinfostart() runs for every cache opened in the preview; show the line once per preview element
ctWaitForElements(".cache-preview-attributes", function($attributes) {
if ($attributes[0].dataset.ctDt) return;
$attributes[0].dataset.ctDt = "1";
var resultDifficultyTerrainCaches = "";
GM_xmlhttpRequest({
    method: "GET",
    url: "https://www.geocaching.com/my/statistics.aspx",
    onload: function(response) {
	const obj = $.parseHTML(response.responseText);
        resultDifficultyTerrainCaches = $(obj).find("#DifficultyTerrainCaches");
       var D = document.querySelectorAll(".attribute-val")[0].innerHTML;
         D = D.replace(",",".");

             var T = document.querySelectorAll(".attribute-val")[1].innerHTML;
          T = T.replace(",",".");


        var nbDT = "0";
        if (resultDifficultyTerrainCaches!=="") {

            nbDT = resultDifficultyTerrainCaches.find("#"+(((D-1)*2)+1)+"_"+(((T-1)*2)+1)).text();

        }

        $(".ct-dtinfo").remove();
        if (nbDT != "0") {
            if ($('#GClh_II_running')[0] && $('gclh_nav#ctl00_gcNavigation')[0]) {
            $("div.cache-preview-action-menu").append("<div class=\"ct-dtinfo\"> " + ctTH('dt.you') + "   " + ctEsc(nbDT) + " " + ctTH('dt.caches') + "</div><br class=\"ct-dtinfo\">");
            }
            $("div.header-top").append("<div class=\"ct-dtinfo\"> " + ctTH('dt.you') + "   " + ctEsc(nbDT) + " " + ctTH('dt.caches') + "</div><br class=\"ct-dtinfo\">");
        } else {
            if ($('#GClh_II_running')[0] && $('gclh_nav#ctl00_gcNavigation')[0]) {
            $("div.cache-preview-action-menu").append("<div class=\"ct-dtinfo\">" + ctTH('dt.new') + "</div>");
            }
            $("div.header-top").append("<div class=\"ct-dtinfo\">" + ctTH('dt.new') + "</div>");
        }
    }
          });

}, { once: true, timeout: 15000 })
    } else if (_ctPage === "gc_map") {
        // Every cache popup on the browse map (tvinfostart() runs once on this page)
        ctWaitForElements(".code", function() {

var resultDifficultyTerrainCaches = "";
GM_xmlhttpRequest({
    method: "GET",
    url: "https://www.geocaching.com/my/statistics.aspx",
    onload: function(response) {
	const obj = $.parseHTML(response.responseText);
        resultDifficultyTerrainCaches = $(obj).find("#DifficultyTerrainCaches");

        let D = document.querySelectorAll("DD")[1].innerHTML;

        D = D.substring(D.indexOf("stars/stars")+11,D.indexOf(".gif"));

        D = D.replace("_",".");

        let T = document.querySelectorAll("DD")[4].innerHTML;

        T = T.substring(T.indexOf("stars/stars")+11,T.indexOf(".gif"));

        T = T.replace("_",".");

        var nbDT = "0";
        if (resultDifficultyTerrainCaches!=="") {

            nbDT = resultDifficultyTerrainCaches.find("#"+(((D-1)*2)+1)+"_"+(((T-1)*2)+1)).text();

        }

        if (nbDT != "0") {
            $("#gmCacheInfo").append("<div>" + ctTH('dt.you') + " " + ctEsc(nbDT) + " " + ctTH('dt.caches') + "</div>");
        } else {
            $("#gmCacheInfo").append("<div>" + ctTH('dt.new') + "</div>");

         }
    }
            });

});
        } else if (_ctPage === "gc_gctour") {
  // Every geotour cache popup (tvinfostart() runs once on this page)
  ctWaitForElements("#gmCacheInfo .geotour-cache-info", function () {
    GM_xmlhttpRequest({
      method: "GET",
      url: "https://www.geocaching.com/my/statistics.aspx",
      onload: function (response) {
        const obj = $.parseHTML(response.responseText);
        const resultDifficultyTerrainCaches = $(obj).find("#DifficultyTerrainCaches");

        const box = document.querySelector("#gmCacheInfo .geotour-cache-info") || document;
        // Finn dt/dd for Difficulty/Terrain
        const dDt = Array.from(box.querySelectorAll("dt")).find(dt => dt.textContent.trim().toLowerCase().startsWith("difficulty"));
        const tDt = Array.from(box.querySelectorAll("dt")).find(dt => dt.textContent.trim().toLowerCase().startsWith("terrain"));
        const dImg = dDt && dDt.nextElementSibling ? dDt.nextElementSibling.querySelector("img") : null;
        const tImg = tDt && tDt.nextElementSibling ? tDt.nextElementSibling.querySelector("img") : null;

        // Parse D/T fra title (fallback: fra src: ".../1.5stars.png")
        function parseStars(img) {
          if (!img) return NaN;
          const title = img.getAttribute("title") || "";
          let m = title.match(/^([0-9](?:\.[05])?)/);
          if (m) return parseFloat(m[1]);
          const src = img.getAttribute("src") || "";
          m = src.match(/\/([0-9](?:\.5)?)stars\.(?:png|gif)$/i);
          return m ? parseFloat(m[1]) : NaN;
        }

        const D = parseStars(dImg);
        const T = parseStars(tImg);

        let nbDT = "0";
        if (!isNaN(D) && !isNaN(T) && resultDifficultyTerrainCaches.length) {
          const cellId = ((D - 1) * 2 + 1) + "_" + ((T - 1) * 2 + 1);
          nbDT = resultDifficultyTerrainCaches.find("#" + cellId).text() || "0";
        }

        // Rydd evt. forrige og vis tekst
        $("#gmCacheInfo .ct-dtinfo").remove();
        if (nbDT !== "0") {
          $("#gmCacheInfo").append('<div class="ct-dtinfo">' + ctTH('dt.you') + ' ' + ctEsc(nbDT) + ' ' + ctTH('dt.caches') + '</div>');
        } else {
          $("#gmCacheInfo").append('<div class="ct-dtinfo">' + ctTH('dt.new') + '</div>');
        }
      }
    });
  });


    } else {
    }
    }



    }

