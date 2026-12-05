// =====================================================================================================================
// TANKS – every tank's barrels, the upgrade tree and the World Mode garage.
// Used by server.js (require('./game/tanks')). The client draws tanks from its own copy of the barrel list
// (TANK_SPECS in public/client.js): when you change a tank's barrels here, change them there too.
// =====================================================================================================================

// ---------------- barrels ----------------
// One entry per barrel: x / y offset, w width, l length (× the tank's size), angle, spread, and multipliers for the
// bullet: dmg damage, spd speed, rel reload, size; delay = when in the reload cycle it fires (0–1).
// Optional: drone / maxDrones (drone spawners), recoilMult, and more – see Entity.shoot in server.js.
const TANK_SPECS = {
    'Basic': { barrels: [{x:0, y:0, w:18, l:1.8, angle:0, spread: 0, dmg: 1, spd: 1, rel: 1, size: 1, delay: 0}] },
    'Twin': { barrels: [
        {x:0, y:-10, w:16, l:1.8, angle:0, spread: 0, dmg: 0.67, spd: 1, rel: 1, size: 1, delay: 0}, 
        {x:0, y:10, w:16, l:1.8, angle:0, spread: 0, dmg: 0.67, spd: 1, rel: 1, size: 1, delay: 0.5}
    ]},
    'Sniper': { barrels: [{x:0, y:0, w:18, l:2.4, angle:0, spread: 0, dmg: 1.18, spd: 1.4, rel: 1.66, size: 1, delay: 0}] },
    'Machine Gun': { barrels: [{x:0, y:0, w:22, w2: 32, l:1.6, angle:0, spread: 0.5, dmg: 0.745, spd: 1, rel: 0.5, size: 1, delay: 0, recoilMult: 1.3}] },
    'Flank Guard': { barrels: [
        {x:0, y:0, w:18, l:1.8, angle:0, spread: 0, dmg: 1, spd: 1, rel: 1, size: 1, delay: 0}, 
        {x:0, y:0, w:18, l:1.5, angle:Math.PI, spread: 0, dmg: 1, spd: 1, rel: 1, size: 1, delay: 0}
    ]},
    'Overlord': { 
            isDroneSpawner: true,
            maxDrones: 8,
            barrels: [
                {x:0, y:0, w:30, w2:40, l:1.4, angle:0, spread:0, dmg:1.461, spd:0.8, rel:5.2, size:1, delay:0},
                {x:0, y:0, w:30, w2:40, l:1.4, angle:Math.PI/2, spread:0, dmg:1.461, spd:0.8, rel:5.2, size:1, delay:0},
                {x:0, y:0, w:30, w2:40, l:1.4, angle:Math.PI, spread:0, dmg:1.461, spd:0.8, rel:5.2, size:1, delay:0},
                {x:0, y:0, w:30, w2:40, l:1.4, angle:-Math.PI/2, spread:0, dmg:1.461, spd:0.8, rel:5.2, size:1, delay:0}
            ]
    },
    'Manager': {
            isDroneSpawner: true,
            maxDrones: 8,
            barrels: [
                {x:0, y:0, w:30, w2:40, l:1.4, angle:0, spread:0, dmg:1.461, spd:0.8, rel:2.6, size:1, delay:0}
            ]
    },
    'Necromancer': { 
        isDroneSpawner: true,
        maxDrones: 32,
        barrels: [], square: true
    },
    'Destroyer': { heavyPen: true, barrels: [{x:0, y:0, w:33, l:1.9, angle:0, spread: 0, dmg: 4.5, spd: 0.8, rel: 8, size: 1.8, delay: 0}] },
    'Octo Tank': {   // bullet damage 0.48 (was 0.54)
    barrels: [
        {x:0, y:0, w:16, l:1.8, angle:0, spread: 0, dmg: 0.48, spd: 1, rel: 1.1, size: 1, delay: 0}, 
        {x:0, y:0, w:16, l:1.8, angle:Math.PI/4, spread: 0, dmg: 0.48, spd: 1, rel: 1.1, size: 1, delay: 0.5},
        {x:0, y:0, w:16, l:1.8, angle:Math.PI/2, spread: 0, dmg: 0.48, spd: 1, rel: 1.1, size: 1, delay: 0}, 
        {x:0, y:0, w:16, l:1.8, angle:3*Math.PI/4, spread: 0, dmg: 0.48, spd: 1, rel: 1.1, size: 1, delay: 0.5},
        {x:0, y:0, w:16, l:1.8, angle:Math.PI, spread: 0, dmg: 0.48, spd: 1, rel: 1.1, size: 1, delay: 0}, 
        {x:0, y:0, w:16, l:1.8, angle:-3*Math.PI/4, spread: 0, dmg: 0.48, spd: 1, rel: 1.1, size: 1, delay: 0.5},
        {x:0, y:0, w:16, l:1.8, angle:-Math.PI/2, spread: 0, dmg: 0.48, spd: 1, rel: 1.1, size: 1, delay: 0}, 
        {x:0, y:0, w:16, l:1.8, angle:-Math.PI/4, spread: 0, dmg: 0.48, spd: 1, rel: 1.1, size: 1, delay: 0.5}
    ]
},
    'Triplet': { barrels: [
        {x:0, y:-12, w:14, l:1.6, angle:0, spread: 0, dmg: 0.48, spd: 1, rel: 0.8, size: 1, delay: 0.5}, 
        {x:0, y:12, w:14, l:1.6, angle:0, spread: 0, dmg: 0.48, spd: 1, rel: 0.8, size: 1, delay: 0.5},
        {x:0, y:0, w:14, l:1.8, angle:0, spread: 0, dmg: 0.5, spd: 1, rel: 0.8, size: 1, delay: 0}
    ]},
    'Tri-angle': { barrels: [
        {x:0, y:0, w:18, l:1.8, angle:0, spread: 0, dmg: 1, spd: 0.9, rel: 1, size: 1, delay: 0},
        {x:0, y:0, w:16, l:1.6, angle:5*Math.PI/6, spread: 0, recoilMult: 3.8, dmg: 0.5, spd: 0.9, rel: 1, size: 1, delay: 0.5},
        {x:0, y:0, w:16, l:1.6, angle:-5*Math.PI/6, spread: 0, recoilMult: 3.8, dmg: 0.5, spd: 0.9, rel: 1, size: 1, delay: 0.5}
    ]},
    'Twin Flank': { barrels: [
        {x:0, y:-10, w:16, l:1.8, angle:0, spread:0, dmg:0.63, spd:1, rel:1, size:1, delay:0},
        {x:0, y:10, w:16, l:1.8, angle:0, spread:0, dmg:0.63, spd:1, rel:1, size:1, delay:0.5},
        {x:0, y:-10, w:16, l:1.8, angle:Math.PI, spread:0, dmg:0.67, spd:1, rel:1, size:1, delay:0},
        {x:0, y:10, w:16, l:1.8, angle:Math.PI, spread:0, dmg:0.67, spd:1, rel:1, size:1, delay:0.5}
    ]},
    'Pentashot': { barrels: [
        {x:0, y:0, w:18, l:1.85, angle:0, spread:0, dmg:0.5, spd:1, rel:1, size:1, delay:0},
        {x:0, y:0, w:16, l:1.725, angle:Math.PI/10, spread:0, dmg:0.5, spd:1, rel:1, size:1, delay:0.1},
        {x:0, y:0, w:16, l:1.725, angle:-Math.PI/10, spread:0, dmg:0.5, spd:1, rel:1, size:1, delay:0.1},
        {x:0, y:0, w:14, l:1.6, angle:Math.PI/5, spread:0, dmg:0.5, spd:1, rel:1, size:1, delay:0.2},
        {x:0, y:0, w:14, l:1.6, angle:-Math.PI/5, spread:0, dmg:0.5, spd:1, rel:1, size:1, delay:0.2}
    ]},
    'Predator': { barrels: [
        {x:0, y:0, w:24, l:1.5, angle:0, spread:0, dmg:0.9, spd:1.4, rel:3, size:0.9, delay:0},
        {x:0, y:0, w:17, l:2, angle:0, spread:0, dmg:0.9, spd:1.4, rel:3,size:1, delay:0.25},
        {x:0, y:0, w:10, l:2.5, angle:0, spread:0, dmg:0.9, spd:1.4, rel:3,size:1.1, delay:0.5}
    ]},
    'Sprayer': { barrels: [
        {x:0, y:0, w:22, w2:32, l:1.6, angle:0, spread:0.5, dmg:0.745, spd:1, rel:0.5, size:1, delay:0, recoilMult:1.3},
        {x:0, y:0, w:10, l:1.7, angle:0, spread:0.3, dmg:0.15, spd:1, rel:1, size:0.55, delay:0}
    ]},
    'Railgun': { barrels: [
        {x:0, y:-16, w:9, l:1.6, angle:0, spread:0, dmg:0.26, spd:1.2, rel:0.8, size:0.58, delay:0},
        {x:0, y:16, w:9, l:1.6, angle:0, spread:0, dmg:0.26, spd:1.2, rel:0.8, size:0.58, delay:0.25},
        {x:0, y:-8, w:7, l:1.7, angle:0, spread:0, dmg:0.26, spd:1.2, rel:0.8, size:0.58, delay:0.5},
        {x:0, y:8, w:7, l:1.7, angle:0, spread:0, dmg:0.26, spd:1.2, rel:0.8, size:0.58, delay:0.75}
    ]},
    // ---- diep.io-style tiers 3 and 4 ----
    'Triple Shot': { barrels: [
        {x:0, y:0, w:18, l:1.8, angle:0, spread:0, dmg:0.6, spd:1, rel:1, size:1, delay:0},
        {x:0, y:0, w:18, l:1.75, angle:Math.PI/4, spread:0, dmg:0.6, spd:1, rel:1, size:1, delay:0},
        {x:0, y:0, w:18, l:1.75, angle:-Math.PI/4, spread:0, dmg:0.6, spd:1, rel:1, size:1, delay:0}
    ]},
    'Spread Shot': { barrels: [
        ...[5, 4, 3, 2, 1].flatMap(k => [1, -1].map(sg => ({x:0, y:0, w:11, l:1.55 + (5 - k) * 0.07, angle: sg * k * Math.PI / 12, spread:0, dmg:0.45, spd:0.9, rel:2.6, size:0.75, delay: k * 0.1}))),   // stronger bullets, but reloads half as fast as before (1.3 → 2.6)
        {x:0, y:0, w:18, l:2.0, angle:0, spread:0, dmg:1.1, spd:1, rel:2.6, size:1, delay:0}
    ]},
    'Quad Tank': { barrels: [0, 1, 2, 3].map(i => ({x:0, y:0, w:18, l:1.8, angle: i * Math.PI / 2, spread:0, dmg:0.75, spd:1, rel:1, size:1, delay: i % 2 ? 0.5 : 0})) },
    'Triple Twin': { barrels: [0, 1, 2].flatMap(i => [-10, 10].map((y, j) => ({x:0, y, w:16, l:1.8, angle: i * 2 * Math.PI / 3, spread:0, dmg:0.55, spd:1, rel:1, size:1, delay: j * 0.5}))) },
    'Assassin': { barrels: [{x:0, y:0, w:18, l:2.75, angle:0, spread:0, dmg:1.35, spd:1.6, rel:2, size:1, delay:0}] },
    'Ranger': { barrels: [
        {x:0, y:0, w:18, l:3.05, angle:0, spread:0, dmg:1.5, spd:1.8, rel:2.4, size:1, delay:0}
    ]},
    'Overseer': { isDroneSpawner: true, maxDrones: 8, barrels: [
        {x:0, y:0, w:30, w2:40, l:1.4, angle:Math.PI/2, spread:0, dmg:1.461, spd:0.8, rel:5.6, size:1, delay:0},
        {x:0, y:0, w:30, w2:40, l:1.4, angle:-Math.PI/2, spread:0, dmg:1.461, spd:0.8, rel:5.6, size:1, delay:0}
    ]},
    'Hunter': { barrels: [
        {x:0, y:0, w:20, l:2.0, angle:0, spread:0, dmg:0.95, spd:1.4, rel:2.6, size:1, delay:0},
        {x:0, y:0, w:12, l:2.4, angle:0, spread:0, dmg:0.95, spd:1.4, rel:2.6, size:1, delay:0.25}
    ]},
    'Gunner': { barrels: [
        {x:0, y:-7, w:8, l:1.65, angle:0, spread:0, dmg:0.22, spd:1.1, rel:0.75, size:0.55, delay:0},
        {x:0, y:7, w:8, l:1.65, angle:0, spread:0, dmg:0.22, spd:1.1, rel:0.75, size:0.55, delay:0.5}
    ]},
    // Hybrid: the Destroyer's cannon plus a rear hatch that keeps two self-guided drones out (they can't be steered)
    'Hybrid': { heavyPen: true, maxDrones: 2, barrels: [
        {x:0, y:0, w:33, l:1.9, angle:0, spread:0, dmg:4.5, spd:0.8, rel:8, size:1.8, delay:0},
        {x:0, y:0, w:22, w2:32, l:1.3, angle:Math.PI, spread:0, dmg:1, spd:0.8, rel:4, size:1, delay:0, drone:true}
    ]},
    // Annihilator: one cannon as wide as the tank itself
    'Annihilator': { heavyPen: true, barrels: [{x:0, y:0, w:40, l:1.9, angle:0, spread:0, dmg:6.2, spd:0.75, rel:9.5, size:2.3, delay:0, recoilMult:1.3}] },
    'Booster': { barrels: [
        {x:0, y:0, w:18, l:1.8, angle:0, spread:0, dmg:1, spd:0.9, rel:1, size:1, delay:0},
        {x:0, y:0, w:16, l:1.6, angle:5*Math.PI/6, spread:0, recoilMult:4.2, dmg:0.5, spd:0.9, rel:1, size:1, delay:0.5},
        {x:0, y:0, w:16, l:1.6, angle:-5*Math.PI/6, spread:0, recoilMult:4.2, dmg:0.5, spd:0.9, rel:1, size:1, delay:0.5},
        {x:0, y:0, w:16, l:1.4, angle:3*Math.PI/4, spread:0, recoilMult:4.2, dmg:0.5, spd:0.9, rel:1, size:1, delay:0},
        {x:0, y:0, w:16, l:1.4, angle:-3*Math.PI/4, spread:0, recoilMult:4.2, dmg:0.5, spd:0.9, rel:1, size:1, delay:0}
    ]},
    'Fighter': { barrels: [
        {x:0, y:0, w:18, l:1.8, angle:0, spread:0, dmg:1, spd:0.9, rel:1, size:1, delay:0},
        {x:0, y:0, w:16, l:1.6, angle:Math.PI/2, spread:0, dmg:0.8, spd:0.9, rel:1, size:1, delay:0.25},
        {x:0, y:0, w:16, l:1.6, angle:-Math.PI/2, spread:0, dmg:0.8, spd:0.9, rel:1, size:1, delay:0.25},
        {x:0, y:0, w:16, l:1.6, angle:5*Math.PI/6, spread:0, recoilMult:3.8, dmg:0.5, spd:0.9, rel:1, size:1, delay:0.5},
        {x:0, y:0, w:16, l:1.6, angle:-5*Math.PI/6, spread:0, recoilMult:3.8, dmg:0.5, spd:0.9, rel:1, size:1, delay:0.5}
    ]}
};

