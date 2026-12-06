// =====================================================================================================================
// GAME SETTINGS – the numbers you are most likely to want to change, in one place.
// server.js reads them with require('./game/settings'). Restart the server after editing.
// Times are in milliseconds (1000 = 1 second) unless a name says otherwise.
//
// Contents:   ARENA · LEVELS · COMBAT · SPAWN SHIELD · BOTS · COLLISIONS · POWERUPS · SANDBOX ROOMS
//             ACHIEVEMENTS & BOUNTIES · SHOP · ANTICHEAT · DISCORD BOT
//
// Tanks (barrels, upgrade tree, World Mode garage) are in game/tanks.js; the menu icons in game/icons.js.
// =====================================================================================================================

// ---------------------------------------------------------------- ARENA
// WORLD_SIZE and BASE_SIZE are also in public/client.js (it draws the team bases from them): keep both the same.
const WORLD_SIZE = 5500;            // side length of every arena (Sandbox rooms can be resized by their owner)
const BASE_SIZE = 600;              // 4 Teams: side of each corner base (2 Teams bases are 400 wide strips)
const VIEW_DISTANCE = 1000;         // how far around a player the server sends objects (before the tank's FOV factor)
const TICK_RATE = 60;               // game updates per second
const GAME_SPEED = 1;               // global speed multiplier
const DEFAULT_SHAPE_COUNT = 300;    // shapes per arena, unless the admin panel saved another number for that lobby
const DEFAULT_BOT_COUNT = 20;       // bots per arena, likewise
const ROOM_DEFAULTS = {             // per-mode exceptions to the two numbers above
    MAZE: { botCount: 15 }          // the maze has less open floor
};

// ---------------------------------------------------------------- LEVELS
const MAX_LEVEL = 45;               // new tank tiers open at levels 15, 30 and 45
const MAX_STAT_POINTS = 33;
// Score needed for each level (index = level). The last one is level 45.
const LEVEL_REQUIREMENTS = [0, 0, 22, 100, 210, 355, 470, 600, 775, 930, 1100, 1300, 1525, 1650, 1780, 1900, 2500, 3200, 4100, 5000, 6100,
    7000, 8000, 9000, 10000, 11100, 12200, 13300, 14400, 15600, 16800, 18100, 19500, 21000, 22600, 24300, 26150, 28150, 30300, 32600,
    35050, 37650, 40450, 43450, 46650, 50050];

// ---------------------------------------------------------------- COMBAT
// Reload: game ticks between shots by reload stat, from 0 points (slowest) to 7 points (fastest), before the two
// multipliers below. Smaller numbers fire faster.
const RELOAD_SLOWEST = 26;
const RELOAD_FASTEST = 10.5;
const RELOAD_SCALE = 0.75 * 1.25;   // multiplies every tank's reload time (bigger = slower)
// Field of view per tank: the server sends a wider area and the client zooms out by the same factor.
const TANK_FOV = { 'Sniper': 1.15, 'Overseer': 1.15, 'Overlord': 1.15, 'Manager': 1.15, 'Hunter': 1.22, 'Predator': 1.26, 'Necromancer': 1.26, 'Assassin': 1.32, 'Ranger': 1.45 };
const SCOPE_DIST = 540;             // how far a scoping Predator's camera is pushed ahead (world units)

// ---------------------------------------------------------------- SPAWN SHIELD
// Bots: frozen (no steering, no shooting) and unhurtable for BOT_SPAWN_SHIELD_MS – they can still be pushed around.
// Players: unhurtable for PLAYER_SPAWN_SHIELD_MS, or until they move or shoot (aiming and upgrading don't count).
const BOT_SPAWN_SHIELD_MS = 5000;
const PLAYER_SPAWN_SHIELD_MS = 15000;
const SHIELD_GRACE_MS = 600;        // input in the first moments after a respawn can't drop the shield (old packets)

// ---------------------------------------------------------------- BOTS
// How often bots upgrade, from the moment they spawn: a random time between the two numbers.
const BOT_TANK_UPGRADE_MS = [700, 1500];   // picking the next tank in the tree (when their level allows one)
const BOT_STAT_UPGRADE_MS = [350, 750];    // spending a stat point
// Stat builds bots aim for, by tank class. Order: regen, max health, body damage, bullet speed, bullet penetration,
// bullet damage, reload, movement speed (7 is the most in one stat, 33 points in all).
const BOT_BUILDS = {
    bullet:    [0, 2, 3, 7, 7, 7, 7, 0],   // Twin / Machine Gun / Flank lines (and any tank not listed below)
    sniper:    [0, 0, 0, 7, 7, 7, 7, 5],
    drone:     [0, 3, 0, 7, 7, 7, 2, 7],
    destroyer: [2, 5, 0, 4, 7, 7, 7, 1],
    rammer:    [5, 7, 7, 0, 0, 0, 7, 7]
};
const BOT_BUILD_OF = {
    'Sniper': 'sniper', 'Assassin': 'sniper', 'Ranger': 'sniper', 'Hunter': 'sniper', 'Predator': 'sniper',
    'Overseer': 'drone', 'Overlord': 'drone', 'Necromancer': 'drone', 'Manager': 'drone',
    'Destroyer': 'destroyer', 'Hybrid': 'destroyer', 'Annihilator': 'destroyer',
    'Tri-angle': 'rammer', 'Booster': 'rammer', 'Fighter': 'rammer'
};

