// =====================================================================================================================
// ADS – Google AdSense banners and H5 Games full-screen ads, set up by the server (see ADS in server.js).
// Nothing happens unless the server put window.ADS_CFG in the page (ADSENSE_CLIENT set). Rules this follows:
//   - never while a tank is alive: only on the menu, the death screen, and between rounds
//   - a full-screen ad at most once every ADS_INTERSTITIAL_GAP seconds, and not in a player's first ADS_FIRST_AFTER
//   - an ad blocker, a slow network or "no ad available" never holds the player up: the game always carries on
// =====================================================================================================================
(function () {
    'use strict';
    const C = window.ADS_CFG;
    const Ads = window.Ads = { on: false, menu() { }, death() { }, between(done) { done(); }, privacy() { location.href = '/privacy-policy#ads'; } };
    if (!C || !C.on) return;
    Ads.on = true;

    const pageOpened = Date.now();
    let lastBreak = 0, breakBusy = false, deathFilledAt = 0;
    const scriptLoaded = () => !!(window.adsbygoogle && window.adsbygoogle.loaded);   // false when an ad blocker stopped it

    try { window.adConfig({ preloadAdBreaks: C.inter ? 'on' : 'auto', sound: 'on' }); } catch (e) { }

    // a display ad unit of a fixed size in `box`
    function fill(box, slot, w, h) {
        if (!box || !slot) return false;
        box.textContent = '';
        const ins = document.createElement('ins');
        ins.className = 'adsbygoogle';
        ins.style.cssText = `display:inline-block;width:${w}px;height:${h}px`;
        ins.setAttribute('data-ad-client', C.client);
        ins.setAttribute('data-ad-slot', slot);
        if (C.test) ins.setAttribute('data-adtest', 'on');
        box.appendChild(ins);
        box.classList.add('on');
        try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (e) { }
        return true;
    }

    // Main menu: one banner along the bottom (728×90 on wide screens, 320×100 on phones), loaded once
    let menuDone = false;
    Ads.menu = function () {
        if (menuDone || !C.menu) return;
        const box = document.getElementById('ad-menu');
        const wide = innerWidth >= 760 && innerHeight >= 640;
        menuDone = fill(box, C.menu, wide ? 728 : 320, wide ? 90 : 100);
    };

    // Death screen: a 300×250 (320×50 on short screens). A new ad at most every 2 minutes; in between the last one stays.
    Ads.death = function () {
        if (!C.death) return;
        const box = document.getElementById('ad-death');
        if (!box) return;
        if (deathFilledAt && Date.now() - deathFilledAt < 120000) { box.classList.add('on'); return; }
        const tall = innerHeight >= 620;
        if (fill(box, C.death, tall ? 300 : 320, tall ? 250 : 50)) deathFilledAt = Date.now();
    };

    // Between rounds: called with the function that goes back to the menu. Shows a full-screen ad first if one is due.
    Ads.between = function (done) {
        let finished = false;
        const go = () => { if (finished) return; finished = true; breakBusy = false; try { done(); } catch (e) { console.error(e); } };
        const now = Date.now();
        if (!C.inter || breakBusy || !scriptLoaded() || now - pageOpened < C.first * 1000 || (lastBreak && now - lastBreak < C.gap * 1000)) return go();
        breakBusy = true;
        let showing = false;
        // if no ad has started within 2.5 s there isn't one: carry on (a late ad is then ignored)
        const noAd = setTimeout(() => { if (!showing) go(); }, 2500);
        try {
            window.adBreak({
                type: 'next', name: 'round_end',
                beforeAd() { if (finished) return; showing = true; lastBreak = Date.now(); clearTimeout(noAd); setTimeout(go, 90000); },  // hard limit
                afterAd() { },
                adBreakDone() { clearTimeout(noAd); go(); }
            });
        } catch (e) { clearTimeout(noAd); go(); }
    };

    // "Privacy & cookie settings": Google's consent message (AdSense → Privacy & messaging) lets players change their choice
    Ads.privacy = function () {
        const fallback = setTimeout(() => { location.href = '/privacy-policy#ads'; }, 1500);
        window.googlefc = window.googlefc || {};
        window.googlefc.callbackQueue = window.googlefc.callbackQueue || [];
        window.googlefc.callbackQueue.push(() => { clearTimeout(fallback); try { window.googlefc.showRevocationMessage(); } catch (e) { location.href = '/privacy-policy#ads'; } });
    };

    function start() {
        document.querySelectorAll('.ads-privacy').forEach(el => { el.style.display = ''; });
        const menu = document.getElementById('menu-overlay');
        if (menu && getComputedStyle(menu).display !== 'none') Ads.menu();
        else if (menu && window.MutationObserver) {           // e.g. opened straight into a game: load the banner when the menu first shows
            const mo = new MutationObserver(() => { if (getComputedStyle(menu).display !== 'none') { mo.disconnect(); Ads.menu(); } });
            mo.observe(menu, { attributes: true, attributeFilter: ['style', 'class'] });
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
