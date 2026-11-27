// ==UserScript==
// @name            The Cachetur Assistant
// @name:no         Cacheturassistenten
// @author          cachetur.no, thomfre
// @namespace       http://cachetur.no/
// @version         3.5.2.7
// @description     Companion script for cachetur.no
// @description:no  Hjelper deg å legge til cacher i cachetur.no
// @icon            https://cachetur.net/img/logo_top.png
// @match           https://www.geocaching.com/play/map*
// @match           http://www.geocaching.com/play/map*
// @match           https://www.geocaching.com/map/*
// @match           http://www.geocaching.com/map/*
// @match           https://www.geocaching.com/live/play/map*
// @match           http://www.geocaching.com/live/play/map*
// @match           https://www.geocaching.com/geocache/*
// @match           http://www.geocaching.com/geocache/*
// @match           https://www.geocaching.com/seek/cache_details.aspx*
// @match           https://www.geocaching.com/plan/*
// @match           https://www.geocaching.com/play/geotours*
// @match           http://project-gc.com/*
// @match           https://project-gc.com/*
// @match           http*://cachetur.no/bobilplasser
// @connect         cachetur.no
// @connect         cachetur.net
// @connect         raw.githubusercontent.com
// @connect         github.com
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

