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
//   glowSvg     optional: a layer between the disc and the spinning layer that flickers like fire (lava, embers…)
//   flicker     optional: the back layer flickers too
//   hueCycle    optional: the disc and back layers slowly cycle through every colour, one full round every N seconds
//   sparkles    optional: little stars that pop and drift around the tank – { count, glow, color, life, shape }
//               (glow = colour around them, life = ms each one lasts, shape: 'ember' for glowing specks instead)
//   barrel      optional: restyles the tank's barrels – { fill, stroke, stripe, tip }: fill / stroke colours, stripe
//               = colour of diagonal bands along the barrel, tip = colour of a band at its end (any can be left out)
//
// Event skins (limited): set one of isWinter / isValentines / isSummer / isHalloween to true and holidayYear to the
// event's year: the shop and the Wardrobe show the event's badge with the year on the card. While the event runs set
// available: true (optionally availableUntil: '2026-12-31' – after that day it leaves the shop by itself); set
// available: false to take it out of the shop. Players who bought it keep it. (There are no event skins yet.)
// =====================================================================================================================

const SKIN_RARITY = {
    common:    { name: 'Common',    cost: 10000 },
    uncommon:  { name: 'Uncommon',  cost: 16000 },
    rare:      { name: 'Rare',      cost: 25000 },
    epic:      { name: 'Epic',      cost: 40000 },
    legendary: { name: 'Legendary', cost: 70000 }
};