// ---------------------------------------------------------------- COLLISIONS (tanks, bots and shapes pushing each other)
const COLLIDE_CORRECT = 0.6;        // share of an overlap removed in the tick it is found (1 = all at once; less = calmer piles)
const COLLIDE_SLOP = 0.5;           // overlap (px) left alone, so bodies pressed together stay in contact
const COLLIDE_BOUNCE = 0.25;        // 0 = they stop dead on impact, 1 = perfectly elastic
const SHAPE_DENSITY = { square: 1, triangle: 1, pentagon: 1.6, hexagon: 3 };   // heavier shapes are harder to push

// ---------------------------------------------------------------- POWERUPS
const POWERUP_SPAWN_CHANCE = 1 / 150;      // chance that a destroyed shape drops a powerup
const POWERUP_DURATION = 30000;
const POWERUP_HEAL_AMOUNT = 25;            // health given by every pickup
const MAX_HEALTH_POWERUP_MULTIPLIER = 1.5;
const POWERUP_TYPES = ['movementSpeed', 'reload', 'damage', 'fov', 'bulletSpeed', 'forceField', 'maxHealth', 'healthRegen'];

// ---------------------------------------------------------------- SANDBOX ROOMS (private arenas from the mode list)
const SANDBOX_DEFAULTS = { size: 2000, shapeCount: 40, botCount: 0, shapeRespawn: true };
const SANDBOX_LIMITS = { minSize: 800, maxSize: 8000, shapes: 400, bots: 20 };
const SANDBOX_LEVEL_TICKS = 5;             // holding K: one level every 5 ticks
const SANDBOX_EMPTY_MS = 60 * 1000;        // an empty sandbox is kept this long (a refresh or the party link still works)
const SANDBOX_MAX_ROOMS = 200;

// ---------------------------------------------------------------- ACHIEVEMENTS & BOUNTIES
// Four tiers each. A tier pays its reward in coins once.
const ACH_TIERS = [
    { key: 'bronze', name: 'Bronze', reward: 100 },
    { key: 'silver', name: 'Silver', reward: 300 },
    { key: 'gold', name: 'Gold', reward: 1000 },
    { key: 'diamond', name: 'Diamond', reward: 3000 }
];
// goals: the target for Bronze, Silver, Gold and Diamond. desc: {n} is replaced by the target (unit 'time' = ms).
// Keep the ids: progress is stored under them. To add one, its progress has to be counted in server.js (achSync).
const ACHIEVEMENTS = [
    { id: 'millionaire_hunter', name: 'Bounty Hunter', badge: 'millionaire', goals: [500000, 1000000, 2500000, 5000000], desc: 'Destroy a player with {n}+ score' },
    { id: 'tank_destroyer', name: 'Tank Destroyer', badge: 'destroyer', goals: [25, 100, 500, 2500], desc: 'Destroy {n} tanks' },
    { id: 'killing_spree', name: 'Killing Spree', badge: 'spree', goals: [5, 10, 20, 40], desc: 'Destroy {n} tanks in one run' },
    { id: 'unstoppable', name: 'Unstoppable', badge: 'fire', goals: [300000, 1000000, 2500000, 5000000], desc: 'Reach {n} score' },
    { id: 'survivor', name: 'Survivor', badge: 'shield', goals: [120000, 600000, 1800000, 3600000], desc: 'Stay alive for {n}', unit: 'time' },
    { id: 'shape_hunter', name: 'Polygon Hunter', badge: 'shapes', goals: [300, 2000, 10000, 50000], desc: 'Destroy {n} shapes' },
    { id: 'veteran', name: 'Veteran', badge: 'veteran', goals: [10, 50, 200, 1000], desc: 'Play {n} games' },
    { id: 'big_earner', name: 'Big Earner', badge: 'coins', goals: [1000, 10000, 100000, 1000000], desc: 'Earn {n} coins from games' }
];
// Bounty: destroying a tank with BOUNTY_MIN score or more pays 1 coin per BOUNTY_PER_COIN of its score.
const BOUNTY_MIN = 1000000;
const BOUNTY_PER_COIN = 2000;