// ---------------- upgrade tree ----------------
// diep.io-style tree. Tier 2 opens at level 15, tier 3 at level 30, tier 4 at level 45 (TANK_LEVEL).
const UPGRADE_TREE = {
    'Basic': ['Twin', 'Sniper', 'Machine Gun', 'Flank Guard'],
    'Twin': ['Triple Shot', 'Quad Tank', 'Twin Flank'],
    'Sniper': ['Assassin', 'Overseer', 'Hunter'],
    'Machine Gun': ['Destroyer', 'Gunner'],
    'Flank Guard': ['Tri-angle', 'Quad Tank', 'Twin Flank'],
    'Triple Shot': ['Triplet', 'Pentashot', 'Spread Shot'],
    'Quad Tank': ['Octo Tank'],
    'Twin Flank': ['Triple Twin'],
    'Assassin': ['Ranger'],
    'Overseer': ['Overlord', 'Necromancer', 'Manager'],
    'Hunter': ['Predator'],
    'Gunner': ['Railgun', 'Sprayer'],
    'Destroyer': ['Hybrid', 'Annihilator'],
    'Tri-angle': ['Booster', 'Fighter']
};
// The level each tank becomes available at: its tier in the tree (Basic 1, then 15, 30, 45).
const TANK_LEVEL = (() => {
    const out = { 'Basic': 1 }, step = [1, 15, 30, 45], q = [['Basic', 0]];
    while (q.length) { const [t, d] = q.shift(); for (const n of UPGRADE_TREE[t] || []) if (out[n] === undefined) { out[n] = step[Math.min(d + 1, 3)]; q.push([n, d + 1]); } }
    return out;
})();
// Tanks a given tank can be upgraded from (used by the World Mode garage: you need to own one of them).
const TANK_PARENTS = (() => { const out = {}; for (const [p, list] of Object.entries(UPGRADE_TREE)) for (const t of list) (out[t] = out[t] || []).push(p); return out; })();