const SKINS = [
    // ---------------------------------------------------------------- common
    // Commons have no colours of their own: light and dark marks over the tank's own colour.
    { id: 'bullseye', name: 'Bullseye', rarity: 'common',
      svg: `<g fill="none" stroke-width="7"><circle cx="50" cy="50" r="40" stroke="rgba(255,255,255,.55)"/><circle cx="50" cy="50" r="29" stroke="rgba(0,0,0,.22)"/><circle cx="50" cy="50" r="18" stroke="rgba(255,255,255,.55)"/></g><circle cx="50" cy="50" r="6.5" fill="rgba(255,255,255,.55)"/>` },
    { id: 'polka', name: 'Polka', rarity: 'common',
      svg: `<g fill="rgba(255,255,255,.55)"><circle cx="30" cy="22" r="8"/><circle cx="70" cy="22" r="8"/><circle cx="50" cy="50" r="8"/><circle cx="14" cy="50" r="8"/><circle cx="86" cy="50" r="8"/><circle cx="30" cy="78" r="8"/><circle cx="70" cy="78" r="8"/></g><g fill="rgba(0,0,0,.22)"><circle cx="50" cy="8" r="4"/><circle cx="32" cy="50" r="4"/><circle cx="68" cy="50" r="4"/><circle cx="50" cy="92" r="4"/><circle cx="12" cy="18" r="4"/><circle cx="88" cy="18" r="4"/><circle cx="12" cy="82" r="4"/><circle cx="88" cy="82" r="4"/><circle cx="50" cy="31" r="3"/><circle cx="50" cy="69" r="3"/></g>` },
    { id: 'duo', name: 'Duo', rarity: 'common',
      svg: `<path d="M0 100 L100 0 L100 100 Z" fill="rgba(0,0,0,.26)"/><path d="M0 0 L100 0 L0 100 Z" fill="rgba(255,255,255,.18)"/><path d="M0 100 L100 0" stroke="rgba(255,255,255,.75)" stroke-width="6"/>` },
    { id: 'pinwheel', name: 'Pinwheel', rarity: 'common',
      svg: `<g fill="rgba(255,255,255,.55)"><path d="M50 50 L50 0 L100 0 Z"/><path d="M50 50 L100 50 L100 100 Z"/><path d="M50 50 L50 100 L0 100 Z"/><path d="M50 50 L0 50 L0 0 Z"/></g><g fill="rgba(0,0,0,.22)"><path d="M50 50 L100 0 L100 50 Z"/><path d="M50 50 L100 100 L50 100 Z"/><path d="M50 50 L0 100 L0 50 Z"/><path d="M50 50 L0 0 L50 0 Z"/></g><circle cx="50" cy="50" r="7" fill="rgba(255,255,255,.85)" stroke="rgba(0,0,0,.35)" stroke-width="3"/>` },

    // ---------------------------------------------------------------- uncommon
    { id: 'citrus', name: 'Citrus', rarity: 'uncommon',
      svg: `<rect width="100" height="100" fill="#ff9f1c"/><circle cx="50" cy="50" r="41" fill="#fff4d6"/><circle cx="50" cy="50" r="37" fill="#ffb53c"/><g stroke="#fff4d6" stroke-width="3.5" stroke-linecap="round"><path d="M50 50 L50 15"/><path d="M50 50 L75 25"/><path d="M50 50 L85 50"/><path d="M50 50 L75 75"/><path d="M50 50 L50 85"/><path d="M50 50 L25 75"/><path d="M50 50 L15 50"/><path d="M50 50 L25 25"/></g><circle cx="50" cy="50" r="5" fill="#fff4d6"/>` },
    { id: 'kiwi', name: 'Kiwi', rarity: 'uncommon',
      svg: `<rect width="100" height="100" fill="#7a5a3a"/><circle cx="50" cy="50" r="42" fill="#8fd14f"/><circle cx="50" cy="50" r="15" fill="#f4f7d8"/><g fill="#2b2117"><ellipse cx="50" cy="27" rx="2.2" ry="4"/><ellipse cx="66" cy="34" rx="2.2" ry="4" transform="rotate(45 66 34)"/><ellipse cx="73" cy="50" rx="2.2" ry="4" transform="rotate(90 73 50)"/><ellipse cx="66" cy="66" rx="2.2" ry="4" transform="rotate(135 66 66)"/><ellipse cx="50" cy="73" rx="2.2" ry="4"/><ellipse cx="34" cy="66" rx="2.2" ry="4" transform="rotate(45 34 66)"/><ellipse cx="27" cy="50" rx="2.2" ry="4" transform="rotate(90 27 50)"/><ellipse cx="34" cy="34" rx="2.2" ry="4" transform="rotate(135 34 34)"/></g>` },
    { id: 'honeycomb', name: 'Honeycomb', rarity: 'uncommon',
      svg: `<rect width="100" height="100" fill="#f5a623"/><g fill="#ffcf3f" stroke="#c47f00" stroke-width="2.5"><path d="M50 32 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M24 32 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M76 32 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M37 9.5 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M63 9.5 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M37 54.5 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/><path d="M63 54.5 l13 7.5 v15 l-13 7.5 l-13-7.5 v-15z"/></g><path d="M50 40 l6 3.5 v7 l-6 3.5 l-6-3.5 v-7z" fill="#fff3b0"/>` },

    // ---------------------------------------------------------------- rare
    { id: 'radar', name: 'Radar', rarity: 'rare',
      svg: `<rect width="100" height="100" fill="#0e2a1b"/><g fill="none" stroke="#2ecc71" stroke-width="1.6" opacity=".7"><circle cx="50" cy="50" r="14"/><circle cx="50" cy="50" r="28"/><circle cx="50" cy="50" r="42"/><path d="M50 0 V100 M0 50 H100"/></g><g fill="#7dffb0"><circle cx="66" cy="34" r="3"/><circle cx="30" cy="62" r="2.4"/></g>`,
      spinSvg: `<path d="M50 50 L50 2 A48 48 0 0 1 84 16 Z" fill="#2ecc71" opacity=".45"/><path d="M50 50 L50 2" stroke="#9dffc4" stroke-width="2.5"/>`, spin: 140 },
    { id: 'clockwork', name: 'Clockwork', rarity: 'rare', barrel: { fill: '#d4a94a', stroke: '#9c7424', tip: '#7a5a1c' },
      svg: `<rect width="100" height="100" fill="#f7f1e3"/><g stroke="#2a2a2a" stroke-linecap="round"><path d="M50 8 v9 M50 83 v9 M8 50 h9 M83 50 h9" stroke-width="4"/><path d="M71 13.6 l-3 5.2 M86.4 29 l-5.2 3 M86.4 71 l-5.2-3 M71 86.4 l-3-5.2 M29 86.4 l3-5.2 M13.6 71 l5.2-3 M13.6 29 l5.2 3 M29 13.6 l3 5.2" stroke-width="2.5"/><path d="M50 50 L50 26" stroke-width="5"/><path d="M50 50 L66 58" stroke-width="5"/></g>`,
      spinSvg: `<path d="M50 58 L50 12" stroke="#e5484d" stroke-width="2.5" stroke-linecap="round"/><circle cx="50" cy="50" r="4.5" fill="#e5484d"/>`, spin: 72 },

    { id: 'moon', name: 'Lunar', rarity: 'rare',
      backSvg: `<defs><radialGradient id="gl" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse"><stop offset=".55" stop-color="#e6edff" stop-opacity=".6"/><stop offset="1" stop-color="#e6edff" stop-opacity="0"/></radialGradient></defs><circle cx="50" cy="50" r="50" fill="url(#gl)"/>`, backScale: 1.45,
      svg: `<rect width="100" height="100" fill="#c9ced6"/><path d="M100 0 V100 H60 A60 60 0 0 0 100 0" fill="#aab1bc"/><g fill="#9ea5b0" stroke="#8b929c" stroke-width="1.5"><circle cx="34" cy="32" r="10"/><circle cx="62" cy="66" r="13"/><circle cx="28" cy="68" r="6"/><circle cx="70" cy="28" r="5"/><circle cx="48" cy="50" r="3.5"/></g>` },

    // ---------------------------------------------------------------- epic
    { id: 'sunflower', name: 'Sunflower', rarity: 'epic', barrel: { fill: '#5cbf4a', stroke: '#3a8a2e' },
      backSvg: `<g fill="#ffcf1f" stroke="#d99a00" stroke-width="2"><ellipse cx="50" cy="14" rx="9" ry="16"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(30 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(60 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(90 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(120 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(150 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(180 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(210 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(240 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(270 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(300 50 50)"/><ellipse cx="50" cy="14" rx="9" ry="16" transform="rotate(330 50 50)"/></g>`, backScale: 1.5,
      svg: `<rect width="100" height="100" fill="#6b3f1d"/><g fill="#9a5b2c"><circle cx="50" cy="50" r="6"/><circle cx="50" cy="34" r="4.5"/><circle cx="64" cy="42" r="4.5"/><circle cx="64" cy="58" r="4.5"/><circle cx="50" cy="66" r="4.5"/><circle cx="36" cy="58" r="4.5"/><circle cx="36" cy="42" r="4.5"/><circle cx="50" cy="18" r="4"/><circle cx="72" cy="27" r="4"/><circle cx="82" cy="50" r="4"/><circle cx="72" cy="73" r="4"/><circle cx="50" cy="82" r="4"/><circle cx="28" cy="73" r="4"/><circle cx="18" cy="50" r="4"/><circle cx="28" cy="27" r="4"/></g>` },
    { id: 'reactor', name: 'Reactor', rarity: 'epic', barrel: { fill: '#3a4250', stroke: '#232933', stripe: '#ffd84d' },
      svg: `<rect width="100" height="100" fill="#1d2430"/><circle cx="50" cy="50" r="40" fill="none" stroke="#2f3a4a" stroke-width="10"/><circle cx="50" cy="50" r="16" fill="#3cf0ff"/><circle cx="50" cy="50" r="9" fill="#e9fdff"/>`,
      spinSvg: `<g fill="#ffd84d"><path d="M50 50 L32 14 A40 40 0 0 1 68 14 Z"/><path d="M50 50 L32 14 A40 40 0 0 1 68 14 Z" transform="rotate(120 50 50)"/><path d="M50 50 L32 14 A40 40 0 0 1 68 14 Z" transform="rotate(240 50 50)"/></g><circle cx="50" cy="50" r="22" fill="#1d2430"/><circle cx="50" cy="50" r="16" fill="#3cf0ff"/><circle cx="50" cy="50" r="9" fill="#e9fdff"/>`, spin: -90, pulse: true },
    { id: 'blackhole', name: 'Event Horizon', rarity: 'epic', barrel: { fill: '#2a1a4a', stroke: '#140b28', tip: '#ff9f43' },
      backSvg: `<defs><radialGradient id="gb" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse"><stop offset=".5" stop-color="#ff9f6b" stop-opacity=".75"/><stop offset=".68" stop-color="#a35cff" stop-opacity=".5"/><stop offset="1" stop-color="#8f5cff" stop-opacity="0"/></radialGradient></defs><circle cx="50" cy="50" r="50" fill="url(#gb)"/>`, backScale: 1.6,
      svg: `<rect width="100" height="100" fill="#120a24"/>`,
      spinSvg: `<g fill="none" stroke-linecap="round"><path d="M50 50 m-38 0 a38 38 0 0 1 52 -34" stroke="#ff9f43" stroke-width="7"/><path d="M50 50 m38 0 a38 38 0 0 1 -52 34" stroke="#ff9f43" stroke-width="7"/><path d="M50 50 m-28 -8 a30 30 0 0 1 46 -14" stroke="#c77dff" stroke-width="5"/><path d="M50 50 m28 8 a30 30 0 0 1 -46 14" stroke="#c77dff" stroke-width="5"/></g><circle cx="50" cy="50" r="17" fill="#000"/><circle cx="50" cy="50" r="19" fill="none" stroke="#ffd9a8" stroke-width="2"/>`, spin: 200 },

    // ---------------------------------------------------------------- legendary
    { id: 'sparkletime', name: 'Sparkletime', rarity: 'legendary',
      // a jewel-toned shine that keeps changing colour (hueCycle), a turning star, and sparkles that pop around the tank
      hueCycle: 12, sparkles: { count: 7, glow: '#d9b8ff' },
      barrel: { fill: '#241a48', stroke: '#120c28', tip: '#e9dcff' },
      backSvg: `<defs><radialGradient id="gs" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse"><stop offset=".5" stop-color="#b57bff" stop-opacity=".7"/><stop offset="1" stop-color="#8a4dff" stop-opacity="0"/></radialGradient></defs><circle cx="50" cy="50" r="50" fill="url(#gs)"/>`, backScale: 1.55,
      svg: `<defs><radialGradient id="ds" cx="38" cy="34" r="70" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#c890ff"/><stop offset=".45" stop-color="#7a35e0"/><stop offset="1" stop-color="#2c0c78"/></radialGradient></defs><rect width="100" height="100" fill="url(#ds)"/><circle cx="22" cy="30" r="1.4" fill="#fff" opacity="0.8"/><circle cx="74" cy="20" r="1.1" fill="#fff" opacity="0.7"/><circle cx="84" cy="62" r="1.5" fill="#fff" opacity="0.85"/><circle cx="30" cy="80" r="1.2" fill="#fff" opacity="0.7"/><circle cx="58" cy="88" r="1" fill="#fff" opacity="0.6"/><circle cx="12" cy="56" r="1" fill="#fff" opacity="0.6"/><circle cx="66" cy="40" r="0.9" fill="#fff" opacity="0.6"/><circle cx="40" cy="14" r="1" fill="#fff" opacity="0.7"/><circle cx="46" cy="66" r="1.1" fill="#fff" opacity="0.55"/><circle cx="88" cy="40" r="0.9" fill="#fff" opacity="0.6"/><circle cx="18" cy="72" r="0.8" fill="#fff" opacity="0.5"/><circle cx="70" cy="76" r="1.2" fill="#fff" opacity="0.75"/><path d="M28 34 Q28 40 34 40 Q28 40 28 46 Q28 40 22 40 Q28 40 28 34Z" fill="#fff"/><path d="M72 63 Q72 68 77 68 Q72 68 72 73 Q72 68 67 68 Q72 68 72 63Z" fill="#fff"/><path d="M64 18.5 Q64 22 67.5 22 Q64 22 64 25.5 Q64 22 60.5 22 Q64 22 64 18.5Z" fill="#f1e4ff"/><path d="M24 63 Q24 66 27 66 Q24 66 24 69 Q24 66 21 66 Q24 66 24 63Z" fill="#f1e4ff"/>`,
      spinSvg: `<path d="M50 20 Q50 50 80 50 Q50 50 50 80 Q50 50 20 50 Q50 50 50 20Z" fill="rgba(255,255,255,.9)"/><g transform="rotate(45 50 50)"><path d="M50 33 Q50 50 67 50 Q50 50 50 67 Q50 50 33 50 Q50 50 50 33Z" fill="rgba(255,255,255,.55)"/></g><path d="M50 4 Q50 9 55 9 Q50 9 50 14 Q50 9 45 9 Q50 9 50 4Z" fill="#fff"/><path d="M91 46 Q91 50 95 50 Q91 50 91 54 Q91 50 87 50 Q91 50 91 46Z" fill="#fff"/><path d="M50 86 Q50 91 55 91 Q50 91 50 96 Q50 91 45 91 Q50 91 50 86Z" fill="#fff"/><path d="M9 46 Q9 50 13 50 Q9 50 9 54 Q9 50 5 50 Q9 50 9 46Z" fill="#fff"/><circle cx="50" cy="50" r="5" fill="#fff"/>`, spin: 30, pulse: true },
    { id: 'molten', name: 'Molten Core', rarity: 'legendary', barrel: { fill: '#3d2621', stroke: '#1f1310', stripe: '#ff7a1f', tip: '#ffb02e' },
      // cooled rock with lava in the cracks that flickers (glowSvg), a churning magma core (spinSvg), a flickering heat
      // glow behind (flicker) and embers drifting off (sparkles, shape 'ember')
      flicker: true, sparkles: { shape: 'ember', count: 9, color: '#ffd27a', glow: '#ff5a14', life: 1800 },
      backSvg: `<defs><radialGradient id="gm" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse"><stop offset=".5" stop-color="#ff7a1f" stop-opacity=".75"/><stop offset=".75" stop-color="#ff4a12" stop-opacity=".35"/><stop offset="1" stop-color="#ff3a0a" stop-opacity="0"/></radialGradient></defs><circle cx="50" cy="50" r="50" fill="url(#gm)"/>`, backScale: 1.55,
      svg: `<rect width="100" height="100" fill="#22140f"/><g fill="#3d2621"><path d="M14 22 L36 12 L48 30 L32 42 Z"/><path d="M62 14 L90 28 L80 46 L58 36 Z"/><path d="M8 62 L30 54 L44 72 L22 90 Z"/><path d="M54 62 L82 60 L88 84 L62 92 Z"/><path d="M66 40 L86 50 L70 56 Z"/><path d="M20 46 L34 46 L26 52 Z"/></g><g fill="#4a2f28"><path d="M18 24 L34 16 L38 22 L24 28 Z"/><path d="M66 18 L84 28 L80 32 L64 24 Z"/><path d="M58 66 L78 64 L80 70 L60 72 Z"/></g><g fill="none" stroke="#5e1d0a" stroke-width="8" stroke-linejoin="round" stroke-linecap="round"><path d="M50 50 L40 8"/><path d="M50 50 L92 26"/><path d="M50 50 L32 50 L8 58"/><path d="M50 50 L56 34 L60 10"/><path d="M50 50 L52 58 L60 92"/><path d="M50 50 L84 56 L96 70"/><path d="M50 50 L36 30 L10 20"/></g>`,
      glowSvg: `<g fill="none" stroke-linejoin="round" stroke-linecap="round"><g stroke="#ff7a1f" stroke-width="4.5"><path d="M50 50 L40 8"/><path d="M50 50 L92 26"/><path d="M50 50 L32 50 L8 58"/><path d="M50 50 L56 34 L60 10"/><path d="M50 50 L52 58 L60 92"/><path d="M50 50 L84 56 L96 70"/><path d="M50 50 L36 30 L10 20"/></g><g stroke="#ffe08a" stroke-width="1.6"><path d="M50 50 L40 8"/><path d="M50 50 L92 26"/><path d="M50 50 L32 50 L8 58"/><path d="M50 50 L56 34 L60 10"/><path d="M50 50 L52 58 L60 92"/><path d="M50 50 L84 56 L96 70"/><path d="M50 50 L36 30 L10 20"/></g></g><circle cx="50" cy="50" r="17" fill="#ff5a14" opacity=".6"/>`,
      spinSvg: `<circle cx="50" cy="50" r="13" fill="#ff7a1f"/><g fill="none" stroke="#ffd36b" stroke-width="3" stroke-linecap="round"><path d="M50 50 m-10 0 a10 10 0 0 1 10 -10"/><path d="M50 50 m-10 0 a10 10 0 0 1 10 -10" transform="rotate(120 50 50)"/><path d="M50 50 m-10 0 a10 10 0 0 1 10 -10" transform="rotate(240 50 50)"/></g><circle cx="50" cy="50" r="5.5" fill="#fff2c0"/>`, spin: 45 }
];

// Skins taken out of the game: players who owned one get its price back in coins (once, when the server starts).
const REMOVED_SKINS = { planet: 12500 };   // Ringworld

// what the game page needs (everything but the server-only bits)
const isEventSkin = s => !!(s.isWinter || s.isValentines || s.isSummer || s.isHalloween);
const skinCost = s => (Number.isFinite(s.cost) ? s.cost : (SKIN_RARITY[s.rarity] || {}).cost) || 0;
// event skins can only be bought while their event runs; the rest always
const skinOnSale = s => !s.hidden && (!isEventSkin(s) || (s.available === true && (!s.availableUntil || Date.parse(s.availableUntil + 'T23:59:59Z') > Date.now())));

module.exports = { SKINS, SKIN_RARITY, REMOVED_SKINS, isEventSkin, skinCost, skinOnSale };
