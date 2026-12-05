// =====================================================================================================================
// TANK SKINS – the designs drawn on a tank's body, sold in the shop and worn from the Wardrobe (profile card).
// Used by server.js (require('./game/skins')); the game page gets the list (art included) from /api/shop.
//
// The body keeps a ring in the tank's own colour (so teams can still tell each other apart); the skin fills the disc
// inside it and turns with the tank.
//
// Each skin:
//   id          short, unique, never change it once players own it (it's what's stored)
//   name        shown in the shop and the Wardrobe
//   rarity      common · uncommon · rare · epic · legendary (sets the price and the card colour; see SKIN_RARITY)
//   cost        optional: a price of its own instead of the rarity's
//   svg         the art for the disc: an SVG body for viewBox="0 0 100 100"; the disc is the circle at 50,50 with r 50,
//               anything outside it is cut off
//   spinSvg     optional: a second layer drawn on top that keeps turning, spin = degrees per second (minus = backwards)
//   backSvg     optional: a layer drawn BEHIND the body and the barrels, backScale times its size (petals, glows…).
//               For a glow, fill a circle with a radialGradient that fades to stop-opacity 0 at the edge.
//   pulse       optional: the top layer breathes (fades in and out)
//
// Event skins (limited): set one of isWinter / isValentines / isSummer / isHalloween to true and holidayYear to the
// event's year: the shop and the Wardrobe show the event's badge with the year on the card. While the event runs set
// available: true (optionally availableUntil: '2026-12-31' – after that day it leaves the shop by itself); set
// available: false to take it out of the shop. Players who bought it keep it. (There are no event skins yet.)
// =====================================================================================================================

const SKIN_RARITY = {
    common:    { name: 'Common',    cost: 5000 },
    uncommon:  { name: 'Uncommon',  cost: 8000 },
    rare:      { name: 'Rare',      cost: 12500 },
    epic:      { name: 'Epic',      cost: 20000 },
    legendary: { name: 'Legendary', cost: 35000 }
};