// ---------------- World Mode: tank garage ----------------
// In World Mode tanks are bought instead of upgraded, but they follow the same diep.io-style tree as the arenas:
// a tank unlocks for purchase at its tier's level (15, 30 or 45) and you must own a tank it upgrades from.
// They are paid for with score. Owned tanks are kept for good (also after death) and can be swapped any time.
// Every tank gives a benefit while equipped (fx):
//   pay    +x job coins          score  +x score from everything   vision +x view distance   work   tasks x faster / gigs x more time
//   armor  +x max health         speed  +x speed on foot           car    +x car speed/accel  fuel   x less fuel burnt
//   damage +x bullet damage      regen  +x health regeneration     insure keep x of cash and score on death
//   discount  x off everything you buy (toll: no toll fees)
// tier: 0 starter, 1 = level 15, 2 = level 30, 3 = level 45 (lvl and from[] are filled in from the tree below).
const WORLD_TANKS = {
    'Basic':       { tier: 0, price: 0,     ic: '🔰', perk: 'Starter',     kind: 'none',      desc: 'Your starter tank. No bonus.', fx: {} },
    // tier 1 · level 15
    'Twin':        { tier: 1, price: 1200,  ic: '💼', perk: 'Payday',      kind: 'pay',       desc: '+20% coins from every job', fx: { pay: 0.20 } },
    'Sniper':      { tier: 1, price: 1200,  ic: '🔭', perk: 'Scout',       kind: 'vision',    desc: '+25% view distance', fx: { vision: 0.25 } },
    'Machine Gun': { tier: 1, price: 1200,  ic: '⚡', perk: 'Hustler',     kind: 'work',      desc: 'Desk tasks finish 30% faster and gigs give you 30% more time', fx: { work: 0.30 } },
    'Flank Guard': { tier: 1, price: 1200,  ic: '🛡', perk: 'Guardian',    kind: 'armor',     desc: '+40% max health', fx: { armor: 0.40 } },
    // tier 2 · level 30
    'Triple Shot': { tier: 2, price: 5000,  ic: '💵', perk: 'Breadwinner', kind: 'pay',       desc: '+35% coins from every job', fx: { pay: 0.35 } },
    'Quad Tank':   { tier: 2, price: 5000,  ic: '🏷', perk: 'Bargain Hunter', kind: 'discount', desc: '15% off shops, hotels, fuel, tickets, taxis, cars and houses', fx: { discount: 0.15 } },
    'Twin Flank':  { tier: 2, price: 4500,  ic: '👟', perk: 'Sprinter',    kind: 'speed',     desc: '+30% speed on foot', fx: { speed: 0.30 } },
    'Assassin':    { tier: 2, price: 4500,  ic: '🔭', perk: 'Lookout',     kind: 'vision',    desc: '+40% view distance', fx: { vision: 0.40 } },
    'Overseer':    { tier: 2, price: 5000,  ic: '➕', perk: 'First Aid',   kind: 'regen',     desc: 'Health regenerates 2× faster', fx: { regen: 1 } },
    'Hunter':      { tier: 2, price: 5000,  ic: '🎯', perk: 'Hunter',      kind: 'damage',    desc: '+20% bullet damage', fx: { damage: 0.20 } },
    'Destroyer':   { tier: 2, price: 5500,  ic: '🧱', perk: 'Bulwark',     kind: 'armor',     desc: '+60% max health', fx: { armor: 0.60 } },
    'Gunner':      { tier: 2, price: 5000,  ic: '⚙', perk: 'Workhorse',   kind: 'work',      desc: 'Desk tasks finish 45% faster and gigs give you 45% more time', fx: { work: 0.45 } },
    'Tri-angle':   { tier: 2, price: 4500,  ic: '🏎', perk: 'Racer',       kind: 'car',       desc: '+25% car top speed and acceleration', fx: { car: 0.25 } },
    // tier 3 · level 45
    'Triplet':     { tier: 3, price: 14000, ic: '💰', perk: 'Executive',   kind: 'pay',       desc: '+60% coins from every job', fx: { pay: 0.60 } },
    'Pentashot':   { tier: 3, price: 15000, ic: '⭐', perk: 'Prodigy',     kind: 'score',     desc: '+40% score from everything', fx: { score: 0.40 } },
    'Spread Shot': { tier: 3, price: 15000, ic: '🌐', perk: 'Networker',   kind: 'combo',     desc: '+20% job coins, +20% score and 10% off purchases', fx: { pay: 0.20, score: 0.20, discount: 0.10 } },
    'Octo Tank':   { tier: 3, price: 14000, ic: '💎', perk: 'VIP',         kind: 'discount',  desc: '30% off shops, hotels, fuel, tickets, taxis, cars and houses, and no toll fees', fx: { discount: 0.30, toll: 1 } },
    'Triple Twin': { tier: 3, price: 12000, ic: '🏃', perk: 'Marathoner',  kind: 'speed',     desc: '+45% speed on foot', fx: { speed: 0.45 } },
    'Ranger':      { tier: 3, price: 12000, ic: '🦅', perk: 'Eagle-eye',   kind: 'vision',    desc: '+65% view distance', fx: { vision: 0.65 } },
    'Overlord':    { tier: 3, price: 20000, ic: '👑', perk: 'Tycoon',      kind: 'combo',     desc: '+35% job coins and +35% score', fx: { pay: 0.35, score: 0.35 } },
    'Necromancer': { tier: 3, price: 13000, ic: '❤', perk: 'Medic',       kind: 'regen',     desc: 'Health regenerates 3× faster', fx: { regen: 2 } },
    'Manager':     { tier: 3, price: 13000, ic: '🧾', perk: 'Insured',     kind: 'insurance', desc: 'Keep half of your unbanked cash and score when your tank is destroyed', fx: { insure: 0.5 } },
    'Predator':    { tier: 3, price: 14000, ic: '🐆', perk: 'Apex',        kind: 'damage',    desc: '+35% bullet damage and +20% view distance', fx: { damage: 0.35, vision: 0.20 } },
    'Railgun':     { tier: 3, price: 14000, ic: '🎯', perk: 'Marksman',    kind: 'damage',    desc: '+45% bullet damage', fx: { damage: 0.45 } },
    'Sprayer':     { tier: 3, price: 12000, ic: '⛽', perk: 'Eco',         kind: 'fuel',      desc: 'Your car burns 60% less fuel and goes 10% faster', fx: { fuel: 0.60, car: 0.10 } },
    'Hybrid':      { tier: 3, price: 15000, ic: '🩹', perk: 'Fortified',   kind: 'armor',     desc: '+50% max health and health regenerates 2× faster', fx: { armor: 0.50, regen: 1 } },
    'Annihilator': { tier: 3, price: 16000, ic: '🏰', perk: 'Juggernaut',  kind: 'armor',     desc: '+100% max health', fx: { armor: 1.00 } },
    'Booster':     { tier: 3, price: 13000, ic: '🚀', perk: 'Turbo',       kind: 'car',       desc: '+45% car top speed and acceleration', fx: { car: 0.45 } },
    'Fighter':     { tier: 3, price: 13000, ic: '🥊', perk: 'Brawler',     kind: 'combo',     desc: '+25% speed on foot and +20% bullet damage', fx: { speed: 0.25, damage: 0.20 } }
};
for (const [name, t] of Object.entries(WORLD_TANKS)) { t.lvl = TANK_LEVEL[name] || 1; t.from = TANK_PARENTS[name] || []; }

module.exports = { TANK_SPECS, UPGRADE_TREE, TANK_LEVEL, TANK_PARENTS, WORLD_TANKS };
