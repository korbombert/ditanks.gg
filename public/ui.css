// =====================================================================================================================
// DITANKS UI – menu, windows and screens around the game (loaded after client.js, which it builds on):
//   account card (avatar, coins, region), shop, achievements, profile & statistics, leaderboard with filters,
//   changelog list, settings tabs, the death summary, notices, first-game hints, hotkeys, Discord button and the
//   height-aware mobile scoreboard. Functions client.js calls by name (openShop, openAchievements, fetchLeaderboard…)
//   are replaced here, so the game code keeps calling the same names.
// =====================================================================================================================
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmt = n => Math.floor(Number(n) || 0).toLocaleString();
    const icon = n => (window.ico ? window.ico(n) : '');
    const LS = {
        get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
        set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }
    };
    const SITE = window.SITE_CFG || {};
    const isTouch = () => document.documentElement.classList.contains('touch');
    const inGame = () => { const g = $('game-ui'); return !!g && getComputedStyle(g).display !== 'none'; };
    const menuOpen = () => { const m = $('menu-overlay'); return !!m && m.style.display !== 'none' && getComputedStyle(m).display !== 'none'; };
    const deathOpen = () => { const d = $('death-screen'); return !!d && d.style.display === 'flex'; };
    const dur = s => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}h ${m}m` : m ? `${m}m ${x}s` : `${x}s`; };
    const MODE_COLORS = { FFA: '#3fd3d6', '2TDM': '#69c944', '4TDM': '#e2484d', MAZE: '#e3c33a', SANDBOX: '#8a4be6', TAG: '#4a7be0' };
    const UI = window.UI = {};
    // client.js keeps these in top-level let / const (shared by name between scripts, but not on window)
    const prof = () => (typeof myProfile !== 'undefined' ? myProfile : null);
    // the first key bound to an action, as shown to players ("E", "Shift", "Right click"…)
    const kbName = id => (typeof KB !== 'undefined' ? KB.first(id) : ({ up: 'W', left: 'A', down: 'S', right: 'D', fire: 'Left click', autofire: 'E', autospin: 'C', hud: 'U' }[id] || '—'));

    // ---------- options (Settings → Gameplay) ----------
    const OPTS = { hints: 1, toasts: 1, 'confirm-exit': 1, 'big-names': 0 };
    const opt = k => LS.get('opt_' + k, String(OPTS[k] ? 1 : 0)) === '1';
    function applyOpts() {
        window.UI_NAME_SCALE = opt('big-names') ? 1.3 : 1;
    }
    for (const k of Object.keys(OPTS)) {
        const el = $('opt-' + k); if (!el) continue;
        el.checked = opt(k);
        el.addEventListener('change', () => { LS.set('opt_' + k, el.checked ? '1' : '0'); applyOpts(); });
    }
    applyOpts();

    // ---------- notices ----------
    UI.toast = function (html, kind, ms) {
        if (!opt('toasts') && !/\bforce\b/.test(kind || '')) return;
        const box = $('ui-toasts'); if (!box) return;
        const t = document.createElement('div'); t.className = 'ui-toast ' + (kind || ''); t.innerHTML = html; box.appendChild(t);
        while (box.children.length > 4) box.firstChild.remove();
        setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, ms || 2200);
    };

    // ---------- windows ----------
    const MODALS = ['shop-modal', 'leaderboard-modal', 'profile-modal', 'help-modal', 'full-changelog-modal'];
    const backdrop = document.createElement('div'); backdrop.id = 'ui-backdrop'; document.body.appendChild(backdrop);
    const isOpen = id => { const m = $(id); return !!m && m.style.display === 'block'; };
    // windows open with a short rise (ui.css "motion") and fade out before they hide
    const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    function openModal(id) {
        for (const m of MODALS) if (m !== id && $(m)) { $(m).classList.remove('m-out'); $(m).style.display = 'none'; }
        const el = $(id); if (!el) return; el.classList.remove('m-out'); el.style.display = 'block'; el.scrollTop = 0; backdrop.classList.remove('out'); backdrop.classList.add('on');
    }
    function closeModal(id) {
        const el = $(id); if (!el || el.style.display !== 'block') { if (!MODALS.some(isOpen)) backdrop.classList.remove('on'); return; }
        const done = () => { el.classList.remove('m-out'); el.style.display = 'none'; if (!MODALS.some(isOpen)) backdrop.classList.remove('on', 'out'); };
        if (calm()) return done();
        if (el.classList.contains('m-out')) return;
        el.classList.add('m-out');
        if (!MODALS.some(m => m !== id && isOpen(m))) backdrop.classList.add('out');
        setTimeout(() => { if (el.classList.contains('m-out')) done(); }, 160);
    }
    UI.open = openModal; UI.close = closeModal;
    backdrop.addEventListener('click', () => MODALS.forEach(closeModal));
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        const open = MODALS.filter(isOpen);
        if (open.length) { open.forEach(closeModal); e.stopImmediatePropagation(); e.preventDefault(); }
    }, true);

    // ---------- name colours (plain, two-tone, animated) in the page ----------
    // nameStyleAttr (client.js) gives the class / style for a colour id; this wraps a name in it
    UI.nameHtml = (text, color, cls) => { const a = window.nameStyleAttr ? nameStyleAttr(color) : { cls: '', style: `color:${color || '#fff'}` }; return `<span class="${cls || ''} ${a.cls}" style="${a.style}">${esc(text)}</span>`; };

    // ---------- account card ----------
    const avatarColor = s => { let h = 0; for (const ch of String(s || '?')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return `hsl(${h % 360} 55% 50%)`; };
    function setAvatar(wrap, img, fb, url, name) {
        if (!wrap) return;
        fb.textContent = (String(name || '?').trim()[0] || '?').toUpperCase();
        wrap.style.background = avatarColor(name);
        if (!url) { wrap.classList.add('no-img'); return; }
        img.onerror = () => wrap.classList.add('no-img');
        img.onload = () => { wrap.classList.remove('no-img'); wrap.style.background = '#dfe4e8'; };
        if (img.getAttribute('src') !== url) img.src = url; else if (img.complete && img.naturalWidth) img.onload();
    }
    const isSub = p => !!p && (p.sub_until || 0) > Date.now();
    UI.account = function () {
        const p = prof(); if (!p) return;
        setAvatar($('acc-avatar'), $('ui-pfp'), $('ui-pfp-fallback'), p.pfp, p.username);
        $('ui-coins').textContent = fmt(p.coins);
        $('ui-sub').style.display = isSub(p) ? '' : 'none';
        const nameEl = $('ui-username'); nameEl.textContent = p.username || 'Player';
        updateAchCount();
        if (isOpen('shop-modal')) renderShop();
        // spot new unlocks (from the shop) for a notice
        let un = []; try { un = Array.isArray(p.unlocked_colors) ? p.unlocked_colors : JSON.parse(p.unlocked_colors || '[]'); } catch (e) { }
        if (UI._lastUnlocked) for (const c of un) if (!UI._lastUnlocked.includes(c)) { const it = catalogue().find(i => i.id === c); if (it) UI.toast(`${icon('palette')} Unlocked ${UI.nameHtml(it.name, it.id, 'nm-toast')}`, 'good', 2600); }
        UI._lastUnlocked = un;
        if (UI._lastColor && UI._lastColor !== p.selected_color) { const it = catalogue().find(i => i.id === p.selected_color); UI.toast(`${icon('check')} Name colour: ${it ? esc(it.name) : 'White'}`, 'good'); }
        UI._lastColor = p.selected_color;
    };
    const _updateAccountUI = window.updateAccountUI;
    window.updateAccountUI = function () { try { _updateAccountUI && _updateAccountUI(); } catch (e) { console.error(e); } UI.account(); try { if (typeof renderModePick === 'function') renderModePick(); } catch (e) { } if (UI.refreshWardrobe) UI.refreshWardrobe(); };   // World Mode unlocks when logged in
    function updateAchCount() {
        const el = $('ach-count'); if (!el) return;
        const { got, total } = achCounts();
        el.textContent = total ? `${got}/${total}` : '';
    }

    // region picker lives in the account card (logged-in players only); guests get the closest region automatically
    const _renderRegionPick = window.renderRegionPick;
    window.renderRegionPick = function () {
        _renderRegionPick && _renderRegionPick();
        const box = $('acc-region'); if (!box) return;
        const many = typeof REGIONS !== 'undefined' && REGIONS.length > 1;
        box.style.display = many ? '' : 'none';
        // a small button with a signal icon (3 bars, filled and coloured by ping); the list keeps the full names and pings
        const btn = box.querySelector('.mdd-btn'), r = typeof gameRegion !== 'undefined' ? gameRegion : null;
        const pingOf = x => (x && typeof regionPing !== 'undefined' && regionPing.has(x.id)) ? regionPing.get(x.id) : null;
        if (many && btn && r) {
            const ms = pingOf(r);
            btn.innerHTML = signalSvg(ms, r.online !== false, 18);
            btn.title = `Region: ${r.name}${ms != null ? ' · ' + ms + ' ms' : ''}`;
            btn.setAttribute('aria-label', `Region: ${r.name}`);
        }
        if (many) box.querySelectorAll('.mdd-list .mdd-opt').forEach((o, i) => {
            const reg = REGIONS[i], img = o.querySelector('img.gi, svg.rg-sig'); if (!reg || !img) return;
            img.outerHTML = signalSvg(pingOf(reg), reg.online !== false, 16);
        });
    };
    function signalSvg(ms, online, size) {
        const n = !online ? 0 : ms == null ? 0 : ms < 90 ? 3 : ms < 180 ? 2 : 1;
        const on = n === 3 ? '#3fbf5f' : n === 2 ? '#f5a623' : '#e5484d', off = '#cfd4d8';
        const bar = (i, x, h) => `<rect x="${x}" y="${20 - h}" width="5" height="${h}" rx="1.5" fill="${i < n ? on : off}" stroke="#2a2a2a" stroke-width="1.5"/>`;
        return `<svg class="rg-sig" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${bar(0, 2.5, 7)}${bar(1, 9.5, 12)}${bar(2, 16.5, 17)}</svg>`;
    }

    // ---------- icons on coloured buttons: the main shape turns white, its details take the button's colour ----------
    // (e.g. the shield on the purple admin button is white with a purple tick)
    const RECOLOR_SEL = '.ui-btn img.gi, .auth-btn img.gi, .btn img.gi, .shop-tab.on img.gi, .shop-tab.active img.gi, .sbx-copy img.gi, #sandbox-panel button img.gi';
    const recolorCache = new Map();
    const hexRgb = h => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); const v = parseInt(h, 16); return [v >> 16 & 255, v >> 8 & 255, v & 255]; };
    const rgbHex = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    function cssRgb(str) { const m = String(str).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(parseFloat); return (p.length > 3 && p[3] === 0) ? null : p.slice(0, 3); }
    function buttonColor(img) {
        for (let el = img.parentElement; el && el !== document.body; el = el.parentElement) {
            const c = cssRgb(getComputedStyle(el).backgroundColor); if (c) return c;
        }
        return null;
    }
    function recolorSvg(src, bg) {
        const key = src + '|' + bg; if (recolorCache.has(key)) return recolorCache.get(key);
        let out = null;
        try {
            const b64 = src.indexOf(';base64,') > 0, raw = src.slice(src.indexOf(',') + 1);
            let svg = b64 ? decodeURIComponent(escape(atob(raw))) : decodeURIComponent(raw);
            const named = { white: '#ffffff', black: '#000000' };
            svg = svg.replace(/(fill|stroke)=(["'])(white|black)\2/gi, (m, a, q, n) => `${a}=${q}${named[n.toLowerCase()]}${q}`);
            const fills = [...svg.matchAll(/fill=["'](#[0-9a-f]{3,6})["']/gi)].map(m => m[1].toLowerCase());
            const primary = fills.find(f => { const c = hexRgb(f); return lum(c) > 0.22 && lum(c) < 0.97; }) || fills[0];
            const Pc = primary ? hexRgb(primary) : null;
            const bgHex = rgbHex(bg);
            svg = svg.replace(/(fill|stroke)=(["'])(#[0-9a-f]{3,6})\2/gi, (m, a, q, hex) => {
                const c = hexRgb(hex), L = lum(c);
                // the outline and the main colour turn white; every other colour or shade (details) takes the button's colour
                let white = L < 0.22 || hex.toLowerCase() === primary;
                if (!white && Pc) white = Math.hypot(c[0] - Pc[0], c[1] - Pc[1], c[2] - Pc[2]) < 20;
                return `${a}=${q}${white ? '#ffffff' : bgHex}${q}`;
            });
            out = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
        } catch (e) { out = null; }
        recolorCache.set(key, out); return out;
    }
    function recolorIcon(img) {
        const src = img.dataset.origSrc || img.getAttribute('src') || '';
        if (!src) return;
        const bg = buttonColor(img);
        if (!bg || lum(bg) > 0.9) { // white / grey buttons keep the normal icon
            if (img.dataset.origSrc && img.getAttribute('src') !== img.dataset.origSrc) img.src = img.dataset.origSrc;
            img.classList.remove('gi-white'); return;
        }
        const key = String(bg); if (img.dataset.recolored === key && img.dataset.origSrc) return;
        if (!src.startsWith('data:image/svg+xml')) { img.classList.add('gi-white'); img.dataset.recolored = key; return; }
        const out = recolorSvg(src, bg);
        if (!out) { img.classList.add('gi-white'); img.dataset.recolored = key; return; }
        img.dataset.origSrc = src; img.dataset.recolored = key; img.classList.remove('gi-white');
        if (img.getAttribute('src') !== out) img.src = out;
    }
    function recolorAll(root) {
        (root || document).querySelectorAll(RECOLOR_SEL).forEach(recolorIcon);
        // an icon that left a coloured button (e.g. a shop tab turned off) goes back to normal
        document.querySelectorAll('img.gi[data-orig-src]').forEach(img => { if (!img.matches(RECOLOR_SEL)) { img.src = img.dataset.origSrc; delete img.dataset.origSrc; delete img.dataset.recolored; } });
        document.querySelectorAll('img.gi.gi-white').forEach(img => { if (!img.matches(RECOLOR_SEL)) { img.classList.remove('gi-white'); delete img.dataset.recolored; } });
    }
    let recolorQueued = false;
    const queueRecolor = () => { if (recolorQueued) return; recolorQueued = true; setTimeout(() => { recolorQueued = false; recolorAll(); }, 120); };
    new MutationObserver(muts => {
        // ignore our own src swaps
        if (muts.every(m => (m.type === 'attributes' && m.attributeName === 'src') || (m.target.closest && m.target.closest('#scoreboard, #leaderboard-list, .toast-wrap')))) return;
        queueRecolor();
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'src'] });
    UI.recolorIcons = recolorAll;
    setTimeout(recolorAll, 0);

    // ---------- settings: one window with tabs (menu and in game) ----------
    window.toggleSettings = function () { igSettings(); };
    document.querySelectorAll('#color-menu .set-tab').forEach(t => t.addEventListener('click', () => {
        document.querySelectorAll('#color-menu .set-tab').forEach(x => x.classList.toggle('on', x === t));
        document.querySelectorAll('#color-menu .set-pane').forEach(p => p.classList.toggle('on', p.dataset.pane === t.dataset.pane));
        LS.set('setTab', t.dataset.pane);
    }));
    { const last = LS.get('setTab', ''); const t = last && document.querySelector(`#color-menu .set-tab[data-pane="${last}"]`); if (t) t.click(); }
    // the in-game window has its own close button; give the menu's copy one too (it's the same window)
    {
        const ov = $('ig-settings'); if (ov) ov.addEventListener('click', e => { if (e.target === ov) igSettings(false); });
        if (ov && !ov.querySelector('.igs-x')) { const x = document.createElement('button'); x.className = 'igs-x'; x.type = 'button'; x.textContent = '✕'; x.setAttribute('aria-label', 'Close settings'); x.onclick = () => igSettings(false); ov.querySelector('.igs-box').appendChild(x); }
    }

    // ---------- shop ----------
    let CATALOGUE = null;
    const catalogue = () => (CATALOGUE && CATALOGUE.colors) || (typeof shopItems !== 'undefined' && shopItems.colors) || [];
    fetch('/api/shop').then(r => r.ok ? r.json() : null).then(c => { if (c && c.colors) { CATALOGUE = c; if (isOpen('shop-modal')) renderShop(); } }).catch(() => { });
    let shopTab = 'colors', previewColor = null;
    window.openShop = function (tab) {
        if (!prof()) { UI.toast(`${icon('lock')} Log in to use the shop`, 'bad'); return; }
        shopTab = tab === 'skins' ? 'skins' : 'colors'; previewColor = null;
        document.querySelectorAll('.shop-tab').forEach(b => b.classList.toggle('active', (b.getAttribute('onclick') || '').includes(shopTab)));
        openModal('shop-modal'); renderShop();
    };
    window.openLibrary = window.openShop;
    window.switchTab = function (tab, btn) {
        shopTab = tab;
        document.querySelectorAll('.shop-tab').forEach(b => b.classList.toggle('active', btn ? b === btn : (b.getAttribute('onclick') || '').includes(tab)));
        renderShop();
    };
    window.renderShopContent = () => renderShop();
    function shopSend(type, id, category) {
        if (typeof ws === 'undefined' || !ws || ws.readyState !== 1) { UI.toast('Not connected', 'bad'); return; }
        wsSendObj({ type, category: category || 'colors', itemId: id });
    }
    function setPreview(color) {
        const p = prof() || {};
        const name = ($('nameInput') && $('nameInput').value.trim()) || p.username || 'Tank';
        const el = $('shop-preview-name'); if (!el) return;
        const a = window.nameStyleAttr ? nameStyleAttr(color || p.selected_color || '#ffffff') : { cls: '', style: '' };
        el.className = a.cls; el.setAttribute('style', a.style + (a.cls ? ';text-shadow:none;filter:drop-shadow(0 0 1.5px #000) drop-shadow(0 0 1.5px #000) drop-shadow(0 0 1px #000)' : ''));
        el.textContent = name;
    }
    function renderShop() {
        const box = $('shop-content'), p = prof(); if (!box || !p) return;
        $('shop-coins').textContent = fmt(p.coins);
        setPreview(previewColor);
        $('shop-preview').style.display = shopTab === 'colors' ? '' : 'none';
        if (shopTab === 'skins') { renderSkinShop(box, p); return; }
        let un = []; try { un = Array.isArray(p.unlocked_colors) ? p.unlocked_colors : JSON.parse(p.unlocked_colors || '[]'); } catch (e) { }
        const sub = isSub(p), items = catalogue();
        const card = it => {
            const eq = (p.selected_color || '#ffffff') === it.id, owned = it.id === '#ffffff' || (it.sub ? sub : un.includes(it.id));
            let btn;
            if (owned) btn = `<button class="ui-btn grey sm" data-act="wardrobe">${eq ? 'Wearing' : 'Owned'} · Wardrobe</button>`;
            else if (it.sub) btn = `<button class="ui-btn gold sm" disabled>${icon('lock')} Subscribers</button>`;
            else { const ok = (p.coins || 0) >= it.cost; btn = `<button class="ui-btn green sm" data-act="buy" data-id="${esc(it.id)}" data-cost="${it.cost}" ${ok ? '' : 'disabled title="Not enough coins"'}>${icon('coin')} ${fmt(it.cost)}</button>`; }
            const a = window.nameStyleAttr ? nameStyleAttr(it.id) : { cls: '', style: `color:${it.id}` };
            return `<div class="shop-card${eq ? ' equipped' : ''}" data-id="${esc(it.id)}"><span class="sc-name ${a.cls ? 'nm-fancy ' + a.cls : ''}" style="${a.style}">${esc(it.name)}</span>${btn}</div>`;
        };
        const sec = (title, note, list) => list.length ? `<div class="shop-section"><div class="shop-section-head"><b>${title}</b><small>${note}</small></div><div class="shop-grid">${list.map(card).join('')}</div></div>` : '';
        box.innerHTML =
            sec('Classic', '5,000 coins each', [{ id: '#ffffff', name: 'White', cost: 0, tier: 'classic' }, ...items.filter(i => i.tier === 'classic')]) +
            sec('Exotic', '12,500 coins · two-tone gradients', items.filter(i => i.tier === 'exotic')) +
            `<div class="shop-section"><div class="shop-section-head"><b>Animated</b><small>${sub ? 'included with your subscription' : 'subscriber-only'}</small></div>` +
            `<div class="shop-note${sub ? ' sub-on' : ''}">${sub ? `★ Subscription active until ${new Date(p.sub_until).toLocaleDateString()} – every animated colour is yours.` : '★ Animated and shiny names come with the Ditanks subscription, which is coming soon.'}</div>` +
            `<div class="shop-grid">${items.filter(i => i.tier === 'animated').map(card).join('')}</div></div>`;
    }
    document.addEventListener('click', e => {
        const b = e.target.closest('#shop-content [data-act]'); if (!b) return;
        const id = b.dataset.id;
        if (b.dataset.act === 'wardrobe') { UI.openProfile('wardrobe'); return; }   // what you own is worn from the Wardrobe
        if (b.dataset.act === 'buy') {
            const cost = +b.dataset.cost;
            if (cost >= 10000 && !b.dataset.sure) {                                     // big purchases ask once
                b.dataset.sure = '1'; b.innerHTML = 'Confirm?'; b.classList.replace('green', 'gold');
                setTimeout(() => { if (b.isConnected) renderShop(); }, 3000); return;
            }
            shopSend('buy_item', id, b.dataset.cat);
            if (b.dataset.cat === 'skins') UI.toast(`${icon('check')} Bought – wear it from your Wardrobe`, 'good', 2400);
        }
    });
    document.addEventListener('mouseover', e => { const c = e.target.closest('#shop-content .shop-card'); if (c && c.dataset.id !== previewColor) { previewColor = c.dataset.id; setPreview(previewColor); } });
    document.addEventListener('mouseout', e => { const c = e.target.closest('#shop-content .shop-card'); if (c && !c.contains(e.relatedTarget)) { previewColor = null; setPreview(null); } });

    // ---------- tank skins: shop cards, the Wardrobe, holiday badges ----------
    const RARITY_ORDER = ['legendary', 'epic', 'rare', 'uncommon', 'common'];
    const skinList = () => ((CATALOGUE && CATALOGUE.skins) || (window.SHOP_DATA && SHOP_DATA.skins) || []);
    const ownedSkinIds = p => { try { const a = Array.isArray(p.unlocked_skins) ? p.unlocked_skins : JSON.parse(p.unlocked_skins || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
    // event badge: the holiday's picture with the year on top
    const HOLIDAY = {
        isWinter: { name: 'Winter', col: '#3fa9f5', svg: '<g stroke="#fff" stroke-width="2.2" stroke-linecap="round"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M12 3l-2 2M12 3l2 2M12 21l-2-2M12 21l2-2"/></g>' },
        isValentines: { name: "Valentine's", col: '#ff5e9a', svg: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="#fff"/>' },
        isSummer: { name: 'Summer', col: '#ff9f1c', svg: '<circle cx="12" cy="12" r="4.5" fill="#fff"/><g stroke="#fff" stroke-width="2.2" stroke-linecap="round"><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></g>' },
        isHalloween: { name: 'Halloween', col: '#f57c00', svg: '<path d="M12 7c-5 0-7.5 3-7.5 6.5S7 20 12 20s7.5-3 7.5-6.5S17 7 12 7z" fill="#fff"/><path d="M12 7c0-2 1-3.5 3-4" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M8.5 12l1.5 1.5L11.5 12M12.5 12l1.5 1.5 1.5-1.5M8.5 16.5c2 1.3 5 1.3 7 0" stroke="#f57c00" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' }
    };
    function holidayBadge(s) {
        const k = Object.keys(HOLIDAY).find(f => s[f]); if (!k) return '';
        const h = HOLIDAY[k];
        return `<div class="sk-holiday" style="--hc:${h.col}" title="${esc(h.name)} ${s.holidayYear || ''} event skin – limited">${s.holidayYear ? `<b>${esc(s.holidayYear)}</b>` : ''}<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">${h.svg}</svg></div>`;
    }
    const skinCanvas = (id, size) => `<canvas class="sk-cv" data-skin="${esc(id || '')}" width="${size}" height="${size}"></canvas>`;
    function skinCard(s, foot, extraCls) {
        return `<div class="sk-card r-${esc(s.rarity)}${extraCls ? ' ' + extraCls : ''}" data-id="${esc(s.id)}">
            ${holidayBadge(s)}${s.event ? '<span class="sk-limited">Limited</span>' : ''}
            <div class="sk-art">${skinCanvas(s.id, 168)}</div>
            <div class="sk-band"><b>${esc(s.name)}</b><small>${esc(s.rarityName || s.rarity)}</small></div>
            <div class="sk-foot">${foot}</div></div>`;
    }
    function renderSkinShop(box, p) {
        const owned = ownedSkinIds(p), list = skinList().filter(s => s.onSale || owned.includes(s.id))
            .sort((a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity) || b.cost - a.cost || a.name.localeCompare(b.name));
        if (!list.length) { box.innerHTML = '<div class="shop-note">No skins in the shop right now.</div>'; return; }
        box.innerHTML = `<div class="shop-note">Skins show on your tank's body for everyone to see. Wear the ones you own from your <a href="#" data-act="wardrobe">Wardrobe</a>.</div>
            <div class="sk-grid">${list.map(s => {
                let foot;
                if (owned.includes(s.id)) foot = `<button class="ui-btn grey sm" data-act="wardrobe">${p.selected_skin === s.id ? 'Wearing' : 'Owned'} · Wardrobe</button>`;
                else { const ok = (p.coins || 0) >= s.cost; foot = `<button class="ui-btn green sm" data-act="buy" data-cat="skins" data-id="${esc(s.id)}" data-cost="${s.cost}" ${ok ? '' : 'disabled title="Not enough coins"'}>${icon('coin')} ${fmt(s.cost)}</button>`; }
                return skinCard(s, foot, owned.includes(s.id) ? 'owned' : '');
            }).join('')}</div>`;
        paintSkins(box);
    }
    // ---------- the Wardrobe (profile card): wear what you own ----------
    function renderWardrobe() {
        const box = $('pf-wardrobe'), p = prof(); if (!box) return;
        if (!p) { box.innerHTML = '<div class="empty-note">Log in to use your Wardrobe.</div>'; return; }
        const owned = ownedSkinIds(p), skins = skinList().filter(s => owned.includes(s.id)).sort((a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity) || a.name.localeCompare(b.name));
        const cur = p.selected_skin && owned.includes(p.selected_skin) ? p.selected_skin : '';
        const none = `<div class="sk-card r-none${cur ? '' : ' on'}" data-wear-skin="">
            <div class="sk-art">${skinCanvas('', 168)}</div><div class="sk-band"><b>No skin</b><small>Plain</small></div>
            <div class="sk-foot">${cur ? '<button class="ui-btn sm" data-wear-skin="">Wear</button>' : '<button class="ui-btn grey sm" disabled>Wearing</button>'}</div></div>`;
        let un = []; try { un = Array.isArray(p.unlocked_colors) ? p.unlocked_colors : JSON.parse(p.unlocked_colors || '[]'); } catch (e) { }
        const sub = isSub(p), cols = [{ id: '#ffffff', name: 'White' }, ...catalogue().filter(c => c.sub ? sub : un.includes(c.id))];
        const curCol = p.selected_color || '#ffffff';
        const colCard = c => {
            const a = window.nameStyleAttr ? nameStyleAttr(c.id) : { cls: '', style: `color:${c.id}` }, on = curCol === c.id;
            return `<button type="button" class="wr-col${on ? ' on' : ''}" data-wear-color="${esc(c.id)}" ${on ? 'aria-pressed="true"' : ''}><span class="sc-name ${a.cls ? 'nm-fancy ' + a.cls : ''}" style="${a.style}">${esc(c.name || c.id)}</span><small>${on ? 'Wearing' : 'Wear'}</small></button>`;
        };
        box.innerHTML = `
            <div class="set-sub">Tank skins <small class="wr-count">${skins.length} owned</small></div>
            <div class="sk-grid">${none}${skins.map(s => skinCard(s, s.id === cur ? '<button class="ui-btn grey sm" disabled>Wearing</button>' : `<button class="ui-btn sm" data-wear-skin="${esc(s.id)}">Wear</button>`, s.id === cur ? 'on' : '')).join('')}</div>
            ${skins.length ? '' : `<div class="pf-empty">You don't own any skins yet. <a href="#" data-shop="skins">Browse the shop</a></div>`}
            <div class="set-sub">Name colours <small class="wr-count">${cols.length} owned</small></div>
            <div class="wr-cols">${cols.map(colCard).join('')}</div>
            <div class="wr-more"><button type="button" class="ui-btn green sm" data-shop="skins">${icon('shop')} Get more in the shop</button></div>`;
        paintSkins(box);
    }
    document.addEventListener('click', e => {
        const w = e.target.closest('[data-wear-skin]'), c = e.target.closest('[data-wear-color]'), sh = e.target.closest('[data-shop]');
        if (sh) { e.preventDefault(); openShop(sh.dataset.shop); return; }
        if (w && w.closest('#pf-wardrobe')) { const id = w.dataset.wearSkin; if (id === (prof() || {}).selected_skin) return; shopSend('equip_item', id, 'skins'); return; }
        if (c && c.closest('#pf-wardrobe')) { if (c.dataset.wearColor === ((prof() || {}).selected_color || '#ffffff')) return; shopSend('equip_item', c.dataset.wearColor, 'colors'); }
        const wl = e.target.closest('#shop-content a[data-act="wardrobe"]'); if (wl) { e.preventDefault(); UI.openProfile('wardrobe'); }
    });
    // skin previews: drawn once, and the moving ones keep moving while their window is open
    let skinAnim = 0;
    function paintSkins(root) {
        const draw = () => {
            const cvs = [...document.querySelectorAll('#shop-content canvas.sk-cv, #pf-wardrobe canvas.sk-cv')].filter(cv => cv.offsetParent);
            if (!cvs.length) { skinAnim = 0; return; }
            const t = performance.now();
            for (const cv of cvs) if (typeof drawSkinPreview === 'function' && (!cv.dataset.drawn || cv.dataset.anim === '1')) {
                const id = cv.dataset.skin, art = typeof SKIN_ART !== 'undefined' ? SKIN_ART.get(id) : null;
                drawSkinPreview(cv, id || null, t);
                const ready = !id || (art && (!art.disc || art.disc.ready) && (!art.spin || art.spin.ready) && (!art.back || art.back.ready));
                if (ready) { cv.dataset.drawn = '1'; cv.dataset.anim = art && art.spin ? '1' : '0'; }
            }
            skinAnim = requestAnimationFrame(draw);
        };
        if (typeof setSkinCatalog === 'function') setSkinCatalog(skinList());
        if (!skinAnim) skinAnim = requestAnimationFrame(draw);
    }

    // ---------- achievements: four tiers each (bronze, silver, gold, diamond) ----------
    const TIER_KEYS = ['bronze', 'silver', 'gold', 'diamond'], TIER_NAMES = ['Bronze', 'Silver', 'Gold', 'Diamond'];
    const achDefs = () => (typeof achievementsData !== 'undefined' && Array.isArray(achievementsData) ? achievementsData : []).filter(a => a && Array.isArray(a.tiers));
    const achRows = () => (typeof unlockedAchievements !== 'undefined' && Array.isArray(unlockedAchievements) ? unlockedAchievements : []);
    const rowId = r => r && (r.id || r.achievement_id);
    // highest tier reached (0–3), -1 for none; and when it was reached
    function achTier(a) {
        const have = new Map(achRows().map(r => [rowId(r), r]));
        let t = -1, at = 0; a.tiers.forEach((T, i) => { const r = have.get(T.id); if (r) { t = i; at = Math.max(at, r.unlocked_at || 0); } });
        return { t, at };
    }
    const achVal = (a, v) => a.unit === 'time' ? dur(v / 1000) : fmt(v);
    const badgeHtml = (a, t, cls) => {
        const B = typeof ACHIEVEMENT_BADGES !== 'undefined' ? ACHIEVEMENT_BADGES : {};
        return `<div class="achievement-badge ${t < 0 ? 'tb-none' : 'tb-' + TIER_KEYS[t]}${cls ? ' ' + cls : ''}">${B[a.badge] || B.star || ''}</div>`;
    };
    function achCard(a) {
        const { t, at } = achTier(a), done = t >= a.tiers.length - 1, next = a.tiers[Math.min(t + 1, a.tiers.length - 1)];
        const prog = window.achievementProgress || {}, v = prog[a.id];
        const pct = v == null ? null : done ? 100 : Math.max(0, Math.min(100, v / next.goal * 100));
        const pips = a.tiers.map((T, i) => `<i class="pip ${i <= t ? 'on t-' + T.key : ''}" title="${esc(T.name)}: ${esc(T.description)} (+${fmt(T.reward)} coins)"></i>`).join('');
        return `<div class="achievement-card ${t < 0 ? 'locked' : 'unlocked tier-' + TIER_KEYS[t]}">
            ${badgeHtml(a, t)}
            <div class="achievement-info">
                <div class="achievement-name">${esc(a.name)}${t >= 0 ? ` <span class="ach-tier t-${TIER_KEYS[t]}">${TIER_NAMES[t]}</span>` : ''}</div>
                <div class="achievement-desc">${done ? esc(a.tiers[t].description) + ' · all tiers done' : esc(next.description)}</div>
                ${pct == null ? '' : `<div class="ach-prog"><i class="${done ? 't-' + TIER_KEYS[t] : 't-' + next.key}" style="width:${pct.toFixed(1)}%"></i></div>`}
                <div class="ach-meta"><span class="ach-pips">${pips}</span>${done ? `<span>${at ? 'Completed ' + esc(new Date(at).toLocaleDateString()) : 'Completed'}</span>`
                    : `<span>${v != null ? `${achVal(a, Math.min(v, next.goal))} / ${achVal(a, next.goal)} · ` : ''}${icon('coin')} +${fmt(next.reward)}</span>`}</div>
            </div></div>`;
    }
    function achCounts() {
        const defs = achDefs(), ids = new Set(defs.flatMap(a => a.tiers.map(T => T.id)));
        return { got: achRows().filter(r => ids.has(rowId(r))).length, total: ids.size };
    }
    function renderAchievements() {
        const list = $('achievement-list'); if (!list) return;
        const defs = achDefs();
        // furthest along first: highest tier, then closest to the next one
        const prog = window.achievementProgress || {};
        const score = a => { const { t } = achTier(a), n = a.tiers[Math.min(t + 1, 3)], v = prog[a.id] || 0; return t * 10 + Math.min(v / n.goal, 0.99) * 9; };
        list.innerHTML = [...defs].sort((a, b) => score(b) - score(a)).map(achCard).join('') || '<div class="empty-note">No achievements yet.</div>';
        const { got, total } = achCounts();
        $('ach-bar-fill').style.width = (total ? got / total * 100 : 0) + '%';
        $('ach-progress-text').textContent = `${got} / ${total} tiers`;
    }
    UI.renderAchievements = renderAchievements;
    const achOpen = () => isOpen('profile-modal') && pfTab === 'ach';
    async function showAchievementsTab() {
        renderAchievements();
        try { if (typeof loadAchievements === 'function') { await loadAchievements(); if (achOpen()) renderAchievements(); updateAchCount(); } } catch (e) { }
    }
    window.openAchievements = () => UI.openProfile('ach');                // achievements are a tab of the profile card
    window.closeAchievements = () => closeModal('profile-modal');
    window.showAchievementPopup = function (a, progress) {
        if (!a) return;
        try {
            if (typeof unlockedAchievements !== 'undefined' && !unlockedAchievements.some(x => rowId(x) === a.id)) unlockedAchievements.push({ id: a.id, unlocked_at: Date.now() });
            if (progress) window.achievementProgress = Object.assign(window.achievementProgress || {}, progress);
        } catch (e) { }
        updateAchCount();
        if (achOpen()) renderAchievements();
        const feed = $('achievement-feed'); if (!feed) return;
        const t = Math.max(0, Math.min(3, a.tier | 0)), def = achDefs().find(d => d.id === a.base) || { badge: a.badge };
        const el = document.createElement('div'); el.className = 'achievement-popup ap-' + TIER_KEYS[t];
        el.innerHTML = `${badgeHtml(def, t)}<div><div class="ap-label">${esc(a.tierName || TIER_NAMES[t])} achievement</div><div class="ap-name">${esc(a.name)}</div><div class="ap-desc">${esc(a.description || '')}</div>${a.reward ? `<div class="ap-reward">${icon('coin')} +${fmt(a.reward)} coins</div>` : ''}</div>`;
        feed.appendChild(el); setTimeout(() => el.remove(), 5500);
    };

    // ---------- kill notices (top of the screen, like the auto-fire notice) ----------
    UI.onKill = function (d) {
        if (!d) return;
        const name = `<b>${esc(d.name || 'a tank')}</b>`;
        if (d.bounty > 0) {           // tanks with 1,000,000+ score: a gold notice with the bounty
            const coins = `<span class="kt-bounty">${icon('coin')}${fmt(d.bounty)}</span>`;
            UI.toast(`<span class="kt-text">You've destroyed ${name} at ${fmt(d.score)}! ${coins}${d.paid ? '' : ' <small class="kt-login">(log in to collect)</small>'}</span>`, 'gold', 3200);
        } else UI.toast(`<span class="kt-text">You've killed ${name}</span>`, 'good', 1800);
    };

    // ---------- active powerups: a notice per powerup on the left, with what it does and a countdown ----------
    const PU_FX = { movementSpeed: '+50% movement speed', reload: '+50% fire rate', damage: '+50% bullet damage', fov: '+30% view distance',
        bulletSpeed: '+50% bullet speed', forceField: 'Damages anything that comes close', maxHealth: '+50% max health', healthRegen: 'Heals 10% of your health a second' };
    const puState = { src: null, at: 0, left: {}, total: {} };
    function puLeft(now) {
        const st = typeof myStats !== 'undefined' ? myStats : null, pw = st && st.powerups;
        if (st !== puState.src) {          // a new playerStats message: the server sends milliseconds left
            puState.src = st; puState.at = now; puState.left = {};
            for (const k in pw || {}) { const v = Number(pw[k]); if (!(v > 0)) continue; const ms = v > 1e12 ? v - Date.now() : v; if (ms > 0) puState.left[k] = ms; }
        }
        const out = [];
        for (const k in puState.left) {
            const ms = puState.left[k] - (now - puState.at); if (ms <= 0) continue;
            // the full length: 30 s, or longer if this one started with more (picked up again while running)
            puState.total[k] = Math.max(puState.total[k] && ms <= puState.total[k] ? puState.total[k] : 0, ms, 30000);
            out.push([k, ms]);
        }
        for (const k in puState.total) if (!puState.left[k] || puState.left[k] - (now - puState.at) <= 0) delete puState.total[k];
        return out.sort((a, b) => a[1] - b[1]);
    }
    function renderPowerups() {
        const box = $('powerup-list'); if (!box) return;
        const alive = typeof myId !== 'undefined' && myId != null && !(typeof isWorldMode !== 'undefined' && isWorldMode) && $('game-ui') && getComputedStyle($('game-ui')).display !== 'none';
        const list = alive ? puLeft(performance.now()) : [];
        if (!list.length) { if (box.childElementCount) box.innerHTML = ''; box.style.display = 'none'; return; }
        box.style.display = '';
        const names = typeof POWERUP_NAMES !== 'undefined' ? POWERUP_NAMES : {};
        const seen = new Set();
        for (const [k, ms] of list) {
            seen.add(k);
            let el = box.querySelector(`[data-pu="${k}"]`);
            if (!el) {
                const col = typeof powerupColor === 'function' ? powerupColor(k) : '#fff';
                el = document.createElement('div'); el.className = 'pu-card'; el.dataset.pu = k; el.style.setProperty('--pu', col);
                el.innerHTML = `<i class="pu-dot"></i><div class="pu-txt"><div class="pu-top"><b>${esc(names[k] || k)}</b><span class="pu-time"></span></div><small>${esc(PU_FX[k] || 'Powerup')}</small><div class="pu-bar"><i></i></div></div>`;
                box.appendChild(el);
            }
            const sec = Math.ceil(ms / 1000);
            el.querySelector('.pu-time').textContent = sec >= 60 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : sec + 's';
            el.querySelector('.pu-bar i').style.width = Math.max(0, Math.min(100, ms / (puState.total[k] || 30000) * 100)).toFixed(1) + '%';
            el.classList.toggle('ending', ms < 5000);
        }
        for (const el of [...box.children]) if (!seen.has(el.dataset.pu)) el.remove();
        // soonest to run out on top; nodes are only moved when the order changes (moving one restarts its animation)
        const order = list.map(x => x[0]);
        if ([...box.children].some((el, i) => el.dataset.pu !== order[i])) for (const k of order) box.appendChild(box.querySelector(`[data-pu="${k}"]`));
        // sits just above the stat bars (bottom left); on a touch screen, below the top-left buttons
        const sp = $('stats-panel'), touch = document.documentElement.classList.contains('touch');
        if (!touch && sp && getComputedStyle(sp).display !== 'none') {
            const r = sp.getBoundingClientRect();
            box.style.top = ''; box.style.bottom = Math.max(12, innerHeight - r.top + 10) + 'px';
        } else { box.style.bottom = ''; box.style.top = '50%'; }
        // the tank upgrade choices (top left) stay visible: the notices move to their right while they're up
        const up = $('upgrades-panel'), ur = up && up.childElementCount && getComputedStyle(up).display !== 'none' ? up.getBoundingClientRect() : null;
        box.style.left = ur && ur.width ? Math.round(ur.right + 10) + 'px' : '';
    }
    setInterval(renderPowerups, 200);

    // ---------- keybinds (Settings → Controls): click a key to remove it, + to add one ----------
    function renderKeybinds() {
        const list = $('kb-list'); if (!list || typeof KB === 'undefined') return;
        list.innerHTML = KB_ACTIONS.map(a => `<div class="kb-row" data-act="${a.id}"><span class="kb-label">${esc(a.label)}</span><span class="kb-keys">${
            (KB.binds[a.id] || []).map(k => `<button type="button" class="kb-key" data-key="${esc(k)}" title="Remove">${esc(KB.name(k))}</button>`).join('') || '<span class="kb-none">none</span>'
            }<button type="button" class="kb-add" title="Add a key" aria-label="Add a key for ${esc(a.label)}">+</button></span></div>`).join('');
    }
    function kbPopup(anchor, html) {
        document.querySelectorAll('.kb-pop').forEach(p => p.remove());
        const p = document.createElement('div'); p.className = 'kb-pop'; p.innerHTML = html;
        anchor.closest('.kb-row').appendChild(p);
        return p;
    }
    let kbCapture = null;                                                // the "press a key" listener while one is active
    function stopCapture() { if (kbCapture) { document.removeEventListener('keydown', kbCapture.key, true); document.removeEventListener('mousedown', kbCapture.mouse, true); kbCapture = null; } document.querySelectorAll('.kb-pop').forEach(p => p.remove()); }
    function addBinding(act, input, pop) {
        if (KB_RESERVED.has(input)) { pop.innerHTML = `<b>${esc(KB.name(input))}</b> is reserved (${input === 'escape' ? 'closes windows' : 'stat upgrades'}). Try another key.`; setTimeout(stopCapture, 1600); return; }
        const others = KB.actionsOf(input).filter(id => id !== act);
        const apply = () => {
            for (const id of others) KB.binds[id] = KB.binds[id].filter(k => k !== input);
            if (!KB.binds[act].includes(input)) KB.binds[act].push(input);
            KB.save(); stopCapture(); renderKeybinds(); setTips();
        };
        if (KB.binds[act].includes(input)) return stopCapture();
        if (!others.length) return apply();
        const names = others.map(id => (KB_ACTIONS.find(a => a.id === id) || {}).label || id).join(', ');
        pop.innerHTML = `<b>${esc(KB.name(input))}</b> is already used for <i>${esc(names)}</i>. Move it here?<span class="kb-pop-btns"><button type="button" class="kb-yes">Move</button><button type="button" class="kb-no">Cancel</button></span>`;
        pop.querySelector('.kb-yes').onclick = apply; pop.querySelector('.kb-no').onclick = stopCapture;
        document.removeEventListener('keydown', kbCapture.key, true); document.removeEventListener('mousedown', kbCapture.mouse, true);
    }
    document.addEventListener('click', e => {
        const t = e.target;
        if (t.closest && t.closest('#kb-reset')) { stopCapture(); KB.reset(); renderKeybinds(); setTips(); UI.toast('Keybinds reset to the defaults', 'good', 1500); return; }
        const keyBtn = t.closest && t.closest('.kb-key'), addBtn = t.closest && t.closest('.kb-add');
        if (!keyBtn && !addBtn) return;
        const row = (keyBtn || addBtn).closest('.kb-row'), act = row.dataset.act, a = KB_ACTIONS.find(x => x.id === act);
        stopCapture();
        if (keyBtn) {
            const k = keyBtn.dataset.key;
            const pop = kbPopup(keyBtn, `Remove <b>${esc(KB.name(k))}</b> from <i>${esc(a.label)}</i>?<span class="kb-pop-btns"><button type="button" class="kb-yes red">Remove</button><button type="button" class="kb-no">Cancel</button></span>`);
            pop.querySelector('.kb-yes').onclick = () => { KB.binds[act] = KB.binds[act].filter(x => x !== k); KB.save(); KB.releaseAll(); stopCapture(); renderKeybinds(); setTips(); };
            pop.querySelector('.kb-no').onclick = stopCapture;
            return;
        }
        const pop = kbPopup(addBtn, `<div class="kb-catch" tabindex="-1">Press a key, or click a mouse button in this box…</div><span class="kb-pop-btns"><button type="button" class="kb-no">Cancel</button></span>`);
        pop.querySelector('.kb-no').onclick = stopCapture;
        const zone = pop.querySelector('.kb-catch'); zone.addEventListener('contextmenu', ev => ev.preventDefault());
        kbCapture = {
            key: ev => {
                ev.preventDefault(); ev.stopImmediatePropagation();
                if (ev.key === 'Escape') return stopCapture();
                addBinding(act, ev.key.toLowerCase(), pop);
            },
            mouse: ev => {
                if (!zone.contains(ev.target)) return;                    // clicks elsewhere (Cancel, other buttons) work normally
                ev.preventDefault(); ev.stopImmediatePropagation();
                addBinding(act, 'mouse' + ev.button, pop);
            }
        };
        setTimeout(() => { if (!kbCapture) return; document.addEventListener('keydown', kbCapture.key, true); document.addEventListener('mousedown', kbCapture.mouse, true); }, 0);
    });
    renderKeybinds();
    function renderHelpKeys() {
        const el = $('help-keys'); if (!el) return;
        const k = id => (typeof KB !== 'undefined' ? (KB.binds[id] || []) : []).map(x => `<kbd>${esc(KB.name(x))}</kbd>`).join(' ') || '<kbd>—</kbd>';
        el.innerHTML = `<span>${['up', 'left', 'down', 'right'].map(id => `<kbd>${esc(kbName(id))}</kbd>`).join('')}</span><span>Move (or the left thumb stick)</span>
            <span><kbd>Mouse</kbd></span><span>Aim · ${esc(kbName('fire'))} to shoot (or the right thumb stick)</span>
            <span>${k('autofire')} / ${k('autospin')}</span><span>Auto-fire / auto-spin</span>
            <span>${k('ability')}</span><span>Ability: push drones away · Predator scope</span>
            <span><kbd>1</kbd>–<kbd>8</kbd></span><span>Upgrade a stat · ${k('upgrades')} shows your build</span>
            <span>${k('hud')}</span><span>Hide the HUD for screenshots</span>
            <span><kbd>Enter</kbd></span><span>Play · play again after dying</span>`;
    }

    // ---------- leaderboard ----------
    let lbBusy = 0;
    window.openLeaderboard = function () {
        const ms = $('leaderboard-mode');
        if (ms && ms.options.length <= 1) for (const m of (typeof MODE_ORDER !== 'undefined' ? MODE_ORDER : ['FFA', '2TDM', '4TDM', 'MAZE'])) if (m !== 'SANDBOX') ms.add(new Option(MODE_LABELS[m] || m, m));
        openModal('leaderboard-modal'); window.fetchLeaderboard();
    };
    window.fetchLeaderboard = async function () {
        const tb = $('leaderboard-tbody'); if (!tb) return;
        const mode = $('leaderboard-mode').value || 'all', tank = $('leaderboard-tank').value, players = $('leaderboard-players').checked;
        const my = ++lbBusy;
        tb.innerHTML = '<tr><td colspan="6" class="empty-note">Loading…</td></tr>';
        let d;
        try { d = await (await fetch(`/api/scores?mode=${encodeURIComponent(mode)}${tank ? '&tank=' + encodeURIComponent(tank) : ''}${players ? '&players=1' : ''}`, { cache: 'no-store' })).json(); }
        catch (e) { if (my === lbBusy) tb.innerHTML = '<tr><td colspan="6" class="empty-note">Couldn\'t load the leaderboard.</td></tr>'; return; }
        if (my !== lbBusy) return;
        const ts = $('leaderboard-tank'), keep = ts.value;
        ts.innerHTML = '<option value="">All tanks</option>' + (d.tanks || []).filter(t => t.tank).map(t => `<option value="${esc(t.tank)}">${esc(t.tank)}</option>`).join('');
        ts.value = [...ts.options].some(o => o.value === keep) ? keep : '';
        const rows = d.leaderboard || [], me = prof() && prof().id;
        if (!rows.length) { tb.innerHTML = `<tr><td colspan="6" class="empty-note">No scores yet${tank ? ' with the ' + esc(tank) : ''}${players ? ' by players' : ''}.</td></tr>`; return; }
        const teamCol = typeof getTeamColor === 'function' ? getTeamColor(1) : '#00b2e1';
        tb.innerHTML = rows.map((r, i) => {
            const s = r.scorer || {}, k = r.killer || {}, acct = s.account, mine = acct && me && acct.id === me;
            const rank = i < 3 ? `<span class="lb-medal m${i + 1}">${i + 1}</span>` : i + 1;
            const ic = typeof getCachedTankIcon === 'function' && r.tank ? `<img src="${getCachedTankIcon(r.tank, teamCol)}" alt="">` : '';
            return `<tr class="${i < 3 ? 'r' + (i + 1) : ''}${mine ? ' mine' : ''}"><td class="lb-rank">${rank}</td>
                <td class="lb-player"><b>${esc(s.name || 'Unnamed')}${s.isBot ? '<span class="lb-bot">BOT</span>' : ''}</b>${acct && acct.username && acct.username !== s.name ? `<small>${esc(acct.username)}</small>` : ''}</td>
                <td class="lb-score">${fmt(r.score)}</td>
                <td class="lb-col-tank"><span class="lb-tank">${ic}${esc(r.tank || 'Basic')}</span></td>
                <td class="lb-col-mode"><span class="lb-mode">${esc(MODE_TITLES[r.mode] || r.mode)}</span></td>
                <td class="lb-col-killer lb-killer">${k.name ? esc(k.name) + (k.isBot ? '<span class="lb-bot">BOT</span>' : '') : '<span style="color:#999">—</span>'}</td></tr>`;
        }).join('');
    };

    // ---------- changelog ----------
    let CL = [];
    UI.changelogs = function (list) {
        CL = Array.isArray(list) ? list : [];
        const box = $('latest-changelog'); if (!box) return;
        if (!CL.length) { box.innerHTML = '<div class="empty-note" style="padding:8px 0">No updates posted yet.</div>'; return; }
        const l = CL[0], fresh = Date.now() - (l.date || 0) < 7 * 86400000;
        box.innerHTML = `<div class="cl-latest-title">${esc(l.title)}</div><div class="cl-latest-date">${esc(new Date(l.date).toLocaleDateString(undefined, { dateStyle: 'medium' }))}${fresh ? '<span class="cl-new">NEW</span>' : ''}</div><div class="cl-latest-desc">${esc(l.description || '')}</div>`;
        renderChangelogList();
    };
    function renderChangelogList() {
        const box = $('full-changelog-content'); if (!box) return;
        const q = ($('cl-search') && $('cl-search').value.trim().toLowerCase()) || '';
        const hit = l => !q || [l.title, l.description, l.markdown].some(t => String(t || '').toLowerCase().includes(q));
        const mark = t => { const e = esc(t); if (!q) return e; const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[&<>"']/g, c => esc(c)), 'gi'); return e.replace(re, m => `<mark>${m}</mark>`); };
        const list = CL.filter(hit);
        box.innerHTML = list.map(l => `<div class="cl-entry"><h3>${mark(l.title)}</h3><div class="cl-date">${esc(new Date(l.date).toLocaleDateString(undefined, { dateStyle: 'long' }))}</div>${l.description ? `<p>${mark(l.description)}</p>` : ''}${l.markdown ? `<pre>${mark(l.markdown)}</pre>` : ''}</div>`).join('')
            || `<div class="empty-note">${CL.length ? 'No updates match your search.' : 'No updates posted yet.'}</div>`;
    }
    UI.openChangelogs = () => { openModal('full-changelog-modal'); renderChangelogList(); };
    if ($('cl-search')) $('cl-search').addEventListener('input', renderChangelogList);
    if (window.UI_CHANGELOGS) UI.changelogs(window.UI_CHANGELOGS);

    // ---------- profile & statistics ----------
    // The profile card has three tabs: Statistics, Achievements and the Wardrobe (wear your skins and name colours).
    let pfTab = 'stats';
    function setProfileTab(tab) {
        pfTab = ['stats', 'ach', 'wardrobe'].includes(tab) ? tab : 'stats';
        document.querySelectorAll('#profile-modal .pf-tab').forEach(b => { const on = b.dataset.tab === pfTab; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
        document.querySelectorAll('#profile-modal .pf-pane').forEach(p => { p.hidden = p.dataset.pane !== pfTab; });
        if (pfTab === 'ach') showAchievementsTab();
        if (pfTab === 'wardrobe') renderWardrobe();
        if (pfTab === 'stats' && !$('profile-content').dataset.loaded) loadStats();
    }
    document.addEventListener('click', e => { const b = e.target.closest('#profile-modal .pf-tab'); if (b) setProfileTab(b.dataset.tab); });
    UI.openProfile = function (tab) {
        const token = typeof sessionToken !== 'undefined' ? sessionToken : LS.get('sessionToken', '');
        if (!token) { UI.toast(`${icon('lock')} Log in to see your profile`, 'bad'); return; }
        $('profile-content').dataset.loaded = '';
        openModal('profile-modal'); setProfileTab(tab || 'stats');
    };
    UI.refreshWardrobe = () => { if (isOpen('profile-modal') && pfTab === 'wardrobe') renderWardrobe(); if (isOpen('shop-modal')) renderShop(); };
    async function loadStats() {
        const box = $('profile-content'); if (!box) return;
        const token = typeof sessionToken !== 'undefined' ? sessionToken : LS.get('sessionToken', '');
        box.dataset.loaded = '1';
        box.innerHTML = '<div class="empty-note">Loading…</div>';
        let s;
        try { const r = await fetch('/api/me/stats', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' }); if (!r.ok) throw 0; s = await r.json(); }
        catch (e) { box.innerHTML = '<div class="empty-note">Couldn\'t load your statistics.</div>'; return; }
        const kd = s.deaths ? (s.kills / s.deaths) : s.kills;
        const stat = (l, v, hl) => `<div class="pf-stat${hl ? ' hl' : ''}"><small>${l}</small><b title="${esc(v)}">${v}</b></div>`;
        const tanks = Object.entries(s.tanks || {}).sort((a, b) => b[1].g - a[1].g).slice(0, 6);
        const teamCol = typeof getTeamColor === 'function' ? getTeamColor(1) : '#00b2e1';
        const nm = UI.nameHtml(s.username || 'Player', s.nameColor || '#ffffff', 'pf-name' + (String(s.nameColor || '').startsWith('#') ? '' : ' nm-fancy'));
        box.innerHTML = `
            <div class="pf-head"><div class="acc-avatar" id="pf-av"><img id="pf-img" alt=""><span id="pf-fb" style="font:700 26px Ubuntu,sans-serif;color:#fff"></span></div>
                <div><div>${nm}${s.subscriber ? ' <span class="sub-badge">★ Subscriber</span>' : ''}</div>
                <div class="pf-sub">${s.since ? 'Joined ' + esc(new Date(s.since).toLocaleDateString(undefined, { dateStyle: 'medium' })) : 'No games recorded'} · ${icon('coin')} ${fmt(s.coins)} coins</div></div></div>
            <div class="set-sub">Overall</div>
            <div class="pf-grid" id="pf-overall">
                ${stat('Best score', fmt(s.bestScore), true)}${stat('Games played', fmt(s.games))}${stat('Kills', fmt(s.kills))}${stat('Deaths', fmt(s.deaths))}
                <div class="pf-more">
                ${stat('K/D Ratio', kd.toFixed(2))}${stat('Shapes destroyed', fmt(s.shapes))}${stat('Playtime', dur(s.playMs / 1000))}${stat('Longest life', dur(s.longestMs / 1000))}
                ${stat('Most kills in a run', fmt(s.bestKills))}${stat('Total score', fmt(s.totalScore))}${stat('Coins earned', fmt(s.coinsEarned))}
                ${stat('Best tank', esc(s.bestTank || '—'))}${stat('Achievements', `${s.achievements} / ${s.achievementsTotal}`)}
                </div>
            </div>
            <button type="button" class="pf-expand" id="pf-expand" aria-expanded="false"><span>Show all statistics</span><svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <div class="set-sub">Most played tanks</div>
            ${tanks.length ? `<div class="pf-list">${tanks.map(([t, v]) => `<div class="pf-row">${typeof getCachedTankIcon === 'function' ? `<img src="${getCachedTankIcon(t, teamCol)}" alt="">` : '<span></span>'}<span>${esc(t)}</span><small>${fmt(v.g)} games</small><span>${fmt(v.b)}</span></div>`).join('')}</div>` : '<div class="pf-empty">Play a few games to see your favourite tanks here.</div>'}
            <div class="set-sub">Modes</div>
            ${Object.keys(s.modes || {}).length ? `<div class="pf-list">${Object.entries(s.modes).sort((a, b) => b[1].g - a[1].g).map(([m, v]) => `<div class="pf-row"><span style="width:30px;display:flex;justify-content:center">${icon(MODE_ICONS[m] || 'mode_ffa')}</span><span>${esc(MODE_LABELS[m] || m)}</span><small>${fmt(v.g)} games · ${fmt(v.k || 0)} kills</small><span>${fmt(v.b)}</span></div>`).join('')}</div>` : '<div class="pf-empty">No games recorded yet.</div>'}
            <div class="pf-empty" style="font-size:12px">Statistics count games played while logged in</div>`;
        setAvatar($('pf-av'), $('pf-img'), $('pf-fb'), s.pfp, s.username);
        const ex = $('pf-expand');
        if (ex) ex.onclick = () => { const g = $('pf-overall'), open = !g.classList.contains('open'); g.classList.toggle('open', open); ex.classList.toggle('open', open); ex.setAttribute('aria-expanded', open); ex.querySelector('span').textContent = open ? 'Show less' : 'Show all statistics'; };
    }

    // ---------- how to play ----------
    UI.openHelp = () => { renderHelpKeys(); openModal('help-modal'); };

    // ---------- random names ----------
    const NA = ['Swift', 'Silent', 'Iron', 'Lucky', 'Rapid', 'Brave', 'Shadow', 'Crimson', 'Neon', 'Frost', 'Turbo', 'Atomic', 'Cosmic', 'Sly', 'Mighty', 'Quantum', 'Solar', 'Rusty', 'Wild', 'Zen'];
    // "<adjective> <tank>", e.g. "Swift Overlord" (names are at most 15 characters)
    const tankNames = () => { try { if (typeof TANK_LEVEL !== 'undefined') return Object.keys(TANK_LEVEL); } catch (e) { } return ['Tank', 'Twin', 'Sniper', 'Overlord', 'Booster', 'Fighter', 'Ranger', 'Predator']; };
    UI.randomName = function () {
        const pick = a => a[Math.floor(Math.random() * a.length)], NB = tankNames();
        let n, tries = 0; do { n = pick(NA) + ' ' + pick(NB); } while (n.length > 15 && ++tries < 200);
        if (n.length > 15) n = pick(NA) + ' Tank';
        const el = $('nameInput'); if (el) { el.value = n; el.dispatchEvent(new Event('input')); el.focus(); }
    };

    // ---------- death summary ----------
    let lastDeath = null, loginTimer = 0, coinTimer = 0;
    UI.onDeath = function (d) {
        lastDeath = d || {};
        clearTimeout(loginTimer); clearInterval(coinTimer);
        const title = $('death-screen').querySelector('.ds-title');
        title.textContent = d.killerName ? 'You were killed by' : 'Game over';
        $('death-screen').classList.toggle('no-killer', !d.killerName);
        $('ds-killer').innerHTML = d.killerName ? `${esc(d.killerName)}${d.killerTank ? ` <span class="ds-ktank"> ${esc(d.killerTank)}</span>` : ''}` : '';
        $('ds-score').textContent = fmt(d.score);
        $('ds-kills').textContent = fmt(d.kills || 0);
        $('ds-level').textContent = d.level || 1;
        $('ds-time').textContent = dur(d.timeAlive || 0);
        $('ds-shapes').textContent = fmt(d.shapes || 0);
        $('ds-tank-name').textContent = d.tank || '';
        $('ds-again').textContent = 'Play again'; $('ds-again').disabled = false;
        $('ds-login').style.display = 'none';
        // the coins this run earned (or would have, for a guest), counting up
        const rw = $('ds-reward'); rw.innerHTML = '';
        if (!d.sandbox && d.coins > 0) {
            rw.innerHTML = `<div class="ds-coins">${icon('coin')}<b>+<span id="ds-coin-n">0</span></b><small>${d.guest ? 'coins (not saved)' : 'coins earned'}</small></div>${d.best ? '<div class="ds-best">New personal best!</div>' : ''}`;
            const n = d.coins, t0 = performance.now(), el = $('ds-coin-n');
            coinTimer = setInterval(() => { const k = Math.min(1, (performance.now() - t0) / 900); el.textContent = fmt(n * (1 - Math.pow(1 - k, 3))); if (k >= 1) clearInterval(coinTimer); }, 30);
        } else if (d.best) rw.innerHTML = '<div class="ds-best">★ New personal best</div>';
        if (d.guest) loginTimer = setTimeout(() => {
            if (!deathOpen()) return;
            $('dsl-title').textContent = d.coins > 0 && !d.sandbox ? `Log in to keep your ${fmt(d.coins)} coins` : 'Log in to save your progress';
            $('ds-login').style.display = '';
        }, d.coins > 0 ? 2200 : 900);
        if (!isTouch()) setTimeout(() => { const b = $('ds-again'); if (b && deathOpen()) b.focus({ preventScroll: true }); }, 50);
        hideHints();
    };
    UI.onDisconnect = function () {
        clearTimeout(loginTimer); clearInterval(coinTimer);
        $('ds-killer').innerHTML = 'The connection to the server was lost.';
        $('ds-reward').innerHTML = ''; $('ds-login').style.display = 'none'; $('death-screen').classList.remove('no-killer');
        $('ds-again').textContent = 'Reconnect';
    };
    UI.playAgain = function () {
        const b = $('ds-again');
        if (typeof ws === 'undefined' || !ws || ws.readyState > 1 || b.textContent === 'Reconnect') { location.reload(); return; }
        const go = () => {
            const pb = $('playBtn'), t0 = Date.now();
            const tryNow = () => { if (pb && !pb.disabled && ws && ws.readyState === 1) spawnPlayer(); else if (Date.now() - t0 < 6000) setTimeout(tryNow, 120); else location.reload(); };
            tryNow();
        };
        b.disabled = true;
        if (window.Ads && Ads.between) Ads.between(go); else go();
    };
    // spectating: the bar shows whom you're watching and brings the summary back
    setInterval(() => { const bar = $('spectate-bar'); if (bar && bar.style.display !== 'none' && typeof updateSpectateLabel === 'function') updateSpectateLabel(); }, 500);

    // ---------- first-game hints ----------
    let hintTimer = 0;
    function hideHints() { const h = $('ig-hints'); if (h) { h.classList.add('out'); setTimeout(() => h.remove(), 600); } clearTimeout(hintTimer); }
    function showHints() {
        const n = +LS.get('hintsShown', '0'); if (!opt('hints') || n >= 3) return;
        LS.set('hintsShown', String(n + 1));
        hideHints();
        const h = document.createElement('div'); h.id = 'ig-hints';
        const mv = ['up', 'left', 'down', 'right'].map(kbName).join('');
        const items = isTouch() ? ['Left thumb: move', 'Right thumb: aim & shoot', 'Stats button: upgrade', 'Shoot shapes to level up']
            : [`${mv.length === 4 ? mv : 'Move keys'}: move`, `Mouse: aim · ${kbName('fire')} to shoot`, `${kbName('autofire')}: auto-fire`, '1–8: upgrade stats', 'Shoot shapes to level up'];
        h.innerHTML = items.map(t => `<span>${esc(t)}</span>`).join('');
        document.body.appendChild(h);
        hintTimer = setTimeout(hideHints, 8000);
    }
    const _spawnPlayer = window.spawnPlayer;
    window.spawnPlayer = function () { _spawnPlayer.apply(this, arguments); showHints(); document.documentElement.classList.remove('hud-off'); };
    const _continue = window.continueToMenuNow;
    // the death summary fades out first, then the menu slides in (ui.css "motion")
    if (_continue) window.continueToMenuNow = function () {
        const ds = $('death-screen'), args = arguments, self = this;
        const go = () => { if (ds) ds.classList.remove('ds-out'); _continue.apply(self, args); hideHints(); document.documentElement.classList.remove('hud-off'); };
        if (ds && ds.style.display !== 'none' && getComputedStyle(ds).display !== 'none' && !calm()) {
            if (ds.classList.contains('ds-out')) return;          // already on its way out
            ds.classList.add('ds-out'); setTimeout(go, 200); return;
        }
        go();
    };

    // ---------- leaving a game ----------
    const _exitGame = window.exitGame;
    window.exitGame = function () {
        if (opt('confirm-exit')) return _exitGame();
        if (typeof isWorldMode !== 'undefined' && isWorldMode) worldSend('world_leave');
        if (typeof setSandboxUrl === 'function') setSandboxUrl(null);
        location.reload();
    };

    // ---------- in-game buttons: labels, desktop auto-fire / auto-spin / full screen / help ----------
    function setTips() {
        const tips = { 'exit-btn': 'Leave game', 'ig-set-btn': 'Settings', 'ig-fire-btn': `Auto-fire  (${kbName('autofire')})`, 'ig-spin-btn': `Auto-spin  (${kbName('autospin')})`,
            'ig-full-btn': 'Full screen' };
        for (const [id, t] of Object.entries(tips)) { const el = $(id); if (el) { el.dataset.tip = t; el.removeAttribute('title'); el.setAttribute('aria-label', t.replace(/\s+\(.*/, '')); } }
    }
    setTips(); UI.setTips = setTips;
    {
        const help = document.createElement('div'); help.id = 'ig-help-btn'; help.textContent = '?'; help.dataset.tip = 'Controls'; help.setAttribute('role', 'button'); help.setAttribute('aria-label', 'Controls');
        help.onclick = () => UI.openHelp();
        document.body.appendChild(help);
        let left = 110;
        for (const id of ['ig-fire-btn', 'ig-spin-btn', 'ig-full-btn']) {
            const el = $(id); if (!el) continue;
            el.classList.add('desk'); el.dataset.deskLeft = left; left += 50;
            el.addEventListener('click', e => {
                if (isTouch()) return;                                                       // touch has its own handler
                e.preventDefault();
                if (id === 'ig-fire-btn') autoFire = !autoFire;
                else if (id === 'ig-spin-btn') autoSpin = !autoSpin;
                else { const d = document; if (d.fullscreenElement) d.exitFullscreen && d.exitFullscreen(); else d.documentElement.requestFullscreen && d.documentElement.requestFullscreen().catch(() => { }); }
            });
        }
        help.dataset.deskLeft = left;
        const st = document.createElement('style');
        st.textContent = `html.ig-on:not(.touch) .ig-auto.desk, html.ig-on:not(.touch) #ig-help-btn { display: flex !important; top: 10px; }
            ${['ig-fire-btn', 'ig-spin-btn', 'ig-full-btn', 'ig-help-btn'].map(id => `html:not(.touch) #${id} { left: ${($(id) || help).dataset.deskLeft}px; }`).join('\n')}`;
        document.head.appendChild(st);
    }
    const _igButtons = window.igButtons;
    window.igButtons = function (on) { _igButtons(on); document.documentElement.classList.toggle('ig-on', !!on); };
    // keep the buttons lit to match, and say when E / C flip them
    let lastFire = null, lastSpin = null;
    setInterval(() => {
        if (typeof autoFire === 'undefined') return;
        const f = $('ig-fire-btn'), s = $('ig-spin-btn');
        if (!isTouch()) { if (f) f.classList.toggle('on', !!autoFire); if (s) s.classList.toggle('on', !!autoSpin); }
        if (inGame()) {
            if (lastFire !== null && lastFire !== autoFire) UI.toast(`Auto-fire <b>${autoFire ? 'on' : 'off'}</b>`, autoFire ? 'good' : '', 1200);
            if (lastSpin !== null && lastSpin !== autoSpin) UI.toast(`Auto-spin <b>${autoSpin ? 'on' : 'off'}</b>`, autoSpin ? 'good' : '', 1200);
        }
        lastFire = autoFire; lastSpin = autoSpin;
    }, 150);

    // ---------- hotkeys: Enter plays, Enter / Esc on the death summary, U hides the HUD ----------
    const typing = e => { const t = e.target; return t && (t.tagName === 'INPUT' && t.type !== 'checkbox' && t.type !== 'range' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); };
    document.addEventListener('keydown', e => {
        if (e.repeat || MODALS.some(isOpen) || (typeof igSettingsOpen === 'function' && igSettingsOpen())) return;
        if (deathOpen()) {
            if (e.key === 'Enter' || e.key === ' ') { if (!typing(e)) { e.preventDefault(); e.stopPropagation(); UI.playAgain(); } }
            else if (e.key === 'Escape') { e.preventDefault(); continueToMenu(); }
            return;
        }
        if (e.key === 'Enter' && menuOpen() && (!typing(e) || e.target.id === 'nameInput')) {
            const pb = $('playBtn'); if (pb && !pb.disabled && pb.textContent.trim() === 'Play') { e.preventDefault(); e.stopPropagation(); spawnPlayer(); }
            return;
        }
    });
    // Hide / show the HUD (its key is set in Settings → Controls, U by default)
    UI.toggleHud = function () {
        if (!inGame()) return;
        const off = document.documentElement.classList.toggle('hud-off');
        UI.toast(off ? `To turn on HUD again, press <kbd>${esc(kbName('hud'))}</kbd>` : 'HUD shown', '', 1600);
    };

    // ---------- the mobile scoreboard shows as many rows as the screen has room for ----------
    const fitStyle = document.createElement('style'); document.head.appendChild(fitStyle);
    function fitScoreboard() {
        if (!isTouch()) return;
        const rows = document.querySelectorAll('#score-list .sb-entry');
        let rowPx, top;
        if (rows.length >= 2 && rows[0].offsetParent) { const a = rows[0].getBoundingClientRect(), b = rows[1].getBoundingClientRect(); rowPx = b.top - a.top; top = a.top; }
        else { const k = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1) * 0.78; rowPx = 32 * k; top = 50 * k; }
        if (!(rowPx > 4)) return;
        // keep the board in the top ~45% of the screen: the rest is for the thumb sticks, the minimap and the level bar
        const n = Math.max(3, Math.min(10, Math.floor((innerHeight * 0.45 - top) / rowPx) + 1));
        const css = `html.touch #scoreboard .sb-entry { display: block !important; }
            html.touch #scoreboard:not(.t-open) .sb-entry:nth-child(n+${n + 1}) { display: none !important; }`;
        if (fitStyle.textContent !== css) fitStyle.textContent = css;
    }
    setInterval(() => { if (inGame()) fitScoreboard(); }, 2000);
    fitScoreboard(); addEventListener('resize', fitScoreboard); setTimeout(fitScoreboard, 1500);

    // ---------- Discord button ----------
    { const a = $('discord-promo'); if (a && SITE.discord) { a.href = SITE.discord; a.style.display = ''; } }

    // ---------- startup ----------
    if (prof()) UI.account();
    setTimeout(updateAchCount, 1500); setTimeout(updateAchCount, 4000);
})();