const SKINS = [
    // ---------------------------------------------------------------- common
    { id: 'bullseye', name: 'Bullseye', rarity: 'common',
      svg: `<rect width="100" height="100" fill="#f4f4f4"/><circle cx="50" cy="50" r="38" fill="#ef4f56"/><circle cx="50" cy="50" r="27" fill="#f4f4f4"/><circle cx="50" cy="50" r="16" fill="#ef4f56"/><circle cx="50" cy="50" r="6" fill="#f4f4f4"/>` },
    { id: 'polka', name: 'Polka', rarity: 'common',
      svg: `<rect width="100" height="100" fill="#ffd84d"/><g fill="#ff7a59"><circle cx="30" cy="22" r="8"/><circle cx="70" cy="22" r="8"/><circle cx="50" cy="50" r="8"/><circle cx="14" cy="50" r="8"/><circle cx="86" cy="50" r="8"/><circle cx="30" cy="78" r="8"/><circle cx="70" cy="78" r="8"/></g>` },
    { id: 'duo', name: 'Duo', rarity: 'common',
      svg: `<rect width="100" height="100" fill="#3dd5ff"/><path d="M0 100 L100 0 L100 100 Z" fill="#ff5e9a"/><path d="M0 100 L100 0" stroke="#fff" stroke-width="6"/>` },
    { id: 'pinwheel', name: 'Pinwheel', rarity: 'common',
      svg: `<rect width="100" height="100" fill="#4bb5ff"/><g fill="#ffcf3f"><path d="M50 50 L50 0 L100 0 Z"/><path d="M50 50 L100 50 L100 100 Z"/><path d="M50 50 L50 100 L0 100 Z"/><path d="M50 50 L0 50 L0 0 Z"/></g><circle cx="50" cy="50" r="7" fill="#fff" stroke="#2a2a2a" stroke-width="3"/>` },

    // ---------------------------------------------------------------- uncommon
    { id: 'citrus', name: 'Citrus', rarity: 'uncommon',
      svg: `<rect width="100" height="100" fill="#ff9f1c"/><circle cx="50" cy="50" r="41" fill="#fff4d6"/><circle cx="50" cy="50" r="37" fill="#ffb53c"/><g stroke="#fff4d6" stroke-width="3.5" stroke-linecap="round"><path d="M50 50 L50 15"/><path d="M50 50 L75 25"/><path d="M50 50 L85 50"/><path d="M50 50 L75 75"/><path d="M50 50 L50 85"/><path d="M50 50 L25 75"/><path d="M50 50 L15 50"/><path d="M50 50 L25 25"/></g><circle cx="50" cy="50" r="5" fill="#fff4d6"/>` },
    { id: 'kiwi', name: 'Kiwi', rarity: 'uncommon',
      svg: `<rect width="100" height="100" fill="#7a5a3a"/><circle cx="50" cy="50" r="42" fill="#8fd14f"/><circle cx="50" cy="50" r="15" fill="#f4f7d8"/><g fill="#2b2117"><ellipse cx="50" cy="27" rx="2.2" ry="4"/><ellipse cx="66" cy="34" rx="2.2" ry="4" transform="rotate(45 66 34)"/><ellipse cx="73" cy="50" rx="2.2" ry="4" transform="rotate(90 73 50)"/><ellipse cx="66" cy="66" rx="2.2" ry="4" transform="rotate(135 66 66)"/><ellipse cx="50" cy="73" rx="2.2" ry="4"/><ellipse cx="34" cy="66" rx="2.2" ry="4" transform="rotate(45 34 66)"/><ellipse cx="27" cy="50" rx="2.2" ry="4" transform="rotate(90 27 50)"/><ellipse cx="34" cy="34" rx="2.2" ry="4" transform="rotate(135 34 34)"/></g>` },
    { id: 'honeycomb', name: 'Honeycomb', rarity: 'uncommon',
      svg: `<rect width="100" height="100" fill="#f5a623"/><g fill="#ffcf3f" stroke="#c47f00" stroke-width="2.5"><path d="M50 32 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M24 32 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M76 32 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M37 9.5 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M63 9.5 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M37 54.5 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M63 54.5 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/></g><path d="M50 40 l6 3.5 v7 l-6 3.5 l-6-3.5 v-7z" fill="#fff3b0"/>` },

    // ---------------------------------------------------------------- rare
    { id: 'planet', name: 'Ringworld', rarity: 'rare',
      svg: `<rect width="100" height="100" fill="#1c1f4a"/><g fill="#fff"><circle cx="18" cy="24" r="1.6"/><circle cx="80" cy="18" r="1.2"/><circle cx="84" cy="76" r="1.6"/><circle cx="22" cy="82" r="1.2"/></g><circle cx="50" cy="50" r="24" fill="#b26bff"/><path d="M27 44 h46 M28 56 h44" stroke="#8a45e6" stroke-width="5"/><ellipse cx="50" cy="50" rx="42" ry="11" fill="none" stroke="#ffd84d" stroke-width="5" transform="rotate(-20 50 50)"/><path d="M27 41 a24 24 0 0 1 46 0" fill="#b26bff" transform="rotate(-20 50 50)"/><path d="M33 40 h34" stroke="#8a45e6" stroke-width="4" transform="rotate(-20 50 50)"/>` },
    { id: 'radar', name: 'Radar', rarity: 'rare',
      svg: `<rect width="100" height="100" fill="#0e2a1b"/><g fill="none" stroke="#2ecc71" stroke-width="1.6" opacity=".7"><circle cx="50" cy="50" r="14"/><circle cx="50" cy="50" r="28"/><circle cx="50" cy="50" r="42"/><path d="M50 0 V100 M0 50 H100"/></g><g fill="#7dffb0"><circle cx="66" cy="34" r="3"/><circle cx="30" cy="62" r="2.4"/></g>`,
      spinSvg: `<path d="M50 50 L50 2 A48 48 0 0 1 84 16 Z" fill="#2ecc71" opacity=".45"/><path d="M50 50 L50 2" stroke="#9dffc4" stroke-width="2.5"/>`, spin: 140 },
    { id: 'clockwork', name: 'Clockwork', rarity: 'rare',
      svg: `<rect width="100" height="100" fill="#f7f1e3"/><g stroke="#2a2a2a" stroke-linecap="round"><path d="M50 8 v9 M50 83 v9 M8 50 h9 M83 50 h9" stroke-width="4"/><path d="M71 13.6 l-3 5.2 M86.4 29 l-5.2 3 M86.4 71 l-5.2-3 M71 86.4 l-3-5.2 M29 86.4 l3-5.2 M13.6 71 l5.2-3 M13.6 29 l5.2 3 M29 13.6 l3 5.2" stroke-width="2.5"/><path d="M50 50 L50 26" stroke-width="5"/><path d="M50 50 L66 58" stroke-width="5"/></g>`,
      spinSvg: `<path d="M50 58 L50 12" stroke="#e5484d" stroke-width="2.5" stroke-linecap="round"/><circle cx="50" cy="50" r="4.5" fill="#e5484d"/>`, spin: 72 },

    // ---------------------------------------------------------------- epic
    { id: 'sunflower', name: 'Sunflower', rarity: 'epic',
      backSvg: `<g fill="#ffcf1f" stroke="#d99a00" stroke-width="2"><ellipse cx="50" cy="14" rx="9" ry="16"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(30 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(60 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(90 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(120 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(150 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(180 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(210 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(240 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(270 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(300 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(330 50 50)"/></g>`, backScale: 1.5,
      svg: `<rect width="100" height="100" fill="#6b3f1d"/><g fill="#9a5b2c"><circle cx="50" cy="50" r="6"/><circle cx="50" cy="34" r="4.5"/><circle cx="64" cy="42" r="4.5"/><circle cx="64" cy="58" r="4.5"/><circle cx="50" cy="66" r="4.5"/><circle cx="36" cy="58" r="4.5"/><circle cx="36" cy="42" r="4.5"/><circle cx="50" cy="18" r="4"/><circle cx="72" cy="27" r="4"/><circle cx="82" cy="50" r="4"/><circle cx="72" cy="73" r="4"/><circle cx="50" cy="82" r="4"/><circle cx="28" cy="73" r="4"/><circle cx="18" cy="50" r="4"/><circle cx="28" cy="27" r="4"/></g>` },
    { id: 'moon', name: 'Lunar', rarity: 'epic',
      backSvg: `<defs><radialGradient id="gl" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse"><stop offset=".55" stop-color="#e6edff" stop-opacity=".6"/><stop offset="1" stop-color="#e6edff" stop-opacity="0"/></radialGradient></defs><circle cx="50" cy="50" r="50" fill="url(#gl)"/>`, backScale: 1.45,
      svg: `<rect width="100" height="100" fill="#c9ced6"/><path d="M100 0 V100 H60 A60 60 0 0 0 100 0" fill="#aab1bc"/><g fill="#9ea5b0" stroke="#8b929c" stroke-width="1.5"><circle cx="34" cy="32" r="10"/><circle cx="62" cy="66" r="13"/><circle cx="28" cy="68" r="6"/><circle cx="70" cy="28" r="5"/><circle cx="48" cy="50" r="3.5"/></g>` },
    { id: 'reactor', name: 'Reactor', rarity: 'epic',
      svg: `<rect width="100" height="100" fill="#1d2430"/><circle cx="50" cy="50" r="40" fill="none" stroke="#2f3a4a" stroke-width="10"/><circle cx="50" cy="50" r="16" fill="#3cf0ff"/><circle cx="50" cy="50" r="9" fill="#e9fdff"/>`,
      spinSvg: `<g fill="#ffd84d"><path d="M50 50 L32 14 A40 40 0 0 1 68 14 Z"/><path d="M50 50 L32 14 A40 40 0 0 1 68 14 Z" transform="rotate(120 50 50)"/><path d="M50 50 L32 14 A40 40 0 0 1 68 14 Z" transform="rotate(240 50 50)"/></g><circle cx="50" cy="50" r="22" fill="#1d2430"/><circle cx="50" cy="50" r="16" fill="#3cf0ff"/><circle cx="50" cy="50" r="9" fill="#e9fdff"/>`, spin: -90, pulse: true },

    // ---------------------------------------------------------------- legendary
    { id: 'blackhole', name: 'Event Horizon', rarity: 'legendary',
      backSvg: `<defs><radialGradient id="gb" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse"><stop offset=".5" stop-color="#ff9f6b" stop-opacity=".75"/><stop offset=".68" stop-color="#a35cff" stop-opacity=".5"/><stop offset="1" stop-color="#8f5cff" stop-opacity="0"/></radialGradient></defs><circle cx="50" cy="50" r="50" fill="url(#gb)"/>`, backScale: 1.6,
      svg: `<rect width="100" height="100" fill="#120a24"/>`,
      spinSvg: `<g fill="none" stroke-linecap="round"><path d="M50 50 m-38 0 a38 38 0 0 1 52 -34" stroke="#ff9f43" stroke-width="7"/><path d="M50 50 m38 0 a38 38 0 0 1 -52 34" stroke="#ff9f43" stroke-width="7"/><path d="M50 50 m-28 -8 a30 30 0 0 1 46 -14" stroke="#c77dff" stroke-width="5"/><path d="M50 50 m28 8 a30 30 0 0 1 -46 14" stroke="#c77dff" stroke-width="5"/></g><circle cx="50" cy="50" r="17" fill="#000"/><circle cx="50" cy="50" r="19" fill="none" stroke="#ffd9a8" stroke-width="2"/>`, spin: 200 },
    { id: 'molten', name: 'Molten Core', rarity: 'legendary',
      backSvg: `<defs><radialGradient id="gm" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse"><stop offset=".55" stop-color="#ff7a1f" stop-opacity=".7"/><stop offset="1" stop-color="#ff4a12" stop-opacity="0"/></radialGradient></defs><circle cx="50" cy="50" r="50" fill="url(#gm)"/>`, backScale: 1.5,
      svg: `<rect width="100" height="100" fill="#2a1a16"/><g fill="#3d2621"><path d="M10 20 L40 8 L52 30 L30 42 Z"/><path d="M60 10 L92 26 L80 48 L56 34 Z"/><path d="M8 58 L32 50 L44 72 L20 90 Z"/><path d="M52 58 L84 56 L90 84 L60 92 Z"/></g>`,
      spinSvg: `<g fill="none" stroke="#ffb02e" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"><path d="M50 50 L40 8"/><path d="M50 50 L92 26"/><path d="M50 50 L32 50 L8 58"/><path d="M50 50 L56 34"/><path d="M50 50 L52 58 L60 92"/><path d="M50 50 L84 56"/></g><circle cx="50" cy="50" r="12" fill="#ff7a1f"/><circle cx="50" cy="50" r="6" fill="#ffe08a"/>`, spin: 12, pulse: true }
];

// what the game page needs (everything but the server-only bits)
const isEventSkin = s => !!(s.isWinter || s.isValentines || s.isSummer || s.isHalloween);
const skinCost = s => (Number.isFinite(s.cost) ? s.cost : (SKIN_RARITY[s.rarity] || {}).cost) || 0;
// event skins can only be bought while their event runs; the rest always
const skinOnSale = s => !s.hidden && (!isEventSkin(s) || (s.available === true && (!s.availableUntil || Date.parse(s.availableUntil + 'T23:59:59Z') > Date.now())));

module.exports = { SKINS, SKIN_RARITY, isEventSkin, skinCost, skinOnSale };
