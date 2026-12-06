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
        // pinned powerup notices (#ui-pins, always first) don't count towards the limit
        const list = box.querySelectorAll(':scope > .ui-toast'); for (let i = 0; i < list.length - 4; i++) list[i].remove();
        setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, ms || 2200);
    };

    // ---------- windows ----------
    const MODALS = ['shop-modal', 'leaderboard-modal', 'profile-modal', 'help-modal', 'full-changelog-modal', 'friends-modal', 'friend-invite-modal', 'sandbox-modal'];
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
        const nameEl = $('ui-username'), [nb, nt] = UI.splitTag(p.username || 'Player');
        nameEl.innerHTML = `<span class="nm-base">${esc(nb)}</span>` + (nt ? `<span class="nm-tag">${esc(nt)}</span>` : ''); nameEl.title = p.username || '';
        if (!UI._friendsLoaded && UI.loadFriends) { UI._friendsLoaded = true; UI.loadFriends(); }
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
    window.updateAccountUI = function () { try { _updateAccountUI && _updateAccountUI(); } catch (e) { console.error(e); } UI.account(); try { if (typeof renderModePick === 'function') renderModePick(); } catch (e) { } if (UI.refreshInventory) UI.refreshInventory(); };   // World Mode unlocks when logged in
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
    const RECOLOR_SEL = '.ui-btn img.gi, .auth-btn img.gi, .btn img.gi, .shop-tab.on img.gi, .shop-tab.active img.gi, .party-btn img.gi, #ig-sbx-btn img.gi';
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
            if (owned) btn = `<button class="ui-btn grey sm" data-act="inventory">${eq ? 'Wearing' : 'Owned'} · Inventory</button>`;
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
        if (b.dataset.act === 'inventory') { UI.openProfile('inventory'); return; }   // what you own is worn from the Inventory
        if (b.dataset.act === 'buy') {
            const cost = +b.dataset.cost;
            if (cost >= 10000 && !b.dataset.sure) {                                     // big purchases ask once
                b.dataset.sure = '1'; b.innerHTML = 'Confirm?'; b.classList.replace('green', 'gold');
                setTimeout(() => { if (b.isConnected) renderShop(); }, 3000); return;
            }
            shopSend('buy_item', id, b.dataset.cat);
            if (b.dataset.cat === 'skins') UI.toast(`${icon('check')} Bought – wear it from your Inventory`, 'good', 2400);
        }
    });
    document.addEventListener('mouseover', e => { const c = e.target.closest('#shop-content .shop-card'); if (c && c.dataset.id !== previewColor) { previewColor = c.dataset.id; setPreview(previewColor); } });
    document.addEventListener('mouseout', e => { const c = e.target.closest('#shop-content .shop-card'); if (c && !c.contains(e.relatedTarget)) { previewColor = null; setPreview(null); } });

    // ---------- tank skins: shop cards, the Inventory, holiday badges ----------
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
        box.innerHTML = `<div class="shop-note">Skins show on your tank's body for everyone to see. Wear the ones you own from your <a href="#" data-act="inventory">Inventory</a>.</div>
            <div class="sk-grid">${list.map(s => {
                let foot;
                if (owned.includes(s.id)) foot = `<button class="ui-btn grey sm" data-act="inventory">${p.selected_skin === s.id ? 'Wearing' : 'Owned'} · Inventory</button>`;
                else { const ok = (p.coins || 0) >= s.cost; foot = `<button class="ui-btn green sm" data-act="buy" data-cat="skins" data-id="${esc(s.id)}" data-cost="${s.cost}" ${ok ? '' : 'disabled title="Not enough coins"'}>${icon('coin')} ${fmt(s.cost)}</button>`; }
                return skinCard(s, foot, owned.includes(s.id) ? 'owned' : '');
            }).join('')}</div>`;
        paintSkins(box);
    }
    // (the Inventory, where owned skins and name colours are worn, is a tab of the profile card – see PROFILE below)
    document.addEventListener('click', e => {
        const sh = e.target.closest('[data-shop]'); if (sh) { e.preventDefault(); openShop(sh.dataset.shop); return; }
        const wl = e.target.closest('#shop-content a[data-act="inventory"]'); if (wl) { e.preventDefault(); UI.openProfile('inventory'); }
    });
    // skin previews: drawn once, and the moving ones keep moving while their window is open
    let skinAnim = 0;
    function paintSkins(root) {
        const draw = () => {
            const cvs = [...document.querySelectorAll('#shop-content canvas.sk-cv, #profile-modal canvas.sk-cv')].filter(cv => cv.offsetParent);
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

    // ---------- active powerups: pinned notices at the top (the same look as kill / auto-fire notices) ----------
    // "FOV Powerup [bar] (30.0s)", bordered in the powerup's colour. They sit in #ui-pins, the first child of #ui-toasts,
    // so they stay above every other notice; kill messages and the rest show up below them.
    const PU_LABEL = { movementSpeed: 'Movement Speed', reload: 'Reload', damage: 'Bullet Damage', fov: 'FOV', bulletSpeed: 'Bullet Speed',
        forceField: 'Force Field', maxHealth: 'Max Health', healthRegen: 'Health Regen' };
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
    function pinBox() {
        const box = $('ui-toasts'); if (!box) return null;
        let pins = $('ui-pins');
        if (!pins) { pins = document.createElement('div'); pins.id = 'ui-pins'; }
        if (box.firstChild !== pins) box.insertBefore(pins, box.firstChild);
        return pins;
    }
    function renderPowerups() {
        const box = pinBox(); if (!box) return;
        const alive = typeof myId !== 'undefined' && myId != null && !(typeof isWorldMode !== 'undefined' && isWorldMode) && inGame();
        const list = alive ? puLeft(performance.now()) : [];
        if (!list.length) { if (box.childElementCount) box.innerHTML = ''; return; }
        const names = typeof POWERUP_NAMES !== 'undefined' ? POWERUP_NAMES : {};
        const seen = new Set();
        for (const [k, ms] of list) {
            seen.add(k);
            let el = box.querySelector(`[data-pu="${k}"]`);
            if (!el) {
                const col = typeof powerupColor === 'function' ? powerupColor(k) : '#fff';
                el = document.createElement('div'); el.className = 'ui-toast pu-pin'; el.dataset.pu = k; el.style.setProperty('--pu', col);
                el.innerHTML = `<b class="pu-name">${esc(PU_LABEL[k] || names[k] || k)} Powerup</b><span class="pu-bar"><i></i></span><span class="pu-time"></span>`;
                box.appendChild(el);
            }
            const t = `(${(Math.max(0, ms) / 1000).toFixed(1)}s)`, te = el.querySelector('.pu-time');
            if (te.textContent !== t) te.textContent = t;
            el.querySelector('.pu-bar i').style.width = Math.max(0, Math.min(100, ms / (puState.total[k] || 30000) * 100)).toFixed(1) + '%';
            el.classList.toggle('ending', ms < 5000);
        }
        for (const el of [...box.children]) if (el.dataset.pu && !seen.has(el.dataset.pu)) { el.classList.add('out'); setTimeout(() => el.remove(), 240); el.removeAttribute('data-pu'); }
        // the one running out soonest on top; nodes are only moved when the order changes (moving one restarts its animation)
        const order = list.map(x => x[0]), live = [...box.children].filter(el => el.dataset.pu);
        if (live.some((el, i) => el.dataset.pu !== order[i])) for (const k of order) box.appendChild(box.querySelector(`[data-pu="${k}"]`));
    }
    setInterval(renderPowerups, 100);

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

    // ---------- PROFILE: the card at the top, then Statistics, Achievements and Inventory ----------
    // The same window shows your own profile and a friend's (UI.openFriendProfile). Yours has an Edit profile button:
    // everyone writes a bio, pronouns and a status; a subscriber also styles the card like a Discord Nitro profile
    // (banner, pattern, theme colours, highlight colour, avatar frame and decoration, profile effect, name font and glow,
    // showcase skin, signature tank) and every friend who opens their profile sees it. Badges sit next to the name. The Inventory is where you wear the skins and
    // name colours you own; you can hide it from friends.
    // themes: [name, banner background, default accent]
    const CARD_THEMES = {
        default: ['Classic', 'linear-gradient(135deg, #4fd0f5 0%, #1a95cc 100%)', '#00b2e1'],
        ocean: ['Ocean', 'linear-gradient(135deg, #1580e8 0%, #12c6f0 55%, #8ff0c8 100%)', '#1293e8'],
        sunset: ['Sunset', 'linear-gradient(135deg, #f8545f 0%, #ff8f5e 50%, #ffc56b 100%)', '#f96b5b'],
        forest: ['Forest', 'linear-gradient(135deg, #17713f 0%, #3fa75b 50%, #a6d96a 100%)', '#2f9d55'],
        grape: ['Grape', 'linear-gradient(135deg, #4b2386 0%, #8e44c4 55%, #d07be0 100%)', '#8e44c4'],
        ember: ['Ember', 'linear-gradient(135deg, #b5171d 0%, #ea4b22 50%, #f9b02a 100%)', '#e5481f'],
        midnight: ['Midnight', 'linear-gradient(135deg, #0f1726 0%, #22385a 60%, #3d5f8f 100%)', '#4a78b8'],
        candy: ['Candy', 'linear-gradient(135deg, #ff8fb1 0%, #ffc3e0 50%, #a98cf0 100%)', '#ee6fa5'],
        gold: ['Gold', 'linear-gradient(135deg, #b8860b 0%, #f4cf4c 45%, #fff1a8 60%, #d9a514 100%)', '#d29c0f'],
        aurora: ['Aurora', 'linear-gradient(135deg, #00b894 0%, #2f86eb 50%, #8a5cd6 100%)', '#3b82e8'],
        steel: ['Steel', 'linear-gradient(135deg, #4b5866 0%, #7f8e9d 55%, #b8c4cf 100%)', '#6c7d8e'],
        mint: ['Mint', 'linear-gradient(135deg, #12b886 0%, #38d9a9 50%, #9ff5df 100%)', '#16b98a'],
        custom: ['Custom', '', '#7b6cf0']                              // two colours of your own (bannerA → bannerB)
    };
    const CARD_PATTERNS = { none: 'None', dots: 'Dots', stripes: 'Stripes', grid: 'Grid', waves: 'Waves', bubbles: 'Bubbles' };
    const CARD_FRAMES = { none: 'Plain', ring: 'Ring', glow: 'Glow', double: 'Double' };
    const CARD_ACCENTS = ['#00b2e1', '#1293e8', '#3fbf5f', '#16b98a', '#ffcf3f', '#f5a623', '#f14e54', '#ee6fa5', '#9b59b6', '#5b6b7b', '#2b2f33', '#ffffff'];
    const CARD_DECOS = { none: 'None', sparkle: 'Sparkle', orbit: 'Orbit', crown: 'Crown', halo: 'Halo', blaze: 'Blaze', rainbow: 'Rainbow', hearts: 'Hearts' };
    const CARD_EFFECTS = { none: 'None', snow: 'Snowfall', stars: 'Starlight', confetti: 'Confetti', bubbles: 'Bubbles', embers: 'Embers', petals: 'Petals' };
    const CARD_FONTS = { default: 'Classic', serif: 'Serif', mono: 'Mono', italic: 'Italic', wide: 'Wide', impact: 'Heavy' };
    // ready-made profile theme colour pairs: [name, primary, accent]
    const THEME_PAIRS = [['Nebula', '#1e1f4b', '#5a3ea8'], ['Deep sea', '#0f2027', '#2c5364'], ['Graphite', '#232526', '#4b4f54'], ['Dusk', '#3a1c71', '#d76d77'],
        ['Peach', '#ffd3a5', '#fd8b85'], ['Lime', '#d4fc79', '#5fbf3f'], ['Rose', '#fbd3e9', '#e07ab0'], ['Cloud', '#eef4ff', '#c9daf5']];
    const BADGE_INFO = { owner: ['Owner', 'role_owner'], developer: ['Developer', 'role_developer'], tester: ['Tester', 'role_tester'], beta: ['Beta Player', 'badge_beta'], subscriber: ['Subscriber', 'badge_sub'] };
    // the badge icons next to a name (a tooltip names each one)
    const badgesHtml = (list, cls) => Array.isArray(list) && list.length ? `<span class="pf-badges${cls ? ' ' + cls : ''}">${list.filter(b => BADGE_INFO[b]).map(b => `<span class="bdg" data-tip="${BADGE_INFO[b][0]}" title="${BADGE_INFO[b][0]}" aria-label="${BADGE_INFO[b][0]}">${icon(BADGE_INFO[b][1])}</span>`).join('')}</span>` : '';
    UI.badgesHtml = badgesHtml;
    // relative brightness of a #rrggbb colour, 0 (black) … 1 (white)
    const hexLum = hex => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return 1; const n = parseInt(m[1], 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
    const bannerBg = c => c && c.theme === 'custom' && c.bannerA ? `linear-gradient(135deg, ${c.bannerA} 0%, ${c.bannerB || c.bannerA} 100%)` : (CARD_THEMES[c && c.theme] || CARD_THEMES.default)[1];
    // avatar decorations: drawn around the picture (CSS does the moving)
    function decoHtml(k) {
        if (k === 'sparkle') return '<i class="dk spk s1">✦</i><i class="dk spk s2">✦</i><i class="dk spk s3">✧</i><i class="dk spk s4">✦</i>';
        if (k === 'orbit') return '<i class="dk orbit"><b></b><b></b></i>';
        if (k === 'crown') return '<i class="dk crown"><svg viewBox="0 0 24 18"><path d="M2 6l5 4 5-8 5 8 5-4-2 11H4z" fill="#ffcf3d" stroke="#b8860b" stroke-width="1.4" stroke-linejoin="round"/><circle cx="12" cy="12" r="1.8" fill="#e74c3c"/><circle cx="6.5" cy="13" r="1.2" fill="#3ba3ff"/><circle cx="17.5" cy="13" r="1.2" fill="#3ba3ff"/></svg></i>';
        if (k === 'halo') return '<i class="dk halo"></i>';
        if (k === 'blaze' || k === 'rainbow') return `<i class="dk ring ${k}"></i>`;
        if (k === 'hearts') return '<i class="dk hrt h1">❤</i><i class="dk hrt h2">❤</i><i class="dk hrt h3">❤</i>';
        return '';
    }
    // profile effects: particles over the whole card
    const FX_COLORS = { confetti: ['#ff5e7e', '#ffd23d', '#3fbf5f', '#3ba3ff', '#b57bff', '#ff9f43'], petals: ['#ffb7d0', '#ff8fb8', '#ffd1e1'], embers: ['#ffb347', '#ff7a1f', '#ffd27a'] };
    function fxHtml(k) {
        const n = { snow: 26, stars: 18, confetti: 26, bubbles: 14, embers: 18, petals: 14 }[k] || 0, cols = FX_COLORS[k];
        let h = '';
        for (let i = 0; i < n; i++) {
            const x = (i * 37 + Math.random() * 30) % 100, dur = (k === 'stars' ? 1.6 : k === 'bubbles' ? 5 : 4) + Math.random() * 3, dl = -Math.random() * dur;
            const sz = k === 'snow' ? 2 + Math.random() * 4 : k === 'stars' ? 7 + Math.random() * 8 : k === 'bubbles' ? 6 + Math.random() * 12 : k === 'embers' ? 2 + Math.random() * 3 : 5 + Math.random() * 5;
            const y = k === 'stars' ? Math.random() * 100 : 0;
            h += `<i style="--x:${x.toFixed(1)}%;--y:${y.toFixed(1)}%;--d:${dur.toFixed(2)}s;--dl:${dl.toFixed(2)}s;--s:${sz.toFixed(1)}px;--r:${Math.floor(Math.random() * 360)}deg${cols ? `;--c:${cols[i % cols.length]}` : ''}">${k === 'stars' ? '✦' : ''}</i>`;
        }
        return `<div class="pf-fx fx-${k}" aria-hidden="true">${h}</div>`;
    }
    // "Wild Destroyer#8070" → ["Wild Destroyer", "#8070"]
    const splitTag = n => { const m = String(n || '').match(/^(.*?)(#\d{4})$/); return m ? [m[1], m[2]] : [String(n || ''), '']; };
    UI.splitTag = splitTag;
    // a name in its colour, with the #tag after it in grey
    UI.nameTagHtml = (name, color, cls) => { const [b, t] = splitTag(name); return UI.nameHtml(b || 'Player', color || '#ffffff', (cls || '') + (String(color || '#fff').startsWith('#') ? '' : ' nm-fancy')) + (t ? `<span class="nm-tag">${esc(t)}</span>` : ''); };
    const authToken = () => (typeof sessionToken !== 'undefined' && sessionToken) || LS.get('sessionToken', '');
    // a JSON call to the hub with the login token; throws the server's own error message
    async function api(path, body) {
        const r = await fetch(path, { method: body ? 'POST' : 'GET', cache: 'no-store',
            headers: Object.assign({ Authorization: 'Bearer ' + authToken() }, body ? { 'content-type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
        let j = null; try { j = await r.json(); } catch (e) { }
        if (!r.ok) throw new Error((j && j.error) || `Something went wrong (${r.status})`);
        return j;
    }
    UI.api = api;
    const teamInfo = t => ({ 1: ['Blue', COLORS.team1], 2: ['Red', COLORS.team2], 3: ['Purple', COLORS.team3 || '#be7ff5'], 4: ['Green', COLORS.team4 || '#00e16e'] })[t] || null;
    const tankIcon = (t, col) => (typeof getCachedTankIcon === 'function' && t ? `<img class="tk-ic" src="${getCachedTankIcon(t, col || (typeof COLORS !== 'undefined' && COLORS.team1) || '#00b2e1')}" alt="">` : '');
    const ago = t => { const d = Date.now() - t; return d < 864e5 ? 'today' : d < 2 * 864e5 ? 'yesterday' : new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' }); };

    let pfTab = 'stats', pfData = null, pfWho = null, pfSeq = 0, invTab = 'skins', cardDraft = null;
    const pfSelf = () => !pfWho;
    function setProfileTab(tab) {
        const allowed = pfSelf() ? ['stats', 'ach', 'inventory', 'card'] : ['stats', 'inventory'];
        pfTab = allowed.includes(tab) ? tab : 'stats';
        document.querySelectorAll('#profile-modal .pf-tab').forEach(b => {
            const on = b.dataset.tab === pfTab; b.classList.toggle('active', on); b.setAttribute('aria-selected', on);
            b.hidden = !allowed.includes(b.dataset.tab);
        });
        document.querySelectorAll('#profile-modal .pf-pane').forEach(p => { p.hidden = p.dataset.pane !== pfTab; });
        $('profile-modal').classList.toggle('pf-editing', pfTab === 'card');
        renderPane();
    }
    function renderPane() {
        if (pfTab === 'ach') return showAchievementsTab();
        if (pfTab === 'inventory') return renderInventory();
        if (pfTab === 'card') return renderCardEditor();
        renderStats();
    }
    document.addEventListener('click', e => { const b = e.target.closest('#profile-modal .pf-tab'); if (b) setProfileTab(b.dataset.tab); });
    async function openProfileFor(who, tab) {
        if (!authToken()) { UI.toast(`${icon('lock')} Log in to see profiles`, 'bad'); return; }
        pfWho = who || null; pfData = null; cardDraft = null; applyProfileTheme(null);
        $('pf-title').textContent = pfWho ? 'Friend\'s profile' : 'Your profile';
        $('pf-hero').innerHTML = '<div class="pf-hero pf-skel"><div class="pf-banner"></div><div class="pf-idrow"><div class="acc-avatar pf-av"></div><div class="pf-idtxt"><i class="sk-line"></i><i class="sk-line short"></i></div></div></div>';
        openModal('profile-modal'); setProfileTab(tab || 'stats');
        const my = ++pfSeq;
        let d;
        try { d = await api(pfWho ? '/api/profile/' + encodeURIComponent(pfWho) : '/api/me/stats'); }
        catch (e) {
            if (my !== pfSeq) return;
            $('pf-hero').innerHTML = ''; $('profile-content').innerHTML = `<div class="empty-note">${esc(e.message || 'Couldn\'t load this profile.')}</div>`;
            if (pfTab !== 'stats') setProfileTab('stats');
            return;
        }
        if (my !== pfSeq || !isOpen('profile-modal')) return;
        pfData = d; renderHero(); renderPane();
    }
    UI.openProfile = tab => openProfileFor(null, tab);
    UI.openFriendProfile = (id, tab) => openProfileFor(id, tab);
    UI.refreshInventory = () => { if (isOpen('profile-modal') && pfSelf() && pfData) { if (pfTab === 'inventory') renderInventory(); syncSelfHero(); cardOwnershipChanged(); } if (isOpen('shop-modal')) renderShop(); };
    // your own name colour / coins change while the window is open (shop, equip): keep the card in step
    function syncSelfHero() {
        const p = prof(); if (!p || !pfData || !pfSelf()) return;
        const nc = p.selected_color || '#ffffff';
        if (nc !== pfData.nameColor || (p.coins || 0) !== pfData.coins) { pfData.nameColor = nc; pfData.coins = p.coins || 0; renderHero(); }
    }

    // ---- the card (hero) ----
    function presenceText(p) {
        if (!p) return { cls: 'off', line: 'Offline' };
        const rg = p.rgName && typeof REGIONS !== 'undefined' && REGIONS.length > 1 ? ` · ${p.rgName}` : '';
        const mode = p.mode === 'SANDBOX' ? 'a private Sandbox' : (MODE_LABELS[p.mode] || p.mode || '');
        const srv = p.srv && p.mode !== 'SANDBOX' && serverCount(p) > 1 ? ` · Server ${String(p.srv).replace(/^S/, '')}` : '';
        if (p.st === 'playing') return { cls: 'play', line: `Playing ${mode}${rg}${srv}` };
        if (p.st === 'spectating') return { cls: 'play', line: `Watching ${mode}${rg}${srv}` };
        if (p.st === 'world') return { cls: 'play', line: `In World Mode${rg}` };
        return { cls: 'on', line: 'Online · in the menu' };
    }
    function serverCount(p) { try { const r = (REGIONS || []).find(x => x.id === p.rg) || gameRegion; return ((r && r.servers && r.servers[p.mode]) || (typeof serverData !== 'undefined' && serverData[p.mode]) || []).length; } catch (e) { return 1; } }
    function heroHtml(d, card, preview) {
        const c = card || d.card || {}, th = CARD_THEMES[c.theme] || CARD_THEMES.default, accent = c.accent || th[2];
        const self = d.self, pres = !self && d.presence !== undefined ? presenceText(d.presence) : null;
        const meta = [d.since ? `${icon('clock')} Playing since ${esc(new Date(d.since).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }))}` : `${icon('clock')} New player`,
            `${icon('friends')} ${fmt(d.friends || 0)} friend${d.friends === 1 ? '' : 's'}`];
        if (self && d.coins != null) meta.push(`${icon('coin')} ${fmt(d.coins)}`);
        let acts = '';
        if (preview) acts = '';
        else if (self) acts = `<button type="button" class="ui-btn ${d.subscriber ? 'gold' : 'grey'} sm" data-pf="customise">${icon('palette')} Edit profile</button>`;
        else acts = friendActions({ id: d.id, presence: d.presence }, true);
        // the card's own theme colours (top to bottom); light or dark text to match
        const tA = c.themeA || '', tB = c.themeB || c.themeA || '', tinted = !!(tA || c.themeB);
        const dark = tinted && (hexLum(tA || tB) + hexLum(tB || tA)) / 2 < 0.42;
        const cls = ['pf-hero', `pat-${c.pattern || 'none'}`, `frame-${c.frame || 'none'}`, c.theme && c.theme !== 'default' ? 'themed' : '', tinted ? 'tinted' : '', dark ? 'dark' : ''].filter(Boolean).join(' ');
        const style = `--banner:${bannerBg(c)};--accent:${accent}${tinted ? `;--tA:${tA || tB};--tB:${tB || tA}` : ''}`;
        const [base, tag] = splitTag(d.username || 'Player');
        const nameCls = 'pf-name' + (c.font && c.font !== 'default' ? ' nf-' + c.font : '') + (c.glow ? ' nglow' : '') + (String(d.nameColor || '#fff').startsWith('#') ? '' : ' nm-fancy');
        return `<div class="${esc(cls)}" style="${style}">
            <div class="pf-banner">
                ${pres ? `<span class="pf-pres st-${pres.cls}"><i class="fr-dot ${pres.cls}"></i>${esc(pres.line)}</span>` : ''}
                ${c.showcase ? `<div class="pf-show" title="Showcase skin">${skinCanvas(c.showcase, 150)}</div>` : ''}
            </div>
            <div class="pf-idrow">
                <div class="pf-avw deco-${esc(c.deco || 'none')}"><div class="acc-avatar pf-av"><img alt="" referrerpolicy="no-referrer"><span class="pf-fb"></span></div>${c.deco && c.deco !== 'none' ? decoHtml(c.deco) : ''}</div>
                <div class="pf-idtxt">
                    <div class="pf-nameline">${UI.nameHtml(base || 'Player', d.nameColor || '#ffffff', nameCls)}${tag ? `<span class="nm-tag">${esc(tag)}</span>` : ''}${c.pronouns ? `<span class="pf-pron">${esc(c.pronouns)}</span>` : ''}${badgesHtml(d.badges)}</div>
                    ${c.status ? `<div class="pf-status">${icon('chat')}<span>${esc(c.status)}</span></div>` : ''}
                    <div class="pf-meta">${meta.map(m => `<span>${m}</span>`).join('')}${c.favTank ? `<span class="pf-fav" title="Signature tank">${tankIcon(c.favTank)}${esc(c.favTank)}</span>` : ''}</div>
                    ${c.bio ? `<div class="pf-bio">${esc(c.bio)}</div>` : ''}
                </div>
                ${acts ? `<div class="pf-acts">${acts}</div>` : ''}
            </div>
            ${c.effect && c.effect !== 'none' ? fxHtml(c.effect) : ''}</div>`;
    }
    function fillHero(root, d) {
        const av = root.querySelector('.pf-av'); if (av) setAvatar(av, av.querySelector('img'), av.querySelector('.pf-fb'), d.pfp, splitTag(d.username)[0]);
        paintSkins(root);
    }
    function renderHero() { const box = $('pf-hero'); if (!box || !pfData) return; box.innerHTML = heroHtml(pfData, null, false); fillHero(box, pfData); if (pfTab !== 'card') applyProfileTheme(pfData.card); }
    document.addEventListener('click', e => {
        const b = e.target.closest('#profile-modal [data-pf]'); if (!b) return;
        if (b.dataset.pf === 'customise') setProfileTab('card');
    });

    // ---- Statistics ----
    function renderStats() {
        const box = $('profile-content'); if (!box) return;
        const s = pfData; if (!s) { box.innerHTML = '<div class="empty-note">Loading…</div>'; return; }
        const kd = s.deaths ? (s.kills / s.deaths) : s.kills;
        const big = (ic, label, val, cls) => `<div class="pf-big${cls ? ' ' + cls : ''}">${icon(ic)}<div><b title="${esc(val)}">${val}</b><small>${label}</small></div></div>`;
        const kv = (l, v) => `<div class="pf-kv"><span>${l}</span><b title="${esc(v)}">${v}</b></div>`;
        const tanks = Object.entries(s.tanks || {}).sort((a, b) => b[1].g - a[1].g).slice(0, 6), tMax = tanks.length ? tanks[0][1].g : 1;
        const modes = Object.entries(s.modes || {}).sort((a, b) => b[1].g - a[1].g), mMax = modes.length ? modes[0][1].g : 1;
        const barRow = (ic, label, v, max, sub) => `<div class="pf-barrow">${ic}<div class="pf-bm"><div class="pf-bn"><span>${esc(label)}</span><small>${sub}</small></div><span class="pf-bar"><i style="width:${Math.max(4, v.g / max * 100).toFixed(1)}%"></i></span></div><b title="Best score">${fmt(v.b)}</b></div>`;
        box.innerHTML = `
            <div class="pf-bigs">${big('score', 'Best score', fmt(s.bestScore), 'gold')}${big('tank', 'Kills', fmt(s.kills))}${big('gamepad', 'Games played', fmt(s.games))}${big('shield', 'K/D ratio', kd.toFixed(2))}</div>
            <div class="pf-kvs">
                ${kv('Deaths', fmt(s.deaths))}${kv('Shapes destroyed', fmt(s.shapes))}${kv('Playtime', dur(s.playMs / 1000))}${kv('Longest life', dur(s.longestMs / 1000))}
                ${kv('Most kills in a run', fmt(s.bestKills))}${kv('Total score', fmt(s.totalScore))}${kv('Coins earned', fmt(s.coinsEarned))}${kv('Achievements', `${s.achievements} / ${s.achievementsTotal}`)}
                ${kv('Best tank', esc(s.bestTank || '—'))}${kv('Highest level', s.bestLevel ? fmt(s.bestLevel) : '—')}
            </div>
            <div class="pf-cols">
                <div><div class="set-sub">Most played tanks</div>
                    ${tanks.length ? `<div class="pf-bars">${tanks.map(([t, v]) => barRow(tankIcon(t) || '<span class="tk-ic"></span>', t, v, tMax, `${fmt(v.g)} games`)).join('')}</div>` : `<div class="pf-empty">${s.self ? 'Play a few games to see your favourite tanks here.' : 'No games recorded yet.'}</div>`}</div>
                <div><div class="set-sub">Modes</div>
                    ${modes.length ? `<div class="pf-bars">${modes.map(([m, v]) => barRow(`<span class="tk-ic md">${icon(MODE_ICONS[m] || 'mode_ffa')}</span>`, MODE_LABELS[m] || m, v, mMax, `${fmt(v.g)} games · ${fmt(v.k || 0)} kills`)).join('')}</div>` : '<div class="pf-empty">No games recorded yet.</div>'}</div>
            </div>
            <div class="pf-foot">Statistics count games played while logged in · best scores on the right</div>`;
    }

    // ---- Inventory: skins and name colours you own (wear them here) ----
    function invData() {
        if (pfSelf()) {
            const p = prof();
            if (p) {
                let un = []; try { un = Array.isArray(p.unlocked_colors) ? p.unlocked_colors : JSON.parse(p.unlocked_colors || '[]'); } catch (e) { }
                const sub = isSub(p), owned = ownedSkinIds(p);
                return { skins: owned, colors: ['#ffffff', ...catalogue().filter(c => c.sub ? sub : un.includes(c.id)).map(c => c.id)],
                    skin: p.selected_skin && owned.includes(p.selected_skin) ? p.selected_skin : '', color: p.selected_color || '#ffffff', cardItems: cardOwned() };
            }
        }
        return pfData && pfData.inventory;
    }
    function renderInventory() {
        const box = $('pf-inventory'); if (!box) return;
        if (!pfData) { box.innerHTML = '<div class="empty-note">Loading…</div>'; return; }
        const self = pfSelf(), first = splitTag(pfData.username)[0] || 'This player';
        if (!self && pfData.inventoryHidden) { box.innerHTML = `<div class="pf-locked">${icon('lock')}<b>Inventory hidden</b><small>${esc(first)} keeps their inventory private.</small></div>`; return; }
        const inv = invData(); if (!inv) { box.innerHTML = '<div class="empty-note">Nothing to show.</div>'; return; }
        const skins = skinList().filter(s => inv.skins.includes(s.id)).sort((a, b) => RARITY_ORDER.indexOf(a.rarity) - RARITY_ORDER.indexOf(b.rarity) || a.name.localeCompare(b.name));
        const cat = catalogue(), cols = inv.colors.map(id => id === '#ffffff' ? { id, name: 'White' } : (cat.find(c => c.id === id) || { id, name: id }));
        const hide = !!(pfData.settings && pfData.settings.hideInv);
        const head = `<div class="inv-head">
            <div class="inv-seg" role="tablist">
                <button type="button" data-inv="skins" class="${invTab === 'skins' ? 'on' : ''}">${icon('tank')} Tank skins <em>${skins.length}</em></button>
                <button type="button" data-inv="colors" class="${invTab === 'colors' ? 'on' : ''}">${icon('palette')} Name colours <em>${cols.length}</em></button>
                <button type="button" data-inv="items" class="${invTab === 'items' ? 'on' : ''}">${icon('user')} Frames &amp; decorations <em>${(inv.cardItems || []).length}</em></button>
            </div>
            ${self ? `<label class="ui-switch" title="Friends who open your profile won't see your skins and name colours"><input type="checkbox" id="inv-hide"${hide ? ' checked' : ''}><i></i><span>Hide from friends</span></label>` : ''}
        </div>`;
        let body;
        if (invTab === 'skins') {
            const wearBtn = id => id === inv.skin ? '<button class="ui-btn grey sm" disabled>Wearing</button>' : `<button class="ui-btn sm" data-wear-skin="${esc(id)}">Wear</button>`;
            const foot = id => self ? wearBtn(id) : (id === inv.skin ? '<span class="sk-wearing">Wearing</span>' : '');
            const none = self ? `<div class="sk-card r-none${inv.skin ? '' : ' on'}"><div class="sk-art">${skinCanvas('', 168)}</div><div class="sk-band"><b>No skin</b><small>Plain</small></div><div class="sk-foot">${wearBtn('')}</div></div>` : '';
            body = (skins.length || self) ? `<div class="sk-grid inv-grid">${none}${skins.map(s => skinCard(s, foot(s.id), s.id === inv.skin ? 'on' : '')).join('')}</div>` : '';
            if (!skins.length) body += self ? `<div class="pf-empty">You don't own any skins yet. <a href="#" data-shop="skins">Browse the shop</a></div>` : `<div class="pf-empty">${esc(first)} doesn't own any skins yet.</div>`;
        } else if (invTab === 'items') {
            const items = inv.cardItems || [], cur = (pfData.card || {});
            const card = id => {
                const [kind, v] = id.split(':'), name = (kind === 'deco' ? CARD_DECOS : CARD_FRAMES)[v] || v, wearing = cur[kind] === v;
                const art = kind === 'deco' ? `<span class="iv-av"><i class="iv-pic"></i>${decoHtml(v)}</span>` : `<span class="iv-av frame-${v}"><i class="iv-pic"></i></span>`;
                return `<div class="iv-item${wearing ? ' on' : ''}">${art}<b>${esc(name)}</b><small>${kind === 'deco' ? 'Decoration' : 'Frame'}</small>${self
                    ? (wearing ? '<button class="ui-btn grey sm" disabled>Wearing</button>' : `<button class="ui-btn sm" data-wear-item="${esc(id)}">Wear</button>`)
                    : (wearing ? '<span class="iv-wearing">Wearing</span>' : '')}</div>`;
            };
            body = items.length ? `<div class="iv-grid">${items.map(card).join('')}</div>`
                : `<div class="pf-empty">${self ? 'You don\'t own any frames or decorations yet – buy them in <a href="#" data-pf="customise">Edit profile</a>.' : `${esc(first)} doesn't own any frames or decorations yet.`}</div>`;
        } else {
            const colCard = c => {
                const a = window.nameStyleAttr ? nameStyleAttr(c.id) : { cls: '', style: `color:${c.id}` }, on = inv.color === c.id;
                return `<button type="button" class="wr-col${on ? ' on' : ''}"${self ? ` data-wear-color="${esc(c.id)}"` : ' disabled'} ${on ? 'aria-pressed="true"' : ''}><span class="sc-name ${a.cls ? 'nm-fancy ' + a.cls : ''}" style="${a.style}">${esc(c.name || c.id)}</span><small>${on ? 'Wearing' : self ? 'Wear' : '&nbsp;'}</small></button>`;
            };
            body = `<div class="wr-cols">${cols.map(colCard).join('')}</div>`;
        }
        box.innerHTML = head + body + (self && invTab !== 'items' ? `<div class="wr-more"><button type="button" class="ui-btn green sm" data-shop="${invTab === 'colors' ? 'colors' : 'skins'}">${icon('shop')} Get more in the shop</button></div>` : '');
        box.querySelectorAll('.iv-item').forEach(el => el.style.setProperty('--accent', ((pfData.card || {}).accent) || '#00b2e1'));
        paintSkins(box);
    }
    document.addEventListener('click', async e => {
        const wi = e.target.closest('#pf-inventory [data-wear-item]');
        if (wi && pfData) {
            const [kind, v] = wi.dataset.wearItem.split(':'); wi.disabled = true;
            try {
                const r = await api('/api/me/card', Object.assign({}, CARD_BLANK, pfData.savedCard || pfData.card || {}, { [kind]: v }));
                pfData.savedCard = r.card; pfData.card = pfData.subscriber ? r.card : { bio: r.card.bio, pronouns: r.card.pronouns, status: r.card.status, frame: r.card.frame, deco: r.card.deco };
                renderHero(); renderInventory();
            } catch (err) { wi.disabled = false; UI.toast(esc(err.message), 'bad'); }
        }
    });
    document.addEventListener('click', e => {
        const t = e.target.closest('#pf-inventory [data-inv]'); if (t) { invTab = t.dataset.inv; renderInventory(); return; }
        const w = e.target.closest('#pf-inventory [data-wear-skin]'), c = e.target.closest('#pf-inventory [data-wear-color]');
        if (w) { const id = w.dataset.wearSkin; if (id === ((prof() || {}).selected_skin || '')) return; shopSend('equip_item', id, 'skins'); return; }
        if (c) { if (c.dataset.wearColor === ((prof() || {}).selected_color || '#ffffff')) return; shopSend('equip_item', c.dataset.wearColor, 'colors'); }
    });
    document.addEventListener('change', async e => {
        if (e.target.id !== 'inv-hide') return;
        const on = e.target.checked;
        try { const r = await api('/api/me/settings', { hideInv: on }); if (pfData) pfData.settings = r.settings; if (FR.data) FR.data.me.settings = r.settings;
            UI.toast(on ? `${icon('lock')} Your inventory is hidden from friends` : `${icon('check')} Friends can see your inventory`, 'good', 1800); }
        catch (err) { e.target.checked = !on; UI.toast(esc(err.message), 'bad'); }
    });

    // ---- avatar frames and decorations: bought with coins (server: CARD_ITEMS); "Plain" / "None" are free ----
    const cardOwned = () => {
        const p = pfSelf() && prof(); let a = p ? p.card_items : null;
        if (typeof a === 'string') { try { a = JSON.parse(a); } catch (e) { a = null; } }
        return Array.isArray(a) ? a : ((pfData && pfData.cardItems) || []);
    };
    const cardItem = id => ((pfData && pfData.cardShop) || []).find(x => x.id === id) || null;
    const ownsItem = (kind, v) => !v || v === 'none' || cardOwned().includes(kind + ':' + v);
    const myCoins = () => { const p = prof(); return p ? (p.coins || 0) : (pfData && pfData.coins) || 0; };
    const shortCoins = n => n >= 1000 ? (n % 1000 ? (n / 1000).toFixed(1) : n / 1000) + 'k' : String(n);
    function priceTag(kind, v) {
        if (v === 'none' || ownsItem(kind, v)) return '';
        const it = cardItem(kind + ':' + v); return it ? `<em class="cd-price">${icon('coin')}${shortCoins(it.cost)}</em>` : '';
    }
    // under the chips: "Buy" for whatever you're trying on but don't own yet
    function buyBarHtml() {
        if (!cardDraft) return '';
        const rows = [['deco', 'decoration'], ['frame', 'frame']].filter(([k]) => !ownsItem(k, cardDraft[k])).map(([k, word]) => {
            const it = cardItem(k + ':' + cardDraft[k]); if (!it) return '';
            const short = it.cost - myCoins();
            return `<div class="cd-buyrow"><span>Trying on <b>${esc(it.name.replace(/ frame$/, ''))}</b> ${word} · ${icon('coin')} ${fmt(it.cost)}</span>${short > 0
                ? `<button type="button" class="ui-btn grey sm" disabled>Need ${fmt(short)} more</button>` : `<button type="button" class="ui-btn green sm" data-buy="${esc(it.id)}">${icon('coin')} Buy</button>`}</div>`;
        }).join('');
        return rows;
    }
    let pendingBuy = null;
    document.addEventListener('click', e => {
        const b = e.target.closest('#pf-card [data-buy]'); if (!b) return;
        pendingBuy = b.dataset.buy; b.disabled = true; b.textContent = 'Buying…';
        shopSend('buy_item', pendingBuy, 'card_items');
        setTimeout(() => { if (pendingBuy === b.dataset.buy && b.isConnected) { b.disabled = false; b.innerHTML = `${icon('coin')} Buy`; } }, 4000);
    });
    // a purchase came back (profile_update): refresh prices and say so
    function cardOwnershipChanged() {
        if (pendingBuy && cardOwned().includes(pendingBuy)) {
            const it = cardItem(pendingBuy); pendingBuy = null;
            UI.toast(`${icon('check')} Bought <b>${esc(it ? it.name : 'it')}</b> – save your profile to wear it`, 'good', 2600);
        }
        if (pfTab === 'card' && cardDraft) { const m = $('profile-modal'), top = m.scrollTop; renderCardEditor(); m.scrollTop = top; }
        if (pfData && pfSelf()) pfData.cardItems = cardOwned();
    }

    // The profile's theme reaches the whole window, not just the card: the subscriber's two theme colours fill it top to
    // bottom (with light or dark text to match) and the highlight colour tints the tabs, tiles, bars and switches.
    function applyProfileTheme(c) {
        const m = $('profile-modal'); if (!m) return;
        const styled = !!(c && 'theme' in c);                         // only a subscriber's card carries these
        const th = styled ? (CARD_THEMES[c.theme] || CARD_THEMES.default) : null;
        const accent = styled ? (c.accent || th[2]) : '';
        const tA = styled ? (c.themeA || c.themeB || '') : '', tB = styled ? (c.themeB || c.themeA || '') : '';
        const tinted = !!(tA || tB), dark = tinted && (hexLum(tA) + hexLum(tB)) / 2 < 0.42;
        m.classList.toggle('pf-accented', !!accent); m.classList.toggle('pf-themed', tinted); m.classList.toggle('pf-dark', dark);
        if (accent) m.style.setProperty('--pa', accent); else m.style.removeProperty('--pa');
        if (tinted) { m.style.setProperty('--ptA', tA); m.style.setProperty('--ptB', tB); } else { m.style.removeProperty('--ptA'); m.style.removeProperty('--ptB'); }
    }

    // ---- the editor: "About you" for everyone, the rest for subscribers (a live preview stays at the top) ----
    const CARD_BLANK = { bio: '', pronouns: '', status: '', theme: 'default', bannerA: '', bannerB: '', pattern: 'none', frame: 'none', accent: '',
        themeA: '', themeB: '', deco: 'none', effect: 'none', font: 'default', glow: false, showcase: '', favTank: '' };
    function renderCardEditor() {
        const box = $('pf-card'); if (!box) return;
        if (!pfData) { box.innerHTML = '<div class="empty-note">Loading…</div>'; return; }
        const sub = !!pfData.subscriber;
        if (!cardDraft) cardDraft = Object.assign({}, CARD_BLANK, pfData.savedCard || pfData.card || {});
        const d = cardDraft, th = CARD_THEMES[d.theme] || CARD_THEMES.default;
        const inv = invData() || { skins: [] };
        const skins = skinList().filter(s => inv.skins.includes(s.id));
        const tanks = typeof TANK_SPECS !== 'undefined' ? Object.keys(TANK_SPECS).sort((a, b) => ((typeof TANK_LEVEL !== 'undefined' && TANK_LEVEL[a]) || 0) - ((typeof TANK_LEVEL !== 'undefined' && TANK_LEVEL[b]) || 0) || a.localeCompare(b)) : [];
        const on = (k, v) => String(d[k] || '') === String(v) ? ' on' : '';
        const chip = (k, v, label) => `<button type="button" class="cd-chip${on(k, v)}" data-cd="${k}" data-v="${esc(v)}">${label}</button>`;
        const lock = sub ? '' : '<span class="cd-subtag">★ Subscriber</span>';
        const sec = (title, ico, body, free) => `<section class="cd-sec${!free && !sub ? ' locked' : ''}"><h4>${icon(ico)} ${title}${free ? '' : lock}</h4>${body}</section>`;
        const colorPick = (k, label) => `<label class="cd-cpick" title="${label}"><input type="color" data-cdc="${k}" value="${d[k] || '#888888'}"><i style="background:${d[k] || 'transparent'}"></i><span>${label}</span></label>`;
        box.innerHTML = `<button type="button" class="cd-back" data-cd-act="cancel">${icon('arrow_left')} Back to profile</button>
            <div class="cd-preview" id="cd-preview">${heroHtml(pfData, d, true)}</div>
            ${sub ? '' : `<div class="cd-upsell">${icon('badge_sub')}<div><b>Make your profile your own</b><small>Banners, theme colours, profile effects and name fonts come with the Ditanks subscription. Your bio, pronouns and status are free, and anyone can buy avatar frames and decorations with coins.</small></div></div>`}
            ${sec('About you', 'chat', `<div class="cd-form">
                <div class="cd-field cd-wide"><label for="cd-bio">Bio <small id="cd-bio-n">${(d.bio || '').length}/90</small></label><input type="text" id="cd-bio" class="ui-input" maxlength="90" placeholder="A line about you, e.g. 'Overlord main · 2 Teams enjoyer'" value="${esc(d.bio || '')}"></div>
                <div class="cd-field"><label for="cd-pron">Pronouns <small id="cd-pron-n">${(d.pronouns || '').length}/24</small></label><input type="text" id="cd-pron" class="ui-input" maxlength="24" placeholder="e.g. they/them" value="${esc(d.pronouns || '')}"></div>
                <div class="cd-field"><label for="cd-status">Status <small id="cd-status-n">${(d.status || '').length}/60</small></label><input type="text" id="cd-status" class="ui-input" maxlength="60" placeholder="Shown to friends, e.g. 'grinding for Overlord'" value="${esc(d.status || '')}"></div>
            </div>`, true)}
            ${sec('Banner', 'palette', `<div class="cd-themes">${Object.entries(CARD_THEMES).map(([k, t]) => `<button type="button" class="cd-theme${on('theme', k)}" data-cd="theme" data-v="${k}" style="--bg:${k === 'custom' ? bannerBg(d) : t[1]}"><i></i><span>${t[0]}</span></button>`).join('')}</div>
                <div class="cd-row cd-custom"${d.theme === 'custom' ? '' : ' hidden'}>${colorPick('bannerA', 'Left colour')}${colorPick('bannerB', 'Right colour')}</div>
                <div class="cd-field"><label>Pattern</label><div class="cd-chips">${Object.entries(CARD_PATTERNS).map(([k, n]) => chip('pattern', k, `<i class="cd-pat pat-${k}" style="--banner:${bannerBg(d)}"></i>${n}`)).join('')}</div></div>`)}
            ${sec('Profile theme', 'graphics', `<p class="cd-help">Two colours that fill your whole profile – the card, the statistics, everything – top to bottom, like a Nitro profile theme.</p>
                <div class="cd-row">${colorPick('themeA', 'Primary')}${colorPick('themeB', 'Accent')}
                    <span class="cd-pairs">${THEME_PAIRS.map(([n, a, b]) => `<button type="button" class="cd-pair${d.themeA === a && d.themeB === b ? ' on' : ''}" data-pair="${a},${b}" title="${n}" style="--a:${a};--b:${b}"></button>`).join('')}
                    <button type="button" class="cd-chip${!d.themeA && !d.themeB ? ' on' : ''}" data-pair="," title="Plain white card">None</button></span></div>
                <div class="cd-field"><label>Highlight colour <small>bars, tabs, tiles, frame, decoration and name glow</small></label><div class="cd-accents">
                    <button type="button" class="cd-acc auto${!d.accent ? ' on' : ''}" data-cd="accent" data-v="" title="Match the banner" style="--c:${th[2]}">Auto</button>
                    ${CARD_ACCENTS.map(c => `<button type="button" class="cd-acc${d.accent === c ? ' on' : ''}" data-cd="accent" data-v="${c}" style="--c:${c}" aria-label="${c}"></button>`).join('')}
                    <label class="cd-acc pick${d.accent && !CARD_ACCENTS.includes(d.accent) ? ' on' : ''}" title="Any colour" style="--c:${d.accent || '#888888'}"><input type="color" id="cd-color" value="${d.accent || th[2]}">＋</label>
                </div></div>`)}
            ${sec('Avatar', 'user', `<p class="cd-help">Frames and decorations are bought with coins, one at a time – pick one to try it on.</p>
                <div class="cd-field"><label>Decoration</label><div class="cd-chips">${Object.entries(CARD_DECOS).map(([k, n]) => chip('deco', k, `<i class="cd-deco">${k === 'none' ? '' : decoHtml(k)}</i>${n}${priceTag('deco', k)}`)).join('')}</div></div>
                <div class="cd-field"><label>Frame</label><div class="cd-chips">${Object.entries(CARD_FRAMES).map(([k, n]) => chip('frame', k, `<i class="cd-frame frame-${k}"></i>${n}${priceTag('frame', k)}`)).join('')}</div></div>
                <div class="cd-buy" id="cd-buy">${buyBarHtml()}</div>`, true)}
            ${sec('Name', 'level', `<div class="cd-field"><label>Font</label><div class="cd-chips">${Object.entries(CARD_FONTS).map(([k, n]) => chip('font', k, `<span class="cd-font nf-${k}">Aa</span>${n}`)).join('')}</div></div>
                <label class="ui-switch cd-glow"><input type="checkbox" id="cd-glow"${d.glow ? ' checked' : ''}><i></i><span>Glow in the highlight colour</span></label>`)}
            ${sec('Profile effect', 'party', `<p class="cd-help">An animation that plays over your card when someone opens it.</p><div class="cd-chips">${Object.entries(CARD_EFFECTS).map(([k, n]) => chip('effect', k, n)).join('')}</div>`)}
            ${sec('Showcase', 'trophy', `<div class="cd-form">
                <div class="cd-field"><label for="cd-show">Showcase skin</label><select id="cd-show" class="ui-select"><option value="">None</option>${skins.map(s => `<option value="${esc(s.id)}"${d.showcase === s.id ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>${skins.length ? '' : '<small class="cd-hint">Skins you own can be shown on your card.</small>'}</div>
                <div class="cd-field"><label for="cd-fav">Signature tank</label><select id="cd-fav" class="ui-select"><option value="">None</option>${tanks.map(t => `<option${d.favTank === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
            </div>`)}
            <div class="cd-actions"><button type="button" class="ui-btn grey" data-cd-act="reset">Reset to default</button><span></span><button type="button" class="ui-btn grey" data-cd-act="cancel">Cancel</button><button type="button" class="ui-btn green" data-cd-act="save">${icon('check')} Save card</button></div>`;
        box.querySelectorAll('.cd-sec.locked').forEach(s => s.querySelectorAll('button, input, select').forEach(x => { x.disabled = true; x.tabIndex = -1; }));
        fillHero($('cd-preview'), pfData);
        applyProfileTheme(sub ? d : null);                            // the window follows the draft while you edit
    }
    // after a change: redraw the preview and light up what's picked (the form itself stays, so typing isn't interrupted)
    function cardPreview() {
        const pv = $('cd-preview'), d = cardDraft; if (!pv || !d) return;
        pv.innerHTML = heroHtml(pfData, d, true); fillHero(pv, pfData);
        applyProfileTheme(pfData.subscriber ? d : null);
        const bb = $('cd-buy'); if (bb) bb.innerHTML = buyBarHtml();
        const th = CARD_THEMES[d.theme] || CARD_THEMES.default, bg = bannerBg(d);
        document.querySelectorAll('#pf-card [data-cd]').forEach(b => b.classList.toggle('on', String(d[b.dataset.cd] || '') === b.dataset.v));
        document.querySelectorAll('#pf-card [data-pair]').forEach(b => b.classList.toggle('on', b.dataset.pair === `${d.themeA || ''},${d.themeB || ''}`));
        document.querySelectorAll('#pf-card .cd-pat').forEach(i => i.style.setProperty('--banner', bg));
        const cust = document.querySelector('#pf-card .cd-theme[data-v="custom"]'); if (cust) cust.style.setProperty('--bg', bannerBg(Object.assign({}, d, { theme: 'custom' })));
        const row = document.querySelector('#pf-card .cd-custom'); if (row) row.hidden = d.theme !== 'custom';
        document.querySelectorAll('#pf-card [data-cdc]').forEach(inp => { const v = d[inp.dataset.cdc]; inp.nextElementSibling.style.background = v || 'transparent'; if (v && inp.value !== v) inp.value = v; });
        const auto = document.querySelector('#pf-card .cd-acc.auto'); if (auto) auto.style.setProperty('--c', th[2]);
        const pick = document.querySelector('#pf-card .cd-acc.pick'); if (pick) { const custom = d.accent && !CARD_ACCENTS.includes(d.accent); pick.classList.toggle('on', !!custom); pick.style.setProperty('--c', d.accent || '#888888'); }
    }
    document.addEventListener('click', async e => {
        if (!cardDraft) return;
        const b = e.target.closest('#pf-card [data-cd]');
        if (b && !b.disabled) {
            cardDraft[b.dataset.cd] = b.dataset.v;
            // picking "Custom" for the first time starts from the current banner's colours
            if (b.dataset.cd === 'theme' && b.dataset.v === 'custom' && !cardDraft.bannerA) { cardDraft.bannerA = '#4fd0f5'; cardDraft.bannerB = '#8e44c4'; }
            cardPreview(); return;
        }
        const p = e.target.closest('#pf-card [data-pair]');
        if (p && !p.disabled) { const [a, c] = p.dataset.pair.split(','); cardDraft.themeA = a; cardDraft.themeB = c; cardPreview(); return; }
        const a = e.target.closest('#pf-card [data-cd-act]'); if (!a) return;
        const act = a.dataset.cdAct;
        if (act === 'cancel') { cardDraft = null; applyProfileTheme(pfData.card); setProfileTab('stats'); return; }
        if (act === 'reset') { cardDraft = Object.assign({}, CARD_BLANK, pfData.subscriber ? {} : { bio: cardDraft.bio, pronouns: cardDraft.pronouns, status: cardDraft.status }); renderCardEditor(); return; }
        if (act === 'save') {
            for (const k of ['deco', 'frame']) if (!ownsItem(k, cardDraft[k])) {
                const it = cardItem(k + ':' + cardDraft[k]);
                UI.toast(`${icon('coin')} Buy the <b>${esc(it ? it.name : cardDraft[k])}</b> first – or pick one you own`, 'bad', 3000);
                const bb = $('cd-buy'); if (bb) bb.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
                return;
            }
            a.disabled = true;
            try {
                const r = await api('/api/me/card', cardDraft);
                pfData.savedCard = r.card;
                pfData.card = pfData.subscriber ? r.card : { bio: r.card.bio, pronouns: r.card.pronouns, status: r.card.status, frame: r.card.frame, deco: r.card.deco };
                cardDraft = null;
                UI.toast(`${icon('check')} Profile saved`, 'good', 1800);
                renderHero(); setProfileTab('stats');
                if (FR.data) loadFriends();
            } catch (err) { a.disabled = false; UI.toast(esc(err.message), 'bad', 3000); }
        }
    });
    const TEXT_FIELDS = { 'cd-bio': ['bio', 90], 'cd-pron': ['pronouns', 24], 'cd-status': ['status', 60] };
    document.addEventListener('input', e => {
        if (!cardDraft) return;
        const tf = TEXT_FIELDS[e.target.id];
        if (tf) { cardDraft[tf[0]] = e.target.value.slice(0, tf[1]); const n = $(e.target.id + '-n'); if (n) n.textContent = `${cardDraft[tf[0]].length}/${tf[1]}`; cardPreview(); return; }
        if (e.target.id === 'cd-color') { cardDraft.accent = e.target.value.toLowerCase(); cardPreview(); return; }
        if (e.target.dataset && e.target.dataset.cdc) { cardDraft[e.target.dataset.cdc] = e.target.value.toLowerCase(); if (e.target.dataset.cdc.startsWith('banner')) cardDraft.theme = 'custom'; cardPreview(); }
    });
    document.addEventListener('change', e => {
        if (!cardDraft) return;
        if (e.target.id === 'cd-show') { cardDraft.showcase = e.target.value; cardPreview(); }
        if (e.target.id === 'cd-fav') { cardDraft.favTank = e.target.value; cardPreview(); }
        if (e.target.id === 'cd-glow') { cardDraft.glow = e.target.checked; cardPreview(); }
    });

    // ---------- FRIENDS ----------
    // The list (status, what they play, Join / Spectate / Profile), your friend link and your own status (Online or
    // Invisible). Data comes from /api/friends on the hub, refreshed every few seconds while the window is open.
    const FR = { data: null, err: '', busy: false, menuFor: null };
    const friendLink = code => `${location.origin}/?friend=${encodeURIComponent(code)}`;
    async function loadFriends() {
        if (!authToken() || FR.busy) return FR.data;
        FR.busy = true;
        try { FR.data = await api('/api/friends'); FR.err = ''; }
        catch (e) { FR.err = e.message; }
        finally { FR.busy = false; }
        updateFriendCount();
        if (isOpen('friends-modal')) renderFriends();
        return FR.data;
    }
    UI.loadFriends = loadFriends;
    function updateFriendCount() {
        const el = $('friends-count'); if (!el) return;
        const n = FR.data ? FR.data.friends.filter(f => f.presence).length : 0;
        el.textContent = n ? String(n) : '';
        el.title = n ? `${n} friend${n === 1 ? '' : 's'} online` : '';
    }
    UI.openFriends = function () {
        if (!authToken()) { UI.toast(`${icon('lock')} Log in to add friends`, 'bad'); return; }
        FR.menuFor = null; openModal('friends-modal'); renderFriends(); loadFriends();
    };
    // what you can do with a friend right now
    function friendActions(f, inHero) {
        const p = f.presence, id = esc(f.id), sm = inHero ? ' sm' : ' sm';
        const canJoin = p && (p.st === 'playing' || p.st === 'spectating' || p.st === 'world') && p.mode;
        const canWatch = p && p.st === 'playing' && p.mode !== 'WORLD';
        let h = '';
        if (canJoin) h += `<button type="button" class="ui-btn green${sm}" data-fr="join" data-id="${id}" title="${p.mode === '2TDM' || p.mode === '4TDM' ? 'Play on their team' : 'Play in the same arena'}">${icon('play')} Join</button>`;
        if (canWatch) h += `<button type="button" class="ui-btn${sm}" data-fr="spectate" data-id="${id}" title="Watch them play">${icon('spectate')} Spectate</button>`;
        if (!inHero) h += `<button type="button" class="ui-btn grey${sm} icon-btn" data-fr="profile" data-id="${id}" title="Profile" aria-label="Profile">${icon('user')}</button>`;
        return h;
    }
    function friendRow(f) {
        const p = f.presence, pt = presenceText(p), [base, tag] = splitTag(f.username);
        let game = '';
        if (p && (p.st === 'playing' || p.st === 'world') && p.tank) {
            const team = p.team ? teamInfo(p.team) : null;
            game = `<div class="fr-game">${tankIcon(p.tank, team ? team[1] : null)}<b>${esc(p.tank)}</b><span>${icon('score')} ${fmt(p.score)}</span>${team ? `<span class="fr-team" style="--t:${team[1]}">${team[0]} team</span>` : ''}</div>`;
        }
        const open = FR.menuFor === f.id;
        return `<div class="fr-row st-${pt.cls}" data-fid="${esc(f.id)}">
            <button type="button" class="fr-av acc-avatar" data-fr="profile" data-id="${esc(f.id)}" title="View profile"><img alt="" referrerpolicy="no-referrer"><span class="pf-fb"></span><i class="fr-dot ${pt.cls}"></i></button>
            <div class="fr-main">
                <div class="fr-name"><span class="fr-nm">${esc(base || 'Player')}</span>${tag ? `<span class="nm-tag">${esc(tag)}</span>` : ''}${badgesHtml(f.badges, 'sm')}</div>
                ${f.status ? `<div class="fr-cstatus">${icon('chat')}<span>${esc(f.status)}</span></div>` : ''}
                <div class="fr-status">${p && p.mode && MODE_ICONS[p.mode] ? icon(MODE_ICONS[p.mode]) : ''}${esc(pt.line)}</div>
                ${game}
            </div>
            <div class="fr-acts">${friendActions(f)}<span class="fr-more-wrap"><button type="button" class="fr-more" data-fr="menu" data-id="${esc(f.id)}" aria-label="More" title="More">⋯</button>
                ${open ? `<div class="fr-menu"><span>Friends since ${esc(ago(f.since || Date.now()))}</span><button type="button" data-fr="remove" data-id="${esc(f.id)}">Remove friend</button></div>` : ''}</span></div>
        </div>`;
    }
    function renderFriends() {
        const d = FR.data, list = $('fr-list'); if (!list) return;
        const link = $('fr-link');
        if (d && link && document.activeElement !== link) link.value = friendLink(d.me.code);
        const inv = !!(d && d.me.settings.invisible);
        document.querySelectorAll('#friends-modal .fr-seg [data-status]').forEach(b => { const on = (b.dataset.status === 'invisible') === inv; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
        const note = $('fr-status-note'); if (note) note.textContent = inv ? 'You look offline to your friends, even while you play.' : 'Friends can see what you\'re playing, and join or spectate you.';
        if (!d) { list.innerHTML = `<div class="empty-note">${FR.err ? esc(FR.err) : 'Loading…'}</div>`; return; }
        const fs = d.friends, online = fs.filter(f => f.presence), playing = online.filter(f => f.presence.st !== 'menu'), menu = online.filter(f => f.presence.st === 'menu'), off = fs.filter(f => !f.presence);
        $('fr-count').textContent = fs.length ? `${online.length} / ${fs.length} online` : '';
        if (!fs.length) {
            list.innerHTML = `<div class="fr-empty">${icon('friends')}<b>No friends yet</b><small>Copy your friend link above and send it to someone. When they open it, you're friends.</small></div>`;
            return;
        }
        const sec = (title, arr) => arr.length ? `<div class="fr-sec"><div class="set-sub">${title} <small class="wr-count">${arr.length}</small></div>${arr.map(friendRow).join('')}</div>` : '';
        list.innerHTML = sec('In a game', playing) + sec('Online', menu) + sec('Offline', off);
        list.querySelectorAll('.fr-row').forEach(row => { const f = fs.find(x => x.id === row.dataset.fid), av = row.querySelector('.fr-av'); if (f && av) setAvatar(av, av.querySelector('img'), av.querySelector('.pf-fb'), f.pfp, splitTag(f.username)[0]); });
    }
    const findFriend = id => (FR.data && FR.data.friends.find(f => f.id === id)) || (pfData && pfData.id === id ? { id, username: pfData.username, presence: pfData.presence } : null);
    document.addEventListener('click', async e => {
        const b = e.target.closest('[data-fr]');
        if (!b) { if (FR.menuFor && !e.target.closest('.fr-menu')) { FR.menuFor = null; renderFriends(); } return; }
        const id = b.dataset.id, act = b.dataset.fr, f = findFriend(id);
        if (act === 'menu') { FR.menuFor = FR.menuFor === id ? null : id; renderFriends(); return; }
        if (act === 'profile') { closeModal('friends-modal'); setTimeout(() => UI.openFriendProfile(id), calm() ? 0 : 170); return; }
        if (act === 'remove') {
            if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Click again to remove'; b.classList.add('sure'); return; }
            try { await api('/api/friends/remove', { id }); FR.menuFor = null; if (FR.data) FR.data.friends = FR.data.friends.filter(x => x.id !== id); renderFriends(); updateFriendCount(); UI.toast('Friend removed', '', 1500); }
            catch (err) { UI.toast(esc(err.message), 'bad'); }
            return;
        }
        if ((act === 'join' || act === 'spectate') && f) goToFriend(f, act);
    });
    // your status: Online / Invisible
    document.addEventListener('click', async e => {
        const b = e.target.closest('#friends-modal .fr-seg [data-status]'); if (!b || !FR.data) return;
        const inv = b.dataset.status === 'invisible'; if (inv === !!FR.data.me.settings.invisible) return;
        FR.data.me.settings.invisible = inv; renderFriends();
        try { const r = await api('/api/me/settings', { invisible: inv }); FR.data.me.settings = r.settings; UI.toast(inv ? `${icon('eye_off')} You appear offline to your friends` : `${icon('check')} You appear online to your friends`, 'good', 1800); }
        catch (err) { FR.data.me.settings.invisible = !inv; renderFriends(); UI.toast(esc(err.message), 'bad'); }
    });
    UI.copyText = function (text, btn) {
        const done = ok => { UI.toast(ok ? `${icon('check')} Link copied – send it to a friend` : 'Couldn\'t copy – select the link and copy it', ok ? 'good' : 'bad', 1800); if (btn && ok) { const h = btn.innerHTML; btn.innerHTML = `${icon('check')} Copied`; setTimeout(() => { btn.innerHTML = h; }, 1400); } };
        const fallback = () => { try { const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); done(ok); } catch (e) { done(false); } };
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(() => done(true), fallback); else fallback();
    };
    document.addEventListener('click', async e => {
        if (e.target.closest('#fr-copy')) { if (FR.data) UI.copyText(friendLink(FR.data.me.code), e.target.closest('#fr-copy')); return; }
        if (e.target.closest('#fr-link')) { e.target.select(); return; }
        const r = e.target.closest('#fr-reset'); if (!r || !FR.data) return;
        if (!r.dataset.sure) { r.dataset.sure = '1'; r.textContent = 'Click again: your current link will stop working'; setTimeout(() => { if (r.isConnected) { delete r.dataset.sure; r.textContent = 'Make a new link (the old one stops working)'; } }, 4000); return; }
        try { const j = await api('/api/friends/reset-link', {}); FR.data.me.code = j.code; delete r.dataset.sure; r.textContent = 'Make a new link (the old one stops working)'; renderFriends(); UI.toast(`${icon('check')} New friend link made`, 'good', 1600); }
        catch (err) { UI.toast(esc(err.message), 'bad'); }
    });
    // refresh: every 4 s while the window is open, every 30 s on the menu (for the online count on the button)
    setInterval(() => { if (authToken() && !document.hidden && isOpen('friends-modal')) loadFriends(); }, 4000);
    setInterval(() => { if (authToken() && !document.hidden && menuOpen() && !isOpen('friends-modal')) loadFriends(); }, 30000);
    UI.onFriendAdded = function (f) {
        if (!f) return;
        UI.toast(`${icon('friends')} <b>${esc(splitTag(f.username)[0])}</b> added you as a friend`, 'good', 3000);
        loadFriends();
    };

    // ---- Join / Spectate: go to the friend's region, mode and server ----
    let specFriend = null;                                // the friend we're watching from the menu
    async function goToFriend(f, act) {
        const p = f.presence; if (!p || !p.mode) return;
        if (typeof REGIONS !== 'undefined' && REGIONS.length > 1) { try { await loadRegions(); } catch (e) { } }
        const r = typeof REGIONS !== 'undefined' && REGIONS.length ? REGIONS.find(x => x.id === p.rg) : null;
        if (typeof REGIONS !== 'undefined' && REGIONS.length && (!r || !r.online)) { UI.toast(`${icon('warning')} ${esc(p.rgName || 'That region')} is offline right now`, 'bad'); return; }
        if (!menuOpen() && inGame()) { UI.toast('Leave your game first', 'bad'); return; }
        const switching = r && (!gameRegion || gameRegion.id !== r.id);
        MODALS.forEach(closeModal);
        if (p.mode === 'WORLD') {                                         // World Mode: just go in (it has no teams to join)
            if (switching) { selectRegion(r, false); if (ws) { ws.onclose = null; try { ws.close(); } catch (e) { } } ws = null; }
            enterWorldMode(); return;
        }
        if (switching) selectRegion(r, false);
        friendGo = { id: f.id, follow: act === 'spectate', join: act === 'join' };
        const ms = $('gameModeInput'), rs = $('regionInput');
        if (![...ms.options].some(o => o.value === p.mode)) ms.add(new Option(MODE_LABELS[p.mode] || p.mode, p.mode));
        ms.value = p.mode; renderModePick();
        if (p.mode === 'SANDBOX') pendingSandboxCode = p.srv; else { pendingSandboxCode = null; sandboxInfo = null; setSandboxUrl(null); }
        populateRegions();                                                // fills the server list and connects
        if (p.mode !== 'SANDBOX' && p.srv && rs.value !== p.srv) {
            if (![...rs.options].some(o => o.value === p.srv)) rs.add(new Option(`Server ${String(p.srv).replace(/^S/, '')}`, p.srv));
            rs.value = p.srv; initConnection();
        }
        const name = splitTag(f.username)[0];
        if (act === 'spectate') { startFriendSpectate(f); return; }
        UI.toast(`${icon('play')} Joining <b>${esc(name)}</b>…`, 'good', 1600);
        const t0 = Date.now(), pb = $('playBtn');
        const tryNow = () => {
            if (pb && !pb.disabled && typeof ws !== 'undefined' && ws && ws.readyState === 1 && pb.textContent.trim() === 'Play') spawnPlayer();
            else if (Date.now() - t0 < 8000) setTimeout(tryNow, 120);
            else { friendGo = null; UI.toast('Couldn\'t reach that server', 'bad'); }
        };
        setTimeout(tryNow, 150);
    }
    function startFriendSpectate(f) {
        specFriend = f;
        $('menu-overlay').style.display = 'none'; $('account-panel').style.display = 'none'; $('changelog-panel').style.display = 'none';
        $('death-screen').style.display = 'none'; $('game-ui').style.display = 'block';
        document.documentElement.classList.add('spec-friend');
        isSpectating = true;
        const bar = $('spectate-bar'); if (bar) bar.style.display = 'flex';
        let play = $('spec-join'); if (!play && bar) { play = document.createElement('button'); play.type = 'button'; play.id = 'spec-join'; play.className = 'ui-btn green'; bar.insertBefore(play, bar.lastElementChild); }
        if (play) { play.style.display = ''; play.innerHTML = `${icon('play')} Join`; play.onclick = () => { const id = specFriend && specFriend.id; endFriendSpectate(false); friendGo = { id, join: true }; spawnPlayer(); }; }
        $('spectate-label').textContent = `Spectating ${splitTag(f.username)[0]}`;
    }
    function endFriendSpectate(toMenu) {
        specFriend = null; isSpectating = false;
        document.documentElement.classList.remove('spec-friend');
        const bar = $('spectate-bar'); if (bar) bar.style.display = 'none';
        const pj = $('spec-join'); if (pj) pj.style.display = 'none';
        if (toMenu) {
            $('game-ui').style.display = 'none';
            $('menu-overlay').style.display = 'flex'; $('account-panel').style.display = 'block'; $('changelog-panel').style.display = 'block';
            // back to watching the arena normally (stops following the friend)
            if (typeof ws !== 'undefined' && ws && ws.readyState === 1) wsSendObj({ type: 'spectate', mode: $('gameModeInput').value, region: $('regionInput').value });
        }
    }
    const _stopSpectating = window.stopSpectating;
    window.stopSpectating = function () { if (specFriend) return endFriendSpectate(true); return _stopSpectating.apply(this, arguments); };
    const _updSpecLabel = window.updateSpectateLabel;
    window.updateSpectateLabel = function () {
        if (!specFriend) return _updSpecLabel.apply(this, arguments);
        const t = typeof gameState !== 'undefined' && gameState.entities.find(en => en.id === spectateId);
        $('spectate-label').textContent = `Spectating ${splitTag(specFriend.username)[0]}${t && t.tankType ? ' · ' + t.tankType : ''}`;
    };

    // ---------- party link (under Play): team modes and Sandbox ----------
    // Team modes: the page makes a code, copies /?party=<code>&mode=..&server=..(&region=..) straight away and tells the
    // server, which ties the code to your team (the one you're on, or the smallest one if you haven't played yet).
    // Whoever opens the link lands in the same arena and spawns on that team. Sandbox: the room's own link.
    const isTeamMode = m => m === '2TDM' || m === '4TDM';
    const curRoom = () => ({ mode: $('gameModeInput').value, srv: $('regionInput').value });
    const partyHere = () => { const r = curRoom(); return typeof partyGo !== 'undefined' && partyGo && partyGo.mode === r.mode && partyGo.srv === r.srv ? partyGo : null; };
    function partyUrl(code) {
        const r = curRoom(), rg = typeof REGIONS !== 'undefined' && REGIONS.length > 1 && gameRegion ? '&region=' + encodeURIComponent(gameRegion.id) : '';
        return `${location.origin}/?party=${code}&mode=${encodeURIComponent(r.mode)}&server=${encodeURIComponent(r.srv)}${rg}`;
    }
    function renderPartyRow() {
        const row = $('party-row'); if (!row) return;
        const r = curRoom(), sbx = r.mode === 'SANDBOX' && typeof sandboxInfo !== 'undefined' && sandboxInfo;
        row.hidden = !(isTeamMode(r.mode) || sbx);
        if (row.hidden) return;
        const note = $('party-note'), p = partyHere();
        let h = '';
        if (sbx) h = `${icon('lock')} Private room <b>${esc(sandboxInfo.code)}</b> · ${sandboxInfo.players > 1 ? `${sandboxInfo.players} players` : 'just you'}`;
        else if (p && p.team && teamInfo(p.team)) { const t = teamInfo(p.team); h = `<i class="party-dot" style="background:${t[1]}"></i> ${p.link ? 'In a party' : 'Your party'} · ${t[0]} team`; }
        if (note.innerHTML !== h) note.innerHTML = h;
    }
    UI.renderPartyRow = renderPartyRow;
    setInterval(() => { if (menuOpen()) renderPartyRow(); }, 500);
    const newPartyCode = () => { const c = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < 8; i++) s += c[Math.floor(Math.random() * c.length)]; return s; };
    UI.copySandboxLink = btn => { if (typeof sandboxInfo !== 'undefined' && sandboxInfo && sandboxInfo.code) UI.copyText(sandboxPartyUrl(sandboxInfo.code), btn); };
    document.addEventListener('click', e => {
        const btn = e.target.closest('#party-copy'); if (!btn) return;
        const r = curRoom();
        if (r.mode === 'SANDBOX') return UI.copySandboxLink(btn);
        if (!isTeamMode(r.mode)) return;
        if (typeof ws === 'undefined' || !ws || ws.readyState !== 1) { UI.toast('Still connecting – try again in a moment', 'bad', 1800); return; }
        let p = partyHere();
        if (!p) { p = partyGo = { code: newPartyCode(), mode: r.mode, srv: r.srv }; }
        wsSendObj({ type: 'party_link', code: p.code });              // (again is fine: it keeps the party alive)
        UI.copyText(partyUrl(p.code), btn);
    });
    UI.onParty = function (d) {
        if (typeof partyGo === 'undefined' || !partyGo) return;
        if (d.error) {
            const wasLink = partyGo.link; partyGo = null; renderPartyRow();
            if (d.error !== 'retry') UI.toast(`${icon('warning')} ${esc(d.error)}`, 'bad force', 3500);
            else UI.toast('That link was taken – copy it again', 'bad', 2200);
            if (wasLink) cleanPartyUrl();
            return;
        }
        if (d.code !== partyGo.code) partyGo.code = d.code;             // (we were already in a party here)
        partyGo.team = d.team;
        if (d.joined && partyGo.link && !partyGo.greeted) {
            partyGo.greeted = true; cleanPartyUrl();
            const t = teamInfo(d.team);
            UI.toast(`${icon('friends')} You joined a party${t ? ` – you'll play on the <b style="color:${t[1]}">${t[0]}</b> team` : ''}`, 'good force', 3500);
        }
        renderPartyRow();
    };
    function cleanPartyUrl() {
        try { const u = new URL(location.href); ['party', 'mode', 'server', 'region'].forEach(k => u.searchParams.delete(k)); history.replaceState({}, document.title, u.pathname + u.search + u.hash); } catch (e) { }
    }

    // ---------- Sandbox window (the Sandbox button at the top left, in game) ----------
    UI.openSandbox = () => { if (typeof renderSandboxUi === 'function') renderSandboxUi(); if (typeof sandboxInfo !== 'undefined' && sandboxInfo) openModal('sandbox-modal'); };

    // ---- friend links: /?friend=<code> ----
    // Opened while logged out, the code waits in local storage through the Google / Discord login and asks again after.
    function showFriendInvite(code) {
        code = String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16); if (!code) return;
        const forget = () => LS.set('pendingFriend', '');
        api('/api/friends/code/' + code).then(d => {
            const [base, tag] = splitTag(d.username), name = esc(base);
            if (d.self) { forget(); UI.toast(`${icon('friends')} That's your own friend link – send it to a friend`, 'good force', 3000); return; }
            if (d.friends) { forget(); UI.toast(`${icon('check')} You're already friends with <b>${name}</b>`, 'good force', 2600); return; }
            const logged = !!authToken();
            $('fi-body').innerHTML = `<div class="fi-card">
                <div class="acc-avatar fi-av"><img alt="" referrerpolicy="no-referrer"><span class="pf-fb"></span></div>
                <div class="fi-name">${UI.nameTagHtml(d.username, d.nameColor, 'pf-name')}${badgesHtml(d.badges)}</div>
                <p>${logged ? `<b>${name}</b> sent you their friend link. Add them to see when they're playing, join their team and spectate them.` : `Log in to add <b>${name}</b> as a friend.`}</p>
                ${logged ? `<div class="fi-btns"><button type="button" class="ui-btn grey" data-fi="no">Not now</button><button type="button" class="ui-btn green" data-fi="add">${icon('friends')} Add friend</button></div>`
                    : `<div class="fi-btns"><button class="auth-btn google btn-3d" type="button" onclick="window.location.href='/auth/google'">Log in with Google</button><button class="auth-btn discord btn-3d" type="button" onclick="window.location.href='/auth/discord'">Log in with Discord</button></div>`}
            </div>`;
            const av = $('fi-body').querySelector('.fi-av'); setAvatar(av, av.querySelector('img'), av.querySelector('.pf-fb'), d.pfp, base);
            $('fi-body').dataset.code = code;
            openModal('friend-invite-modal');
        }).catch(err => { forget(); UI.toast(`${icon('warning')} ${esc(err.message)}`, 'bad force', 3200); });
    }
    document.addEventListener('click', async e => {
        const b = e.target.closest('#fi-body [data-fi]'); if (!b) return;
        const code = $('fi-body').dataset.code;
        if (b.dataset.fi === 'no') { LS.set('pendingFriend', ''); closeModal('friend-invite-modal'); return; }
        b.disabled = true;
        try {
            const r = await api('/api/friends/add', { code });
            LS.set('pendingFriend', ''); closeModal('friend-invite-modal');
            UI.toast(`${icon('friends')} You and <b>${esc(splitTag(r.friend.username)[0])}</b> are now friends`, 'good force', 3000);
            loadFriends();
        } catch (err) { b.disabled = false; UI.toast(esc(err.message), 'bad force', 3000); }
    });
    {
        let code = null;
        try { const u = new URL(location.href); code = u.searchParams.get('friend'); if (code) { u.searchParams.delete('friend'); history.replaceState({}, document.title, u.pathname + u.search + u.hash); LS.set('pendingFriend', code); } } catch (e) { }
        code = code || LS.get('pendingFriend', '');
        if (code) setTimeout(() => showFriendInvite(code), 700);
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