// ---------------------------------------------------------------- SHOP (name colours)
//   '#rrggbb'           a plain colour        (Classic)
//   'gr:rrggbb-rrggbb'  a two-tone gradient   (Exotic)
//   'fx:<name>'         an animated name      (Subscriber: included with the subscription, not for sale; the client
//                                              draws these from public/ui.css, .nm-fx-<name>)
const SHOP_ITEMS = {
    colors: [
        { id: '#ff0000', name: 'Red', cost: 5000, tier: 'classic' },
        { id: '#ff8c1a', name: 'Orange', cost: 5000, tier: 'classic' },
        { id: '#00e5ff', name: 'Cyan', cost: 5000, tier: 'classic' },
        { id: '#a259ff', name: 'Purple', cost: 5000, tier: 'classic' },
        { id: '#ff00ff', name: 'Pink', cost: 5000, tier: 'classic' },
        { id: 'gr:ffd84d-ff7a00', name: 'Solar Flare', cost: 12500, tier: 'exotic' },
        { id: 'gr:ffb7d5-ff5e9a', name: 'Sakura', cost: 12500, tier: 'exotic' },
        { id: 'gr:7dffcf-00b3ff', name: 'Glacier', cost: 12500, tier: 'exotic' },
        { id: 'gr:c77dff-5a3cff', name: 'Amethyst', cost: 12500, tier: 'exotic' },
        { id: 'gr:ff7a59-ff2d6f', name: 'Sunset', cost: 12500, tier: 'exotic' },
        { id: 'gr:b6ff2e-00c853', name: 'Toxic', cost: 12500, tier: 'exotic' },
        { id: 'gr:ff3b3b-8b0000', name: 'Blood Moon', cost: 12500, tier: 'exotic' },
        { id: 'gr:e6edf3-8fa3b5', name: 'Chrome', cost: 12500, tier: 'exotic' },
        { id: 'gr:3dd5ff-3d6bff', name: 'Deep Sea', cost: 12500, tier: 'exotic' },
        { id: 'gr:fff27a-c8a400', name: 'Royal Gold', cost: 12500, tier: 'exotic' },
        { id: 'fx:rainbow', name: 'Rainbow', cost: 0, tier: 'animated', sub: true },
        { id: 'fx:gold', name: 'Golden Shine', cost: 0, tier: 'animated', sub: true },
        { id: 'fx:neon', name: 'Neon Pulse', cost: 0, tier: 'animated', sub: true },
        { id: 'fx:fire', name: 'Inferno', cost: 0, tier: 'animated', sub: true },
        { id: 'fx:galaxy', name: 'Galaxy', cost: 0, tier: 'animated', sub: true },
        { id: 'fx:frost', name: 'Frostbite', cost: 0, tier: 'animated', sub: true }
    ]
};
// Name colours taken out of the shop: owners get the price back in coins (once, when the hub starts), and anyone
// wearing one goes back to white. Yellow, Green and Blue were too harsh or hard to read on the arena.
const REMOVED_COLORS = { '#ffff00': 5000, '#00ff00': 5000, '#0000ff': 5000 };

// ---------------------------------------------------------------- ANTICHEAT (starting values; the admin panel's
// Anticheat page can change them and keeps its own copy in the database)
// mode: 'enforce' (warn / kick / ban) or 'watch' (only record cases). warn / kick / ban: suspicion scores (0–100).
const AC_DEFAULT_CFG = { mode: 'enforce', ai: true, aiPerHour: 600, warn: 35, kick: 60, ban: 90, wipeAfterBans: 2, exemptStaff: true };

// ---------------------------------------------------------------- DISCORD BOT
const BACKUP_INTERVAL = 1000 * 60 * 60 * 12;            // database backup posted every 12 hours
const BACKUP_CHANNEL_ID = '1513631360450035753';
const LEADERBOARD_CHANNEL_ID = '1470498877168812062';

module.exports = {
    WORLD_SIZE, BASE_SIZE, VIEW_DISTANCE, TICK_RATE, GAME_SPEED, DEFAULT_SHAPE_COUNT, DEFAULT_BOT_COUNT, ROOM_DEFAULTS,
    MAX_LEVEL, MAX_STAT_POINTS, LEVEL_REQUIREMENTS,
    RELOAD_SLOWEST, RELOAD_FASTEST, RELOAD_SCALE, TANK_FOV, SCOPE_DIST,
    BOT_SPAWN_SHIELD_MS, PLAYER_SPAWN_SHIELD_MS, SHIELD_GRACE_MS,
    BOT_TANK_UPGRADE_MS, BOT_STAT_UPGRADE_MS, BOT_BUILDS, BOT_BUILD_OF,
    COLLIDE_CORRECT, COLLIDE_SLOP, COLLIDE_BOUNCE, SHAPE_DENSITY,
    POWERUP_SPAWN_CHANCE, POWERUP_DURATION, POWERUP_HEAL_AMOUNT, MAX_HEALTH_POWERUP_MULTIPLIER, POWERUP_TYPES,
    SANDBOX_DEFAULTS, SANDBOX_LIMITS, SANDBOX_LEVEL_TICKS, SANDBOX_EMPTY_MS, SANDBOX_MAX_ROOMS,
    ACH_TIERS, ACHIEVEMENTS, BOUNTY_MIN, BOUNTY_PER_COIN,
    SHOP_ITEMS, REMOVED_COLORS, AC_DEFAULT_CFG,
    BACKUP_INTERVAL, BACKUP_CHANNEL_ID, LEADERBOARD_CHANNEL_ID
};
