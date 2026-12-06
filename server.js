// =====================================================================================================================
// DITANKS SERVER
// One file runs the website, the arenas, World Mode, the anticheat and the Discord bot. To find a part, search for its
// banner, e.g. "===== ROOMS". Most numbers you'd want to tweak are NOT in this file:
//   game/settings.js   arena size, levels, reload, bots, collisions, powerups, sandbox rooms, achievements, bounties,
//                      shop prices, anticheat thresholds, Discord channels
//   game/tanks.js      every tank's barrels, the upgrade tree and the World Mode garage
//   game/icons.js      the built-in SVG icons of the menus and HUD
//   profanity.js       the name filter             ·  assets.js   compression of the files in public/
//   public/            the game page (index.html, client.js, ui.js, ui.css)  ·  admin.html   the admin panel
//
// Sections, in order:
//   DATABASE WORKER .............. the SQLite thread: tables and every database operation (ops)
//   BINARY WIRE FORMAT ........... the compact message encoding shared with client.js
//   DEPLOY TARGET / REGIONS ...... local, Railway or VPS; hub and region servers
//   DATABASE ..................... the game thread's side of the database, the in-memory account cache (Users)
//   GAME SETTINGS ................ the names imported from game/settings.js
//   LEVELS / BOT UPGRADES / SPAWN SHIELD & COLLISIONS / SANDBOX MODE / SANDBOX ROOMS
//   GAME DATA / ACHIEVEMENTS / WORLD MODE: TANK GARAGE / GAME CONFIG / SHOP
//   ADS / REGIONS: hub <-> region servers / MIDDLEWARE / STAFF ROLES / GAME ICONS
//   ANTICHEAT .................... Aegis (client integrity, Aegis Vision picture checks) and Sentinel (behaviour)
//   ROUTING / LEGAL PAGES / LEADERBOARD API / ADMIN API
//   HTTP & WEBSOCKET SERVER
//   GAME CLASSES / MAZE / GLOBAL LEADERBOARD / ROOMS / GAME LOGIC / GAME TICK ...... the arenas
//   PERSISTENT WORLD MODE ........ the open world: cities, flights, jobs, shops, interiors, traffic
//   WEBSOCKET CONNECTION HANDLER / BROADCAST INTERVAL ...... players joining, messages, snapshots
//   DISCORD BOT / STARTUP & SHUTDOWN
// =====================================================================================================================

// ===================== DATABASE WORKER =====================
// This same file is started a second time as a worker thread (role 'db'). That worker owns the only SQLite connection;
// the game thread never touches the database (see the DATABASE section below for the main-thread side).
const __wt = require('worker_threads');
if (!__wt.isMainThread && __wt.workerData && __wt.workerData.role === 'db') { runDbWorker(__wt.workerData); return; }
// ...and a third time (role 'vision') for the anticheat's picture analysis, so a snapshot never slows a game tick
if (!__wt.isMainThread && __wt.workerData && __wt.workerData.role === 'vision') { runVisionWorker(); return; }
function runVisionWorker() {
    const { parentPort } = require('worker_threads');
    const L = aegisVisionLib();
    parentPort.on('message', m => {
        let out; try { out = { id: m.id, res: L.analyze(m.job) }; } catch (e) { out = { id: m.id, err: String((e && e.message) || e).slice(0, 200) }; }
        parentPort.postMessage(out);
    });
}
function runDbWorker(cfg) {
    const { parentPort } = require('worker_threads');
    const Database = require('better-sqlite3');
    const fs = require('fs'), path = require('path');
    let db = null, stmts = new Map();
    // Regions: the hub's database also holds every other region's own world. Those regions use the same SQL; their
    // world tables (and their settings in bot_config / lobby_configs) get a suffix: world_players_na, bot_config_na…
    const REGION_TABLES = ['world_meta', 'world_players', 'world_houses', 'world_companies', 'lobby_configs', 'bot_config'];
    const RG_RE = new RegExp('\\b(' + REGION_TABLES.join('|') + ')\\b', 'g'), RG_TEST = new RegExp('\\b(' + REGION_TABLES.join('|') + ')\\b');
    let RG = '';                                     // the region the current message belongs to ('' = the hub's own)
    const regionsReady = new Set();
    const rw = (sql, rg) => sql.replace(RG_RE, '$1_' + rg);
    const st = sql => { const key = RG ? RG + '|' + sql : sql; let s = stmts.get(key); if (!s) { s = db.prepare(RG ? rw(sql, RG) : sql); stmts.set(key, s); } return s; };
    const tryRun = sql => { try { db.prepare(sql).run(); return true; } catch (err) { if (!/duplicate column/i.test(String(err.message))) throw err; return false; } };
    function open() {
        db = new Database(cfg.dbPath); stmts = new Map();
        try { db.pragma('journal_mode = WAL'); db.pragma('synchronous = NORMAL'); } catch (e) { console.error('[DB] WAL not available:', e.message); }
        db.pragma('busy_timeout = 5000');
        schema(); regionsReady.clear();
    }
    let SCHEMA = '', MIGRATIONS = [];
    // a region's own copies of the world tables (created the first time that region talks to the hub)
    function schemaRegion(rg) {
        if (regionsReady.has(rg)) return;
        for (const q of SCHEMA.split(';').map(x => x.trim()).filter(x => x && RG_TEST.test(x))) db.exec(rw(q, rg));
        for (const q of MIGRATIONS) if (RG_TEST.test(q)) tryRun(rw(q, rg));
        regionsReady.add(rg);
    }
    function schema() {
        db.exec(SCHEMA = `
            CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT, pfp TEXT, provider TEXT, coins INTEGER DEFAULT 0, unlocked_colors TEXT DEFAULT '["#ffffff"]', selected_color TEXT DEFAULT '#ffffff', session_token TEXT);
            CREATE TABLE IF NOT EXISTS world_meta (id INTEGER PRIMARY KEY CHECK(id=1), seed INTEGER NOT NULL, created_at INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS world_players (user_id TEXT PRIMARY KEY, x REAL NOT NULL DEFAULT 0, y REAL NOT NULL DEFAULT 0, upgrades TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL DEFAULT 0, owned_car TEXT, session_coins INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS world_houses (id TEXT PRIMARY KEY, owner_id TEXT, price INTEGER NOT NULL, x REAL NOT NULL, y REAL NOT NULL, purchased_at INTEGER, last_seen INTEGER);
            CREATE TABLE IF NOT EXISTS world_companies (id TEXT PRIMARY KEY, xp INTEGER NOT NULL DEFAULT 0, level INTEGER NOT NULL DEFAULT 1);
            CREATE TABLE IF NOT EXISTS bot_config (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS banned_ips_v2 (ip_hash TEXT PRIMARY KEY, timestamp INTEGER, reason TEXT);
            CREATE TABLE IF NOT EXISTS changelogs (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, description TEXT, markdown TEXT, date INTEGER, sort_order INTEGER);
            CREATE TABLE IF NOT EXISTS achievements_v2 (id TEXT PRIMARY KEY, name TEXT, description TEXT, badge TEXT);
            CREATE TABLE IF NOT EXISTS lobby_configs (room_id TEXT PRIMARY KEY, config TEXT);
            CREATE TABLE IF NOT EXISTS ui_icons (name TEXT PRIMARY KEY, mime TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER, updated_by TEXT);
            CREATE TABLE IF NOT EXISTS user_achievements_v2 (user_id TEXT, achievement_id TEXT, unlocked_at INTEGER, PRIMARY KEY (user_id, achievement_id));
            CREATE TABLE IF NOT EXISTS ach_progress (user_id TEXT, achievement_id TEXT, value INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, achievement_id));
            CREATE TABLE IF NOT EXISTS leaderboard_scores (id INTEGER PRIMARY KEY AUTOINCREMENT, mode TEXT NOT NULL, score INTEGER NOT NULL, tank TEXT, pos_x REAL, pos_y REAL,
                scorer_name TEXT, scorer_is_bot INTEGER DEFAULT 0, scorer_account_id TEXT, scorer_account_name TEXT,
                killer_name TEXT, killer_is_bot INTEGER DEFAULT 0, killer_account_id TEXT, killer_account_name TEXT, created_at INTEGER);
            CREATE INDEX IF NOT EXISTS idx_leaderboard_mode_score ON leaderboard_scores(mode, score DESC);
            CREATE INDEX IF NOT EXISTS idx_leaderboard_mode_tank ON leaderboard_scores(mode, tank, score DESC);
            CREATE TABLE IF NOT EXISTS ac_cases (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, region TEXT, officer TEXT, user_id TEXT, username TEXT, ip_hash TEXT, device TEXT,
                score INTEGER, risk INTEGER, signals TEXT, action TEXT, until INTEGER, status TEXT, evidence TEXT, backup TEXT);
            CREATE INDEX IF NOT EXISTS idx_ac_cases_user ON ac_cases(user_id, at);
            CREATE TABLE IF NOT EXISTS ac_bans (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, ip_hash TEXT, device TEXT, until INTEGER, reason TEXT, officer TEXT,
                case_id INTEGER, at INTEGER, lifted INTEGER DEFAULT 0, ip_until INTEGER);
            CREATE TABLE IF NOT EXISTS ac_ipintel (ip TEXT PRIMARY KEY, data TEXT, at INTEGER);
            CREATE TABLE IF NOT EXISTS ac_config (k TEXT PRIMARY KEY, v TEXT);
            CREATE TABLE IF NOT EXISTS user_stats (user_id TEXT PRIMARY KEY, games INTEGER NOT NULL DEFAULT 0, kills INTEGER NOT NULL DEFAULT 0, deaths INTEGER NOT NULL DEFAULT 0,
                play_ms INTEGER NOT NULL DEFAULT 0, total_score INTEGER NOT NULL DEFAULT 0, best_score INTEGER NOT NULL DEFAULT 0, best_tank TEXT, best_level INTEGER NOT NULL DEFAULT 0,
                shapes INTEGER NOT NULL DEFAULT 0, coins_earned INTEGER NOT NULL DEFAULT 0, longest_ms INTEGER NOT NULL DEFAULT 0, best_kills INTEGER NOT NULL DEFAULT 0,
                tanks TEXT NOT NULL DEFAULT '{}', modes TEXT NOT NULL DEFAULT '{}', first_at INTEGER, updated_at INTEGER);
            CREATE TABLE IF NOT EXISTS friends (user_id TEXT NOT NULL, friend_id TEXT NOT NULL, since INTEGER, PRIMARY KEY (user_id, friend_id));
        `);
        // Migrations run after every CREATE TABLE above, since they ALTER tables that must already exist.
        for (const q of MIGRATIONS = [
            `ALTER TABLE changelogs ADD COLUMN type TEXT DEFAULT 'changelog'`, `ALTER TABLE changelogs ADD COLUMN estimated_end INTEGER`,
            `ALTER TABLE users ADD COLUMN high_score INTEGER DEFAULT 0`, `ALTER TABLE users ADD COLUMN kills INTEGER DEFAULT 0`,
            `ALTER TABLE users ADD COLUMN sub_until INTEGER DEFAULT 0`,
            `ALTER TABLE users ADD COLUMN unlocked_skins TEXT DEFAULT '[]'`, `ALTER TABLE users ADD COLUMN selected_skin TEXT DEFAULT ''`,
            // friends & profiles: the code in a player's friend link, their privacy settings (social) and their profile card
            `ALTER TABLE users ADD COLUMN friend_code TEXT`, `ALTER TABLE users ADD COLUMN social TEXT DEFAULT '{}'`, `ALTER TABLE users ADD COLUMN card TEXT DEFAULT '{}'`,
            `ALTER TABLE users ADD COLUMN badges TEXT DEFAULT '[]'`,
            `ALTER TABLE users ADD COLUMN card_items TEXT DEFAULT '[]'`,   // profile frames and avatar decorations bought with coins   // badges staff gave the account (owner, developer, tester, beta)
            'ALTER TABLE world_meta ADD COLUMN layout_version INTEGER NOT NULL DEFAULT 1',
            ...['session_coins INTEGER NOT NULL DEFAULT 0', 'score REAL NOT NULL DEFAULT 0', 'level INTEGER NOT NULL DEFAULT 1', "tank_type TEXT NOT NULL DEFAULT 'Basic'",
                'stat_points INTEGER NOT NULL DEFAULT 0', 'car_x REAL', 'car_y REAL', 'car_a REAL', 'job TEXT', 'job_last INTEGER NOT NULL DEFAULT 0', 'play_ms INTEGER NOT NULL DEFAULT 0',
                'job_cd INTEGER NOT NULL DEFAULT 0', 'car_fuel REAL', 'souv TEXT', 'stay_bid INTEGER', 'stay_until INTEGER', 'job_tasks INTEGER NOT NULL DEFAULT 0'].map(c => 'ALTER TABLE world_players ADD COLUMN ' + c)
        ]) { if (tryRun(q)) console.log(`[Database] Migration successful: ${q}`); }
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_friend_code ON users (friend_code); CREATE INDEX IF NOT EXISTS friends_by_friend ON friends (friend_id);');
    }
    const LB_INSERT = `INSERT INTO leaderboard_scores (mode, score, tank, pos_x, pos_y, scorer_name, scorer_is_bot, scorer_account_id, scorer_account_name,
        killer_name, killer_is_bot, killer_account_id, killer_account_name, created_at)
        VALUES (@mode, @score, @tank, @pos_x, @pos_y, @scorer_name, @scorer_is_bot, @scorer_account_id, @scorer_account_name,
        @killer_name, @killer_is_bot, @killer_account_id, @killer_account_name, @created_at)`;
    const OPS = {
        // rows: one per tier (see ACH_ROWS). legacy: the old single-tier unlocks, turned into progress once.
        seedAchievements({ rows, legacy }) {
            db.transaction(() => {
                const s = st('INSERT OR REPLACE INTO achievements_v2 (id, name, description, badge) VALUES (?, ?, ?, ?)');
                for (const a of rows) s.run(a.id, a.name, a.description, a.badge);
                const ids = rows.map(a => a.id), qs = ids.map(() => '?').join(',');
                if (!st("SELECT v FROM ac_config WHERE k = 'ach_tiers_v1'").get()) {
                    for (const [id, v] of Object.entries(legacy || {}))
                        st(`INSERT INTO ach_progress (user_id, achievement_id, value) SELECT user_id, ?, ? FROM user_achievements_v2 WHERE achievement_id = ?
                            ON CONFLICT(user_id, achievement_id) DO UPDATE SET value = MAX(value, excluded.value)`).run(id, v, id);
                    // the old unlocks are taken back and earned again from that progress, so their tiers pay out like new ones
                    const lk = Object.keys(legacy || {});
                    if (lk.length) db.prepare(`DELETE FROM user_achievements_v2 WHERE achievement_id IN (${lk.map(() => '?').join(',')})`).run(...lk);
                    st("INSERT OR REPLACE INTO ac_config (k, v) VALUES ('ach_tiers_v1', ?)").run(String(Date.now()));
                }
                // achievements that no longer exist (the old level ones) go, with their unlocks
                db.prepare(`DELETE FROM user_achievements_v2 WHERE achievement_id NOT IN (${qs})`).run(...ids);
                db.prepare(`DELETE FROM achievements_v2 WHERE id NOT IN (${qs})`).run(...ids);
            })();
            return true;
        },
        // Works out a player's progress on every achievement (from their statistics, plus ach_progress for what the
        // statistics don't hold) and unlocks every tier now reached. bump first raises one ach_progress value (add: count
        // up, otherwise keep the highest). Returns the tiers newly unlocked ({ a, t }) and the progress values.
        achSync({ u, defs, bump }) {
            return db.transaction(() => {
                if (bump && bump.a && Number.isFinite(bump.v))
                    st(`INSERT INTO ach_progress (user_id, achievement_id, value) VALUES (?, ?, ?) ON CONFLICT(user_id, achievement_id) DO UPDATE SET value = `
                        + (bump.add ? 'value + excluded.value' : 'MAX(value, excluded.value)')).run(u, bump.a, Math.floor(bump.v));
                const us = st('SELECT kills, high_score FROM users WHERE id = ?').get(u); if (!us) return null;
                const ss = st('SELECT games, shapes, coins_earned, best_score, longest_ms, best_kills FROM user_stats WHERE user_id = ?').get(u) || {};
                const pr = {}; for (const r of st('SELECT achievement_id, value FROM ach_progress WHERE user_id = ?').all(u)) pr[r.achievement_id] = r.value;
                const base = { tank_destroyer: us.kills || 0, unstoppable: Math.max(us.high_score || 0, ss.best_score || 0), survivor: ss.longest_ms || 0, killing_spree: ss.best_kills || 0,
                    shape_hunter: ss.shapes || 0, veteran: ss.games || 0, big_earner: ss.coins_earned || 0 };
                const have = new Set(st('SELECT achievement_id FROM user_achievements_v2 WHERE user_id = ?').all(u).map(r => r.achievement_id));
                const ins = st('INSERT OR IGNORE INTO user_achievements_v2 (user_id, achievement_id, unlocked_at) VALUES (?, ?, ?)');
                const unlocked = [], progress = {}, now = Date.now();
                for (const d of defs || []) {
                    const v = Math.max(base[d.id] || 0, pr[d.id] || 0); progress[d.id] = v;
                    d.goals.forEach((g, t) => { const rid = t ? d.id + '#' + (t + 1) : d.id; if (v >= g && !have.has(rid) && ins.run(u, rid, now + t).changes) unlocked.push({ a: d.id, t }); });
                }
                return { unlocked, progress };
            })();
        },
        // World Mode autosave (one transaction per player)
        worldSave(d) {
            db.transaction(() => {
                st(`INSERT INTO world_players(user_id,x,y,upgrades,updated_at,last_seen,owned_car,session_coins,score,level,tank_type,stat_points,car_x,car_y,car_a,job,job_last,play_ms,job_cd)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(user_id) DO UPDATE SET x=excluded.x,y=excluded.y,upgrades=excluded.upgrades,updated_at=excluded.updated_at,last_seen=excluded.last_seen,owned_car=excluded.owned_car,
                    session_coins=excluded.session_coins,score=excluded.score,level=excluded.level,tank_type=excluded.tank_type,stat_points=excluded.stat_points,car_x=excluded.car_x,car_y=excluded.car_y,car_a=excluded.car_a,
                    job=excluded.job,job_last=excluded.job_last,play_ms=excluded.play_ms,job_cd=excluded.job_cd`).run(d.userId, d.x, d.y, d.upgrades, d.now, d.now, d.car, d.sessionCoins,
                    d.score, d.level, d.tankType, d.statPoints, d.carX, d.carY, d.carA, d.job, d.jobLast, d.playMs, d.jobCd);
                st('UPDATE world_players SET car_fuel=?, souv=?, stay_bid=?, stay_until=?, job_tasks=? WHERE user_id=?').run(d.fuel, d.souv, d.stayBid, d.stayUntil, d.jobTasks, d.userId);
                st('UPDATE world_houses SET last_seen=? WHERE owner_id=?').run(d.now, d.userId);
            })();
            return true;
        },
        // One finished game (death or leaving) added to the account's statistics. Returns the new totals.
        statsRecord(d) {
            return db.transaction(() => {
                const old = st('SELECT tanks, modes FROM user_stats WHERE user_id = ?').get(d.u);
                let tanks = {}, modes = {};
                try { tanks = JSON.parse((old && old.tanks) || '{}'); } catch (e) { }
                try { modes = JSON.parse((old && old.modes) || '{}'); } catch (e) { }
                const t = tanks[d.tank] || { g: 0, b: 0, k: 0 }; t.g++; t.b = Math.max(t.b, d.score); t.k += d.kills; tanks[d.tank] = t;
                const m = modes[d.mode] || { g: 0, b: 0, k: 0 }; m.g++; m.b = Math.max(m.b, d.score); m.k += d.kills; modes[d.mode] = m;
                st(`INSERT INTO user_stats (user_id, games, kills, deaths, play_ms, total_score, best_score, best_tank, best_level, shapes, coins_earned, longest_ms, best_kills, tanks, modes, first_at, updated_at)
                    VALUES (@u, 1, @kills, @death, @ms, @score, @score, @tank, @level, @shapes, @coins, @ms, @kills, @tanks, @modes, @now, @now)
                    ON CONFLICT(user_id) DO UPDATE SET games = games + 1, kills = kills + excluded.kills, deaths = deaths + excluded.deaths, play_ms = play_ms + excluded.play_ms,
                    total_score = total_score + excluded.total_score, best_tank = CASE WHEN excluded.best_score > best_score THEN excluded.best_tank ELSE best_tank END,
                    best_score = MAX(best_score, excluded.best_score), best_level = MAX(best_level, excluded.best_level), shapes = shapes + excluded.shapes,
                    coins_earned = coins_earned + excluded.coins_earned, longest_ms = MAX(longest_ms, excluded.longest_ms), best_kills = MAX(best_kills, excluded.best_kills),
                    tanks = excluded.tanks, modes = excluded.modes, updated_at = excluded.updated_at`)
                    .run({ u: d.u, kills: d.kills, death: d.died ? 1 : 0, ms: d.ms, score: d.score, tank: d.tank, level: d.level, shapes: d.shapes, coins: d.coins, tanks: JSON.stringify(tanks), modes: JSON.stringify(modes), now: Date.now() });
                return st('SELECT games, kills, deaths, shapes, coins_earned, best_score FROM user_stats WHERE user_id = ?').get(d.u);
            })();
        },
        // Global per-mode leaderboard: insert if it makes the top `limit`, prune, report the new cut-off score.
        // Keeps, per mode: the top `limit` scores of players and of bots (so "players only" still has a full board), and
        // the top `tankLimit` per tank for each (so the board can be filtered by tank). Returns the scores a new entry
        // of the same kind must beat to be kept: { p: lowest of its player/bot board, t: lowest of its tank board }.
        lbRecord(d) {
            return db.transaction(() => {
                const L = d.limit, T = d.tankLimit, bot = d.row.scorer_is_bot ? 1 : 0, tank = d.row.tank || '';
                const cuts = () => {
                    const p = st('SELECT score FROM leaderboard_scores WHERE mode = ? AND scorer_is_bot = ? ORDER BY score DESC LIMIT 1 OFFSET ?').get(d.mode, bot, L - 1);
                    const t = st("SELECT score FROM leaderboard_scores WHERE mode = ? AND scorer_is_bot = ? AND IFNULL(tank, '') = ? ORDER BY score DESC LIMIT 1 OFFSET ?").get(d.mode, bot, tank, T - 1);
                    return { p: p ? p.score : null, t: t ? t.score : null };
                };
                const c0 = cuts();
                if (c0.p != null && d.row.score <= c0.p && c0.t != null && d.row.score <= c0.t) return c0;
                const nm = id => id ? st('SELECT id, username FROM users WHERE id = ?').get(id) || null : null, s = nm(d.scorerId), k = nm(d.killerId);
                st(LB_INSERT).run({ ...d.row, scorer_account_id: s ? s.id : null, scorer_account_name: s ? s.username : null, killer_account_id: k ? k.id : null, killer_account_name: k ? k.username : null });
                st(`DELETE FROM leaderboard_scores WHERE mode = ? AND id NOT IN (SELECT id FROM (
                        SELECT id, ROW_NUMBER() OVER (PARTITION BY scorer_is_bot ORDER BY score DESC) AS rp,
                               ROW_NUMBER() OVER (PARTITION BY scorer_is_bot, IFNULL(tank, '') ORDER BY score DESC) AS rt
                        FROM leaderboard_scores WHERE mode = ?) WHERE rp <= ? OR rt <= ?)`).run(d.mode, d.mode, L, T);
                return cuts();
            })();
        },
        // The board for the menu: one mode or all, optionally one tank and/or players only
        lbQuery(d) {
            const where = [], args = [];
            if (d.mode && d.mode !== 'all') { where.push('mode = ?'); args.push(d.mode); }
            if (d.tank) { where.push('tank = ?'); args.push(d.tank); }
            if (d.players) where.push('scorer_is_bot = 0');
            const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
            return {
                rows: st(`SELECT * FROM leaderboard_scores ${w} ORDER BY score DESC LIMIT ?`).all(...args, d.limit),
                tanks: st(`SELECT tank, COUNT(*) AS n, MAX(score) AS best FROM leaderboard_scores ${d.mode && d.mode !== 'all' ? 'WHERE mode = ?' : ''} GROUP BY tank ORDER BY best DESC`).all(...(d.mode && d.mode !== 'all' ? [d.mode] : []))
            };
        },
        // A consistent copy of the live database, zipped, for the Discord backup channel.
        async backup({ folder }) {
            const AdmZip = require('adm-zip');
            fs.mkdirSync(folder, { recursive: true });
            const ts = new Date().toISOString().replace(/[:.]/g, '-'), tmp = path.join(folder, `game-${ts}.db`), zipPath = path.join(folder, `backup-${ts}.zip`);
            await db.backup(tmp);
            const zip = new AdmZip(); zip.addLocalFile(tmp); zip.writeZip(zipPath); fs.unlinkSync(tmp);
            return { zipPath };
        },
        // Replace the live database with the .db inside a backup zip (the only connection is ours, so close, swap, reopen).
        restore({ zipPath, tempFolder }) {
            const AdmZip = require('adm-zip');
            fs.mkdirSync(tempFolder, { recursive: true });
            new AdmZip(zipPath).extractAllTo(tempFolder, true);
            const f = fs.readdirSync(tempFolder).find(n => n.endsWith('.db'));
            if (!f) throw new Error('No .db file found inside zip');
            const src = path.join(tempFolder, f);
            new Database(src, { readonly: true, fileMustExist: true }).close();          // refuse anything SQLite can't open
            db.close();
            for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(cfg.dbPath + ext); } catch (e) { } }
            fs.copyFileSync(src, cfg.dbPath);
            open();
            fs.rmSync(tempFolder, { recursive: true, force: true });
            return true;
        }
    };
    open();
    parentPort.on('message', async m => {
        let res = null, err = null;
        try {
            RG = m.rg && /^[a-z0-9]{1,12}$/.test(m.rg) ? m.rg : '';
            if (RG) schemaRegion(RG);
            switch (m.k) {
                case 'region': res = true; break;
                case 'run': { const r = st(m.sql).run(...(m.p || [])); res = { changes: r.changes, id: Number(r.lastInsertRowid) }; break; }
                case 'get': res = st(m.sql).get(...(m.p || [])) ?? null; break;
                case 'all': res = st(m.sql).all(...(m.p || [])); break;
                case 'tx': res = db.transaction(list => list.map(([sql, p]) => st(sql).run(...(p || [])).changes))(m.list); break;
                case 'op': if (!OPS[m.op]) throw new Error('unknown op ' + m.op); res = await OPS[m.op](m.a); break;
            }
        } catch (e) { err = String(e && e.message || e); if (!m.id) console.error('[DB worker]', m.k, m.op || m.sql, err); }
        if (m.id) parentPort.postMessage({ id: m.id, res, err });
    });
}

require('dotenv').config();//
// ===================== BINARY WIRE FORMAT (shared by server.js and client.js – keep both copies identical) =====================
// Every WebSocket message is binary. Inputs keep their fixed 14-byte layout (first byte 1); everything else is a compact
// self-describing encoding of the same objects that used to be JSON (first byte 0xC5):
//   0x00 null · 0x01 false · 0x02 true · 0x10–0x7F small int 0..111 (one byte) · 0x03 uint varint · 0x04 negative int varint
//   0x05 float32 (only for values that survive it exactly to 7 significant digits) · 0x06 float64 · 0x07 new string (varint length + UTF-8; remembered) · 0x08 repeated string (varint index)
//   0x09 array (varint count + values) · 0x0A object (varint count + key/value pairs; keys are strings, so they are remembered too)
// Repeated keys and values ("type", "entities", "square", a player's name…) cost one or two bytes after their first use.
const DTB_MAGIC = 0xC5;
const DTB = (() => {
    const te = new TextEncoder(), td = new TextDecoder();
    let buf = new Uint8Array(1 << 16), dv = new DataView(buf.buffer), n = 0, strs = new Map();
    const need = k => { if (n + k <= buf.length) return; let m = buf.length * 2; while (m < n + k) m *= 2; const nb = new Uint8Array(m); nb.set(buf.subarray(0, n)); buf = nb; dv = new DataView(buf.buffer); };
    const uv = v => { need(10); while (v >= 128) { buf[n++] = (v % 128) | 128; v = Math.floor(v / 128); } buf[n++] = v; };
    const str = s => {
        const i = strs.get(s); if (i !== undefined) { need(1); buf[n++] = 8; uv(i); return; }
        strs.set(s, strs.size);
        if (s.length < 64 && !/[^\x00-\x7f]/.test(s)) { need(s.length + 6); buf[n++] = 7; uv(s.length); for (let k = 0; k < s.length; k++) buf[n++] = s.charCodeAt(k); return; }
        const b = te.encode(s); need(b.length + 6); buf[n++] = 7; uv(b.length); need(b.length); buf.set(b, n); n += b.length;
    };
    const val = v => {
        if (v === null || v === undefined) { need(1); buf[n++] = 0; return; }
        switch (typeof v) {
            case 'boolean': need(1); buf[n++] = v ? 2 : 1; return;
            case 'number':
                if (Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER) { if (v >= 0 && v < 112) { need(1); buf[n++] = 0x10 + v; } else if (v >= 0) { need(1); buf[n++] = 3; uv(v); } else { need(1); buf[n++] = 4; uv(-v); } return; }
                if (Number.isFinite(v) && +Math.fround(v).toPrecision(7) === v) { need(5); buf[n++] = 5; dv.setFloat32(n, v, true); n += 4; return; }
                if (!Number.isFinite(v)) { need(1); buf[n++] = 0; return; }
                need(9); buf[n++] = 6; dv.setFloat64(n, v, true); n += 8; return;
            case 'string': str(v); return;
            case 'object':
                if (Array.isArray(v)) { need(1); buf[n++] = 9; uv(v.length); for (let i = 0; i < v.length; i++) val(v[i]); return; }
                if (v instanceof Set) return val([...v]);
                if (v instanceof Map) return val([...v]);
                // for..in instead of Object.keys: same output, but no throw-away key array per object (this runs for every
                // entity of every state packet, so the arrays were a large share of the server's garbage)
                { let c = 0; for (const k in v) { const x = v[k]; if (x !== undefined && typeof x !== 'function') c++; } need(1); buf[n++] = 10; uv(c); for (const k in v) { const x = v[k]; if (x === undefined || typeof x === 'function') continue; str(k); val(x); } }
                return;
            default: need(1); buf[n++] = 0;
        }
    };
    function encode(obj) { n = 0; strs.clear(); need(1); buf[n++] = DTB_MAGIC; val(obj); return buf.slice(0, n); }
    function decode(u8) {
        const d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), tab = []; let p = 1;
        const ru = () => { let v = 0, mul = 1, b; do { b = u8[p++]; v += (b & 127) * mul; mul *= 128; } while (b & 128); return v; };
        const rd = () => {
            const t = u8[p++];
            if (t >= 0x10) return t - 0x10;
            switch (t) {
                case 0: return null; case 1: return false; case 2: return true;
                case 3: return ru(); case 4: return -ru();
                case 5: { const v = +d.getFloat32(p, true).toPrecision(7); p += 4; return v; }
                case 6: { const v = d.getFloat64(p, true); p += 8; return v; }
                case 7: { const l = ru(); let s; if (l < 64) { s = ''; let ascii = true; for (let k = 0; k < l; k++) { if (u8[p + k] > 127) { ascii = false; break; } } if (ascii) { for (let k = 0; k < l; k++) s += String.fromCharCode(u8[p + k]); } else s = td.decode(u8.subarray(p, p + l)); } else s = td.decode(u8.subarray(p, p + l)); p += l; tab.push(s); return s; }
                case 8: return tab[ru()];
                case 9: { const l = ru(), a = new Array(l); for (let i = 0; i < l; i++) a[i] = rd(); return a; }
                case 10: { const l = ru(), o = {}; for (let i = 0; i < l; i++) { const k = rd(); o[k] = rd(); } return o; }
            }
            throw new Error('DTB: bad tag ' + t);
        };
        if (u8[0] !== DTB_MAGIC) throw new Error('DTB: bad magic');
        return rd();
    }
    return { encode, decode };
})();
function wsSendObj(sock, obj) { if (sock && sock.readyState === 1) sock.send(DTB.encode(obj)); }

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const os = require('os');
const { Client, GatewayIntentBits, EmbedBuilder } = require('discord.js');
const compression = require('compression');
const { createAssets, folderFiles } = require('./assets');
const Profanity = require('./profanity');
// ===================== SERVER CONFIG =====================
const ServerState = { "gateway": true, "game": true };
const { game: isGame, gateway: isGateway } = ServerState;
// ===================== DEPLOY TARGET: local or Railway =====================
// The one switch for running the same code on your own machine or on Railway. Set DEPLOY_TARGET in .env (or in
// Railway's Variables) to 'local' or 'railway', or change DEPLOY_TARGET_DEFAULT below. 'auto' picks Railway when
// Railway's own variables are present (RAILWAY_ENVIRONMENT / RAILWAY_PROJECT_ID), otherwise local.
const DEPLOY_TARGET_DEFAULT = 'auto';
const DEPLOY_TARGET = (() => {
    const v = String(process.env.DEPLOY_TARGET || DEPLOY_TARGET_DEFAULT).toLowerCase().trim();
    if (v === 'local' || v === 'railway' || v === 'vps') return v;
    return (process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_PROJECT_ID) ? 'railway' : 'local';
})();
const IS_RAILWAY = DEPLOY_TARGET === 'railway';
// 'vps': your own Linux server (Vultr, Akamai/Linode, Hetzner…) behind Caddy, which handles HTTPS – see deploy/README.md.
// Like Railway it trusts the proxy's X-Forwarded-For for players' IPs (Caddy replaces any the player sends) and runs
// the Discord bot; addresses come from BASE_URL (hub) and PUBLIC_URL (every server).
const IS_VPS = DEPLOY_TARGET === 'vps';
const DEPLOY = {
    target: DEPLOY_TARGET,
    // Port: 8000 everywhere, exactly like the original server (the Railway domain is set up to route to port 8000).
    // PORT is deliberately ignored – Railway injects its own PORT, and listening there instead gave 502 Bad Gateway.
    // GAME_PORT overrides it if you ever need a different port.
    port: Number(process.env.GAME_PORT) || 8000,
    host: process.env.GAME_HOST || '0.0.0.0',
    // The public address, used for OAuth redirects. Railway: BASE_URL (as the original Google login used), else the
    // game's domain. Local: LOCAL_BASE_URL, else http://localhost:<port>.
    get baseUrl() {
        if (IS_RAILWAY) return (process.env.BASE_URL || 'https://ditanks.up.railway.app').replace(/\/+$/, '');
        if (IS_VPS) return (process.env.BASE_URL || process.env.PUBLIC_URL || `http://localhost:${this.port}`).replace(/\/+$/, '');
        return (process.env.LOCAL_BASE_URL || `http://localhost:${this.port}`).replace(/\/+$/, '');
    },
    // Discord login on Railway keeps the exact redirect the original code used (the one registered with Discord).
    get discordRedirect() {
        if (IS_RAILWAY) return (process.env.DISCORD_REDIRECT_BASE || 'https://ditanks.up.railway.app').replace(/\/+$/, '') + '/auth/discord/callback';
        return (process.env.DISCORD_REDIRECT_BASE || this.baseUrl).replace(/\/+$/, '') + '/auth/discord/callback';
    },
    // Railway sits behind its proxy, so the player's IP is the first X-Forwarded-For entry. Locally that header could be
    // made up by anyone (ban dodging), so the socket address is used.
    trustProxy: IS_RAILWAY || IS_VPS,
    // Where game.db lives: DB_DIR if set, otherwise the Railway volume attached to this service (Railway sets
    // RAILWAY_VOLUME_MOUNT_PATH by itself), otherwise next to server.js. Anything next to server.js is thrown away on
    // every Railway deploy, so without a volume (or DB_DIR pointing into it) accounts and coins reset each time.
    dbDir: process.env.DB_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname,
    // The Discord bot (slash commands, leaderboard post, 12-hour backups) runs on Railway only by default, so a local
    // copy using the same token doesn't answer every command twice. LOCAL_DISCORD_BOT=true turns it on locally.
    // Staff roles are read over Discord's REST API with the bot token either way, so they work locally too.
    discordBot: (IS_RAILWAY || IS_VPS) ? process.env.DISCORD_BOT !== 'false' : process.env.LOCAL_DISCORD_BOT === 'true'
};
// ===================== REGIONS =====================
// The same code runs as every region. One instance is the HUB: it keeps the only database – every account, coins,
// cosmetics, high scores, bans, icons, changelogs, staff titles – plus the Discord bot and backups, serves the
// website and logins, and tells players which regions exist. Every other instance is a REGION server with its own
// arenas and its own World Mode; it reads and writes the hub's database over HTTPS (its world lives in tables of its
// own, e.g. world_players_na), so accounts and coins are shared and one Discord backup holds everything.
//   Hub (e.g. Europe):          REGION_ID=eu  REGION_NAME=Europe         HUB_KEY=<long random secret>
//   Region (e.g. N. America):   REGION_ID=na  REGION_NAME=North America  HUB_KEY=<same secret>
//                               HUB_URL=https://<hub's domain>   PUBLIC_URL=https://<this server's domain>
// Leave HUB_URL unset on the hub. A region announces itself to the hub every few seconds (no list to keep on the hub).
const REGION = {
    id: String(process.env.REGION_ID || 'eu').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'eu',
    name: process.env.REGION_NAME || 'Europe',
    hubUrl: String(process.env.HUB_URL || '').replace(/\/+$/, ''),
    key: process.env.HUB_KEY || '',
    get publicUrl() {
        const u = process.env.PUBLIC_URL || (IS_RAILWAY && process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : (this.isHub ? DEPLOY.baseUrl : `http://localhost:${DEPLOY.port}`));
        return u.replace(/\/+$/, '');
    }
};
// HUB_URL pointing at this very server (e.g. the same variables pasted into both services) also means "I am the hub".
const hostOf = u => { try { return new URL(/^[a-z]+:\/\//i.test(u) ? u : 'https://' + u).host.toLowerCase(); } catch (e) { return ''; } };
const OWN_HOSTS = new Set([process.env.RAILWAY_PUBLIC_DOMAIN, process.env.RAILWAY_STATIC_URL, process.env.PUBLIC_URL].filter(Boolean).map(hostOf).filter(Boolean));
if (!IS_RAILWAY) for (const h of ['localhost', '127.0.0.1']) OWN_HOSTS.add(`${h}:${DEPLOY.port}`);
REGION.isHub = !REGION.hubUrl || OWN_HOSTS.has(hostOf(REGION.hubUrl));
if (REGION.isHub && REGION.hubUrl) console.log(`[Region] HUB_URL (${REGION.hubUrl}) is this server's own address, so this server is the hub.`);
if (!REGION.isHub && !REGION.key) { console.error('[Region] HUB_URL is set but HUB_KEY is missing – a region server needs the hub\'s secret.'); process.exit(1); }
if (!REGION.isHub) DEPLOY.discordBot = false;                 // only the hub runs the Discord bot (backups, leaderboard)
const hubKeyOk = req => !!REGION.key && req.get('x-hub-key') === REGION.key;
console.log(REGION.isHub ? `[Region] HUB "${REGION.name}" (${REGION.id})` : `[Region] "${REGION.name}" (${REGION.id}) – data hub: ${REGION.hubUrl}`);
const PORT = DEPLOY.port;
const PUBLIC_URL = DEPLOY.baseUrl.replace(/^https?:\/\//, '');
// ===================== DATABASE =====================
// All SQLite work runs on one worker thread (runDbWorker, top of this file), which owns the only connection, so the
// game loop never waits on the disk. The game thread sends queries and gets promises back (DB.get / all / run / tx / op)
// or posts writes it doesn't need to wait for (DB.w / DB.wop). The worker handles messages strictly in order, so a read
// always sees every write sent before it. What the game needs synchronously – accounts of connected players, IP bans,
// house ownership, company levels – lives in memory and is written through.
const dbPath = path.join(DEPLOY.dbDir, 'game.db');
console.log(REGION.isHub ? `[Database] Mounted at: ${dbPath} (worker thread)` : `[Database] using the data hub at ${REGION.hubUrl}`);
if (REGION.isHub) {
    try { fs.mkdirSync(DEPLOY.dbDir, { recursive: true }); } catch (e) { }
    // First start on a new (empty) volume: carry over the database that shipped next to server.js, so the switch to
    // the volume doesn't start from nothing. After that the volume's copy is the only one used.
    const bundled = path.join(__dirname, 'game.db');
    if (path.resolve(DEPLOY.dbDir) !== path.resolve(__dirname) && !fs.existsSync(dbPath) && fs.existsSync(bundled)) {
        try { fs.copyFileSync(bundled, dbPath); console.log(`[Database] New volume: copied ${bundled} to ${dbPath}`); } catch (e) { console.error('[Database] Could not copy the bundled database:', e.message); }
    }
    if (IS_RAILWAY && path.resolve(DEPLOY.dbDir) === path.resolve(__dirname))
        console.warn('[Database] WARNING: no Railway volume found – game.db is stored inside the deploy and is wiped on every deploy. Attach a volume to this service (any mount path, e.g. /data).');
}
let dbWorker = null, dbSeq = 0, shuttingDown = false;
const dbWait = new Map();
function dbStart() {
    dbWorker = new Worker(__filename, { workerData: { role: 'db', dbPath } });
    dbWorker.on('message', m => { const w = dbWait.get(m.id); if (!w) return; dbWait.delete(m.id); if (m.err) w.rej(new Error(m.err)); else w.res(m.res); });
    dbWorker.on('error', err => console.error('[DB] worker error:', err));
    dbWorker.on('exit', code => {
        for (const w of dbWait.values()) w.rej(new Error('database worker stopped')); dbWait.clear();
        if (!shuttingDown) { console.error(`[DB] worker exited (code ${code}) – restarting`); dbStart(); }
    });
}
if (REGION.isHub) dbStart();
function dbAsk(msg) { return new Promise((res, rej) => { const id = ++dbSeq; dbWait.set(id, { res, rej }); msg.id = id; dbWorker.postMessage(msg); }); }
const LocalDB = {
    get: (sql, ...p) => dbAsk({ k: 'get', sql, p }),
    all: (sql, ...p) => dbAsk({ k: 'all', sql, p }),
    run: (sql, ...p) => dbAsk({ k: 'run', sql, p }),
    tx: list => dbAsk({ k: 'tx', list }),                                  // [[sql, params], ...] in one transaction
    op: (op, a) => dbAsk({ k: 'op', op, a }),                              // a named operation (see OPS in the worker)
    w: (sql, ...p) => dbWorker.postMessage({ k: 'run', sql, p }),          // fire and forget; the worker logs failures
    wtx: list => dbWorker.postMessage({ k: 'tx', list }),
    wop: (op, a) => dbWorker.postMessage({ k: 'op', op, a }),
    barrier: () => dbAsk({ k: 'get', sql: 'SELECT 1 AS ok', p: [] })      // resolves once every earlier message is done
};
// A region server's database is the hub's. Calls are queued in order and sent in small batches (one request in flight
// at a time), so reads still see every earlier write. If the hub can't be reached the batch is retried; a read that
// waited more than 30 s fails.
const RemoteDB = (() => {
    let q = [], busy = false, timer = null, backoff = 0, lastErr = 0;
    const url = () => REGION.hubUrl + '/api/hub/db';
    const push = (msg, wait) => new Promise((res, rej) => { q.push({ msg, res, rej, wait, t: Date.now() }); if (!busy && !timer) timer = setTimeout(flush, 6); });
    const quiet = p => { p.catch(() => {}); };
    async function flush() {
        timer = null; if (busy || !q.length) return; busy = true;
        const batch = q.splice(0, 400);
        try {
            const r = await fetch(url(), { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-key': REGION.key },
                body: JSON.stringify({ rg: REGION.id, list: batch.map(b => b.msg) }), signal: AbortSignal.timeout(20000) });
            if (!r.ok) throw new Error('hub answered ' + r.status + ' ' + (await r.text()).slice(0, 160));
            const out = await r.json();
            batch.forEach((b, i) => { const o = out[i] || {}; if (o.err) { if (b.wait) b.rej(new Error(o.err)); else console.error('[HubDB]', o.err, '–', b.msg.sql || b.msg.op || b.msg.k); } else b.res(o.res ?? null); });
            backoff = 0;
        } catch (e) {
            backoff = Math.min(10000, backoff ? backoff * 2 : 500);
            if (Date.now() - lastErr > 10000) { lastErr = Date.now(); console.error(`[HubDB] hub unreachable (${e.message}) – retrying, ${batch.length + q.length} queued`); }
            const now = Date.now(), keep = [];
            for (const b of batch) { if (b.wait && now - b.t > 30000) b.rej(new Error('data hub unreachable')); else keep.push(b); }
            q = keep.concat(q); busy = false; setTimeout(flush, backoff); return;
        }
        busy = false; if (q.length) timer = setTimeout(flush, 0);
    }
    return {
        get: (sql, ...p) => push({ k: 'get', sql, p }, true),
        all: (sql, ...p) => push({ k: 'all', sql, p }, true),
        run: (sql, ...p) => push({ k: 'run', sql, p }, true),
        tx: list => push({ k: 'tx', list }, true),
        op: (op, a) => push({ k: 'op', op, a }, true),
        w: (sql, ...p) => quiet(push({ k: 'run', sql, p }, false)),
        wtx: list => quiet(push({ k: 'tx', list }, false)),
        wop: (op, a) => quiet(push({ k: 'op', op, a }, false)),
        barrier: () => push({ k: 'get', sql: 'SELECT 1 AS ok', p: [] }, true),
        pending: () => q.length
    };
})();
const DB = REGION.isHub ? LocalDB : RemoteDB;
// Wrap async Express handlers so a rejected promise becomes a 500 instead of an unhandled rejection.
const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(err => { console.error('[HTTP]', req.method, req.path, err); if (!res.headersSent) res.status(500).json({ error: 'Internal Server Error' }); });

// ---- accounts: an in-memory copy of every connected player's users row, written through ----
// Coins only ever change by deltas (coins = coins + ?), applied to the copy and the database alike, so the two never
// drift. A row is loaded when a client logs in and kept while any client uses it (plus 10 minutes). Changes made
// while a row is still loading are queued and applied to it when it arrives.
const Users = {
    map: new Map(), loading: new Map(), pend: new Map(), refs: new Map(), idle: new Map(),
    get(id) { return id ? this.map.get(id) || null : null; },
    load(id) {
        if (!id) return Promise.resolve(null);
        if (this.map.has(id)) return Promise.resolve(this.map.get(id));
        if (this.loading.has(id)) return this.loading.get(id);
        const p = DB.get('SELECT * FROM users WHERE id = ?', id).then(row => {
            this.loading.delete(id);
            const q = this.pend.get(id) || []; this.pend.delete(id);
            if (!row) return null;
            for (const f of q) f(row);
            this.map.set(id, row); if (!this.refs.get(id)) this.idle.set(id, Date.now());
            return row;
        }, err => { this.loading.delete(id); this.pend.delete(id); throw err; });
        this.loading.set(id, p); return p;
    },
    async byToken(token) { if (!token) return null; const r = await DB.get('SELECT id FROM users WHERE session_token = ?', String(token)); return r ? this.load(r.id) : null; },
    _apply(id, f) { const r = this.map.get(id); if (r) f(r); else if (this.loading.has(id)) { if (!this.pend.has(id)) this.pend.set(id, []); this.pend.get(id).push(f); } },
    addCoins(id, d) { d = Math.round(d); if (!id || !d) return; this._apply(id, r => { r.coins = (r.coins || 0) + d; }); DB.w('UPDATE users SET coins = coins + ? WHERE id = ?', d, id); },
    set(id, fields) {
        const keys = Object.keys(fields); if (!id || !keys.length) return;
        this._apply(id, r => Object.assign(r, fields));
        DB.w(`UPDATE users SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`, ...keys.map(k => fields[k]), id);
    },
    addKill(id) { this._apply(id, r => { r.kills = (r.kills || 0) + 1; }); DB.w('UPDATE users SET kills = kills + 1 WHERE id = ?', id); },
    forget(id) { this.map.delete(id); this.idle.delete(id); },
    ref(id) { if (!id) return; this.refs.set(id, (this.refs.get(id) || 0) + 1); this.idle.delete(id); },
    unref(id) { if (!id) return; const n = (this.refs.get(id) || 0) - 1; if (n > 0) this.refs.set(id, n); else { this.refs.delete(id); this.idle.set(id, Date.now()); } },
    sweep() { const cut = Date.now() - 10 * 60 * 1000; for (const [id, t] of this.idle) if (t < cut && !this.refs.get(id)) { this.map.delete(id); this.idle.delete(id); } },
    async reloadAll() { const ids = [...this.map.keys()]; this.map.clear(); this.idle.clear(); for (const id of ids) await this.load(id); }
};
setInterval(() => Users.sweep(), 60 * 1000);
const bannedIps = new Set();          // ip hashes, loaded at startup, kept in step with the admin ban / unban routes
// Run fn once the client's login (if any) has been looked up; immediately when nothing is pending.
function afterAuth(client, fn) { if (client.authPending) client.authP.then(() => { if (!client.closed) fn(); }); else fn(); }
// ===================== GAME SETTINGS (game/settings.js) =====================
// Every tunable number – arena, levels, reload, bots, powerups, achievements, shop prices, anticheat thresholds,
// Discord channels – lives in game/settings.js. Edit it there; these names are used throughout this file.
const {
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
} = require('./game/settings');
const { SKINS, SKIN_RARITY, REMOVED_SKINS, isEventSkin, skinCost, skinOnSale } = require('./game/skins');   // tank skins: game/skins.js

// ===================== LEVELS & STAT POINTS =====================
// Stat points (diep.io-style, capped at MAX_STAT_POINTS): one per level from 2 to 27, then at 29 and 30, then only at 33, 36, 39, 42 and 45.
function levelGivesStatPoint(l) { return (l >= 2 && l <= 27) || l === 29 || l === 30 || (l > 30 && l % 3 === 0); }
function statPointsBetween(from, to) { let n = 0; for (let l = from + 1; l <= to; l++) if (levelGivesStatPoint(l)) n++; return n; }
function statsSpent(e) { let n = 0; for (const v of e.stats || []) n += v; return n; }
// Ticks between shots for a reload stat of 0–7 (RELOAD_SLOWEST … RELOAD_FASTEST), before RELOAD_SCALE and the powerup.
const reloadTicks = stat => Math.max(5, RELOAD_SLOWEST - (stat || 0) * (RELOAD_SLOWEST - RELOAD_FASTEST) / 7);

// ===================== BOT UPGRADES =====================
// From the moment they spawn (also while frozen), bots pick their next tank every BOT_TANK_UPGRADE_MS and spend a stat
// point every BOT_STAT_UPGRADE_MS (on separate timers), following BOT_BUILDS for their tank class.
const randBetween = ([a, b]) => a + Math.random() * (b - a);
const botUpgradeGap = () => randBetween(BOT_TANK_UPGRADE_MS);
const botStatGap = () => randBetween(BOT_STAT_UPGRADE_MS);
function botUpgradeStep(bot) {
    const opts = (UPGRADE_TREE[bot.tankType] || []).filter(t => bot.level >= TANK_LEVEL[t]);
    if (opts.length) {
        bot.tankType = opts[Math.floor(Math.random() * opts.length)];
        bot.barrelTimers = [];
        if (bot.room) bot.room.drones = bot.room.drones.filter(d => d.owner !== bot);
        bot.activeDrones = 0;
        return true;
    }
    return false;
}
function botStatStep(bot) {
    if (bot.statPoints > 0 && statsSpent(bot) < MAX_STAT_POINTS) {
        const goal = BOT_BUILDS[BOT_BUILD_OF[bot.tankType] || 'bullet'];
        let best = -1, gap = 0;
        for (let i = 0; i < 8; i++) { const d = goal[i] - bot.stats[i]; if (d > gap && bot.stats[i] < 7) { gap = d; best = i; } }
        if (best < 0) { const free = []; for (let i = 0; i < 8; i++) if (bot.stats[i] < 7) free.push(i); if (free.length) best = free[Math.floor(Math.random() * free.length)]; }
        if (best >= 0) { bot.stats[best]++; bot.statPoints--; return true; }
    }
    return false;
}

// ===================== SPAWN SHIELD & COLLISIONS =====================
function isShielded(e) { return !!(e && e.shieldUntil && e.shieldUntil > Date.now()); }
// mass grows with area; big shapes are dense, so a small tank can't bulldoze a hexagon (but can still nudge it)
function bodyMass(e) { const r = e.radius || 20; return r * r * (SHAPE_DENSITY[e.type] || 1.2); }
function dropShield(e) { if (e && e.shieldUntil) { e.shieldUntil = 0; e.shieldAim = null; } }
// For the first SHIELD_GRACE_MS after spawning, input can't drop the shield: packets sent just before the client
// learned it had respawned still carry the last life's "moved / shooting" state (that dropped it on every respawn).
function giveSpawnShield(e, ms, breakOnInput) { e.shieldFrom = Date.now(); e.shieldUntil = Date.now() + ms; e.shieldBreakOnInput = !!breakOnInput; e.shieldAim = null; if (!breakOnInput) e.frozenUntil = e.shieldUntil; }
const SERVER_LOCATION = process.env.SERVER_LOCATION;

// ===================== SANDBOX MODE =====================
// When enabled, every bot and player is granted SANDBOX_SPAWN_SCORE xp the
// moment they spawn, which (via addXP's normal leveling loop) puts them at
// MAX_LEVEL immediately instead of having to grind for it. Persisted in
// bot_config so it survives restarts, but read from this in-memory
// variable on every spawn so toggling it takes effect immediately.
const SANDBOX_SPAWN_SCORE = LEVEL_REQUIREMENTS[MAX_LEVEL];   // straight to the top level
let sandboxMode = true;
// (was called by the admin config route but never defined, so toggling it from the panel failed)
function setSandboxMode(on) { sandboxMode = !!on; DB.w("INSERT OR REPLACE INTO bot_config (key, value) VALUES ('sandbox_mode', ?)", String(sandboxMode)); }

// ===================== SANDBOX ROOMS =====================
// Not to be confused with `sandboxMode` above. Picking "Sandbox" in the mode list opens a private arena that only its
// creator is in until they share the party link. Everyone spawns at level 1 there (whatever `sandboxMode` says), can hold
// K to level up quickly, and the creator can change the shape cap, bot count and arena size. Nothing earned in a sandbox
// counts: no coins, kills, achievements, high scores or leaderboard entries.
// (sizes, limits and timings: SANDBOX_* in game/settings.js)
// ===================== GAME DATA: bot names, tanks =====================
let BOT_NAMES = [];
try {
    const namesPath = path.join(__dirname, 'names.json');
    if (fs.existsSync(namesPath)) {
        const rawData = JSON.parse(fs.readFileSync(namesPath, 'utf8'));
        BOT_NAMES = Array.isArray(rawData[0]) ? rawData.flat() : rawData; 
    }
} catch (err) {}

const { TANK_SPECS, UPGRADE_TREE, TANK_LEVEL, TANK_PARENTS, WORLD_TANKS } = require('./game/tanks');   // tanks, tree and garage: game/tanks.js
// ===================== ACHIEVEMENTS (the list, goals and rewards: game/settings.js) =====================
// Four tiers each (Bronze, Silver, Gold, Diamond). Each tier is its own unlock (row id: the achievement id for Bronze,
// 'id#2'…'id#4' for the rest) and pays out ACH_TIERS[t].reward coins once.
const ACH_BY_ID = new Map(ACHIEVEMENTS.map(a => [a.id, a]));
const ACH_TOTAL = ACHIEVEMENTS.length * ACH_TIERS.length;
const achRowId = (id, t) => t ? id + '#' + (t + 1) : id;                 // t: 0 = Bronze … 3 = Diamond
function achFmt(a, n) {
    if (a.unit === 'time') { const m = Math.round(n / 60000); return m >= 60 ? (m / 60) + (m === 60 ? ' hour' : ' hours') : m + (m === 1 ? ' minute' : ' minutes'); }
    return n >= 1e6 ? (n / 1e6) + 'M' : n >= 1e4 ? (n / 1e3) + 'k' : n.toLocaleString('en-US');
}
const achTierDesc = (a, t) => t === 0 && a.first ? a.first : a.desc.replace('{n}', achFmt(a, a.goals[t]));
// one row per tier for the achievements_v2 table (names / descriptions for the admin pages and old clients)
const ACH_ROWS = ACHIEVEMENTS.flatMap(a => ACH_TIERS.map((T, t) => ({ id: achRowId(a.id, t), name: `${a.name} (${T.name})`, description: achTierDesc(a, t), badge: a.badge })));
// What older versions unlocked, so players keep at least that tier's worth of progress (one-time migration).
const ACH_LEGACY = { millionaire_hunter: 1000000, tank_destroyer: 100, unstoppable: 1000000, survivor: 900000, killing_spree: 10, shape_hunter: 1000, veteran: 100, big_earner: 100000 };


// ===================== WORLD MODE: TANK GARAGE =====================
// (the garage's tanks, prices and perks are in game/tanks.js)
const NO_FX = Object.freeze({});
function worldFxFor(tankType) { return (WORLD_TANKS[tankType] && WORLD_TANKS[tankType].fx) || NO_FX; }

// ===================== GAME CONFIG (admin panel) =====================
// Kept in memory, persisted in bot_config. maintenance: only the admin may spawn / enter World Mode.
const GameConfig = { maintenance: false, motd: '', coinMul: 1, scoreMul: 1 };
function applyGameConfigRow(k, v) {
    if (k === 'maintenance_mode') GameConfig.maintenance = v === 'true' || v === '1';
    else if (k === 'motd') GameConfig.motd = String(v || '').slice(0, 300);
    else if (k === 'coin_multiplier') { const n = parseFloat(v); GameConfig.coinMul = Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : 1; }
    else if (k === 'world_score_multiplier') { const n = parseFloat(v); GameConfig.scoreMul = Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : 1; }
}

// ===================== SHOP: name colours (the catalogue and prices: SHOP_ITEMS in game/settings.js) =====================
// The id is what's stored and sent to every client as the tank's nameColor. Subscriber colours need users.sub_until in
// the future; grant it with POST /api/admin/accounts/:id/subscription (or the admin panel) until payments are added.
const SHOP_COLOR = new Map(SHOP_ITEMS.colors.map(i => [i.id, i]));
const isSubscriber = user => !!user && (user.sub_until || 0) > Date.now();
// The colour a player's tank actually shows: an animated one only while the subscription runs, never an unknown id
function shownNameColor(user) {
    const c = user && user.selected_color;
    if (!c || c === '#ffffff') return '#ffffff';
    const item = SHOP_COLOR.get(c);
    if (!item) return /^#[0-9a-f]{6}$/i.test(c) ? c : '#ffffff';     // colours from before this catalogue
    return item.sub && !isSubscriber(user) ? '#ffffff' : c;
}
// ---- tank skins (the catalogue: game/skins.js) ----
const SKIN_BY_ID = new Map(SKINS.map(s => [s.id, s]));
function ownedSkins(user) { try { const a = JSON.parse((user && user.unlocked_skins) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
// the skin a player's tank shows: only one they own that still exists
function shownSkin(user) { const id = user && user.selected_skin; return id && SKIN_BY_ID.has(id) && ownedSkins(user).includes(id) ? id : undefined; }
// bots wear one now and then (6% of them; only common and uncommon skins, never an event skin)
const BOT_SKIN_CHANCE = 0.06;
const BOT_SKINS = SKINS.filter(s => !isEventSkin(s) && !s.hidden && ['common', 'uncommon'].includes(s.rarity)).map(s => s.id);
const botSkin = () => (BOT_SKINS.length && Math.random() < BOT_SKIN_CHANCE) ? BOT_SKINS[Math.floor(Math.random() * BOT_SKINS.length)] : undefined;
// Skins taken out of the game (REMOVED_SKINS in game/skins.js): owners get the price back, once per skin.
async function refundRemovedSkins() {
    for (const [id, refund] of Object.entries(REMOVED_SKINS || {})) {
        try {
            const key = 'skin_refund_' + id;
            if (SKIN_BY_ID.has(id) || await DB.get('SELECT v FROM ac_config WHERE k = ?', key)) continue;
            const rows = await DB.all('SELECT id, unlocked_skins, selected_skin FROM users WHERE unlocked_skins LIKE ?', '%"' + id + '"%');
            for (const u of rows) {
                const owned = ownedSkins(u); if (!owned.includes(id)) continue;
                const fields = { unlocked_skins: JSON.stringify(owned.filter(x => x !== id)) };
                if (u.selected_skin === id) fields.selected_skin = '';
                Users.set(u.id, fields); Users.addCoins(u.id, refund);
            }
            await DB.run('INSERT OR REPLACE INTO ac_config (k, v) VALUES (?, ?)', key, String(Date.now()));
            if (rows.length) console.log(`[Shop] Skin "${id}" was removed: refunded ${refund} coins to ${rows.length} player(s)`);
        } catch (err) { console.error('[Shop] refunding a removed skin:', err.message); }
    }
}
// Name colours taken out of the shop (REMOVED_COLORS in game/settings.js): owners get the price back, once per colour.
async function refundRemovedColors() {
    for (const [id, refund] of Object.entries(REMOVED_COLORS || {})) {
        try {
            const key = 'color_refund_' + id;
            if (SHOP_COLOR.has(id) || await DB.get('SELECT v FROM ac_config WHERE k = ?', key)) continue;
            const rows = await DB.all('SELECT id, unlocked_colors, selected_color FROM users WHERE unlocked_colors LIKE ? OR selected_color = ?', '%"' + id + '"%', id);
            let n = 0;
            for (const u of rows) {
                let owned = jsonOf(u.unlocked_colors, []); if (!Array.isArray(owned)) owned = [];
                const had = owned.includes(id), fields = {};
                if (had) fields.unlocked_colors = JSON.stringify(owned.filter(x => x !== id));
                if (u.selected_color === id) fields.selected_color = '#ffffff';
                if (Object.keys(fields).length) Users.set(u.id, fields);
                if (had) { Users.addCoins(u.id, refund); n++; }
            }
            await DB.run('INSERT OR REPLACE INTO ac_config (k, v) VALUES (?, ?)', key, String(Date.now()));
            if (n) console.log(`[Shop] Name colour ${id} was removed: refunded ${refund} coins to ${n} player(s)`);
        } catch (err) { console.error('[Shop] refunding a removed name colour:', err.message); }
    }
}
// what /api/shop lists: the art, the price and whether it can be bought right now
const shopSkins = () => SKINS.filter(s => !s.hidden).map(s => ({ id: s.id, name: s.name, rarity: s.rarity, rarityName: (SKIN_RARITY[s.rarity] || {}).name || s.rarity, cost: skinCost(s),
    onSale: skinOnSale(s), event: isEventSkin(s) || undefined, isWinter: s.isWinter || undefined, isValentines: s.isValentines || undefined, isSummer: s.isSummer || undefined,
    isHalloween: s.isHalloween || undefined, holidayYear: s.holidayYear || undefined, availableUntil: s.availableUntil || undefined,
    svg: s.svg || '', spinSvg: s.spinSvg || undefined, spin: s.spin || undefined, backSvg: s.backSvg || undefined, backScale: s.backScale || undefined, pulse: s.pulse || undefined,
    barrel: s.barrel || undefined, hueCycle: s.hueCycle || undefined, sparkles: s.sparkles || undefined,
    glowSvg: s.glowSvg || undefined, flicker: s.flicker || undefined }));
function saveLobbyConfig(roomId, config) {
    DB.w('INSERT OR REPLACE INTO lobby_configs (room_id, config) VALUES (?, ?)', roomId, JSON.stringify(config));
}

// One time (per region): bot counts that admins saved for a lobby are halved along with the new defaults.
async function halveSavedBotCounts() {
    try {
        if (await DB.get("SELECT value FROM bot_config WHERE key = 'bots_halved_v1'")) return;
        for (const row of await DB.all('SELECT room_id, config FROM lobby_configs')) {
            let c; try { c = JSON.parse(row.config); } catch (e) { continue; }
            if (!c || !Number.isFinite(Number(c.botCount))) continue;
            c.botCount = Math.round(Number(c.botCount) / 2); saveLobbyConfig(row.room_id, c);
        }
        await DB.run("INSERT OR REPLACE INTO bot_config (key, value) VALUES ('bots_halved_v1', ?)", String(Date.now()));
    } catch (err) { console.error('[Bots] halving saved bot counts:', err.message); }
}
async function loadLobbyConfig(roomId) {
    const row = await DB.get('SELECT config FROM lobby_configs WHERE room_id = ?', roomId);
    try { return row ? JSON.parse(row.config) : {}; } catch (e) { return {}; }
}
// ===================== ADS =====================
// Ads pay for the servers. They are OFF until ADSENSE_CLIENT is set (on the hub – it serves the website). Settings:
//   ADSENSE_CLIENT        your AdSense publisher ID, e.g. ca-pub-1234567890123456 (turns ads on)
//   ADSENSE_SLOT_MENU     ad unit ID of a display unit shown under the main menu (optional)
//   ADSENSE_SLOT_DEATH    ad unit ID of a display unit shown on the "You were killed!" screen (optional)
//   ADS_INTERSTITIAL      on = a full-screen ad between rounds (after "Continue" on the death screen). Needs AdSense
//                         "H5 Games Ads" approval; without it nothing is shown. Default off.
//   ADS_INTERSTITIAL_GAP  seconds between two full-screen ads for one player (default 180)
//   ADS_FIRST_AFTER       seconds of play before a player's first full-screen ad (default 120)
//   ADS_TEST              on = test ads (no real money; use while setting up)
//   ADS_TXT               extra lines for /ads.txt from other ad networks, separated by "|" (optional)
// Ads are never shown while a tank is alive: only on the menu, the death screen and between rounds. In the AdSense
// dashboard keep "Auto ads" OFF for this site (they would put ads over the game) and turn on Privacy & messaging's
// GDPR message, which asks UK / EU visitors for consent. The privacy policy changes to match automatically.
const ADS = (() => {
    const client = String(process.env.ADSENSE_CLIENT || '').trim();
    const ok = /^ca-pub-\d{10,20}$/.test(client);
    if (client && !ok) console.warn(`[Ads] ADSENSE_CLIENT "${client}" doesn't look like ca-pub-<digits> – ads stay off.`);
    const slot = v => (/^\d{6,20}$/.test(String(v || '').trim()) ? String(v).trim() : '');
    const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d; };
    return {
        on: ok, client: ok ? client : '',
        menu: slot(process.env.ADSENSE_SLOT_MENU), death: slot(process.env.ADSENSE_SLOT_DEATH),
        inter: ok && String(process.env.ADS_INTERSTITIAL || '').toLowerCase() === 'on',
        gap: num(process.env.ADS_INTERSTITIAL_GAP, 180, 30, 3600), first: num(process.env.ADS_FIRST_AFTER, 120, 0, 3600),
        test: String(process.env.ADS_TEST || '').toLowerCase() === 'on',
        txt: String(process.env.ADS_TXT || '').split('|').map(l => l.trim()).filter(l => l && !/[<>]/.test(l))
    };
})();
if (ADS.on) console.log(`[Ads] on – ${ADS.client}${ADS.test ? ' (TEST ads)' : ''}; menu banner ${ADS.menu ? 'yes' : 'no'}, death banner ${ADS.death ? 'yes' : 'no'}, between rounds ${ADS.inter ? 'every ' + ADS.gap + ' s' : 'off'}`);
// The AdSense tag and the H5 Games Ad Placement API set-up, put in index.html's <head> (Google needs it there to
// review the site). public/ads.js does the rest.
function adsHeadHtml() {
    if (!ADS.on) return '';
    const cfg = { on: true, client: ADS.client, menu: ADS.menu, death: ADS.death, inter: ADS.inter, gap: ADS.gap, first: ADS.first, test: ADS.test };
    return `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADS.client}" crossorigin="anonymous"`
        + (ADS.inter ? ` data-ad-frequency-hint="${ADS.gap}s"` : '') + (ADS.test ? ' data-adbreak-test="on"' : '') + '></script>\n'
        + `<script>window.adsbygoogle=window.adsbygoogle||[];window.adBreak=window.adConfig=function(o){window.adsbygoogle.push(o)};window.ADS_CFG=${JSON.stringify(cfg)};</script>`;
}

// Settings the page needs before it starts (window.SITE_CFG), plus the ad tags.
//   DISCORD_INVITE   your server's invite link, e.g. https://discord.gg/abc123 – shows the "Join our Discord" button
//                    (defaults to the official Ditanks server; set it to "off" to hide the button)
function siteHeadHtml() {
    const inv = String(process.env.DISCORD_INVITE || 'https://discord.gg/tyyMydsr6D').trim().replace(/^off$/i, '');
    const discord = /^https:\/\/(discord\.gg|(www\.)?discord\.com\/invite)\/[A-Za-z0-9-]{2,32}\/?$/.test(inv) ? inv : '';
    if (inv && !discord) console.warn(`[Site] DISCORD_INVITE "${inv}" isn't a discord.gg / discord.com/invite link – the Discord button stays hidden.`);
    return `<script>window.SITE_CFG=${JSON.stringify({ discord })};</script>\n` + adsHeadHtml();
}

const app = express();
// ads.txt tells ad buyers who may sell ads on this site (AdSense warns and earns less without it)
app.get('/ads.txt', (req, res) => {
    const lines = [...(ADS.on ? [`google.com, ${ADS.client.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0`] : []), ...ADS.txt];
    if (!lines.length) return res.status(404).type('text/plain').send('No ads.txt\n');
    res.set('Cache-Control', 'public, max-age=3600').type('text/plain').send(lines.join('\n') + '\n');
});
if (DEPLOY.trustProxy) app.set('trust proxy', true);          // Railway sits behind a proxy: req.ip / req.protocol come from X-Forwarded-*
// A region server only runs arenas and its world: the website, logins and the admin panel live on the hub.
if (!REGION.isHub) {
    app.get(['/', '/index.html'], (req, res) => res.redirect(`${REGION.hubUrl}/?region=${REGION.id}`));
    app.use((req, res, next) => req.method === 'GET' && /^\/(app|admin|admin\.html|auth|login)(\/|$|\?)/.test(req.path) ? res.redirect(REGION.hubUrl + req.originalUrl) : next());
}
// Website files: minified and pre-compressed once at startup (assets.js), then anything else that is worth it –
// API answers, the region servers' database calls to the hub – is compressed on the fly (Brotli or gzip).
const ASSETS = createAssets([
    ...folderFiles(path.join(__dirname, 'public')),
    { route: '/__admin.html', file: path.join(__dirname, 'admin.html'), type: 'text/html; charset=utf-8', internal: true },
    { route: '/__tankbuilder.html', file: path.join(__dirname, 'tankbuilder.html'), type: 'text/html; charset=utf-8', internal: true }
], { minify: String(process.env.MINIFY || 'on').toLowerCase() !== 'off', htmlInject: siteHeadHtml() });
// a prepared file if it is ready, else the file from disk
function sendPage(req, res, route, file, status = 200) { if (!ASSETS.send(req, res, route, status)) res.status(status).sendFile(file); }
app.use(ASSETS.middleware);
app.use(compression({ threshold: 1024, level: 6, brotli: { params: { [require('zlib').constants.BROTLI_PARAM_QUALITY]: 5 } } }));
app.use(express.static(path.join(__dirname, 'public')));
const jsonBody = express.json(), jsonBig = express.json({ limit: '16mb' });
app.use((req, res, next) => (req.path === '/api/hub/db' || req.path === '/api/hub/hello' ? jsonBig : jsonBody)(req, res, next));

// ===================== REGIONS: hub <-> region servers =====================
const regionPeers = new Map();          // hub only: id -> { id, name, url, servers, players, world, seen }
const REGION_STALE = 20000;             // a region that hasn't checked in for 20 s is shown as offline
const cors = res => res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type' });
// The arena list for the menu: { FFA: [{ id, name, players }], ... } (also served as /api/servers)
function serverListData() {
    const serverList = {};
    for (let roomId in rooms) {
        const room = rooms[roomId];
        if (room.status === 'stopped') continue;
        // WORLD has its own button; listing it here put a second "Free For All" entry in the mode menu
        if (room.mode === 'WORLD' || roomId === 'WORLD') continue;
        const parts = roomId.split('-'), mode = parts[0], region = parts.slice(1).join('-');
        if (!serverList[mode]) serverList[mode] = [];
        serverList[mode].push({ id: region, name: `Server ${region.replace('S', '')}`, players: room.clients.filter(c => c.player && c.player.type !== 'ai').length });
    }
    // Sandbox is always available: picking it opens a new private room (or the one in a party link).
    serverList.SANDBOX = [{ id: 'new', name: 'Private room', players: 0 }];
    return serverList;
}
function regionSelf() {
    let players = 0; for (const id in rooms) players += rooms[id].clients.filter(c => c.player && c.player.type !== 'ai').length;
    return { id: REGION.id, name: REGION.name, url: REGION.publicUrl, hub: REGION.isHub, online: true, players, world: worldClients.size, servers: serverListData() };
}
let regionsCache = null;
async function regionList() {
    if (REGION.isHub) {
        const now = Date.now(), out = [regionSelf()];
        for (const r of regionPeers.values()) out.push({ id: r.id, name: r.name, url: r.url, hub: false, online: now - r.seen < REGION_STALE, players: r.players || 0, world: r.world || 0, servers: r.servers || {} });
        return out;
    }
    if (regionsCache && Date.now() - regionsCache.at < 3000) return regionsCache.list;
    try { const r = await fetch(REGION.hubUrl + '/api/regions', { signal: AbortSignal.timeout(4000) }); const list = await r.json(); regionsCache = { at: Date.now(), list }; return list; }
    catch (e) { return [regionSelf()]; }
}
app.get('/api/regions', ah(async (req, res) => { cors(res); res.set('Cache-Control', 'no-store'); res.json(await regionList()); }));
app.get('/api/ping', (req, res) => { cors(res); res.set('Cache-Control', 'no-store'); res.json({ ok: true, id: REGION.id }); });
if (REGION.isHub) {
    // a region server checking in (every 5 s): where it is, its arenas and player counts
    app.post('/api/hub/hello', ah(async (req, res) => {
        if (!hubKeyOk(req)) return res.status(403).json({ error: 'bad hub key' });
        const b = req.body || {}, id = String(b.id || '').toLowerCase();
        if (!/^[a-z0-9]{1,12}$/.test(id) || id === REGION.id) return res.status(400).json({ error: `region id "${id}" is invalid or the hub's own` });
        const first = !regionPeers.has(id);
        regionPeers.set(id, { id, name: String(b.name || id).slice(0, 40), url: String(b.url || '').replace(/\/+$/, ''), servers: b.servers || {}, players: +b.players || 0, world: +b.world || 0, seen: Date.now() });
        if (Array.isArray(b.presence)) regionPresence.set(id, { list: b.presence.slice(0, 20000).map(e => ({ ...e, rg: id })), seen: Date.now() });   // friends' status
        if (first) { await dbAsk({ k: 'region', rg: id }); console.log(`[Region] "${b.name}" (${id}) connected from ${b.url}`); }
        res.json({ ok: true, hub: { id: REGION.id, name: REGION.name } });
    }));
    // a region server's database calls, in order. Its world tables are its own (world_players_<id> …).
    app.post('/api/hub/db', ah(async (req, res) => {
        if (!hubKeyOk(req)) return res.status(403).json({ error: 'bad hub key' });
        const rg = String((req.body && req.body.rg) || '').toLowerCase(), list = (req.body && req.body.list) || [];
        if (!/^[a-z0-9]{1,12}$/.test(rg) || rg === REGION.id) return res.status(400).json({ error: 'bad region' });
        const out = await Promise.allSettled(list.map(m => {
            if (m.k === 'op' && (m.op === 'backup' || m.op === 'restore')) return Promise.reject(new Error('not allowed remotely'));
            return dbAsk({ k: m.k, sql: m.sql, p: m.p, list: m.list, op: m.op, a: m.a, rg });
        }));
        res.json(out.map(o => o.status === 'fulfilled' ? { res: o.value } : { err: String(o.reason && o.reason.message || o.reason) }));
    }));
    app.get('/api/hub/staff/:id', ah(async (req, res) => {
        if (!hubKeyOk(req)) return res.status(403).json({ error: 'bad hub key' });
        const u = await DB.get('SELECT id, username FROM users WHERE id = ?', String(req.params.id));
        res.json({ role: u ? await staffRole(u.id, u.username) : null });
    }));
    // The admin panel always talks to the hub. Requests for another region (X-Region header) are checked here and
    // passed on to that region with the staff member's role; the region trusts them because of the hub key.
    app.use('/api/admin', ah(async (req, res, next) => {
        const rg = String(req.get('x-region') || '').toLowerCase();
        if (!rg || rg === REGION.id) return next();
        const token = tokenFrom(req);
        const user = token ? await DB.get('SELECT id, username FROM users WHERE session_token = ?', token) : null;
        if (!user) return res.status(401).json({ error: 'Not logged in.' });
        const role = await staffRole(user.id, user.username);
        if (!role) return res.status(403).json({ error: 'Staff only.' });
        const peer = regionPeers.get(rg);
        if (!peer || Date.now() - peer.seen > REGION_STALE) return res.status(503).json({ error: `The ${peer ? peer.name : rg} server is offline.` });
        try {
            const r = await fetch(peer.url + req.originalUrl.replace(/([?&])token=[^&]*&?/, '$1'), {
                method: req.method, signal: AbortSignal.timeout(20000),
                headers: { 'content-type': 'application/json', 'x-hub-key': REGION.key, 'x-staff-role': role, 'x-staff-name': user.username || '', 'x-staff-id': user.id },
                body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body || {})
            });
            res.status(r.status).set('Content-Type', r.headers.get('content-type') || 'application/json').send(Buffer.from(await r.arrayBuffer()));
        } catch (e) { res.status(502).json({ error: `Couldn't reach the ${peer.name} server (${e.message}).` }); }
    }));
}
// region server: check in with the hub every 5 s (also how the hub learns this server's address)
function regionHeartbeat() {
    if (REGION.isHub) return;
    const beat = async () => {
        try {
            const r = await fetch(REGION.hubUrl + '/api/hub/hello', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-key': REGION.key }, body: JSON.stringify({ ...regionSelf(), presence: localPresence() }), signal: AbortSignal.timeout(8000) });
            if (!r.ok) console.error('[Region] hub refused the check-in:', r.status, (await r.text()).slice(0, 120));
        } catch (e) { console.error('[Region] check-in failed:', e.message); }
    };
    beat(); setInterval(beat, 5000);
}
async function waitForHub() {
    if (REGION.isHub) return;
    for (let i = 0; ; i++) {
        try {
            const r = await fetch(REGION.hubUrl + '/api/ping', { signal: AbortSignal.timeout(5000) });
            if (r.ok) {
                const j = await r.json().catch(() => ({}));
                if (j.id === REGION.id) console.error(`[Region] the hub also uses REGION_ID="${REGION.id}" – give every server its own REGION_ID.`);
                console.log('[Region] data hub reachable.'); return;
            }
        } catch (e) { }
        if (i % 5 === 0) console.log(`[Region] waiting for the data hub at ${REGION.hubUrl}… (if THIS server should be the hub, remove HUB_URL from its variables)`);
        await new Promise(r => setTimeout(r, 2000));
    }
}

// ===================== MIDDLEWARE ========================

// ===================== STAFF ROLES (Discord) ========================
// Staff titles come from the player's roles in the Discord server. Role IDs can be overridden with env vars.
// NOTE: developer and tester were given the same ID – set ROLE_TESTER_ID once the real tester role exists.
const STAFF_ROLE_IDS = {
    owner: process.env.ROLE_OWNER_ID || '1469399275258511600',
    developer: process.env.ROLE_DEVELOPER_ID || '1469400287956435110',
    tester: process.env.ROLE_TESTER_ID || '1469400287956435110',
};
const STAFF_ORDER = ['owner', 'developer', 'tester'];          // highest first – a member gets the highest title they hold
const STAFF_PERMS = {
    owner: ['*'],
    developer: ['view', 'players.test', 'players.mod', 'economy', 'accounts.view', 'accounts.edit', 'world.edit', 'servers', 'announce', 'icons', 'badges', 'badges.beta'],
    tester: ['view', 'players.test', 'accounts.view', 'badges.beta'],
};
// what every permission unlocks (sent to the admin panel so it can explain greyed-out tools)
const PERM_INFO = {
    'view': 'See the dashboard, live players, world, rooms and activity log',
    'players.test': 'Heal, teleport, set level/score, give session cash & world tanks',
    'players.mod': 'Kick, ban, unban and rename players',
    'economy': 'Give or take real bank coins',
    'accounts.view': 'Browse and inspect accounts',
    'accounts.edit': 'Edit account names, colours and world data',
    'accounts.danger': 'Reset, delete and log out accounts',
    'world.edit': 'Regenerate the world, edit companies',
    'servers': 'Create, restart and configure rooms',
    'announce': 'Broadcasts and changelogs',
    'icons': 'Upload and replace game icons',
    'settings': 'Game config, maintenance, kick-all, downtime',
    'badges.owner': 'Give and take the Owner badge',
    'badges': 'Give and take the Developer and Tester badges',
    'badges.beta': 'Give and take the Beta Player badge',
};
const staffCan = (role, perm) => !!role && !!STAFF_PERMS[role] && (STAFF_PERMS[role].includes('*') || STAFF_PERMS[role].includes(perm));
const staffPermList = role => !role ? [] : STAFF_PERMS[role].includes('*') ? Object.keys(PERM_INFO) : STAFF_PERMS[role].slice();

const staffCache = new Map();           // dbId -> { role, at }
const STAFF_TTL = 5 * 60 * 1000, STAFF_ERR_TTL = 60 * 1000;
let staffGuildId = process.env.DISCORD_GUILD_ID || null, staffGuildLookup = null;
async function discordApi(p) {
    const r = await fetch('https://discord.com/api/v10' + p, { headers: { Authorization: 'Bot ' + process.env.DISCORD_BOT_TOKEN } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('discord ' + r.status);
    return r.json();
}
async function staffGuild() {
    if (staffGuildId) return staffGuildId;
    if (!staffGuildLookup) staffGuildLookup = discordApi('/channels/' + BACKUP_CHANNEL_ID)
        .then(ch => (staffGuildId = ch && ch.guild_id) || null).finally(() => { staffGuildLookup = null; });
    return staffGuildLookup;
}
// Manual titles, e.g. for localhost without the Discord bot: STAFF_OVERRIDES="discord_123=developer,SomeName=tester"
const STAFF_OVERRIDES = new Map(String(process.env.STAFF_OVERRIDES || '').split(',').map(x => x.split('=').map(y => y.trim())).filter(([k, v]) => k && STAFF_PERMS[v]));
// sync: whatever is known right now (used in hot paths like the maintenance gate)
function staffRoleCached(dbId, username) {
    if (process.env.ADMIN_USERNAME && username === process.env.ADMIN_USERNAME) return 'owner';
    const o = STAFF_OVERRIDES.get(dbId) || STAFF_OVERRIDES.get(username); if (o) return o;
    const e = dbId && staffCache.get(dbId);
    return e ? e.role : null;
}
// async: refreshes from Discord when the cached value is stale
async function staffRole(dbId, username, force) {
    if (process.env.ADMIN_USERNAME && username === process.env.ADMIN_USERNAME) return 'owner';
    const o = STAFF_OVERRIDES.get(dbId) || STAFF_OVERRIDES.get(username); if (o) return o;
    if (!dbId) return null;
    const e = staffCache.get(dbId);
    if (e && !force && Date.now() - e.at < (e.err ? STAFF_ERR_TTL : STAFF_TTL)) return e.role;
    if (!REGION.isHub) {                                    // region servers ask the hub (it has the Discord bot)
        try {
            const r = await fetch(`${REGION.hubUrl}/api/hub/staff/${encodeURIComponent(dbId)}`, { headers: { 'x-hub-key': REGION.key }, signal: AbortSignal.timeout(5000) });
            const role = r.ok ? ((await r.json()).role || null) : (e ? e.role : null);
            staffCache.set(dbId, { role, at: Date.now(), err: !r.ok }); return role;
        } catch (err) { staffCache.set(dbId, { role: e ? e.role : null, at: Date.now(), err: true }); return e ? e.role : null; }
    }
    if (!String(dbId).startsWith('discord_') || !process.env.DISCORD_BOT_TOKEN) return e ? e.role : null;
    try {
        const g = await staffGuild();
        if (!g) throw new Error('no guild');
        const m = await discordApi(`/guilds/${g}/members/${String(dbId).slice(8)}`);
        const roles = new Set((m && m.roles) || []);
        const role = STAFF_ORDER.find(r => roles.has(STAFF_ROLE_IDS[r])) || null;
        staffCache.set(dbId, { role, at: Date.now() });
        return role;
    } catch (err) {
        const role = e ? e.role : null;                 // keep the last known title on a Discord hiccup
        staffCache.set(dbId, { role, at: Date.now(), err: true });
        return role;
    }
}

function tokenFrom(req) {
    let token = req.headers.authorization?.split(' ')[1] || req.query.token;
    if (!token && req.headers.cookie) { const m = req.headers.cookie.match(/sessionToken=([^;]+)/); if (m) token = m[1]; }
    return token;
}
const requirePerm = (perm, json = true) => ah(async (req, res, next) => {
    const token = tokenFrom(req);
    const deny = (code, msg) => json ? res.status(code).json({ error: msg }) : sendPage(req, res, `/${code}.html`, path.join(__dirname, 'public', code + '.html'), code);
    // passed on by the hub's admin panel (it already checked the login); the hub key proves where it came from
    if (!REGION.isHub && hubKeyOk(req) && req.get('x-staff-role')) {
        const role = req.get('x-staff-role');
        if (!STAFF_PERMS[role]) return deny(403, 'Staff only.');
        if (perm && !staffCan(role, perm)) return deny(403, `Your role (${role}) can't do that.`);
        req.adminName = req.get('x-staff-name') || role; req.staffRole = role; req.staffId = req.get('x-staff-id') || null;
        return next();
    }
    if (!token) return deny(401, 'Not logged in.');
    const user = await DB.get("SELECT id, username FROM users WHERE session_token = ?", token);
    if (!user) return deny(401, 'Session expired.');
    const role = await staffRole(user.id, user.username);
    if (!role) return deny(403, 'Staff only.');
    if (perm && !staffCan(role, perm)) return deny(403, `Your role (${role}) can't do that.`);
    req.adminName = user.username; req.staffRole = role; req.staffId = user.id;
    next();
});
const requireAdmin = requirePerm('view');

// ===================== GAME ICONS ========================
// Every icon in the menus and HUD is a built-in SVG. Developers can replace any of them from the admin panel;
// replacements live in the ui_icons table (so they ride along in the Discord DB backups and survive a redeploy).
// Format: name: [group, label, svg body (24×24 viewBox) | '=other' to reuse another icon's default]
const { ICON_STROKE, DEFAULT_ICONS } = require('./game/icons');   // the built-in SVG icons: game/icons.js
const ICON_MAX_BYTES = 64 * 1024;
const ICON_MIMES = { 'image/svg+xml': 'svg', 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/gif': 'gif' };
const iconOverrides = new Map();          // name -> { mime, data (base64), at, by }
let iconBundle = null;                    // { body, etag } – rebuilt lazily after any change
const iconWrap = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g ${ICON_STROKE}>${body}</g></svg>`;
// an override wins; otherwise follow '=alias' links (so replacing "globe" also replaces "mode_world" unless that has its own)
function iconSource(name, depth = 0) {
    const o = iconOverrides.get(name); if (o) return o;
    const d = DEFAULT_ICONS[name]; if (!d || depth > 4) return null;
    if (d[2][0] === '=') return iconSource(d[2].slice(1), depth + 1);
    return { mime: 'image/svg+xml', svg: iconWrap(d[2]) };
}
function iconDataUri(name) {
    const s = iconSource(name); if (!s) return null;
    return `data:${s.mime};base64,` + (s.data || Buffer.from(s.svg).toString('base64'));
}
function getIconBundle() {
    if (iconBundle) return iconBundle;
    const all = {}; for (const n of Object.keys(DEFAULT_ICONS)) all[n] = iconDataUri(n);
    const json = JSON.stringify(all), etag = 'W/"ic-' + crypto.createHash('md5').update(json).digest('hex').slice(0, 16) + '"';
    return (iconBundle = { body: `window.GAME_ICONS=${json};window.GAME_ICONS_V=${JSON.stringify(etag.slice(6, 16))};`, etag });
}
async function loadIcons() {
    iconOverrides.clear();
    try { for (const r of await DB.all('SELECT name, mime, data, updated_at, updated_by FROM ui_icons'))
        if (DEFAULT_ICONS[r.name] && ICON_MIMES[r.mime]) iconOverrides.set(r.name, { mime: r.mime, data: r.data, at: r.updated_at, by: r.updated_by }); }
    catch (e) { console.error('[Icons] load failed', e.message); }
    iconBundle = null;
    if (iconOverrides.size) console.log(`[Icons] ${iconOverrides.size} custom icon(s) loaded.`);
}
// returns an error string, or null when the upload is a safe image
function iconValidate(mime, buf) {
    if (!ICON_MIMES[mime]) return 'Use SVG, PNG, WebP, JPEG or GIF.';
    if (!buf.length) return 'The file is empty.';
    if (buf.length > ICON_MAX_BYTES) return `Icons can be at most ${ICON_MAX_BYTES / 1024} KB (this one is ${Math.ceil(buf.length / 1024)} KB).`;
    const magic = { 'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/jpeg': [0xff, 0xd8, 0xff], 'image/gif': [0x47, 0x49, 0x46], 'image/webp': [0x52, 0x49, 0x46, 0x46] }[mime];
    if (magic && !magic.every((b, i) => buf[i] === b)) return "The file content doesn't match its type.";
    if (mime === 'image/svg+xml') {
        const t = buf.toString('utf8');
        if (!/<svg[\s>]/i.test(t)) return 'That is not an SVG file.';
        if (/<script|<foreignObject|\son\w+\s*=|javascript:|<iframe|<embed|<object|(?:xlink:)?href\s*=\s*["']\s*(?:https?:|\/\/|data:text)/i.test(t)) return 'SVGs may not contain scripts, event handlers or external links.';
    }
    return null;
}
app.get('/icons.js', (req, res) => {
    const b = getIconBundle();
    res.set({ 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache', ETag: b.etag });
    if (req.headers['if-none-match'] === b.etag) return res.status(304).end();
    res.send(b.body);
});
app.get('/icons/:name', (req, res) => {
    const name = String(req.params.name).replace(/\.(svg|png|webp|jpg|gif)$/, ''), s = iconSource(name);
    if (!s) return res.status(404).end();
    res.set({ 'Content-Type': s.mime, 'Cache-Control': 'no-cache', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:", 'X-Content-Type-Options': 'nosniff' });
    res.send(s.data ? Buffer.from(s.data, 'base64') : s.svg);
});
app.get('/api/admin/icons', requireAdmin, (req, res) => {
    res.json(Object.entries(DEFAULT_ICONS).map(([name, [group, label, body]]) => {
        const o = iconOverrides.get(name);
        return { name, group, label, alias: body[0] === '=' ? body.slice(1) : null, custom: !!o, by: o ? o.by : null, at: o ? o.at : null, src: iconDataUri(name) };
    }));
});
app.post('/api/admin/icons/:name', requirePerm('icons'), ah(async (req, res) => {
    const name = String(req.params.name);
    if (!DEFAULT_ICONS[name]) return res.status(404).json({ error: 'Unknown icon.' });
    const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String((req.body && req.body.data) || ''));
    if (!m) return res.status(400).json({ error: 'Send the image as a data URL.' });
    const mime = m[1].toLowerCase(), buf = Buffer.from(m[2], 'base64'), err = iconValidate(mime, buf);
    if (err) return res.status(400).json({ error: err });
    const at = Date.now();
    await DB.run('INSERT OR REPLACE INTO ui_icons (name, mime, data, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)', name, mime, buf.toString('base64'), at, req.adminName);
    iconOverrides.set(name, { mime, data: buf.toString('base64'), at, by: req.adminName }); iconBundle = null;
    audit(req, 'icon:replace', `${name} (${ICON_MIMES[mime]}, ${Math.ceil(buf.length / 1024)} KB)`);
    res.json({ ok: true, src: iconDataUri(name) });
}));
app.delete('/api/admin/icons/:name', requirePerm('icons'), ah(async (req, res) => {
    const name = String(req.params.name);
    if (!DEFAULT_ICONS[name]) return res.status(404).json({ error: 'Unknown icon.' });
    await DB.run('DELETE FROM ui_icons WHERE name = ?', name);
    iconOverrides.delete(name); iconBundle = null;
    audit(req, 'icon:reset', name);
    res.json({ ok: true, src: iconDataUri(name) });
}));

// =====================================================================================================================
// ANTICHEAT – two automatic officers
//   AEGIS    – client integrity: field of view, overlays, modified game code / hooked browser functions. Asks each
//              client for an integrity report every few minutes and, now and then, a snapshot of the game canvas
//              (only the game's own picture – never the screen) which Aegis Vision, the AI built into this server,
//              checks against the game state (zoom, tracers, ESP boxes, faked pictures) – no outside service.
//              Theme and quality-of-life scripts (CSS, extra buttons, chat tools…) are allowed.
//   SENTINEL – behaviour: proxies / VPNs (residential proxies get the strictest treatment), multiboxing (several games
//              from one device, mirrored input, games driven from hidden tabs) and bots (scripted input, inhuman aim,
//              modified input rates, non-stop farming).
// Each officer keeps a suspicion score per player that slowly cools down. Crossing the thresholds warns, then kicks,
// then bans (24 h → 7 days → permanent); a repeat offender with serious cheating also has the account wiped (a backup is
// kept in the case so staff can restore it). Everything is recorded as a case in the admin panel's Anticheat page.
// Staff (owner / developer / tester) are never punished – their cases are only logged.
// Settings live in the hub's database (shared by every region); cases and bans too, so a ban covers every region.
// =====================================================================================================================
// (starting thresholds: AC_DEFAULT_CFG in game/settings.js)
const AC = {
    cfg: { ...AC_DEFAULT_CFG },
    snaps: [],                                   // this region's latest snapshots (memory only – too big for backups)
    snapSeq: 0, aiHour: { start: 0, n: 0 },
    ipIntel: new Map(),                          // ip -> { risk, why, country, tz, at }
    bans: { user: new Map(), ip: new Map(), device: new Map() },   // active bans: key -> ban row
    stats: { checks: 0, snaps: 0, ai: 0, actions: 0 }
};
const AC_AI_MODEL = 'Aegis Vision 1.0';
const AC_OFFICERS = {
    aegis: { name: 'Aegis', role: 'Client integrity officer' },
    sentinel: { name: 'Sentinel', role: 'Behaviour officer' }
};
// what each signal means, which officer raises it, and whether it counts as "serious" (wipe-worthy for repeat offenders)
const AC_SIGNALS = {
    fov_modified:        { o: 'aegis',    why: 'a modified field of view', serious: true },
    aim_outside_view:    { o: 'aegis',    why: 'aiming outside your field of view', serious: true },
    game_code_modified:  { o: 'aegis',    why: 'modified game code', serious: true },
    client_hooks:        { o: 'aegis',    why: 'hooked browser functions', serious: false },
    overlay:             { o: 'aegis',    why: 'an overlay drawn over the game', serious: true },
    ai_overlay:          { o: 'aegis',    why: 'cheat overlays seen in a game snapshot', serious: true },
    snapshot_forged:     { o: 'aegis',    why: 'a faked or blanked game snapshot', serious: true },
    no_integrity_reply:  { o: 'aegis',    why: 'blocking the client checks', serious: false },
    synthetic_input:     { o: 'sentinel', why: 'automated (scripted) input', serious: true },
    multibox_device:     { o: 'sentinel', why: 'several games played from one device at once', serious: false },
    mirrored_input:      { o: 'sentinel', why: 'mirrored input across several games (multiboxing)', serious: true },
    hidden_tab_control:  { o: 'sentinel', why: 'controlling a game from a hidden tab', serious: true },
    aim_lock:            { o: 'sentinel', why: 'inhumanly precise aim (aimbot)', serious: true },
    input_flood:         { o: 'sentinel', why: 'a modified input rate', serious: false },
    marathon:            { o: 'sentinel', why: 'non-stop play like a bot', serious: false },
    shared_ip_swarm:     { o: 'sentinel', why: 'many players from one connection', serious: false }
};
const AC_RISK_MUL = [1, 1.3, 1.6];               // none / VPN-datacenter-unusual / residential proxy-Tor
const acNow = () => Date.now();
const rnd = (a, b) => a + Math.random() * (b - a);

async function acLoadConfig() {
    try { const r = await DB.get("SELECT v FROM ac_config WHERE k='cfg'"); if (r) { AC.cfg = { ...AC_DEFAULT_CFG, ...JSON.parse(r.v) }; if (AC.cfg.aiPerHour === 30) AC.cfg.aiPerHour = AC_DEFAULT_CFG.aiPerHour; } } catch (e) { }   // 30 was the old outside-AI cost cap
}
// Retention (the Privacy Policy promises this): IP connection-type results 7 days; cases, their evidence and account
// backups 12 months unless the ban they belong to is still in force; finished bans 12 months. Runs on the hub (it holds them).
function acRetention() {
    if (!REGION.isHub) return;
    const now = acNow(), year = now - 365 * 86400000;
    try {
        DB.w('DELETE FROM ac_ipintel WHERE at < ?', now - 7 * 86400000);
        DB.w('DELETE FROM ac_cases WHERE at < ? AND id NOT IN (SELECT case_id FROM ac_bans WHERE case_id IS NOT NULL AND lifted = 0 AND (until = 0 OR until > ?))', year, now);
        DB.w('DELETE FROM ac_bans WHERE at < ? AND (lifted = 1 OR (until > 0 AND until < ?))', year, now);
    } catch (e) { }
}
setTimeout(acRetention, 90000); setInterval(acRetention, 24 * 3600000);
async function acLoadBans() {
    try {
        const rows = await DB.all('SELECT * FROM ac_bans WHERE lifted=0 AND (until=0 OR until>?)', acNow());
        const B = { user: new Map(), ip: new Map(), device: new Map() };
        for (const b of rows) { if (b.user_id) B.user.set(b.user_id, b); if (b.ip_hash && (b.ip_until || 0) > acNow()) B.ip.set(b.ip_hash, b); if (b.device) B.device.set(b.device, b); }
        AC.bans = B;
    } catch (e) { }
}
function acBanFor(client) {
    const B = AC.bans, now = acNow(), live = b => b && !b.lifted && (!b.until || b.until > now);
    const u = client.dbId && B.user.get(client.dbId); if (live(u)) return u;
    const d = client.ac && client.ac.did && B.device.get(client.ac.did); if (live(d)) return d;
    const i = B.ip.get(client.ipHash); if (live(i) && (i.ip_until || 0) > now) return i;
    return null;
}
const acDur = ms => !ms ? 'permanently' : ms >= 86400000 * 2 ? `for ${Math.round(ms / 86400000)} days` : ms >= 3600000 ? `for ${Math.round(ms / 3600000)} hours` : `for ${Math.max(1, Math.round(ms / 60000))} minutes`;
// tell a banned client why, then close the connection
function acRejectBanned(client, b) {
    const left = b.until ? b.until - acNow() : 0;
    wsSendObj(client.ws, { type: 'ac_action', officer: b.officer || 'sentinel', action: 'ban', reason: b.reason || 'cheating', until: b.until || 0, left, caseId: b.case_id || null });
    setTimeout(() => { try { client.ws.close(4010, `${AC_OFFICERS[b.officer] ? AC_OFFICERS[b.officer].name : 'Anticheat'}: banned ${acDur(left)}`); } catch (e) { } }, 150);
}
function acState(client) {
    if (!client.ac) client.ac = { did: '', tz: '', scr: null, risk: 0, riskWhy: '', score: { aegis: 0, sentinel: 0 }, sig: {}, warnedAt: 0, pending: null, missed: 0,
        nextCheck: 0, nextSnap: 0, inN: 0, aimOut: 0, aimIn: 0, hidTrans: 0, lastBits: -1, lastActive: 0, playSince: 0, moveHist: [], aimErr: [], aimTick: 0,
        foreign: false, lastReport: null, lastSnapId: 0, enforcing: false, kicked: 0, caseLevel: '' };
    return client.ac;
}
// add suspicion: pts for one officer (multiplied by the connection's risk), remembered per signal for the case file
function acSignal(client, key, pts, detail) {
    const S = AC_SIGNALS[key]; if (!S || !client || client.closed) return;
    const a = acState(client), mul = AC_RISK_MUL[a.risk] || 1;
    a.score[S.o] = Math.min(400, a.score[S.o] + pts * mul);
    const s = a.sig[key] || (a.sig[key] = { n: 0, pts: 0, first: acNow(), last: 0, detail: '' });
    s.n++; s.pts += pts * mul; s.last = acNow(); if (detail) s.detail = String(detail).slice(0, 240);
    acMaybeEnforce(client, S.o);
}
function acIsStaff(client) {
    if (!client.dbId) return false;
    const u = Users.get(client.dbId); return !!staffRoleCached(client.dbId, u && u.username);
}
function acTopSignals(a, officer) {
    return Object.entries(a.sig).filter(([k]) => !officer || AC_SIGNALS[k].o === officer).sort((x, y) => y[1].pts - x[1].pts);
}
// warn / kick / ban (+ wipe) once a score crosses the thresholds
async function acMaybeEnforce(client, officer) {
    const a = acState(client), cfg = AC.cfg, score = a.score[officer];
    const banAt = cfg.ban * (a.risk === 2 ? 0.8 : a.risk === 1 ? 0.9 : 1);          // proxies get banned sooner
    let level = score >= banAt ? 'ban' : score >= cfg.kick ? 'kick' : score >= cfg.warn ? 'warn' : '';
    if (!level || a.enforcing) return;
    const rank = { '': 0, warn: 1, kick: 2, ban: 3 };
    if (level === 'warn' && (acNow() - a.warnedAt < 600000)) return;
    if (rank[level] <= rank[a.caseLevel] && level !== 'warn') return;
    a.enforcing = true;
    try {
        const top = acTopSignals(a, officer), main = top[0] ? AC_SIGNALS[top[0][0]].why : 'suspicious activity';
        const user = client.dbId ? Users.get(client.dbId) : null, name = (client.player && client.player.name) || (user && user.username) || 'Player';
        const staff = cfg.exemptStaff && acIsStaff(client);
        const observe = cfg.mode !== 'enforce' || staff;
        // repeat offenders: earlier kicks / bans on this account or device
        let prior = { kick: 0, ban: 0 };
        try {
            const rows = await DB.all(`SELECT action, COUNT(*) n FROM ac_cases WHERE status != 'pardoned' AND at > ? AND action IN ('kick','ban','wipe')
                AND ((user_id IS NOT NULL AND user_id = ?) OR (device != '' AND device = ?)) GROUP BY action`, acNow() - 180 * 86400000, client.dbId || '-', a.did || '-');
            for (const r of rows) { if (r.action === 'kick') prior.kick = r.n; else prior.ban += r.n; }
        } catch (e) { }
        if (level === 'kick') {
            const recentKicks = a.kicked + prior.kick;
            if (recentKicks >= 2) level = 'ban';                                   // third strike in a row: ban
        }
        let dur = 0, wipe = false;
        if (level === 'ban') {
            dur = prior.ban === 0 ? 86400000 : prior.ban === 1 ? 7 * 86400000 : 0;
            wipe = !!client.dbId && prior.ban >= cfg.wipeAfterBans && top.some(([k]) => AC_SIGNALS[k].serious);
        }
        const action = observe ? (staff ? 'exempt' : 'observe') : wipe ? 'wipe' : level;
        const until = !observe && level === 'ban' && dur ? acNow() + dur : 0;
        const snap = a.lastSnapId ? AC.snaps.find(s => s.id === a.lastSnapId) : null;
        const evidence = { snapshot: snap ? (snap.img.length < 260000 ? snap.img : snap.thumb) : null, ai: snap && snap.ai ? snap.ai : null, report: a.lastReport, room: client.room ? client.room.id : (client.world ? 'WORLD' : null),
            region: REGION.name, risk: a.risk, riskWhy: a.riskWhy, tank: client.player && client.player.tankType };
        const signals = Object.fromEntries(top.slice(0, 8).map(([k, s]) => [k, { n: s.n, pts: Math.round(s.pts), detail: s.detail }]));
        const r = await DB.run(`INSERT INTO ac_cases (at, region, officer, user_id, username, ip_hash, device, score, risk, signals, action, until, status, evidence) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            acNow(), REGION.id, officer, client.dbId || null, name, client.ipHash || '', a.did || '', Math.round(score), a.risk, JSON.stringify(signals), action, until,
            observe ? 'logged' : 'enforced', JSON.stringify(evidence));
        const caseId = r && r.id != null ? Number(r.id) : null;
        a.caseLevel = level === 'warn' ? a.caseLevel : level;
        AC.stats.actions++;
        console.log(`[Anticheat] ${AC_OFFICERS[officer].name}: ${action} ${name} (${client.dbId || 'guest'}) – ${main} – score ${Math.round(score)} – case #${caseId}`);
        if (observe) { if (level === 'warn') a.warnedAt = acNow(); return; }
        const O = AC_OFFICERS[officer].name;
        if (level === 'warn') {
            a.warnedAt = acNow();
            wsSendObj(client.ws, { type: 'ac_notice', officer, level: 'warn', caseId,
                message: officer === 'aegis' ? `Your game client looks modified (${main}). Turn off scripts that change the view or draw over the game – theme and quality-of-life mods are fine.`
                    : `Unusual activity on your connection (${main}). Play one game at a time and without automation.` });
            return;
        }
        if (level === 'kick') a.kicked++;
        if (level === 'ban') {
            const row = { user_id: client.dbId || null, ip_hash: client.ipHash || '', device: a.did || '', until, reason: main, officer, case_id: caseId, at: acNow(), lifted: 0,
                // the address is only banned for guests and repeat offenders (homes, schools and mobile networks share
                // addresses), and never for more than a week
                ip_until: (!client.dbId || prior.ban >= 1) ? acNow() + Math.min(dur || 7 * 86400000, 7 * 86400000) : 0 };
            await DB.run('INSERT INTO ac_bans (user_id, ip_hash, device, until, reason, officer, case_id, at, ip_until) VALUES (?,?,?,?,?,?,?,?,?)',
                row.user_id, row.ip_hash, row.device, row.until, row.reason, officer, caseId, row.at, row.ip_until);
            if (row.user_id) AC.bans.user.set(row.user_id, row); if (row.device) AC.bans.device.set(row.device, row); if (row.ip_hash && row.ip_until) AC.bans.ip.set(row.ip_hash, row);
        }
        wsSendObj(client.ws, { type: 'ac_action', officer, action: wipe ? 'wipe' : level, reason: main, until, left: until ? until - acNow() : 0, caseId });
        setTimeout(() => { try { client.ws.close(4010, `${O}: ${level === 'kick' ? 'kicked' : 'banned ' + acDur(dur)} – ${main}`); } catch (e) { } }, 200);
        if (client.player) client.player.markedForDeletion = true;
        // every other game from the same device / account goes too
        if (level === 'ban') for (const c of allClients) if (c !== client && ((client.dbId && c.dbId === client.dbId) || (a.did && c.ac && c.ac.did === a.did))) acRejectBanned(c, { officer, reason: main, until, case_id: caseId });
        if (wipe) setTimeout(() => acWipe(client.dbId, caseId).catch(e => console.error('[Anticheat] wipe failed', e.message)), 2500);   // after the disconnect saved
    } catch (e) { console.error('[Anticheat] enforcement failed', e.message); }
    finally { a.enforcing = false; }
}
// Account wipe: coins, colours, records, achievements and this region's World Mode progress. A full backup goes into
// the case so staff can restore it.
async function acWipe(userId, caseId) {
    if (!userId) return;
    const user = await DB.get('SELECT coins, unlocked_colors, selected_color, high_score, kills, unlocked_skins, selected_skin FROM users WHERE id=?', userId);
    const world = await DB.get('SELECT * FROM world_players WHERE user_id=?', userId);
    const houses = (await DB.all('SELECT id FROM world_houses WHERE owner_id=?', userId)).map(h => h.id);
    const ach = await DB.all('SELECT achievement_id, unlocked_at FROM user_achievements_v2 WHERE user_id=?', userId);
    // statistics and achievement progress go too, or the next sync would unlock (and pay for) the same tiers again
    const stats = await DB.get('SELECT * FROM user_stats WHERE user_id=?', userId), prog = await DB.all('SELECT achievement_id, value FROM ach_progress WHERE user_id=?', userId);
    await DB.run('UPDATE ac_cases SET backup=? WHERE id=?', JSON.stringify({ region: REGION.id, user, world, houses, ach, stats, prog, at: acNow() }), caseId);
    await DB.tx([
        ['UPDATE users SET coins=0, unlocked_colors=?, selected_color=?, high_score=0, kills=0, unlocked_skins=?, selected_skin=? WHERE id=?', ['["#ffffff"]', '#ffffff', '[]', '', userId]],
        ['DELETE FROM world_players WHERE user_id=?', [userId]],
        ['UPDATE world_houses SET owner_id=NULL, purchased_at=NULL WHERE owner_id=?', [userId]],
        ['DELETE FROM user_achievements_v2 WHERE user_id=?', [userId]],
        ['DELETE FROM user_stats WHERE user_id=?', [userId]],
        ['DELETE FROM ach_progress WHERE user_id=?', [userId]]
    ]);
    for (const k of [...achLiveSeen.keys()]) if (k.startsWith(userId + '\u0000')) achLiveSeen.delete(k);
    const r = Users.map.get(userId); if (r) Object.assign(r, { coins: 0, unlocked_colors: '["#ffffff"]', selected_color: '#ffffff', high_score: 0, kills: 0, unlocked_skins: '[]', selected_skin: '' });
    for (const [hid, o] of houseOwner) if (o.owner_id === userId) houseOwner.delete(hid);
    parkedCars.delete(userId);
    console.log(`[Anticheat] account ${userId} wiped (case #${caseId}, backup kept)`);
}
async function acRestore(caseId) {
    const c = await DB.get('SELECT user_id, backup FROM ac_cases WHERE id=?', caseId);
    if (!c || !c.backup) throw new Error('This case has no wipe backup.');
    const b = JSON.parse(c.backup);
    if (b.region !== REGION.id) throw new Error(`Restore it from the ${b.region} region.`);
    const list = [];
    if (b.user) list.push(['UPDATE users SET coins=coins+?, unlocked_colors=?, selected_color=?, high_score=MAX(high_score,?), kills=kills+?, unlocked_skins=?, selected_skin=? WHERE id=?',
        [b.user.coins || 0, b.user.unlocked_colors || '["#ffffff"]', b.user.selected_color || '#ffffff', b.user.high_score || 0, b.user.kills || 0, b.user.unlocked_skins || '[]', b.user.selected_skin || '', c.user_id]]);
    if (b.world) { const cols = Object.keys(b.world); list.push([`INSERT OR REPLACE INTO world_players (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map(k => b.world[k])]); }
    for (const h of b.houses || []) list.push(['UPDATE world_houses SET owner_id=?, purchased_at=? WHERE id=? AND owner_id IS NULL', [c.user_id, acNow(), h]]);
    for (const x of b.ach || []) list.push(['INSERT OR IGNORE INTO user_achievements_v2 (user_id, achievement_id, unlocked_at) VALUES (?,?,?)', [c.user_id, x.achievement_id, x.unlocked_at]]);
    for (const x of b.prog || []) list.push(['INSERT INTO ach_progress (user_id, achievement_id, value) VALUES (?,?,?) ON CONFLICT(user_id, achievement_id) DO UPDATE SET value=MAX(value, excluded.value)', [c.user_id, x.achievement_id, x.value]]);
    if (b.stats) { const cols = Object.keys(b.stats); list.push([`INSERT OR REPLACE INTO user_stats (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map(k => b.stats[k])]); }
    list.push(["UPDATE ac_cases SET backup=NULL, status='restored' WHERE id=?", [caseId]]);
    await DB.tx(list);
    const cached = Users.map.get(c.user_id); if (cached) { const row = await DB.get('SELECT * FROM users WHERE id=?', c.user_id); if (row) Object.assign(cached, row); }
    if (WL) for (const h of b.houses || []) if (!houseOwner.has(h)) houseOwner.set(h, { owner_id: c.user_id, name: 'Resident', purchased_at: acNow() });
}

// ---- Sentinel: who is on the other end of the connection -----------------------------------------------------------
// IPQS_KEY (ipqualityscore.com) recognises residential proxies; without it the free ip-api.com check finds VPNs,
// proxies and datacentres. Results are cached for a week.
const acIpQueue = []; let acIpBusy = false;
function acIpLookup(client, ip) {
    const local = !ip || /^(127\.|10\.|192\.168\.|::1|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
    if (local) return;
    const hit = AC.ipIntel.get(ip);
    if (hit && acNow() - hit.at < 7 * 86400000) return acApplyIntel(client, hit);
    acIpQueue.push({ client, ip }); acIpPump();
}
async function acIpPump() {
    if (acIpBusy) return; acIpBusy = true;
    try {
        while (acIpQueue.length) {
            const { client, ip } = acIpQueue.shift();
            let intel = AC.ipIntel.get(ip);
            if (!intel) {
                try { const row = await DB.get('SELECT data, at FROM ac_ipintel WHERE ip=?', ip); if (row && acNow() - row.at < 7 * 86400000) intel = { ...JSON.parse(row.data), at: row.at }; } catch (e) { }
            }
            if (!intel) {
                intel = await acIpFetch(ip).catch(() => null);
                if (intel) { intel.at = acNow(); DB.w('INSERT OR REPLACE INTO ac_ipintel (ip, data, at) VALUES (?,?,?)', ip, JSON.stringify(intel), intel.at); }
                await new Promise(r => setTimeout(r, process.env.IPQS_KEY ? 200 : 1500));   // ip-api.com allows 45 lookups a minute
            }
            if (intel) {
                if (AC.ipIntel.size > 20000) AC.ipIntel.clear();
                AC.ipIntel.set(ip, intel);
                for (const c of allClients) if (c.ipHash === ip) acApplyIntel(c, intel);
            }
            if (acIpQueue.length > 200) acIpQueue.splice(0, acIpQueue.length - 200);
        }
    } finally { acIpBusy = false; }
}
async function acIpFetch(ip) {
    if (process.env.IPQS_KEY) {
        const r = await fetch(`https://ipqualityscore.com/api/json/ip/${process.env.IPQS_KEY}/${encodeURIComponent(ip)}?strictness=1&allow_public_access_points=true`, { signal: AbortSignal.timeout(6000) });
        const d = await r.json(); if (!d || d.success === false) throw new Error('ipqs');
        const residential = !!d.proxy && /residential/i.test(d.connection_type || '') && !d.vpn;
        const risk = d.tor || residential || d.fraud_score >= 90 ? 2 : (d.proxy || d.vpn || d.fraud_score >= 75 || /data center/i.test(d.connection_type || '')) ? 1 : 0;
        return { risk, why: d.tor ? 'Tor exit' : residential ? 'residential proxy' : d.vpn ? 'VPN' : d.proxy ? 'proxy' : /data center/i.test(d.connection_type || '') ? 'datacentre' : d.fraud_score >= 75 ? `fraud score ${d.fraud_score}` : '',
            country: String(d.country_code || 'xx').toLowerCase(), tz: d.timezone || '', isp: d.ISP || '', src: 'ipqs' };
    }
    const r = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode,timezone,isp,proxy,hosting,mobile`, { signal: AbortSignal.timeout(6000) });
    const d = await r.json(); if (!d || d.status !== 'success') throw new Error('ip-api');
    // a proxy flag on an address that is neither a datacentre nor mobile is most likely a residential proxy
    const risk = d.proxy && !d.hosting && !d.mobile ? 2 : (d.proxy || d.hosting) ? 1 : 0;
    return { risk, why: d.proxy && !d.hosting && !d.mobile ? 'residential proxy' : d.proxy ? 'proxy / VPN' : d.hosting ? 'datacentre' : '',
        country: String(d.countryCode || 'xx').toLowerCase(), tz: d.timezone || '', isp: d.isp || '', src: 'ip-api' };
}
function acTzOffset(tz) { try { const s = new Date().toLocaleString('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }); const m = /GMT([+-]\d+)(?::(\d+))?/.exec(s); return m ? +m[1] + (m[2] ? Math.sign(+m[1]) * m[2] / 60 : 0) : 0; } catch (e) { return null; } }
function acApplyIntel(client, intel) {
    const a = acState(client);
    if (intel.country) client.country = intel.country;
    let risk = intel.risk || 0, why = intel.why || '';
    // the browser's clock zone far from the address's zone: the connection is being relayed
    if (a.tz && intel.tz) { const o1 = acTzOffset(a.tz), o2 = acTzOffset(intel.tz); if (o1 != null && o2 != null && Math.abs(o1 - o2) > 2.5) { risk = Math.max(risk, intel.risk ? 2 : 1); why = (why ? why + ', ' : '') + `clock in ${a.tz} but address in ${intel.tz}`; } }
    if (risk > a.risk) { a.risk = risk; a.riskWhy = why; a.nextCheck = Math.min(a.nextCheck || Infinity, acNow() + rnd(10000, 30000)); }
}

// ---- per-connection hooks ------------------------------------------------------------------------------------------
function acOnConnect(client) {
    acState(client);
    const b = acBanFor(client); if (b) { acRejectBanned(client, b); return false; }
    acIpLookup(client, client.ipHash);
    return true;
}
function acOnHello(client, d) {
    const a = acState(client);
    a.did = String(d.did || '').replace(/[^\w-]/g, '').slice(0, 64);
    a.tz = String(d.tz || '').slice(0, 64);
    a.scr = Array.isArray(d.scr) ? d.scr.slice(0, 3).map(Number) : null;
    const b = acBanFor(client); if (b) return acRejectBanned(client, b);
    const intel = AC.ipIntel.get(client.ipHash); if (intel) acApplyIntel(client, intel);
}
function acOnAuth(client) { const b = acBanFor(client); if (b) acRejectBanned(client, b); }
function acOnSpawn(client) {
    const a = acState(client), now = acNow();
    if (!a.playSince) a.playSince = now;
    if (!a.nextCheck) a.nextCheck = now + rnd(20000, 50000);
    if (!a.nextSnap) a.nextSnap = now + rnd(60000, 180000);
}
// called for every input packet – keep it O(1)
function acOnInput(client, p, d) {
    const a = client.ac || acState(client), now = acNow();
    a.inN++;
    const bits = (d.up ? 1 : 0) | (d.down ? 2 : 0) | (d.left ? 4 : 0) | (d.right ? 8 : 0) | (d.shooting ? 16 : 0);
    if (bits || d.angle !== a.lastAngle) a.lastActive = now;
    // key changes while the tab is hidden can't come from a person at the keyboard
    if (d.hidden && a.lastBits >= 0 && bits !== a.lastBits) a.hidTrans++;
    a.lastBits = bits; a.lastAngle = d.angle; a.lastHidden = !!d.hidden;
    // Aegis: the mouse can't be further from the tank than the edge of the screen (the view is ~1843 units wide at
    // every screen size, × the tank's FOV). Touch aim and World Mode use other camera rules.
    if (!d.touch && !client.world && client.room && !client.room.isSandbox && Number.isFinite(d.mouseX)) {
        const lim = 921.6 * tankViewMul(p) * 1.35 + (d.scope && p.tankType === 'Predator' ? SCOPE_DIST * tankViewMul(p) + 300 : 0);
        if (Math.abs(d.mouseX - p.x) > lim) a.aimOut++; else a.aimIn++;
    }
    // Sentinel: aim precision while shooting at a moving enemy (sampled – every 6th packet)
    if (d.shooting && !client.world && client.room && (++a.aimTick % 6 === 0)) acSampleAim(client, p, d);
}
function acSampleAim(client, p, d) {
    const room = client.room; if (!room.grid) return;
    let best = null, bd = 900 * 900;
    room.grid.eachIn(p.x, p.y, 900, 'entities', e => {
        if (e === p || e.markedForDeletion || !isTankType(e.type) || (e.team && e.team === p.team && room.mode !== 'FFA')) return;
        const dx = e.x - p.x, dy = e.y - p.y, d2 = dx * dx + dy * dy; if (d2 > 300 * 300 && d2 < bd) { bd = d2; best = e; }
    });
    if (!best) return;
    const dx = best.x - p.x, dy = best.y - p.y, dist = Math.sqrt(bd);
    const vx = best.vx || 0, vy = best.vy || 0, lateral = Math.abs((vx * dy - vy * dx) / dist);
    if (lateral < 1.5) return;                                                             // only targets moving across the line of fire count
    const err = Math.abs(Math.atan2(Math.sin(d.angle - Math.atan2(dy, dx)), Math.cos(d.angle - Math.atan2(dy, dx))));
    if (err > 0.35) return;                                                                // not aiming at this one at all
    const A = client.ac.aimErr; A.push(err); if (A.length > 80) A.shift();
}
function acOnClose(client) { if (client.ac) client.ac.closed = true; }

// ---- Aegis Vision: the anticheat's built-in AI (runs in its own worker thread) ---------------------------------------
// It looks at a PNG of the game canvas together with what the server knew at that moment (where every shape and tank
// around the player was) and the client's own numbers (canvas / window sizes, zoom, debug report), and explains what
// it sees. No outside service: everything below is plain JavaScript.
//   1. decode the picture, find the background colour (themes are fine) and every object drawn on it
//   2. place the objects the server knows about on the picture and fit the zoom + offset that explains the most of
//      them – a client that draws the arena smaller than allowed (an FOV hack) fits at another zoom
//   3. look for what the game never draws: lines from the player to enemies (tracers), boxes / rings around objects
//      (ESP), long free lines, a blank or repeated picture, a stretched canvas
//   4. weigh it all into a verdict with a confidence, a written summary, details and findings with marks to draw
function aegisVisionLib() {
    const zlib = require('zlib'), crypto = require('crypto');
    const VIEW_W = 1843.2;                                   // world units across the screen at zoom 1 (every screen size)

    function decodePng(buf) {
        if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG picture');
        let pos = 8, w = 0, h = 0, bd = 0, ct = 0, il = 0; const idat = [];
        while (pos + 8 <= buf.length) {
            const len = buf.readUInt32BE(pos), type = buf.toString('ascii', pos + 4, pos + 8), d = buf.subarray(pos + 8, pos + 8 + len);
            if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bd = d[8]; ct = d[9]; il = d[12]; }
            else if (type === 'IDAT') idat.push(d);
            else if (type === 'IEND') break;
            pos += 12 + len;
        }
        if (!w || !h || w * h > 3e6) throw new Error('bad picture size');
        if (bd !== 8 || il !== 0 || (ct !== 2 && ct !== 6)) throw new Error('unsupported PNG format');
        const bpp = ct === 6 ? 4 : 3, stride = w * bpp;
        const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * h + 64 });
        if (raw.length < (stride + 1) * h) throw new Error('truncated PNG');
        const rgb = new Uint8Array(w * h * 3);
        let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
        for (let y = 0; y < h; y++) {
            const o = y * (stride + 1), f = raw[o];
            for (let i = 0; i < stride; i++) {
                const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
                let x = raw[o + 1 + i];
                if (f === 1) x += a; else if (f === 2) x += b; else if (f === 3) x += (a + b) >> 1;
                else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); x += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
                cur[i] = x & 255;
            }
            for (let x = 0, k = y * w * 3; x < w; x++, k += 3) { const s = x * bpp; rgb[k] = cur[s]; rgb[k + 1] = cur[s + 1]; rgb[k + 2] = cur[s + 2]; }
            const t = prev; prev = cur; cur = t;
        }
        return { w, h, rgb };
    }
    const hex = (r, g, b) => '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
    const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100;
    const fmtK = n => n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';

    function analyze(job) {
        const t0 = Date.now();
        const buf = Buffer.from(String(job.img || ''), 'base64');
        const { w: W, h: H, rgb } = decodePng(buf);
        const N = W * H, M = job.meta || {}, V = job.view || null, D = job.dbg || null;
        const findings = [], details = [], marks = [];
        const F = { fovDev: 0, tracers: 0, hollow: 0, lines: 0, selfLines: 0, blank: 0, replay: 0, aspect: 0, stretch: 0, odd: 0, nomatch: 0, debug: 0 };
        const add = (sev, title, text) => findings.push({ sev, title, text });
        const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);

        // ---------- dimensions ----------
        details.push(['Picture', `${W}×${H} PNG, ${fmtK(buf.length)}`]);
        if (M.cw && M.ch) {
            details.push(['Canvas', `${M.cw}×${M.ch} pixels` + (M.cssW ? `, shown at ${Math.round(M.cssW)}×${Math.round(M.cssH)}` : '') + (M.iw ? ` in a ${M.iw}×${M.ih} window` : '') + (M.dpr ? ` @${r2(M.dpr)}×` : '')]);
            const ia = H / W, ca = M.ch / M.cw;
            if (Math.abs(ia / ca - 1) > 0.03) { F.aspect = 1; add('bad', 'Picture does not match the canvas', `The picture is ${W}×${H} (shape ${r2(ia)}) but the client says its canvas is ${M.cw}×${M.ch} (shape ${r2(ca)}). A real snapshot always has the canvas's shape – this one was made or edited by something else.`); }
            if (M.cssW > 50 && M.cssH > 50) {
                const sa = M.cssH / M.cssW;
                if (Math.abs(ca / sa - 1) > 0.08) {
                    F.stretch = Math.min(2, Math.abs(ca / sa - 1) * 4);
                    const more = ca > sa ? `${Math.round((ca / sa - 1) * 100)}% more of the arena from top to bottom` : `the view squashed`;
                    add('bad', 'Stretched canvas', `The game canvas draws ${M.cw}×${M.ch} but is shown at ${Math.round(M.cssW)}×${Math.round(M.cssH)}, so the player sees ${more}. The game always sizes its canvas to the window.`);
                }
            }
            if (M.iw && M.cssW && Math.abs(M.cssW / M.iw - 1) > 0.15 && !job.world) add('info', 'Canvas narrower than the window', `The canvas covers ${Math.round(M.cssW)} of the ${M.iw} pixels of the window width.`);
        }
        if (job.scr && job.scr[0]) details.push(['Screen', `${job.scr[0]}×${job.scr[1]} @${r2(job.scr[2] || 1)}×`]);

        // ---------- colours: background (the most common colour), foreground mask ----------
        const hist = new Uint32Array(32768), sums = new Float64Array(32768 * 3);
        for (let i = 0; i < N; i += 3) { const k = i * 3, key = (rgb[k] >> 3) << 10 | (rgb[k + 1] >> 3) << 5 | (rgb[k + 2] >> 3); hist[key]++; sums[key * 3] += rgb[k]; sums[key * 3 + 1] += rgb[k + 1]; sums[key * 3 + 2] += rgb[k + 2]; }
        let bk = 0; for (let k = 1; k < 32768; k++) if (hist[k] > hist[bk]) bk = k;
        const BR = sums[bk * 3] / hist[bk], BG = sums[bk * 3 + 1] / hist[bk], BB = sums[bk * 3 + 2] / hist[bk];
        const bgShare = hist[bk] / Math.ceil(N / 3);
        const bgHex = hex(BR, BG, BB), themed = !job.world && Math.hypot(BR - 205, BG - 205, BB - 205) > 12;
        const d2 = i => { const k = i * 3, a = rgb[k] - BR, b = rgb[k + 1] - BG, c = rgb[k + 2] - BB; return a * a + b * b + c * c; };
        const FG_T = 34 * 34;
        const fg = new Uint8Array(N); let fgN = 0;
        for (let i = 0; i < N; i++) if (d2(i) > FG_T) { fg[i] = 1; fgN++; }
        // a strong background grid (the Appearance panel's Grid Alpha) draws full-length rows and columns: not objects
        const gridRow = new Uint8Array(H), gridCol = new Uint8Array(W);
        if (!job.world) {
            const rc = new Uint32Array(H), cc = new Uint32Array(W);
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (fg[y * W + x]) { rc[y]++; cc[x]++; }
            for (let y = 0; y < H; y++) if (rc[y] > W * 0.55) gridRow[y] = 1;
            for (let x = 0; x < W; x++) if (cc[x] > H * 0.55) gridCol[x] = 1;
            let nr = 0, nc = 0; for (const v of gridRow) nr += v; for (const v of gridCol) nc += v;
            if (nr + nc) { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if ((gridRow[y] || gridCol[x]) && fg[i]) { fg[i] = 0; fgN--; } } }
        }
        // TDM bases: tinted squares / strips drawn by the game. The grid shows through them darker than on the open floor,
        // so inside a base its lines stand out as long straight strokes – and the base's own edges sit on grid lines.
        // Grid rows / columns inside each base and a narrow band along its edges are the game's own, not drawings.
        const baseR = [];
        if (V && V.bases && !job.world) {
            const pp = W / (VIEW_W * (V.mul || 1));
            for (const b of V.bases) {
                const x0 = W / 2 + b[0] * pp, y0 = H / 2 + b[1] * pp, x1 = x0 + b[2] * pp, y1 = y0 + b[3] * pp;
                const X0 = Math.max(0, Math.floor(x0 - 6)), Y0 = Math.max(0, Math.floor(y0 - 6)), X1 = Math.min(W - 1, Math.ceil(x1 + 6)), Y1 = Math.min(H - 1, Math.ceil(y1 + 6));
                if (X1 - X0 > 10 && Y1 - Y0 > 10) baseR.push({ x0, y0, x1, y1, X0, Y0, X1, Y1 });
            }
        }
        const clearBases = (mask, frac) => {
            let removed = 0;
            for (const r of baseR) {
                const bw = r.X1 - r.X0 + 1, bh = r.Y1 - r.Y0 + 1, rows = new Uint8Array(H), cols = new Uint8Array(W);
                for (let y = r.Y0; y <= r.Y1; y++) { let c = 0; for (let x = r.X0; x <= r.X1; x++) c += mask[y * W + x]; if (c > bw * frac) rows[y] = 1; }
                for (let x = r.X0; x <= r.X1; x++) { let c = 0; for (let y = r.Y0; y <= r.Y1; y++) c += mask[y * W + x]; if (c > bh * frac) cols[x] = 1; }
                for (let y = r.Y0; y <= r.Y1; y++) for (let x = r.X0; x <= r.X1; x++) {
                    const i = y * W + x; if (!mask[i]) continue;
                    const edge = (Math.abs(x - r.x0) <= 4 || Math.abs(x - r.x1) <= 4) || (Math.abs(y - r.y0) <= 4 || Math.abs(y - r.y1) <= 4);
                    if (edge || rows[y] || cols[x] || rows[y - 1] || rows[y + 1] || cols[x - 1] || cols[x + 1]) { mask[i] = 0; removed++; }
                }
            }
            return removed;
        };
        if (baseR.length) fgN -= clearBases(fg, 0.55);
        details.push(['Colours', job.world ? `World Mode scene, most common colour ${bgHex}` : `background ${bgHex}${themed ? ' (custom theme – allowed)' : ' (default)'} · ${r1(fgN / N * 100)}% of the picture is drawn on`]);

        if (job.prevHash && job.prevHash === hash) { F.replay = 1; add('bad', 'Same picture as last time', 'This snapshot is byte-for-byte identical to the previous one from this player. A live game never draws the exact same frame twice minutes apart – the snapshot is being replayed.'); }

        // ---------- objects: connected areas of drawn pixels ----------
        const lab = new Int32Array(N).fill(-1), stack = new Int32Array(N), blobs = [];
        if (!job.world) for (let s = 0; s < N; s++) {
            if (!fg[s] || lab[s] >= 0) continue;
            const id = blobs.length; let sp = 0; stack[sp++] = s; lab[s] = id;
            let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, x0 = W, x1 = 0, y0 = H, y1 = 0, cr = 0, cg = 0, cb = 0;
            while (sp) {
                const i = stack[--sp], x = i % W, y = (i - x) / W, k = i * 3;
                n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; cr += rgb[k]; cg += rgb[k + 1]; cb += rgb[k + 2];
                if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
                if (x > 0 && fg[i - 1] && lab[i - 1] < 0) { lab[i - 1] = id; stack[sp++] = i - 1; }
                if (x < W - 1 && fg[i + 1] && lab[i + 1] < 0) { lab[i + 1] = id; stack[sp++] = i + 1; }
                if (y > 0 && fg[i - W] && lab[i - W] < 0) { lab[i - W] = id; stack[sp++] = i - W; }
                if (y < H - 1 && fg[i + W] && lab[i + W] < 0) { lab[i + W] = id; stack[sp++] = i + W; }
            }
            const cx = sx / n, cy = sy / n, vxx = sxx / n - cx * cx, vyy = syy / n - cy * cy, vxy = sxy / n - cx * cy;
            const tr = vxx + vyy, det = vxx * vyy - vxy * vxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
            const l1 = tr / 2 + disc, l2 = Math.max(0, tr / 2 - disc);
            blobs.push({ id, n, cx, cy, x0, x1, y0, y1, bw: x1 - x0 + 1, bh: y1 - y0 + 1, rad: Math.sqrt(n / Math.PI), col: [cr / n, cg / n, cb / n],
                len: Math.sqrt(12 * l1), wid: Math.sqrt(12 * l2), ang: Math.atan2(2 * vxy, vxx - vyy) / 2, used: false });
        }
        const big = blobs.filter(b => b.n >= 4 && b.n < N * 0.25);

        // ---------- blank picture ----------
        const fgShare = fgN / N;
        let inView = 0;
        if (V && !job.world) for (const e of V.ents) if (e[0] === 's' || e[0] === 't') inView++;
        if (!job.world && fgShare < 0.0015 && inView >= 4) { F.blank = 1; add('bad', 'Empty picture', `Nothing is drawn on the picture, but the server had ${inView} objects around this player. The canvas was blanked or the snapshot was faked.`); }
        if (job.world && bgShare > 0.985) { F.blank = 1; add('bad', 'Empty picture', 'The World Mode picture is a single colour – the canvas was blanked or the snapshot was faked.'); }

        // ---------- place what the server knows on the picture and fit the zoom ----------
        let fit = null;
        if (V && !job.world && !F.blank) {
            const ppw = W / (VIEW_W * (V.mul || 1));                       // picture pixels per world unit at the allowed zoom
            const C = [W / 2, H / 2];
            const sent = e => !V.vd || (Math.abs(e[1]) < V.vd * 0.97 && Math.abs(e[2]) < (e[0] === 't' ? V.vdy : V.vd) * 0.97);   // what the client was sent
            const preds = V.ents.filter(e => (e[0] === 's' || e[0] === 't') && sent(e)).map(e => ({ k: e[0], dx: e[1], dy: e[2], r: e[3], enemy: !!e[4] }))
                .sort((a, b) => (a.dx * a.dx + a.dy * a.dy) - (b.dx * b.dx + b.dy * b.dy)).slice(0, 90);
            const cand = big.filter(b => b.n >= 5).sort((a, b) => b.n - a.n).slice(0, 350);
            const OMAX = Math.max(12, Math.round(W * 0.06)), BIN = 4, NB = Math.ceil(2 * OMAX / BIN) + 1;
            const votes = new Uint16Array(NB * NB), last = new Int32Array(NB * NB);
            const ks = []; for (let k = 0.4; k <= 1.65; k *= 1.02) ks.push(k); ks.push(1);
            const tally = [];
            for (const k of ks) {
                votes.fill(0); last.fill(-1);
                let best = 0, bi = 0;
                for (let i = 0; i < preds.length; i++) {
                    const p = preds[i], px = C[0] + p.dx * ppw * k, py = C[1] + p.dy * ppw * k, rp = p.r * ppw * k;
                    if (px < -OMAX || py < -OMAX || px > W + OMAX || py > H + OMAX) continue;
                    for (const b of cand) {
                        const ox = b.cx - px; if (ox > OMAX || ox < -OMAX) continue;
                        const oy = b.cy - py; if (oy > OMAX || oy < -OMAX) continue;
                        if (b.rad < rp * 0.3 - 1 || b.rad > rp * 2.4 + 3) continue;
                        const idx = Math.round((oy + OMAX) / BIN) * NB + Math.round((ox + OMAX) / BIN);
                        if (last[idx] === i) continue; last[idx] = i;
                        if (++votes[idx] > best) { best = votes[idx]; bi = idx; }
                    }
                }
                tally.push({ k, votes: best, ox: (bi % NB) * BIN - OMAX, oy: Math.floor(bi / NB) * BIN - OMAX });
            }
            // refine the best few: how many objects really sit where they should
            const refine = t => {
                let m = 0, total = 0; const hit = [];
                for (const p of preds) {
                    const px = C[0] + p.dx * ppw * t.k + t.ox, py = C[1] + p.dy * ppw * t.k + t.oy, rp = p.r * ppw * t.k;
                    const inside = px > rp && py > rp && px < W - rp && py < H - rp;
                    const tol = Math.max(3.5, rp * 0.5); let bb = null, bd = tol * tol;
                    for (const b of cand) { const dx = b.cx - px, dy = b.cy - py, dd = dx * dx + dy * dy; if (dd < bd && b.rad > rp * 0.3 - 1 && b.rad < rp * 2.4 + 3) { bd = dd; bb = b; } }
                    if (bb) { m++; total++; hit.push([p, bb, px, py, rp]); } else if (inside) { total++; hit.push([p, null, px, py, rp]); }
                }
                return { ...t, matched: m, total, hit };
            };
            tally.sort((a, b) => b.votes - a.votes || Math.abs(a.k - 1) - Math.abs(b.k - 1));
            const tops = tally.slice(0, 4).map(refine);
            const at1 = refine(tally.filter(t => t.k === 1).sort((a, b) => b.votes - a.votes)[0]);
            tops.sort((a, b) => b.matched - a.matched || Math.abs(a.k - 1) - Math.abs(b.k - 1));
            let best = tops[0];
            // the normal zoom wins unless another zoom explains clearly more of the picture
            if (!(best.matched >= 6 && Math.abs(best.k - 1) > 0.08 && best.matched >= at1.matched * 1.5 + 2)) best = at1.matched >= best.matched * 0.8 ? at1 : best;
            fit = best; fit.ppw = ppw * fit.k; fit.C = [C[0] + fit.ox, C[1] + fit.oy];
            const zoom = 1 / fit.k;
            const support = fit.matched >= 5 && fit.matched >= fit.total * 0.35;
            details.push(['Objects', `${preds.length} shapes and tanks near the player on the server · ${fit.total} inside the picture · ${fit.matched} found where they belong`]);
            details.push(['Measured zoom', support ? `${zoom.toFixed(2)}× the allowed view (fit on ${fit.matched} objects, offset ${fit.ox >= 0 ? '+' : ''}${fit.ox}, ${fit.oy >= 0 ? '+' : ''}${fit.oy} px)` : `not enough objects to measure (${fit.matched} matched)`]);
            details.push(['Allowed view', `${Math.round(VIEW_W * (V.mul || 1))}×${Math.round(VIEW_W * (V.mul || 1) * H / W)} world units` + (V.mul && V.mul !== 1 ? ` (tank FOV ×${r2(V.mul)})` : '')]);
            if (support && Math.abs(fit.k - 1) > 0.08) {
                F.fovDev = Math.abs(zoom - 1);
                add('bad', zoom > 1 ? 'Zoomed out beyond the allowed view' : 'Zoomed in closer than normal',
                    `${fit.matched} objects line up only if the arena is drawn at ${r2(fit.k)}× the normal size: the player sees ${zoom > 1 ? Math.round((zoom - 1) * 100) + '% further than' : 'less than'} a ${job.tank || 'tank'} may. At the normal zoom only ${at1.matched} objects line up.`);
                marks.push({ t: 'bad', type: 'rect', x: fit.C[0] - W * fit.k / 2, y: fit.C[1] - H * fit.k / 2, w: W * fit.k, h: H * fit.k, label: 'allowed view' });
            } else if (support) add('ok', 'Normal zoom', `${fit.matched} of the ${fit.total} objects in the picture sit exactly where the server has them at the allowed zoom.`);
            if (!support && fit.total >= 10 && fit.matched < fit.total * 0.25 && cand.length >= 8) { F.nomatch = 1; add('warn', 'Picture does not match the game', `The server had ${fit.total} objects in this player's view but only ${fit.matched} could be found in the picture. It may be old, edited, or drawn by a different program.`); }
            for (const [p, b, px, py, rp] of fit.hit) {
                if (b) { b.used = true; marks.push({ t: 'ok', type: 'circle', x: b.cx, y: b.cy, r: Math.max(3, rp) }); }
                else marks.push({ t: 'miss', type: 'circle', x: px, y: py, r: Math.max(3, rp) });
            }
            const missing = fit.hit.filter(h => !h[1]).length;
            if (support && missing > Math.max(4, fit.total * 0.3)) add('info', 'Objects not drawn', `${missing} objects the server sent are not in the picture (hidden by a mod, or covered by something).`);

            // ---------- everything the server knows explains a part of the picture ----------
            const all = V.ents.map(e => ({ k: e[0], x: fit.C[0] + e[1] * fit.ppw, y: fit.C[1] + e[2] * fit.ppw, r: Math.max(2, e[3] * fit.ppw), enemy: !!e[4], ff: !!e[5] }));
            const self = { x: fit.C[0] + (V.sdx || 0) * fit.ppw, y: fit.C[1] + (V.sdy || 0) * fit.ppw, r: Math.max(3, (V.selfR || 20) * fit.ppw) };
            // maze walls and the shaded area outside the arena are the game's own
            const walls = (V.walls || []).map(w => [fit.C[0] + w[0] * fit.ppw - 6, fit.C[1] + w[1] * fit.ppw - 6, w[2] * fit.ppw + 12, w[3] * fit.ppw + 12]);
            const B = V.bounds ? [fit.C[0] + V.bounds[0] * fit.ppw, fit.C[1] + V.bounds[1] * fit.ppw, fit.C[0] + V.bounds[2] * fit.ppw, fit.C[1] + V.bounds[3] * fit.ppw] : null;
            const onWall = b => walls.some(w => b.x0 >= w[0] && b.y0 >= w[1] && b.x1 <= w[0] + w[2] && b.y1 <= w[1] + w[3]) ||
                walls.some(w => b.cx > w[0] && b.cy > w[1] && b.cx < w[0] + w[2] && b.cy < w[1] + w[3] && b.n > 0.4 * b.bw * b.bh);
            const outside = b => B && (b.cx < B[0] || b.cy < B[1] || b.cx > B[2] || b.cy > B[3]);
            if (walls.length) details.push(['Maze', `${walls.length} wall${walls.length > 1 ? 's' : ''} in view – the game's own, not counted`]);
            const explained = b => {
                if (onWall(b) || outside(b)) return true;
                if (Math.hypot(b.cx - self.x, b.cy - self.y) < self.r * 3.2 + 10) return true;
                if (b.cy > self.y && b.cy < self.y + self.r * 4 + 30 && Math.abs(b.cx - self.x) < W * 0.25) return true;   // text under your own tank
                for (const e of all) {
                    const dx = b.cx - e.x, dy = b.cy - e.y, rr = e.r * (e.k === 't' ? 3.2 : 1.8) + 6;
                    if (dx * dx + dy * dy < rr * rr) return true;
                }
                return false;
            };
            // round, filled blobs are bullets and effects that moved since the server's look (cheats draw lines, boxes and text)
            const compact = b => b.n / (b.bw * b.bh) > 0.55 && Math.max(b.bw, b.bh) / Math.min(b.bw, b.bh) < 1.6;
            const odd = big.filter(b => !b.used && b.n >= 25 && !compact(b) && !explained(b));
            let oddArea = 0; for (const b of odd) oddArea += b.n;

            // ---------- thin strokes: what lines, outlines and text are made of ----------
            // a thin stroke is a ridge: different from the pixels 3 px away on both sides, which match each other
            // (works on any background, also inside a tinted area; filled shapes and their outlines are not ridges)
            const cd = (i, j) => { const a = rgb[i * 3] - rgb[j * 3], b = rgb[i * 3 + 1] - rgb[j * 3 + 1], c = rgb[i * 3 + 2] - rgb[j * 3 + 2]; return a * a + b * b + c * c; };
            const RT = 24 * 24, RS = 18 * 18, thin = new Uint8Array(N);
            const dirs = [[3, 0], [0, 3], [2, 2], [2, -2]];
            for (let y = 3; y < H - 3; y++) for (let x = 3; x < W - 3; x++) {
                const i = y * W + x;
                for (const [ox, oy] of dirs) {
                    const l = i - oy * W - ox, r = i + oy * W + ox;
                    if (cd(i, l) > RT && cd(i, r) > RT && cd(l, r) < RS) { thin[i] = 1; break; }
                }
                if (gridRow[y] || gridCol[x] || gridRow[y - 1] || gridRow[y + 1] || gridCol[x - 1] || gridCol[x + 1]) thin[i] = 0;
            }
            {   // fainter grids show up as long thin rows / columns only
                const rt = new Uint32Array(H), ct = new Uint32Array(W);
                for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (thin[y * W + x]) { rt[y]++; ct[x]++; }
                const gr = new Uint8Array(H), gc = new Uint8Array(W);
                for (let y = 0; y < H; y++) if (rt[y] > W * 0.35) gr[y] = 1;
                for (let x = 0; x < W; x++) if (ct[x] > H * 0.35) gc[x] = 1;
                for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (gr[y] || gc[x] || (y > 0 && gr[y - 1]) || gr[y + 1] || (x > 0 && gc[x - 1]) || gc[x + 1]) thin[y * W + x] = 0;
            }
            clearBases(thin, 0.35);                                        // grid lines and edges of the team bases
            if (baseR.length) details.push(['Team bases', `${baseR.length} in view – their tint and edges are the game's own, not counted`]);
            // nothing on a maze wall or outside the arena counts as a drawn line (wall seams, the edge shading's grid)
            if (walls.length || B) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                if (!thin[y * W + x]) continue;
                if ((B && (x < B[0] || y < B[1] || x > B[2] || y > B[3])) || walls.some(w => x >= w[0] && y >= w[1] && x <= w[0] + w[2] && y <= w[1] + w[3])) thin[y * W + x] = 0;
            }
            const isThin = (x, y) => { x = Math.round(x); y = Math.round(y); return x >= 0 && y >= 0 && x < W && y < H && thin[y * W + x] === 1; };
            // the server's tanks moved a little since its look: snap each to the tank-sized object nearest to it
            const tanks = all.filter(e => e.k === 't').map(e => {
                let bb = null, bd = Math.pow(Math.max(40, e.r * 3), 2);
                for (const b of big) { if (b.rad < e.r * 0.5 || b.rad > e.r * 3) continue; const dx = b.cx - e.x, dy = b.cy - e.y, dd = dx * dx + dy * dy; if (dd < bd) { bd = dd; bb = b; } }
                return bb ? { ...e, x: bb.cx, y: bb.cy, blob: bb } : e;
            });
            const nearTank = (x, y, pad) => tanks.find(t => Math.hypot(t.x - x, t.y - y) < t.r * 2 + (pad || 30));

            // lines that start at the player: count thin pixels by direction from the player's tank (a Hough vote)
            const NBA = 720, cnt = new Uint16Array(NBA), tmn = new Float32Array(NBA).fill(1e9), tmx = new Float32Array(NBA);
            const tS = self.r * 2.4 + 6;
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                if (!thin[y * W + x]) continue;
                const dx = x - self.x, dy = y - self.y, t = Math.hypot(dx, dy); if (t < tS) continue;
                const k = Math.floor((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI) * NBA) % NBA;
                cnt[k]++; if (t < tmn[k]) tmn[k] = t; if (t > tmx[k]) tmx[k] = t;
            }
            // candidate directions, then walk each one out from the tank: a drawn line is one continuous stroke
            // (a row of bullets is dots with gaps, a box edge does not start at the tank)
            const cands = [];
            for (let k = 0; k < NBA; k++) { const c = cnt[(k + NBA - 1) % NBA] + cnt[k] + cnt[(k + 1) % NBA]; if (c >= 30 && tmn[k] <= tS + 25) cands.push({ k, c }); }
            cands.sort((p, q) => q.c - p.c);
            const isFg = (x, y) => { x = Math.round(x); y = Math.round(y); return x >= 0 && y >= 0 && x < W && y < H && fg[y * W + x] === 1; };
            const walk = ang => {
                const ux = Math.cos(ang), uy = Math.sin(ang); let a0 = -1, last = -1, hits = 0, over = 0, overRun = 0, open = 0;
                for (let t = tS; t < W + H; t += 1) {
                    const x = self.x + ux * t, y = self.y + uy * t; if (x < 3 || y < 3 || x > W - 4 || y > H - 4) break;
                    let hit = false; for (const o of [0, -1, 1, -2, 2]) if (isThin(x - uy * o, y + ux * o)) { hit = true; break; }
                    if (hit) { if (a0 < 0) { if (t > tS + 25) break; a0 = t; } last = t; hits++; overRun = 0; if (!isFg(x - uy * 4, y + ux * 4) && !isFg(x + uy * 4, y - ux * 4)) open++; }
                    else if (a0 >= 0 && fg[Math.round(y) * W + Math.round(x)] && overRun < 40) { over++; overRun++; last = t; }   // crossing an object
                    else if (a0 >= 0 && t - last > 6) break;
                }
                return a0 < 0 ? null : { a0, a1: last, hits, cov: hits / Math.max(1, last - a0 + 1 - over), all: hits / Math.max(1, last - a0 + 1), open: open / Math.max(1, hits), ux, uy };
            };
            const keep = [];
            for (const c of cands.slice(0, 60)) {
                if (keep.some(q => Math.min(Math.abs(q.k - c.k), NBA - Math.abs(q.k - c.k)) <= 6)) continue;
                let best = null;
                for (let d = -1.5; d <= 1.5; d += 0.15) { const w = walk((c.k + 0.5 + d) / NBA * 2 * Math.PI - Math.PI); if (w && w.cov >= 0.6 && (!best || w.hits > best.hits)) best = w; }
                if (best && best.a1 - best.a0 >= 50 && best.cov >= 0.6 && best.all >= 0.45 && best.hits >= 35 && best.open >= 0.5) keep.push({ k: c.k, ...best });   // through open arena, not along a stream of bullets
            }
            let toEnemy = 0, toThing = 0;
            for (const r of keep.slice(0, 24)) {
                const ex = self.x + r.ux * r.a1, ey = self.y + r.uy * r.a1;
                const tk = nearTank(ex, ey, 40), en = tk && tk.enemy;
                if (en) toEnemy++; else toThing++;
                marks.push({ t: 'bad', type: 'line', x1: self.x + r.ux * r.a0, y1: self.y + r.uy * r.a0, x2: ex, y2: ey, label: en ? 'tracer' : 'line' });
            }
            F.tracers = keep.length ? Math.min(4, toEnemy + toThing * 0.6) : 0;
            if (keep.length) add('bad', toEnemy ? 'Lines from the player to enemies' : 'Lines drawn out of the player',
                `${keep.length} thin straight line${keep.length > 1 ? 's start' : ' starts'} at this player's tank` + (toEnemy ? ` – ${toEnemy} end${toEnemy > 1 ? '' : 's'} on an enemy tank` : '') + (toThing ? `${toEnemy ? ', ' : ' – '}${toThing} lead${toThing > 1 ? '' : 's'} elsewhere (aim or prediction lines)` : '') + `. The game never draws lines from a tank; cheats call these "tracers".`);

            // outlined boxes: two matching vertical strokes joined by a horizontal one (ESP boxes)
            const hr = [], vr = [];
            for (let y = 0; y < H; y++) { let x0 = -1, gap = 0; for (let x = 0; x <= W; x++) { const on = x < W && thin[y * W + x]; if (on) { if (x0 < 0) x0 = x; gap = 0; } else if (x0 >= 0 && ++gap > 2) { const x1 = x - gap; if (x1 - x0 >= 12) hr.push({ y, x0, x1 }); x0 = -1; gap = 0; } } }
            for (let x = 0; x < W; x++) { let y0 = -1, gap = 0; for (let y = 0; y <= H; y++) { const on = y < H && thin[y * W + x]; if (on) { if (y0 < 0) y0 = y; gap = 0; } else if (y0 >= 0 && ++gap > 2) { const y1 = y - gap; if (y1 - y0 >= 12) vr.push({ x, y0, y1 }); y0 = -1; gap = 0; } } }
            const boxes = [], minBox = Math.max(14, self.r * 1.5);           // an ESP box is bigger than a tank body
            if (hr.length < 3000 && vr.length < 3000) for (let i = 0; i < vr.length; i++) for (let j = 0; j < vr.length; j++) {
                const A = vr[i], B = vr[j]; const dx = B.x - A.x;
                if (dx < minBox || dx > 360 || A.y1 - A.y0 < minBox || Math.abs(A.y0 - B.y0) > 5 || Math.abs(A.y1 - B.y1) > 5) continue;
                const y0 = Math.min(A.y0, B.y0), y1 = Math.max(A.y1, B.y1);
                let inn = 0, area = 0;                                         // an outline is empty inside (text is not)
                for (let y = y0 + 3; y < y1 - 3; y += 2) for (let x = A.x + 3; x < B.x - 3; x += 2) { area++; if (thin[y * W + x]) inn++; }
                if (!area || inn / area > 0.12) continue;
                const joined = hr.some(h => (Math.abs(h.y - y0) <= 3 || Math.abs(h.y - y1) <= 3) && Math.min(h.x1, B.x) - Math.max(h.x0, A.x) >= dx * 0.7);
                if (!joined || boxes.some(q => Math.abs(q.x - A.x) < 6 && Math.abs(q.y - y0) < 6 && Math.abs(q.w - dx) < 8)) continue;
                boxes.push({ x: A.x, y: y0, w: dx, h: y1 - y0 });
            }
            for (const q of boxes.slice(0, 12)) {
                const inside = all.filter(e => e.x > q.x && e.x < q.x + q.w && e.y > q.y && e.y < q.y + q.h);
                const nT = inside.filter(e => e.k === 't').length;
                marks.push({ t: 'bad', type: 'rect', x: q.x, y: q.y, w: q.w, h: q.h, label: 'box' });
                q.what = nT ? nT + ' tank' + (nT > 1 ? 's' : '') : inside.length ? inside.length + ' object' + (inside.length > 1 ? 's' : '') : 'an empty spot';
            }
            if (boxes.length) { F.hollow += Math.min(3, boxes.length); add('bad', 'Boxes drawn around objects', `${boxes.length} rectangle outline${boxes.length > 1 ? 's' : ''} (around ${boxes.slice(0, 4).map(q => q.what).join(', ')}). The game never outlines anything – this is how ESP cheats mark targets.`); }

            // rings around tanks (a force field's dashed ring is the game's own)
            let rings = 0;
            for (const t of tanks) {
                if (t.ff || boxes.some(q => t.x > q.x && t.x < q.x + q.w && t.y > q.y && t.y < q.y + q.h)) continue;
                for (let rr = Math.max(8, t.r * 1.4); rr < t.r * 4.5 + 10; rr += 1) {
                    let on = 0; for (let k = 0; k < 90; k++) { const a = k / 90 * 2 * Math.PI; if (isThin(t.x + Math.cos(a) * rr, t.y + Math.sin(a) * rr)) on++; }
                    if (on >= 60) { rings++; marks.push({ t: 'bad', type: 'circle', x: t.x, y: t.y, r: rr, label: 'ring' }); break; }
                }
            }
            if (rings) { F.hollow += Math.min(3, rings); add('bad', 'Rings drawn around tanks', `${rings} tank${rings > 1 ? 's have' : ' has'} a thin circle drawn around ${rings > 1 ? 'them' : 'it'} that the game does not draw (target markers).`); }

            // other outlines that enclose something (boxes or rings not caught above)
            for (const b of big) {
                if (b.bw < minBox || b.bh < minBox || b.n < 30 || b.n / (b.bw * b.bh) > 0.3 || onWall(b) || outside(b)) continue;
                if (boxes.some(q => Math.abs(q.x - b.x0) < 8 && Math.abs(q.y - b.y0) < 8)) continue;
                let edge = 0, ring = 0; const ex = (b.x0 + b.x1) / 2, ey = (b.y0 + b.y1) / 2, ax = b.bw / 2, ay = b.bh / 2;
                for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
                    if (lab[y * W + x] !== b.id) continue;
                    if (x - b.x0 < 3 || b.x1 - x < 3 || y - b.y0 < 3 || b.y1 - y < 3) edge++;
                    const q = Math.hypot((x - ex) / ax, (y - ey) / ay); if (q > 0.8 && q < 1.12) ring++;
                }
                const corner = (cx, cy) => { for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) if (x >= 0 && y >= 0 && x < W && y < H && lab[y * W + x] === b.id) return 1; return 0; };
                const corners = corner(b.x0, b.y0) + corner(b.x1, b.y0) + corner(b.x0, b.y1) + corner(b.x1, b.y1);
                const isBox = edge / b.n > 0.78 && corners >= 3, isRing = !isBox && corners <= 1 && ring / b.n > 0.8;
                if (!isBox && !isRing) continue;
                if (Math.hypot(ex - self.x, ey - self.y) < self.r * 0.6 && Math.max(ax, ay) < self.r * 4) continue;      // your own shield bubble
                const inside = all.filter(e => Math.abs(e.x - ex) < ax * 0.8 && Math.abs(e.y - ey) < ay * 0.8 && e.k !== 'b');
                if (!inside.length || (isRing && inside.some(e => e.ff))) continue;                                  // fading bullets and shapes leave empty rings
                F.hollow += inside.length ? 1 : 0.5; b.used = true;
                marks.push({ t: 'bad', type: isBox ? 'rect' : 'ellipse', x: b.x0, y: b.y0, w: b.bw, h: b.bh, label: isBox ? 'box' : 'ring' });
                add('bad', isBox ? 'Box drawn around an object' : 'Ring drawn around an object', `A ${isBox ? 'rectangle' : 'circle'} outline ${b.bw}×${b.bh} px in ${hex(...b.col)} ${inside.length ? 'surrounds ' + inside.length + ' object' + (inside.length > 1 ? 's' : '') : 'sits on an empty area'}. The game never outlines objects.`);
            }

            // long free lines anywhere else
            for (const b of big) {
                if (b.used || b.len < 50 || b.wid > 3.5 || b.n / b.len > 4.5 || onWall(b) || outside(b)) continue;
                F.lines++; b.used = true;
                const hx = Math.cos(b.ang) * b.len / 2, hy = Math.sin(b.ang) * b.len / 2;
                marks.push({ t: 'bad', type: 'line', x1: b.cx - hx, y1: b.cy - hy, x2: b.cx + hx, y2: b.cy + hy, label: 'line' });
                if (F.lines === 1) add('warn', 'Long straight line', `A ${Math.round(b.len)} px straight line in ${hex(...b.col)} is drawn on the arena where the game draws none (aim or prediction lines look like this).`);
            }
            // your own tank grown into a web of strokes that the ray count above did not explain
            const sb = (() => { const i = Math.round(self.y) * W + Math.round(self.x); return i >= 0 && i < N && lab[i] >= 0 ? blobs[lab[i]] : null; })();
            if (!keep.length && sb && sb.n < N * 0.25 && Math.max(sb.bw, sb.bh) > self.r * 8 + 30 && sb.n / (sb.bw * sb.bh) < 0.2) {
                F.selfLines = 1; sb.used = true; marks.push({ t: 'bad', type: 'rect', x: sb.x0, y: sb.y0, w: sb.bw, h: sb.bh, label: 'attached lines' });
                add('bad', 'Lines attached to the player', `Thin structures reach ${Math.round(Math.max(sb.bw, sb.bh) / 2)} px out of this player's own tank (a tank is ${Math.round(self.r * 2)} px wide here).`);
            }
            if (keep.length && sb && Math.max(sb.bw, sb.bh) > self.r * 8) sb.used = true;
            for (const q of boxes) for (const b of big) if (!b.used && b.cx >= q.x - 3 && b.cx <= q.x + q.w + 3 && b.cy >= q.y - 3 && b.cy <= q.y + q.h + 3 && (b.x0 <= q.x + 3 || b.x1 >= q.x + q.w - 3 || b.y0 <= q.y + 3 || b.y1 >= q.y + q.h - 3)) b.used = true;
            const oddLeft = odd.filter(b => !b.used);
            F.odd = Math.min(1, oddLeft.reduce((s, b) => s + b.n, 0) / Math.max(1, fgN) * 4);
            for (const b of oddLeft.slice(0, 15)) marks.push({ t: 'odd', type: 'rect', x: b.x0, y: b.y0, w: b.bw, h: b.bh });
            if (oddLeft.length) add(oddLeft.length > 6 ? 'warn' : 'info', 'Things the server does not know about', `${oddLeft.length} drawn area${oddLeft.length > 1 ? 's' : ''} (${r1(oddArea / N * 100)}% of the picture) match nothing the server had there. Effects, text and mods can cause a few; many is unusual.`);
            if (!findings.some(f => f.sev === 'bad' || f.sev === 'warn')) add('ok', 'Nothing drawn over the game', 'No lines, boxes, rings or markers that the game does not draw itself.');
        } else if (job.world) {
            add('info', 'World Mode picture', 'The object-by-object check runs in the arenas. In World Mode the picture, the canvas sizes and the debug data are checked.');
        }

        // ---------- debug data from the client ----------
        if (D) {
            const parts = [];
            const expBase = M.cw ? VIEW_W / M.cw : 0;
            if (expBase && Number.isFinite(D.base)) { const ok = Math.abs(D.base / expBase - 1) < 0.05; parts.push(`base zoom ${(+D.base).toFixed(3)} ${ok ? '✓' : '✗ (expected ' + expBase.toFixed(3) + ')'}`); if (!ok) { F.debug += 1.5; add('bad', 'Zoom number changed', `The client's base zoom is ${(+D.base).toFixed(3)}, but a ${M.cw} px wide canvas must use ${expBase.toFixed(3)}.`); } }
            const g = D.globals || [], nv = D.natives || [], ov = D.overlays || [], ex = D.ext || [];
            parts.push(`${g.length} game function${g.length === 1 ? '' : 's'} replaced`, `${nv.length} browser function${nv.length === 1 ? '' : 's'} hooked`, `${ov.length} overlay${ov.length === 1 ? '' : 's'}`, `${ex.length} outside script${ex.length === 1 ? '' : 's'}`, `${D.untrusted || 0} scripted input events`);
            details.push(['Debug data', parts.join(' · ')]);
            if (g.length) { F.debug += 1.5; add('bad', 'Game code replaced', `These game functions were swapped for other code: ${g.slice(0, 6).join(', ')}. Zoom hacks and ESP do this.`); }
            if (nv.length) { F.debug += nv.some(n => /WebSocket|toString|dispatchEvent/.test(n)) ? 1 : 0.4; add(nv.some(n => /WebSocket|toString|dispatchEvent/.test(n)) ? 'bad' : 'warn', 'Browser functions hooked', `Hooked: ${nv.slice(0, 6).join(', ')}. Drawing hooks (ctx.*) are used by both theme mods and overlays; WebSocket / toString / dispatchEvent hooks are not needed by themes.`); }
            if (ov.length) { F.debug += 1; add('bad', 'Overlay over the game', `${ov.map(o => `${o.tag}${o.id ? '#' + o.id : ''} ${o.w}×${o.h}`).slice(0, 3).join(', ')} covers the game and lets clicks through – the usual way to draw ESP on top.`); }
            if (ex.length) add('info', 'Outside scripts', `Loaded from other sites: ${ex.slice(0, 4).join(', ')}. Theme and quality-of-life mods are allowed; this is only noted.`);
            if ((D.untrusted || 0) > 30) { F.debug += 0.8; add('warn', 'Scripted input', `${D.untrusted} key or mouse events were made by a script, not by a person.`); }
            if (D.hidden) add('info', 'Hidden tab', 'The game tab was in the background when the snapshot was taken.');
        }

        // ---------- the verdict: a small logistic model over everything above ----------
        const z = -4.2 + 14 * Math.max(0, F.fovDev - 0.05) + 4.5 * F.tracers + 4.5 * Math.min(3, F.hollow) + 1.3 * Math.min(3, F.lines) + 3.2 * F.selfLines
            + 6 * F.blank + 6 * F.replay + 5 * F.aspect + 2.5 * F.stretch + 1.6 * F.odd + 1.8 * F.nomatch + 2.4 * Math.min(3, F.debug);
        const p = 1 / (1 + Math.exp(-z));
        const verdict = p >= 0.8 ? 'cheat' : p >= 0.5 ? 'suspicious' : 'clean';
        const bad = findings.filter(f => f.sev === 'bad'), warn = findings.filter(f => f.sev === 'warn');
        let summary = job.world ? `World Mode picture, ${W}×${H}. ` : `Arena picture (${job.mode || 'arena'}${job.tank ? ', ' + job.tank : ''}), ${W}×${H} from a ${M.cw || '?'}×${M.ch || '?'} canvas. `;
        if (fit && !job.world) summary += fit.matched >= 5 ? `${fit.matched} of the ${fit.total} objects the server had in view were found in their places at ${(1 / fit.k).toFixed(2)}× zoom. ` : `Too few objects matched the game state (${fit.matched}). `;
        summary += bad.length ? `Cheat signs: ${bad.map(f => f.title.toLowerCase()).join('; ')}.` : warn.length ? `Unusual: ${warn.map(f => f.title.toLowerCase()).join('; ')}.` : 'Nothing that the game does not draw itself.';
        details.push(['Analysis', `Aegis Vision 1.0 · ${Date.now() - t0} ms`]);
        return { model: 'Aegis Vision 1.0', verdict, p: r2(p), confidence: r2(verdict === 'clean' ? 1 - p : p), summary, details, findings, marks: marks.slice(0, 160).map(m => { const o = {}; for (const k in m) o[k] = typeof m[k] === 'number' ? Math.round(m[k] * 10) / 10 : m[k]; return o; }),
            size: [W, H], hash, features: Object.fromEntries(Object.entries(F).map(([k, v]) => [k, r2(v)])), fov: fit ? { k: r2(fit.k), matched: fit.matched, total: fit.total } : null, ms: Date.now() - t0 };
    }
    return { analyze, decodePng };
}

// ---- Aegis: integrity reports and snapshots ------------------------------------------------------------------------
function acRequestCheck(client) {
    const a = acState(client), n = crypto.randomBytes(6).toString('hex');
    a.pending = { n, at: acNow(), kind: 'check' };
    AC.stats.checks++;
    wsSendObj(client.ws, { type: 'ac_req', n });
}
function acRequestSnap(client) {
    const a = acState(client), n = crypto.randomBytes(6).toString('hex');
    a.snapPending = { n, at: acNow(), view: acSnapView(client) };
    wsSendObj(client.ws, { type: 'ac_snap', n });
}
// what the server knows around the player right now – the client draws its picture within a few frames of this
function acSnapView(client) {
    const p = client.player, room = client.room;
    if (!p || p.markedForDeletion || !room || client.world || room.mode === 'WORLD' || !room.grid) return null;
    const mul = tankViewMul(p), f = viewFocus(p, mul), R = 1250 * mul, ents = [];
    const enemyOf = e => !(e.team && e.team === p.team && room.mode !== 'FFA');
    room.grid.eachIn(f.x, f.y, R, 'entities', e => {
        if (e === p || e.markedForDeletion) return;
        const t = isTankType(e.type); if (t && e.opacity != null && e.opacity < 0.5) return;
        ents.push([t ? 't' : 's', Math.round(e.x - f.x), Math.round(e.y - f.y), Math.round(e.radius || 20), t && enemyOf(e) ? 1 : 0, t && e.getPowerupActive && e.getPowerupActive('forceField') ? 1 : 0]);
    });
    room.grid.eachIn(f.x, f.y, R, 'bullets', b => { if (ents.length < 600) ents.push(['b', Math.round(b.x - f.x), Math.round(b.y - f.y), Math.round(b.r || 8), 0]); });
    room.grid.eachIn(f.x, f.y, R, 'drones', d => { if (ents.length < 700 && !d.markedForDeletion) ents.push(['d', Math.round(d.x - f.x), Math.round(d.y - f.y), Math.round(d.radius || 10), 0]); });
    // maze walls and the arena's edge are drawn by the game too
    const walls = room.maze ? (room.maze.rects || []).filter(([x, y, w, h]) => x < f.x + R && x + w > f.x - R && y < f.y + R && y + h > f.y - R).slice(0, 120)
        .map(([x, y, w, h]) => [Math.round(x - f.x), Math.round(y - f.y), Math.round(w), Math.round(h)]) : [];
    const S = room.size || 0, bounds = S ? [Math.round(-f.x), Math.round(-f.y), Math.round(S - f.x), Math.round(S - f.y)] : null;
    // team bases (the tinted areas the client draws in 2TDM / 4TDM)
    const bases = tdmBaseRects(room.mode).filter(([x, y, w, h]) => x < f.x + R && x + w > f.x - R && y < f.y + R && y + h > f.y - R)
        .map(([x, y, w, h]) => [Math.round(x - f.x), Math.round(y - f.y), Math.round(w), Math.round(h)]);
    return { walls, bounds, bases, mul, vd: VIEW_DISTANCE * mul, vdy: VIEW_DISTANCE * mul / 1.8, sdx: Math.round(p.x - f.x), sdy: Math.round(p.y - f.y), selfR: p.radius || 20, scoped: !!f.scoped, ents };
}
// ---- Aegis Vision worker: started on the first snapshot, stopped after 5 idle minutes (it holds ~20 MB) ----
const AV = { worker: null, seq: 0, wait: new Map(), idleT: null };
function avStop() { if (AV.worker) { const w = AV.worker; AV.worker = null; w.terminate().catch(() => { }); } for (const [, r] of AV.wait) r.reject(new Error('vision worker stopped')); AV.wait.clear(); }
function avRun(job) {
    return new Promise((resolve, reject) => {
        if (!AV.worker) {
            AV.worker = new Worker(__filename, { workerData: { role: 'vision' }, resourceLimits: { maxOldGenerationSizeMb: 128 } });
            AV.worker.on('message', m => { const r = AV.wait.get(m.id); if (!r) return; AV.wait.delete(m.id); clearTimeout(r.t); m.err ? r.reject(new Error(m.err)) : r.resolve(m.res); });
            AV.worker.on('error', e => { console.error('[Aegis Vision]', e.message); avStop(); });
            AV.worker.on('exit', () => { AV.worker = null; });
        }
        const id = ++AV.seq;
        AV.wait.set(id, { resolve, reject, t: setTimeout(() => { if (AV.wait.delete(id)) reject(new Error('analysis took too long')); }, 20000) });
        AV.worker.postMessage({ id, job });
        clearTimeout(AV.idleT); AV.idleT = setTimeout(() => { if (!AV.wait.size) avStop(); }, 5 * 60000);
    });
}
const AC_HARD_NATIVES = new Set(['WebSocket.send', 'Function.toString', 'EventTarget.dispatchEvent']);
function acOnReport(client, d) {
    const a = acState(client);
    if (!a.pending || d.n !== a.pending.n) return;
    a.pending = null; a.missed = 0;
    const r = d.r || {}, p = client.player;
    a.lastReport = { at: acNow(), fov: r.fov, base: r.base, cw: r.cw, ch: r.ch, natives: (r.natives || []).slice(0, 12), globals: (r.globals || []).slice(0, 12),
        overlays: (r.overlays || []).slice(0, 6), ext: (r.ext || []).slice(0, 6), untrusted: r.untrusted || 0, ver: r.ver };
    // field of view: the client's own numbers must match what its tank allows (arena only)
    if (p && !client.world && r.cw > 200 && Number.isFinite(r.fov) && Number.isFinite(r.base)) {
        const base = 1843.2 / r.cw, exp = base * tankViewMul(p);
        if (Math.abs(r.base / base - 1) > 0.05) acSignal(client, 'fov_modified', 50, `base zoom ${(+r.base).toFixed(3)} instead of ${base.toFixed(3)}`);
        else if (r.fov > exp * 1.18 && r.fovT > exp * 1.18) acSignal(client, 'fov_modified', 50, `zoom ${(+r.fov).toFixed(3)} with a ${p.tankType} (max ${exp.toFixed(3)})`);
    }
    if (r.globals && r.globals.length) acSignal(client, 'game_code_modified', 40, 'replaced: ' + r.globals.slice(0, 6).join(', '));
    if (r.natives && r.natives.length) {
        const hard = r.natives.filter(n => AC_HARD_NATIVES.has(n));
        acSignal(client, 'client_hooks', hard.length ? 30 : 12, 'hooked: ' + r.natives.slice(0, 6).join(', '));
    }
    if (r.overlays && r.overlays.length) acSignal(client, 'overlay', 35, r.overlays.slice(0, 3).map(o => `${o.tag}${o.id ? '#' + o.id : ''} ${o.w}×${o.h}`).join(', '));
    if (r.untrusted > 30) acSignal(client, 'synthetic_input', 30, `${r.untrusted} scripted key / mouse events`);
    a.foreign = !!((r.ext && r.ext.length) || (r.natives && r.natives.length) || (r.overlays && r.overlays.length));
    if (a.foreign) a.nextSnap = Math.min(a.nextSnap, acNow() + rnd(5000, 20000));          // something unusual: take a look
}
function acOnSnap(client, d) {
    const a = acState(client);
    if (!a.snapPending || d.n !== a.snapPending.n) return;
    const pend = a.snapPending; a.snapPending = null;
    const img = String(d.img || '');
    const png = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img), jpg = !png && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(img);
    if ((!png && !jpg) || img.length > 480000) return;
    const user = client.dbId ? Users.get(client.dbId) : null, room = client.room;
    const snap = { id: ++AC.snapSeq, at: acNow(), cid: client.cid, user: client.dbId || null, name: (client.player && client.player.name) || (user && user.username) || 'Player',
        img, thumb: String(d.thumb || '').slice(0, 30000), w: +d.w || 0, h: +d.h || 0, tank: client.player && client.player.tankType, room: room ? room.id : (client.world ? 'WORLD' : ''),
        score: Math.round(a.score.aegis), overlays: (d.overlays || 0), ai: null };
    if (!/^data:image\/(jpeg|png);base64,/.test(snap.thumb)) snap.thumb = null;
    AC.snaps.push(snap); if (AC.snaps.length > 30) AC.snaps.shift();
    a.lastSnapId = snap.id; AC.stats.snaps++;
    if (!png) { snap.ai = { error: 'Old game client – sent a JPEG, which Aegis Vision does not analyse.' }; return; }
    if (!AC.cfg.ai) { snap.ai = { error: 'Vision checks are turned off in the settings.' }; return; }
    const now = acNow();
    if (now - AC.aiHour.start > 3600000) AC.aiHour = { start: now, n: 0 };
    if (AC.aiHour.n >= AC.cfg.aiPerHour) { snap.ai = { error: `Hourly limit of ${AC.cfg.aiPerHour} vision checks reached.` }; return; }
    AC.aiHour.n++;
    const m = d.meta && typeof d.meta === 'object' ? d.meta : {}, num = v => Number.isFinite(+v) ? +v : 0;
    const dbg = d.dbg && typeof d.dbg === 'object' ? { base: num(d.dbg.base), fov: num(d.dbg.fov), untrusted: num(d.dbg.untrusted), hidden: !!d.dbg.hidden,
        natives: (d.dbg.natives || []).slice(0, 12).map(String), globals: (d.dbg.globals || []).slice(0, 12).map(String), ext: (d.dbg.ext || []).slice(0, 6).map(x => String(x).slice(0, 120)),
        overlays: (d.dbg.overlays || []).slice(0, 6).map(o => ({ tag: String(o.tag || '').slice(0, 10), id: String(o.id || '').slice(0, 30), w: num(o.w), h: num(o.h) })) } : null;
    const job = { img: img.slice(img.indexOf(',') + 1), world: !!client.world || !pend.view, mode: room ? room.mode : 'WORLD', tank: snap.tank,
        meta: { cw: num(m.cw), ch: num(m.ch), iw: num(m.iw), ih: num(m.ih), dpr: num(m.dpr), cssW: num(m.cssW), cssH: num(m.cssH) },
        view: pend.view, dbg, scr: a.scr, prevHash: a.lastSnapHash || '' };
    AC.stats.ai++;
    avRun(job).then(res => {
        snap.ai = res; a.lastSnapHash = res.hash;
        if (client.closed) return;
        const bad = res.findings.filter(f => f.sev === 'bad').map(f => f.title).join('; ');
        if (res.features.blank || res.features.replay || res.features.aspect) acSignal(client, 'snapshot_forged', 45, `Aegis Vision: ${bad}`);
        else if (res.features.fovDev > 0.12 && res.fov && res.fov.matched >= 6) acSignal(client, 'fov_modified', 50, `Aegis Vision measured ${(1 / res.fov.k).toFixed(2)}× the allowed view on ${res.fov.matched} objects`);
        if (res.verdict !== 'clean' && !(res.features.blank || res.features.replay || res.features.aspect)) {
            const pts = res.p >= 0.9 ? 45 : res.p >= 0.8 ? 30 : res.p >= 0.6 ? 12 : 0;
            if (pts) acSignal(client, 'ai_overlay', pts, `Aegis Vision ${Math.round(res.p * 100)}%: ${bad || res.summary}`);
        }
    }).catch(e => { snap.ai = { error: String(e.message || e).slice(0, 160) }; });
}

// ---- the officers' patrol: every 5 s ------------------------------------------------------------------------------
setInterval(() => {
    const now = acNow(), devices = new Map(), ips = new Map();
    for (const c of allClients) {
        if (c.closed || !c.ac) continue;
        const a = c.ac, p = c.player, playing = p && !p.markedForDeletion;
        // scores cool down (half-life ≈ 12 minutes)
        a.score.aegis *= 0.995; a.score.sentinel *= 0.995;
        if (!playing) { a.inN = 0; a.aimOut = a.aimIn = 0; a.hidTrans = 0; continue; }
        const active = now - a.lastActive < 10000;
        // input rate: the client sends at most ~60 packets a second
        if (a.inN > 5 * 140) acSignal(c, 'input_flood', 10, `${Math.round(a.inN / 5)} inputs a second`);
        a.inN = 0;
        // aim outside the screen, sustained
        // (inputs are only sent when they change, plus a keep-alive every 250 ms – so ≥ 20 packets is a sustained 5 s)
        if (a.aimOut >= 20 && a.aimOut > (a.aimIn + a.aimOut) * 0.7) acSignal(c, 'aim_outside_view', 15, `${a.aimOut} aim points beyond the edge of the view in 5 s`);
        a.aimOut = a.aimIn = 0;
        if (a.hidTrans > 6) acSignal(c, 'hidden_tab_control', 15, `${a.hidTrans} key changes while the tab was hidden`);
        a.hidTrans = 0;
        // aimbot: consistently near-perfect aim at moving targets
        if (a.aimErr.length >= 40) {
            const s = a.aimErr.slice().sort((x, y) => x - y), med = s[s.length >> 1], p90 = s[Math.floor(s.length * 0.9)];
            if (med < 0.012 && p90 < 0.03) { acSignal(c, 'aim_lock', 20, `median aim error ${(med * 57.3).toFixed(2)}° over ${s.length} shots at moving targets`); a.aimErr.length = 0; }
        }
        // non-stop play
        if (active && a.playSince && now - a.playSince > 8 * 3600000 && (!a.marathonAt || now - a.marathonAt > 3600000)) { a.marathonAt = now; acSignal(c, 'marathon', 10, `${Math.round((now - a.playSince) / 3600000)} hours without a break`); }
        if (!active && now - a.lastActive > 20 * 60000) a.playSince = now;
        // movement history for multibox mirroring (one sample per patrol)
        a.moveHist.push(a.lastBits & 15); if (a.moveHist.length > 24) a.moveHist.shift();
        if (active) {
            if (a.did) { if (!devices.has(a.did)) devices.set(a.did, []); devices.get(a.did).push(c); }
            const roomKey = c.ipHash + '|' + (c.room ? c.room.id : c.world ? 'W' : '');
            if (!ips.has(roomKey)) ips.set(roomKey, []); ips.get(roomKey).push(c);
        }
        // Aegis schedule
        if (a.pending && now - a.pending.at > 15000) { a.pending = null; if (active && !a.lastHidden) { a.missed++; if (a.missed >= 2) acSignal(c, 'no_integrity_reply', 15, `${a.missed} integrity checks unanswered`); } }
        if (!a.pending && a.nextCheck && now >= a.nextCheck) {
            acRequestCheck(c);
            const hot = a.risk > 0 || a.score.aegis > 20 || a.score.sentinel > 20;
            a.nextCheck = now + (hot ? rnd(45000, 100000) : rnd(150000, 300000));
        }
        if (a.nextSnap && now >= a.nextSnap && !a.snapPending) {
            const hot = a.risk > 0 || a.foreign || a.score.aegis > 15;
            if (hot || AC.cfg.ai) acRequestSnap(c);
            a.nextSnap = now + (hot ? rnd(120000, 240000) : rnd(600000, 900000));
        }
        if (a.snapPending && now - a.snapPending.at > 20000) a.snapPending = null;
    }
    // several active games from one browser at the same time
    for (const [did, list] of devices) if (list.length > 1) for (const c of list) acSignal(c, 'multibox_device', 12, `${list.length} games open on this device`);
    // many active players from one connection in one room: compare their movement for mirrored input
    for (const [, list] of ips) {
        if (list.length < 2) continue;
        if (list.length >= 4) for (const c of list) acSignal(c, 'shared_ip_swarm', 4, `${list.length} players from this connection in one game`);
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            const A = list[i].ac.moveHist, B = list[j].ac.moveHist, n = Math.min(A.length, B.length);
            if (n < 20) continue;
            let moving = 0, same = 0;
            for (let k = 1; k <= n; k++) { const x = A[A.length - k], y = B[B.length - k]; if (x || y) { moving++; if (x === y) same++; } }
            if (moving >= 15 && same / moving > 0.9) for (const c of [list[i], list[j]]) acSignal(c, 'mirrored_input', 25, `moves ${Math.round(same / moving * 100)}% in step with another player on the same connection`);
        }
    }
}, 5000);
setInterval(() => { acLoadBans(); acLoadConfig(); }, 60000);

// ---- admin API ------------------------------------------------------------------------------------------------------
app.get('/api/admin/anticheat', requireAdmin, ah(async (req, res) => {
    const since = acNow() - 86400000, q = String(req.query.q || '').trim(), status = String(req.query.status || ''), officer = String(req.query.officer || '');
    const where = ['1=1'], args = [];
    if (q) { where.push('(username LIKE ? OR user_id LIKE ? OR ip_hash LIKE ? OR CAST(id AS TEXT) = ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`, q.replace('#', '')); }
    if (status) { where.push('status = ?'); args.push(status); }
    if (officer) { where.push('officer = ?'); args.push(officer); }
    const cases = await DB.all(`SELECT id, at, region, officer, user_id, username, ip_hash, device, score, risk, signals, action, until, status, backup IS NOT NULL AS hasBackup FROM ac_cases WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 150`, ...args);
    const day = await DB.all('SELECT officer, action, COUNT(*) n FROM ac_cases WHERE at > ? GROUP BY officer, action', since);
    const bans = await DB.get('SELECT COUNT(*) n FROM ac_bans WHERE lifted=0 AND (until=0 OR until>?)', acNow());
    res.json({ cfg: AC.cfg, defaults: AC_DEFAULT_CFG, officers: AC_OFFICERS, signals: Object.fromEntries(Object.entries(AC_SIGNALS).map(([k, v]) => [k, { officer: v.o, why: v.why, serious: v.serious }])),
        ai: { configured: true, model: AC_AI_MODEL, usedThisHour: AC.aiHour.n }, ipProvider: process.env.IPQS_KEY ? 'IPQualityScore (residential proxies)' : 'ip-api.com (VPNs, proxies, datacentres)',
        day, activeBans: bans ? bans.n : 0, cases: cases.map(c => ({ ...c, signals: JSON.parse(c.signals || '{}') })) });
}));
app.get('/api/admin/anticheat/case/:id', requireAdmin, ah(async (req, res) => {
    const c = await DB.get('SELECT * FROM ac_cases WHERE id=?', +req.params.id); if (!c) return res.status(404).json({ error: 'No such case.' });
    const bans = await DB.all('SELECT * FROM ac_bans WHERE case_id=?', c.id);
    res.json({ ...c, signals: JSON.parse(c.signals || '{}'), evidence: JSON.parse(c.evidence || '{}'), backup: c.backup ? JSON.parse(c.backup) : null, bans });
}));
app.post('/api/admin/anticheat/case/:id/pardon', requirePerm('players.mod'), ah(async (req, res) => {
    const id = +req.params.id, c = await DB.get('SELECT id, user_id, device, ip_hash FROM ac_cases WHERE id=?', id); if (!c) return res.status(404).json({ error: 'No such case.' });
    await DB.tx([["UPDATE ac_bans SET lifted=1 WHERE case_id=?", [id]], ["UPDATE ac_cases SET status='pardoned' WHERE id=?", [id]]]);
    await acLoadBans(); audit(req, 'anticheat:pardon', `case #${id}`);
    res.json({ ok: true });
}));
app.post('/api/admin/anticheat/case/:id/restore', requirePerm('accounts.edit'), ah(async (req, res) => {
    try { await acRestore(+req.params.id); audit(req, 'anticheat:restore', `case #${req.params.id}`); res.json({ ok: true }); }
    catch (e) { res.status(400).json({ error: e.message }); }
}));
app.post('/api/admin/anticheat/bans/:id/lift', requirePerm('players.mod'), ah(async (req, res) => {
    await DB.run('UPDATE ac_bans SET lifted=1 WHERE id=?', +req.params.id); await acLoadBans(); audit(req, 'anticheat:unban', `ban #${req.params.id}`); res.json({ ok: true });
}));
app.get('/api/admin/anticheat/bans', requireAdmin, ah(async (req, res) => {
    res.json(await DB.all('SELECT * FROM ac_bans WHERE lifted=0 AND (until=0 OR until>?) ORDER BY id DESC LIMIT 200', acNow()));
}));
app.post('/api/admin/anticheat/config', requirePerm('settings'), ah(async (req, res) => {
    const b = req.body || {}, c = { ...AC.cfg };
    if (['enforce', 'observe'].includes(b.mode)) c.mode = b.mode;
    if (typeof b.ai === 'boolean') c.ai = b.ai;
    if (typeof b.exemptStaff === 'boolean') c.exemptStaff = b.exemptStaff;
    for (const k of ['warn', 'kick', 'ban']) if (Number.isFinite(+b[k])) c[k] = Math.max(10, Math.min(400, Math.round(+b[k])));
    if (Number.isFinite(+b.aiPerHour)) c.aiPerHour = Math.max(0, Math.min(5000, Math.round(+b.aiPerHour)));
    if (Number.isFinite(+b.wipeAfterBans)) c.wipeAfterBans = Math.max(1, Math.min(10, Math.round(+b.wipeAfterBans)));
    if (!(c.warn < c.kick && c.kick < c.ban)) return res.status(400).json({ error: 'Thresholds must go up: warn < kick < ban.' });
    AC.cfg = c; await DB.run("INSERT OR REPLACE INTO ac_config (k, v) VALUES ('cfg', ?)", JSON.stringify(c));
    audit(req, 'anticheat:config', JSON.stringify(c)); res.json({ ok: true, cfg: c });
}));
// region-specific: what this region's officers see right now
app.get('/api/admin/anticheat/live', requireAdmin, (req, res) => {
    const list = [];
    for (const c of allClients) {
        if (!c.ac || c.closed) continue; const a = c.ac, u = c.dbId ? Users.get(c.dbId) : null;
        if (!c.player && a.score.aegis < 1 && a.score.sentinel < 1) continue;
        list.push({ cid: c.cid, name: (c.player && c.player.name) || (u && u.username) || 'Player', user: c.dbId || null, aegis: Math.round(a.score.aegis), sentinel: Math.round(a.score.sentinel),
            risk: a.risk, riskWhy: a.riskWhy, country: c.country, room: c.room ? c.room.id : c.world ? 'WORLD' : '', signals: acTopSignals(a).slice(0, 4).map(([k, s]) => ({ k, n: s.n, detail: s.detail })),
            nextCheck: a.nextCheck ? Math.max(0, a.nextCheck - acNow()) : null, lastReport: a.lastReport ? acNow() - a.lastReport.at : null });
    }
    list.sort((x, y) => (y.aegis + y.sentinel) - (x.aegis + x.sentinel));
    res.json({ region: REGION.id, players: list.slice(0, 60), stats: AC.stats, ai: { configured: true, model: AC_AI_MODEL, queue: AV.wait.size, usedThisHour: AC.aiHour.n } });
});
app.get('/api/admin/anticheat/snapshots', requireAdmin, (req, res) => {
    res.json(AC.snaps.slice().reverse().map(s => ({ id: s.id, at: s.at, name: s.name, user: s.user, tank: s.tank, room: s.room, score: s.score, img: s.img, ai: s.ai, overlays: s.overlays, w: s.w, h: s.h })));
});
app.post('/api/admin/anticheat/scan/:cid', requirePerm('players.mod'), (req, res) => {
    const c = [...allClients].find(x => x.cid === +req.params.cid && !x.closed);
    if (!c || !c.player) return res.status(404).json({ error: 'That player is not in a game.' });
    acState(c); acRequestCheck(c); acRequestSnap(c); audit(req, 'anticheat:scan', (c.player && c.player.name) || String(c.cid));
    res.json({ ok: true });
});



// ===================== ROUTING =====================

// ---- account names: "<Adjective> <Tank word>#<4 digits>", e.g. Wild Destroyer#8070 ----
// A new account gets one at random (the Google / Discord name is never shown); the picture from the login is kept.
// The tag makes the whole name unique, so friends can tell two "Careful Tank"s apart.
const NAME_ADJ = ['Wild', 'Careful', 'Hurried', 'Brave', 'Silent', 'Swift', 'Lucky', 'Sneaky', 'Mighty', 'Clever', 'Fierce', 'Calm', 'Bold', 'Rusty',
    'Cosmic', 'Frosty', 'Sly', 'Jolly', 'Grumpy', 'Sleepy', 'Eager', 'Rapid', 'Steady', 'Restless', 'Daring', 'Gentle', 'Noble', 'Proud', 'Quiet',
    'Reckless', 'Shiny', 'Speedy', 'Sturdy', 'Tiny', 'Giant', 'Crafty', 'Dizzy', 'Fearless', 'Happy', 'Hasty', 'Humble', 'Lazy', 'Loyal', 'Merry',
    'Nimble', 'Patient', 'Plucky', 'Rowdy', 'Spicy', 'Stealthy', 'Valiant', 'Wary', 'Witty', 'Zealous', 'Atomic', 'Crimson', 'Golden', 'Electric',
    'Furious', 'Mystic', 'Turbo', 'Polished', 'Dashing', 'Curious', 'Gallant', 'Feisty', 'Prickly', 'Rugged', 'Stormy', 'Vivid'];
const NAME_NOUN = ['Destroyer', 'Tank', 'Sniper', 'Overlord', 'Ranger', 'Hunter', 'Gunner', 'Booster', 'Fighter', 'Trapper', 'Smasher', 'Predator',
    'Stalker', 'Twin', 'Triplet', 'Pounder', 'Rocketeer', 'Guardian', 'Commander', 'Raider', 'Brawler', 'Sentinel', 'Phantom', 'Juggernaut', 'Warden',
    'Striker', 'Marksman', 'Bomber', 'Drifter', 'Assassin', 'Overseer', 'Spreader', 'Annihilator', 'Landmine', 'Battleship', 'Factory', 'Manager',
    'Hybrid', 'Skimmer', 'Cannon', 'Turret', 'Bulwark', 'Vanguard', 'Scout', 'Pilot', 'Captain', 'Rover', 'Titan'];
const pickOf = a => a[crypto.randomInt(a.length)];
async function randomAccountName() {
    let name = '';
    for (let i = 0; i < 12; i++) {
        name = `${pickOf(NAME_ADJ)} ${pickOf(NAME_NOUN)}#${String(crypto.randomInt(10000)).padStart(4, '0')}`;
        if (!await DB.get('SELECT 1 AS x FROM users WHERE username = ?', name)) break;
    }
    return name;
}

async function handleUserLogin(res, providerId, providerName, pfp, provider) {
    const user = await DB.get("SELECT id FROM users WHERE id = ?", providerId);
    const sessionToken = crypto.randomBytes(32).toString('hex');
    if (!user) {
        const username = await randomAccountName();
        await DB.run(`INSERT INTO users (id, username, pfp, provider, session_token, unlocked_colors) VALUES (?, ?, ?, ?, ?, ?)`,
            providerId, username, pfp, provider, sessionToken, JSON.stringify(['#ffffff']));
    } else {
        // the account keeps its name; only the picture follows the Google / Discord one
        Users.set(providerId, { pfp, session_token: sessionToken });   // also updates the in-memory copy if they're online
        await DB.barrier();
    }
    res.redirect(`/?token=${sessionToken}`);
}

app.get('/auth/google', (req, res) => {
    const redirectUri = `${DEPLOY.baseUrl}/auth/google/callback`;
    const params = new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'profile'
    });

    const url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    res.redirect(url);
});

app.get('/auth/google/callback', async (req, res) => {
    try {
        const { code } = req.query;
        if (!code) throw new Error("No code provided from Google");
        const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: process.env.GOOGLE_CLIENT_ID,
                client_secret: process.env.GOOGLE_CLIENT_SECRET, 
                code: code,
                grant_type: 'authorization_code',
                redirect_uri: `${DEPLOY.baseUrl}/auth/google/callback`,
            })
        });
        const tokenData = await tokenRes.json();
        
        if (!tokenRes.ok) {
            console.error("Google Token Exchange Failed:", tokenData);
            return res.redirect('/?error=token_exchange_failed');
        }
        const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
            headers: { Authorization: `Bearer ${tokenData.access_token}` }
        });
        const profile = await profileRes.json();
        await handleUserLogin(res, `google_${profile.id}`, profile.name, profile.picture, 'google');
    } catch (err) {
        console.error("Google Auth Crash:", err.message);
        res.redirect('/?error=auth_failed');
    }
});

app.get('/auth/discord', (req, res) => {
    const url = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(process.env.DISCORD_CLIENT_ID || '1487399148566089828')}&response_type=code&redirect_uri=${encodeURIComponent(DEPLOY.discordRedirect)}&scope=identify`;
    res.redirect(url);
});

app.get('/auth/discord/callback', async (req, res) => {
    try {
        const { code } = req.query;
        if (!code) throw new Error("No code provided from Discord");

        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: process.env.DISCORD_CLIENT_ID,
                client_secret: process.env.DISCORD_CLIENT_SECRET,
                code: code,
                grant_type: 'authorization_code',
                redirect_uri: DEPLOY.discordRedirect
            })
        });

        const tokenData = await tokenRes.json();
        
        if (!tokenRes.ok) {
            console.error("Token Exchange Failed:", tokenData);
            return res.redirect('/?error=token_exchange_failed');
        }

        const profileRes = await fetch('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${tokenData.access_token}` }
        });

        const profile = await profileRes.json();
        console.log("Discord Profile:", profile);

        const avatarUrl = profile.avatar 
            ? `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.png` 
            : `https://cdn.discordapp.com/embed/avatars/${parseInt(profile.discriminator || 0) % 5}.png`;

        await handleUserLogin(res, `discord_${profile.id}`, profile.username, avatarUrl, 'discord');
    } catch (err) {
        console.error("Full Auth Crash:", err.message);
        res.redirect('/?error=auth_failed');
    }
});

app.get('/api/me', ah(async (req, res) => {
    let token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: "No token" });
    const user = await DB.get("SELECT id, username, pfp, coins FROM users WHERE session_token = ?", token);
    if (!user) return res.status(404).json({ error: "User not found" });
    const role = await staffRole(user.id, user.username);
    res.json({ username: user.username, pfp: user.pfp, coins: user.coins, is_admin: !!role, staff: role, perms: staffPermList(role) });
}));
app.get('/api/admin/me', requireAdmin, (req, res) => {
    res.json({ username: req.adminName, role: req.staffRole, perms: staffPermList(req.staffRole), permInfo: PERM_INFO,
        roles: STAFF_ORDER.map(r => ({ role: r, id: STAFF_ROLE_IDS[r], perms: staffPermList(r) })) });
});

// =====================================================================================================================
// LEGAL PAGES – /terms-of-service and /privacy-policy
// Written for what this server really does (see the anticheat, region and login code). If you change what is collected,
// change these pages too. Optional settings (Railway variables):
//   LEGAL_OPERATOR  who runs the game, e.g. "Jane Doe" or "Ditanks Ltd"          (default: "the Ditanks team")
//   LEGAL_CONTACT   an e-mail address or a link people can reach you at        (default: the staff on the Discord server)
//   LEGAL_LAW       the law the terms follow                                   (default: "England and Wales")
//   LEGAL_HOST      who hosts the servers, e.g. "Vultr (The Constant Company, LLC, USA)" (default: Railway on Railway)
// When ads are on (ADSENSE_CLIENT), the privacy policy describes Google's ads, cookies and consent by itself.
// =====================================================================================================================
const LEGAL_UPDATED = '4 December 2026';
function legalEsc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function legalInfo() {
    const op = process.env.LEGAL_OPERATOR || 'the Ditanks team';
    const raw = (process.env.LEGAL_CONTACT || '').trim();
    const contact = !raw ? 'the Ditanks staff (Owner or Developer) on the game\'s Discord server'
        : /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw) ? `<a href="mailto:${legalEsc(raw)}">${legalEsc(raw)}</a>`
        : /^https?:\/\//.test(raw) ? `<a href="${legalEsc(raw)}" rel="noopener">${legalEsc(raw)}</a>` : legalEsc(raw);
    const host = (process.env.LEGAL_HOST || '').trim();
    return { op: legalEsc(op), contact, law: legalEsc(process.env.LEGAL_LAW || 'England and Wales'), ipqs: !!process.env.IPQS_KEY, ads: ADS.on,
        host: host ? legalEsc(host) : IS_RAILWAY ? 'Railway (Railway Corporation, USA)' : 'our hosting provider',
        hostShort: host ? legalEsc(host.replace(/\s*\(.*$/, '')) : IS_RAILWAY ? 'Railway' : 'our hosting provider' };
}
function legalShell(title, other, body) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Ditanks</title><meta name="robots" content="index,follow">
<style>
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;font:16px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,Ubuntu,sans-serif;background:#e7eaec;color:#1f2a33}
header{background:#1d2733;color:#fff;padding:18px 20px}
header .in,main{max-width:820px;margin:0 auto}
header a{color:#9fd8ff;text-decoration:none;font-weight:600}
header .brand{font-weight:800;letter-spacing:.06em;font-size:20px;color:#fff}
header nav{display:flex;gap:16px;flex-wrap:wrap;align-items:center;justify-content:space-between}
header nav span{display:flex;gap:16px;flex-wrap:wrap}
main{background:#fff;margin:22px auto 40px;padding:28px 34px;border-radius:12px;box-shadow:0 2px 10px rgba(0,0,0,.08)}
h1{margin:0 0 4px;font-size:30px;line-height:1.2}
.upd{color:#6a7680;font-size:14px;margin:0 0 20px}
h2{font-size:20px;margin:30px 0 8px;padding-top:6px;border-top:1px solid #e3e7ea}
h3{font-size:16px;margin:18px 0 4px}
p,li{margin:6px 0}
ul{padding-left:22px}
a{color:#0b6fa4}
.box{background:#f1f6f9;border-left:4px solid #00b2e1;padding:12px 16px;border-radius:6px;margin:14px 0}
table{width:100%;border-collapse:collapse;font-size:14.5px;margin:10px 0}
th,td{text-align:left;vertical-align:top;padding:8px 10px;border-bottom:1px solid #e3e7ea}
th{background:#f5f7f8;font-weight:700}
.toc{columns:2;gap:24px;font-size:15px;padding-left:20px}
code{background:#eef1f3;padding:1px 5px;border-radius:4px;font-size:14px}
footer{text-align:center;color:#6a7680;font-size:13px;margin:-20px 0 30px}
@media (max-width:640px){main{padding:20px 18px;margin:12px 8px 30px}.toc{columns:1}h1{font-size:25px}table{font-size:13.5px}th,td{padding:6px}}
@media (prefers-color-scheme:dark){body{background:#11171d;color:#dfe6eb}main{background:#1a232b;box-shadow:none}h2{border-color:#2a3640}.upd,footer{color:#8d9aa4}.box{background:#15303d}th{background:#1f2b34}th,td{border-color:#2a3640}code{background:#24313b}a{color:#7fcdf5}}
</style></head><body>
<header><div class="in"><nav><a class="brand" href="/">DITANKS</a><span><a href="/">Play</a><a href="${other[0]}">${other[1]}</a></span></nav></div></header>
<main>${body}</main>
<footer>© ${new Date().getFullYear()} Ditanks · <a href="/terms-of-service">Terms of Service</a> · <a href="/privacy-policy">Privacy Policy</a></footer>
</body></html>`;
}
function privacyPage() {
    const L = legalInfo();
    return legalShell('Privacy Policy', ['/terms-of-service', 'Terms of Service'], `
<h1>Privacy Policy</h1>
<p class="upd">Last updated ${LEGAL_UPDATED}</p>
<div class="box">The short version: you can play as a guest. If you log in, we keep your Discord or Google name and picture, and your game progress. To keep games fair, the anticheat checks the game while you play. It looks at your IP address and the game's own screen (never your desktop, camera or other tabs). ${L.ads ? 'The game shows ads from Google to pay for the servers (never while you are playing a round). In the UK, EU and similar countries Google asks for your consent first, and you can change your choice at any time. We have no analytics trackers and nothing to buy, and we never sell your data.' : 'We have no ads, no analytics trackers and nothing to buy, and we never sell your data.'}</div>
<ol class="toc">
<li><a href="#who">Who we are</a></li><li><a href="#what">What we collect</a></li><li><a href="#anticheat">The anticheat</a></li><li><a href="#why">Why we use it (legal bases)</a></li>
<li><a href="#share">Who else gets it</a></li><li><a href="#where">Where it is stored</a></li><li><a href="#keep">How long we keep it</a></li><li><a href="#storage">Cookies and browser storage</a></li>
<li><a href="#rights">Your rights</a></li><li><a href="#kids">Children</a></li><li><a href="#security">Security</a></li><li><a href="#changes">Changes and contact</a></li>
</ol>

<h2 id="who">1. Who we are</h2>
<p>Ditanks is an online multiplayer tank game run by ${L.op} ("we", "us"). We are the controller of the personal data described here. You can reach us at ${L.contact}.</p>

<h2 id="what">2. What we collect</h2>
<h3>When you play, with or without an account</h3>
<ul>
<li><b>The name you type</b> for your tank. Other players see it, and if you reach a leaderboard it is saved there with your score, tank, the mode and who defeated you.</li>
<li><b>Game data</b> such as your moves, aim, shots, score and level. The server needs these to run the game, and most of it is gone when the match ends.</li>
<li><b>Messages</b> you send to other players with the in-game phone in World Mode. These are passed straight to the other player and are not saved.</li>
<li><b>Connection data</b>, including your IP address, which region and server you use, and the connection times. The servers need these to send you the game and to stop abuse.</li>
</ul>
<h3>When you log in with Discord or Google</h3>
<ul>
<li>We only ask Discord for the <code>identify</code> scope and Google for the basic <code>profile</code> scope. From that we keep your <b>account ID, display name and profile picture</b>. We never get your e-mail address, password, friends, servers or messages.</li>
<li>We also keep the <b>account data you build in the game</b>: coins, unlocked colours, achievements, World Mode progress (position, owned cars, homes, company, upgrades and similar) and your leaderboard records.</li>
<li>A random <b>session token</b> keeps you logged in.</li>
</ul>
<h3>Staff</h3>
<p>If you are on the staff team, your role and the admin actions you take are logged so we can see who changed what.</p>

<h2 id="anticheat">3. The anticheat (Aegis and Sentinel)</h2>
<p>The game has an automatic anticheat with two "officers" that run while you play:</p>
<ul>
<li><b>Aegis</b> checks that the game client has not been changed to give an unfair advantage. Every few minutes it receives an <b>integrity report</b> from your browser. The report says:
<ul>
<li>which zoom your game uses</li>
<li>whether game or browser functions were replaced</li>
<li>whether something large is drawn over the game</li>
<li>the web addresses of scripts from other websites that were added to the game page</li>
<li>how many key presses and clicks were made by a script rather than a person.</li>
</ul>
Now and then Aegis also asks for a <b>picture of the game's own canvas</b>. This is the game area only, never your screen, desktop, camera or other tabs, and it may show other players' names. A small AI built into our server, called Aegis Vision, compares that picture with the game. No outside AI service is used. The game also stores a random <b>device ID</b> in your browser and reports your screen size and time zone.</li>
<li><b>Sentinel</b> looks at how you play (timing, aim and movement patterns) to find bots and people playing several games at once. It also looks up <b>what kind of connection your IP address comes from</b> (country, network provider, and whether it is a VPN, proxy or data centre) using ${L.ipqs ? 'IPQualityScore' : 'ip-api.com'}.</li>
</ul>
<p>The anticheat can act on its own: it can warn, kick, ban (for 24 hours, 7 days, or for good) or reset an account. These are <b>automated decisions</b>. When it acts, a <b>case</b> is saved with the reason and the evidence (scores, reports, the game picture). If an account is reset, a backup is kept so it can be restored. You can ask a person to look at any decision (see <a href="#rights">your rights</a>). Staff can pardon a case and restore an account.</p>

<h2 id="why">4. Why we use your data (legal bases)</h2>
<p>We follow the UK GDPR and the EU GDPR.</p>
<table><tr><th>What we do</th><th>Legal basis</th></tr>
<tr><td>Running the game, your account, progress, leaderboards and the in-game phone</td><td>To provide the game you asked for (contract)</td></tr>
<tr><td>The anticheat, bans, keeping the servers safe and stopping abuse</td><td>Our legitimate interest, and every other player's, in fair and safe games</td></tr>
<tr><td>Staff logs and keeping evidence for appeals</td><td>Legitimate interest (accountability, handling disputes)</td></tr>
<tr><td>Keeping data when the law requires it</td><td>Legal obligation</td></tr>
${L.ads ? '<tr><td>Showing ads (personalised ads and ad cookies only if you agree)</td><td>Your consent, where the law asks for it (UK, EU, EEA, Switzerland). Elsewhere, our legitimate interest in paying for the game</td></tr>' : ''}
</table>
${L.ads ? '<p>We do not use your data for profiling or marketing ourselves. Ads are chosen by Google, as described in <a href="#ads">section 5</a>.</p>' : '<p>We do not use your data for advertising or profiling for marketing.</p>'}

<h2 id="share">5. Who else gets your data</h2>
<ul>
<li><b>Discord / Google</b>, only if you choose to log in with them. Their own privacy policies apply to that login.</li>
<li><b>${L.ipqs ? 'IPQualityScore' : 'ip-api.com'}</b> receives your IP address for the connection-type check in section 3.</li>
<li><b>${L.host}</b> hosts our servers and database. It processes data for us.</li>
${L.ads ? `<li id="ads"><b>Google</b> (Google Ireland Ltd / Google LLC) shows the ads, through Google AdSense. Google and its partners use cookies and similar technology to show ads, limit how often you see the same one, count them and stop fraud, and, if you agree, to show ads based on your earlier visits to this and other websites. Your browser sends Google your IP address and browser details. Read <a href="https://policies.google.com/technologies/partner-sites" rel="noopener">how Google uses information from sites that use its services</a>. You can turn off personalised ads in <a href="https://adssettings.google.com" rel="noopener">Google's Ad Settings</a> or at <a href="https://www.aboutads.info/choices" rel="noopener">aboutads.info</a>, and change your consent with the "Privacy &amp; cookie settings" link under the game's menu.</li>` : ''}
<li><b>Google Fonts</b> sends the game's fonts, and <b>Discord's and Google's image servers</b> send profile pictures. Your browser contacts them directly, so they see your IP address and browser details.</li>
<li><b>Other players</b> see your tank name, profile picture (if logged in), scores and the messages you send them.</li>
<li><b>Our staff</b> can see accounts, anticheat cases and evidence in the admin panel when they need to.</li>
<li>Authorities, if the law requires it.</li>
</ul>
<p>We do not sell or rent personal data.</p>

<h2 id="where">6. Where your data is stored</h2>
<p>Our main database is on our <b>Europe</b> server. It keeps accounts, leaderboards, staff data and anticheat records for every region. If you play on one of our other regions (for example <b>North America</b> or <b>Asia</b>), your gameplay runs on a server there, but account data is sent to and stored in Europe. Where data leaves the UK or EU, ${L.hostShort}'s data processing terms protect it with the standard contractual clauses (and the UK addendum)${L.ads ? ', and Google relies on the same safeguards for ads' : ''}.</p>

<h2 id="keep">7. How long we keep it</h2>
<table><tr><th>Data</th><th>Kept for</th></tr>
<tr><td>Account (name, picture, coins, colours, achievements, World Mode progress)</td><td>Until you ask us to delete it, or staff delete it</td></tr>
<tr><td>Session token / login cookie</td><td>Until you log out (the cookie runs out after 7 days)</td></tr>
<tr><td>Leaderboard entries</td><td>As long as the score stays on the board (only the top scores per mode are kept)</td></tr>
<tr><td>Live game data, phone messages</td><td>Only while you play. Not saved</td></tr>
<tr><td>Anticheat checks in progress and recent game pictures</td><td>In memory only. Gone when you disconnect or the server restarts</td></tr>
<tr><td>Anticheat cases with evidence, account backups</td><td>12 months, or longer while the ban they belong to lasts</td></tr>
<tr><td>Bans</td><td>As long as the ban lasts. IP addresses in bans are stored only as a one-way hash</td></tr>
<tr><td>IP connection-type results</td><td>7 days</td></tr>
<tr><td>Server and staff logs</td><td>Staff action list: the last 300 actions, in memory. Server logs: as long as ${L.hostShort} keeps them${IS_RAILWAY ? '' : ' (a few weeks on our own servers)'}</td></tr>
</table>

<h2 id="storage">8. Cookies and browser storage</h2>
<p>We use <b>one cookie</b>, <code>sessionToken</code>, which keeps you logged in. The game also saves these items in your browser's local storage. All of them are needed for the game or its settings, and none of them track you across websites:</p>
<table><tr><th>Name</th><th>What it is for</th></tr>
<tr><td><code>sessionToken</code></td><td>Keeps you logged in</td></tr>
<tr><td><code>playerName</code>, <code>preferredGameMode</code>, <code>gameRegion</code></td><td>Remember your name, mode and region</td></tr>
<tr><td><code>diepColors</code>, <code>gfxQuality</code>, <code>showFps</code>, <code>touchCtl</code>, <code>touchOpts</code></td><td>Your appearance, graphics and touch control settings</td></tr>
<tr><td><code>acDid</code>, <code>acIntro</code></td><td>The anticheat's random device ID, and whether you have seen its introduction</td></tr>
</table>
<p>Because these are strictly necessary, we do not ask for cookie consent for them. You can delete them in your browser at any time. You will be logged out and your settings will reset.</p>
${L.ads ? '<p><b>Ad cookies.</b> Google sets its own cookies and similar storage (for example <code>__gads</code>, <code>__gpi</code> and <code>IDE</code>) to show and measure ads. In the UK, EU, EEA and Switzerland Google asks for your consent before using them for personalised ads; you can change your choice with the "Privacy &amp; cookie settings" link under the game\'s menu. See <a href="https://policies.google.com/technologies/cookies" rel="noopener">how Google uses cookies</a>.</p>' : ''}

<h2 id="rights">9. Your rights</h2>
<p>You can ask us to:</p>
<ul>
<li>give you a copy of your data</li>
<li>correct it</li>
<li>delete it (including your account)</li>
<li>limit how we use it</li>
<li>send it to you in a portable form.</li>
</ul>
<p>You can also <b>object</b> to what we do on the basis of legitimate interests, and ask for a <b>person to review</b> an automated anticheat decision. To do any of this, contact ${L.contact} from the account concerned, or give us its name. We will answer within one month.</p>
<p>We may keep some data after a deletion request when we have to. For example, we keep the record of an active ban so it cannot be dodged by making a new account.</p>
<p>You can complain to a data protection authority: in the UK, the <a href="https://ico.org.uk/make-a-complaint/" rel="noopener">Information Commissioner's Office</a>; in the EU, the authority in your country. We would like the chance to sort it out first.</p>

<h2 id="kids">10. Children</h2>
<p>Ditanks is not made for children under 13. You need to be at least 13 to log in with an account, or older if your country sets a higher age, and Discord and Google have their own age limits. If you believe a child under 13 has given us personal data, contact us and we will delete it.</p>

<h2 id="security">11. Security</h2>
<p>The game is served over encrypted connections (HTTPS / WSS). Session tokens are long random values, IP addresses in bans are hashed, and the admin panel can only be opened by staff with the right role. No system is perfectly secure, so keep your session to yourself: anyone with your token can play as you until you log out.</p>

<h2 id="changes">12. Changes and contact</h2>
<p>If we change what we collect or why, we will update this page and its date. For big changes, we will also post a notice in the game. Questions: ${L.contact}.</p>
`);
}
function termsPage() {
    const L = legalInfo();
    return legalShell('Terms of Service', ['/privacy-policy', 'Privacy Policy'], `
<h1>Terms of Service</h1>
<p class="upd">Last updated ${LEGAL_UPDATED}</p>
<div class="box">The short version: play fair, be decent to other players, and don't cheat, bot or attack the servers. The anticheat enforces this automatically. Coins and items are part of the game and have no real-money value. The game is free and comes as it is.</div>
<ol class="toc">
<li><a href="#agree">Agreeing to these terms</a></li><li><a href="#who">Who can play</a></li><li><a href="#accounts">Accounts</a></li><li><a href="#items">Coins and virtual items</a></li>
<li><a href="#fair">Fair play</a></li><li><a href="#mods">Mods that are allowed</a></li><li><a href="#ac">Anticheat and enforcement</a></li><li><a href="#conduct">How to behave</a></li>
<li><a href="#service">The game can change</a></li><li><a href="#ip">Who owns what</a></li><li><a href="#liability">Warranty and liability</a></li><li><a href="#end">Ending, changes, law, contact</a></li>
</ol>

<h2 id="agree">1. Agreeing to these terms</h2>
<p>Ditanks is run by ${L.op} ("we", "us"). These terms apply when you play Ditanks, with or without an account. By playing or logging in, you agree to them and to the <a href="/privacy-policy">Privacy Policy</a>. If you don't agree, please don't play.</p>

<h2 id="who">2. Who can play</h2>
<p>You must be at least 13 to log in with an account (older if your country requires it). If you are under 18, check these terms with a parent or guardian. You may not play if we have banned you, and you may not get around a ban with a new account, device, VPN or proxy.</p>

<h2 id="accounts">3. Accounts</h2>
<ul>
<li>You log in with Discord or Google. Keep that account and your game session safe. You are responsible for what happens in your Ditanks account.</li>
<li>Each person should play on their own account. Don't sell, share, trade or buy Ditanks accounts.</li>
<li>Account data is shared between our regions (Europe and North America). Each region has its own World Mode world.</li>
<li>You can ask us to delete your account at any time (see the Privacy Policy).</li>
</ul>

<h2 id="items">4. Coins and virtual items</h2>
<p>Coins, colours, tanks, cars, homes, companies, upgrades and other in-game items are part of the game. They are a <b>licence to use them inside Ditanks</b>, not property, and they have <b>no real-money value</b>. Nothing in Ditanks is for sale, and you may not sell or trade items for real money or for anything outside the game. We may rebalance, change or reset items and progress, for example after a bug, an exploit or an update. We may also remove items gained by cheating.</p>

<h2 id="fair">5. Fair play</h2>
<p>You must not:</p>
<ul>
<li>change the game client, or use tools, to see or do more than the game allows: zoom or field-of-view hacks, ESP boxes, tracers or other overlays that show what the game doesn't, aimbots, or speed and auto-play scripts</li>
<li>use bots, macros or automation to play or farm for you, or play several games at once (multiboxing) to farm, boost or team up against others</li>
<li>exploit bugs on purpose (please report them instead), or team up with other players to push scores or farm kills</li>
<li>attack, overload, scrape or reverse-engineer the servers, or interfere with other players' connections</li>
<li>pass off a modified, faked or blocked anticheat report or game picture as the real one.</li>
</ul>

<h2 id="mods">6. Mods that are allowed</h2>
<p>Theme mods that change colours or looks, and quality-of-life mods, are allowed <b>as long as they give no gameplay advantage</b>. They must not show extra information, change the zoom or field of view, draw on top of the game to point at players or objects, or play for you. If you're unsure, ask the staff first.</p>

<h2 id="ac">7. Anticheat and enforcement</h2>
<p>Ditanks runs an automatic anticheat. Its two officers are Aegis (client integrity, including pictures of the game canvas analysed by an AI on our server) and Sentinel (behaviour, bots, multiboxing and VPN/proxy checks). The <a href="/privacy-policy#anticheat">Privacy Policy</a> describes what they collect. By playing, you agree to these checks.</p>
<ul>
<li>The anticheat and our staff can <b>warn, kick, ban</b> (for a time or for good) or <b>reset an account</b>, with or without a warning. Connections from VPNs, proxies and data centres get more checks, and repeated or serious cheating is treated more strictly.</li>
<li>You can <b>appeal</b> by contacting ${L.contact}. A person will look at the case. Staff can pardon a case and restore a reset account from its backup.</li>
<li>Bans apply to the person. Getting around a ban leads to a longer one.</li>
</ul>

<h2 id="conduct">8. How to behave</h2>
<p>Tank names, messages and anything else you show other players must not:</p>
<ul>
<li>be hateful, harassing, threatening, sexual or illegal</li>
<li>impersonate staff or other people</li>
<li>share someone's personal information</li>
<li>advertise or spam.</li>
</ul>
<p>We may rename, mute, kick or ban players who break this. In-game phone messages are not stored, so report problems to the staff straight away.</p>

<h2 id="service">9. The game can change</h2>
<p>Ditanks is a free game that we keep developing. We may:</p>
<ul>
<li>add, change or remove features, modes and regions</li>
<li>reset leaderboards or worlds</li>
<li>take servers down for maintenance</li>
<li>stop running the game.</li>
</ul>
<p>We don't promise that the game will always be available or free of errors.</p>

<h2 id="ip">10. Who owns what</h2>
<p>The game, its code, graphics, names and logos belong to us or our licensors. You may play the game, stream it and make videos and screenshots of it. You may not copy, resell or host the game or its code without our permission. You keep the rights to the names and messages you write. You allow us to show them in the game, which we need to do to run it.</p>

<h2 id="liability">11. Warranty and liability</h2>
<p>The game is provided free of charge, "as is" and "as available". As far as the law allows, we are not liable for:</p>
<ul>
<li>lost progress, items or coins</li>
<li>indirect or unforeseeable losses</li>
<li>problems caused by your device or connection, or by services we don't control (such as Discord, Google or our host).</li>
</ul>
<p>Nothing in these terms limits liability that cannot be limited by law (for example, for death or personal injury caused by negligence, or for fraud). Nothing here affects your statutory rights as a consumer.</p>

<h2 id="end">12. Ending, changes, law and contact</h2>
<ul>
<li>You can stop playing and ask us to delete your account at any time. We can suspend or end your access if you break these terms.</li>
<li>We may update these terms. The date at the top shows the latest version, and we will post a notice in the game for important changes. If you keep playing after a change, you accept the new terms.</li>
<li>These terms follow the laws of ${L.law}. If you live in another country, you also keep the consumer protections of your own country, and you can bring a claim there.</li>
<li>If part of these terms turns out to be invalid, the rest still applies.</li>
<li>Questions or appeals: ${L.contact}.</li>
</ul>
`);
}
app.get(['/privacy-policy', '/privacy'], (req, res) => { if (req.path !== '/privacy-policy') return res.redirect(301, '/privacy-policy'); res.set('Cache-Control', 'public, max-age=600').type('html').send(privacyPage()); });
app.get(['/terms-of-service', '/terms', '/tos'], (req, res) => { if (req.path !== '/terms-of-service') return res.redirect(301, '/terms-of-service'); res.set('Cache-Control', 'public, max-age=600').type('html').send(termsPage()); });

app.get('/app', requirePerm('view', false), (req, res) => {
    sendPage(req, res, '/__admin.html', path.join(__dirname, 'admin.html'));
});

app.get('/app/build/tank', requirePerm('view', false), (req, res) => {
    sendPage(req, res, '/__tankbuilder.html', path.join(__dirname, 'tankbuilder.html'));
});

app.get('/api/servers', (req, res) => { cors(res); res.json(serverListData()); });

app.get('/api/admin/rooms', requireAdmin, (req, res) => {
    const roomData = Object.keys(rooms).filter(roomId => rooms[roomId].status === 'running').map(roomId => ({
        id: roomId,
        mode: rooms[roomId].mode,
        players: rooms[roomId].clients.filter(c => c.player).length
    }));
    res.json(roomData);
});

app.get('/api/admin/rooms/:roomId', requireAdmin, (req, res) => {
    const room = rooms[req.params.roomId];
    if (!room) return res.status(404).json({ error: "Room not found" });

    const players = room.clients.filter(c => c.player).map(c => ({
        id: c.player.id,
        name: c.player.name,
        team: c.player.team,
        score: Math.floor(c.player.score),
        ipHash: c.ipHash,
        country: c.country || 'xx'
    }));
    res.json({ mode: room.mode, players });
});

app.post('/api/admin/action', requirePerm('players.mod'), (req, res) => {
    const { action, roomId, playerId, ipHash, reason, newName } = req.body;
    const room = rooms[roomId];
    if (!room) return res.status(404).json({ error: "Room not found" });

    const targetClient = room.clients.find(c => c.player && c.player.id === playerId);
    audit(req, 'room:' + action, `${roomId} player ${playerId}${newName ? ' → ' + newName : ''}`);

    if (action === 'kick' || action === 'ban') {
        if (action === 'ban' && ipHash) {
            bannedIps.add(ipHash);
            DB.w("INSERT OR REPLACE INTO banned_ips_v2 (ip_hash, timestamp, reason) VALUES (?, ?, ?)", ipHash, Date.now(), reason || "No reason specified");
        }
        if (targetClient) {
            targetClient.ws.close(4000, action === 'ban' ? "Banned" : "Kicked");
            if (targetClient.player) targetClient.player.markedForDeletion = true;
        }
        return res.json({ success: true });
    } else if (action === 'rename') {
        if (targetClient && targetClient.player) {
            targetClient.player.name = newName || "Unnamed";
        }
        return res.json({ success: true });
    }
    
    res.status(400).json({ error: "Invalid action" });
});

app.get('/api/admin/bans', requireAdmin, ah(async (req, res) => {
    res.json(await DB.all("SELECT * FROM banned_ips_v2 ORDER BY timestamp DESC"));
}));

app.post('/api/admin/unban', requirePerm('players.mod'), ah(async (req, res) => {
    const { ipHash } = req.body;
    bannedIps.delete(ipHash); audit(req, 'unban', ipHash);
    await DB.run("DELETE FROM banned_ips_v2 WHERE ip_hash = ?", ipHash);
    res.json({ success: true });
}));

app.get('/api/admin/server_instances', requireAdmin, (req, res) => {
    const instances = Object.values(rooms).map(r => ({
        id: r.id,
        mode: r.mode,
        status: r.status,
        players: r.clients.length
    }));
    res.json(instances);
});

app.post('/api/admin/server_instances/create', requirePerm('servers'), ah(async (req, res) => {
    const { id, mode } = req.body;
    if (!id || !mode) return res.status(400).json({ error: "Invalid parameters" });
    if (rooms[id]) return res.status(400).json({ error: "Server already exists" });
    const config = await loadLobbyConfig(id);
    if (rooms[id]) return res.status(400).json({ error: "Server already exists" });
    rooms[id] = new Room(id, mode, config);
    audit(req, 'server:create', `${id} (${mode})`);
    res.json({ success: true });
}));

app.post('/api/admin/server_instances/action', requirePerm('servers'), (req, res) => {
    const { action, serverIds } = req.body;
    if (!serverIds || !Array.isArray(serverIds)) return res.status(400).json({ error: "Invalid payload" });
    if (serverIds.includes('WORLD')) return res.status(400).json({ error: "The WORLD room is the persistent world – it cannot be stopped, restarted or deleted from here." });
    audit(req, 'server:' + action, serverIds.join(', '));

    serverIds.forEach(id => {
        const room = rooms[id];
        if (room) {
            if (action === 'kill') room.stop();
            else if (action === 'boot') room.start();
            else if (action === 'restart') room.restart();
            else if (action === 'delete') {
                room.stop();
                delete rooms[id]; 
            }
        }
    });
    res.json({ success: true });
});
app.get('/api/admin/lobbies/:roomId/config', requireAdmin, (req, res) => {
    const room = rooms[req.params.roomId];

    if (!room) {
        return res.status(404).json({ error: "Room not found" });
    }

    res.json(room.config);
});
app.post('/api/admin/lobbies/:roomId/config', requirePerm('servers'), (req, res) => {
    const room = rooms[req.params.roomId];

    if (!room) {
        return res.status(404).json({ error: "Room not found" });
    }

    room.config = {
        ...room.config,
        ...req.body
    };

    saveLobbyConfig(room.id, room.config);
    audit(req, 'server:config', `${room.id} ${JSON.stringify(req.body).slice(0, 200)}`);

    const bots = room.entities.filter(e => e.type === 'ai');

    if (bots.length < room.config.botCount) {
        for (let i = bots.length; i < room.config.botCount; i++) {
            room.spawnBot(i);
        }
    }

    if (bots.length > room.config.botCount) {
        bots
            .slice(room.config.botCount)
            .forEach(bot => bot.markedForDeletion = true);
    }
    const shapes = room.entities.filter(e =>
    ['square','triangle','pentagon','hexagon'].includes(e.type)
);

if (shapes.length < room.config.shapeCount) {
    for (let i = shapes.length; i < room.config.shapeCount; i++) {
        room.spawnShape();
    }
}

if (shapes.length > room.config.shapeCount) {
    shapes
        .slice(room.config.shapeCount)
        .forEach(shape => shape.markedForDeletion = true);
}
    res.json({
        success: true,
        config: room.config
    });
});
app.get('/api/changelogs', ah(async (req, res) => {
    res.json(await DB.all("SELECT * FROM changelogs ORDER BY sort_order DESC, date DESC"));
}));

app.post('/api/admin/changelogs', requirePerm('announce'), ah(async (req, res) => {
    const { title, description, markdown, sort_order } = req.body;
    await DB.run("INSERT INTO changelogs (title, description, markdown, date, sort_order) VALUES (?, ?, ?, ?, ?)", title, description, markdown, Date.now(), sort_order || 0);
    audit(req, 'changelog:post', title);
    res.json({ success: true });
}));

app.delete('/api/admin/changelogs/:id', requirePerm('announce'), ah(async (req, res) => {
    await DB.run("DELETE FROM changelogs WHERE id = ?", req.params.id);
    audit(req, 'changelog:delete', req.params.id);
    res.json({ success: true });
}));
app.get('/api/shop', (req, res) => { res.set('Cache-Control', 'public, max-age=120').json({ ...SHOP_ITEMS, skins: shopSkins() }); });
// Subscription (animated name colours) until real payments exist: days > 0 adds that many days (from now, or from the
// current end if it's still running); days = 0 ends it.
app.post('/api/admin/accounts/:id/subscription', requirePerm('economy'), ah(async (req, res) => {
    const id = req.params.id, days = Math.max(0, Math.min(3650, Number(req.body && req.body.days) || 0));
    const u = await DB.get('SELECT id, username, sub_until FROM users WHERE id = ?', id);
    if (!u) return res.status(404).json({ error: 'No such account.' });
    const now = Date.now(), until = days ? Math.max(now, u.sub_until || 0) + days * 86400000 : 0;
    Users.set(id, { sub_until: until }); await DB.barrier();
    for (const c of allClients) if (c.dbId === id) { const usr = Users.get(id); if (c.player && usr) c.player.nameColor = shownNameColor(usr); if (usr) wsSendObj(c.ws, { type: 'profile_update', profile: usr }); }
    audit(req, 'account:subscription', `${u.username} (${id}) → ${until ? new Date(until).toISOString().slice(0, 10) : 'ended'}`);
    res.json({ success: true, sub_until: until });
}));
// give or take a badge (who may give which: BADGES[...].perm)
app.post('/api/admin/accounts/:id/badges', requirePerm('view'), ah(async (req, res) => {
    const id = req.params.id, badge = String((req.body && req.body.badge) || ''), on = !!(req.body && req.body.on), def = BADGES[badge];
    if (!def || def.auto) return res.status(400).json({ error: 'No such badge.' });
    if (!staffCan(req.staffRole, def.perm)) return res.status(403).json({ error: `Your role (${req.staffRole}) can't give or take the ${def.name} badge.` });
    await Users.load(id); const u = Users.get(id) || await DB.get('SELECT id, username, badges FROM users WHERE id = ?', id);
    if (!u) return res.status(404).json({ error: 'No such account.' });
    const set = new Set(givenBadges(u)); if (on) set.add(badge); else set.delete(badge);
    const list = BADGE_ORDER.filter(b => set.has(b));
    Users.set(id, { badges: JSON.stringify(list) }); await DB.barrier();
    for (const c of allClients) if (c.dbId === id) { const usr = Users.get(id); if (usr) wsSendObj(c.ws, { type: 'profile_update', profile: usr }); }
    audit(req, 'account:badge', `${u.username} (${id}) ${on ? '+' : '-'}${badge}`);
    res.json({ success: true, badges: list });
}));
// every achievement with its four tiers (target, description, coin reward)
const ACH_PUBLIC = ACHIEVEMENTS.map(a => ({ id: a.id, name: a.name, badge: a.badge, unit: a.unit || null, goals: a.goals,
    description: achTierDesc(a, 0), tiers: ACH_TIERS.map((T, t) => ({ id: achRowId(a.id, t), key: T.key, name: T.name, reward: T.reward, goal: a.goals[t], description: achTierDesc(a, t) })) }));
app.get('/api/achievements', (req, res) => {
    res.json(ACH_PUBLIC);
});

// ===================== LEADERBOARD API =====================
// Global highscore leaderboard: top 50 scores per game mode. Public/read-only,
// like /api/changelogs and /api/achievements above.

// The menu's leaderboard: ?mode=all|FFA|…&tank=Overlord&players=1
app.get('/api/scores', ah(async (req, res) => {
    const mode = String(req.query.mode || 'all').slice(0, 20), tank = req.query.tank ? String(req.query.tank).slice(0, 40) : '';
    const r = await DB.op('lbQuery', { mode, tank, players: req.query.players === '1', limit: LEADERBOARD_LIMIT });
    res.set('Cache-Control', 'no-store').json({ mode, tank: tank || null, players: req.query.players === '1', leaderboard: (r.rows || []).map(formatLeaderboardRow), tanks: r.tanks || [] });
}));

app.get('/api/leaderboard/modes', ah(async (req, res) => {
    const rows = await DB.all(`SELECT DISTINCT mode FROM leaderboard_scores`);
    res.json(rows.map(r => r.mode));
}));

app.get('/api/leaderboard/:mode', ah(async (req, res) => {
    const { mode } = req.params;
    const rows = await DB.all(`SELECT * FROM leaderboard_scores WHERE mode = ? ORDER BY score DESC LIMIT ?`, mode, LEADERBOARD_LIMIT);
    res.json({
        mode,
        leaderboard: rows.map(formatLeaderboardRow)
    });
}));

app.get('/api/leaderboard', ah(async (req, res) => {
    const modes = (await DB.all(`SELECT DISTINCT mode FROM leaderboard_scores`)).map(r => r.mode);
    const result = {};
    for (const mode of modes) {
        const rows = await DB.all(`SELECT * FROM leaderboard_scores WHERE mode = ? ORDER BY score DESC LIMIT ?`, mode, LEADERBOARD_LIMIT);
        result[mode] = rows.map(formatLeaderboardRow);
    }
    res.json(result);
}));

app.get('/api/me/achievements', ah(async (req, res) => {
    try {
        const authHeader = req.headers.authorization;
        let token = authHeader?.split(' ')[1];

        if (!token) {
            return res.status(401).json({ error: 'No token provided' });
        }

        // 1. Safe User Lookup
        const user = await DB.get(`SELECT id FROM users WHERE session_token = ?`, token);

        // Check if user exists BEFORE accessing user.id to avoid TypeError crash
        if (!user) {
            return res.status(404).json({ error: 'Invalid or expired session token' });
        }

        // 2. Bring the tiers up to date (unlocks anything earned and pays its reward), then list the unlocked tiers
        const sync = await achSync(user.id, null);
        const unlocked = await DB.all('SELECT achievement_id AS id, unlocked_at FROM user_achievements_v2 WHERE user_id = ? ORDER BY unlocked_at DESC', user.id);
        res.json({ unlocked, progress: (sync && sync.progress) || {} });

    } catch (dbError) {
        // This catches SQLite errors instead of completely crashing the request pipeline
        console.error("Database error in /api/me/achievements:", dbError);
        res.status(500).json({ error: 'Internal Server Error', details: dbError.message });
    }
}));
// ===================== FRIENDS & PROFILES =====================
// Friends are added with a link: every account has a friend code (users.friend_code), and whoever opens
// /?friend=<code> while logged in can add that player, which makes them friends both ways (the link itself is the
// invitation, so there is nothing to accept). A new code makes the old link stop working.
// Presence: every server knows which logged-in players are on it (what they play, their score and tank). Regions send
// that list to the hub with their 5-second check-in; the hub answers /api/friends from all of them. A player who set
// their status to Invisible looks offline to their friends however they play (filtered here, from their own settings).
// Settings (users.social): { invisible, hideInv }. Profile card (users.card, subscribers only): see CARD_* below.
const FRIEND_MAX = 200;
const FRIEND_CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
const newFriendCode = () => Array.from({ length: 10 }, () => FRIEND_CODE_CHARS[crypto.randomInt(FRIEND_CODE_CHARS.length)]).join('');
const jsonOf = (t, d) => { try { const v = JSON.parse(t || ''); return v && typeof v === 'object' ? v : d; } catch (e) { return d; } };
const socialOf = u => { const o = jsonOf(u && u.social, {}); return { invisible: !!o.invisible, hideInv: !!o.hideInv }; };
// The profile card. Everyone can write a bio, pronouns and a status line, and wear the avatar frames and decorations
// they bought with coins (CARD_ITEMS); subscribers also style it (like Discord
// Nitro profiles): a banner (preset or their own two colours) with a pattern, the card's own theme colours, a highlight
// colour, an avatar frame and decoration, a profile effect, the name's font and glow, a showcase skin and a signature
// tank. Every value is checked against these lists when it's saved and again when it's read.
const CARD_THEMES = ['default', 'ocean', 'sunset', 'forest', 'grape', 'ember', 'midnight', 'candy', 'gold', 'aurora', 'steel', 'mint', 'custom'];
const CARD_PATTERNS = ['none', 'dots', 'stripes', 'grid', 'waves', 'bubbles'];
const CARD_FRAMES = ['none', 'ring', 'glow', 'double'];
const CARD_DECOS = ['none', 'sparkle', 'orbit', 'crown', 'halo', 'blaze', 'rainbow', 'hearts'];
const CARD_EFFECTS = ['none', 'snow', 'stars', 'confetti', 'bubbles', 'embers', 'petals'];
const CARD_FONTS = ['default', 'serif', 'mono', 'italic', 'wide', 'impact'];
const CARD_FREE = ['bio', 'pronouns', 'status', 'frame', 'deco'];             // the rest is for subscribers
// Avatar frames and decorations are bought with coins, one by one (anyone can buy them, no subscription needed).
// The id is what's stored in users.card_items: 'frame:<name>' / 'deco:<name>'. "Plain" and "None" are free.
const CARD_ITEMS = {
    'frame:ring': { name: 'Ring frame', cost: 6000 }, 'frame:glow': { name: 'Glow frame', cost: 9000 }, 'frame:double': { name: 'Double frame', cost: 9000 },
    'deco:sparkle': { name: 'Sparkle', cost: 15000 }, 'deco:orbit': { name: 'Orbit', cost: 15000 }, 'deco:hearts': { name: 'Hearts', cost: 18000 },
    'deco:halo': { name: 'Halo', cost: 20000 }, 'deco:crown': { name: 'Crown', cost: 30000 }, 'deco:blaze': { name: 'Blaze', cost: 35000 }, 'deco:rainbow': { name: 'Rainbow', cost: 35000 }
};
const CARD_SHOP = Object.entries(CARD_ITEMS).map(([id, it]) => ({ id, name: it.name, cost: it.cost }));
const ownedCardItems = u => { const a = jsonOf(u && u.card_items, []); return Array.isArray(a) ? a.filter(id => CARD_ITEMS[id]) : []; };
const ownsCardItem = (u, kind, v) => v === 'none' || ownedCardItems(u).includes(kind + ':' + v);
const hexOr = v => /^#[0-9a-f]{6}$/i.test(v || '') ? String(v).toLowerCase() : '';
const oneOf = (list, v, d) => list.includes(v) ? v : d;
function cardOf(u) {
    const c = jsonOf(u && u.card, {});
    return {
        bio: typeof c.bio === 'string' ? c.bio.slice(0, 90) : '',
        pronouns: typeof c.pronouns === 'string' ? c.pronouns.slice(0, 24) : '',
        status: typeof c.status === 'string' ? c.status.slice(0, 60) : '',
        theme: oneOf(CARD_THEMES, c.theme, 'default'), bannerA: hexOr(c.bannerA), bannerB: hexOr(c.bannerB),
        pattern: oneOf(CARD_PATTERNS, c.pattern, 'none'),
        frame: ownsCardItem(u, 'frame', oneOf(CARD_FRAMES, c.frame, 'none')) ? oneOf(CARD_FRAMES, c.frame, 'none') : 'none',   // only if bought
        accent: hexOr(c.accent), themeA: hexOr(c.themeA), themeB: hexOr(c.themeB),
        deco: ownsCardItem(u, 'deco', oneOf(CARD_DECOS, c.deco, 'none')) ? oneOf(CARD_DECOS, c.deco, 'none') : 'none',
        effect: oneOf(CARD_EFFECTS, c.effect, 'none'),
        font: oneOf(CARD_FONTS, c.font, 'default'), glow: !!c.glow,
        showcase: typeof c.showcase === 'string' && SKIN_BY_ID.has(c.showcase) && ownedSkins(u).includes(c.showcase) ? c.showcase : '',
        favTank: typeof c.favTank === 'string' && TANK_SPECS[c.favTank] ? c.favTank : ''
    };
}
// what others see: the whole card for a subscriber, the free part for everyone else
function shownCard(u) {
    const c = cardOf(u); if (isSubscriber(u)) return c;
    const out = {}; for (const k of CARD_FREE) out[k] = c[k]; return out;
}
// ---- badges: Owner, Developer, Tester, Beta Player (given by staff) and Subscriber (automatic) ----
// Who may give which: the Owner badge only the owner; Developer and Tester the owner and developers; Beta Player any
// staff member. A player whose Discord staff role is owner / developer / tester shows that badge as well.
const BADGES = { owner: { name: 'Owner', perm: 'badges.owner' }, developer: { name: 'Developer', perm: 'badges' }, tester: { name: 'Tester', perm: 'badges' },
    beta: { name: 'Beta Player', perm: 'badges.beta' }, subscriber: { name: 'Subscriber', auto: true } };
const BADGE_ORDER = Object.keys(BADGES);
const givenBadges = u => { const b = jsonOf(u && u.badges, []); return Array.isArray(b) ? b.filter(x => BADGES[x] && !BADGES[x].auto) : []; };
function badgesOf(u, role) {
    const given = new Set(givenBadges(u));
    if (role && BADGES[role]) given.add(role);
    if (isSubscriber(u)) given.add('subscriber');
    return BADGE_ORDER.filter(b => given.has(b));
}
async function userFromReq(req) {
    const token = tokenFrom(req); if (!token) return null;
    return await DB.get('SELECT * FROM users WHERE session_token = ?', String(token));
}
async function friendCodeOf(u) {
    if (u.friend_code) return u.friend_code;
    for (let i = 0; i < 8; i++) {
        const code = newFriendCode();
        try { const r = await DB.run('UPDATE users SET friend_code = ? WHERE id = ? AND friend_code IS NULL', code, u.id); if (r.changes) { Users._apply(u.id, x => { x.friend_code = code; }); return code; } }
        catch (e) { continue; }                                          // (taken – the unique index said no) try another
        const again = await DB.get('SELECT friend_code FROM users WHERE id = ?', u.id); if (again && again.friend_code) return again.friend_code;
    }
    return null;
}
const isFriend = async (a, b) => !!(a && b && await DB.get('SELECT 1 AS x FROM friends WHERE user_id = ? AND friend_id = ?', a, b));

// ---- presence ----
const PRESENCE_RANK = { playing: 4, spectating: 3, world: 2, menu: 1 };
// this server's logged-in players: one entry each (the "most active" connection when they have several tabs open)
function localPresence() {
    const by = new Map();
    for (const c of allClients) {
        if (!c.dbId || c.closed) continue;
        let e;
        if (c.world) {
            const p = c.player;
            e = { u: c.dbId, st: 'world', mode: 'WORLD', score: p ? Math.floor(p.score || 0) : 0, tank: p ? p.tankType : '' };
        } else if (c.room && c.room.mode !== 'WORLD') {
            const room = c.room, mode = room.mode, srv = room.isSandbox ? room.sandboxCode : String(room.id).split('-').slice(1).join('-');
            const p = c.player && !c.player.markedForDeletion && c.player.hp > 0 ? c.player : null;
            e = p ? { u: c.dbId, st: 'playing', mode, srv, score: Math.floor(p.score || 0), tank: p.tankType, team: (mode === '2TDM' || mode === '4TDM') ? p.team : 0, lvl: p.level }
                : { u: c.dbId, st: c.connectedAt && Date.now() - c.connectedAt > 1000 && c.everSpawned ? 'spectating' : 'menu', mode, srv };
            e.players = room.clients.filter(x => x.player && x.player.type !== 'ai').length;
        } else e = { u: c.dbId, st: 'menu' };
        e.rg = REGION.id;
        const old = by.get(c.dbId);
        if (!old || (PRESENCE_RANK[e.st] || 0) > (PRESENCE_RANK[old.st] || 0)) by.set(c.dbId, e);
    }
    return [...by.values()];
}
const regionPresence = new Map();       // hub only: region id -> { list, seen }
// every logged-in player on every server: user id -> presence (the hub's own players win a tie)
function presenceAll() {
    const out = new Map(), now = Date.now();
    for (const [rg, r] of regionPresence) {
        if (now - r.seen > REGION_STALE) { regionPresence.delete(rg); continue; }
        for (const e of r.list) if (e && typeof e.u === 'string') { const old = out.get(e.u); if (!old || (PRESENCE_RANK[e.st] || 0) > (PRESENCE_RANK[old.st] || 0)) out.set(e.u, e); }
    }
    for (const e of localPresence()) { const old = out.get(e.u); if (!old || (PRESENCE_RANK[e.st] || 0) >= (PRESENCE_RANK[old.st] || 0)) out.set(e.u, e); }
    return out;
}
function presenceFor(e) {
    if (!e) return null;
    const out = { st: e.st, rg: e.rg };
    for (const k of ['mode', 'srv', 'score', 'tank', 'team', 'lvl', 'players']) if (e[k] != null && e[k] !== '') out[k] = e[k];
    const rgInfo = e.rg === REGION.id ? { name: REGION.name } : regionPeers.get(e.rg);
    if (rgInfo) out.rgName = rgInfo.name;
    return out;
}

// ---- the public part of an account (what friends see) ----
const publicUser = u => ({ id: u.id, username: u.username, pfp: u.pfp, nameColor: shownNameColor(u), sub: isSubscriber(u),
    badges: badgesOf(u, staffRoleCached(u.id, u.username)), status: cardOf(u).status || '' });
// A profile: the card, statistics, and the inventory unless its owner hid it from friends. self = the owner is asking.
async function profileData(u, self) {
    const s = await DB.get('SELECT * FROM user_stats WHERE user_id = ?', u.id) || {};
    const a = await DB.get('SELECT COUNT(*) AS c FROM user_achievements_v2 WHERE user_id = ?', u.id);
    const fc = await DB.get('SELECT COUNT(*) AS c FROM friends WHERE user_id = ?', u.id);
    const social = socialOf(u), sub = isSubscriber(u);
    const out = {
        id: u.id, self: !!self, username: u.username, pfp: u.pfp, provider: self ? u.provider : undefined, coins: self ? (u.coins || 0) : undefined,
        nameColor: shownNameColor(u), subscriber: sub, subUntil: self ? (u.sub_until || 0) : undefined,
        card: shownCard(u), savedCard: self ? cardOf(u) : undefined, friends: fc ? fc.c : 0,
        badges: badgesOf(u, await staffRole(u.id, u.username).catch(() => null)),
        games: s.games || 0, deaths: s.deaths || 0, kills: Math.max(s.kills || 0, u.kills || 0), playMs: s.play_ms || 0, totalScore: s.total_score || 0,
        bestScore: Math.max(s.best_score || 0, u.high_score || 0), bestTank: s.best_tank || null, bestLevel: s.best_level || 0, shapes: s.shapes || 0,
        coinsEarned: s.coins_earned || 0, longestMs: s.longest_ms || 0, bestKills: s.best_kills || 0, since: s.first_at || null,
        achievements: a ? a.c : 0, achievementsTotal: ACH_TOTAL, tanks: jsonOf(s.tanks, {}), modes: jsonOf(s.modes, {}),
        settings: self ? social : undefined, inventoryHidden: !self && social.hideInv,
        cardItems: self ? ownedCardItems(u) : undefined, cardShop: CARD_SHOP
    };
    if (self || !social.hideInv) {
        let colors = jsonOf(u.unlocked_colors, ['#ffffff']); if (!Array.isArray(colors)) colors = ['#ffffff'];
        if (sub) for (const it of SHOP_COLOR.values()) if (it.sub && !colors.includes(it.id)) colors.push(it.id);
        out.inventory = { skins: ownedSkins(u).filter(id => SKIN_BY_ID.has(id)), colors: colors.filter(c => c === '#ffffff' || SHOP_COLOR.has(c) || /^#[0-9a-f]{6}$/i.test(c)),
            skin: shownSkin(u) || '', color: shownNameColor(u), cardItems: ownedCardItems(u) };
    }
    return out;
}

// the logged-in player's own profile (the profile card)
app.get('/api/me/stats', ah(async (req, res) => {
    const u = await userFromReq(req);
    if (!u) return res.status(401).json({ error: 'Not logged in' });
    res.set('Cache-Control', 'no-store').json(await profileData(u, true));
}));
// a friend's profile (or your own)
app.get('/api/profile/:id', ah(async (req, res) => {
    const me = await userFromReq(req); if (!me) return res.status(401).json({ error: 'Not logged in' });
    const id = String(req.params.id || '');
    if (id !== me.id && !await isFriend(me.id, id)) return res.status(403).json({ error: 'You can only see the profiles of your friends.' });
    const u = id === me.id ? me : await DB.get('SELECT * FROM users WHERE id = ?', id);
    if (!u) return res.status(404).json({ error: 'No such player' });
    const data = await profileData(u, u.id === me.id);
    if (u.id !== me.id && !socialOf(u).invisible) data.presence = presenceFor(presenceAll().get(u.id));
    res.set('Cache-Control', 'no-store').json(data);
}));
// your friends, where each of them is (if they're online and not invisible), and your friend link
app.get('/api/friends', ah(async (req, res) => {
    const me = await userFromReq(req); if (!me) return res.status(401).json({ error: 'Not logged in' });
    const code = await friendCodeOf(me);
    const rows = await DB.all(`SELECT u.*, f.since AS f_since FROM friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ?`, me.id);
    const pres = presenceAll();
    const friends = rows.map(u => {
        const p = socialOf(u).invisible ? null : presenceFor(pres.get(u.id));
        return { ...publicUser(u), since: u.f_since || 0, presence: p };
    }).sort((a, b) => (PRESENCE_RANK[(b.presence || {}).st] || 0) - (PRESENCE_RANK[(a.presence || {}).st] || 0) || String(a.username).localeCompare(String(b.username)));
    res.set('Cache-Control', 'no-store').json({ me: { id: me.id, username: me.username, code, settings: socialOf(me) }, friends, max: FRIEND_MAX });
}));
// who a friend link belongs to (shown before adding them)
app.get('/api/friends/code/:code', ah(async (req, res) => {
    const code = String(req.params.code || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
    const u = code && await DB.get('SELECT * FROM users WHERE friend_code = ?', code);
    if (!u) return res.status(404).json({ error: 'This friend link has expired or doesn\'t exist.' });
    const me = await userFromReq(req);
    res.set('Cache-Control', 'no-store').json({ ...publicUser(u), self: !!me && me.id === u.id, friends: !!me && await isFriend(me.id, u.id) });
}));
app.post('/api/friends/add', ah(async (req, res) => {
    const me = await userFromReq(req); if (!me) return res.status(401).json({ error: 'Log in to add friends.' });
    if (!rateOkKey('fadd:' + me.id, 15, 60000)) return res.status(429).json({ error: 'Slow down a little – try again in a minute.' });
    const code = String((req.body && req.body.code) || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
    const u = code && await DB.get('SELECT * FROM users WHERE friend_code = ?', code);
    if (!u) return res.status(404).json({ error: 'This friend link has expired or doesn\'t exist.' });
    if (u.id === me.id) return res.status(400).json({ error: 'That\'s your own friend link.' });
    if (await isFriend(me.id, u.id)) return res.json({ ok: true, already: true, friend: publicUser(u) });
    for (const id of [me.id, u.id]) {
        const n = await DB.get('SELECT COUNT(*) AS c FROM friends WHERE user_id = ?', id);
        if (n && n.c >= FRIEND_MAX) return res.status(400).json({ error: id === me.id ? `You already have ${FRIEND_MAX} friends.` : `${u.username} already has ${FRIEND_MAX} friends.` });
    }
    const now = Date.now();
    await DB.tx([['INSERT OR IGNORE INTO friends (user_id, friend_id, since) VALUES (?, ?, ?)', [me.id, u.id, now]], ['INSERT OR IGNORE INTO friends (user_id, friend_id, since) VALUES (?, ?, ?)', [u.id, me.id, now]]]);
    // tell the other player straight away if they're on this server
    for (const c of allClients) if (c.dbId === u.id && !c.closed) wsSendObj(c.ws, { type: 'friend_added', friend: publicUser(me) });
    res.json({ ok: true, friend: publicUser(u) });
}));
app.post('/api/friends/remove', ah(async (req, res) => {
    const me = await userFromReq(req); if (!me) return res.status(401).json({ error: 'Not logged in' });
    const id = String((req.body && req.body.id) || '');
    await DB.tx([['DELETE FROM friends WHERE user_id = ? AND friend_id = ?', [me.id, id]], ['DELETE FROM friends WHERE user_id = ? AND friend_id = ?', [id, me.id]]]);
    res.json({ ok: true });
}));
// a new friend link (the old one stops working)
app.post('/api/friends/reset-link', ah(async (req, res) => {
    const me = await userFromReq(req); if (!me) return res.status(401).json({ error: 'Not logged in' });
    if (!rateOkKey('freset:' + me.id, 5, 60000)) return res.status(429).json({ error: 'Slow down a little – try again in a minute.' });
    for (let i = 0; i < 8; i++) {
        const code = newFriendCode();
        try { await DB.run('UPDATE users SET friend_code = ? WHERE id = ?', code, me.id); Users._apply(me.id, x => { x.friend_code = code; }); return res.json({ ok: true, code }); } catch (e) { }
    }
    res.status(500).json({ error: 'Couldn\'t make a new link – try again.' });
}));
// privacy: appear invisible, hide the inventory from friends
app.post('/api/me/settings', ah(async (req, res) => {
    const me = await userFromReq(req); if (!me) return res.status(401).json({ error: 'Not logged in' });
    const b = req.body || {}, cur = socialOf(me);
    if ('invisible' in b) cur.invisible = !!b.invisible;
    if ('hideInv' in b) cur.hideInv = !!b.hideInv;
    Users.set(me.id, { social: JSON.stringify(cur) });
    res.json({ ok: true, settings: cur });
}));
// the profile card. Bio, pronouns and status: everyone. The rest: subscribers – kept if the subscription lapses, and
// shown again when it's renewed (a non-subscriber saving their bio doesn't wipe them).
const cleanLine = (v, max) => Profanity.clean(String(v || '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '').replace(/\s+/g, ' ').trim()).slice(0, max);
app.post('/api/me/card', ah(async (req, res) => {
    const me = await userFromReq(req); if (!me) return res.status(401).json({ error: 'Not logged in' });
    if (!rateOkKey('card:' + me.id, 20, 60000)) return res.status(429).json({ error: 'Slow down a little – try again in a minute.' });
    const b = req.body || {}, sub = isSubscriber(me), cur = cardOf(me);
    const next = { ...cur, bio: cleanLine(b.bio, 90), pronouns: cleanLine(b.pronouns, 24), status: cleanLine(b.status, 60) };
    for (const k of ['frame', 'deco']) if (k in b) next[k] = String(b[k] || '');      // anyone, if they bought it (cardOf checks)
    if (sub) for (const k of ['theme', 'bannerA', 'bannerB', 'pattern', 'accent', 'themeA', 'themeB', 'effect', 'font', 'showcase', 'favTank'])
        if (k in b) next[k] = String(b[k] || '');
    if (sub && 'glow' in b) next.glow = !!b.glow;
    const clean = cardOf({ ...me, card: JSON.stringify(next) });
    Users.set(me.id, { card: JSON.stringify(clean) });
    res.json({ ok: true, card: clean, subOnlyKept: !sub });
}));
// rate limit for HTTP actions (per key, e.g. per account)
const httpRates = new Map();
function rateOkKey(key, max, windowMs) {
    const now = Date.now(); let r = httpRates.get(key);
    if (!r || now - r.t > windowMs) { r = { n: 0, t: now }; httpRates.set(key, r); }
    if (httpRates.size > 50000) for (const [k, v] of httpRates) if (now - v.t > windowMs) httpRates.delete(k);
    return ++r.n <= max;
}

// ===================== ADMIN API =====================
// Everything the admin panel (admin.html) uses. Every change is written to an in-memory audit log (newest first).
const adminAudit = [];
function audit(req, action, detail) {
    adminAudit.unshift({ t: Date.now(), who: req.adminName || 'admin', action, detail: String(detail ?? '').slice(0, 300) });
    if (adminAudit.length > 300) adminAudit.length = 300;
    console.log(`[Admin] ${req.adminName || 'admin'}: ${action}${detail ? ' – ' + detail : ''}`);
}
// Every open connection (menu, arena, sandbox, World Mode, interiors) – the old room lists missed menus and interiors.
const allClients = new Set(); let clientSeq = 0;
function isAdminClient(c) { const u = c && c.dbId ? Users.get(c.dbId) : null; return !!(u && staffRoleCached(c.dbId, u.username)); }   // any staff member (maintenance bypass etc.)
function adminWhere(c) { return c.world ? 'world' : c.room && c.room.isSandbox ? 'sandbox' : c.room ? 'arena' : 'menu'; }
function adminClientInfo(c) {
    const u = c.dbId ? Users.get(c.dbId) : null, p = c.player && !c.player.markedForDeletion ? c.player : null, w = c.world;
    const o = {
        cid: c.cid, name: p ? p.name : null, account: u ? { id: u.id, username: u.username, provider: u.provider } : null, where: adminWhere(c),
        room: c.room ? c.room.id : null, mode: c.room ? c.room.mode : null, alive: !!p, score: p ? Math.floor(p.score) : 0, level: p ? p.level : 0, tank: p ? p.tankType : null,
        hp: p ? Math.round(p.hp) : 0, maxHp: p ? Math.round(p.getEffectiveMaxHp()) : 0, ip: c.ipHash, country: c.country || 'xx', since: c.connectedAt || 0, admin: isAdminClient(c)
    };
    if (w) {
        const at = WL ? worldWhere(c) : null, city = at ? worldCityAt(wrapX(at.x), at.y) : null, co = worldEmployer(w);
        o.world = { scene: w.scene, place: w.scene === 'ext' ? (city ? city.name : 'Countryside') : (c.room && c.room.def && c.room.def.theme && c.room.def.theme.name) || w.scene.split(':')[0],
            city: city ? city.name : null, x: at ? Math.round(at.x) : null, y: at ? Math.round(at.y) : null, cash: Math.floor(w.sessionCoins || 0), bank: worldBankCoins(c),
            job: co ? `${WORLD_RANKS[worldRank(w)]} ${co.role} · ${co.name}` : null, owned: [...(w.owned || [])], dead: !!w.dead, car: w.car || null, driving: !!(p && p.vehicle), flying: !!(p && p.flight) };
    }
    return o;
}
// player-count history for the dashboard chart: one sample every 30 s, about 3 hours kept
const statHistory = [];
function sampleStats() {
    const n = { t: Date.now(), arena: 0, world: 0, sandbox: 0, menu: 0 };
    for (const c of allClients) if (c.ws.readyState === WebSocket.OPEN) n[adminWhere(c)]++;
    statHistory.push(n); if (statHistory.length > 360) statHistory.shift();
}
setInterval(sampleStats, 30000);
function sendToClient(c, obj) { if (c && c.ws && c.ws.readyState === WebSocket.OPEN) wsSendObj(c.ws, obj); }
function findClient(cid) { cid = Number(cid); for (const c of allClients) if (c.cid === cid) return c; return null; }
function worldClientOf(uid) { for (const c of worldClients) if (c.dbId === uid && c.world) return c; return null; }
const asInt = (v, d = 0) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : d; };

app.get('/api/admin/overview', requireAdmin, ah(async (req, res) => {
    const online = { total: 0, arena: 0, world: 0, sandbox: 0, menu: 0 };
    for (const c of allClients) if (c.ws.readyState === WebSocket.OPEN) { online.total++; online[adminWhere(c)]++; }
    const mem = process.memoryUsage(), totalAccounts = (await DB.get("SELECT COUNT(*) as count FROM users")).count;
    const worldPlayers = (await DB.get("SELECT COUNT(*) as count FROM world_players")).count;
    const bans = (await DB.get("SELECT COUNT(*) as count FROM banned_ips_v2")).count;
    res.json({
        online, rooms: Object.values(rooms).filter(r => r.status === 'running').length, roomsTotal: Object.keys(rooms).length,
        sandboxes: Object.keys(sandboxRooms).length, interiors: Object.keys(interiorRooms).length,
        accounts: totalAccounts, worldPlayers, bans, houses: houseOwner.size, memory: { heapMB: Math.round(mem.heapUsed / 1048576), rssMB: Math.round(mem.rss / 1048576) },
        uptime: Math.floor(process.uptime()), history: statHistory.concat([{ t: Date.now(), ...Object.fromEntries(['arena', 'world', 'sandbox', 'menu'].map(k => [k, online[k]])) }]),
        config: { maintenance_mode: GameConfig.maintenance, motd: GameConfig.motd, coin_multiplier: GameConfig.coinMul, world_score_multiplier: GameConfig.scoreMul, sandbox_mode: sandboxMode },
        audit: adminAudit.slice(0, 12)
    });
}));
// kept for older tools
app.get('/api/admin/stats', requireAdmin, ah(async (req, res) => {
    const totalPlayers = [...allClients].filter(c => c.player).length;
    const totalRooms = Object.values(rooms).filter(r => r.status === 'running').length;
    const totalAccounts = (await DB.get("SELECT COUNT(*) as count FROM users")).count;
    res.json({ totalPlayers, totalRooms, memory: { usedMB: Math.round(process.memoryUsage().heapUsed / 1048576) }, uptime: Math.floor(process.uptime()), totalAccounts });
}));
app.get('/api/admin/audit', requireAdmin, (req, res) => res.json(adminAudit));
app.get('/api/admin/tanks', requireAdmin, (req, res) => res.json(WORLD_TANKS));

// ---- live players (every connection) ----
app.get('/api/admin/players', requireAdmin, (req, res) => {
    res.json([...allClients].filter(c => c.ws.readyState === WebSocket.OPEN).map(adminClientInfo).sort((a, b) => (b.alive - a.alive) || (b.score - a.score)));
});
const PLAYER_ACTION_PERM = { kick: 'players.mod', ban: 'players.mod', rename: 'players.mod', message: 'players.test', heal: 'players.test', kill: 'players.mod',
    give_score: 'players.test', set_level: 'players.test', give_cash: 'players.test', give_bank: 'economy', give_tank: 'players.test',
    set_tank: 'players.test', tp_spawn: 'players.test', tp_home: 'players.test', tutorial: 'players.test' };
app.post('/api/admin/players/:cid/action', requireAdmin, (req, res) => {
    const c = findClient(req.params.cid); if (!c) return res.status(404).json({ error: 'That player is no longer connected.' });
    const { action } = req.body, value = req.body.value, p = c.player && !c.player.markedForDeletion ? c.player : null, w = c.world;
    const need = PLAYER_ACTION_PERM[action] || 'players.mod';
    if (!staffCan(req.staffRole, need)) return res.status(403).json({ error: `Your role (${req.staffRole}) can't use "${action}".` });
    const label = (p && p.name) || (Users.get(c.dbId) || {}).username || ('#' + c.cid);
    const needP = () => { if (!p) { res.status(400).json({ error: 'The player has no tank right now.' }); return false; } return true; };
    const needW = () => { if (!w || !p) { res.status(400).json({ error: 'The player is not in World Mode.' }); return false; } return true; };
    const worldDone = () => { if (w) { worldPushState(c); worldSave(c); } };
    switch (action) {
        case 'kick': c.ws.close(4000, 'Kicked by an admin'); if (p) p.markedForDeletion = true; break;
        case 'ban': {
            if (c.ipHash) { bannedIps.add(c.ipHash); DB.w("INSERT OR REPLACE INTO banned_ips_v2 (ip_hash, timestamp, reason) VALUES (?, ?, ?)", c.ipHash, Date.now(), String(req.body.reason || 'Banned from the admin panel').slice(0, 200)); }
            c.ws.close(4000, 'Banned'); if (p) p.markedForDeletion = true; break;
        }
        case 'rename': if (!needP()) return; p.name = String(value || 'Unnamed').slice(0, 20); break;
        case 'message': { const m = String(value || '').trim().slice(0, 300); if (!m) return res.status(400).json({ error: 'Empty message.' }); sendToClient(c, { type: 'broadcast', msgType: 'admin', message: m }); break; }
        case 'heal': if (!needP()) return; p.hp = p.getEffectiveMaxHp(); break;
        case 'kill': if (!needP()) return; if (p.room && p.room.mode === 'WORLD') return res.status(400).json({ error: 'Not in World Mode.' }); p.shieldUntil = 0; p.hp = -1e9; p.lastDamagedBy = null; break;   // far below 0: regeneration runs before the death check
        case 'give_score': {
            if (!needP()) return; const n = asInt(value); if (!n) return res.status(400).json({ error: 'Enter an amount.' });
            if (n > 0) p.addXP(Math.min(n, 50000000), true);
            else { p.score = Math.max(0, p.score + n); p.xp = p.level >= MAX_LEVEL ? 0 : Math.max(0, p.score - LEVEL_REQUIREMENTS[p.level]); }
            worldDone(); break;
        }
        case 'set_level': {
            if (!needP()) return; const lvl = clamp(asInt(value, 1), 1, MAX_LEVEL);
            if (p.score < LEVEL_REQUIREMENTS[lvl]) p.addXP(LEVEL_REQUIREMENTS[lvl] - p.score, true);
            if (w && p.level !== lvl) {                                        // World Mode keeps the level separately from the score
                const f = p.hp / Math.max(1, p.getEffectiveMaxHp());
                p.statPoints = Math.max(0, Math.min(MAX_STAT_POINTS - statsSpent(p), p.statPoints + (lvl > p.level ? statPointsBetween(p.level, lvl) : -statPointsBetween(lvl, p.level)))); p.level = lvl; p.maxHp = 100 + 15 * (lvl - 1); p.radius = lvl > 1 ? 20 + lvl * 0.3 : 20;
                p.hp = p.getEffectiveMaxHp() * f;
            }
            p.xp = p.level >= MAX_LEVEL ? 0 : Math.max(0, p.score - LEVEL_REQUIREMENTS[p.level]);
            worldDone(); break;
        }
        case 'give_cash': { if (!needW()) return; const n = asInt(value); w.sessionCoins = Math.max(0, (w.sessionCoins || 0) + n); worldNotice(c, `An admin ${n >= 0 ? 'gave you' : 'took'} ${fmtMoney(Math.abs(n))} cash.`, { sessionCoins: w.sessionCoins }); worldDone(); break; }
        case 'give_bank': { if (!c.dbId) return res.status(400).json({ error: 'Guest player – no bank account.' }); const n = asInt(value); Users.addCoins(c.dbId, n); if (w) { w.bankCoins = worldBankCoins(c); worldPushProfile(c); worldDone(); } else sendToClient(c, { type: 'profile_update', profile: Users.get(c.dbId) }); break; }
        case 'give_tank': {
            if (!needW()) return; const list = value === '*' ? Object.keys(WORLD_TANKS) : [String(value)];
            if (!list.every(t => WORLD_TANKS[t])) return res.status(400).json({ error: 'Unknown tank.' });
            for (const t of list) w.owned.add(t);
            worldNotice(c, `🎁 An admin gave you ${list.length > 1 ? 'every tank' : 'the ' + list[0]} – open the garage (G).`, { level: 'good' }); worldDone(); break;
        }
        case 'set_tank': { if (!needW()) return; const t = String(value); if (!WORLD_TANKS[t]) return res.status(400).json({ error: 'Unknown tank.' }); w.owned.add(t); worldSetTank(c, t); worldDone(); break; }
        case 'tp_spawn': { if (!needW()) return; if (p.vehicle) worldExitCar(c, true); if (p.flight) return res.status(400).json({ error: 'The player is flying.' }); worldGoto(c, 'ext', WL.spawn.x + (Math.random() - 0.5) * 60, WL.spawn.y); break; }
        case 'tp_home': { if (!needW()) return; if (p.flight) return res.status(400).json({ error: 'The player is flying.' }); if (p.vehicle) worldExitCar(c, true); const h = worldHomeSpawn(c.dbId); if (!h) return res.status(400).json({ error: 'The player owns no house.' }); worldGoto(c, h.scene, h.def.spawn.x, h.def.spawn.y); break; }
        case 'tutorial': if (!needW()) return; sendWorld(c, 'world_tutorial', { first: 0 }); break;
        default: return res.status(400).json({ error: 'Unknown action.' });
    }
    audit(req, 'player:' + action, `${label}${value !== undefined && value !== '' ? ' → ' + String(value).slice(0, 80) : ''}`);
    res.json({ success: true, player: allClients.has(c) && c.ws.readyState === WebSocket.OPEN ? adminClientInfo(c) : null });
});

// ---- World Mode ----
app.get('/api/admin/world', requireAdmin, (req, res) => {
    const staff = new Map(); for (const c of worldClients) { const co = c.world && worldEmployer(c.world); if (co) staff.set(co.id, (staff.get(co.id) || 0) + 1); }
    res.json({
        ready: !!WL, seed: WSEED, layoutVersion: WORLD_LAYOUT_VERSION, cities: W_CITIES.map(c => ({ id: c.id, name: c.name, tz: c.tz, style: c.style })),
        buildings: WL ? WL.buildings.length : 0, airports: WL ? WL.airports.length : 0, players: worldClients.size, interiors: Object.keys(interiorRooms).length,
        houses: houseOwner.size, parkedCars: parkedCars.size, traffic: traffic.length, peds: peds.length, taxis: taxiRides.size,
        companies: W_COMPANIES.map(co => ({ id: co.id, name: co.name, kind: co.kind, role: co.role, pay: co.pay, level: worldCoLevel(co), xp: (companyState.get(co.id) || {}).xp || 0, staffOnline: staff.get(co.id) || 0 })),
        tanks: WORLD_TANKS
    });
});
app.post('/api/admin/world/regenerate', requirePerm('world.edit'), (req, res) => {
    if (req.body.confirm !== 'REGENERATE') return res.status(400).json({ error: 'Type REGENERATE to confirm.' });
    worldRegenerate(); audit(req, 'world:regenerate', 'seed ' + WSEED); res.json({ success: true, seed: WSEED });
});
app.post('/api/admin/world/company', requirePerm('world.edit'), (req, res) => {
    const co = W_COMPANIES.find(c => c.id === req.body.id); if (!co || !WL) return res.status(404).json({ error: 'Unknown company.' });
    const lvl = clamp(asInt(req.body.level, 1), 1, COMPANY_LEVEL_XP.length), st = companyState.get(co.id);
    st.xp = COMPANY_LEVEL_XP[lvl - 1]; st.level = lvl;
    DB.w('INSERT INTO world_companies(id,xp,level) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET xp=excluded.xp, level=excluded.level', co.id, st.xp, lvl);
    worldAssignBranches(); const list = [...WL.branch]; for (const c of worldClients) sendWorld(c, 'world_branches', { list });
    audit(req, 'world:company', `${co.name} → level ${lvl}`); res.json({ success: true });
});

// ---- accounts ----
function parseUpgrades(s) { try { const u = JSON.parse(s || '{}'); return u && typeof u === 'object' ? u : {}; } catch { return {}; } }
app.get('/api/admin/accounts', requirePerm('accounts.view'), ah(async (req, res) => {
    const rows = await DB.all(`SELECT u.id, u.username, u.pfp, u.provider, u.coins, u.unlocked_colors, u.selected_color, u.session_token, u.high_score, u.kills,
        w.score AS w_score, w.level AS w_level, w.tank_type AS w_tank, w.session_coins AS w_cash, w.upgrades AS w_up, w.last_seen AS w_seen, w.job AS w_job
        FROM users u LEFT JOIN world_players w ON w.user_id = u.id ORDER BY u.username COLLATE NOCASE`);
    res.json(rows.map(a => {
        let colors = ['#ffffff']; try { colors = JSON.parse(a.unlocked_colors); } catch (e) { }
        const live = Users.get(a.id), wc = worldClientOf(a.id), up = parseUpgrades(a.w_up);
        return {
            id: a.id, username: a.username, pfp: a.pfp, provider: a.provider, coins: live ? live.coins : a.coins, unlocked_colors: colors, selected_color: a.selected_color,
            has_session: !!a.session_token, high_score: a.high_score || 0, kills: a.kills || 0, online: !!Users.refs.get(a.id), inWorld: !!wc,
            world: a.w_level != null ? { score: Math.floor(wc && wc.player ? wc.player.score : a.w_score || 0), level: wc && wc.player ? wc.player.level : a.w_level, tank: wc && wc.player ? wc.player.tankType : a.w_tank,
                cash: Math.floor(wc ? wc.world.sessionCoins : a.w_cash || 0), tanks: wc ? wc.world.owned.size : 1 + (Array.isArray(up.tanks) ? up.tanks.filter(t => t !== 'Basic').length : 0), lastSeen: a.w_seen || 0, job: a.w_job || null } : null
        };
    }));
}));
app.get('/api/admin/accounts/:id', requirePerm('accounts.view'), ah(async (req, res) => {
    const id = req.params.id, u = await DB.get('SELECT id, username, pfp, provider, coins, unlocked_colors, selected_color, high_score, kills, sub_until, session_token, badges FROM users WHERE id = ?', id);
    if (!u) return res.status(404).json({ error: 'No such account.' });
    const wrow = await DB.get('SELECT * FROM world_players WHERE user_id = ?', id), ach = await DB.all('SELECT a.name, a.badge, ua.unlocked_at FROM user_achievements_v2 ua JOIN achievements_v2 a ON a.id = ua.achievement_id WHERE ua.user_id = ? ORDER BY ua.unlocked_at DESC', id);
    const houses = [...houseOwner].filter(([, o]) => o.owner_id === id).map(([hid, o]) => ({ hid, since: o.purchased_at }));
    const wc = worldClientOf(id), up = parseUpgrades(wrow && wrow.upgrades), live = Users.get(id);
    const world = wrow ? {
        score: Math.floor(wc && wc.player ? wc.player.score : wrow.score), level: wc && wc.player ? wc.player.level : wrow.level, tank: wc && wc.player ? wc.player.tankType : wrow.tank_type,
        owned: wc ? [...wc.world.owned] : ['Basic', ...(Array.isArray(up.tanks) ? up.tanks.filter(t => t !== 'Basic') : [])], tutorialDone: wc ? !!wc.world.tut : !!up.tut,
        cash: Math.floor(wc ? wc.world.sessionCoins : wrow.session_coins), job: wrow.job, jobTasks: wrow.job_tasks, car: wrow.owned_car, fuel: wrow.car_fuel, playMinutes: Math.round((wrow.play_ms || 0) / 60000), lastSeen: wrow.last_seen, x: wrow.x, y: wrow.y
    } : null;
    let colors = ['#ffffff']; try { colors = JSON.parse(u.unlocked_colors); } catch (e) { }
    res.json({ ...u, session_token: undefined, badges: givenBadges(u), badgesShown: badgesOf(u, await staffRole(u.id, u.username).catch(() => null)), has_session: !!u.session_token, coins: live ? live.coins : u.coins, unlocked_colors: colors, online: !!Users.refs.get(id), inWorld: !!wc, world, houses, achievements: ach });
}));
// Account edits go through Users so a player who is online sees them at once (and the copy stays in step).
app.patch('/api/admin/accounts/:id', requirePerm('economy'), ah(async (req, res) => {
    const coins = parseInt(req.body.coins);
    if (isNaN(coins) || coins < 0) return res.status(400).json({ error: "Invalid coins value" });
    await Users.load(req.params.id); Users.set(req.params.id, { coins }); await DB.barrier();
    for (const c of allClients) if (c.dbId === req.params.id) { sendToClient(c, { type: 'profile_update', profile: Users.get(c.dbId) }); if (c.world) { c.world.bankCoins = coins; worldPushState(c); } }
    audit(req, 'account:set-coins', `${req.params.id} → ${coins}`);
    res.json({ success: true });
}));
app.post('/api/admin/accounts/:id/coins', requirePerm('economy'), ah(async (req, res) => {
    const d = asInt(req.body.delta); if (!d) return res.status(400).json({ error: 'Enter an amount.' });
    const u = await Users.load(req.params.id); if (!u) return res.status(404).json({ error: 'No such account.' });
    Users.addCoins(req.params.id, Math.max(d, -(u.coins || 0))); await DB.barrier();
    for (const c of allClients) if (c.dbId === req.params.id) { sendToClient(c, { type: 'profile_update', profile: Users.get(c.dbId) }); if (c.world) { c.world.bankCoins = worldBankCoins(c); worldPushState(c); } }
    audit(req, 'account:coins', `${u.username} ${d > 0 ? '+' : ''}${d}`);
    res.json({ success: true, coins: Users.get(req.params.id)?.coins });
}));
// World progress: reset, or set score / level / owned tanks. Applied live when the player is in the world, else saved.
app.post('/api/admin/accounts/:id/world', requirePerm('accounts.edit'), ah(async (req, res) => {
    const id = req.params.id, { action } = req.body, wc = worldClientOf(id);
    const row = await DB.get('SELECT * FROM world_players WHERE user_id = ?', id);
    if (!row && !wc) return res.status(404).json({ error: 'This account has never played World Mode.' });
    const tanks = Array.isArray(req.body.tanks) ? req.body.tanks.filter(t => WORLD_TANKS[t]) : null;
    if (action !== 'reset' && action !== 'set') return res.status(400).json({ error: 'Unknown action.' });
    if (wc) {
        const w = wc.world, p = wc.player;
        if (action === 'reset') {
            w.owned = new Set(['Basic']); w.sessionCoins = 0;
            if (p) { p.score = 0; p.level = 1; p.maxHp = 100; p.radius = 20; p.statPoints = 0; p.xp = 0; worldSetTank(wc, 'Basic'); p.hp = p.getEffectiveMaxHp(); }
            w.prog = { score: 0, level: 1, statPoints: 0, stats: p ? [...p.stats] : w.prog.stats, tankType: 'Basic' };
            worldNotice(wc, 'An admin reset your World Mode progress.', { level: 'warn', sessionCoins: 0 });
        } else {
            if (tanks) { w.owned = new Set(['Basic', ...tanks]); if (p && !w.owned.has(p.tankType)) worldSetTank(wc, 'Basic'); }
            if (p && req.body.score != null) { p.score = Math.max(0, asInt(req.body.score)); }
            if (p && req.body.level != null) { const lvl = clamp(asInt(req.body.level, 1), 1, MAX_LEVEL); p.level = lvl; p.maxHp = 100 + 15 * (lvl - 1); p.radius = lvl > 1 ? 20 + lvl * 0.3 : 20; p.hp = Math.min(p.hp, p.getEffectiveMaxHp()); }
            if (p) p.xp = p.level >= MAX_LEVEL ? 0 : Math.max(0, p.score - LEVEL_REQUIREMENTS[p.level]);
        }
        worldPushState(wc); worldSave(wc);
    } else {
        const up = parseUpgrades(row.upgrades);
        if (action === 'reset') {
            up.tanks = [];
            await DB.run("UPDATE world_players SET score=0, level=1, stat_points=0, tank_type='Basic', session_coins=0, upgrades=? WHERE user_id=?", JSON.stringify(up), id);
        } else {
            if (tanks) up.tanks = tanks.filter(t => t !== 'Basic');
            const owned = ['Basic', ...(up.tanks || [])], tank = owned.includes(row.tank_type) ? row.tank_type : 'Basic';
            const score = req.body.score != null ? Math.max(0, asInt(req.body.score)) : row.score, level = req.body.level != null ? clamp(asInt(req.body.level, 1), 1, MAX_LEVEL) : row.level;
            await DB.run('UPDATE world_players SET score=?, level=?, tank_type=?, upgrades=? WHERE user_id=?', score, level, tank, JSON.stringify(up), id);
        }
    }
    audit(req, 'account:world-' + action, `${id}${action === 'set' ? ` score=${req.body.score ?? '-'} level=${req.body.level ?? '-'} tanks=${tanks ? tanks.length : '-'}` : ''}`);
    res.json({ success: true, live: !!wc });
}));
app.post('/api/admin/accounts/:id/reset', requirePerm('accounts.danger'), ah(async (req, res) => {
    Users.set(req.params.id, { coins: 0, unlocked_colors: JSON.stringify(['#ffffff']), selected_color: '#ffffff', unlocked_skins: '[]', selected_skin: '' }); await DB.barrier();
    audit(req, 'account:reset-cosmetics', req.params.id);
    res.json({ success: true });
}));
app.delete('/api/admin/accounts/:id', requirePerm('accounts.danger'), ah(async (req, res) => {
    for (const c of [...allClients]) if (c.dbId === req.params.id) { try { c.ws.close(4000, 'Account deleted'); } catch (e) { } }
    Users.forget(req.params.id);
    await DB.run("DELETE FROM users WHERE id = ?", req.params.id);
    audit(req, 'account:delete', req.params.id);
    res.json({ success: true });
}));
app.post('/api/admin/accounts/:id/expire', requirePerm('accounts.danger'), ah(async (req, res) => {
    Users.set(req.params.id, { session_token: null }); await DB.barrier();
    audit(req, 'account:expire-session', req.params.id);
    res.json({ success: true });
}));
app.post('/api/admin/expire-all-sessions', requirePerm('accounts.danger'), ah(async (req, res) => {
    for (const r of Users.map.values()) r.session_token = null;
    await DB.run("UPDATE users SET session_token = NULL");
    audit(req, 'account:expire-all-sessions');
    res.json({ success: true });
}));

// ---- bans (manual) ----
app.post('/api/admin/bans', requirePerm('players.mod'), ah(async (req, res) => {
    const ip = String(req.body.ip || '').trim(); if (!ip) return res.status(400).json({ error: 'Enter an IP.' });
    bannedIps.add(ip); await DB.run("INSERT OR REPLACE INTO banned_ips_v2 (ip_hash, timestamp, reason) VALUES (?, ?, ?)", ip, Date.now(), String(req.body.reason || 'Manual ban').slice(0, 200));
    let kicked = 0; for (const c of [...allClients]) if (c.ipHash === ip) { kicked++; try { c.ws.close(4000, 'Banned'); } catch (e) { } if (c.player) c.player.markedForDeletion = true; }
    audit(req, 'ban', `${ip} (${kicked} connection${kicked === 1 ? '' : 's'} closed)`);
    res.json({ success: true, kicked });
}));

// ---- game config ----
const CONFIG_KEYS = ['maintenance_mode', 'motd', 'coin_multiplier', 'world_score_multiplier'];
async function loadGameConfig() {
    for (const r of await DB.all(`SELECT key, value FROM bot_config WHERE key IN (${CONFIG_KEYS.map(() => '?').join(',')})`, ...CONFIG_KEYS)) applyGameConfigRow(r.key, r.value);
    const sb = await DB.get("SELECT value FROM bot_config WHERE key = 'sandbox_mode'"); if (sb) sandboxMode = sb.value === 'true';
}
app.get('/api/admin/game-config', requireAdmin, (req, res) => {
    res.json({ maintenance_mode: GameConfig.maintenance, motd: GameConfig.motd, coin_multiplier: GameConfig.coinMul, world_score_multiplier: GameConfig.scoreMul, sandbox_mode: sandboxMode });
});
app.post('/api/admin/game-config', requirePerm('settings'), ah(async (req, res) => {
    const list = [], changed = [];
    for (const k of CONFIG_KEYS) if (req.body[k] !== undefined) { const v = String(req.body[k]); list.push(["INSERT OR REPLACE INTO bot_config (key, value) VALUES (?, ?)", [k, v]]); applyGameConfigRow(k, v); changed.push(k + '=' + v.slice(0, 40)); }
    if (list.length) await DB.tx(list);
    if (req.body.sandbox_mode !== undefined) { setSandboxMode(req.body.sandbox_mode === true || req.body.sandbox_mode === 'true'); changed.push('sandbox_mode=' + sandboxMode); }
    if (req.body.maintenance_mode !== undefined && GameConfig.maintenance)
        for (const c of allClients) if (!isAdminClient(c)) sendToClient(c, { type: 'broadcast', msgType: 'maintenance', message: 'Maintenance mode is on – new games cannot be started for now.' });
    if (changed.length) audit(req, 'config', changed.join(', '));
    res.json({ success: true, sandbox_mode: sandboxMode, config: { maintenance_mode: GameConfig.maintenance, motd: GameConfig.motd, coin_multiplier: GameConfig.coinMul, world_score_multiplier: GameConfig.scoreMul } });
}));

// ---- broadcast / kick all / downtime ----
app.post('/api/admin/broadcast', requirePerm('announce'), (req, res) => {
    const { message, type } = req.body, target = req.body.target || 'all';
    if (!message) return res.status(400).json({ error: "Message is required" });
    let sent = 0;
    for (const c of allClients) {
        if (target !== 'all' && adminWhere(c) !== target) continue;
        if (c.ws.readyState === WebSocket.OPEN) { wsSendObj(c.ws, { type: 'broadcast', msgType: type || 'announcement', message: String(message).slice(0, 500) }); sent++; }
    }
    audit(req, 'broadcast', `[${target}/${type || 'announcement'}] ${message}`);
    res.json({ sent });
});
app.post('/api/admin/kick-all', requirePerm('settings'), (req, res) => {
    let n = 0;
    for (const c of [...allClients]) { if (req.body && req.body.keepAdmin && isAdminClient(c)) continue; try { c.ws.close(4000, "Kicked by admin"); n++; } catch (e) { } if (c.player) c.player.markedForDeletion = true; }
    audit(req, 'kick-all', n + ' connection(s)');
    res.json({ success: true, kicked: n });
});
app.post('/api/admin/downtime', requirePerm('settings'), ah(async (req, res) => {
    const { title, message, severity, estimated_end } = req.body;
    if (!title || !message) return res.status(400).json({ error: "Title and message are required" });
    // First line of markdown encodes severity so the changelog renderer can extract it
    const markdown = `severity:${severity || 'warning'}\n${message}`;
    const endTime = estimated_end ? new Date(estimated_end).getTime() : null;
    await DB.run(`
        INSERT INTO changelogs (title, description, markdown, date, sort_order, type, estimated_end)
        VALUES (?, ?, ?, ?, ?, 'downtime', ?)
    `, title, message, markdown, Date.now(), 999, endTime);
    audit(req, 'downtime', title);
    res.json({ success: true });
}));

app.use((req, res, next) => {
    sendPage(req, res, '/404.html', path.join(__dirname, 'public', '404.html'), 404);
});

// ===================== HTTP & WEBSOCKET SERVER =====================

const server = http.createServer(app);
// Compression (permessage-deflate). Outbound traffic is most of the hosting bill, and the 30 Hz snapshots are very
// repetitive, so each connection keeps its compression dictionary between messages (server context takeover): a
// snapshot is then mostly "same as last time" and shrinks to ~10–15 % of its size. Costs ~300 KB of memory per player
// and some CPU on libuv's thread pool (not the game loop). WS_DEFLATE=off turns it off; WS_DEFLATE_LEVEL (1–9, default 6)
// trades CPU for size (1 ≈ 20 % more traffic for about half the compression CPU). Browsers support it natively.
const WS_DEFLATE_LEVEL = Math.max(1, Math.min(9, Number(process.env.WS_DEFLATE_LEVEL) || 6));
const wss = new WebSocket.Server({
    server,
    maxPayload: 512 * 1024,                // the largest real message (an anticheat snapshot PNG) is kept under ~360 KB by the client
    perMessageDeflate: String(process.env.WS_DEFLATE || 'on').toLowerCase() === 'off' ? false : {
        zlibDeflateOptions: { level: WS_DEFLATE_LEVEL, memLevel: 8 },
        zlibInflateOptions: { chunkSize: 16 * 1024 },
        serverNoContextTakeover: false,    // keep the dictionary between snapshots – this is where most of the saving comes from
        clientNoContextTakeover: true,     // players' messages are tiny inputs: don't keep an inflate dictionary per player
        serverMaxWindowBits: 15,
        threshold: 128,                    // pings, inputs and other small messages go out uncompressed
        concurrencyLimit: Math.max(4, os.cpus().length * 2)
    }
});

// ===================== GAME CLASSES =====================

// Fixed-capacity list used for spatial query results. Unlike `array.length = 0` (which makes V8 throw the backing store
// away, so every query re-grew three arrays from nothing), clearing it keeps its storage. Supports .length, .forEach
// and direct reads from .a[i] for i < length.
class NearList {
    constructor() { this.a = []; this.n = 0; }
    get length() { return this.n; }
    push(v) { this.a[this.n++] = v; }
    forEach(fn) { const a = this.a, n = this.n; for (let i = 0; i < n; i++) fn(a[i], i); }
}
const newNearResult = () => ({ entities: new NearList(), bullets: new NearList(), drones: new NearList() });

class SpatialGrid {
    constructor(size, cellSize) {
        this.cellSize = cellSize;
        this.cols = Math.ceil(size / cellSize);
        this.rows = Math.ceil(size / cellSize);
        this.cells = Array.from({ length: this.cols * this.rows }, newNearResult);
    }
    clear() {
        for (let i = 0; i < this.cells.length; i++) {
            const c = this.cells[i]; c.entities.n = 0; c.bullets.n = 0; c.drones.n = 0;
        }
    }
    insert(obj, type) {
        let col = Math.floor(obj.x / this.cellSize);
        let row = Math.floor(obj.y / this.cellSize);
        if (col < 0) col = 0; if (col >= this.cols) col = this.cols - 1;
        if (row < 0) row = 0; if (row >= this.rows) row = this.rows - 1;
        this.cells[col + row * this.cols][type].push(obj);
    }
    // Returns a SHARED result object (refilled on every call) instead of allocating three fresh arrays: this is called
    // several times per bullet per tick, and those arrays were most of the garbage that forced the long full GCs.
    // Callers use the result straight away and never keep it or query again while still iterating it.
    // mask: which lists to fill – 1 entities, 2 bullets, 4 drones (default all). Most callers need one list, and
    // copying the other two was the single largest cost of a busy tick.
    getNearby(x, y, range, mask = 7) {
        let result = this.scratch || (this.scratch = newNearResult());
        result.entities.n = 0; result.bullets.n = 0; result.drones.n = 0;
        let startCol = Math.max(0, Math.floor((x - range) / this.cellSize));
        let endCol = Math.min(this.cols - 1, Math.floor((x + range) / this.cellSize));
        let startRow = Math.max(0, Math.floor((y - range) / this.cellSize));
        let endRow = Math.min(this.rows - 1, Math.floor((y + range) / this.cellSize));

        for (let c = startCol; c <= endCol; c++) {
            for (let r = startRow; r <= endRow; r++) {
                let cell = this.cells[c + r * this.cols];
                if (mask & 1) for (let i = 0, a = cell.entities.a, n = cell.entities.n; i < n; i++) result.entities.push(a[i]);
                if (mask & 2) for (let i = 0, a = cell.bullets.a, n = cell.bullets.n; i < n; i++) result.bullets.push(a[i]);
                if (mask & 4) for (let i = 0, a = cell.drones.a, n = cell.drones.n; i < n; i++) result.drones.push(a[i]);
            }
        }
        return result;
    }
}

// Calls fn(obj) for every object of one kind ('entities' | 'bullets' | 'drones') in the cells round (x, y), straight from
// the cells – no copying into a result list. fn returning true stops early. Used by the per-bullet collision loops,
// which run thousands of times a tick in a busy arena.
SpatialGrid.prototype.eachIn = function (x, y, range, kind, fn) {
    const cs = this.cellSize, c0 = Math.max(0, Math.floor((x - range) / cs)), c1 = Math.min(this.cols - 1, Math.floor((x + range) / cs));
    const r0 = Math.max(0, Math.floor((y - range) / cs)), r1 = Math.min(this.rows - 1, Math.floor((y + range) / cs));
    for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) {
        const L = this.cells[c + r * this.cols][kind], a = L.a, n = L.n;
        for (let i = 0; i < n; i++) if (fn(a[i]) === true) return;
    }
};
// Sparse spatial hash with the SpatialGrid interface, for the World exterior (far too large for a dense grid).
class HashGrid {
    constructor(cellSize) { this.cellSize = cellSize; this.map = new Map(); this.pool = []; }
    clear() { for (const c of this.map.values()) { c.entities.n = 0; c.bullets.n = 0; c.drones.n = 0; this.pool.push(c); } this.map.clear(); }
    insert(obj, type) {
        const k = Math.floor(obj.x / this.cellSize) + Math.floor(obj.y / this.cellSize) * 100000;
        let c = this.map.get(k); if (!c) { c = this.pool.pop() || newNearResult(); this.map.set(k, c); }
        c[type].push(obj);
    }
    getNearby(x, y, range, mask = 7) {                                   // shared result object, see SpatialGrid.getNearby
        const result = this.scratch || (this.scratch = newNearResult());
        result.entities.n = 0; result.bullets.n = 0; result.drones.n = 0;
        this._near(x, y, range, result, mask);
        if (this.wrap && (x - range < 0 || x + range > this.wrap))       // the world wraps: look on the far side of the date line too
            this._near(x - range < 0 ? x + this.wrap : x - this.wrap, y, range, result, mask);
        return result;
    }
    eachIn(x, y, range, kind, fn) {                                       // see SpatialGrid.prototype.eachIn
        if (this._each(x, y, range, kind, fn)) return;
        if (this.wrap && (x - range < 0 || x + range > this.wrap)) this._each(x - range < 0 ? x + this.wrap : x - this.wrap, y, range, kind, fn);
    }
    _each(x, y, range, kind, fn) {
        const cs = this.cellSize;
        for (let c = Math.floor((x - range) / cs); c <= Math.floor((x + range) / cs); c++) for (let r = Math.floor((y - range) / cs); r <= Math.floor((y + range) / cs); r++) {
            const cell = this.map.get(c + r * 100000); if (!cell) continue;
            const L = cell[kind], a = L.a, n = L.n;
            for (let i = 0; i < n; i++) if (fn(a[i]) === true) return true;
        }
        return false;
    }
    _near(x, y, range, result, mask = 7) {
        const cs = this.cellSize;
        for (let c = Math.floor((x - range) / cs); c <= Math.floor((x + range) / cs); c++) for (let r = Math.floor((y - range) / cs); r <= Math.floor((y + range) / cs); r++) {
            const cell = this.map.get(c + r * 100000); if (!cell) continue;
            if (mask & 1) for (let i = 0, a = cell.entities.a, n = cell.entities.n; i < n; i++) result.entities.push(a[i]);
            if (mask & 2) for (let i = 0, a = cell.bullets.a, n = cell.bullets.n; i < n; i++) result.bullets.push(a[i]);
            if (mask & 4) for (let i = 0, a = cell.drones.a, n = cell.drones.n; i < n; i++) result.drones.push(a[i]);
        }
        return result;
    }
}

// ===================== MAZE =====================
// The Maze mode arena is a grid of MAZE_CELL squares; a square is either open or a solid wall block. Walls are grown
// as short straight / bent segments (like diep.io's maze), never inside the middle of the map, and a wall square is only
// placed if every open square can still reach every other one, so no area of the map is ever sealed off.
// Tanks, bots and shapes are pushed out of walls; bullets and (non-Necromancer) drones are destroyed when they touch one.
const MAZE_CELL = 250;
const SHAPE_TYPES = new Set(['square', 'triangle', 'pentagon', 'hexagon']);
const isShapeType = t => SHAPE_TYPES.has(t);
const isTankType = t => t === 'tank' || t === 'ai';
class Maze {
    constructor(size, cell = MAZE_CELL) {
        this.size = size; this.cell = cell; this.n = Math.max(1, Math.floor(size / cell));
        const N = this.n * this.n;
        this.cells = new Uint8Array(N);
        this._prev = new Int32Array(N); this._queue = new Int32Array(N); this._seen = new Uint8Array(N);
        this.generate();
        this.rects = this.mergeRects();
    }
    wall(cx, cy) { return cx >= 0 && cy >= 0 && cx < this.n && cy < this.n && this.cells[cx + cy * this.n] === 1; }
    // squares whose centre lies in the middle disc of the map stay open
    inCenter(cx, cy) { const c = this.cell, h = this.size / 2; return Math.hypot((cx + 0.5) * c - h, (cy + 0.5) * c - h) < this.size * 0.16 + c * 0.5; }
    centerCell() { const m = Math.min(this.n - 1, Math.floor(this.size / 2 / this.cell)); return m + m * this.n; }
    // true when every open square is reachable from the (always open) centre square
    connected() {
        const n = this.n, cells = this.cells, seen = this._seen, q = this._queue;
        seen.fill(0); let open = 0; for (let i = 0; i < cells.length; i++) if (!cells[i]) open++;
        const s = this.centerCell(); if (cells[s]) return false;
        let h = 0, t = 0, reached = 1; q[t++] = s; seen[s] = 1;
        while (h < t) {
            const i = q[h++], x = i % n, y = (i / n) | 0;
            if (x > 0 && !seen[i - 1] && !cells[i - 1]) { seen[i - 1] = 1; q[t++] = i - 1; reached++; }
            if (x < n - 1 && !seen[i + 1] && !cells[i + 1]) { seen[i + 1] = 1; q[t++] = i + 1; reached++; }
            if (y > 0 && !seen[i - n] && !cells[i - n]) { seen[i - n] = 1; q[t++] = i - n; reached++; }
            if (y < n - 1 && !seen[i + n] && !cells[i + n]) { seen[i + n] = 1; q[t++] = i + n; reached++; }
        }
        return reached === open;
    }
    canPlace(cx, cy) {
        if (cx < 0 || cy < 0 || cx >= this.n || cy >= this.n || this.wall(cx, cy) || this.inCenter(cx, cy)) return false;
        // no blocks that only touch another block at a corner (looks broken, and makes a zero-width gap)
        for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]])
            if (this.wall(cx + dx, cy + dy) && !this.wall(cx + dx, cy) && !this.wall(cx, cy + dy)) return false;
        const i = cx + cy * this.n; this.cells[i] = 1;
        if (this.connected()) return true;
        this.cells[i] = 0; return false;
    }
    generate() {
        const n = this.n, target = Math.floor(n * n * 0.24), dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
        let walls = 0;
        for (let attempt = 0; walls < target && attempt < 6000; attempt++) {
            let cx = (Math.random() * n) | 0, cy = (Math.random() * n) | 0;
            if (this.wall(cx, cy) || this.inCenter(cx, cy)) continue;
            // segments start in open space so they read as separate walls rather than one blob
            if (this.wall(cx + 1, cy) || this.wall(cx - 1, cy) || this.wall(cx, cy + 1) || this.wall(cx, cy - 1)) continue;
            let d = (Math.random() * 4) | 0; const len = 2 + ((Math.random() * 5) | 0);
            for (let k = 0; k < len && walls < target; k++) {
                if (!this.canPlace(cx, cy)) break;
                walls++;
                if (k > 0 && Math.random() < 0.22) d = (d + (Math.random() < 0.5 ? 1 : 3)) % 4;   // bend into an L
                cx += dirs[d][0]; cy += dirs[d][1];
            }
        }
    }
    // greedy merge of wall squares into rectangles (fewer things for the client to draw)
    mergeRects() {
        const n = this.n, c = this.cell, used = new Uint8Array(n * n), out = [];
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
            if (!this.wall(x, y) || used[x + y * n]) continue;
            let w = 1; while (x + w < n && this.wall(x + w, y) && !used[x + w + y * n]) w++;
            let h = 1;
            grow: while (y + h < n) { for (let k = 0; k < w; k++) if (!this.wall(x + k, y + h) || used[x + k + (y + h) * n]) break grow; h++; }
            for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) used[xx + yy * n] = 1;
            out.push([x * c, y * c, w * c, h * c]);
        }
        return out;
    }
    // does a circle overlap any wall?
    hitsCircle(x, y, r) {
        const c = this.cell, n = this.n, cells = this.cells;
        const x0 = Math.max(0, Math.floor((x - r) / c)), x1 = Math.min(n - 1, Math.floor((x + r) / c));
        const y0 = Math.max(0, Math.floor((y - r) / c)), y1 = Math.min(n - 1, Math.floor((y + r) / c));
        for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
            if (!cells[cx + cy * n]) continue;
            const nx = x < cx * c ? cx * c : x > cx * c + c ? cx * c + c : x, ny = y < cy * c ? cy * c : y > cy * c + c ? cy * c + c : y;
            if ((x - nx) * (x - nx) + (y - ny) * (y - ny) < r * r) return true;
        }
        return false;
    }
    // moves `o` (x, y, optional vx/vy) out of every wall it overlaps and removes the velocity going into the wall,
    // so tanks slide along walls instead of sticking to them
    pushOut(o, r) {
        const c = this.cell, n = this.n, cells = this.cells; let moved = false;
        for (let pass = 0; pass < 3; pass++) {
            let any = false;
            const x0 = Math.max(0, Math.floor((o.x - r) / c)), x1 = Math.min(n - 1, Math.floor((o.x + r) / c));
            const y0 = Math.max(0, Math.floor((o.y - r) / c)), y1 = Math.min(n - 1, Math.floor((o.y + r) / c));
            for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
                if (!cells[cx + cy * n]) continue;
                const rx0 = cx * c, ry0 = cy * c, rx1 = rx0 + c, ry1 = ry0 + c;
                const nx = Math.max(rx0, Math.min(o.x, rx1)), ny = Math.max(ry0, Math.min(o.y, ry1));
                const dx = o.x - nx, dy = o.y - ny, d2 = dx * dx + dy * dy;
                if (d2 >= r * r) continue;
                let ux, uy, pen;
                if (d2 > 1e-6) { const d = Math.sqrt(d2); ux = dx / d; uy = dy / d; pen = r - d; }
                else {                                                     // centre inside the block: leave through the nearest open face
                    const faces = [[o.x - rx0, -1, 0, !this.wall(cx - 1, cy)], [rx1 - o.x, 1, 0, !this.wall(cx + 1, cy)], [o.y - ry0, 0, -1, !this.wall(cx, cy - 1)], [ry1 - o.y, 0, 1, !this.wall(cx, cy + 1)]];
                    let best = null; for (const f of faces) if (f[3] && (!best || f[0] < best[0])) best = f;
                    if (!best) for (const f of faces) if (!best || f[0] < best[0]) best = f;
                    ux = best[1]; uy = best[2]; pen = best[0] + r;
                }
                o.x += ux * pen; o.y += uy * pen;
                if (typeof o.vx === 'number') { const vn = o.vx * ux + o.vy * uy; if (vn < 0) { o.vx -= vn * ux; o.vy -= vn * uy; } }
                any = true;
            }
            if (!any) break;
            moved = true;
        }
        return moved;
    }
    // clear straight line between two points for a circle of radius r
    los(x0, y0, x1, y1, r = 0) {
        const dx = x1 - x0, dy = y1 - y0, k = Math.ceil(Math.hypot(dx, dy) / (this.cell * 0.2));
        for (let i = 1; i < k; i++) { const t = i / k; if (this.hitsCircle(x0 + dx * t, y0 + dy * t, r)) return false; }
        return true;
    }
    cellAt(x, y) { const n = this.n; return Math.max(0, Math.min(n - 1, Math.floor(x / this.cell))) + Math.max(0, Math.min(n - 1, Math.floor(y / this.cell))) * n; }
    cellCenter(i) { return { x: (i % this.n + 0.5) * this.cell, y: (((i / this.n) | 0) + 0.5) * this.cell }; }
    nearestOpen(i) {                                                     // breadth-first search through any squares
        if (!this.cells[i]) return i;
        const n = this.n, seen = this._seen, q = this._queue; seen.fill(0);
        let h = 0, t = 0; q[t++] = i; seen[i] = 1;
        while (h < t) {
            const j = q[h++]; if (!this.cells[j]) return j;
            const x = j % n, y = (j / n) | 0;
            for (const k of [x > 0 ? j - 1 : -1, x < n - 1 ? j + 1 : -1, y > 0 ? j - n : -1, y < n - 1 ? j + n : -1]) if (k >= 0 && !seen[k]) { seen[k] = 1; q[t++] = k; }
        }
        return i;
    }
    // shortest path of squares from (fx,fy) to (tx,ty), start square excluded; null when there is none
    path(fx, fy, tx, ty) {
        const n = this.n, cells = this.cells, prev = this._prev, q = this._queue;
        const s = this.nearestOpen(this.cellAt(fx, fy)), g = this.nearestOpen(this.cellAt(tx, ty));
        if (s === g) return [g];
        prev.fill(-1); prev[s] = s;
        let h = 0, t = 0; q[t++] = s;
        while (h < t) {
            const j = q[h++]; if (j === g) break;
            const x = j % n, y = (j / n) | 0;
            if (x > 0 && prev[j - 1] < 0 && !cells[j - 1]) { prev[j - 1] = j; q[t++] = j - 1; }
            if (x < n - 1 && prev[j + 1] < 0 && !cells[j + 1]) { prev[j + 1] = j; q[t++] = j + 1; }
            if (y > 0 && prev[j - n] < 0 && !cells[j - n]) { prev[j - n] = j; q[t++] = j - n; }
            if (y < n - 1 && prev[j + n] < 0 && !cells[j + n]) { prev[j + n] = j; q[t++] = j + n; }
        }
        if (prev[g] < 0) return null;
        const out = []; for (let j = g; j !== s; j = prev[j]) out.push(j);
        return out.reverse();
    }
    // a random point inside an open square, at least r from every wall
    randomOpenPoint(r = 40) {
        const c = this.cell, m = Math.min(r, c / 2 - 1);
        for (let i = 0; i < 400; i++) {
            const cx = (Math.random() * this.n) | 0, cy = (Math.random() * this.n) | 0;
            if (this.wall(cx, cy)) continue;
            return { x: cx * c + m + Math.random() * (c - 2 * m), y: cy * c + m + Math.random() * (c - 2 * m) };
        }
        return { x: this.size / 2, y: this.size / 2 };
    }
}

class Room {
    constructor(id, mode, config = {}) {
        this.id = id;
        this.mode = mode;
        this.config = {
            shapeCount: config.shapeCount ?? DEFAULT_SHAPE_COUNT,
            botCount: config.botCount ?? DEFAULT_BOT_COUNT,
            shapeRespawn: config.shapeRespawn ?? true,
            ...config
        };
        // Arena side length. Every arena used to be WORLD_SIZE; sandboxes can be resized by their owner.
        this.size = Math.round(Number(this.config.size) > 0 ? Number(this.config.size) : WORLD_SIZE);
        this.isSandbox = mode === 'SANDBOX';
        this.maze = mode === 'MAZE' ? new Maze(this.size) : null;
        this.entities = [];
        this.bullets = [];
        this.drones = [];
        this.clients = [];
        this.nextEntityId = 1;
        this.nextBulletId = 1;
        this.nextDroneId = 1;
        this.grid = new SpatialGrid(this.size, 250);
        this.status = 'running';
        this.spawnEntities();
    }

    // What a client needs to draw this arena: its size, maze walls and (in a sandbox) the party code and settings.
    arenaInfo(client) {
        const info = { type: 'arena', mode: this.mode, size: this.size, walls: this.maze ? this.maze.rects : [] };
        if (this.isSandbox) info.sandbox = { code: this.sandboxCode, owner: this.owner === client, players: this.clients.length, shapeCount: this.config.shapeCount, botCount: this.config.botCount, size: this.size };
        return info;
    }
    broadcastArena() { for (const c of this.clients) if (c.ws.readyState === WebSocket.OPEN) wsSendObj(c.ws, this.arenaInfo(c)); }

    // Random spawn point inside the arena: never inside (or touching) a maze wall, and optionally away from the middle.
    randomSpawnPoint(r = 40, avoidCenter = false) {
        const S = this.size;
        for (let i = 0; i < 80; i++) {
            const p = this.maze ? this.maze.randomOpenPoint(r) : { x: r + Math.random() * (S - 2 * r), y: r + Math.random() * (S - 2 * r) };
            if (avoidCenter && S >= 3000 && Math.abs(p.x - S / 2) < 800 && Math.abs(p.y - S / 2) < 800) continue;
            if (this.maze && this.maze.hitsCircle(p.x, p.y, r)) continue;
            return p;
        }
        return this.maze ? this.maze.randomOpenPoint(r) : { x: Math.random() * S, y: Math.random() * S };
    }

    // ---- sandbox settings (owner only; validated here) ----
    applySandboxSettings(s) {
        const num = (v, lo, hi, def) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def; };
        this.config.shapeCount = num(s.shapeCount, 0, SANDBOX_LIMITS.shapes, this.config.shapeCount);
        this.config.botCount = num(s.botCount, 0, SANDBOX_LIMITS.bots, this.config.botCount);
        const size = num(s.size, SANDBOX_LIMITS.minSize, SANDBOX_LIMITS.maxSize, this.size);
        if (size !== this.size) this.resize(size);
        // too many shapes or bots for the new settings: remove the extras straight away
        let shapes = 0, bots = 0;
        const removed = new Set();
        for (const e of this.entities) {
            if (isShapeType(e.type) || e.type === 'powerup') { if (++shapes > this.config.shapeCount) removed.add(e); }
            else if (e.type === 'ai') { if (++bots > this.config.botCount) removed.add(e); }
        }
        if (removed.size) {
            this.entities = this.entities.filter(e => !removed.has(e));
            this.drones = this.drones.filter(d => !removed.has(d.owner));
            for (const e of removed) e.markedForDeletion = true;
        }
        for (let i = bots; i < this.config.botCount; i++) this.spawnBot(i);
        this.broadcastArena();
    }
    resize(size) {
        this.size = size;
        this.grid = new SpatialGrid(size, 250);
        for (const e of this.entities) { e.x = Math.max(0, Math.min(size, e.x)); e.y = Math.max(0, Math.min(size, e.y)); e.wanderAnchorX = Math.random() * size; e.wanderAnchorY = Math.random() * size; }
        for (const d of this.drones) { d.x = Math.max(0, Math.min(size, d.x)); d.y = Math.max(0, Math.min(size, d.y)); }
        this.bullets = this.bullets.filter(b => b.x >= 0 && b.y >= 0 && b.x <= size && b.y <= size);
    }

    stop() {
        this.status = 'stopped';
        this.clients.forEach(c => {
            try { c.ws.close(4000, "Server Stopped"); } catch(e){}
        });
        this.clients = [];
        this.entities = [];
        this.bullets = [];
        this.drones = [];
        this.grid.clear();
    }

    start() {
        if (this.status === 'stopped') {
            this.status = 'running';
            if (this.mode === 'MAZE') this.maze = new Maze(this.size);   // a fresh maze every boot
            this.nextEntityId = 1;
            this.nextBulletId = 1;
            this.nextDroneId = 1;
            this.spawnEntities();
        }
    }

    restart() {
        this.stop();
        this.start();
    }

    spawnEntities() {
    for (let i = 0; i < this.config.shapeCount; i++) {
        this.spawnShape();
    }

    for (let i = 0; i < this.config.botCount; i++) {
        this.spawnBot(i);
    }
}

    spawnShape() {
        const S = this.size;
        let x = Math.random() * S, y = Math.random() * S;
        // the original arena keeps its exact shape distribution; other sizes use the same layout scaled to the arena
        let isCenter = S === WORLD_SIZE ? (x > 1400 && x < 2600 && y > 1400 && y < 2600) : (Math.abs(x - S / 2) < S * 0.11 && Math.abs(y - S / 2) < S * 0.11);
        let type;

        if (isCenter && Math.random() < 0.08) {
            x = S / 2 + (Math.random() * 200 - 100);
            y = S / 2 + (Math.random() * 200 - 100);
            type = 'hexagon';
        } else {
            type = isCenter 
                ? ['pentagon', 'pentagon', 'triangle', 'pentagon'][Math.floor(Math.random()*4)]
                : ['square','square','square','triangle','triangle','pentagon'][Math.floor(Math.random()*5)]; 
        }
        if (this.maze && this.maze.hitsCircle(x, y, 50)) {              // never inside a maze wall
            const p = this.maze.randomOpenPoint(50); x = p.x; y = p.y;
        }
        const shape = new Entity(this, x, y, type);

if (Math.random() < POWERUP_SPAWN_CHANCE) {
    shape.type = 'powerup';
    shape.powerupType = POWERUP_TYPES[
        Math.floor(Math.random() * POWERUP_TYPES.length)
    ];

    shape.hp = 550;
    shape.maxHp = 550;
    shape.radius = 30;
    shape.xpVal = 4000;
}

this.entities.push(shape);
    }

    spawnBot(index, startScore = 0) {
        let team;
        if (this.mode === "2TDM") {
            let t1Count = this.entities.filter(e => e.team === 1 && ['tank', 'ai'].includes(e.type)).length;
            let t2Count = this.entities.filter(e => e.team === 2 && ['tank', 'ai'].includes(e.type)).length;
            team = t1Count <= t2Count ? 1 : 2;
        } else if (this.mode === "4TDM") {
            let counts = [0, 0, 0, 0];
            this.entities.forEach(e => {
                if(['tank', 'ai'].includes(e.type) && e.team >= 1 && e.team <= 4) counts[e.team-1]++;
            });
            team = counts.indexOf(Math.min(...counts)) + 1;
        } else {
            team = this.nextEntityId + 100;     // unique, like a player's (index + 5 could equal a player's team and draw the bot in your colour)
        }

        let bx, by;
        if(this.mode === "2TDM") {
            bx = team === 1 ? Math.random()*350 + 25 : WORLD_SIZE - 350 - Math.random()*25;
            by = Math.random() * WORLD_SIZE;
        } else if (this.mode === "4TDM") {
            let px = Math.random() * 550 + 25;
            let py = Math.random() * 550 + 25;
            if (team === 1) { bx = px; by = py; } 
            else if (team === 2) { bx = WORLD_SIZE - px; by = WORLD_SIZE - py; } 
            else if (team === 3) { bx = WORLD_SIZE - px; by = py; } 
            else if (team === 4) { bx = px; by = WORLD_SIZE - py; } 
        } else {
            const p = this.randomSpawnPoint(40, false);
            bx = p.x; by = p.y;
        }
        let bot = new Entity(this, bx, by, 'ai', "", team);
        bot.skin = botSkin();
        if (sandboxMode && !this.isSandbox) {           // private sandboxes always start everyone at level 1
            bot.addXP(SANDBOX_SPAWN_SCORE);
        } else if (startScore > 0) {
            bot.addXP(startScore);
        }
        if (this.mode !== 'WORLD' && !this.isSandbox) giveSpawnShield(bot, BOT_SPAWN_SHIELD_MS, false);
        this.entities.push(bot);
    }
}

function isInProtectedBase(room, obj, viewerTeam = 0) {
    if (!obj) return false;

    const PROX = 350;
    const BASE_SIZE_4 = 600;
    const BASE_WIDTH_2 = 400;

    if (
        viewerTeam !== 0 &&
        obj.team !== 0 &&
        obj.team === viewerTeam
    ) {
        return false;
    }

    if (room.mode === "2TDM") {

        if (obj.x < BASE_WIDTH_2 + PROX) {
            if (obj.team === 1) return true;
            if (obj.team === 0) return true;
        }

        if (obj.x > WORLD_SIZE - BASE_WIDTH_2 - PROX) {
            if (obj.team === 2) return true;
            if (obj.team === 0) return true;
        }
    }

    if (room.mode === "4TDM") {

        let inTL =
            obj.x < BASE_SIZE_4 + PROX &&
            obj.y < BASE_SIZE_4 + PROX;

        let inTR =
            obj.x > WORLD_SIZE - BASE_SIZE_4 - PROX &&
            obj.y < BASE_SIZE_4 + PROX;

        let inBL =
            obj.x < BASE_SIZE_4 + PROX &&
            obj.y > WORLD_SIZE - BASE_SIZE_4 - PROX;

        let inBR =
            obj.x > WORLD_SIZE - BASE_SIZE_4 - PROX &&
            obj.y > WORLD_SIZE - BASE_SIZE_4 - PROX;

        if (inTL && (obj.team === 1 || obj.team === 0)) return true;
        if (inBR && (obj.team === 2 || obj.team === 0)) return true;
        if (inTR && (obj.team === 3 || obj.team === 0)) return true;
        if (inBL && (obj.team === 4 || obj.team === 0)) return true;
    }

    return false;
}
function getSafeZone(room, team) {
    if (room.mode === "2TDM") {
        return {
            x: team === 1 ? WORLD_SIZE * 0.22 : WORLD_SIZE * 0.78,
            y: WORLD_SIZE / 2
        };
    }

    if (room.mode === "4TDM") {
        if (team === 1) return { x: WORLD_SIZE * 0.22, y: WORLD_SIZE * 0.22 };
        if (team === 2) return { x: WORLD_SIZE * 0.78, y: WORLD_SIZE * 0.78 };
        if (team === 3) return { x: WORLD_SIZE * 0.78, y: WORLD_SIZE * 0.22 };
        if (team === 4) return { x: WORLD_SIZE * 0.22, y: WORLD_SIZE * 0.78 };
    }

    const S = room.size || WORLD_SIZE;
    return { x: S / 2, y: S / 2 };
}
// Returns true if obj is inside an ENEMY base zone that the AI (of aiTeam) cannot enter.
// The AI's own base is excluded — bots can freely walk there.
// The team bases as the client draws them (public/client.js, "TDM BASE DRAWING"): [x, y, w, h] in world units.
function tdmBaseRects(mode) {
    if (mode === '2TDM') return [[0, 0, 400, WORLD_SIZE], [WORLD_SIZE - 400, 0, 400, WORLD_SIZE]];
    if (mode === '4TDM') { const b = BASE_SIZE, e = WORLD_SIZE - b; return [[0, 0, b, b], [e, 0, b, b], [0, e, b, b], [e, e, b, b]]; }
    return [];
}
function isInEnemyBase(room, obj, aiTeam) {
    if (!obj) return false;
    
    const PROX = 350;
    const BASE_SIZE_4 = 600;
    const BASE_WIDTH_2 = 400;

    if (room.mode === "2TDM") {
        // Team 1 owns the left side, team 2 owns the right side.
        if (aiTeam !== 1 && obj.x < BASE_WIDTH_2 + PROX) return true;
        if (aiTeam !== 2 && obj.x > WORLD_SIZE - BASE_WIDTH_2 - PROX) return true;
    }

    if (room.mode === "4TDM") {
        // Teams: 1=TL, 2=BR, 3=TR, 4=BL
        let inTL = obj.x < BASE_SIZE_4 + PROX && obj.y < BASE_SIZE_4 + PROX;
        let inBR = obj.x > WORLD_SIZE - BASE_SIZE_4 - PROX && obj.y > WORLD_SIZE - BASE_SIZE_4 - PROX;
        let inTR = obj.x > WORLD_SIZE - BASE_SIZE_4 - PROX && obj.y < BASE_SIZE_4 + PROX;
        let inBL = obj.x < BASE_SIZE_4 + PROX && obj.y > WORLD_SIZE - BASE_SIZE_4 - PROX;
        if (inTL && aiTeam !== 1) return true;
        if (inBR && aiTeam !== 2) return true;
        if (inTR && aiTeam !== 3) return true;
        if (inBL && aiTeam !== 4) return true;
    }

    return false;
}

// One game (a life in an arena) added to the player's statistics, for logged-in players outside Sandbox and World Mode.
// Totals that pass a milestone unlock the long-term achievements.
function recordRunStats(client, e, died, coins) {
    const room = e && e.room;
    if (!client || !client.dbId || !room || room.isSandbox || room.mode === 'WORLD' || !e.isPlayer) return;
    const ms = Date.now() - (e.spawnTime || Date.now());
    if (!died && ms < 5000 && !e.score) return;                       // opened and closed straight away: not a game
    const uid = client.dbId, ws = client.ws;
    DB.op('statsRecord', { u: uid, died: !!died, ms, score: Math.floor(e.score || 0), tank: e.tankType || 'Basic', level: e.level || 1, kills: e.runKills || 0,
        shapes: e.runShapes || 0, coins: Math.max(0, (coins | 0) + (e.runBounty | 0)), mode: room.mode }).then(t => {
        if (t) achSync(uid, ws);
    }).catch(err => console.error('[Stats]', err.message));
}

// Achievements are worked out by the database worker (achSync op) from the player's statistics. Each newly unlocked
// tier pays its coin reward and sends the unlock notice.
const ACH_DEFS = ACHIEVEMENTS.map(a => ({ id: a.id, goals: a.goals }));
const achInfo = (a, t) => ({ id: achRowId(a.id, t), base: a.id, tier: t, tierName: ACH_TIERS[t].name, name: a.name, badge: a.badge,
    description: achTierDesc(a, t), reward: ACH_TIERS[t].reward });
function achSync(uid, ws, bump) {
    if (!uid) return Promise.resolve(null);
    return DB.op('achSync', { u: uid, defs: ACH_DEFS, bump: bump || null }).then(r => {
        if (!r) return null;
        let coins = 0;
        for (const { a, t } of r.unlocked || []) {
            const A = ACH_BY_ID.get(a); if (!A || !ACH_TIERS[t]) continue;
            coins += ACH_TIERS[t].reward;
            achLiveSeen.set(uid + '\u0000' + a, Math.max(achLiveSeen.get(uid + '\u0000' + a) ?? -1, t));
            if (ws && ws.readyState === WebSocket.OPEN) wsSendObj(ws, { type: 'achievement_unlocked', achievement: achInfo(A, t), progress: r.progress });
        }
        if (coins > 0) {
            Users.addCoins(uid, coins);
            const usr = Users.get(uid);
            if (usr) for (const c of allClients) if (c.dbId === uid && c.ws && c.ws.readyState === WebSocket.OPEN) wsSendObj(c.ws, { type: 'profile_update', profile: usr });
        }
        return r;
    }).catch(err => { console.error('[Achievements]', err.message); return null; });
}
// Live progress (score, time alive, kills): asks the database only when a value passes a tier this process hasn't seen
// the player reach yet, so it costs nothing while nothing new can unlock.
const achLiveSeen = new Map();          // uid \0 achievement -> highest tier index known to be reached (-1 none)
function achLive(uid, ws, id, value) {
    const a = ACH_BY_ID.get(id); if (!uid || !a || !Number.isFinite(value)) return;
    const key = uid + '\u0000' + id, seen = achLiveSeen.get(key) ?? -1;
    let t = -1; for (let i = 0; i < a.goals.length; i++) if (value >= a.goals[i]) t = i;
    if (t <= seen) return;
    achLiveSeen.set(key, t);
    achSync(uid, ws, { a: id, v: value });
}
setInterval(() => { if (achLiveSeen.size > 200000) achLiveSeen.clear(); }, 3600 * 1000);
// score and survival, every two seconds for every logged-in player in a game (any mode but a private Sandbox)
function achLiveTick() {
    const now = Date.now();
    for (const room of Object.values(rooms)) {
        if (!room || room.isSandbox || !room.clients) continue;
        for (const c of room.clients) {
            const e = c.player; if (!c.dbId || !e || !e.isPlayer || e.hp <= 0) continue;
            achLive(c.dbId, c.ws, 'unstoppable', Math.floor((e.score || 0) - (e.boosted ? SANDBOX_SPAWN_SCORE : 0)));   // the score sandbox mode handed out doesn't count
            achLive(c.dbId, c.ws, 'survivor', now - (e.spawnTime || now));
        }
    }
}
setInterval(achLiveTick, 2000);

// ===================== GLOBAL LEADERBOARD =====================
const LEADERBOARD_LIMIT = 50;
const LEADERBOARD_TANK_LIMIT = 15;   // best scores kept per tank (per mode, players and bots apart) for the tank filter
const lbCutoff = new Map();      // mode|bot|tank -> { p, t }: what a new score must beat to be kept (as last reported by the worker)

// Records a death's score against the global per-mode leaderboard, keeping only the top LEADERBOARD_LIMIT entries for
// that mode. `entity` is whoever just died (the scorer); `killer`/`killerClient` (both optional) describe whoever landed
// the killing blow. Scores that can't make the board are dropped here without a database round trip; the rest (count,
// insert, prune, account names) is one transaction in the database worker.
function recordLeaderboardScore(mode, entity, killer, killerClient) {
    if (!['tank', 'ai'].includes(entity.type)) return;
    if (!Number.isFinite(entity.score) || entity.score <= 0) return;
    const score = Math.floor(entity.score), cutKey = mode + '|' + (entity.type === 'ai' ? 1 : 0) + '|' + (entity.tankType || ''), cut = lbCutoff.get(cutKey);
    if (cut && cut.p != null && score <= cut.p && cut.t != null && score <= cut.t) return;      // can't make either board
    // This runs before the client's `.player` reference is cleared on death, so we can still look up a linked account.
    const scorerRoomClient = entity.room?.clients?.find(c => c.player === entity) || null;
    DB.op('lbRecord', {
        mode, limit: LEADERBOARD_LIMIT, tankLimit: LEADERBOARD_TANK_LIMIT, scorerId: scorerRoomClient?.dbId || null, killerId: killerClient?.dbId || null,
        row: {
            mode, score,
            tank: entity.tankType || null,
            pos_x: entity.x,
            pos_y: entity.y,
            scorer_name: entity.name || (entity.type === 'ai' ? 'Bot' : 'Unnamed'),
            scorer_is_bot: entity.type === 'ai' ? 1 : 0,
            killer_name: killer ? (killer.name || (killer.type === 'ai' ? 'Bot' : 'Unnamed')) : null,
            killer_is_bot: killer ? (killer.type === 'ai' ? 1 : 0) : null,
            created_at: Date.now()
        }
    }).then(r => { if (r) lbCutoff.set(cutKey, r); else lbCutoff.delete(cutKey); })
      .catch(err => console.error('[Leaderboard]', err.message));
}

function formatLeaderboardRow(row, index) {
    return {
        rank: index + 1,
        score: row.score,
        tank: row.tank,
        position: { x: row.pos_x, y: row.pos_y },
        mode: row.mode,
        scorer: {
            name: row.scorer_name,
            isBot: !!row.scorer_is_bot,
            account: row.scorer_account_id
                ? { id: row.scorer_account_id, username: row.scorer_account_name }
                : null
        },
        killer: {
            name: row.killer_name,
            isBot: row.killer_is_bot === null ? null : !!row.killer_is_bot,
            account: row.killer_account_id
                ? { id: row.killer_account_id, username: row.killer_account_name }
                : null
        },
        timestamp: row.created_at
    };
}

class Entity {
    constructor(room, x, y, type, name = "", team = 0, isPlayer = false, ws = null) {
        this.room = room;
        this.id = room.nextEntityId++;
        this.x = x; this.y = y; this.type = type;
        this.name = name; this.team = team;
        this.isPlayer = isPlayer; this.ws = ws;
        this.tankType = 'Basic';
        this.score = 0; this.level = 1; this.xp = 0; this.statPoints = 0;
        this.stats = [0,0,0,0,0,0,0,0];
        this.hp = 100; this.maxHp = 100;
        this.powerups = {
    movementSpeed: 0,
    reload: 0,
    damage: 0,
    fov: 0,
    bulletSpeed: 0,
    forceField: 0,
    maxHealth: 0,
    healthRegen: 0
};

this.maxHealthPowerupActive = false;
this.baseMaxHpBeforePowerup = null;
        this.radius = 20; this.angle = 0;
        this.vehicle = null; this.flight = null; this.taxiRide = null; this.ghost = false;
        this.vx = 0; this.vy = 0;
        this.barrelTimers = []; this.wasShooting = false; this.activeDrones = 0;
        this.inputs = { up: false, down: false, left: false, right: false, shooting: false, angle: 0, repel: false };
        this.markedForDeletion = false;
        this.spawnTime = Date.now();
        this.targetId = null; 
        this.lastDamagedBy = null;
        this.nameColor = '#ffffff';
        this.lastDamageTime = Date.now();
        this.thinkTimer = Math.floor(Math.random() * 10); 
        this.aiTarget = null; 
        this.evadeVx = 0; 
        this.evadeVy = 0;
        // Wander anchor: each idle bot patrols around its own point instead of
        // every idle bot being pulled back toward the exact same map-center
        // coordinate, which is what caused AI tanks to flock together and
        // gather in the middle of the map. Re-rolled periodically so patrol
        // routes keep drifting instead of getting stuck in one spot forever.
        this.wanderAnchorX = x;
        this.wanderAnchorY = y;
        this.wanderAnchorTimer = 600 + Math.floor(Math.random() * 900); // ~10-25s @60fps
        // Light separation nudge away from other nearby bots so idle AI
        // spreads out instead of stacking on top of each other.
        this.flockSeparationX = 0;
        this.flockSeparationY = 0;
        // Manager invisibility
        this.opacity = 1;
        this.stillTicks = 0;
        this.levelUpTicks = SANDBOX_LEVEL_TICKS - 1;
        // Maze navigation state (bots only)
        this.navPath = null; this.navGoalCell = -1; this.navRepath = 0; this.navStuck = 0;
        if(type === 'square') { this.hp = 14; this.maxHp = 14; this.radius = 15; this.xpVal = 60; }
        if(type === 'triangle') { this.hp = 35; this.maxHp = 35; this.radius = 18; this.xpVal = 150; }
        if(type === 'pentagon') { this.hp = 140; this.maxHp = 140; this.radius = 30; this.xpVal = 600; }
        if(type === 'hexagon') { this.hp = 750; this.maxHp = 750; this.radius = 45; this.xpVal = 2000; }
        if(type === 'ai') { this.name = BOT_NAMES[Math.floor(Math.random()*BOT_NAMES.length)] || "Bot"; }
    }
    getPowerupActive(type) {
    return (this.powerups?.[type] || 0) > Date.now();
}

getEffectiveMaxHp() {
    const base = this.maxHp + (this.stats[1] * 20);
    return this.worldFx && this.worldFx.armor ? base * (1 + this.worldFx.armor) : base;   // World Mode garage: armor tanks
}

getPowerupDamageMultiplier() {
    return this.getPowerupActive('damage') ? 1.5 : 1;
}

getPowerupReloadMultiplier() {
    return this.getPowerupActive('reload') ? (1 / 1.5) : 1;
}

getPowerupMoveMultiplier() {
    return (this.getPowerupActive('movementSpeed') ? 1.5 : 1) * (this.worldSpeedUntil > Date.now() ? 1.25 : 1) * (this.worldFx && this.worldFx.speed && !this.vehicle ? 1 + this.worldFx.speed : 1);
}

getPowerupBulletSpeedMultiplier() {
    return this.getPowerupActive('bulletSpeed') ? 1.5 : 1;
}
    // Returns the score actually added. raw = true skips the World Mode score perk (admin grants).
    addXP(amt, raw) {
        if(['square','triangle','pentagon','hexagon'].includes(this.type)) return 0;
        if (!raw && this.worldFx && this.worldFx.score) amt = Math.round(amt * (1 + this.worldFx.score));
        this.score += amt; 
        if(this.level >= MAX_LEVEL) return amt;
        const levelBefore = this.level;
        
        while(this.level < MAX_LEVEL && this.score >= LEVEL_REQUIREMENTS[this.level + 1]) {
            this.level++; 
            if (levelGivesStatPoint(this.level) && this.statPoints + statsSpent(this) < MAX_STAT_POINTS) this.statPoints++;
            this.maxHp += 15; 
            this.hp = this.maxHp;
            this.radius = 20 + (this.level * 0.3);
        }
        
        let prevReq = LEVEL_REQUIREMENTS[this.level];
        this.xp = this.level === MAX_LEVEL ? 0 : Math.max(0, this.score - prevReq);   // World Mode: score can be spent, the level stays 
        // (score and survival achievements are checked by achLiveTick, for every mode)
        return amt;
    }

    // Target selection for a player's drones while in autopilot. Mirrors the bot
    // AI's targeting (enemy drones > enemy tanks > shapes), minus powerups.
    findDroneAutopilotTarget() {
        const nearby = this.room.grid.getNearby(this.x, this.y, 1000, 5);
        let droneTarget = null, minDroneDistSq = Infinity;
        let enemyTarget = null, minEnemyDistSq = Infinity;
        let shapeTarget = null, minShapeDistSq = Infinity;
        const tdm = this.room.mode.includes("TDM");

        nearby.drones.forEach(d => {
            if (d.owner === this || d.markedForDeletion) return;
            if (isInProtectedBase(this.room, d, this.team)) return;
            if (tdm && d.team === this.team && d.team !== 0) return;
            const distSq = (this.x - d.x)**2 + (this.y - d.y)**2;
            if (distSq < 90000 && distSq < minDroneDistSq) { minDroneDistSq = distSq; droneTarget = d; }
        });

        nearby.entities.forEach(e => {
            if (e === this || e.markedForDeletion) return;
            const isTank = ['tank', 'ai'].includes(e.type);
            const isShape = ['square','triangle','pentagon','hexagon'].includes(e.type);
            const isSameTeam = tdm && e.team === this.team && e.team !== 0;
            const distSq = (this.x - e.x)**2 + (this.y - e.y)**2;

            if (isTank) {
                if (isSameTeam) return;
                if (isShielded(e)) return;                       // just spawned: left alone
                if (isInProtectedBase(this.room, e, this.team)) return;
                if (e.tankType === 'Manager' && e.opacity < 0.15) return;
                let detectionDist = 300 + (Math.min(e.score, 17000) / 17000) * 700;
                if ((this.tankType === 'Overlord' || this.tankType === 'Overseer')) detectionDist *= 1.2;
                if (distSq < detectionDist * detectionDist && distSq < minEnemyDistSq) {
                    minEnemyDistSq = distSq; enemyTarget = e;
                }
            } else if (isShape) {
                if ((this.tankType === 'Overlord' || this.tankType === 'Overseer')) return; // bot Overlords ignore shapes
                if (isInEnemyBase(this.room, e, this.team)) return;
                if (distSq < minShapeDistSq) { minShapeDistSq = distSq; shapeTarget = e; }
            }
        });

        let target = droneTarget || enemyTarget || shapeTarget;
        if (droneTarget && enemyTarget && minEnemyDistSq < 200 * 200) target = enemyTarget;
        return target;
    }

    rerollWanderAnchor() {
        const room = this.room, S = room.size || WORLD_SIZE;
        if (room.maze) { const p = room.maze.randomOpenPoint(40); this.wanderAnchorX = p.x; this.wanderAnchorY = p.y; }
        else { this.wanderAnchorX = Math.random() * S; this.wanderAnchorY = Math.random() * S; }
        this.wanderAnchorTimer = 600 + Math.floor(Math.random() * 900);
    }

    // Maze bots: while the straight line to where the bot wants to go (its target, or its patrol point) is clear, the
    // normal AI steering is kept. When a wall is in the way, this tick's steering is replaced by a step along the shortest
    // route through the maze (breadth-first search over the maze squares, smoothed by heading for the furthest square of
    // the route that is in clear sight), and the bot holds fire instead of shooting into the wall.
    mazeSteer(preVx, preVy, gx, gy, moveSpeed, isShooting) {
        const mz = this.room.maze, r = this.radius * 0.9;
        // stuck check (once a second): barely moved while trying to get somewhere → forget the route and pick a new goal
        if (++this.navStuck >= 60) {
            const moved = Math.hypot(this.x - this.navLX, this.y - this.navLY);
            this.navLX = this.x; this.navLY = this.y; this.navStuck = 0;
            if (moved < 40) { this.navPath = null; this.aiFarShape = null; this.rerollWanderAnchor(); }
        }
        if (mz.los(this.x, this.y, gx, gy, r)) { this.navPath = null; return isShooting; }
        const goalCell = mz.nearestOpen(mz.cellAt(gx, gy));
        if (!this.navPath || this.navGoalCell !== goalCell || --this.navRepath <= 0) {
            this.navPath = mz.path(this.x, this.y, gx, gy); this.navGoalCell = goalCell; this.navRepath = 30;
        }
        const path = this.navPath;
        if (path) { const at = path.indexOf(mz.cellAt(this.x, this.y)); if (at >= 0) path.splice(0, at + 1); }
        if (!path || !path.length) { this.navPath = null; return isShooting; }
        let wp = mz.cellCenter(path[0]);
        for (let k = Math.min(path.length - 1, 5); k > 0; k--) { const c = mz.cellCenter(path[k]); if (mz.los(this.x, this.y, c.x, c.y, r)) { wp = c; break; } }
        const a = Math.atan2(wp.y - this.y, wp.x - this.x);
        this.vx = preVx + Math.cos(a) * moveSpeed + this.evadeVx * 0.5;
        this.vy = preVy + Math.sin(a) * moveSpeed + this.evadeVy * 0.5;
        this.angle = a;
        return false;
    }

    update() {
        this.vx *= 0.85; this.vy *= 0.85;
        this.x += this.vx; this.y += this.vy;
        if (this.room.worldKind === 'exterior') {          // the ground stays in the land zone, which never reaches the date line; flights fly the sphere
            if (!this.flight) { this.x = clamp(this.x, W_LAND.x0 - 12000, W_LAND.x1 + 12000); this.y = clamp(this.y, W_LAND.y0 - 12000, W_LAND.y1 + 12000); }
        }
        else {
            const arenaExtent = this.room.mode === 'WORLD' ? (this.room.worldExtent || WORLD_SIZE) : (this.room.size || WORLD_SIZE);
            this.x = Math.max(0, Math.min(arenaExtent, this.x));
            this.y = Math.max(0, Math.min(arenaExtent, this.y));
        }
        // World mode: solid buildings/trees/benches/walls/cars for tanks on foot, car physics when driving,
        // and flights, where the plane carries the tank through the open world (and across the date line).
        if (this.room.worldKind && this.isPlayer) {
            if (this.flight) worldStepFlight(this);
            else if (this.taxiRide) worldStepTaxiRide(this);
            else {
                if (this.vehicle) worldStepVehicle(this); else worldCollideEntity(this);
                if (this.room.worldKind !== 'interior') { this.x = Math.max(W_LAND.x0, Math.min(W_LAND.x1, this.x)); this.y = Math.max(W_LAND.y0, Math.min(W_LAND.y1, this.y)); }
            }
        }
        const now = Date.now();

if (this.maxHealthPowerupActive &&
    this.powerups.maxHealth <= now) {

    this.maxHealthPowerupActive = false;

    if (this.baseMaxHpBeforePowerup !== null) {
        this.maxHp = this.baseMaxHpBeforePowerup;
        this.baseMaxHpBeforePowerup = null;
    }

    this.hp = Math.min(this.hp, this.getEffectiveMaxHp());
}
        if (this.tankType === 'Necromancer') {
            let nearby = this.room.grid.getNearby(this.x, this.y, this.radius + 60, 1);
            nearby.entities.forEach(e => {
                let droneCount = 22+(this.stats[6]*2)
                if (e.type === 'square' && !e.markedForDeletion && this.activeDrones < droneCount) {
                    let dx = e.x - this.x, dy = e.y - this.y;
                    let radSum = this.radius + e.radius + 50;
                    if (dx*dx + dy*dy < radSum*radSum) {
                        e.markedForDeletion = true;
                        this.room.drones.push(new Drone(this.room, e.x, e.y, this));
                        if (typeof this.addXP === 'function' && !e.noReward) this.addXP(e.xpVal || 60);
                    }
                }
            });
        }
        const specs = TANK_SPECS[this.tankType];
        if (!this.barrelTimers || this.barrelTimers.length !== (specs?.barrels?.length || 0)) {
            this.barrelTimers = new Array(specs?.barrels?.length || 0).fill(0);
        }
        for(let i=0; i<this.barrelTimers.length; i++) {
            if(this.barrelTimers[i] > 0) this.barrelTimers[i]--;
        }
        let effectiveMaxHp = this.getEffectiveMaxHp();

if (this.hp < effectiveMaxHp) {
    let timeSinceDamage = Date.now() - this.lastDamageTime;

    const regenMul = this.worldFx && this.worldFx.regen ? 1 + this.worldFx.regen : 1;   // World Mode garage: Medic
    if (timeSinceDamage >= 30000) {
        this.hp += effectiveMaxHp * 0.05 * regenMul;
    } else {
        // Existing tank regen.
        this.hp += 0.1 * (1 + this.stats[0] * 1) * regenMul;
    }

    // +10% max HP/sec from the powerup.
    // This stacks on top of the tank's existing regen.
    if (this.getPowerupActive('healthRegen')) {
        this.hp += effectiveMaxHp * 0.10 / TICK_RATE;
    }

    if (this.hp > effectiveMaxHp) {
        this.hp = effectiveMaxHp;
    }
}
        let moveSpeed =
    (0.5 * 0.998 + (this.stats[7] * (0.04 * 0.995))) *
    this.getPowerupMoveMultiplier();
        let isShooting = false;
        const effectiveMaxHpForFlee = this.maxHp + (this.stats[1] * 20);
        if(this.isPlayer) {
            let inputX = 0; let inputY = 0;
            if(this.inputs.left) inputX -= 1;
            if(this.inputs.right) inputX += 1;
            if(this.inputs.up) inputY -= 1;
            if(this.inputs.down) inputY += 1;
            if ((inputX !== 0 || inputY !== 0) && !this.vehicle && !this.flight && !this.taxiRide) {
                let length = Math.sqrt(inputX * inputX + inputY * inputY);
                this.vx += (inputX / length) * moveSpeed;
                this.vy += (inputY / length) * moveSpeed;
            }
            this.angle = this.inputs.angle;
            if(this.inputs.shooting) isShooting = true;

            // Sandbox: holding K levels you up quickly (one level every SANDBOX_LEVEL_TICKS ticks).
            if (this.room.isSandbox && this.inputs.levelUp && this.level < MAX_LEVEL) {
                if (++this.levelUpTicks >= SANDBOX_LEVEL_TICKS) { this.levelUpTicks = 0; this.addXP(Math.max(1, LEVEL_REQUIREMENTS[this.level + 1] - this.score)); }
            } else this.levelUpTicks = SANDBOX_LEVEL_TICKS - 1;   // first level arrives on the next tick K is held

            // Drone-class autopilot: while the player is NOT firing (and not repelling),
            // keep spawning drones and let the drones run the same AI as bot Overlords.
            // As soon as the player fires or repels again, manual control resumes.
            if (specs && specs.isDroneSpawner) {
                const manual = !!(this.inputs.shooting || this.inputs.repel);
                this.droneAutopilot = !manual;
                if (this.droneAutopilot) {
                    isShooting = true; // keep spawning drones
                    this.isFleeing = false;
                    this.thinkTimer++;
                    if (this.thinkTimer >= 9) {
                        this.thinkTimer = 0;
                        this.aiTarget = this.findDroneAutopilotTarget();
                    }
                    if (this.aiTarget && this.aiTarget.markedForDeletion) this.aiTarget = null;
                } else {
                    this.aiTarget = null;
                }
            } else {
                this.droneAutopilot = false;
            }

        } else if (this.type === 'ai' && this.frozenUntil > Date.now()) {
            // spawn shield: stands still and holds fire (collisions and bullets can still knock it about)
        } else if(this.type === 'ai') {
            const mz = this.room.maze;
            const preVx = this.vx, preVy = this.vy;          // velocity before this tick's steering (maze pathing can replace the steering)
            let navX = null, navY = null;                    // where the bot is trying to get to this tick
            // Each bot has its own personality: skill (aim speed and steadiness, how well it leads and dodges, how fast
            // it reacts) and aggression (how close it fights, how long it stays in a losing fight).
            if (this.skill == null) {
                this.skill = 0.5 + Math.random() * 0.5;
                this.aggro = 0.7 + Math.random() * 0.6;
                this.strafeDir = Math.random() < 0.5 ? 1 : -1; this.strafeT = 0;
                this.wobblePhase = Math.random() * Math.PI * 2;
            }
            this.thinkTimer++;
            if (this.thinkTimer >= 9) {
                this.thinkTimer = 0;
                this.evadeVx = 0; this.evadeVy = 0; 
                
                let nearby = this.room.grid.getNearby(this.x, this.y, 600);

                // Dodging: only bullets that will really pass close in the next ~0.7 s, by stepping off their line on the
                // side the bot is already on. Less skilled bots notice fewer of them.
                let dodgeX = 0, dodgeY = 0, dodgeW = 0;
                nearby.bullets.forEach(b => {
                    if (b.owner === this || b.life <= 0) return;
                    let isSameTeam = this.room.mode.includes("TDM") && b.team === this.team && b.team !== 0;
                    if (isSameTeam) return;
                    const rx = this.x - b.x, ry = this.y - b.y, vv = b.vx * b.vx + b.vy * b.vy;
                    if (!vv || rx * rx + ry * ry > 250000) return;
                    const t = (rx * b.vx + ry * b.vy) / vv;                    // ticks until the closest approach
                    if (t < 0 || t > 42) return;
                    const cx = b.x + b.vx * t - this.x, cy = b.y + b.vy * t - this.y, miss = Math.sqrt(cx * cx + cy * cy);
                    const danger = this.radius + (b.r || 8) + 18;
                    if (miss > danger || Math.random() > 0.45 + this.skill * 0.55) return;
                    const sp = Math.sqrt(vv), side = (b.vx * ry - b.vy * rx) >= 0 ? 1 : -1;   // which side of the line we're on
                    const w = (1 - miss / danger) + 0.3;
                    dodgeX += (-b.vy / sp) * side * w; dodgeY += (b.vx / sp) * side * w; dodgeW += w;
                });
                if (dodgeW > 0) {
                    const m = Math.hypot(dodgeX, dodgeY) || 1;
                    this.evadeVx = dodgeX / m * moveSpeed; this.evadeVy = dodgeY / m * moveSpeed;
                }

                let enemyTarget = null; let minEnemyDistSq = Infinity, minEnemyW = Infinity;
                let shapeTarget = null; let minShapeDistSq = Infinity;
                let droneTarget = null; let minDroneDistSq = Infinity;
                let powerupTarget = null; let minPowerupDistSq = Infinity;

                nearby.drones.forEach(d => {
                    if (d.owner === this || d.markedForDeletion) return;
                    if (isInProtectedBase(this.room, d, this.team)) return;
                    let isSameTeam = this.room.mode.includes("TDM") && d.team === this.team && d.team !== 0;
                    if (isSameTeam) return;
                    let distSq = (this.x - d.x)**2 + (this.y - d.y)**2;
                    if (distSq < 90000 && distSq < minDroneDistSq && (!mz || mz.los(this.x, this.y, d.x, d.y, 4))) { minDroneDistSq = distSq; droneTarget = d; } 
                });
                let farShape = null, minFarShapeDistSq = Infinity;   // maze: nearest shape behind a wall, to walk to when nothing is in sight

                nearby.entities.forEach(e => {
                    if(e === this || e.markedForDeletion) return;
                    let isTank = ['tank', 'ai'].includes(e.type);
                    let isSameTeam = this.room.mode.includes("TDM") && e.team === this.team && e.team !== 0;
                    let isShape = ['square','triangle','pentagon','hexagon'].includes(e.type);
                    let isPowerup = e.type === 'powerup';
                    if (isSameTeam && !isShape && !isPowerup) return;

                    let distSq = (this.x - e.x)**2 + (this.y - e.y)**2;

                    if (!isShape && !isPowerup && !isSameTeam && isTank) {
                        if (isShielded(e)) return;               // just spawned: left alone
                        if (isInProtectedBase(this.room, e, this.team)) return;
                        // Invisible Manager tanks are undetectable by AI
                        if (e.tankType === 'Manager' && e.opacity < 0.15) return;
                        let detectionDist = 300 + (Math.min(e.score, 17000) / 17000) * 700;
                        if ((this.tankType === 'Overlord' || this.tankType === 'Overseer')) detectionDist *= 1.2;
                        let detectionSq = detectionDist * detectionDist;
                        
                        // like a player, goes for a hurt tank before a healthy one a little closer
                        const hpFrac = e.maxHp ? Math.max(0, Math.min(1, e.hp / e.maxHp)) : 1, w = distSq * (0.55 + 0.45 * hpFrac);
                        if(distSq < detectionSq && w < minEnemyW && (!mz || mz.los(this.x, this.y, e.x, e.y, 4))) { 
                            minEnemyW = w; minEnemyDistSq = distSq; 
                            enemyTarget = e; 
                        }
                    } else if (isPowerup) {
                        // Skip powerups inside enemy bases for the same reason shapes are skipped.
                        if (isInEnemyBase(this.room, e, this.team)) return;
                        if(distSq < minPowerupDistSq && (!mz || mz.los(this.x, this.y, e.x, e.y, 4))) {
                            minPowerupDistSq = distSq;
                            powerupTarget = e;
                        }
                    } else if (isShape) {
                        if ((this.tankType === 'Overlord' || this.tankType === 'Overseer')) return;
                        // Skip shapes inside enemy bases — the AI can't enter those zones
                        // and will get stuck. Own base is allowed since bots can walk there.
                        if (isInEnemyBase(this.room, e, this.team)) return;
                        if(distSq < minShapeDistSq) {
                            if (!mz || mz.los(this.x, this.y, e.x, e.y, 4)) { minShapeDistSq = distSq; shapeTarget = e; }
                            else if (distSq < minFarShapeDistSq) { minFarShapeDistSq = distSq; farShape = e; }
                        }
                    }
                });

                // Powerups are valuable but shouldn't distract a bot from a close,
                // actively dangerous enemy — same threat override used for drones below.
                this.aiTarget = droneTarget || enemyTarget || powerupTarget || shapeTarget;
                this.aiFarShape = (!this.aiTarget && farShape) ? farShape : null;
                if (powerupTarget && enemyTarget) {
                    const closeThreatDistSq = 200 * 200;
                    if (minEnemyDistSq < closeThreatDistSq) {
                        this.aiTarget = enemyTarget;
                    }
                }
                // If a drone is the primary target but an enemy tank is dangerously close
                // and actively shooting at us, switch to the enemy instead.
                if (droneTarget && enemyTarget) {
                    const closeThreatDistSq = 200 * 200;
                    if (minEnemyDistSq < closeThreatDistSq) {
                        this.aiTarget = enemyTarget;
                    }
                }
                this.targetId = this.aiTarget ? (this.aiTarget.id || null) : null;
                // a new enemy takes a moment to react to (0.15–0.5 s) before the first shot
                if (this.aiTarget !== this.prevAiTarget) {
                    const t = this.aiTarget;
                    if (t && (t.type === 'tank' || t.type === 'ai' || t.owner !== undefined)) this.reactUntil = Date.now() + 150 + (1 - this.skill) * 350;
                    this.prevAiTarget = t;
                }
                // Backs off when badly hurt – sooner when outmatched by a much bigger tank, later when aggressive.
                const hpFrac = this.hp / effectiveMaxHpForFlee;
                const outmatched = enemyTarget && enemyTarget.score > Math.max(2000, this.score * 2.5);
                this.isFleeing = hpFrac < 0.32 - this.aggro * 0.1 || (outmatched && hpFrac < 0.55);

                // Separation: push away from other nearby tanks/bots so idle AI
                // doesn't stack on top of each other while wandering/gathering.
                let sepX = 0, sepY = 0, sepCount = 0;
                const SEP_RADIUS = 220;
                const SEP_RADIUS_SQ = SEP_RADIUS * SEP_RADIUS;
                nearby.entities.forEach(e => {
                    if (e === this || e.markedForDeletion) return;
                    if (!['ai', 'tank'].includes(e.type)) return;
                    let dx = this.x - e.x, dy = this.y - e.y;
                    let distSq = dx * dx + dy * dy;
                    if (distSq < SEP_RADIUS_SQ && distSq > 0) {
                        let dist = Math.sqrt(distSq);
                        sepX += (dx / dist) * (1 - dist / SEP_RADIUS);
                        sepY += (dy / dist) * (1 - dist / SEP_RADIUS);
                        sepCount++;
                    }
                });
                this.flockSeparationX = sepCount > 0 ? sepX / sepCount : 0;
                this.flockSeparationY = sepCount > 0 ? sepY / sepCount : 0;
            }
            // Labelled block so the maze steering below still runs on the paths that used to `return` early.
            // Outside the maze those paths still return exactly as before.
            aiMove: {
            this.vx += this.evadeVx;
            this.vy += this.evadeVy;
            let target = this.aiTarget;
            if (target && target.markedForDeletion) {
                target = null;
                this.aiTarget = null;
            }
            const isDestroyer = this.tankType === 'Destroyer';
            if(target) {
                navX = target.x; navY = target.y;
                let isDrone = target.owner !== undefined;
                let predX = target.x;
                let predY = target.y;
                if (!isDrone) {
                    let dx = target.x - this.x;
                    let dy = target.y - this.y;
                    let dTargetSq = dx*dx + dy*dy;
                    let dTarget = Math.sqrt(dTargetSq);
                    let bSpd = ((6 * 0.998) + (this.stats[3] * (0.4 * 0.995))) * (TANK_SPECS[this.tankType].barrels[0]?.spd || 1);
                    // leads moving targets (two passes), but only as well as its skill allows
                    const lead = 0.55 + this.skill * 0.45;
                    let timeToHit = dTarget / (bSpd || 1);
                    predX = target.x + (target.vx || 0) * timeToHit * lead;
                    predY = target.y + (target.vy || 0) * timeToHit * lead;
                    timeToHit = Math.hypot(predX - this.x, predY - this.y) / (bSpd || 1);
                    predX = target.x + (target.vx || 0) * timeToHit * lead;
                    predY = target.y + (target.vy || 0) * timeToHit * lead;
                }              
                if (isDestroyer) {

    let dx = target.x - this.x;
    let dy = target.y - this.y;
    let dist = Math.sqrt(dx * dx + dy * dy);

    this.angle = Math.atan2(predY - this.y, predX - this.x);

    // Low HP = disengage
    if (this.hp < effectiveMaxHpForFlee * 0.45) {

        this.vx -= Math.cos(this.angle) * moveSpeed * 1.8;
        this.vy -= Math.sin(this.angle) * moveSpeed * 1.8;

        // occasional defensive shots
        if (dist < 300) {
            isShooting = true;
        }

        break aiMove;
    }

    // Ambush spacing
    const preferredDist = 320;

    if (dist > preferredDist + 40) {
        this.vx += Math.cos(this.angle) * moveSpeed * 0.9;
        this.vy += Math.sin(this.angle) * moveSpeed * 0.9;
    }

    if (dist < preferredDist - 40) {
        this.vx -= Math.cos(this.angle) * moveSpeed * 1.3;
        this.vy -= Math.sin(this.angle) * moveSpeed * 1.3;
    }

    // Only fire when aim is lined up
    let aimError = Math.abs(
        Math.atan2(
            Math.sin(this.angle - Math.atan2(dy, dx)),
            Math.cos(this.angle - Math.atan2(dy, dx))
        )
    );

    // Check both conditions to fire, otherwise stop firing
isShooting = (aimError < 0.25 && dist < 1050);

    break aiMove;
}
                const isTankTarget = target.type === 'tank' || target.type === 'ai';
                if (this.isFleeing && !SHAPE_TYPES.has(target.type)) {
                    this.angle = Math.atan2(predY - this.y, predX - this.x);
                    isShooting = true;
                    // backs away in a zigzag rather than a straight line, firing behind it
                    if (--this.strafeT <= 0) { this.strafeDir = -this.strafeDir; this.strafeT = 25 + Math.random() * 35; }
                    const za = this.angle + Math.PI + this.strafeDir * 0.6;
                    this.vx += Math.cos(za) * moveSpeed;
                    this.vy += Math.sin(za) * moveSpeed;
                } else {
                    this.angle = Math.atan2(predY - this.y, predX - this.x);
                    isShooting = true;

                    if (isDrone && target.owner) {
                        let evadeAngle = Math.atan2(target.owner.y - this.y, target.owner.x - this.x);
                        this.vx -= Math.cos(evadeAngle) * moveSpeed;
                        this.vy -= Math.sin(evadeAngle) * moveSpeed;
                    } else {
                        const build = BOT_BUILD_OF[this.tankType] || 'bullet';
                        let keepDist = (this.tankType === 'Overlord' || this.tankType === 'Overseer') ? 450 : (this.tankType === 'Sniper' ? 300 : (target.isShape ? 50 : 150));
                        if (isTankTarget) {
                            // fights at a range that suits the tank: rammers close in, snipers and drone tanks hang back,
                            // the rest trade shots at mid range – nearer the more aggressive the bot is
                            keepDist = build === 'rammer' ? 0 : build === 'sniper' ? 520 : build === 'drone' ? 470 : 330;
                            if (build !== 'rammer') keepDist *= 1.25 - this.aggro * 0.35;
                            // and strafes from side to side like a player, changing direction now and then
                            if (build !== 'rammer') {
                                if (--this.strafeT <= 0) { this.strafeDir = -this.strafeDir; this.strafeT = 35 + Math.random() * 85; }
                                const sa = this.angle + this.strafeDir * Math.PI / 2;
                                this.vx += Math.cos(sa) * moveSpeed * 0.8;
                                this.vy += Math.sin(sa) * moveSpeed * 0.8;
                            }
                        }
                        let dx = target.x - this.x;
                        let dy = target.y - this.y;
                        let distSq = dx*dx + dy*dy;
                        let keepDistSq = keepDist * keepDist;
                        if(distSq > keepDistSq) {
                            this.vx += Math.cos(this.angle) * moveSpeed;
                            this.vy += Math.sin(this.angle) * moveSpeed;
                        } else if (distSq < (keepDist - 50) * (keepDist - 50)) {
                            this.vx -= Math.cos(this.angle) * moveSpeed;
                            this.vy -= Math.sin(this.angle) * moveSpeed;
                        }
                    }
                }
            } else {
                const safeZone = getSafeZone(this.room, this.team);

let distFromSafeSq =
    (this.x - safeZone.x) ** 2 +
    (this.y - safeZone.y) ** 2;

const tooDeep = distFromSafeSq > 1800 * 1800;

if (tooDeep) {
    let retreatAngle = Math.atan2(
        safeZone.y - this.y,
        safeZone.x - this.x
    );

    this.angle = retreatAngle;

    this.vx += Math.cos(retreatAngle) * moveSpeed * 1.4;
    this.vy += Math.sin(retreatAngle) * moveSpeed * 1.4;

    navX = safeZone.x; navY = safeZone.y;
    break aiMove;
}
                // For TDM modes, bots should flee/wander toward their own base corner,
                // not the world center which may sit inside enemy territory.
                //
                // For FFA (and any other non-TDM mode), bots used to always default to
                // the exact world-center coordinate here. Since every idle bot shared
                // that same destination, they'd all steer toward it and gather in one
                // clump in the middle of the map. Each bot now patrols around its own
                // wanderAnchor point instead, which is re-rolled to a new random spot
                // every ~10-25s so bots keep circulating the whole map rather than
                // funneling into the center.
                let wanderX = this.wanderAnchorX;
                let wanderY = this.wanderAnchorY;
                if (this.room.mode === "2TDM" && this.team !== 0) {
                    // Wander point placed at 62% across the map toward the enemy side
                    wanderX = this.team === 1 ? WORLD_SIZE * 0.62 : WORLD_SIZE * 0.38;
                    wanderY = WORLD_SIZE / 2;
                } else if (this.room.mode === "4TDM" && this.team !== 0) {
                    // Push wander well past the halfway mark into the opposing quadrant
                    wanderX = (this.team === 1 || this.team === 4) ? WORLD_SIZE * 0.65 : WORLD_SIZE * 0.35;
                    wanderY = (this.team === 1 || this.team === 3) ? WORLD_SIZE * 0.65 : WORLD_SIZE * 0.35;
                } else {
                    // FFA / no-team bots: periodically re-roll the anchor so patrol
                    // routes drift across the whole map over time.
                    this.wanderAnchorTimer--;
                    if (this.wanderAnchorTimer <= 0) {
                        this.rerollWanderAnchor();
                        wanderX = this.wanderAnchorX;
                        wanderY = this.wanderAnchorY;
                    }
                    // Maze: nothing in sight, but a shape is somewhere behind a wall — go and get it.
                    if (mz && this.aiFarShape && !this.aiFarShape.markedForDeletion && this.aiFarShape.hp > 0) { wanderX = this.aiFarShape.x; wanderY = this.aiFarShape.y; }
                }
                navX = wanderX; navY = wanderY;

                if (this.isFleeing) {
                    // When low HP and no target in sight, flee back toward own base to recover
                    let fleeAngle = Math.atan2(wanderY - this.y, wanderX - this.x);
                    let angleDiff = fleeAngle - this.angle;
                    while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
                    while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
                    this.angle += angleDiff * 0.08;
                    this.vx += Math.cos(this.angle) * moveSpeed;
                    this.vy += Math.sin(this.angle) * moveSpeed;
                } else {
                    let centerX = wanderX;
                    let centerY = wanderY;
                    let distToCenterSq = (this.x - centerX)**2 + (this.y - centerY)**2;
                    
                    if (distToCenterSq > 2250000) { // ~1500px radius before snapping back
                        let centerAngle = Math.atan2(centerY - this.y, centerX - this.x);
                        let angleDiff = centerAngle - this.angle;
                        while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
                        while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
                        this.angle += angleDiff * 0.05; 
                    } else if(this.thinkTimer === 0 && Math.random() < 0.2) {
                        this.angle += (Math.random() - 0.5);
                    }
                    
                    this.vx += Math.cos(this.angle) * moveSpeed;
                    this.vy += Math.sin(this.angle) * moveSpeed;

                    // Nudge away from other bots clumped nearby while wandering.
                    this.vx += this.flockSeparationX * moveSpeed * 0.8;
                    this.vy += this.flockSeparationY * moveSpeed * 0.8;

                    if (Math.random() < 0.03) {
                        isShooting = true;
                    }
                }
            }
            } // end aiMove

            // Moves like a player: whatever it wants to do this tick (chase, strafe, dodge, keep its distance) adds up
            // to at most one key-press worth of acceleration, so bots are no faster than people.
            {
                const dvx = this.vx - preVx, dvy = this.vy - preVy, dv = Math.hypot(dvx, dvy);
                if (dv > moveSpeed) { this.vx = preVx + dvx / dv * moveSpeed; this.vy = preVy + dvy / dv * moveSpeed; }
            }
            // Aims like a player: the barrel turns toward where the bot wants to shoot at a limited speed and never
            // holds perfectly still; it holds fire while it reacts to a new enemy or is still swinging onto a tank.
            {
                const tgt = this.aiTarget && !this.aiTarget.markedForDeletion ? this.aiTarget : null;
                if (this.aimAngle == null || !tgt) this.aimAngle = this.angle;
                else {
                    const want = this.angle, diff = Math.atan2(Math.sin(want - this.aimAngle), Math.cos(want - this.aimAngle));
                    const maxTurn = 0.09 + this.skill * 0.13;                     // radians per tick
                    this.aimAngle += Math.max(-maxTurn, Math.min(maxTurn, diff * (0.3 + this.skill * 0.4)));
                    this.wobblePhase += 0.045 + Math.random() * 0.03;
                    const shaky = (1 - this.skill) * 0.1 + 0.015;
                    this.angle = this.aimAngle + (Math.sin(this.wobblePhase) + 0.45 * Math.sin(this.wobblePhase * 2.7)) * shaky;
                    const onTank = tgt.type === 'tank' || tgt.type === 'ai';
                    if (Date.now() < (this.reactUntil || 0) && tgt.type !== 'powerup' && !SHAPE_TYPES.has(tgt.type)) isShooting = false;
                    else if (onTank && Math.abs(diff) > 0.4) isShooting = false;
                }
            }

            if (mz && navX !== null) isShooting = this.mazeSteer(preVx, preVy, navX, navY, moveSpeed, isShooting);
            
        }

        // ── Manager invisibility ──────────────────────────────────────────────
        if (this.tankType === 'Manager') {
            const speedSq = this.vx * this.vx + this.vy * this.vy;
            const STILL_THRESHOLD = 0.04; // speed² below which we count as still
            const FADE_TICKS = 180;       // ~3 s at 60 fps to reach full invisibility
            const APPEAR_TICKS = 20;      // ~0.33 s to snap back when moving
            if (speedSq < STILL_THRESHOLD) {
                this.stillTicks = Math.min(this.stillTicks + 1, FADE_TICKS);
                this.opacity = Math.max(0, 1 - (this.stillTicks / FADE_TICKS));
            } else {
                this.stillTicks = 0;
                this.opacity = Math.min(1, this.opacity + (1 / APPEAR_TICKS));
            }
        } else {
            this.opacity = 1;
            this.stillTicks = 0;
        }

        const baseReload = reloadTicks(this.stats[6]) * this.getPowerupReloadMultiplier() * RELOAD_SCALE;

        if (this.vehicle || this.flight || this.taxiRide || (this.room && this.room.noCombat)) isShooting = false;   // no shooting from a car, a plane or indoors
        if (isShooting && !this.wasShooting) {
            specs.barrels.forEach((b, i) => {
                if (this.barrelTimers[i] <= 0) {
                    this.barrelTimers[i] = (baseReload * (b.rel || 1)) * (b.delay || 0);
                }
            });
        }
        
        if (isShooting) shoot(this);
        else if (specs.maxDrones && !specs.isDroneSpawner && !(this.frozenUntil > Date.now()) && !this.vehicle && !this.flight && !this.taxiRide && !(this.room && this.room.noCombat)) shoot(this, true);   // Hybrid drones
        this.wasShooting = isShooting;
        
        if (this.type === 'ai') {                     // tank upgrades every 0.7–1.5 s, stat points twice as often (also while frozen)
            const now = Date.now();
            if (!this.nextUpgradeAt) this.nextUpgradeAt = now + botUpgradeGap();
            else if (now >= this.nextUpgradeAt) { botUpgradeStep(this); this.nextUpgradeAt = now + botUpgradeGap(); }
            if (!this.nextStatAt) this.nextStatAt = now + botStatGap();
            else if (now >= this.nextStatAt) { botStatStep(this); this.nextStatAt = now + botStatGap(); }
        }
    }
}
// Grants the effect of a picked-up powerup to `entity`.
// Handles the generic timed-multiplier powerups plus the special-cased
// maxHealth powerup (which needs to bump maxHp for its duration and
// cleanly revert it afterwards - see Entity#update()).
function applyPowerupEffect(entity, powerupType) {
    if (!entity || !entity.powerups) return;

    const expiry = Date.now() + POWERUP_DURATION;

    if (powerupType === 'maxHealth') {
        if (!entity.maxHealthPowerupActive) {
            entity.baseMaxHpBeforePowerup = entity.maxHp;
        }
        entity.maxHealthPowerupActive = true;
        entity.maxHp = Math.round(entity.baseMaxHpBeforePowerup * MAX_HEALTH_POWERUP_MULTIPLIER);
    }

    entity.powerups[powerupType] = expiry;

    // Every pickup also heals for a fixed amount, capped at the entity's
    // current effective max HP.
    const effectiveMaxHp = typeof entity.getEffectiveMaxHp === 'function'
        ? entity.getEffectiveMaxHp()
        : entity.maxHp;
    entity.hp = Math.min(entity.hp + POWERUP_HEAL_AMOUNT, effectiveMaxHp);
}

const NO_POWERUPS = Object.freeze({});
function getActivePowerups(entity, now = Date.now()) {
    if (!entity.powerups) return NO_POWERUPS;
    // no Object.entries() pair arrays, and one shared empty object for the usual case of no active powerup
    let result = null;
    for (const type in entity.powerups) {
        const expiry = entity.powerups[type];
        if (expiry > now) (result || (result = {}))[type] = expiry - now;
    }
    return result || NO_POWERUPS;
}
const DRONE_SWARM = new Set(['Overlord', 'Overseer', 'Necromancer']);   // drone tanks whose idle drones orbit the owner
class Drone {
    constructor(room, x, y, owner) {
        this.room = room;
        this.id = room.nextDroneId++;
        this.x = x; this.y = y; this.owner = owner;
        this.vx = 0; this.vy = 0;
        this.team = owner.team; this.angle = 0;
        this.markedForDeletion = false;
        
        if (owner.tankType === 'Necromancer') {
            this.hp = (15 + (owner.stats[4] * 5)) * 2;
            this.dmg = 15 + (owner.stats[5] * 4);      // was 12 + 3 per point: about 30% more
            this.radius = 15;                          // was 12: 25% bigger squares
            this.isNecroSquare = true;
        } else {
            this.radius = 14.4;                   // drawn as an equilateral triangle (20% smaller than 18)
            this.hp = (20 + (owner.stats[4] * 5)) * 2.5;
            this.dmg = 15 + (owner.stats[5] * 5);
        }
        
        owner.activeDrones++;
    }

    update() {
        if (!this.owner || this.owner.hp <= 0 || this.owner.markedForDeletion) {
            this.markedForDeletion = true;
            return;
        }

        let speed = (4 + (this.owner.stats[3] * 0.5)) * this.owner.getPowerupBulletSpeedMultiplier();   // bullet-speed powerup
        if (this.owner.tankType === 'Necromancer') speed *= 0.93;

        let tx = this.x, ty = this.y, moving = false;

        if (this.owner.isPlayer && !this.owner.droneAutopilot && !this.auto) {
            tx = this.owner.inputs.mouseX; ty = this.owner.inputs.mouseY;
            moving = true;
            if(this.owner.inputs.repel) {
                let ang = Math.atan2(this.y - ty, this.x - tx);
                tx = this.x + Math.cos(ang) * 500; ty = this.y + Math.sin(ang) * 500;
            }
        } else {
            let target = null;
            
            if (this.owner.aiTarget && !this.owner.aiTarget.markedForDeletion && !isShielded(this.owner.aiTarget)) {   // never a freshly spawned tank
                let distSq = (this.owner.x - this.owner.aiTarget.x)**2 + (this.owner.y - this.owner.aiTarget.y)**2;
                
                if (this.owner.isFleeing) {
                    let ang = Math.atan2(this.y - this.owner.y, this.x - this.owner.x);
                    tx = this.x + Math.cos(ang) * 500; 
                    ty = this.y + Math.sin(ang) * 500; 
                    moving = true;
                } 
                else if (DRONE_SWARM.has(this.owner.tankType) && distSq > 360000 && distSq <= 1000000) {
                    let angToTarget = Math.atan2(this.owner.aiTarget.y - this.y, this.owner.aiTarget.x - this.x);
                    tx = this.x + Math.cos(angToTarget) * 800; 
                    ty = this.y + Math.sin(angToTarget) * 800; 
                    moving = true;
                } else {
                    target = this.owner.aiTarget;
                }
            } else {
                // No owner target — keep drones leashed close to owner
                const isOverlordType = DRONE_SWARM.has(this.owner.tankType);
                const leashRadius = isOverlordType ? 300 : this.auto ? 520 : 1000;
                const droneDx = this.x - this.owner.x;
                const droneDy = this.y - this.owner.y;
                const droneDistSq = droneDx * droneDx + droneDy * droneDy;

                if (isOverlordType) {
                    // Overlord idle: orbit/stay close to owner, don't wander the map
                    if (droneDistSq > leashRadius * leashRadius) {
                        // Pull back to owner
                        tx = this.owner.x;
                        ty = this.owner.y;
                        moving = true;
                    } else {
                        // Stay orbiting near owner
                        tx = this.owner.x + Math.cos(this.owner.angle) * 180;
                        ty = this.owner.y + Math.sin(this.owner.angle) * 180;
                        moving = true;
                    }
                } else {
                    let minDistSq = Infinity;
                    // Non-overlord: only search within leash radius of OWNER, not drone
                    let nearby = this.room.grid.getNearby(this.owner.x, this.owner.y, leashRadius, 1); 
                    nearby.entities.forEach(e => {
                        if(e === this.owner || e.markedForDeletion || isShielded(e)) return;
                        if(this.room.mode.includes("TDM") && e.team === this.owner.team && ['ai','tank'].includes(e.type)) return;
                        
                        let distSq = (this.owner.x - e.x)**2 + (this.owner.y - e.y)**2;
                        if(distSq < leashRadius * leashRadius && distSq < minDistSq) { minDistSq = distSq; target = e; }
                    });

                    if (!target) {
                        tx = this.owner.x + Math.cos(this.owner.angle) * 180;
                        ty = this.owner.y + Math.sin(this.owner.angle) * 180;
                        moving = true;
                    }
                }
            }

            if(target) { 
                tx = target.x; ty = target.y; moving = true; 
            }
        }

        if (moving) {
            let angle = Math.atan2(ty - this.y, tx - this.x);
            this.angle = angle;
            this.vx *= 0.80; 
            this.vy *= 0.80;
            this.vx += Math.cos(angle) * (speed * 0.4);
            this.vy += Math.sin(angle) * (speed * 0.4);
        }

        let curSpeedSq = this.vx*this.vx + this.vy*this.vy;
        if(curSpeedSq > speed*speed) {
            let curSpeed = Math.sqrt(curSpeedSq);
            this.vx = (this.vx / curSpeed) * speed;
            this.vy = (this.vy / curSpeed) * speed;
        }

        this.x += this.vx; this.y += this.vy;

        let nearbyDrones = this.room.grid.getNearby(this.x, this.y, this.radius * 2, 4);
        nearbyDrones.drones.forEach(d => {
            if(d !== this && !d.markedForDeletion) {
                let dx = this.x - d.x, dy = this.y - d.y;
                let radSum = this.radius + d.radius;
                let distSq = dx*dx + dy*dy;
                
                if(distSq < radSum*radSum) {
                    let dist = Math.sqrt(distSq) || 1;
                    let overlap = radSum - dist;
                    let pushAngle = Math.atan2(dy, dx);
                    
                    let pushForce = (this.owner && this.owner.tankType === 'Necromancer') ? overlap * 0.4 : overlap * 0.2; 
                    
                    this.x += Math.cos(pushAngle) * pushForce; 
                    this.y += Math.sin(pushAngle) * pushForce;
                }
            }
        });
    }
}

// ===================== ROOMS =====================

// The arena rooms are created at startup once their saved lobby configs have been read (see serverStart below).
const rooms = {};
const DEFAULT_ROOMS = [["FFA-S1", "FFA"], ["2TDM-S1", "2TDM"], ["4TDM-S1", "4TDM"], ["MAZE-S1", "MAZE"]];
// (per-mode exceptions to the default shape / bot counts: ROOM_DEFAULTS in game/settings.js)

// WORLD is a real arena Room: the same Entity, input, firing, collision,
// projectile, XP and broadcast loops process its players and shape targets.
const WORLD_TILE = 420, WORLD_GRID = 120, WORLD_EXTENT = WORLD_TILE * WORLD_GRID;
const worldRoom = new Room('WORLD', 'WORLD', { shapeCount: 0, botCount: 0, shapeRespawn: false });
worldRoom.worldExtent = WORLD_EXTENT;      // replaced by the real (wrapping) size once the layout constants exist; see W_CIRC / W_EXTY
worldRoom.grid = new HashGrid(500); worldRoom.grid.wrap = 4 * 1011600;   // = W_CIRC (declared further down)
rooms.WORLD = worldRoom;
worldRoom.worldKind = 'exterior';
// Interiors (houses / workplaces) are private Rooms created on demand; they are kept out of `rooms`
// so they never show up in server lists / admin APIs.
const interiorRooms = {};
// Private sandbox rooms, keyed by party code. Like interiors they are kept out of `rooms` (server list, admin, Discord).
const sandboxRooms = {};
function allRooms() { return Object.values(rooms).concat(Object.values(interiorRooms), Object.values(sandboxRooms)); }
function newSandboxCode() { let c; do { c = crypto.randomBytes(4).toString('hex').slice(0, 6).toUpperCase(); } while (sandboxRooms[c]); return c; }
// Join the sandbox with this party code, or open a new one (the joining client becomes its owner).
function sandboxRoomFor(client, code) {
    code = String(code || '').toUpperCase().replace(/[^0-9A-F]/g, '').slice(0, 6);
    let room = code && sandboxRooms[code];
    if (!room) {
        if (Object.keys(sandboxRooms).length >= SANDBOX_MAX_ROOMS) return null;
        code = newSandboxCode();
        room = new Room('SANDBOX-' + code, 'SANDBOX', { ...SANDBOX_DEFAULTS });
        room.sandboxCode = code;
        sandboxRooms[code] = room;
    }
    if (!room.owner || !room.clients.includes(room.owner)) room.owner = client;
    room.emptySince = null;
    return room;
}
// Empty sandboxes are closed after SANDBOX_EMPTY_MS.
setInterval(() => {
    const now = Date.now();
    for (const [code, room] of Object.entries(sandboxRooms)) {
        if (room.clients.length) { room.emptySince = null; continue; }
        if (!room.emptySince) room.emptySince = now;
        else if (now - room.emptySince > SANDBOX_EMPTY_MS) { room.stop(); delete sandboxRooms[code]; }
    }
}, 5000);
function leaveRoom(client) {
    const room = client.room; if (!room) return;
    room.clients = room.clients.filter(c => c !== client);
    if (room.isSandbox && room.owner === client) { room.owner = room.clients[0] || null; room.broadcastArena(); }   // hand the settings to whoever is left
}

// ===================== GAME LOGIC =====================

// droneOnly: only the self-guided drone hatches (Hybrid) – they keep their drones out even while not firing.
function shoot(who, droneOnly) {
    if(who.markedForDeletion) return;
    const specs = TANK_SPECS[who.tankType];
    const room = who.room;

    if (!who.barrelTimers || who.barrelTimers.length !== specs.barrels.length) {
        who.barrelTimers = new Array(specs.barrels.length).fill(0);
    }

    // the reload powerup used to be left out here, so it never changed how fast you fired
    let baseReload = reloadTicks(who.stats[6]) * who.getPowerupReloadMultiplier() * RELOAD_SCALE;
    let baseSpeed =
    ((6 * 0.998) + (who.stats[3] * (0.4 * 0.995))) *
    who.getPowerupBulletSpeedMultiplier();

let baseDmg =
    (8 + (who.stats[5] * 3)) *
    who.getPowerupDamageMultiplier() * (who.worldFx && who.worldFx.damage ? 1 + who.worldFx.damage : 1);
    let basePen = 1 + (who.stats[4]*0.5);
    if (specs.heavyPen) {                 // Destroyer, Hybrid, Annihilator
        basePen *= 10;
    }
    if(specs.isDroneSpawner) {
        specs.barrels.forEach((b, i) => {
            if (who.barrelTimers[i] <= 0 && who.activeDrones < specs.maxDrones) {
                room.drones.push(new Drone(room, who.x, who.y, who));
                who.barrelTimers[i] = Math.max(6, baseReload * (b.rel || 1));
            }
        });
        return;
    }

    specs.barrels.forEach((b, i) => {
        if (b.drone) {                        // a hatch for self-guided drones (Hybrid)
            if (who.barrelTimers[i] <= 0 && who.activeDrones < (specs.maxDrones || 2)) {
                const d = new Drone(room, who.x + Math.cos(who.angle + b.angle) * who.radius, who.y + Math.sin(who.angle + b.angle) * who.radius, who);
                d.auto = true; room.drones.push(d);
                who.barrelTimers[i] = Math.max(6, baseReload * (b.rel || 1));
            }
            return;
        }
        if (droneOnly) return;
        if (who.barrelTimers[i] <= 0) {
            let bSpeed = baseSpeed * (b.spd || 1);
            let bDmg = baseDmg * (b.dmg || 1);
            let spreadAngle = (Math.random() - 0.5) * (b.spread || 0);
            let finalAngle = who.angle + (b.angle || 0) + spreadAngle;
            const ba = who.angle + (b.angle || 0);
            let bx = who.x + Math.cos(ba) * (b.l || 1.8) * who.radius - Math.sin(ba) * (b.y || 0);
            let by = who.y + Math.sin(ba) * (b.l || 1.8) * who.radius + Math.cos(ba) * (b.y || 0);

            let recoilMult = b.recoilMult || 1;
            let recoilForce = (1.5 + bDmg * 0.05) * (b.dmg || 1) * recoilMult;
            
            who.vx -= Math.cos(finalAngle) * recoilForce * 0.25;
            who.vy -= Math.sin(finalAngle) * recoilForce * 0.25;

            let bulletSize = (8 + (who.stats[5]*0.5)) * (b.size || 1) * 1.1;     // bullets are 10% bigger

            const powerupEffects = [];

if (who.getPowerupActive('damage')) {
    powerupEffects.push('damage');
}

if (who.getPowerupActive('bulletSpeed')) {
    powerupEffects.push('bulletSpeed');
}

room.bullets.push({
    id: room.nextBulletId++,
    x: bx,
    y: by,
    vx: Math.cos(finalAngle) * bSpeed,
    vy: Math.sin(finalAngle) * bSpeed,
    r: bulletSize,
    life: 100 * (1 + who.stats[3] * 0.1),
    dmg: bDmg,
    pen: basePen,
    owner: who,
    team: who.team,
    powerupEffects
});

            who.barrelTimers[i] = Math.max(4, baseReload * (b.rel || 1));
        }
    });
}

function updateForceField(player) {
    if (!player.getPowerupActive('forceField')) return;

    const AURA_RADIUS = 100;
    const AURA_DAMAGE = 2;

    const nearby = player.room.grid.getNearby(
        player.x,
        player.y,
        AURA_RADIUS
    );

    // Entities: players, bots, shapes.
    nearby.entities.forEach(target => {
        if (
            target === player ||
            target.markedForDeletion ||
            target.type === 'powerup'
        ) return;

        // Don't damage teammates in TDM.
        if (
            player.room.mode.includes("TDM") &&
            target.team === player.team &&
            target.team !== 0
        ) return;

        const dx = target.x - player.x;
        const dy = target.y - player.y;
        const distSq = dx * dx + dy * dy;
        const radius = AURA_RADIUS + target.radius;

        if (distSq <= radius * radius) {
            const damage =
                AURA_DAMAGE *
                player.getPowerupDamageMultiplier();

            if (isShielded(target)) return;
            target.hp -= damage;
            target.lastDamageTime = Date.now();
            target.lastDamagedBy = player.id;

            if (target.hp <= 0) {
                target.xpAwarded = target.xpAwarded || false;

                if (
                    !target.xpAwarded &&
                    typeof player.addXP === 'function'
                ) {
                    target.xpAwarded = true;
                    player.addXP(
                        Math.min(
                            target.xpVal || 100,
                            24700
                        )
                    );
                }
            }
        }
    });

    // Bullets.
    nearby.bullets.forEach(bullet => {
        if (bullet.life <= 0 || bullet.owner === player) return;

        if (
            player.room.mode.includes("TDM") &&
            bullet.team === player.team &&
            bullet.team !== 0
        ) return;

        const dx = bullet.x - player.x;
        const dy = bullet.y - player.y;

        if (dx * dx + dy * dy <= AURA_RADIUS * AURA_RADIUS) {
            bullet.life = 0;
        }
    });

    // Drones.
    nearby.drones.forEach(drone => {
        if (
            drone.markedForDeletion ||
            drone.owner === player
        ) return;

        if (
            player.room.mode.includes("TDM") &&
            drone.team === player.team &&
            drone.team !== 0
        ) return;

        const dx = drone.x - player.x;
        const dy = drone.y - player.y;

        if (dx * dx + dy * dy <= AURA_RADIUS * AURA_RADIUS) {
            drone.hp -= AURA_DAMAGE;

            if (drone.hp <= 0) {
                drone.markedForDeletion = true;
            }
        }
    });
}
function updateRoom(room) {
    if (room.status === 'stopped') return;
    const BASE_SIZE_4 = 600;
    const BASE_WIDTH_2 = 400; 
    const PROX = 350; 
    const REPEL_FORCE = 2.5; 

    function applyRepel(obj) {
        let team = obj.team || 0;
        let FAN_FORCE = 0.8;
        let MAX_PUSH = 15;

        if (room.mode === "2TDM" && team !== 0) {
            if (team !== 1 && obj.x < BASE_WIDTH_2 + PROX) { 
                obj.vx += FAN_FORCE; if (obj.vx > MAX_PUSH) obj.vx = MAX_PUSH; 
            }
            if (team !== 2 && obj.x > WORLD_SIZE - BASE_WIDTH_2 - PROX) { 
                obj.vx -= FAN_FORCE; if (obj.vx < -MAX_PUSH) obj.vx = -MAX_PUSH; 
            }
        } else if (room.mode === "4TDM" && team !== 0) {
            MAX_PUSH = 10;
            let inTL = (obj.x < BASE_SIZE_4 + PROX && obj.y < BASE_SIZE_4 + PROX);
            let inTR = (obj.x > WORLD_SIZE - BASE_SIZE_4 - PROX && obj.y < BASE_SIZE_4 + PROX);
            let inBL = (obj.x < BASE_SIZE_4 + PROX && obj.y > WORLD_SIZE - BASE_SIZE_4 - PROX);
            let inBR = (obj.x > WORLD_SIZE - BASE_SIZE_4 - PROX && obj.y > WORLD_SIZE - BASE_SIZE_4 - PROX);

            if (team !== 1 && inTL) { 
                obj.vx += FAN_FORCE; obj.vy += FAN_FORCE; 
                if (obj.vx > MAX_PUSH) obj.vx = MAX_PUSH; if (obj.vy > MAX_PUSH) obj.vy = MAX_PUSH; 
            }
            if (team !== 3 && inTR) { 
                obj.vx -= FAN_FORCE; obj.vy += FAN_FORCE; 
                if (obj.vx < -MAX_PUSH) obj.vx = -MAX_PUSH; if (obj.vy > MAX_PUSH) obj.vy = MAX_PUSH; 
            }
            if (team !== 4 && inBL) { 
                obj.vx += FAN_FORCE; obj.vy -= FAN_FORCE; 
                if (obj.vx > MAX_PUSH) obj.vx = MAX_PUSH; if (obj.vy < -MAX_PUSH) obj.vy = -MAX_PUSH; 
            }
            if (team !== 2 && inBR) { 
                obj.vx -= FAN_FORCE; obj.vy -= FAN_FORCE; 
                if (obj.vx < -MAX_PUSH) obj.vx = -MAX_PUSH; if (obj.vy < -MAX_PUSH) obj.vy = -MAX_PUSH; 
            }
        }
    }

    room.entities.forEach(e => { if(!['square','triangle','pentagon','hexagon'].includes(e.type)) applyRepel(e); });
    room.bullets.forEach(applyRepel);
    room.drones.forEach(d => {
        applyRepel(d);
        // Hard boundary: physically prevent drones from staying inside enemy bases
        let team = d.team || 0;
        if (team !== 0) {
            if (room.mode === "2TDM") {
                if (team !== 1 && d.x < BASE_WIDTH_2 + PROX) {
                    d.x = BASE_WIDTH_2 + PROX + 5;
                    if (d.vx < 0) d.vx = Math.abs(d.vx);
                }
                if (team !== 2 && d.x > WORLD_SIZE - BASE_WIDTH_2 - PROX) {
                    d.x = WORLD_SIZE - BASE_WIDTH_2 - PROX - 5;
                    if (d.vx > 0) d.vx = -Math.abs(d.vx);
                }
            } else if (room.mode === "4TDM") {
                if (team !== 1 && d.x < BASE_SIZE_4 + PROX && d.y < BASE_SIZE_4 + PROX) {
                    if (d.x < BASE_SIZE_4 + PROX) { d.x = BASE_SIZE_4 + PROX + 5; if (d.vx < 0) d.vx = Math.abs(d.vx); }
                    if (d.y < BASE_SIZE_4 + PROX) { d.y = BASE_SIZE_4 + PROX + 5; if (d.vy < 0) d.vy = Math.abs(d.vy); }
                }
                if (team !== 3 && d.x > WORLD_SIZE - BASE_SIZE_4 - PROX && d.y < BASE_SIZE_4 + PROX) {
                    if (d.x > WORLD_SIZE - BASE_SIZE_4 - PROX) { d.x = WORLD_SIZE - BASE_SIZE_4 - PROX - 5; if (d.vx > 0) d.vx = -Math.abs(d.vx); }
                    if (d.y < BASE_SIZE_4 + PROX) { d.y = BASE_SIZE_4 + PROX + 5; if (d.vy < 0) d.vy = Math.abs(d.vy); }
                }
                if (team !== 4 && d.x < BASE_SIZE_4 + PROX && d.y > WORLD_SIZE - BASE_SIZE_4 - PROX) {
                    if (d.x < BASE_SIZE_4 + PROX) { d.x = BASE_SIZE_4 + PROX + 5; if (d.vx < 0) d.vx = Math.abs(d.vx); }
                    if (d.y > WORLD_SIZE - BASE_SIZE_4 - PROX) { d.y = WORLD_SIZE - BASE_SIZE_4 - PROX - 5; if (d.vy > 0) d.vy = -Math.abs(d.vy); }
                }
                if (team !== 2 && d.x > WORLD_SIZE - BASE_SIZE_4 - PROX && d.y > WORLD_SIZE - BASE_SIZE_4 - PROX) {
                    if (d.x > WORLD_SIZE - BASE_SIZE_4 - PROX) { d.x = WORLD_SIZE - BASE_SIZE_4 - PROX - 5; if (d.vx > 0) d.vx = -Math.abs(d.vx); }
                    if (d.y > WORLD_SIZE - BASE_SIZE_4 - PROX) { d.y = WORLD_SIZE - BASE_SIZE_4 - PROX - 5; if (d.vy > 0) d.vy = -Math.abs(d.vy); }
                }
            }
        }
    });

    const maze = room.maze;
    room.bullets.forEach(b => {
        b.x += b.vx; b.y += b.vy; b.life--;
        if (maze && b.life > 0 && maze.hitsCircle(b.x, b.y, b.r)) b.life = 0;      // bullets break on maze walls
    });
    room.grid.clear();
    room.entities.forEach(e => { if(!e.markedForDeletion && !e.ghost) room.grid.insert(e, 'entities'); });
    room.bullets.forEach(b => { if(b.life > 0) room.grid.insert(b, 'bullets'); });
    room.drones.forEach(d => { if(!d.markedForDeletion) room.grid.insert(d, 'drones'); });
    room.entities.forEach(e => { if(!e.markedForDeletion) e.update(); });
    // The grid files each object under the cell of its centre only, so a query has to reach as far as the largest
    // object that could be touching. The old fixed ranges (own radius x 2, or +50) missed big neighbours – a small
    // shape never "saw" a big tank or a hexagon next to it, and the two slid through each other.
    let maxER = 0, maxBR = 0, maxDR = 0;
    for (const e of room.entities) if (!e.markedForDeletion && !e.ghost && e.radius > maxER) maxER = e.radius;
    for (const b of room.bullets) if (b.life > 0 && b.r > maxBR) maxBR = b.r;
    for (const d of room.drones) if (!d.markedForDeletion && d.radius > maxDR) maxDR = d.radius;
    room.drones.forEach(d => { if(!d.markedForDeletion) d.update(); });
    if (maze) {
        // tanks, bots and shapes can't enter walls; drones that touch one are destroyed, except Necromancer squares,
        // which are stopped by the wall like a tank
        for (const e of room.entities) if (!e.markedForDeletion) maze.pushOut(e, e.radius);
        for (const d of room.drones) {
            if (d.markedForDeletion) continue;
            if (d.isNecroSquare) maze.pushOut(d, d.radius);
            else if (maze.hitsCircle(d.x, d.y, d.radius)) d.markedForDeletion = true;
        }
    }

    const isTDM = room.mode.includes("TDM");
    room.bullets.forEach(b1 => {
        if (b1.life <= 0) return;
        room.grid.eachIn(b1.x, b1.y, b1.r + maxBR, 'bullets', b2 => {
            if (b1.id >= b2.id || b2.life <= 0 || b1.life <= 0) return;
            let sameOwner = b1.owner === b2.owner;
            let sameTeam = isTDM && b1.team === b2.team && b1.team !== 0;
            if (!sameOwner && !sameTeam) {
                let dx = b1.x - b2.x, dy = b1.y - b2.y, rad = b1.r + b2.r;
                if (dx*dx + dy*dy < rad*rad) {
                    let p1 = b1.pen; let p2 = b2.pen;
                    b1.pen -= p2; b2.pen -= p1;
                    if (b1.pen <= 0) b1.life = 0;
                    if (b2.pen <= 0) b2.life = 0;
                }
            }
        });
    });

    room.drones.forEach(d1 => {
        if (d1.markedForDeletion) return;
        let nearby = room.grid.getNearby(d1.x, d1.y, d1.radius + maxDR, 4);
        nearby.drones.forEach(d2 => {
            if (d1.id >= d2.id || d2.markedForDeletion) return;
            let sameOwner = d1.owner === d2.owner;
            let sameTeam = room.mode.includes("TDM") && d1.team === d2.team && d1.team !== 0;
            if (sameOwner) {                                   // a swarm spreads out a little instead of stacking into one blob
                const dx = d2.x - d1.x, dy = d2.y - d1.y, rad = d1.radius + d2.radius, dd = dx * dx + dy * dy;
                if (dd < rad * rad && dd > 0.0001) { const dist = Math.sqrt(dd), push = (rad - dist) * 0.12 / dist; d1.x -= dx * push; d1.y -= dy * push; d2.x += dx * push; d2.y += dy * push; }
                return;
            }
            if (!sameOwner && !sameTeam) {
                let dx = d1.x - d2.x, dy = d1.y - d2.y, rad = d1.radius + d2.radius;
                if (dx*dx + dy*dy < rad*rad) {
                    let d1Dmg = d1.dmg; let d2Dmg = d2.dmg;
                    d1.hp -= d2Dmg; d2.hp -= d1Dmg;
                    if (d1.hp <= 0) d1.markedForDeletion = true;
                    if (d2.hp <= 0) d2.markedForDeletion = true;
                }
            }
        });
    });

    room.bullets.forEach(b => {
        if (b.life <= 0) return;
        room.grid.eachIn(b.x, b.y, b.r + maxDR, 'drones', d => {
            if (b.life <= 0) return true;
            if (d.markedForDeletion || b.owner === d.owner) return;
            if (isTDM && d.team === b.team && b.team !== 0) return;
            let dx = b.x - d.x, dy = b.y - d.y, rad = b.r + d.radius;
            if (dx*dx + dy*dy < rad*rad) {
                d.hp -= b.dmg; b.pen -= 1;
                if (d.hp <= 0) d.markedForDeletion = true;
                if (b.pen <= 0) { b.life = 0; return true; }
            }
        });

        if (b.life > 0) {
            room.grid.eachIn(b.x, b.y, b.r + maxER, 'entities', en => {
                if (b.life <= 0) return true;
                if (en.markedForDeletion || b.owner === en) return;
                if (isTDM && en.team === b.team && !SHAPE_TYPES.has(en.type)) return;
                
                let dx = b.x - en.x, dy = b.y - en.y, rad = b.r + en.radius;
                let distSq = dx*dx + dy*dy;
                
                if (distSq < rad*rad) {
                    let dist = Math.sqrt(distSq);
                    let overlapRatio = Math.max(0, Math.min(1, (rad - dist) / rad)); 
                    let depthMultiplier = 1 + (overlapRatio * 3);

                    let bMass = b.r * b.r;
                    let eMass = en.radius * en.radius;
                    let massRatio = bMass / eMass;
                    let nudgeFactor = 0.45 * depthMultiplier;
                    
                    en.vx += b.vx * massRatio * nudgeFactor;
                    en.vy += b.vy * massRatio * nudgeFactor;

                    b.vx *= (1 - 0.2 * overlapRatio);
                    b.vy *= (1 - 0.2 * overlapRatio);

                    let damageRate = 0.5 * depthMultiplier;
                    const shielded = isShielded(en);                              // spawn shield: pushed, not hurt
                    
                    if (!shielded) {
                        en.hp -= b.dmg * damageRate;
                        en.lastDamageTime = Date.now();
                        if (b.owner) en.lastDamagedBy = b.owner.id;
                    }
                    b.pen -= damageRate; 
                    
                    if (b.pen <= 0) b.life = 0;
                    
                    if (en.hp <= 0 && !en.xpAwarded && b.owner && typeof b.owner.addXP === 'function') {
                        en.xpAwarded = true;
                        let xpGain = ['tank','ai'].includes(en.type) ? Math.max(en.xpVal||100, en.score) : (en.xpVal || 100);
                        b.owner.addXP(Math.min(xpGain, 24700));
                    }
                    if (b.life <= 0) return true;
                }
            });
        }
    });

    room.drones.forEach(d => {
        if (d.markedForDeletion) return;
        let nearby = room.grid.getNearby(d.x, d.y, d.radius + maxER, 1);
        for(let i=0; i<nearby.entities.length; i++) {
            let en = nearby.entities.a[i];
            if (d.markedForDeletion || en.markedForDeletion || d.owner === en) continue;
            if (room.mode.includes("TDM") && en.team === d.team && !['square','triangle','pentagon','hexagon'].includes(en.type)) continue;
            
            let dx = d.x - en.x, dy = d.y - en.y, rad = d.radius + en.radius;
            if (dx*dx + dy*dy < rad*rad) {
                let damageRate = 0.45; 
                
                const ow = d.owner, dmgMul = ow && ow.getPowerupDamageMultiplier ? ow.getPowerupDamageMultiplier() * (ow.worldFx && ow.worldFx.damage ? 1 + ow.worldFx.damage : 1) : 1;   // damage powerup / perk
                if (!isShielded(en)) en.hp -= d.dmg * dmgMul * damageRate;
                d.hp -= (['ai','tank'].includes(en.type) ? 20 : 5) * damageRate; 
                en.lastDamageTime = Date.now();
                if (d.owner) en.lastDamagedBy = d.owner.id;
                
                if (en.hp <= 0 && !en.xpAwarded && d.owner && typeof d.owner.addXP === 'function') {
                    en.xpAwarded = true;
                    let xpGain = ['tank','ai'].includes(en.type) ? Math.max(en.xpVal||100, en.score) : (en.xpVal || 100);
                    d.owner.addXP(Math.min(xpGain, 24700)); 
                        
                    let droneCount = 22+(d.owner.stats[6]*2)
                    if (en.type === 'square' && d.owner.tankType === 'Necromancer' && d.owner.activeDrones < droneCount) {
                        room.drones.push(new Drone(room, en.x, en.y, d.owner));
                        if (d.owner.activeDrones < droneCount) {
                            room.drones.push(new Drone(room, en.x, en.y, d.owner));
                        }
                    }
                }
                if (d.hp <= 0) { d.markedForDeletion = true; break; }
            }
        }
    });

    const rigid = room.mode !== 'WORLD', moved = new Set();
    room.entities.forEach(en => {
        if(en.markedForDeletion) return;
        if(['square','triangle','pentagon','hexagon'].includes(en.type)) {
            en.angle += (en.type==='square'?0.01:(en.type==='triangle'?0.02:0.005));
        }

        room.grid.eachIn(en.x, en.y, en.radius + maxER, 'entities', other => {
            if(en.id >= other.id || other.markedForDeletion) return;
            let isSameTeam = isTDM && en.team === other.team && en.team !== 0;
            let dx = other.x - en.x, dy = other.y - en.y, rad = en.radius + other.radius;
            
            if(dx*dx + dy*dy < rad*rad) {
                let dist = Math.sqrt(dx*dx + dy*dy);
                if (dist < 0.001) { const a = (en.id * 2.399) % 6.283; dx = Math.cos(a); dy = Math.sin(a); dist = 1; }   // exactly on top of each other: pick a side
                let overlap = rad - dist;
                let m1 = bodyMass(en), m2 = bodyMass(other), totalM = m1 + m2;
                const nx = dx / dist, ny = dy / dist;
                if (rigid) {
                    // Solid bodies: most of the overlap is removed straight away (heavier bodies move less), and the
                    // speed at which they were closing is cancelled with a small bounce – so tanks, bots and shapes
                    // bump into each other instead of sinking through. A little overlap is left so that two bodies
                    // pressed together stay "in contact" (that is what body damage counts).
                    const corr = Math.max(0, overlap - COLLIDE_SLOP) * COLLIDE_CORRECT;
                    en.x -= nx * corr * (m2 / totalM); en.y -= ny * corr * (m2 / totalM);
                    other.x += nx * corr * (m1 / totalM); other.y += ny * corr * (m1 / totalM);
                    const vn = (other.vx - en.vx) * nx + (other.vy - en.vy) * ny;              // < 0: moving into each other
                    if (vn < 0) {
                        const j = -(1 + COLLIDE_BOUNCE) * vn / (1 / m1 + 1 / m2);
                        en.vx -= nx * j / m1; en.vy -= ny * j / m1;
                        other.vx += nx * j / m2; other.vy += ny * j / m2;
                    }
                    moved.add(en); moved.add(other);
                } else {
                    let force = overlap * 0.05;
                    let pushX = nx * force, pushY = ny * force;
                    en.vx -= pushX * (m2 / totalM);
                    en.vy -= pushY * (m2 / totalM);
                    other.vx += pushX * (m1 / totalM);
                    other.vy += pushY * (m1 / totalM);
                }
                
                if (!isSameTeam && !room.noCombat) {
                    let damageRate = 2; 
                    // a shielded tank neither takes nor deals body damage (it is still shoved)
                    const shE = isShielded(en), shO = isShielded(other);
                    let dmgE = shE || shO ? 0 : (1 + (other.stats ? other.stats[2]*2 : 0)) * damageRate;
                    let dmgO = shE || shO ? 0 : (1 + (en.stats ? en.stats[2]*2 : 0)) * damageRate;
                    
                    en.hp -= dmgE; 
                    other.hp -= dmgO;
                    
                    en.lastDamageTime = Date.now();
                    other.lastDamageTime = Date.now(); 
                    en.lastDamagedBy = other.id; 
                    other.lastDamagedBy = en.id;
                    
                    if(en.hp <= 0 && !en.xpAwarded && typeof other.addXP === 'function') { en.xpAwarded = true; other.addXP(['tank','ai'].includes(en.type) ? Math.max(en.xpVal||100, en.score) : (en.xpVal || 100)); }
                    if(other.hp <= 0 && !other.xpAwarded && typeof en.addXP === 'function') { other.xpAwarded = true; en.addXP(['tank','ai'].includes(other.type) ? Math.max(other.xpVal||100, other.score) : (other.xpVal || 100)); }
                }
            }
        });
    });
    if (moved.size) {                                   // collision pushes must not shove anything out of the arena or into a maze wall
        const S = room.size || WORLD_SIZE;
        for (const e of moved) { e.x = e.x < 0 ? 0 : e.x > S ? S : e.x; e.y = e.y < 0 ? 0 : e.y > S ? S : e.y; if (maze) maze.pushOut(e, e.radius); }
    }
    { const B = room.bullets; let k = 0; for (let i = 0; i < B.length; i++) if (B[i].life > 0) B[k++] = B[i]; B.length = k; }   // in place: no new array every tick
    room.drones = room.drones.filter(d => {
        if (d.markedForDeletion) {
            if (d.owner && d.owner.activeDrones > 0) {
                d.owner.activeDrones--;
            }
            return false;
        }
        return true;
    });
    room.entities.forEach(e => {
    if (!e.markedForDeletion && e.isPlayer) {
        updateForceField(e);
    }
});
    let respawningBots = [];
    room.entities = room.entities.filter(e => {
        // removed without dying (a Necromancer turned a square into a drone, or an admin lowered the shape / bot count):
        // these used to stay in the list for ever, invisible but still counted against the shape cap
        if (e.markedForDeletion && e.hp > 0 && !e.isPlayer) return false;
        if(e.hp <= 0) {
            if (room.mode === 'WORLD' && e.isPlayer) {
                const owner = room.clients.find(c => c.player === e);
                if (owner?.world) worldOnPlayerDeath(owner, e);
                e.hp = e.maxHp;          // keep the old entity alive for a moment; the world loop respawns the player
                return true;
            }
            // Resolve the killer once so both the achievement logic below and the
            // global leaderboard recording (further down) can share it.
            const killer = ['tank', 'ai'].includes(e.type)
                ? room.entities.find(p => p.id === e.lastDamagedBy)
                : null;
            const killerClient = (killer && killer.isPlayer)
                ? room.clients.find(c => c.player === killer)
                : null;
            // this life's kills and shapes, for the death summary and the statistics
            if (killer) {
                killer.runKills = (killer.runKills || 0) + 1;
                if (killerClient?.dbId && !room.isSandbox) achLive(killerClient.dbId, killerClient.ws, 'killing_spree', killer.runKills);
            } else if (SHAPE_TYPES.has(e.type) && e.lastDamagedBy != null && !e.noReward) {
                const hunter = room.entities.find(p => p.id === e.lastDamagedBy);
                if (hunter) hunter.runShapes = (hunter.runShapes || 0) + 1;
            }

            // Kills: a notice for the killer, a bounty for big targets, and the kill achievements. Nothing counts in a sandbox.
            if (['tank', 'ai'].includes(e.type) && killer && killer.isPlayer && killerClient) {
                const victimScore = Math.floor(e.score || 0);
                // bounty: tanks with 1,000,000+ score are worth 1 coin per 2,000 score (logged-in players, not in Sandbox)
                const bounty = !room.isSandbox && victimScore >= BOUNTY_MIN ? Math.floor(victimScore / BOUNTY_PER_COIN) : 0;
                const paid = bounty > 0 && !!killerClient.dbId;
                if (paid) { killer.runBounty = (killer.runBounty || 0) + bounty; Users.addCoins(killerClient.dbId, bounty); }
                wsSendObj(killerClient.ws, { type: 'kill', name: e.name || (e.type === 'ai' ? 'a bot' : 'an unnamed tank'), bot: e.type === 'ai', tank: e.tankType || null,
                    score: victimScore, bounty, paid, kills: killer.runKills || 0 });
                if (paid) { const usr = Users.get(killerClient.dbId); if (usr) wsSendObj(killerClient.ws, { type: 'profile_update', profile: usr }); }
            }
            if (['tank', 'ai'].includes(e.type) && !room.isSandbox) {
                if (killer && killer.isPlayer && killerClient?.dbId) {
                    const uid = killerClient.dbId, kws = killerClient.ws;
                    Users.addKill(uid);
                    achLive(uid, kws, 'tank_destroyer', (Users.get(uid) || {}).kills || 0);
                    achLive(uid, kws, 'millionaire_hunter', Math.floor(e.score || 0));
                }

                // Record this death's score on the global per-mode leaderboard.
                // Covers both real players and bots (e.g. Overlord AI) so the
                // top-50 board reflects any tank/ai that reached a high score,
                // with an isBot flag on each side so consumers can tell them apart.
                recordLeaderboardScore(room.mode, e, killer, killerClient);
            }

            if(e.isPlayer && e.ws) {
                let timeAlive = Math.floor((Date.now() - e.spawnTime) / 1000);
                let client = room.clients.find(c => c.player === e);
                // what killed you (a tank, a bot, a shape or a drone's owner) for the death summary
                const lastHit = e.lastDamagedBy != null ? (killer || room.entities.find(p => p.id === e.lastDamagedBy)) : null;
                const runCoins = room.isSandbox ? 0 : Math.floor(e.score / 1000 * GameConfig.coinMul);
                const prevBest = client && client.dbId ? ((Users.get(client.dbId) || {}).high_score || 0) : 0;
                wsSendObj(e.ws, ({ type: 'death', score: e.score, level: e.level, timeAlive: timeAlive, tank: e.tankType, killerId: e.lastDamagedBy,
                    killerName: lastHit ? (SHAPE_TYPES.has(lastHit.type) ? 'a ' + lastHit.type : (lastHit.name || 'an unnamed tank')) : null,
                    killerTank: lastHit && !SHAPE_TYPES.has(lastHit.type) ? lastHit.tankType : null, killerIsBot: !!(lastHit && lastHit.type === 'ai'),
                    kills: e.runKills || 0, shapes: e.runShapes || 0, coins: runCoins + (e.runBounty || 0), bounty: e.runBounty || 0, guest: !(client && client.dbId), sandbox: !!room.isSandbox,
                    best: !!(client && client.dbId && !room.isSandbox && e.score > prevBest), mode: room.mode }));
                if (client) recordRunStats(client, e, true, runCoins);
                if (client && client.dbId && !room.isSandbox) {
                    // rewards are applied to the in-memory account (and written through by the database worker)
                    const uid = client.dbId, ws2 = client.ws, score = e.score, earnedCoins = runCoins;
                    const reward = userRecord => {
                        if (!userRecord) return;
                        const isNewHighScore = score > (userRecord.high_score || 0);
                        if (isNewHighScore) Users.set(uid, { high_score: score });
                        if (earnedCoins > 0) Users.addCoins(uid, earnedCoins);
                        wsSendObj(ws2, ({ type: 'profile_update', profile: Users.get(uid) || userRecord }));
                        if (isNewHighScore && userRecord.provider === 'discord') updateLeaderboard();
                    };
                    const cached = Users.get(uid);
                    if (cached) reward(cached); else Users.load(uid).then(reward).catch(err => console.error('[Death reward]', err.message));
                }
                if (client) {
                    client.player = null;
                    client.spectatingId = e.lastDamagedBy;
                }
            }
            if (room.mode === 'WORLD' && e.fieldId && !e.culled && e.lastDamagedBy) {
                const shooter = room.entities.find(p => p.id === e.lastDamagedBy && p.isPlayer), owner = shooter && room.clients.find(c => c.player === shooter);
                if (owner?.world) worldFarmHarvest(owner, e);
            }
            if (room.mode === 'WORLD' && !e.noReward && ['square','triangle','pentagon','hexagon'].includes(e.type) && e.lastDamagedBy) {
                const shooter = room.entities.find(p => p.id === e.lastDamagedBy && p.isPlayer);
                const owner = shooter && room.clients.find(c => c.player === shooter);
                if (owner?.world) {
                    const reward = Math.max(1, Math.floor((e.xpVal || 60) / 20));
                    owner.world.sessionCoins = (owner.world.sessionCoins || 0) + reward;
                    sendWorld(owner, 'world_notice', { message: `+${reward} session coins`, sessionCoins: owner.world.sessionCoins });
                }
            }
            if(e.type === 'ai') respawningBots.push(Math.min(e.score / 5, 6124));

            // Grant the powerup's effect to whoever landed the killing blow.
            if (e.type === 'powerup' && e.powerupType) {
                const picker = room.entities.find(p => p.id === e.lastDamagedBy && ['tank', 'ai'].includes(p.type));
                if (picker) {
                    applyPowerupEffect(picker, e.powerupType);
                }
            }

            room.clients.forEach(c => {
                if (c.spectatingId === e.id) c.spectatingId = e.lastDamagedBy || null; 
            });
            return false;
        }
        return true;
    });

    respawningBots.forEach(score => room.spawnBot(Math.floor(Math.random()*100), score));

    let shapes = 0;
    for (const e of room.entities) if (!isTankType(e.type)) shapes++;
    const shapeCap = room.config.shapeRespawn === false ? 0 : (room.config.shapeCount ?? 300);
    if(shapes < shapeCap && room.mode !== 'WORLD') room.spawnShape();
}

// ===================== GAME TICK =====================

// Rooms nobody is watching use (almost) no CPU: after EMPTY_ROOM_GRACE without a single connection (players or menu
// spectators) they run at a quarter of the rate, and after EMPTY_ROOM_FREEZE they stop completely. The first person
// to connect brings the room straight back to full speed, bots and all.
const EMPTY_ROOM_GRACE = 20000, EMPTY_ROOM_EVERY = 4, EMPTY_ROOM_FREEZE = 60000;
let gameTickN = 0;
setInterval(() => { 
    gameTickN++;
    const now = Date.now();
    for (const room of allRooms()) {
        if (room.tickSalt === undefined) room.tickSalt = Math.floor(Math.random() * EMPTY_ROOM_EVERY);   // spread the idle rooms over different ticks
        if (room.clients.length) room.emptySince = 0;
        else if (!room.emptySince) room.emptySince = now;
        if (room.emptySince && now - room.emptySince > EMPTY_ROOM_FREEZE) continue;
        if (room.emptySince && now - room.emptySince > EMPTY_ROOM_GRACE && (gameTickN + (room.tickSalt || 0)) % EMPTY_ROOM_EVERY) continue;
        updateRoom(room);
    }
}, 1000 / (TICK_RATE * GAME_SPEED));

// <<WORLD_LAYOUT_BEGIN>>
// ---------------------------------------------------------------------------
// Deterministic world layout.
//
// The old generator rolled dice per 420-unit cell, so every cell invented its
// own roads / props and neighbouring cells overlapped. This one works top-down:
//   1. Roads are GLOBAL lines on a 600-unit grid (avenue / street / lane).
//   2. Every block is exactly the space BETWEEN two roads on each axis, so a
//      pavement can never sit on asphalt and no road can cross a building.
//   3. Each block lays out its content inside its own rectangle from explicit
//      slots (rows of house lots, grids of towers, car-park bays, field tiles),
//      so nothing inside a block can overlap anything else.
// ---------------------------------------------------------------------------
// ---- world geometry ------------------------------------------------------------------------------
// The world is a cylinder: it wraps east-west like the real globe. Four city columns, 6 hours of sun apart, make up
// the full 24 hours, so x = 0 and x = W_CIRC are the same meridian. The clock is divided into 12 time-zone bars of
// 2 hours each (a third of a column wide). CT (offset 0) is the meridian through Meridian Crossing, half-way between
// the Central City and Port Aldren columns, so the city columns sit in the middle of the CT-9, CT-3, CT+3 and CT+9
// bars. The seam (the date line, CT±12) runs through open ocean between the CT+9 and CT-9 columns, which is why a
// flight from a CT+9 city to a CT-9 city is shorter – and operated – eastbound.
// Every city centre is a multiple of W_S from every other, so all cities share one global road grid.
const W_S = 600;
const W_SCALE = 1.5;                        // v6: the whole world and every city 1.5x larger than v5
const W_GAP = 1011600;                      // distance between neighbouring city centres = one 6-hour time zone (≈675 000 × 1.5; a multiple of the chunk size)
const W_COLS = 4;                           // city columns at CT-9, CT-3, CT+3, CT+9
const W_TZ_BARS = 12;                       // 2-hour time-zone bars around the world
const W_CLOCK_BASE = 9;                     // local clock = W_CLOCK_BASE + day fraction × 24 + offset (Central City keeps its old clock)
const W_CIRC = W_COLS * W_GAP;              // east-west circumference of the world
const W_MARGIN = 113400;                    // land between the outermost city centres and the coast
const W_SHORE = 1800;                       // width of the beach strip that ends the land
const W_EXTY = 2 * W_MARGIN + W_GAP;        // north-south size of the world
const W_EXT = Math.max(W_CIRC, W_EXTY);     // index size (chunks / collision buckets)
const W_CX = W_GAP / 2 + W_GAP;             // Central City centre: column 1 (CT)
const W_CY = W_MARGIN;                      //                      row 0
const W_LAND = { x0: W_GAP / 2 - W_MARGIN + W_SHORE, x1: W_GAP / 2 + (W_COLS - 1) * W_GAP + W_MARGIN - W_SHORE, y0: W_SHORE, y1: W_EXTY - W_SHORE };
const W_NB = Math.ceil(W_EXT / 600);        // collision-bucket row stride
const W_SW = 26;                            // pavement width inside a block
const W_BORDER_N = 96;                      // samples of each city's (organic) city-limit outline
// Signed east-west offset from a to b the short way round the globe.
function wrapDx(d) { d = ((d % W_CIRC) + W_CIRC) % W_CIRC; return d > W_CIRC / 2 ? d - W_CIRC : d; }
function wrapX(x) { return ((x % W_CIRC) + W_CIRC) % W_CIRC; }
// ---- the globe -------------------------------------------------------------------------------------------------
// The world is a true sphere of radius W_R (circumference W_CIRC). The land is laid onto it with the Mercator
// projection, which is conformal: every city keeps its exact shape and street grid, and one chart unit on the ground is
// cos(latitude) sphere units. The chart (x, y) is only an address book for the ground: x is longitude and y is
// Mercator latitude (W_YEQ is the equator). Anything that leaves the ground – flights – moves as a 3D unit vector q on
// the sphere with a tangent heading h, so there is no seam anywhere: not at the date line and not at the poles.
// Ground entities stay inside the land zone (which never touches the date line), so chart physics never meets a seam.
const W_R = W_CIRC / (2 * Math.PI), W_YEQ = W_EXTY / 2, W_LATMAX = 85 * Math.PI / 180;
const FL_SPH = 1.0;                                      // cruise speed on the sphere relative to the chart cruise number
function wLat(y) { return 2 * Math.atan(Math.exp((W_YEQ - y) / W_R)) - Math.PI / 2; }
function wLon(x) { return x / W_CIRC * Math.PI * 2; }
function wYofLat(lat) { lat = Math.max(-W_LATMAX, Math.min(W_LATMAX, lat)); return W_YEQ - W_R * Math.log(Math.tan(Math.PI / 4 + lat / 2)); }
function wSec(y) { return 1 / Math.cos(wLat(y)); }       // chart units per sphere unit at chart row y
function wVec(x, y) { const la = wLat(y), lo = wLon(x), c = Math.cos(la); return [c * Math.cos(lo), c * Math.sin(lo), Math.sin(la)]; }
function wDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function wCross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function wNorm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
function wChart(q) { return { x: wrapX(Math.atan2(q[1], q[0]) / (Math.PI * 2) * W_CIRC), y: wYofLat(Math.asin(Math.max(-1, Math.min(1, q[2])))) }; }
// local east / north at q (at the pole itself east is undefined: any horizontal direction will do)
function wEN(q) { const r = Math.hypot(q[0], q[1]); const e = r > 1e-9 ? [-q[1] / r, q[0] / r, 0] : [0, 1, 0]; return { e, n: wCross(q, e) }; }
// chart angle a (x right, y down = south) <-> tangent unit vector; Mercator is conformal so angles carry over exactly
function wTan(q, a) { const { e, n } = wEN(q), c = Math.cos(a), s = Math.sin(a); return [c * e[0] - s * n[0], c * e[1] - s * n[1], c * e[2] - s * n[2]]; }
function wAng(q, h) { const { e, n } = wEN(q); return Math.atan2(-wDot(h, n), wDot(h, e)); }
function wAngle(a, b) { return Math.atan2(Math.hypot(...wCross(a, b)), wDot(a, b)); }
function wDistV(a, b) { return wAngle(a, b) * W_R; }    // great-circle distance, sphere units
function wSlerp(a, b, t) {
    const c = wAngle(a, b), s = Math.sin(c);
    if (s < 1e-9) return a.slice();
    const k1 = Math.sin((1 - t) * c) / s, k2 = Math.sin(t * c) / s;
    return [a[0] * k1 + b[0] * k2, a[1] * k1 + b[1] * k2, a[2] * k1 + b[2] * k2];
}
function wGC(x1, y1, x2, y2) {                       // central angle, great-circle length (sphere units) and initial bearing (0 = north, π/2 = east)
    const a = wVec(x1, y1), b = wVec(x2, y2), c = wAngle(a, b), { e, n } = wEN(a), d = wNorm([b[0] - a[0] * wDot(a, b), b[1] - a[1] * wDot(a, b), b[2] - a[2] * wDot(a, b)]);
    return { c, d: c * W_R, brg: Math.atan2(wDot(d, e), wDot(d, n)) };
}
// Does the great circle between two chart points pass near a pole? 'N', 'S' or ''.
function wGCPole(x1, y1, x2, y2, deg = 82) {
    const a = wVec(x1, y1), b = wVec(x2, y2), lim = Math.sin(deg * Math.PI / 180);
    for (let i = 1; i < 48; i++) { const z = wSlerp(a, b, i / 48)[2]; if (z > lim) return 'N'; if (z < -lim) return 'S'; }
    return '';
}
// Cities: col = time-zone column (CT-9 .. CT+9), row = 0 north / 1 south. `size` is the base radius
// of the organic outline (the old cities were 18 000-unit squares). The first four keep their order.
// style: 'cyber' (the capital: neon financial district, skyscrapers, multi-level malls, highest wages and prices),
//        'oldtown' (historic quarter: terraces, galleries, cobbled streets, markets – touristy, not poor),
//        'rural' (small, cheap, poor farming town: low wages, low prices, not much to do), 'generic' (the rest).
// Four (invented) cultures, one per time-zone column. Crossroads towns belong to the column they lean towards.
function W_CULTURE_COL(col) { col = ((col % 4) + 4) % 4; return col >= 3.75 || col < 0.75 ? 'west' : col < 1.75 ? 'central' : col < 2.75 ? 'sun' : 'isles'; }
const W_CULTURES = {
    west:    { name: 'Westreach',          greet: 'Well met, traveller!', lang: 'Westreach',  lht: 0, open: 7, close: 21, fest: 'Dust Fair',       spec: ['brisket', 'peachpie'],       idx: 0 },
    central: { name: 'Central Federation', greet: 'Welcome!',             lang: 'Federal',    lht: 0, open: 0, close: 24, fest: "Founders' Night", spec: ['neonbao', 'synthshake'],     idx: 1 },
    sun:     { name: 'Sunward Coast',      greet: 'Bonsól!',              lang: 'Solanese',   lht: 0, open: 8, close: 23, siesta: [13, 16], fest: 'Lantern Tide', spec: ['saffronrice', 'orangepastry'], idx: 2 },
    isles:   { name: 'Kaimana Isles',      greet: "Ma'ora!",              lang: 'Kaimanan',   lht: 1, open: 6, close: 24, fest: 'Blossom Moon',   spec: ['coconutfish', 'ricecake'],   idx: 3 }
};
const W_CITIES = [
    { id: 'central',  name: 'Central City', code: 'CTC', col: 1, row: 0, home: true, style: 'cyber', theme: 'cyber', size: 45600, wageMul: 1.9,  priceMul: 2.2,  toll: 30 },
    { id: 'port',     name: 'Port Aldren',  code: 'PAL', col: 2, row: 0, seedAdd: 101, style: 'generic', theme: 'port',    size: 38400, wageMul: 1.2,  priceMul: 1.1,  toll: 25 },
    { id: 'highmoor', name: 'Highmoor',     code: 'HMR', col: 1, row: 1, seedAdd: 202, style: 'oldtown', theme: 'old',     size: 34200, wageMul: 1.15, priceMul: 1.35, toll: 15 },
    { id: 'solana',   name: 'Solana',       code: 'SOL', col: 2, row: 1, seedAdd: 303, style: 'generic', theme: 'sun',     size: 40800, wageMul: 1.3,  priceMul: 1.3,  toll: 30 },
    { id: 'redmesa',  name: 'Redmesa',      code: 'RMS', col: 0, row: 0, seedAdd: 404, style: 'generic', theme: 'mesa',    size: 37800, wageMul: 1.0,  priceMul: 0.9,  toll: 20 },
    { id: 'cedar',    name: 'Cedar Hollow', code: 'CDH', col: 0, row: 1, seedAdd: 505, style: 'rural',   theme: 'pine',    size: 23400, wageMul: 0.55, priceMul: 0.4,  toll: 5 },
    { id: 'kaimana',  name: 'Kaimana Bay',  code: 'KMB', col: 3, row: 0, seedAdd: 606, style: 'generic', theme: 'tropic',  size: 39600, wageMul: 1.25, priceMul: 1.2,  toll: 25 },
    { id: 'hanami',   name: 'Hanami Ridge', code: 'HNR', col: 3, row: 1, seedAdd: 707, style: 'generic', theme: 'blossom', size: 37200, wageMul: 1.35, priceMul: 1.45, toll: 30 },
    // the interior of the continent: four towns half-way between the northern and southern cities, and three crossroads
    // towns between the city columns (they keep their exact solar offset: CT-6, CT, CT+6)
    { id: 'dustwater', name: 'Dustwater',   code: 'DSW', col: 0,   row: 0.5, seedAdd: 808,  style: 'rural',   theme: 'mesa',   size: 21600, wageMul: 0.6,  priceMul: 0.45, toll: 5 },
    { id: 'lakemont',  name: 'Lakemont',    code: 'LKM', col: 1,   row: 0.5, seedAdd: 909,  style: 'generic', theme: 'port',   size: 26400, wageMul: 1.05, priceMul: 1.0,  toll: 15 },
    { id: 'amberfield', name: 'Amberfield', code: 'AMB', col: 2,   row: 0.5, seedAdd: 1010, style: 'rural',   theme: 'sun',    size: 22800, wageMul: 0.65, priceMul: 0.5,  toll: 5 },
    { id: 'palmhaven', name: 'Palmhaven',   code: 'PLH', col: 3,   row: 0.5, seedAdd: 1111, style: 'generic', theme: 'tropic', size: 25200, wageMul: 1.1,  priceMul: 1.05, toll: 15 },
    { id: 'junction',  name: 'Junction Falls', code: 'JNF', col: 0.5, row: 0.5, seedAdd: 1212, style: 'generic', theme: 'pine', size: 20400, wageMul: 0.9, priceMul: 0.8, toll: 10 },
    { id: 'meridian',  name: 'Meridian Crossing', code: 'MRX', col: 1.5, row: 0.5, seedAdd: 1313, style: 'generic', theme: 'hill', size: 23400, wageMul: 1.0, priceMul: 0.95, toll: 10 },
    { id: 'saffron',   name: 'Saffron Vale', code: 'SFV', col: 2.5, row: 0.5, seedAdd: 1414, style: 'oldtown', theme: 'old', size: 21600, wageMul: 1.0, priceMul: 1.1, toll: 10 }
];
// Centres snap to the shared 600-unit road grid (relative to Central City), so every town's roads line up with the highways.
for (const c of W_CITIES) {
    c.cx = W_CX + Math.round((c.col - 1) * W_GAP / W_S) * W_S; c.cy = W_CY + Math.round(c.row * W_GAP / W_S) * W_S;
    if (c.tz === undefined) c.tz = (c.col - 1.5) * 6;       // Redmesa/Cedar Hollow CT-9, Central/Highmoor CT-3, Meridian CT, Port Aldren/Solana CT+3, Kaimana/Hanami CT+9
    c.border = c.size * 1.4; c.bp = null;
    c.culture = W_CULTURE_COL(c.col);
}
// City limit test. bp = outline radius sampled at W_BORDER_N angles (filled in when the layout is built).
function cityBorderAt(c, ang) {
    if (!c.bp) return c.size;
    const t = ((ang / (Math.PI * 2)) % 1 + 1) % 1 * W_BORDER_N, i = Math.floor(t) % W_BORDER_N, f = t - Math.floor(t);
    return c.bp[i] * (1 - f) + c.bp[(i + 1) % W_BORDER_N] * f;
}
function cityContains(c, x, y) {
    const dx = wrapDx(x - c.cx), dy = y - c.cy;
    if (Math.abs(dx) > c.border || Math.abs(dy) > c.border) return false;
    return Math.hypot(dx, dy) < cityBorderAt(c, Math.atan2(dy, dx));
}
function worldCityAt(x, y) { for (const c of W_CITIES) if (cityContains(c, x, y)) return c; return null; }
function worldPayFor(co, pos) { const c = (pos && worldCityAt(pos.x, pos.y)) || W_CITIES[0]; return Math.max(1, Math.round(co.pay * c.wageMul)); }
function worldOnHighway(x, y) {
    if (!WL || !WL.highways) return false;
    for (const h of WL.highways) { const along = h.a === 'h' ? x : y, perp = h.a === 'h' ? y : x; if (Math.abs(perp - h.p) < 125 && along > h.s0 - 50 && along < h.s1 + 50) return true; }
    return false;
}
// Every airport has its own design: name, terminal plan, colours, control tower, runway surface, second runway.
const AP_DESIGNS = {
    central:    { nm: 'Central City International',  kind: 'mega',      rw2: 'par',   surf: 'asphalt',  tower: 'needle',  roof: '#dfe6ee', wall: '#4f6b88', acc: '#00a8d6', glass: '#5fb7e0' },
    port:       { nm: 'Port Aldren Harbour Airport', kind: 'piers',     rw2: 'cross', surf: 'asphalt',  tower: 'square',  roof: '#b9c3ca', wall: '#55687a', acc: '#1d4f7a', glass: '#7aa7c4' },
    highmoor:   { nm: 'Highmoor Moorside Airport',   kind: 'linear',    rw2: null,    surf: 'asphalt',  tower: 'stone',   roof: '#5f9a86', wall: '#a9805f', acc: '#2f5d50', glass: '#8fb5a8' },
    solana:     { nm: 'Solana Sunport',              kind: 'curve',     rw2: 'par',   surf: 'concrete', tower: 'cyl',     roof: '#f3e7c9', wall: '#d39a5c', acc: '#e67e22', glass: '#64b5d9' },
    redmesa:    { nm: 'Redmesa Canyon Field',        kind: 'linear',    rw2: 'cross', surf: 'concrete', tower: 'adobe',   roof: '#c8693b', wall: '#9c4a2b', acc: '#7a2e14', glass: '#d9a066' },
    kaimana:    { nm: 'Kaimana Bay International',   kind: 'piers',     rw2: 'par',   surf: 'asphalt',  tower: 'cyl',     roof: '#f6f1e4', wall: '#2a9d8f', acc: '#b3202c', glass: '#6fd0c5' },
    hanami:     { nm: 'Hanami Ridge Airport',        kind: 'curve',     rw2: null,    surf: 'asphalt',  tower: 'pagoda',  roof: '#f7eef2', wall: '#b35f7d', acc: '#d4567f', glass: '#e3b6c8' },
    lakemont:   { nm: 'Lakemont Regional',           kind: 'linear',    rw2: null,    surf: 'asphalt',  tower: 'lattice', roof: '#cfe0ec', wall: '#3f6e8c', acc: '#2980b9', glass: '#86c1e3' },
    palmhaven:  { nm: 'Palmhaven Airport',           kind: 'satellite', rw2: null,    surf: 'concrete', tower: 'cyl',     roof: '#fff7e0', wall: '#3aa17e', acc: '#f39c12', glass: '#9be0c9' },
    cedar:      { nm: 'Cedar Hollow Airstrip',       kind: 'lodge',     rw2: null,    surf: 'turf',     tower: 'beacon',  roof: '#6d4c33', wall: '#8b5e3c', acc: '#2e5d34', glass: '#c9b48a' },
    dustwater:  { nm: 'Dustwater Field',             kind: 'lodge',     rw2: null,    surf: 'gravel',   tower: 'adobe',   roof: '#c99a6b', wall: '#a7744a', acc: '#8e3b1f', glass: '#e0c08f' },
    amberfield: { nm: 'Amberfield Airfield',         kind: 'lodge',     rw2: null,    surf: 'turf',     tower: 'beacon',  roof: '#a63d33', wall: '#e3d2b0', acc: '#a63d33', glass: '#f2e2b8' },
    junction:   { nm: 'Junction Falls Regional',     kind: 'box',       rw2: null,    surf: 'asphalt',  tower: 'lattice', roof: '#d9dee2', wall: '#4d7a5a', acc: '#2e8b57', glass: '#9ccfb0' },
    meridian:   { nm: 'Meridian Crossing Airport',   kind: 'box',       rw2: null,    surf: 'asphalt',  tower: 'cyl',     roof: '#e9e3f0', wall: '#6b5b8c', acc: '#8e44ad', glass: '#b9a6d9' },
    saffron:    { nm: 'Saffron Vale Airport',        kind: 'box',       rw2: null,    surf: 'concrete', tower: 'stone',   roof: '#c0873b', wall: '#d8b27a', acc: '#b9770e', glass: '#e8c98a' }
};
const W_CHUNK = 1800;                  // streaming chunk size
const W_NCH = Math.ceil(W_EXT / W_CHUNK);
const ROAD_CLASSES = { avenue: { hw: 105, lanes: 4 }, street: { hw: 60, lanes: 2 }, lane: { hw: 46, lanes: 2 } };
// Employers. kind: desk (tasks at a work station inside), courier (pick-up / drop-off runs), taxi (drive NPC fares in your
// own car), guide (walk tour groups round the sights), farm (harvest crops = shapes in fields). task = seconds per desk task,
// strict = minutes of play you may go without working before you are fired, perk = what makes the job nicer (see WORLD_PERKS).
// styles = the kinds of city that have its offices; companies also grow and open branches (see company expansion).
const W_COMPANIES = [
    { id: 'meridian',  name: 'Meridian Finance',   pay: 76, color: '#2f6fb0', role: 'Analyst',      kind: 'desk',    task: 8,  strict: 15, perk: 'bonus',  styles: ['cyber', 'generic'] },
    { id: 'atlas',     name: 'Atlas Digital',      pay: 88, color: '#7a4fd0', role: 'Developer',    kind: 'desk',    task: 10, strict: 20, perk: 'flex',   styles: ['cyber', 'generic'] },
    { id: 'northgate', name: 'Northgate Legal',    pay: 104, color: '#9a3544', role: 'Paralegal',    kind: 'desk',    task: 12, strict: 12, perk: null,     styles: ['generic', 'oldtown'] },
    { id: 'helix',     name: 'Helix Media',        pay: 68, color: '#d0782f', role: 'Producer',     kind: 'desk',    task: 6,  strict: 18, perk: 'tips',   styles: ['generic', 'cyber'] },
    { id: 'pinnacle',  name: 'Pinnacle Insurance', pay: 96, color: '#b8962b', role: 'Underwriter',  kind: 'desk',    task: 9,  strict: 15, perk: 'meal',   styles: ['generic'] },
    { id: 'neoncore',  name: 'NeonCore Systems',   pay: 124, color: '#ff2bd6', role: 'Netrunner',    kind: 'desk',    task: 10, strict: 10, perk: 'bonus',  styles: ['cyber'] },
    { id: 'quantum',   name: 'Quantum Exchange',   pay: 160, color: '#00b8d4', role: 'Quant Trader', kind: 'desk',    task: 14, strict: 8,  perk: 'bonus',  styles: ['cyber'] },
    { id: 'gallery',   name: 'Old Quarter Gallery', pay: 72, color: '#8e5b3a', role: 'Curator',     kind: 'desk',    task: 7,  strict: 25, perk: 'tips',   styles: ['oldtown'] },
    { id: 'museum',    name: 'Heritage Museum',    pay: 80, color: '#6b4f8a', role: 'Archivist',    kind: 'desk',    task: 9,  strict: 25, perk: 'meal',   styles: ['oldtown'] },
    { id: 'sawmill',   name: 'Timberline Sawmill', pay: 60, color: '#7a5a2a', role: 'Mill Hand',    kind: 'desk',    task: 6,  strict: 30, perk: 'hazard', styles: ['rural'] },
    { id: 'orion',     name: 'Orion Logistics',    pay: 80, color: '#2f9c78', role: 'Courier',      kind: 'courier', task: 0,  strict: 20, perk: 'fuel',   styles: ['generic', 'cyber', 'rural'] },
    { id: 'swift',     name: 'SwiftParcel',        pay: 68, color: '#e05a2a', role: 'Bike Courier', kind: 'courier', task: 0,  strict: 25, perk: 'tips',   styles: ['generic', 'oldtown'] },
    { id: 'citycab',   name: 'CityCab',            pay: 60, color: '#d9a800', role: 'Taxi Driver',  kind: 'taxi',    task: 0,  strict: 25, perk: 'fuel',   styles: ['cyber', 'generic', 'oldtown'] },
    { id: 'tours',     name: 'Old Town Tours',     pay: 60, color: '#c0392b', role: 'Tour Guide',   kind: 'guide',   task: 0,  strict: 30, perk: 'tips',   styles: ['oldtown'] },
    { id: 'coop',      name: 'Green Valley Co-op', pay: 6,  color: '#4f9a3a', role: 'Farm Hand',    kind: 'farm',    task: 0,  strict: 30, perk: 'meal',   styles: ['rural'] },
    // Central Air pilots fly real aircraft from the Central City International crew apron (see the pilot section).
    // pay = coins per 1000 km of route flown, on a safe landing at the destination; no branches (styles: []).
    { id: 'centralair', name: 'Central Air',       pay: 7400, color: '#c0392b', role: 'Pilot',      kind: 'pilot',   task: 0,  strict: 45, perk: null,     styles: [] }
];
const MALL_NAMES = ['Skyline Galleria', 'Arcadia Plaza', 'Neon Bazaar', 'Meridian Mall', 'Aurora Centre', 'Grand Arcade', 'Vertex Mall', 'Crystal Court'];
const HOTEL_NAMES = ['Grand Meridian', 'The Aurora', 'Skyline Suites', 'Hotel Lumen', 'The Regent', 'Hotel Vantage', 'Starlight Hotel'];
const INN_NAMES = ['The Crooked Lantern', 'Old Bell Inn', 'The Gilded Goose', 'Kings Arms', 'The Willow Inn', 'Miller\'s Rest'];
const FUEL_BRANDS = ['VOLT', 'PETROX', 'NOVA', 'SUNOIL'];
// Things for sale. heal = % of max health restored, speed = seconds of +25% move speed, fuel = litres put in your car,
// souvenir = one collectable per city (all 8 pays a bonus), xp = score. Prices are multiplied by the city's price level.
const WORLD_ITEMS = {
    sandwich: { name: 'Sandwich', price: 8, heal: 35 },
    fruit:    { name: 'Fruit basket', price: 14, heal: 60 },
    drink:    { name: 'Energy drink', price: 10, speed: 60 },
    fuelcan:  { name: 'Fuel can (20 L)', price: 25, fuel: 20 },
    souvenir: { name: 'Souvenir', price: 60, souvenir: true },
    postcard: { name: 'Postcard', price: 3, xp: 60 },
    coffee:   { name: 'Coffee', price: 6, heal: 15, speed: 30 },
    meal:     { name: 'Hot meal', price: 22, heal: 100 },
    noodles:  { name: 'Neon noodles', price: 12, heal: 50, speed: 20 },
    pastry:   { name: 'Pastry', price: 5, heal: 20 },
    skewer:   { name: 'Street skewer', price: 4, heal: 20 },
    lemonade: { name: 'Lemonade', price: 3, heal: 10, speed: 20 },
    craft:    { name: 'Handmade trinket', price: 18, xp: 250 },
    // ---- round 4: a lot more to buy. pu = [powerup, seconds] (fov = wider view, forceField = shield, reload, damage, healthRegen, bulletSpeed)
    sushi:     { name: 'Sushi platter', price: 26, heal: 80, ic: '🍣' },
    pizza:     { name: 'Pizza slice', price: 7, heal: 30, ic: '🍕' },
    burger:    { name: 'Burger & fries', price: 11, heal: 45, ic: '🍔' },
    soda:      { name: 'Fizzy soda', price: 3, speed: 15, ic: '🥤' },
    bubbletea: { name: 'Bubble tea', price: 7, heal: 10, speed: 45, ic: '🧋' },
    icecream:  { name: 'Ice-cream cone', price: 5, heal: 15, speed: 15, ic: '🍦' },
    sundae:    { name: 'Triple sundae', price: 12, heal: 35, speed: 30, ic: '🍨' },
    donut:     { name: 'Glazed doughnut', price: 3, heal: 12, ic: '🍩' },
    taco:      { name: 'Street tacos', price: 9, heal: 40, ic: '🌮' },
    bandage:   { name: 'Bandages', price: 12, heal: 40, ic: '🩹' },
    vitamins:  { name: 'Vitamins', price: 20, pu: ['healthRegen', 120], ic: '💊' },
    medkit:    { name: 'First-aid kit', price: 45, heal: 100, pu: ['healthRegen', 60], ic: '⛑' },
    binoculars:{ name: 'Binoculars', price: 90, pu: ['fov', 180], ic: '🔭' },
    headphones:{ name: 'Noise-cancelling headphones', price: 140, xp: 900, ic: '🎧' },
    phone:     { name: 'New smartphone', price: 420, xp: 3200, ic: '📱' },
    drone:     { name: 'Camera drone', price: 650, pu: ['fov', 600], xp: 1500, ic: '🛸' },
    console:   { name: 'Games console', price: 380, xp: 2900, ic: '🎮' },
    sunglasses:{ name: 'Designer sunglasses', price: 60, xp: 380, ic: '🕶' },
    jacket:    { name: 'Armoured leather jacket', price: 160, pu: ['forceField', 60], ic: '🧥' },
    sneakers:  { name: 'Running shoes', price: 120, speed: 300, ic: '👟' },
    handbag:   { name: 'Luxury handbag', price: 520, xp: 4000, ic: '👜' },
    ring:      { name: 'Silver ring', price: 250, xp: 1800, ic: '💍' },
    watch:     { name: 'Gold watch', price: 900, xp: 7000, ic: '⌚' },
    diamond:   { name: 'Diamond necklace', price: 3000, xp: 26000, ic: '💎' },
    perfume:   { name: 'Perfume', price: 85, xp: 650, ic: '🧴' },
    novel:     { name: 'Paperback novel', price: 9, xp: 90, ic: '📕' },
    guidebook: { name: 'City guidebook', price: 15, xp: 150, ic: '🗺' },
    manual:    { name: 'Tank tactics manual', price: 120, pu: ['reload', 120], ic: '📘' },
    comic:     { name: 'Comic book', price: 6, xp: 60, ic: '📗' },
    bouquet:   { name: 'Bouquet of roses', price: 25, xp: 220, ic: '💐' },
    potplant:  { name: 'Potted cactus', price: 18, xp: 160, ic: '🌵' },
    toytank:   { name: 'Toy tank', price: 30, xp: 260, ic: '🧸' },
    puzzle:    { name: 'Jigsaw puzzle', price: 14, xp: 120, ic: '🧩' },
    kite:      { name: 'Kite', price: 22, speed: 60, xp: 80, ic: '🪁' },
    sportsdrink:{ name: 'Sports drink', price: 6, speed: 60, heal: 10, ic: '🧃' },
    gloves:    { name: 'Training gloves', price: 110, pu: ['damage', 90], ic: '🥊' },
    scope:     { name: 'Target scope', price: 140, pu: ['bulletSpeed', 120], ic: '🎯' },
    vinyl:     { name: 'Vinyl record', price: 28, xp: 260, ic: '💿' },
    guitar:    { name: 'Electric guitar', price: 480, xp: 3700, ic: '🎸' },
    pettreats: { name: 'Pet treats', price: 6, xp: 50, ic: '🦴' },
    goldfish:  { name: 'Goldfish', price: 35, xp: 330, ic: '🐠' },
    puppy:     { name: 'Plush puppy', price: 55, xp: 480, ic: '🐶' },
    jerrycan:  { name: 'Jerry can (40 L)', price: 46, fuel: 40, ic: '⛽' },
    toolkit:   { name: 'Repair kit', price: 60, heal: 100, pu: ['forceField', 15], ic: '🧰' },
    cocktail:  { name: 'Signature cocktail', price: 18, xp: 140, speed: 20, ic: '🍸' },
    mocktail:  { name: 'Virgin mojito', price: 8, heal: 15, speed: 20, ic: '🍹' },
    champagne: { name: 'Champagne', price: 60, xp: 500, ic: '🍾' },
    popcorn:   { name: 'Popcorn', price: 6, heal: 15, ic: '🍿' },
    candy:     { name: 'Pick & mix', price: 4, heal: 8, speed: 20, ic: '🍬' },
    cheese:    { name: 'Artisan cheese', price: 16, heal: 50, ic: '🧀' },
    wine:      { name: 'Bottle of wine', price: 30, xp: 240, ic: '🍷' },
    // regional specialities: only sold in their own culture's food shops and stalls
    brisket:      { name: 'Smokehouse brisket', price: 14, heal: 60, ic: '🍖', cult: 'west' },
    peachpie:     { name: 'Prairie peach pie', price: 6, heal: 25, speed: 20, ic: '🥧', cult: 'west' },
    neonbao:      { name: 'Neon bao bun', price: 8, heal: 35, ic: '🥟', cult: 'central' },
    synthshake:   { name: 'Synth-berry shake', price: 6, speed: 40, ic: '🥤', cult: 'central' },
    saffronrice:  { name: 'Saffron rice pan', price: 13, heal: 55, ic: '🥘', cult: 'sun' },
    orangepastry: { name: 'Orange-blossom pastry', price: 5, heal: 20, speed: 15, ic: '🥐', cult: 'sun' },
    coconutfish:  { name: 'Coconut fish parcel', price: 12, heal: 55, ic: '🐟', cult: 'isles' },
    ricecake:     { name: 'Blossom rice cake', price: 4, heal: 15, speed: 20, ic: '🍡', cult: 'isles' }
};
const SHOP_KINDS = {
    grocery:  { name: 'Grocery', items: ['sandwich', 'fruit', 'drink', 'fuelcan'] },
    souvenir: { name: 'Souvenirs', items: ['souvenir', 'postcard', 'craft'] },
    cafe:     { name: 'Café', items: ['coffee', 'meal', 'pastry'] },
    noodle:   { name: 'Noodle Bar', items: ['noodles', 'drink'] },
    bakery:   { name: 'Bakery', items: ['pastry', 'coffee', 'sandwich'] },
    general:  { name: 'General Store', items: ['sandwich', 'fruit', 'fuelcan', 'lemonade'] },
    pharmacy:    { name: 'Pharmacy', items: ['bandage', 'vitamins', 'medkit', 'drink'], ic: '💊' },
    electronics: { name: 'Electronics', items: ['binoculars', 'headphones', 'phone', 'drone', 'console'], ic: '📱' },
    fashion:     { name: 'Fashion Boutique', items: ['sunglasses', 'jacket', 'sneakers', 'handbag'], ic: '👗' },
    jewelry:     { name: 'Jeweller', items: ['ring', 'watch', 'diamond'], ic: '💎' },
    perfume:     { name: 'Perfumery', items: ['perfume', 'bouquet'], ic: '🧴' },
    books:       { name: 'Bookshop', items: ['novel', 'guidebook', 'comic', 'manual', 'coffee'], ic: '📚' },
    florist:     { name: 'Florist', items: ['bouquet', 'potplant'], ic: '💐' },
    toys:        { name: 'Toy Store', items: ['toytank', 'puzzle', 'kite', 'puppy'], ic: '🧸' },
    sports:      { name: 'Sports Store', items: ['sportsdrink', 'sneakers', 'gloves', 'scope'], ic: '⚽' },
    music:       { name: 'Music Store', items: ['vinyl', 'headphones', 'guitar'], ic: '🎵' },
    games:       { name: 'Game Store', items: ['console', 'comic', 'candy'], ic: '🎮' },
    pets:        { name: 'Pet Shop', items: ['pettreats', 'goldfish', 'puppy'], ic: '🐾' },
    sushi:       { name: 'Sushi Bar', items: ['sushi', 'soda'], ic: '🍣' },
    pizza:       { name: 'Pizzeria', items: ['pizza', 'soda', 'icecream'], ic: '🍕' },
    burger:      { name: 'Burger Joint', items: ['burger', 'soda', 'sundae'], ic: '🍔' },
    tacos:       { name: 'Taqueria', items: ['taco', 'soda'], ic: '🌮' },
    bubbletea:   { name: 'Bubble Tea', items: ['bubbletea', 'donut'], ic: '🧋' },
    icecream:    { name: 'Gelato', items: ['icecream', 'sundae'], ic: '🍦' },
    donut:       { name: 'Doughnut Shop', items: ['donut', 'coffee'], ic: '🍩' },
    candy:       { name: 'Sweet Shop', items: ['candy', 'popcorn', 'lemonade'], ic: '🍬' },
    deli:        { name: 'Deli & Wine', items: ['cheese', 'wine', 'sandwich'], ic: '🧀' },
    hardware:    { name: 'Hardware & Auto', items: ['jerrycan', 'toolkit', 'fuelcan'], ic: '🧰' },
    bar:         { name: 'Cocktail Bar', items: ['cocktail', 'mocktail', 'champagne'], ic: '🍸' },
    cinema:      { name: 'Cinema Kiosk', items: ['popcorn', 'soda', 'candy'], ic: '🍿' }
};
for (const [k, v] of Object.entries(SHOP_KINDS)) if (!v.ic) v.ic = { grocery: '🛒', souvenir: '🎁', cafe: '☕', noodle: '🍜', bakery: '🥐', general: '🏪' }[k] || '🛍';
const STALL_KINDS = {
    food:   { name: 'Food stall', items: ['skewer', 'lemonade'] },
    noodle: { name: 'Night-market noodles', items: ['noodles', 'skewer', 'drink'] },
    craft:  { name: 'Craft stall', items: ['craft', 'souvenir', 'pastry'] },
    farm:   { name: 'Farm stand', items: ['fruit', 'lemonade'] }
};

function wRng(seed) {
    let a = seed >>> 0;
    return function () {
        a |= 0; a = a + 0x6D2B79F5 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}
function wHash(seed, a, b) {
    let n = (seed ^ Math.imul((a + 0x9e3779b1) | 0, 374761393) ^ Math.imul((b + 0x85ebca6b) | 0, 668265263)) >>> 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
// Road class from the line index: every 6th line is an avenue, other even lines streets, odd lines lanes.
// Which stretch of a line actually exists is decided by the blocks it borders (see buildCityLayout).
function lineClass(k) { return k % 6 === 0 ? 'avenue' : k % 2 === 0 ? 'street' : 'lane'; }

// Car-park bay positions. Shared by the server (parking / dealership) and the
// client (painted lines), so both always agree.
function lotBays(lot) {
    const BW = 54, BD = 96, pad = 8, out = [];
    const cols = Math.max(1, Math.floor((lot.w - 2 * pad) / BW));
    const x0 = lot.x + (lot.w - cols * BW) / 2;
    const rows = [];
    if (lot.h >= BD + 2 * pad) rows.push({ y: lot.y + pad, a: -Math.PI / 2 });
    if (lot.h >= BD * 2 + 40) rows.push({ y: lot.y + lot.h - pad - BD, a: Math.PI / 2 });
    if (lot.h >= BD * 4 + 160) {
        rows.push({ y: lot.y + lot.h / 2 - BD, a: -Math.PI / 2 });
        rows.push({ y: lot.y + lot.h / 2, a: Math.PI / 2 });
    }
    for (const r of rows) for (let c = 0; c < cols; c++) out.push({ x: x0 + BW * (c + 0.5), y: r.y + BD / 2, a: r.a });
    return out;
}

// Organic city outline: radius multiplier f(angle) built from a few seeded harmonics (no two cities alike).
function cityShape(seed) {
    const r = wRng((seed ^ 0x5eed1e) >>> 0);
    const H = [[1, 0.04 + r() * 0.07], [2, 0.08 + r() * 0.09], [3, 0.05 + r() * 0.06], [4, 0.02 + r() * 0.04], [5, 0.01 + r() * 0.03], [7, r() * 0.03]].map(([n, a]) => [n, a, r() * Math.PI * 2]);
    const arms = [0, 1, 2, 3].map(i => [i * Math.PI / 2, 0.05 + r() * 0.2]);          // suburbs sprawl out along the main avenues
    return th => {
        let f = 1; for (const [n, a, p] of H) f += a * Math.sin(n * th + p);
        for (const [ax, a] of arms) { const c = Math.cos(th - ax); if (c > 0) f += a * c ** 30; }
        return Math.max(0.6, Math.min(1.5, f));
    };
}
// Makes a boolean grid orthogonally convex (every row and column is one unbroken run), so that each
// road line borders one continuous stretch of blocks and can be stored as a single segment.
function orthoConvex(g, N) {
    for (let changed = true; changed;) {
        changed = false;
        for (let j = 0; j < N; j++) { let a = -1, b = -1; for (let i = 0; i < N; i++) if (g[i + j * N]) { if (a < 0) a = i; b = i; } for (let i = a + 1; i < b; i++) if (!g[i + j * N]) { g[i + j * N] = 1; changed = true; } }
        for (let i = 0; i < N; i++) { let a = -1, b = -1; for (let j = 0; j < N; j++) if (g[i + j * N]) { if (a < 0) a = j; b = j; } for (let j = a + 1; j < b; j++) if (!g[i + j * N]) { g[i + j * N] = 1; changed = true; } }
    }
}

// One city, built directly in world coordinates around (city.cx, city.cy).
//   1. A macro grid of 3600-unit cells (6 road lines) is classified by the organic distance nd = d / R(angle):
//      developed (nd < 1), rural fringe (farms / forest) or empty land. One rural cell becomes the airport.
//   2. Developed macro cells split into 1200-unit cells; the core near the centre splits again into 600-unit cells.
//   3. Every road line exists exactly along the cells it borders, so roads never cross a block and every
//      block is enclosed by roads – the same guarantees as before, without the square outline.
function buildCityLayout(seed, city, idx) {
    const CX = city.cx, CY = city.cy, S = W_S, R0 = city.size, home = !!city.home;
    const shape = cityShape(seed), ndRel = (dx, dy) => Math.hypot(dx, dy) / (R0 * shape(Math.atan2(dy, dx)));
    const ndAt = (x, y) => ndRel(x - CX, y - CY);
    const L = {
        seed, roads: [], junctions: [], blocks: [], buildings: [], props: [], lots: [], fields: [], pcars: [],
        colliders: [], houses: [], works: [], bank: null, dealer: null, spawn: { x: CX + 300, y: CY + 470 }, airport: null,
        nid: (idx + 1) * 1000000, rv: {}, rh: {}
    };
    const nid = () => L.nid++;
    const style = city.style || 'generic';
    const RURAL = style === 'rural' ? (R0 > 15000 * W_SCALE ? 1.9 : 1.45) : home ? 1.3 : 1.24, CORE = { cyber: 0.34, oldtown: 0.28, rural: 0.12 }[style] || 0.2;

    // ---- 1. macro cells -----------------------------------------------------------------------------
    const M = Math.ceil(R0 * 1.36 * RURAL / 3600) + 1, MN = 2 * M;         // macro index I in [-M, M)
    const mIdx = (I, J) => (I + M) + (J + M) * MN;
    const all = new Uint8Array(MN * MN), dev = new Uint8Array(MN * MN);
    for (let I = -M; I < M; I++) for (let J = -M; J < M; J++) {
        const d = ndRel((I + 0.5) * 3600, (J + 0.5) * 3600);
        const mx0 = CX + I * 3600 - 200, my0 = CY + J * 3600 - 200;       // never build into the sea
        if (mx0 < W_LAND.x0 + 600 || my0 < W_LAND.y0 + 600 || mx0 + 4000 > W_LAND.x1 - 600 || my0 + 4000 > W_LAND.y1 - 600) continue;
        if (d < RURAL) all[mIdx(I, J)] = 1;
        if (d < 1) dev[mIdx(I, J)] = 1;
    }
    for (let I = -1; I <= 0; I++) for (let J = -1; J <= 0; J++) { dev[mIdx(I, J)] = 1; all[mIdx(I, J)] = 1; }
    orthoConvex(all, MN); orthoConvex(dev, MN);
    for (let i = 0; i < dev.length; i++) if (dev[i]) all[i] = 1;
    orthoConvex(all, MN);
    // ---- airport: a 2x2 block of macro cells (2x1 for small towns) next to the developed area, closest to a seeded bearing
    // Central City International is the mega hub: a 4x3 block (14 km x 11 km) with three terminals and two parallel runways.
    const prefA = wHash(seed, 4242, 17) * Math.PI * 2, apBig = !(city.style === 'rural' || city.size < 24000), apMega = (AP_DESIGNS[city.id] || {}).kind === 'mega';
    let air = null, airScore = Infinity;
    for (const [fw, fh] of apMega ? [[4, 3], [3, 4], [3, 3], [2, 2]] : apBig ? [[2, 2], [2, 1], [1, 1]] : [[2, 1], [1, 1]]) {
        for (let I = -M + 1; I < M - fw; I++) for (let J = -M + 1; J < M - fh; J++) {
            let ok = true, touch = false;
            for (let a = 0; a < fw && ok; a++) for (let b = 0; b < fh; b++) { const k = mIdx(I + a, J + b); if (!all[k] || dev[k]) { ok = false; break; } }
            if (!ok) continue;
            for (let a = -1; a <= fw && !touch; a++) for (let b = -1; b <= fh; b++) { if ((a < 0 || a >= fw) === (b < 0 || b >= fh)) continue; if (dev[mIdx(I + a, J + b)]) { touch = true; break; } }
            if (!touch) continue;
            const mx = (I + fw / 2) * 3600, my = (J + fh / 2) * 3600;
            let da = Math.abs(Math.atan2(my, mx) - prefA) % (Math.PI * 2); if (da > Math.PI) da = Math.PI * 2 - da;
            const sc = ndRel(mx, my) + da * 0.45;
            if (sc < airScore) { airScore = sc; air = { I, J, fw, fh }; }
        }
        if (air) break;
    }
    const inAir = (I, J) => air && I >= air.I && I < air.I + air.fw && J >= air.J && J < air.J + air.fh;
    // ---- 2. cell list ---------------------------------------------------------------------------------
    // core 1200-cells (index i2 = 3I + a): nd < CORE, plus the landmark cells around the centre
    const N2 = MN * 3, c2 = (i, j) => (i + 3 * M) + (j + 3 * M) * N2, core = new Uint8Array(N2 * N2);
    for (let i = -3 * M; i < 3 * M; i++) for (let j = -3 * M; j < 3 * M; j++) {
        if (!dev[mIdx(Math.floor(i / 3), Math.floor(j / 3))]) continue;
        if (ndRel((i + 0.5) * 1200, (j + 0.5) * 1200) < CORE) core[c2(i, j)] = 1;
    }
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 0; j++) core[c2(i, j)] = 1;
    orthoConvex(core, N2);
    const cells = [];                                                        // [k0, m0, k1, m1, kind, zone]
    for (let I = -M; I < M; I++) for (let J = -M; J < M; J++) {
        const k = mIdx(I, J); if (!all[k]) continue;
        if (inAir(I, J)) { if (I === air.I && J === air.J) cells.push([6 * I, 6 * J, 6 * (I + air.fw), 6 * (J + air.fh), 'airport', 3]); continue; }
        if (!dev[k]) { cells.push([6 * I, 6 * J, 6 * I + 6, 6 * J + 6, 'rural', 3]); continue; }
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) {
            const i2 = 3 * I + a, j2 = 3 * J + b;
            if (core[c2(i2, j2)]) { for (let p = 0; p < 2; p++) for (let q = 0; q < 2; q++) cells.push([2 * i2 + p, 2 * j2 + q, 2 * i2 + p + 1, 2 * j2 + q + 1, 'core', 0]); }
            else cells.push([2 * i2, 2 * j2, 2 * i2 + 2, 2 * j2 + 2, 'mid', ndRel((i2 + 0.5) * 1200, (j2 + 0.5) * 1200) < 0.5 ? 1 : 2]);
        }
    }
    // ---- 3. roads: each line spans exactly the cells it borders ----------------------------------------
    const ext = { v: new Map(), h: new Map() };
    // a line can be split into several stretches (the airport's big block leaves a hole in the lines that cross it)
    const grow = (ax, k, a, b) => { const m = ext[ax]; let e = m.get(k); if (!e) m.set(k, e = []); e.push([a, b]); };
    for (const [k0, m0, k1, m1] of cells) { grow('v', k0, m0, m1); grow('v', k1, m0, m1); grow('h', m0, k0, k1); grow('h', m1, k0, k1); }
    const spans = list => { list.sort((p, q) => p[0] - q[0]); const out = []; for (const [a, b] of list) { const t = out[out.length - 1]; if (t && a <= t[1]) t[1] = Math.max(t[1], b); else out.push([a, b]); } return out; };
    for (const axis of ['v', 'h']) for (const [k, lo, hi] of [...ext[axis]].sort((p, q) => p[0] - q[0]).flatMap(([k, list]) => spans(list).map(([a, b]) => [k, a, b]))) {
        const cls = lineClass(k), rc = ROAD_CLASSES[cls];
        const road = { a: axis, k, p: (axis === 'v' ? CX : CY) + k * S, c: cls[0], hw: rc.hw, ln: rc.lanes, e: (hi - lo) * S / 2, o: (axis === 'v' ? CY : CX) + (lo + hi) * S / 2 };
        if (style === 'cyber') road.st = 'neon'; else if (style === 'oldtown' && cls !== 'avenue') road.st = 'cobble'; else if (style === 'rural' && cls !== 'avenue') road.st = 'dirt';
        L.roads.push(road); const map = axis === 'v' ? L.rv : L.rh; if (!map[k]) map[k] = road;
    }
    for (const v of L.roads) {
        if (v.a !== 'v') continue;
        for (const h of L.roads) {
            if (h.a !== 'h') continue;
            if (Math.abs(h.p - v.o) > v.e + 1 || Math.abs(v.p - h.o) > h.e + 1) continue;
            L.junctions.push({
                id: nid(), x: v.p, y: h.p,
                n: h.p > v.o - v.e + 1 ? v.hw : 0, s: h.p < v.o + v.e - 1 ? v.hw : 0,
                w: v.p > h.o - h.e + 1 ? h.hw : 0, e: v.p < h.o + h.e - 1 ? h.hw : 0, hv: v.hw, hh: h.hw
            });
        }
    }

    // ---- helpers to add content -----------------------------------------------------
    const rectCol = (x, y, w, h) => L.colliders.push({ t: 0, x, y, w, h });
    const circCol = (x, y, r) => L.colliders.push({ t: 1, x, y, r });
    function addBuilding(kind, x, y, w, h, extra) {
        const b = Object.assign({ id: nid(), k: kind, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }, extra || {});
        if (!b.door) b.door = { dir: 'S' };
        const d = b.door;
        if (d.dir === 'S') { d.x = b.x + b.w / 2; d.y = b.y + b.h; }
        else if (d.dir === 'N') { d.x = b.x + b.w / 2; d.y = b.y; }
        else if (d.dir === 'E') { d.x = b.x + b.w; d.y = b.y + b.h / 2; }
        else { d.x = b.x; d.y = b.y + b.h / 2; }
        d.x = Math.round(d.x); d.y = Math.round(d.y);
        L.buildings.push(b); rectCol(b.x, b.y, b.w, b.h);
        return b;
    }
    const addTree = (x, y, v, r = 9) => { const t = { k: 'tree', t: 1, x: Math.round(x), y: Math.round(y), v: v | 0, r }; L.props.push(t); L.colliders.push(t); };   // a tree is its own collider
    const addBench = (x, y, horiz = true) => { const w = horiz ? 56 : 20, h = horiz ? 20 : 56, b = { k: 'bench', t: 0, x: Math.round(x - w / 2), y: Math.round(y - h / 2), w, h }; L.props.push(b); L.colliders.push(b); };
    const addLamp = (x, y) => { const l = { k: 'lamp', t: 1, x: Math.round(x), y: Math.round(y), r: 5 }; L.props.push(l); L.colliders.push(l); };   // props double as their own colliders
    const addDeco = (k, x, y, w, h, extra) => L.props.push(Object.assign({ k, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }, extra || {}));
    function addLot(x, y, w, h, dealer) {
        const lot = { id: nid(), x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), dealer: !!dealer };
        L.lots.push(lot); return lot;
    }
    function fillLotWithCars(lot, rng, fill) {
        const bays = lotBays(lot); lot.bays = bays.length;
        if (lot.dealer) return;
        for (let i = 0; i < bays.length; i++) {
            if (rng() > fill) continue;
            const b = bays[i], vert = Math.abs(Math.sin(b.a)) > 0.5;
            L.pcars.push({ x: Math.round(b.x), y: Math.round(b.y), a: b.a, c: Math.floor(rng() * 8), t: rng() < 0.2 ? 1 : 0 });
            rectCol(b.x - (vert ? 15 : 30), b.y - (vert ? 30 : 15), vert ? 30 : 60, vert ? 60 : 30);
        }
    }
    function addField(x, y, w, h, kind, crop, target) {
        const f = { id: nid(), x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), kind, crop, target };
        L.fields.push(f); return f;
    }
    // Lamp posts sit on the pavement ring, away from every building (buildings are inset).
    function cornerLamps(B) {
        const o = W_SW / 2;
        addLamp(B.x + o, B.y + o); addLamp(B.x + B.w - o, B.y + o);
        addLamp(B.x + o, B.y + B.h - o); addLamp(B.x + B.w - o, B.y + B.h - o);
        addLamp(B.x + B.w / 2, B.y + o); addLamp(B.x + B.w / 2, B.y + B.h - o);
        addLamp(B.x + o, B.y + B.h / 2); addLamp(B.x + B.w - o, B.y + B.h / 2);
        if (wHash(seed, Math.round(B.x), Math.round(B.y)) < 0.55) { const ax = Math.round(B.x + B.w * 0.27), ay = Math.round(B.y + 6), atm = { k: 'atm', t: 0, x: ax, y: ay, w: 26, h: 14 }; L.props.push(atm); L.colliders.push(atm); }
    }
    const inset = (r, d) => ({ x: r.x + d, y: r.y + d, w: r.w - 2 * d, h: r.h - 2 * d });

    const localCos = W_COMPANIES.filter(c => c.styles.includes(style) && c.kind !== 'farm' && !['gallery', 'museum', 'sawmill'].includes(c.id));
    function companyFor(b) { return localCos[Math.floor(wHash(seed, b.id, 77) * localCos.length)]; }
    function makeWork(b, id) { const co = id ? W_COMPANIES.find(c => c.id === id) : companyFor(b); b.work = co.id; b.sign = co.name; b.col = co.color; L.works.push(b); }

    // ---- per-zone block generators ---------------------------------------------------
    function parkBlock(B, rng, big) {
        const Lr = inset(B, W_SW);
        L.blocks[L.blocks.length - 1].g = 'park';
        // Trees on a jittered grid, benches at fixed path-side slots: no two can overlap.
        const step = big ? 150 : 110, margin = 36;
        const nx = Math.max(1, Math.floor((Lr.w - 2 * margin) / step)), ny = Math.max(1, Math.floor((Lr.h - 2 * margin) / step));
        const cx = Lr.x + Lr.w / 2, cy = Lr.y + Lr.h / 2;
        for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
            const px = Lr.x + margin + (i + 0.5) * (Lr.w - 2 * margin) / nx, py = Lr.y + margin + (j + 0.5) * (Lr.h - 2 * margin) / ny;
            if (Math.abs(px - cx) < 46 || Math.abs(py - cy) < 46) continue;          // keep the two paths clear
            if (rng() < 0.42) continue;
            addTree(px + (rng() - 0.5) * 20, py + (rng() - 0.5) * 20, Math.floor(rng() * 8));
        }
        addDeco('path', Lr.x, cy - 17, Lr.w, 34); addDeco('path', cx - 17, Lr.y, 34, Lr.h);
        addDeco('fountain', cx - 36, cy - 36, 72, 72); circCol(cx, cy, 36);
        const q = Math.min(Lr.w, Lr.h) * 0.27;
        addBench(cx - q, cy - 30, true); addBench(cx + q, cy + 30, true);
        addBench(cx - 30, cy - q, false); addBench(cx + 30, cy + q, false);
    }
    function towerBlock(B, rng, lowrise) {
        const Lr = inset(B, W_SW + 12);
        const w = Lr.w * (0.74 + rng() * 0.2), h = Lr.h * (0.74 + rng() * 0.2);
        const x = Lr.x + (Lr.w - w) * (0.3 + rng() * 0.4), y = Lr.y + (Lr.h - h) * (0.3 + rng() * 0.4);
        const b = addBuilding('tower', x, y, w, h, {
            s: Math.floor(rng() * 9999), f: lowrise ? 5 + Math.floor(rng() * 6) : 12 + Math.floor(rng() * 26),
            t: Math.floor(rng() * 6), r: Math.floor(rng() * 4)
        });
        if (rng() < (lowrise ? 0.28 : 0.5)) makeWork(b);
        cornerLamps(B);
    }
    function twinBlock(B, rng) {
        const Lr = inset(B, W_SW + 12), gap = 34, horiz = Lr.w >= Lr.h;
        for (let i = 0; i < 2; i++) {
            const w = horiz ? (Lr.w - gap) / 2 : Lr.w, h = horiz ? Lr.h : (Lr.h - gap) / 2;
            const x = horiz ? Lr.x + i * (w + gap) : Lr.x, y = horiz ? Lr.y : Lr.y + i * (h + gap);
            const iw = w * (0.8 + rng() * 0.15), ih = h * (0.8 + rng() * 0.15);
            const b = addBuilding('mid', x + (w - iw) / 2, y + (h - ih) / 2, iw, ih, { s: Math.floor(rng() * 9999), f: 6 + Math.floor(rng() * 8), t: Math.floor(rng() * 6), r: Math.floor(rng() * 4) });
            if (rng() < 0.3) makeWork(b);
        }
        cornerLamps(B);
    }
    function shopsBlock(B, rng) {
        const Lr = inset(B, W_SW + 8), n = Math.max(2, Math.floor(Lr.w / 130)), sw = Lr.w / n, sh = Math.min(150, Lr.h * 0.42);
        for (let i = 0; i < n; i++) addBuilding('shop', Lr.x + i * sw + 6, Lr.y, sw - 12, sh, { s: Math.floor(rng() * 9999), t: Math.floor(rng() * 6), aw: Math.floor(rng() * 6), shop: pickShop(rng) });
        const ty = Lr.y + sh + 60;
        for (let i = 0; i < n; i++) if (ty + 30 < Lr.y + Lr.h) addTree(Lr.x + i * sw + sw / 2, ty + 20 + (i % 2) * 40, i + 1);
        if (ty + 90 < Lr.y + Lr.h) addBench(Lr.x + Lr.w / 2, Lr.y + Lr.h - 40, true);
        cornerLamps(B);
    }
    function carparkBlock(B, rng, dealer) {
        const Lr = inset(B, W_SW);
        const lot = addLot(Lr.x, Lr.y, Lr.w, Lr.h, dealer);
        fillLotWithCars(lot, rng, 0.55);
        cornerLamps(B);
        return lot;
    }
    function midriseBlock(B, rng) {
        const Lr = inset(B, W_SW + 14), gap = 60;
        const nx = Lr.w > 800 ? 2 : 1, ny = Lr.h > 800 ? 2 : 1, cw = (Lr.w - gap * (nx - 1)) / nx, ch = (Lr.h - gap * (ny - 1)) / ny;
        for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
            const w = cw * (0.62 + rng() * 0.25), h = ch * (0.62 + rng() * 0.25);
            const b = addBuilding('mid', Lr.x + i * (cw + gap) + (cw - w) / 2, Lr.y + j * (ch + gap) + (ch - h) / 2, w, h,
                { s: Math.floor(rng() * 9999), f: 5 + Math.floor(rng() * 10), t: Math.floor(rng() * 6), r: Math.floor(rng() * 4) });
            if (rng() < 0.3) makeWork(b);
        }
        cornerLamps(B);
    }
    function aptBlock(B, rng) {
        const Lr = inset(B, W_SW + 14), rows = 3, gap = 46, rh = (Lr.h - gap * (rows - 1)) / rows;
        for (let j = 0; j < rows; j++) {
            const w = Lr.w * (0.7 + rng() * 0.2), x = Lr.x + (Lr.w - w) * rng();
            addBuilding('apt', x, Lr.y + j * (rh + gap), w, rh * 0.78, { s: Math.floor(rng() * 9999), f: 4 + Math.floor(rng() * 5), t: Math.floor(rng() * 6) });
            const ty = Lr.y + j * (rh + gap) + rh * 0.78 + 22;
            for (let i = 0; i < 4; i++) if (rng() < 0.7) addTree(Lr.x + 60 + i * (Lr.w - 120) / 3, ty, i + j, 8);
        }
        cornerLamps(B);
    }
    function mallBlock(B, rng) {
        const Lr = inset(B, W_SW + 8), bh = Lr.h * 0.5;
        addBuilding('mall', Lr.x + 20, Lr.y, Lr.w - 40, bh - 16, { s: Math.floor(rng() * 9999), t: Math.floor(rng() * 6) });
        const lot = addLot(Lr.x, Lr.y + bh + 30, Lr.w, Lr.h - bh - 30, false);
        fillLotWithCars(lot, rng, 0.5);
        cornerLamps(B);
    }
    function housingBlock(B, rng, bz) {
        const Lr = inset(B, W_SW), depth = 300;
        const n = Math.max(3, Math.floor(Lr.w / 190)), lw = Lr.w / n;
        const D = ndAt(B.x + B.w / 2, B.y + B.h / 2);
        const basePrice = D < 0.62 ? 30000 : D < 0.82 ? 17000 : 10000;
        for (const north of [true, false]) {
            const ly0 = north ? Lr.y : Lr.y + Lr.h - depth;
            for (let i = 0; i < n; i++) {
                const lx = Lr.x + i * lw;
                const hw = 92 + Math.floor(rng() * 38), hh = 76 + Math.floor(rng() * 26);
                const room = lw - hw - 28;
                const hx = lx + 14 + rng() * Math.max(0, room);
                const hy = north ? ly0 + 38 : ly0 + depth - 38 - hh;
                const tier = hw * hh > 11400 ? 2 : hw * hh > 8800 ? 1 : 0;
                const hid = 'h' + L.nid;                    // stable: derived from generation order
                const b = addBuilding('house', hx, hy, hw, hh, {
                    s: Math.floor(rng() * 9999), t: Math.floor(rng() * 6), r: Math.floor(rng() * 6),
                    door: { dir: north ? 'N' : 'S' }, tier, price: Math.round(basePrice * (0.85 + tier * 0.25) / 500) * 500,
                    gar: rng() > 0.42, por: rng() > 0.35, fen: rng() > 0.55, hid, lot: [Math.round(lx), Math.round(ly0), Math.round(lw), depth]
                });
                L.houses.push(b);
                // Back-garden tree: placed in the band behind the house, so it cannot touch the house.
                const by0 = north ? hy + hh + 46 : ly0 + 22, by1 = north ? ly0 + depth - 22 : hy - 46;
                if (by1 - by0 > 30 && rng() < 0.7) addTree(lx + 24 + rng() * (lw - 48), by0 + 20 + rng() * Math.max(0, by1 - by0 - 40), Math.floor(rng() * 8), 8);
            }
        }
        // Green strip between the two rows: playground bench + trees on fixed slots.
        const gy0 = Lr.y + depth + 24, gy1 = Lr.y + Lr.h - depth - 24;
        if (gy1 - gy0 > 80) {
            const cy = (gy0 + gy1) / 2;
            addDeco('path', Lr.x + 20, cy - 14, Lr.w - 40, 28);
            for (let i = 0; i < n; i++) {
                const tx = Lr.x + (i + 0.5) * lw;
                if (rng() < 0.75) addTree(tx, gy0 + 22 + rng() * 20, i, 8);
                if (rng() < 0.75) addTree(tx + lw * 0.25, gy1 - 22 - rng() * 20, i + 3, 8);
            }
            addBench(Lr.x + Lr.w * 0.3, cy - 34, true); addBench(Lr.x + Lr.w * 0.7, cy + 34, true);
        }
        for (const x of [B.x + 13, B.x + B.w - 13]) for (const y of [B.y + 13, B.y + B.h / 2, B.y + B.h - 13]) addLamp(x, y);
    }
    function allotmentBlock(B, rng) {
        const Lr = inset(B, W_SW + 14), gap = 28;
        const fw = (Lr.w - gap) / 2, fh = (Lr.h - gap) / 2;
        for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) addField(Lr.x + i * (fw + gap), Lr.y + j * (fh + gap), fw, fh, 'farm', Math.floor(rng() * 5), 12);
    }
    function shopStripBlock(B, rng) {
        const Lr = inset(B, W_SW + 8), n = Math.floor(Lr.w / 150), sw = Lr.w / n;
        for (let i = 0; i < n; i++) addBuilding('shop', Lr.x + i * sw + 6, Lr.y + 10, sw - 12, 110, { s: Math.floor(rng() * 9999), t: Math.floor(rng() * 6), aw: Math.floor(rng() * 6), shop: pickShop(rng) });
        const lot = addLot(Lr.x, Lr.y + 150, Lr.w, Math.min(300, Lr.h - 150), false);
        fillLotWithCars(lot, rng, 0.4);
        const rest = Lr.h - 150 - Math.min(300, Lr.h - 150);
        if (rest > 120) for (let i = 0; i < 6; i++) addTree(Lr.x + (i + 0.5) * Lr.w / 6, Lr.y + Lr.h - 60, i, 8);
        cornerLamps(B);
    }
    function schoolBlock(B, rng) {
        const Lr = inset(B, W_SW + 14);
        addBuilding('school', Lr.x, Lr.y, Lr.w, 220, { s: Math.floor(rng() * 9999), t: 2 });
        addField(Lr.x + 40, Lr.y + 280, Lr.w - 80, Lr.h - 480, 'pitch', 0, 0);
        const lot = addLot(Lr.x + Lr.w * 0.25, Lr.y + Lr.h - 150, Lr.w * 0.5, 140, false);
        fillLotWithCars(lot, rng, 0.35);
        cornerLamps(B);
    }
    function farmBlock(B, rng, nx, ny, kind) {
        L.blocks[L.blocks.length - 1].g = 'farm';
        const tw = B.w / nx, th = B.h / ny, homeI = Math.floor(rng() * nx), homeJ = Math.floor(rng() * ny);
        for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
            const tx = B.x + i * tw, ty = B.y + j * th;
            if (i === homeI && j === homeJ) {
                // farmstead: every element has its own fixed slot inside the tile
                const hx = tx + 70, hy = ty + 90;
                const house = addBuilding('farmhouse', hx, hy, 150, 110, { s: Math.floor(rng() * 9999), t: Math.floor(rng() * 5), r: Math.floor(rng() * 6), door: { dir: 'S' }, tier: 0, price: 6500, hid: 'h' + L.nid, lot: [Math.round(tx + 40), Math.round(ty + 50), 230, 260], por: true });
                L.houses.push(house);
                const barn = addBuilding('barn', tx + 330, ty + 90, 250, 170, { s: Math.floor(rng() * 9999), door: { dir: 'S' } });
                if (style === 'rural' && rng() < 0.45) makeWork(barn, 'coop');
                addDeco('silo', tx + 640, ty + 110, 84, 84); circCol(tx + 682, ty + 152, 42);
                addDeco('yard', tx + 40, ty + 290, 700, 130);
                for (let q = 0; q < 6; q++) addTree(tx + 70 + q * 120, ty + 470 + (q % 2) * 40, q, 9);
                addBuilding('shed', tx + 120, ty + 330, 80, 60, { s: 1, door: { dir: 'S' } });
            } else {
                const f = addField(tx + 36, ty + 36, tw - 72, th - 72, kind, Math.floor(rng() * 5), 0);
                f.target = Math.max(10, Math.min(30, Math.round(f.w * f.h / 60000)));
            }
        }
    }
    function forestBlock(B, rng, density) {
        L.blocks[L.blocks.length - 1].g = 'forest';
        const step = 175, nx = Math.floor((B.w - 60) / step), ny = Math.floor((B.h - 60) / step);
        let mill = null;
        if (style === 'rural' && rng() < 0.4) {                       // a sawmill in the woods
            mill = { x: B.x + 70, y: B.y + 70, w: 460, h: 260 };
            makeWork(addBuilding('mill', mill.x, mill.y, mill.w, mill.h, { s: Math.floor(rng() * 9999), door: { dir: 'S' } }), 'sawmill');
            addDeco('yard', mill.x - 20, mill.y + mill.h + 10, mill.w + 40, 160);
        }
        for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
            if (rng() > density) continue;
            const tx = B.x + 40 + (i + 0.5) * step, ty = B.y + 40 + (j + 0.5) * step;
            if (mill && tx < mill.x + mill.w + 90 && ty < mill.y + mill.h + 230) continue;
            addTree(B.x + 40 + (i + 0.5) * step + (rng() - 0.5) * 60, B.y + 40 + (j + 0.5) * step + (rng() - 0.5) * 60, Math.floor(rng() * 8), 10);
        }
    }


    // ---- city-style blocks ------------------------------------------------------------------------------------
    // shops: every shop sells something; what kind depends on the city's character
    const SHOP_MIX = {
        cyber: ['grocery', 'noodle', 'souvenir', 'cafe', 'electronics', 'sushi', 'bubbletea', 'games', 'pharmacy', 'fashion', 'bar', 'tacos', 'noodle', 'grocery'],
        oldtown: ['souvenir', 'bakery', 'cafe', 'souvenir', 'grocery', 'books', 'florist', 'deli', 'icecream', 'jewelry', 'music', 'perfume'],
        rural: ['general', 'general', 'hardware', 'bakery', 'pharmacy'],
        generic: ['grocery', 'cafe', 'souvenir', 'grocery', 'pizza', 'burger', 'pharmacy', 'hardware', 'books', 'pets', 'toys', 'sports', 'donut', 'florist', 'bakery'] };
    const pickShop = rng => { const m = SHOP_MIX[style] || SHOP_MIX.generic; return m[Math.floor(rng() * m.length)]; };
    const addStall = (x, y, sk, col) => { const s = { k: 'stall', x: Math.round(x), y: Math.round(y), w: 64, h: 40, sk, col: col | 0, id: nid() }; L.props.push(s); rectCol(s.x, s.y, s.w, s.h); return s; };
    const addHolo = (x, y, txt, col) => { L.props.push({ k: 'holo', x: Math.round(x), y: Math.round(y), w: 12, h: 12, txt, col }); circCol(x + 6, y + 6, 7); };
    const HOLO_TXT = ['NEON CORE', 'QUANTUM EX', 'SYNTH-MART', 'ZERO DAY', 'HYPERLOOP', 'NOODLE 24/7', 'CHROME', 'DATA HAVEN'];
    const HOLO_COL = ['#ff2bd6', '#00e5ff', '#9dff00', '#ffb000', '#7a5cff'];
    // the financial core gets supertalls: setback tiers, a spire and 250-400 floors (decided by a hash, so the rng stream is untouched)
    function supertall(b) {
        const d = Math.hypot(b.x + b.w / 2 - CX, b.y + b.h / 2 - CY) / R0, hsh = wHash(seed ^ 0x51a7, b.x | 0, b.y | 0);
        if (d < 0.14 ? hsh < 0.7 : d < 0.3 ? hsh < 0.22 : hsh < 0.03) { b.f = 250 + Math.floor(wHash(seed ^ 0x2f, b.y | 0, b.x | 0) * 150); b.st = 1; }
    }
    function cyberTowerBlock(B, rng) {
        const Lr = inset(B, W_SW + 12);
        if (rng() < 0.38 && Lr.w > 300) {
            const gap = 40, w = (Lr.w - gap) / 2;
            for (let i = 0; i < 2; i++) { const bw = w * (0.8 + rng() * 0.15), bh = Lr.h * (0.75 + rng() * 0.2); const b = addBuilding('tower', Lr.x + i * (w + gap) + (w - bw) / 2, Lr.y + (Lr.h - bh) / 2, bw, bh, { s: Math.floor(rng() * 9999), f: 70 + Math.floor(rng() * 90), t: Math.floor(rng() * 6), r: Math.floor(rng() * 4) }); supertall(b); if (rng() < 0.45) makeWork(b); }
        } else {
            const w = Lr.w * (0.72 + rng() * 0.2), h = Lr.h * (0.72 + rng() * 0.2);
            const b = addBuilding('tower', Lr.x + (Lr.w - w) * (0.3 + rng() * 0.4), Lr.y + (Lr.h - h) * (0.3 + rng() * 0.4), w, h, { s: Math.floor(rng() * 9999), f: 100 + Math.floor(rng() * 120), t: Math.floor(rng() * 6), r: Math.floor(rng() * 4) });
            supertall(b); if (rng() < 0.6) makeWork(b);
        }
        addHolo(B.x + 6, B.y + B.h - 18, HOLO_TXT[Math.floor(rng() * HOLO_TXT.length)], HOLO_COL[Math.floor(rng() * HOLO_COL.length)]);
        cornerLamps(B);
    }
    // multi-level shopping mall: the inside has several floors joined by escalators, with shops on every floor
    function megaMallBlock(B, rng) {
        const Lr = inset(B, W_SW + 10), big = Lr.w > 700;
        const bw = Lr.w - 24, bh = Lr.h * (big ? 0.7 : 0.78);
        const sd = Math.floor(rng() * 9999), lr = rng(); addBuilding('megamall', Lr.x + 12, Lr.y + 6, bw, bh, { s: sd, lv: style === 'cyber' ? (big && lr > 0.3 ? 6 : 4 + Math.floor(lr * 2)) : 3 + Math.floor(lr * (big ? 4 : 2)), nm: MALL_NAMES[Math.floor(rng() * MALL_NAMES.length)] });
        const py = Lr.y + bh + 30;
        if (big) { const lot = addLot(Lr.x, py + 30, Lr.w, Lr.y + Lr.h - py - 30, false); fillLotWithCars(lot, rng, 0.6); }
        else for (let i = 0; i < 3; i++) addTree(Lr.x + Lr.w * (0.2 + i * 0.3), py + 20, i, 8);
        if (style === 'cyber') addHolo(B.x + B.w / 2 - 6, B.y + 6, HOLO_TXT[Math.floor(rng() * HOLO_TXT.length)], HOLO_COL[Math.floor(rng() * HOLO_COL.length)]);
        cornerLamps(B);
    }
    function hotelBlock(B, rng, kind) {
        const Lr = inset(B, W_SW + 14);
        if (kind === 'hotel') {
            const w = Lr.w * 0.66, h = Lr.h * 0.6;
            addBuilding('hotel', Lr.x + (Lr.w - w) / 2, Lr.y + 10, w, h, { s: Math.floor(rng() * 9999), f: 18 + Math.floor(rng() * 30), stars: style === 'cyber' ? 5 : 4, nm: HOTEL_NAMES[Math.floor(rng() * HOTEL_NAMES.length)] });
            addDeco('path', Lr.x + Lr.w / 2 - 30, Lr.y + 10 + h, 60, Lr.h - h - 10);
            for (let i = 0; i < 4; i++) addTree(Lr.x + 40 + i * (Lr.w - 80) / 3, Lr.y + Lr.h - 40, i, 8);
        } else {
            const w = Math.min(Lr.w * 0.7, 360), h = Math.min(Lr.h * 0.42, 200);
            addBuilding('inn', Lr.x + (Lr.w - w) / 2, Lr.y + Lr.h - h - 20, w, h, { s: Math.floor(rng() * 9999), r: Math.floor(rng() * 6), nm: INN_NAMES[Math.floor(rng() * INN_NAMES.length)], door: { dir: 'S' } });
            for (let i = 0; i < 6; i++) if (rng() < 0.8) addTree(Lr.x + 40 + rng() * (Lr.w - 80), Lr.y + 30 + rng() * Math.max(10, Lr.h - h - 110), i, 8);
            addBench(Lr.x + Lr.w / 2, Lr.y + 40, true);
        }
        cornerLamps(B);
    }
    // fuel station: canopy over three pump islands, a shop to pay / buy snacks, all open to drive through
    function fuelBlock(B, rng) {
        const Lr = inset(B, W_SW + 6);
        addDeco('pave', Lr.x, Lr.y, Lr.w, Lr.h);
        const cw = Math.min(Lr.w * 0.62, 420), ch = Math.min(Lr.h * 0.5, 220), cx = Lr.x + 30, cy = Lr.y + (Lr.h - ch) / 2;
        addFuelStation(cx, cy, cw, ch, Lr.x + 30 + cw + 40, Lr.y + 30, Lr.w - cw - 100, Lr.h - 60, 'S');
    }
    function addFuelStation(cx, cy, cw, ch, sx, sy, sw, sh, door) {
        addDeco('canopy', cx, cy, cw, ch, { brand: FUEL_BRANDS[Math.floor(wHash(seed, Math.round(cx), Math.round(cy)) * FUEL_BRANDS.length)] });
        const n = 3, step = cw / n;
        for (let i = 0; i < n; i++) { const px = cx + step * (i + 0.5) - 10, py = cy + ch / 2 - 34; L.props.push({ k: 'pump', x: Math.round(px), y: Math.round(py), w: 20, h: 68, id: nid() }); rectCol(px, py, 20, 68); }
        if (sw > 60 && sh > 60) addBuilding('shop', sx, sy, Math.min(sw, 260), Math.min(sh, 170), { s: 7, t: 2, aw: 1, shop: 'grocery', fuel: 1, door: { dir: door } });
    }
    // old town: terraced houses round a courtyard, with galleries and souvenir shops on the street
    function oldBlock(B, rng) {
        const Lr = inset(B, W_SW + 4), d = Math.min(118, Lr.h * 0.3), side = Math.min(118, Lr.w * 0.3);
        const unit = (x, y, w, h, dir) => {
            const r = rng(), extra = { s: Math.floor(rng() * 9999), f: 2 + Math.floor(rng() * 3), r: Math.floor(rng() * 6), door: { dir } };
            if (r < 0.04) { const b = addBuilding('gallery', x, y, w, h, extra); makeWork(b, rng() < 0.6 ? 'gallery' : 'museum'); b.attr = 1; }
            else if (r < 0.1) makeWork(addBuilding('old', x, y, w, h, extra));
            else if (r < 0.3) addBuilding('shop', x, y, w, h, Object.assign(extra, { old: 1, shop: pickShop(rng), aw: Math.floor(rng() * 6) }));
            else addBuilding('old', x, y, w, h, extra);
        };
        for (const north of [true, false]) {
            const n = Math.max(2, Math.floor(Lr.w / 130)), uw = Lr.w / n;
            for (let i = 0; i < n; i++) unit(Lr.x + i * uw + 3, north ? Lr.y : Lr.y + Lr.h - d, uw - 6, d, north ? 'N' : 'S');
        }
        const y0 = Lr.y + d + 24, y1 = Lr.y + Lr.h - d - 24;
        if (y1 - y0 > 90) for (const west of [true, false]) {
            const n = Math.max(1, Math.floor((y1 - y0) / 130)), uh = (y1 - y0) / n;
            for (let i = 0; i < n; i++) unit(west ? Lr.x : Lr.x + Lr.w - side, y0 + i * uh + 3, side, uh - 6, west ? 'W' : 'E');
        }
        const cx = Lr.x + Lr.w / 2, cy = Lr.y + Lr.h / 2;                  // courtyard
        if (Lr.w - 2 * side > 120 && y1 - y0 > 120) { addTree(cx - 40, cy, 3, 9); addTree(cx + 40, cy + 10, 5, 9); }
        for (const x of [B.x + 13, B.x + B.w - 13]) for (const y of [B.y + 13, B.y + B.h - 13]) addLamp(x, y);
    }
    // market square: rows of stalls round a fountain (old town craft market / cyberpunk night market)
    function marketBlock(B, rng) {
        L.blocks[L.blocks.length - 1].g = 'plaza';
        const Lr = inset(B, W_SW + 10), cx = Lr.x + Lr.w / 2, cy = Lr.y + Lr.h / 2;
        addDeco('fountain', cx - 36, cy - 36, 72, 72); circCol(cx, cy, 36);
        const sk = style === 'cyber' ? 'noodle' : style === 'oldtown' ? 'craft' : style === 'rural' ? 'farm' : 'food';
        const cols = Math.max(2, Math.floor(Lr.w / 120)), rows = Math.max(2, Math.floor(Lr.h / 130));
        for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
            const x = Lr.x + (i + 0.5) * Lr.w / cols - 32, y = Lr.y + (j + 0.5) * Lr.h / rows - 20;
            if (Math.abs(x + 32 - cx) < 110 && Math.abs(y + 20 - cy) < 90) continue;
            if (rng() < 0.75) addStall(x, y, rng() < 0.25 ? 'food' : sk, Math.floor(rng() * 6));
        }
        cornerLamps(B);
        if (style === 'cyber') addHolo(Lr.x + 10, Lr.y + 10, 'NIGHT MARKET', '#ff2bd6');
    }
    function cathedralBlock(B, rng) {
        const Lr = inset(B, W_SW + 20), w = Lr.w * 0.62, h = Lr.h * 0.8;
        const b = addBuilding('cathedral', Lr.x + (Lr.w - w) / 2, Lr.y + 6, w, h, { s: 21, door: { dir: 'S' }, nm: 'Cathedral of ' + city.name });
        b.attr = 1;
        for (let i = 0; i < 4; i++) addBench(Lr.x + 40 + i * (Lr.w - 80) / 3, Lr.y + Lr.h - 20, true);
        cornerLamps(B);
    }

    // ---- airport: runway(s), taxiways, apron with numbered stands, terminal, tower, hangars, car parks, hotel ---------
    // Laid out in a local frame (y grows from the runway towards the city), mirrored when the airport lies south of
    // the centre so the terminal always faces the city. Every airport has its own design (AP_DESIGNS): terminal plan
    // (linear, piers, satellite, curved, lodge, box), colours, tower, runway surface and a second runway or not.
    // Stands carry the parking heading and the push-back point, which the flight code uses for taxiing.
    function airportBlock(B, rng, termTop) {
        let D = AP_DESIGNS[city.id] || AP_DESIGNS.lakemont;
        if (D.kind === 'mega') { if (B.w > 9800 && B.h > 9800) return megaAirportBlock(B, rng, termTop, D); D = Object.assign({}, D, { kind: 'satellite' }); }
        const X0 = B.x + 20, W = B.w - 40, Y0 = B.y + 20, H = B.h - 40, cx = W / 2, big = H > 5000;
        const ry = (y, h = 0) => termTop ? Y0 + H - y - h : Y0 + y;
        const R = (x, y, w, h) => ({ x: Math.round(X0 + x), y: Math.round(ry(y, h)), w: Math.round(w), h: Math.round(h) });
        const P = (x, y) => ({ x: Math.round(X0 + x), y: Math.round(ry(y)) });
        const rws = [];                                                  // every runway rectangle, for pilots: touching down anywhere else is a crash
        const deco = (k, r, extra) => { if (k === 'runway') rws.push({ x: r.x, y: r.y, w: r.w, h: r.h, v: extra && extra.vert ? 1 : 0, nr: (extra && extra.nr) || '' }); return addDeco(k, r.x, r.y, r.w, r.h, extra); };
        const UP = termTop ? -Math.PI / 2 : Math.PI / 2;               // world heading of local +y (towards the terminal)
        const pal = { rc: D.roof, wc: D.wall, acc: D.acc, gl: D.glass, dk: D.kind, ap: city.id };
        const G = big ? { rwY: 1150, rwH: 230, tyY: 1760, tyH: 130, apY: 2020, termY: 4380, termH: 620 }
                      : { rwY: 560, rwH: 180, tyY: 1020, tyH: 110, apY: 1220, termY: 2320, termH: 420 };
        const rwX = 300, rwW = W - 600, endW = 560, endE = W - 560;
        if (D.rw2 === 'par' && big) { deco('runway', R(rwX + 400, 420, rwW - 800, 190), { code: city.code, surf: D.surf, nr: 'L', flip: termTop ? 1 : 0 }); for (const x of [rwX + 700, W - rwX - 700]) deco('taxiway', R(x - 60, 610, 120, G.rwY - 610)); }
        const rw = R(rwX, G.rwY, rwW, G.rwH);
        deco('runway', rw, { code: city.code, surf: D.surf, nr: D.rw2 === 'par' && big ? 'R' : '', flip: termTop ? 1 : 0 });
        if (D.rw2 === 'cross') deco('runway', R(W - 1250, 120, 200, G.tyY + G.tyH - 60), { code: '', surf: D.surf, vert: 1, flip: termTop ? 1 : 0 });
        deco('taxiway', R(endW - 60, G.tyY, endE - endW + 120, G.tyH), { surf: D.surf });
        for (const x of [endW, endE, W * 0.36, W * 0.64]) deco('taxiway', R(x - 60, G.rwY + G.rwH, 120, G.tyY - G.rwY - G.rwH), { surf: D.surf });
        // ---- terminal plan and stands ----
        const twoRemote = big && (D.kind === 'linear' || D.kind === 'satellite'), stands = [], apX0 = big ? (D.kind === 'curve' ? 1250 : 1700) : 300, apX1 = twoRemote ? W - 1700 : W - 300;
        const standRow = (x0, x1, y, sp, skip) => { for (let x = x0; x <= x1 + 1; x += sp) { if ((skip && skip(x)) || x < apX0 + 300 || x > apX1 - 300) continue; stands.push({ lx: x, ly: y - 360, a: UP, ox: x, oy: y - 900, ex: x, bridge: D.kind !== 'lodge' ? { lx: x - 170, ly: y, len: 230 } : null }); } };
        const termB = (x, w, y = G.termY, h = G.termH, k = 'terminal', extra = {}) => addBuilding(k, X0 + x, ry(y, h), w, h, Object.assign({ s: Math.floor(rng() * 9999), code: city.code, nm: D.nm, flip: termTop ? 1 : 0, bh: big ? 64 : 36 }, pal, extra));
        let term;
        const mainDoor = { door: { dir: termTop ? 'N' : 'S' } };
        if (D.kind === 'linear') {
            const tw = Math.min(W - 2400, 4600); term = termB(cx - tw / 2, tw, G.termY, G.termH, 'terminal', mainDoor);
            standRow(cx - tw / 2 + 330, cx + tw / 2 - 330, G.termY, 660);
        } else if (D.kind === 'piers') {
            const tw = 3900; term = termB(cx - tw / 2, tw, G.termY, G.termH, 'terminal', mainDoor);
            for (const px of [cx - 1800, cx, cx + 1800]) {
                termB(px - 90, 180, G.termY - 1500, 1500, 'pier', { bh: 30 });
                for (let j = 0; j < 2; j++) for (const sd of [-1, 1]) { const y = G.termY - 380 - j * 700; stands.push({ lx: px + sd * 430, ly: y, a: sd < 0 ? 0 : Math.PI, ox: px + sd * 760, oy: y, ex: px + sd * 760, bridge: { lx: px + sd * 90, ly: y - 120, len: 200, side: sd } }); }
            }
            standRow(cx + 2950, apX1 - 400, G.termY, 660); standRow(apX0 + 400, cx - 2950, G.termY, 660);
        } else if (D.kind === 'satellite') {
            const tw = Math.min(W - 2600, 4400), sx = cx + 150; term = termB(cx - tw / 2, tw, G.termY, G.termH, 'terminal', mainDoor);
            termB(sx - 800, 1600, 2780, 460, 'satellite', { bh: 40 });
            addDeco('tunnel', X0 + sx - 40, ry(3240, G.termY - 3240), 80, G.termY - 3240);
            standRow(cx - tw / 2 + 330, cx + tw / 2 - 330, G.termY, 660, x => Math.abs(x - sx) < 1150);
            standRow(sx - 660, sx + 660, 2780, 660);
        } else if (D.kind === 'curve') {
            const segW = 1200; let first = null;
            for (let i = -1.5; i <= 1.5; i++) {
                const dy = -Math.round(i * i * 110), x = cx + 150 + i * (segW + 20) - segW / 2, b = termB(x, segW, G.termY + dy, G.termH, 'terminal', i === -0.5 ? mainDoor : { door: { dir: termTop ? 'N' : 'S' }, part: 1 });
                if (i === -0.5) first = b;
                standRow(x + 300, x + segW - 300, G.termY + dy, 600);
            }
            term = first;
        } else {                                                          // small towns: a lodge or a glass box, stairs instead of bridges
            const tw = D.kind === 'lodge' ? 1100 : 1500; term = termB(cx - tw / 2, tw, G.termY, G.termH, 'terminal', mainDoor);
            standRow(cx - 930, cx + 930, G.termY, 620);
        }
        if (big) for (const y of [2560, 3220, 3880]) stands.push({ lx: 800, ly: y, a: Math.PI, ox: 1330, oy: y, ex: 1330, bridge: null, remote: 1 });   // remote stands, by bus
        if (twoRemote) for (const y of [2560, 3220, 3880]) stands.push({ lx: W - 800, ly: y, a: 0, ox: W - 1330, oy: y, ex: W - 1330, bridge: null, remote: 1 });
        stands.sort((p, q) => p.lx - q.lx || p.ly - q.ly);
        if (big) deco('apron', R(250, 2150, 1250, 2100), { flip: termTop ? 1 : 0, surf: 'concrete', stands: [] });
        if (twoRemote) deco('apron', R(W - 1500, 2150, 1250, 2100), { flip: termTop ? 1 : 0, surf: 'concrete', stands: [] });
        deco('apron', R(apX0, G.apY, apX1 - apX0, G.termY - G.apY), { flip: termTop ? 1 : 0, surf: D.surf === 'turf' || D.surf === 'gravel' ? 'concrete' : D.surf,
            stands: stands.map((s, i) => { const p = P(s.lx, s.ly); return [p.x, p.y, +s.a.toFixed(3), i + 1]; }) });
        for (const s of stands) if (s.bridge) { const b = s.bridge, p = P(b.lx, b.ly); addDeco('jetbridge', p.x - 40, p.y - 40, 80, 80, { a: s.bridge.side ? (s.bridge.side < 0 ? Math.PI : 0) : -UP, len: b.len }); }
        // ---- landside ----
        const ly = G.termY + G.termH;
        addDeco('curb', X0 + cx - Math.min(W * 0.36, 2600), ry(ly + 30, 170), Math.min(W * 0.72, 5200), 170);
        deco('path', R(cx - 70, ly + 200, 140, H - ly - 200));
        if (big) {
            for (const lx of [cx - 2200, cx - 1450, cx + 650, cx + 1400]) { const r = R(lx, ly + 300, 640, 760); const lot = addLot(r.x, r.y, r.w, r.h, false); fillLotWithCars(lot, rng, 0.5); }
            addBuilding('hotel', X0 + Math.min(W - 900, cx + 2300), ry(ly + 260, 700), 640, 700, { s: Math.floor(rng() * 9999), f: 14 + Math.floor(rng() * 10), stars: 4, nm: D.nm.split(' ')[0] + ' Airport Hotel' });
            addBuilding('hangar', X0 + 200, ry(ly + 260, 700), 950, 700, { door: { dir: termTop ? 'S' : 'N' }, s: Math.floor(rng() * 9999), lbl: 'MAINTENANCE' });
            if (H - ly > 1950) addBuilding('hangar', X0 + 200, ry(ly + 1060, 760), 950, 760, { door: { dir: termTop ? 'S' : 'N' }, s: Math.floor(rng() * 9999), lbl: 'CARGO' });
            for (let i = 0; i < 4; i++) addDeco('fueltank', X0 + W - 520 + (i % 2) * 240, ry(ly + 1400 + Math.floor(i / 2) * 240), 0, 0, { r: 95 });
        } else {
            for (const lx of [cx - 1000, cx + 200]) { const r = R(lx, ly + 250, 800, Math.min(480, H - ly - 320)); if (r.h > 200) { const lot = addLot(r.x, r.y, r.w, r.h, false); fillLotWithCars(lot, rng, 0.35); } }
            addBuilding('hangar', X0 + (W > 5000 ? 400 : 120), ry(G.apY + 80, 520), 700, 520, { door: { dir: termTop ? 'N' : 'S' }, s: Math.floor(rng() * 9999), lbl: 'HANGAR' });
        }
        const tw = D.tower, tH = { needle: 260, cyl: 170, square: 150, stone: 120, adobe: 110, pagoda: 160, lattice: 140, beacon: 70 }[tw] || 150, tS = tw === 'beacon' ? 70 : 130;
        addBuilding('ctower', X0 + Math.max(120, cx - Math.min(W * 0.36, 2600) - 300), ry(ly + 40, tS), tS, tS, { s: 3, ts: tw, bh: tH, wc: D.wall, acc: D.acc });
        const offRw = p => !rws.some(r => p.x > r.x - 120 && p.x < r.x + r.w + 120 && p.y > r.y - 120 && p.y < r.y + r.h + 120);   // never a tree on a runway
        for (let i = 0; i < 26; i++) { const p = P(80 + rng() * (W - 160), 40 + rng() * (G.rwY - 120)); if (offRw(p)) addTree(p.x, p.y, Math.floor(rng() * 8), 9); }
        for (let i = 0; i < 10; i++) { const p = P(rng() < 0.5 ? 60 + rng() * 200 : W - 260 + rng() * 200, ly + 150 + rng() * Math.max(100, H - ly - 300)); addTree(p.x, p.y, Math.floor(rng() * 8), 9); }
        const st = stands.map((s, i) => { const p = P(s.lx, s.ly), o = P(s.ox, s.oy); return { x: p.x, y: p.y, a: +s.a.toFixed(4), ox: o.x, oy: o.y, ex: Math.round(X0 + (s.ex ?? s.ox)), g: i + 1, remote: s.remote || 0 }; });
        const off = P(cx + 260, ly + 110);
        L.airport = {
            city: city.id, name: D.nm, code: city.code, x0: rw.x, x1: rw.x + rw.w, ry: P(0, G.rwY + G.rwH / 2).y, ty: P(0, G.tyY + G.tyH / 2).y,
            endW: Math.round(X0 + endW), endE: Math.round(X0 + endE), stands: st, sb: { x: st[0].x, y: st[0].y }, off, big: big ? 1 : 0, design: D.kind,
            door: { x: term.door.x, y: term.door.y }, term: { id: term.id, x: term.x, y: term.y, w: term.w, h: term.h, dir: term.door.dir }, flip: termTop ? 1 : 0,
            terms: [{ id: term.id, n: 1, x: term.x, y: term.y, w: term.w, h: term.h, dir: term.door.dir, door: { x: term.door.x, y: term.door.y }, label: 'Terminal' }],
            rws, blk: { x: Math.round(B.x), y: Math.round(B.y), w: Math.round(B.w), h: Math.round(B.h) }, crew: []
        };
    }

    // ---- the mega hub (Central City International): two parallel runways, three terminals (T1 linear, T2 with two
    // piers, T3 curved), remote stands, the Central Air crew apron and Flight Operations building, hotel, hangars, cargo.
    // Same local frame as airportBlock (y grows from the runways towards the city, mirrored when termTop).
    function megaAirportBlock(B, rng, termTop, D) {
        const X0 = B.x + 20, W = B.w - 40, Y0 = B.y + 20, H = B.h - 40, cx = W / 2, flip = termTop ? 1 : 0;
        const ry = (y, h = 0) => termTop ? Y0 + H - y - h : Y0 + y;
        const R = (x, y, w, h) => ({ x: Math.round(X0 + x), y: Math.round(ry(y, h)), w: Math.round(w), h: Math.round(h) });
        const P = (x, y) => ({ x: Math.round(X0 + x), y: Math.round(ry(y)) });
        const rws = [];
        const deco = (k, r, extra) => { if (k === 'runway') rws.push({ x: r.x, y: r.y, w: r.w, h: r.h, v: extra && extra.vert ? 1 : 0, nr: (extra && extra.nr) || '' }); return addDeco(k, r.x, r.y, r.w, r.h, extra); };
        const UP = termTop ? -Math.PI / 2 : Math.PI / 2, surf = D.surf;
        const pal = { rc: D.roof, wc: D.wall, acc: D.acc, gl: D.glass, dk: 'linear', ap: city.id };
        const G = { rwLY: 380, rwLH: 220, rwY: 1250, rwH: 260, tyY: 1900, tyH: 140, apY: 2100, termY: 5000, termH: 760 };
        const rwX = 450, rwW = W - 900, endW = 700, endE = W - 700;
        // ---- airside: runway 09L/27R (outer), 09R/27L (main, used by the timetable), connectors, parallel taxiway ----
        deco('runway', R(rwX + 500, G.rwLY, rwW - 1000, G.rwLH), { code: city.code, surf, nr: 'L', flip });
        const rw = R(rwX, G.rwY, rwW, G.rwH);
        deco('runway', rw, { code: city.code, surf, nr: 'R', flip });
        for (const x of [rwX + 800, W * 0.3, W * 0.5, W * 0.7, W - rwX - 800]) deco('taxiway', R(x - 60, G.rwLY + G.rwLH, 120, G.rwY - G.rwLY - G.rwLH), { surf });
        deco('taxiway', R(endW - 60, G.tyY, endE - endW + 120, G.tyH), { surf });
        for (const x of [endW, endE, W * 0.25, W * 0.42, W * 0.58, W * 0.75]) deco('taxiway', R(x - 60, G.rwY + G.rwH, 120, G.tyY - G.rwY - G.rwH), { surf });
        // ---- terminals and stands ----
        const stands = [], apX0 = 1700, apX1 = W - 1700, gap = 450, tw2 = 3600, tw1 = Math.max(2000, cx - tw2 / 2 - gap - apX0);
        const termB = (x, w, y, h, k, extra) => addBuilding(k, X0 + x, ry(y, h), w, h, Object.assign({ s: Math.floor(rng() * 9999), code: city.code, nm: D.nm, flip, bh: 64 }, pal, extra));
        const standRow = (x0, x1, y, sp, t) => { for (let x = x0; x <= x1 + 1; x += sp) { if (x < apX0 + 300 || x > apX1 - 300) continue; stands.push({ lx: x, ly: y - 360, a: UP, ox: x, oy: y - 900, ex: x, t, bridge: { lx: x - 170, ly: y, len: 230 } }); } };
        const door = () => ({ door: { dir: termTop ? 'N' : 'S' } });
        const T1x = apX0, T2x = cx - tw2 / 2, T3x = cx + tw2 / 2 + gap;
        const t1 = termB(T1x, tw1, G.termY, G.termH, 'terminal', Object.assign(door(), { tn: 'TERMINAL 1', tno: 1, dk: 'linear' }));
        const t2 = termB(T2x, tw2, G.termY, G.termH, 'terminal', Object.assign(door(), { tn: 'TERMINAL 2', tno: 2, dk: 'piers' }));
        const t3 = termB(T3x, tw1, G.termY, G.termH, 'terminal', Object.assign(door(), { tn: 'TERMINAL 3', tno: 3, dk: 'curve' }));
        standRow(T1x + 330, T1x + tw1 - 330, G.termY, 660, 1);
        standRow(T3x + 330, T3x + tw1 - 330, G.termY, 660, 3);
        for (const px of [cx - 1000, cx + 1000]) {                            // Terminal 2: two piers, four stands on each
            termB(px - 90, 180, G.termY - 1500, 1500, 'pier', { bh: 30 });
            for (let j = 0; j < 2; j++) for (const sd of [-1, 1]) { const y = G.termY - 380 - j * 700; stands.push({ lx: px + sd * 430, ly: y, a: sd < 0 ? 0 : Math.PI, ox: px + sd * 760, oy: y, ex: px + sd * 760, t: 2, bridge: { lx: px + sd * 90, ly: y - 120, len: 200, side: sd } }); }
        }
        for (const y of [2560, 3220, 3880]) stands.push({ lx: 800, ly: y, a: Math.PI, ox: 1330, oy: y, ex: 1330, bridge: null, remote: 1, t: 0 });   // remote stands, by bus
        stands.sort((p, q) => p.lx - q.lx || p.ly - q.ly);
        // the Central Air crew apron (east): aircraft for Central Air pilots, nose towards the taxiway, never used by the timetable
        const crew = [2650, 3300, 3950].map((y, i) => { const p = P(W - 1000, y); return { x: p.x, y: p.y, a: +flAng(UP + Math.PI).toFixed(4), g: 'C' + (i + 1) }; });
        deco('apron', R(250, 2150, 1300, 2150), { flip, surf: 'concrete', stands: [] });
        deco('apron', R(W - 1550, 2150, 1300, 2150), { flip, surf: 'concrete', stands: crew.map(c => [c.x, c.y, c.a, c.g]) });
        deco('apron', R(apX0, G.apY, apX1 - apX0, G.termY - G.apY), { flip, surf, stands: stands.map((s, i) => { const p = P(s.lx, s.ly); return [p.x, p.y, +s.a.toFixed(3), i + 1]; }) });
        for (const s of stands) if (s.bridge) { const b = s.bridge, p = P(b.lx, b.ly); addDeco('jetbridge', p.x - 40, p.y - 40, 80, 80, { a: b.side ? (b.side < 0 ? Math.PI : 0) : -UP, len: b.len }); }
        // ---- landside: kerbs, car parks, tower, hotel, Flight Ops, hangars, cargo, fuel farm ----
        const ly = G.termY + G.termH;
        for (const [tx, tw] of [[T1x, tw1], [T2x, tw2], [T3x, tw1]]) {
            addDeco('curb', X0 + tx - 60, ry(ly + 30, 170), tw + 120, 170);
            for (const lx of [tx + 150, tx + tw - 790]) { const r = R(lx, ly + 330, 640, 760); fillLotWithCars(addLot(r.x, r.y, r.w, r.h, false), rng, 0.55); }
        }
        deco('path', R(cx - 70, ly + 200, 140, H - ly - 200));
        for (const lx of [cx - 2600, cx - 1700, cx + 1000, cx + 1900]) { const r = R(lx, ly + 1350, 700, 900); fillLotWithCars(addLot(r.x, r.y, r.w, r.h, false), rng, 0.4); }   // long stay
        addBuilding('ctower', X0 + T2x - gap / 2 - 70, ry(G.termY + 160, 140), 140, 140, { s: 3, ts: D.tower, bh: 290, wc: D.wall, acc: D.acc });
        addBuilding('hotel', X0 + cx + 160, ry(ly + 1300, 760), 700, 760, { s: Math.floor(rng() * 9999), f: 22, stars: 5, nm: 'Central Skyport Hotel' });
        addBuilding('hotel', X0 + cx - 860, ry(ly + 1300, 640), 600, 640, { s: Math.floor(rng() * 9999), f: 12, stars: 3, nm: 'Runway Inn Express' });
        const ops = addBuilding('mid', X0 + W - 1500, ry(ly + 380, 640), 920, 640, { s: Math.floor(rng() * 9999), f: 9, t: 2, door: { dir: termTop ? 'N' : 'S' } });
        makeWork(ops, 'centralair'); ops.sign = 'Central Air · Flight Ops'; ops.ops = 1;
        { const r = R(W - 1500, ly + 1150, 920, 520); fillLotWithCars(addLot(r.x, r.y, r.w, r.h, false), rng, 0.6); }   // crew car park
        addBuilding('hangar', X0 + 200, ry(ly + 260, 700), 1150, 700, { door: { dir: termTop ? 'S' : 'N' }, s: Math.floor(rng() * 9999), lbl: 'CENTRAL AIR MAINTENANCE' });
        addBuilding('hangar', X0 + 200, ry(ly + 1100, 760), 1150, 760, { door: { dir: termTop ? 'S' : 'N' }, s: Math.floor(rng() * 9999), lbl: 'CARGO' });
        addBuilding('hangar', X0 + 200, ry(ly + 2000, 760), 1150, 760, { door: { dir: termTop ? 'S' : 'N' }, s: Math.floor(rng() * 9999), lbl: 'CARGO 2' });
        for (let i = 0; i < 6; i++) addDeco('fueltank', X0 + W - 560 + (i % 2) * 260, ry(ly + 1900 + Math.floor(i / 2) * 260), 0, 0, { r: 105 });
        for (let i = 0; i < 40; i++) { const p = P(80 + rng() * (W - 160), 30 + rng() * 260); if (!rws.some(r => p.x > r.x - 120 && p.x < r.x + r.w + 120 && p.y > r.y - 120 && p.y < r.y + r.h + 120)) addTree(p.x, p.y, Math.floor(rng() * 8), 9); }
        for (let i = 0; i < 24; i++) { const p = P(rng() < 0.5 ? 60 + rng() * 120 : W - 180 + rng() * 120, ly + 150 + rng() * Math.max(100, H - ly - 300)); addTree(p.x, p.y, Math.floor(rng() * 8), 9); }
        const st = stands.map((s, i) => { const p = P(s.lx, s.ly), o = P(s.ox, s.oy); return { x: p.x, y: p.y, a: +s.a.toFixed(4), ox: o.x, oy: o.y, ex: Math.round(X0 + (s.ex ?? s.ox)), g: i + 1, remote: s.remote || 0, t: s.t || 0 }; });
        const off = P(cx + 260, ly + 110), T = b => ({ id: b.id, n: b.tno, x: b.x, y: b.y, w: b.w, h: b.h, dir: b.door.dir, door: { x: b.door.x, y: b.door.y }, label: 'Terminal ' + b.tno });
        L.airport = {
            city: city.id, name: D.nm, code: city.code, x0: rw.x, x1: rw.x + rw.w, ry: P(0, G.rwY + G.rwH / 2).y, ty: P(0, G.tyY + G.tyH / 2).y,
            endW: Math.round(X0 + endW), endE: Math.round(X0 + endE), stands: st, sb: { x: st[0].x, y: st[0].y }, off, big: 1, mega: 1, design: 'mega',
            door: { x: t2.door.x, y: t2.door.y }, term: { id: t1.id, x: t1.x, y: t1.y, w: t1.w, h: t1.h, dir: t1.door.dir }, flip,
            terms: [T(t1), T(t2), T(t3)], rws, crew, ops: { id: ops.id, door: { x: ops.door.x, y: ops.door.y } },
            blk: { x: Math.round(B.x), y: Math.round(B.y), w: Math.round(B.w), h: Math.round(B.h) }
        };
    }

    // ---- per-cell content --------------------------------------------------------------------------------------
    const hwAt = (axis, k) => (axis === 'v' ? L.rv[k] : L.rh[k]).hw;
    function cell(k0, m0, k1, m1, sizeKind, zone) {
        const x = CX + k0 * S + hwAt('v', k0), y = CY + m0 * S + hwAt('h', m0);
        const w = (k1 - k0) * S - hwAt('v', k0) - hwAt('v', k1), h = (m1 - m0) * S - hwAt('h', m0) - hwAt('h', m1);
        const B = { x, y, w, h };
        const rng = wRng(Math.floor(wHash(seed, k0 * 131 + 7, m0 * 197 + 3) * 4294967296));
        const blk = { id: nid(), x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), z: zone, g: zone === 3 ? 'grass' : 'pav', sw: zone === 3 ? 0 : W_SW };
        L.blocks.push(blk);
        if (sizeKind === 'airport') { blk.g = 'airport'; airportBlock(B, rng, m0 >= 0); return; }
        const r = rng();
        if (sizeKind === 'core') {
            // landmarks at fixed cells around the central avenue crossing
            const key = k0 + ',' + m0;
            if (key === '0,0') {                                       // central plaza (spawn)
                if (style === 'oldtown') marketBlock(B, rng); else parkBlock(B, rng, false);
                blk.g = 'plaza';
                L.spawn = { x: Math.round(B.x + B.w / 2), y: Math.round(B.y + B.h - 52) };
                return;
            }
            if (home && key === '-1,0') { const Lr = inset(B, W_SW + 10); L.bank = addBuilding('bank', Lr.x, Lr.y + 8, Lr.w, Lr.h - 16, { door: { dir: 'S' }, s: 11 }); cornerLamps(B); return; }
            if (home && key === '1,0') { const Lr = inset(B, W_SW + 10); L.dealer = addBuilding('dealer', Lr.x, Lr.y + 8, Lr.w, Lr.h * 0.62, { door: { dir: 'S' }, s: 12 }); const lot = addLot(Lr.x, Lr.y + 8 + Lr.h * 0.62 + 24, Lr.w, Lr.h - Lr.h * 0.62 - 40, true); lot.showroom = true; cornerLamps(B); return; }
            if (home && key === '2,0') { L.dealerLot = carparkBlock(B, rng, true); return; }
            if (key === '0,-1') { if (style === 'oldtown') cathedralBlock(B, rng); else { const Lr = inset(B, W_SW + 12); addBuilding('hall', Lr.x, Lr.y + 20, Lr.w, Lr.h - 40, { door: { dir: 'S' }, s: 13 }); cornerLamps(B); } return; }
            if (key === '1,1') { hotelBlock(B, rng, style === 'oldtown' || style === 'rural' ? 'inn' : 'hotel'); return; }
            if (key === '-1,1') { if (style === 'rural') shopStripBlock(B, rng); else if (style === 'cyber') marketBlock(B, rng); else fuelBlock(B, rng); return; }
            if (key === '0,1' || key === '-1,-1') { carparkBlock(B, rng, false); return; }
            if (key === '1,-1') { if (style === 'cyber') megaMallBlock(B, rng); else parkBlock(B, rng, false); return; }
            if (style === 'cyber') {
                if (r < 0.5) cyberTowerBlock(B, rng); else if (r < 0.62) megaMallBlock(B, rng); else if (r < 0.7) twinBlock(B, rng);
                else if (r < 0.77) carparkBlock(B, rng, false); else if (r < 0.83) marketBlock(B, rng); else if (r < 0.91) shopsBlock(B, rng); else if (r < 0.96) hotelBlock(B, rng, 'hotel'); else parkBlock(B, rng, false);
            } else if (style === 'oldtown') {
                if (r < 0.58) oldBlock(B, rng); else if (r < 0.7) marketBlock(B, rng); else if (r < 0.8) parkBlock(B, rng, false); else if (r < 0.88) hotelBlock(B, rng, 'inn'); else if (r < 0.95) shopsBlock(B, rng); else carparkBlock(B, rng, false);
            } else if (style === 'rural') {
                if (r < 0.35) shopStripBlock(B, rng); else if (r < 0.65) housingBlock(B, rng); else if (r < 0.8) parkBlock(B, rng, false); else allotmentBlock(B, rng);
            } else {
                if (r < 0.42) towerBlock(B, rng, false); else if (r < 0.58) twinBlock(B, rng); else if (r < 0.68) carparkBlock(B, rng, false);
                else if (r < 0.76) parkBlock(B, rng, false); else if (r < 0.86) shopsBlock(B, rng); else if (r < 0.9) marketBlock(B, rng); else if (r < 0.95) hotelBlock(B, rng, 'hotel'); else megaMallBlock(B, rng);
            }
        } else if (zone <= 1) {
            if (style === 'cyber') {
                if (r < 0.36) cyberTowerBlock(B, rng); else if (r < 0.5) megaMallBlock(B, rng); else if (r < 0.62) aptBlock(B, rng); else if (r < 0.7) carparkBlock(B, rng, false);
                else if (r < 0.78) parkBlock(B, rng, true); else if (r < 0.86) shopsBlock(B, rng); else if (r < 0.91) fuelBlock(B, rng); else if (r < 0.96) hotelBlock(B, rng, 'hotel'); else marketBlock(B, rng);
            } else if (style === 'oldtown') {
                if (r < 0.5) oldBlock(B, rng); else if (r < 0.62) housingBlock(B, rng); else if (r < 0.72) parkBlock(B, rng, true); else if (r < 0.8) marketBlock(B, rng);
                else if (r < 0.87) hotelBlock(B, rng, 'inn'); else if (r < 0.93) shopStripBlock(B, rng); else if (r < 0.97) fuelBlock(B, rng); else carparkBlock(B, rng, false);
            } else if (style === 'rural') {
                if (r < 0.6) housingBlock(B, rng); else if (r < 0.78) allotmentBlock(B, rng); else if (r < 0.88) shopStripBlock(B, rng); else if (r < 0.94) fuelBlock(B, rng); else hotelBlock(B, rng, 'inn');
            } else {
                if (r < 0.26) midriseBlock(B, rng); else if (r < 0.42) aptBlock(B, rng); else if (r < 0.54) mallBlock(B, rng); else if (r < 0.6) megaMallBlock(B, rng);
                else if (r < 0.68) carparkBlock(B, rng, false); else if (r < 0.77) parkBlock(B, rng, true); else if (r < 0.84) towerBlock(B, rng, true);
                else if (r < 0.9) shopsBlock(B, rng); else if (r < 0.94) fuelBlock(B, rng); else hotelBlock(B, rng, 'hotel');
            }
        } else if (zone === 2) {
            if (style === 'rural') {
                if (r < 0.5) housingBlock(B, rng); else if (r < 0.75) allotmentBlock(B, rng); else if (r < 0.92) farmBlock(B, rng, 1, 1, 'farm'); else if (r < 0.96) shopStripBlock(B, rng); else fuelBlock(B, rng);
            } else {
                if (r < 0.66) housingBlock(B, rng); else if (r < 0.75) allotmentBlock(B, rng); else if (r < 0.84) parkBlock(B, rng, true);
                else if (r < 0.89) schoolBlock(B, rng); else if (r < 0.95) shopStripBlock(B, rng); else if (r < 0.98) fuelBlock(B, rng); else hotelBlock(B, rng, style === 'oldtown' ? 'inn' : 'hotel');
            }
        } else {
            if (r < 0.5) farmBlock(B, rng, 3, 3, 'farm');
            else if (r < 0.68) farmBlock(B, rng, 2, 2, 'ranch');
            else if (r < 0.9) forestBlock(B, rng, 0.62);
            else forestBlock(B, rng, 0.14);
        }
    }
    for (const c of cells) cell(c[0], c[1], c[2], c[3], c[4], c[5]);
    for (const b of L.buildings) {
        b.city = city.id;
        if (b.price) b.price = Math.max(500, Math.round(b.price * city.priceMul / 500) * 500);
        if (style === 'cyber' && ['tower', 'mid', 'megamall', 'hotel', 'shop', 'apt', 'mall'].includes(b.k)) b.neon = 1;
        if (b.shop) { const sk = SHOP_KINDS[b.shop] || SHOP_KINDS.grocery; b.sn = sk.ic + ' ' + sk.name; }
    }
    if (style === 'cyber') L.buildings.filter(b => b.k === 'megamall').sort((p, q) => Math.hypot(p.x - CX, p.y - CY) - Math.hypot(q.x - CX, q.y - CY)).slice(0, 4).forEach(b => { b.lv = 6; });   // downtown always has casinos
    for (const p of L.props) if (p.k === 'stall') p.city = city.id;
    // used for the city-limit outline: developed cells and the airport count as "inside"
    L.devAt = (x, y) => { const I = Math.floor((x - CX) / 3600), J = Math.floor((y - CY) / 3600); if (I < -M || J < -M || I >= M || J >= M) return false; return !!dev[mIdx(I, J)] || inAir(I, J); };
    return L;
}
function indexLayout(L) {
    L.dealerLot = L.dealerLot || L.lots.find(l => l.dealer);
    // Collision buckets, packed into ONE Float64Array: for each 600-unit bucket, a record count followed by
    // [type, x, y, w-or-r, h] records; L.cbuckets maps bucket key -> offset of its count. The ~1.3 million collider
    // objects and ~1.4 million bucket references used to live on the JS heap for ever, and every full garbage
    // collection had to walk all of them (a big part of the periodic game-loop freezes).
    {
        const eachBucket = (c, fn) => {
            const x0 = c.t ? c.x - c.r : c.x, x1 = c.t ? c.x + c.r : c.x + c.w, y0 = c.t ? c.y - c.r : c.y, y1 = c.t ? c.y + c.r : c.y + c.h;
            for (let bx = Math.floor(x0 / 600); bx <= Math.floor(x1 / 600); bx++) for (let by = Math.floor(y0 / 600); by <= Math.floor(y1 / 600); by++) fn(bx + by * W_NB);
        };
        const count = new Map();
        for (const c of L.colliders) eachBucket(c, key => count.set(key, (count.get(key) || 0) + 1));
        const off = new Map(); let total = 0;
        for (const [key, n] of count) { off.set(key, total); total += 1 + n * 5; count.set(key, 0); }
        const D = new Float64Array(total);
        for (const c of L.colliders) eachBucket(c, key => {
            const o = off.get(key), i = count.get(key); count.set(key, i + 1);
            const p = o + 1 + i * 5; D[p] = c.t ? 1 : 0; D[p + 1] = c.x; D[p + 2] = c.y; D[p + 3] = c.t ? c.r : c.w; D[p + 4] = c.t ? 0 : c.h;
        });
        for (const [key, o] of off) D[o] = count.get(key);
        L.cdata = D; L.cbuckets = off;
        L.colliders = [];                    // only the packed copy is used after this (props that are colliders stay in L.props)
    }
    L.houseById = new Map(L.houses.map(h => [h.hid, h]));
    L.buildingById = new Map(L.buildings.map(b => [b.id, b]));
    L.fieldById = new Map(L.fields.map(f => [f.id, f]));
    // chunk index (objects are listed in every chunk their bounding box touches)
    L.chunks = new Map();
    const chunkList = (key) => { let c = L.chunks.get(key); if (!c) L.chunks.set(key, c = { blocks: [], buildings: [], props: [], lots: [], fields: [], pcars: [], junctions: [] }); return c; };
    const put = (name, o, w, h) => {
        const x0 = Math.max(0, Math.floor(o.x / W_CHUNK)), x1 = Math.min(W_NCH - 1, Math.floor((o.x + (w || 0)) / W_CHUNK));
        const y0 = Math.max(0, Math.floor(o.y / W_CHUNK)), y1 = Math.min(W_NCH - 1, Math.floor((o.y + (h || 0)) / W_CHUNK));
        for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) chunkList(cx + cy * W_NCH)[name].push(o);
    };
    L.blocks.forEach(o => put('blocks', o, o.w, o.h));
    L.buildings.forEach(o => put('buildings', o, o.w, o.h));
    L.lots.forEach(o => put('lots', o, o.w, o.h));
    L.fields.forEach(o => put('fields', o, o.w, o.h));
    L.props.forEach(o => put('props', o, o.w || 0, o.h || 0));
    L.pcars.forEach(o => put('pcars', o, 0, 0));
    L.junctions.forEach(o => put('junctions', o, 0, 0));
    (L.xjunctions || []).forEach(o => put('junctions', o, 0, 0));
    L.chunkJson = new Map();
    // Memory: ~1 million static props (trees, lamps, benches, rocks...) are only ever sent to clients. Each chunk keeps
    // them as one ready-made JSON string; only the few props the server itself looks at (stalls, ATMs, fuel pumps) stay
    // objects. Saves ~70 MB of heap and a million objects every full garbage collection had to walk.
    L.atms = L.props.filter(p => p.k === 'atm');
    for (const c of L.chunks.values()) {
        if (!c.props.length) continue;
        c.propsJ = JSON.stringify(c.props);
        c.props = c.props.filter(p => p.k === 'stall' || p.k === 'atm' || p.k === 'pump');
    }
    L.props = [];
    L.chunkBin = new LruMap(CHUNK_CACHE_MAX);
    return L;
}
// A Map that forgets its least recently used entries past a size limit (the encoded-chunk cache used to grow for ever
// as players explored the world).
class LruMap extends Map {
    constructor(max) { super(); this.max = max; }
    get(k) { const v = super.get(k); if (v !== undefined) { super.delete(k); super.set(k, v); } return v; }
    set(k, v) { if (super.has(k)) super.delete(k); super.set(k, v); if (this.size > this.max) super.delete(this.keys().next().value); return this; }
}
const CHUNK_CACHE_MAX = 3000;
// City-limit outline: on each ray, just past the last developed block (or airport), then smoothed.
function cityBorderOutline(C, city) {
    const N = W_BORDER_N, raw = [];
    for (let i = 0; i < N; i++) {
        const a = i / N * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        let last = 0;
        for (let r = 0; r < city.size * 2.2; r += 150) if (C.devAt(city.cx + c * r, city.cy + s * r)) last = r;
        raw.push(last + 500);
    }
    const win = (arr, i, f) => f([-2, -1, 0, 1, 2].map(o => arr[(i + o + N) % N]));
    const mx = raw.map((_, i) => win(raw, i, v => Math.max(...v)));
    return mx.map((_, i) => Math.round(win(mx, i, v => v.reduce((p, q) => p + q, 0) / v.length)));
}

// ---- the countryside: service areas along every highway, and forests, farms, villages, orchards, wind farms, lakes and
// rocks both beside the highways and across the open interior of the continent. An occupancy grid keeps features from
// overlapping each other, the roads and the towns.
function addCountryside(L, seed) {
    let id = 50000000;
    const OC = 400, occ = new Set(), key = (i, j) => i * 100000 + j;
    const cellsOf = (r, fn) => { for (let i = Math.floor(r.x / OC); i <= Math.floor((r.x + r.w) / OC); i++) for (let j = Math.floor(r.y / OC); j <= Math.floor((r.y + r.h) / OC); j++) if (fn(key(i, j)) === false) return false; return true; };
    const mark = r => cellsOf(r, k => { occ.add(k); });
    const nearCity = (x, y, m) => W_CITIES.some(c => Math.abs(x - c.cx) < c.extR + m && Math.abs(y - c.cy) < c.extR + m && Math.hypot(x - c.cx, y - c.cy) < c.extR + m);   // extR covers the farm/forest ring too
    const free = (r, m = 2200) => {
        if (r.x < W_LAND.x0 + 600 || r.y < W_LAND.y0 + 600 || r.x + r.w > W_LAND.x1 - 600 || r.y + r.h > W_LAND.y1 - 600) return false;
        for (const [px, py] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h], [r.x + r.w / 2, r.y + r.h / 2]]) if (nearCity(px, py, m)) return false;
        return cellsOf(r, k => !occ.has(k));
    };
    // highways and their junctions are off limits
    for (const h of L.highways) mark(h.a === 'h' ? { x: h.s0, y: h.p - 340, w: h.s1 - h.s0, h: 680 } : { x: h.p - 340, y: h.s0, w: 680, h: h.s1 - h.s0 });
    for (const j of L.xjunctions) if (j.tj) mark({ x: j.x - 900, y: j.y - 900, w: 1800, h: 1800 });
    const tree = (x, y, v, check = true) => {
        const r = { x: x - 30, y: y - 30, w: 60, h: 60 }; if (check && !free(r, 400)) return false;
        const t = { k: 'tree', t: 1, x: Math.round(x), y: Math.round(y), v, r: 10 }; L.props.push(t); L.colliders.push(t); return true;
    };
    const bld = (kind, r, extra) => {
        const b = Object.assign({ id: id++, k: kind, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }, extra || {}), d = b.door || (b.door = { dir: 'S' });
        d.x = Math.round(d.dir === 'E' ? b.x + b.w : d.dir === 'W' ? b.x : b.x + b.w / 2); d.y = Math.round(d.dir === 'S' ? b.y + b.h : d.dir === 'N' ? b.y : b.y + b.h / 2);
        L.buildings.push(b); L.colliders.push({ t: 0, x: b.x, y: b.y, w: b.w, h: b.h }); return b;
    };
    const deco = (k, r, extra, solid) => { L.props.push(Object.assign({ k, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }, extra || {})); if (solid) L.colliders.push({ t: 0, x: r.x, y: r.y, w: r.w, h: r.h }); };
    const house = (r, dir, rng, price) => {
        const hid = 'v' + id, b = bld('house', r, { s: Math.floor(rng() * 9999), t: Math.floor(rng() * 6), r: Math.floor(rng() * 6), door: { dir }, tier: rng() < 0.3 ? 1 : 0, price, hid, gar: rng() > 0.5, por: rng() > 0.4, fen: rng() > 0.4, lot: [Math.round(r.x - 30), Math.round(r.y - 30), Math.round(r.w + 60), Math.round(r.h + 60)] });
        L.houses.push(b); return b;
    };
    const stats = { trees: 0, farms: 0, villages: 0, forests: 0, turbines: 0, lakes: 0 };

    // ---- features (each returns false if it does not fit) ----
    function forest(cx, cy, rad, rng, dens = 1) {
        if (!free({ x: cx - rad * 0.4, y: cy - rad * 0.4, w: rad * 0.8, h: rad * 0.8 }, 1500)) return false;
        const n = Math.floor(rad * rad / 70000 * dens); let k = 0;
        for (let i = 0; i < n; i++) { const a = rng() * Math.PI * 2, d = Math.sqrt(rng()) * rad * (0.85 + 0.15 * Math.sin(a * 3 + cx)); if (tree(cx + Math.cos(a) * d, cy + Math.sin(a) * d, rng() < 0.75 ? Math.floor(rng() * 4) * 2 : Math.floor(rng() * 8))) k++; }
        mark({ x: cx - rad, y: cy - rad, w: 2 * rad, h: 2 * rad });
        stats.forests++; stats.trees += k; return k > 0;
    }
    function farm(cx, cy, rng) {
        const nx = 2 + Math.floor(rng() * 2), ny = 2, fw = 520, fh = 420, gap = 40, W = nx * (fw + gap) + 420, H = ny * (fh + gap);
        const R = { x: cx - W / 2, y: cy - H / 2, w: W, h: H }; if (!free({ x: R.x - 80, y: R.y - 80, w: R.w + 160, h: R.h + 160 })) return false;
        mark({ x: R.x - 80, y: R.y - 80, w: R.w + 160, h: R.h + 160 });
        const crop = Math.floor(rng() * 5);
        for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
            const f = { id: id++, x: Math.round(R.x + i * (fw + gap)), y: Math.round(R.y + j * (fh + gap)), w: fw, h: fh, kind: 'farm', crop: (crop + i + j) % 5, target: 12 };
            L.fields.push(f); deco('fence', { x: f.x - 14, y: f.y - 14, w: f.w + 28, h: f.h + 28 });
        }
        const sx = R.x + nx * (fw + gap) + 30;                    // farmstead to the east of the fields
        house({ x: sx, y: R.y + 40, w: 150, h: 110 }, 'S', rng, 6500).k = 'farmhouse';
        bld('barn', { x: sx + 10, y: R.y + 300, w: 240, h: 160 }, { s: Math.floor(rng() * 9999), door: { dir: 'S' } });
        deco('silo', { x: sx + 280, y: R.y + 60, w: 84, h: 84 }); L.colliders.push({ t: 1, x: sx + 322, y: R.y + 102, r: 42 });
        for (let q = 0; q < 5; q++) { const hx = sx + 40 + rng() * 280, hy = R.y + 500 + rng() * Math.max(40, H - 560); if (hy < R.y + H - 30) { deco('hay', { x: hx - 18, y: hy - 18, w: 36, h: 36 }); L.colliders.push({ t: 1, x: hx, y: hy, r: 16 }); } }
        stats.farms++; return true;
    }
    function orchard(cx, cy, rng) {
        const nx = 6 + Math.floor(rng() * 4), ny = 4 + Math.floor(rng() * 3), sp = 130, R = { x: cx - nx * sp / 2, y: cy - ny * sp / 2, w: nx * sp, h: ny * sp };
        if (!free(R)) return false; mark(R); const v = rng() < 0.5 ? 1 : 5;
        deco('meadow', { x: R.x - 30, y: R.y - 30, w: R.w + 60, h: R.h + 60 });
        for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) tree(R.x + (i + 0.5) * sp, R.y + (j + 0.5) * sp, v, false);
        stats.trees += nx * ny; return true;
    }
    function windfarm(cx, cy, rng, horiz) {
        const n = 3 + Math.floor(rng() * 4), sp = 320, R = horiz ? { x: cx - n * sp / 2, y: cy - 120, w: n * sp, h: 240 } : { x: cx - 120, y: cy - n * sp / 2, w: 240, h: n * sp };
        if (!free(R)) return false; mark(R);
        for (let i = 0; i < n; i++) { const x = horiz ? R.x + (i + 0.5) * sp : cx, y = horiz ? cy : R.y + (i + 0.5) * sp; L.props.push({ k: 'turbine', x: Math.round(x - 12), y: Math.round(y - 12), w: 24, h: 24, ph: Math.round(rng() * 628) / 100 }); L.colliders.push({ t: 1, x, y, r: 13 }); }
        stats.turbines += n; return true;
    }
    function lake(cx, cy, rng) {
        const rx = 500 + rng() * 900, ry = 300 + rng() * 500, R = { x: cx - rx - 60, y: cy - ry - 60, w: 2 * rx + 120, h: 2 * ry + 120 };
        if (!free(R)) return false; mark(R);
        L.props.push({ k: 'lake', x: Math.round(R.x), y: Math.round(R.y), w: Math.round(R.w), h: Math.round(R.h), rx: Math.round(rx), ry: Math.round(ry) });
        for (let i = 0; i < 10; i++) { const a = rng() * Math.PI * 2; tree(cx + Math.cos(a) * (rx + 140 + rng() * 200), cy + Math.sin(a) * (ry + 140 + rng() * 200), Math.floor(rng() * 8)); }
        stats.lakes++; return true;
    }
    function rocks(cx, cy, rng) {
        const R = { x: cx - 300, y: cy - 300, w: 600, h: 600 }; if (!free(R)) return false; mark(R);
        const n = 4 + Math.floor(rng() * 6);
        for (let i = 0; i < n; i++) { const x = cx + (rng() - 0.5) * 520, y = cy + (rng() - 0.5) * 520, r = 14 + rng() * 26; L.props.push({ k: 'rock', x: Math.round(x - r), y: Math.round(y - r), w: Math.round(2 * r), h: Math.round(2 * r), v: Math.floor(rng() * 4) }); L.colliders.push({ t: 1, x, y, r: r * 0.85 }); }
        return true;
    }
    function meadow(cx, cy, rng) {
        const R = { x: cx - 450, y: cy - 300, w: 900, h: 600 }; if (!free(R)) return false; mark(R);
        deco('meadow', R);
        for (let i = 0; i < 7; i++) { const x = R.x + 60 + rng() * (R.w - 120), y = R.y + 60 + rng() * (R.h - 120); deco('hay', { x: x - 18, y: y - 18, w: 36, h: 36 }); L.colliders.push({ t: 1, x, y, r: 16 }); }
        return true;
    }
    // a hamlet: houses round a small green with a general store and a well; the houses can be bought
    function village(cx, cy, rng) {
        const R = { x: cx - 760, y: cy - 760, w: 1520, h: 1520 }; if (!free(R, 3000)) return false; mark(R);
        deco('green', { x: cx - 320, y: cy - 320, w: 640, h: 640 });
        deco('well', { x: cx - 26, y: cy - 26, w: 52, h: 52 }); L.colliders.push({ t: 1, x: cx, y: cy, r: 24 });
        const spots = [];
        for (let i = 0; i < 4; i++) spots.push(['N', cx - 560 + i * 300, cy - 620]), spots.push(['S', cx - 560 + i * 300, cy + 500]);
        spots.push(['W', cx - 640, cy - 220], ['W', cx - 640, cy + 120], ['E', cx + 510, cy - 220], ['E', cx + 510, cy + 120]);
        const store = Math.floor(rng() * spots.length);
        spots.forEach(([side, x, y], i) => {
            const dir = { N: 'S', S: 'N', W: 'E', E: 'W' }[side], r = side === 'N' || side === 'S' ? { x, y, w: 170, h: 120 } : { x, y, w: 130, h: 160 };
            if (i === store) bld('shop', r, { s: 4, t: 2, aw: 2, shop: 'general', sn: 'General Store', door: { dir } });
            else if (rng() < 0.85) house(r, dir, rng, 9000);
        });
        for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; tree(cx + Math.cos(a) * 250, cy + Math.sin(a) * 250, Math.floor(rng() * 8), false); }
        stats.villages++; return true;
    }

    // ---- along the highways ----
    const hwRoads = L.xroads.filter(r => r.c === 'x');
    L.services = [];
    const pt = (h, s, side, v) => { const E = 130 + 30; return h.a === 'h' ? { x: s, y: h.p + side * (E + v) } : { x: h.p + side * (E + v), y: s }; };
    L.highways.forEach((h, hi) => {
        const road = hwRoads[hi], len = h.s1 - h.s0, rng = wRng((seed ^ (hi * 7919 + 13)) >>> 0), stops = [];
        const nSvc = len > 300000 ? 3 : len > 120000 ? 2 : 1;
        for (let i = 0; i < nSvc; i++) {
            const s = Math.round(h.s0 + len * (i + 1) / (nSvc + 1)), side = (hi + i) % 2 ? 1 : -1;
            if (addServiceArea(L, road, h, s, side, hi, i, () => id++, mark, free)) stops.push(s);
        }
        for (let s = h.s0 + 3000; s < h.s1 - 3000; s += 3600) {
            if (stops.some(q => Math.abs(q - s) < 1800)) continue;
            for (const side of [-1, 1]) {
                const r = rng(), off = (lo, hi2) => lo + rng() * (hi2 - lo);
                if (r < 0.24) { const n = 6 + Math.floor(rng() * 10), v = Math.floor(rng() * 4) * 2, o = off(250, 300); for (let q = 0; q < n; q++) { const c = pt(h, s + q * 75 - n * 37, side, o); if (tree(c.x, c.y, v)) stats.trees++; } const a = pt(h, s - n * 37 - 40, side, o - 40), b = pt(h, s + n * 37 + 40, side, o + 40); mark({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) }); }
                else if (r < 0.46) { const c = pt(h, s, side, off(800, 2600)); forest(c.x, c.y, off(600, 1500), rng); }
                else if (r < 0.6) { const c = pt(h, s, side, off(1400, 2600)); farm(c.x, c.y, rng); }
                else if (r < 0.66) { const c = pt(h, s, side, off(900, 2000)); orchard(c.x, c.y, rng); }
                else if (r < 0.7) { const c = pt(h, s, side, off(700, 1600)); windfarm(c.x, c.y, rng, h.a === 'h'); }
                else if (r < 0.725) { const c = pt(h, s, side, off(1800, 2600)); village(c.x, c.y, rng); }
                else if (r < 0.75) { const c = pt(h, s, side, off(1500, 3000)); lake(c.x, c.y, rng); }
                else if (r < 0.8) { const c = pt(h, s, side, off(600, 1800)); rocks(c.x, c.y, rng); }
                else if (r < 0.85) { const c = pt(h, s, side, off(800, 1800)); meadow(c.x, c.y, rng); }
                else if (r < 0.88) {
                    const c = pt(h, s, side, 120), co = W_COMPANIES[Math.floor(rng() * W_COMPANIES.length)];
                    const pr = h.a === 'h' ? { x: Math.round(c.x - 90), y: Math.round(c.y - 8), w: 180, h: 16 } : { x: Math.round(c.x - 8), y: Math.round(c.y - 90), w: 16, h: 180 };
                    if (free(pr, 1500)) { mark(pr); L.props.push({ k: 'billboard', ...pr, txt: co.name, col: co.color }); L.colliders.push({ t: 0, ...pr }); }
                }
            }
        }
    });
    // ---- the open interior of the continent ----
    const rng = wRng((seed ^ 0xc0ffee) >>> 0), CELL = 36000;
    const distHw = (x, y) => { let m = Infinity; for (const h of L.highways) { const al = h.a === 'h' ? x : y, pe = h.a === 'h' ? y : x, c = Math.max(h.s0, Math.min(h.s1, al)); m = Math.min(m, Math.hypot(al - c, pe - h.p)); } return m; };
    for (let x = W_LAND.x0 + CELL / 2; x < W_LAND.x1; x += CELL) for (let y = W_LAND.y0 + CELL / 2; y < W_LAND.y1; y += CELL) {
        const cx = x + (rng() - 0.5) * CELL * 0.6, cy = y + (rng() - 0.5) * CELL * 0.6, r = rng();
        if (distHw(cx, cy) < 4000 || nearCity(cx, cy, 5000)) continue;
        if (r < 0.32) forest(cx, cy, 1800 + rng() * 2000, rng, 0.85);
        else if (r < 0.52) { for (let q = 0; q < 2 + Math.floor(rng() * 2); q++) farm(cx + (rng() - 0.5) * 6000, cy + (rng() - 0.5) * 6000, rng); }
        else if (r < 0.59) lake(cx, cy, rng);
        else if (r < 0.66) village(cx, cy, rng);
        else if (r < 0.71) windfarm(cx, cy, rng, rng() < 0.5);
        else if (r < 0.77) orchard(cx, cy, rng);
        else if (r < 0.82) rocks(cx, cy, rng);
        else if (r < 0.88) meadow(cx, cy, rng);
    }
    L.countryStats = stats;
}
// Service area next to a highway: fuel station (canopy, pumps, shop), diner, motel and its car park.
function addServiceArea(L, road, h, s, side, hi, i, nextId, mark, free) {
    const rect = (u0, v0, w, hh) => {
        const E = road.hw + 30;
        if (h.a === 'h') return { x: Math.round(s + u0), y: Math.round(side > 0 ? h.p + E + v0 : h.p - E - v0 - hh), w: Math.round(w), h: Math.round(hh) };
        return { x: Math.round(side > 0 ? h.p + E + v0 : h.p - E - v0 - hh), y: Math.round(s + u0), w: Math.round(hh), h: Math.round(w) };
    };
    const pt = (u, v) => { const E = road.hw + 30; return h.a === 'h' ? { x: s + u, y: h.p + side * (E + v) } : { x: h.p + side * (E + v), y: s + u }; };
    const dd = h.a === 'h' ? (side > 0 ? 'N' : 'S') : (side > 0 ? 'W' : 'E');
    const bld = (kind, r, extra) => {
        const b = Object.assign({ id: nextId(), k: kind, x: r.x, y: r.y, w: r.w, h: r.h }, extra || {}), d = b.door;
        d.x = Math.round(d.dir === 'E' ? b.x + b.w : d.dir === 'W' ? b.x : b.x + b.w / 2); d.y = Math.round(d.dir === 'S' ? b.y + b.h : d.dir === 'N' ? b.y : b.y + b.h / 2);
        L.buildings.push(b); L.colliders.push({ t: 0, x: b.x, y: b.y, w: b.w, h: b.h }); return b;
    };
    const pave = rect(-780, 0, 1820, 900);
    // must not touch any other highway (its own lies right next to it) or a town
    for (const o of L.highways) { if (o === h) continue; const r = o.a === 'h' ? { x: o.s0, y: o.p - 400, w: o.s1 - o.s0, h: 800 } : { x: o.p - 400, y: o.s0, w: 800, h: o.s1 - o.s0 }; if (pave.x < r.x + r.w && pave.x + pave.w > r.x && pave.y < r.y + r.h && pave.y + pave.h > r.y) return false; }
    if (W_CITIES.some(c => Math.hypot(pave.x + pave.w / 2 - c.cx, pave.y + pave.h / 2 - c.cy) < c.extR + 1500)) return false;
    mark({ x: pave.x - 300, y: pave.y - 300, w: pave.w + 600, h: pave.h + 600 });
    L.props.push({ k: 'pave', ...pave });
    const can = rect(-740, 150, 460, 240);
    L.props.push({ k: 'canopy', ...can, brand: FUEL_BRANDS[(hi + i) % FUEL_BRANDS.length] });
    for (let q = 0; q < 3; q++) {
        const c = pt(-740 + 460 * (q + 0.5) / 3, 270);
        const pr = h.a === 'h' ? { x: Math.round(c.x - 10), y: Math.round(c.y - 34), w: 20, h: 68 } : { x: Math.round(c.x - 34), y: Math.round(c.y - 10), w: 68, h: 20 };
        L.props.push({ k: 'pump', ...pr, id: nextId() }); L.colliders.push({ t: 0, ...pr });
    }
    bld('shop', rect(-760, 520, 300, 190), { s: 5, t: 1, aw: 3, shop: 'grocery', sn: 'Grocery', fuel: 1, door: { dir: dd } });
    bld('shop', rect(-420, 520, 260, 190), { s: 9, t: 3, aw: 0, shop: 'cafe', sn: 'Diner', door: { dir: dd } });
    bld('motel', rect(0, 500, 680, 230), { s: 3 + i, r: (hi + i) % 6, nm: ['Starlite Motel', 'Highway Rest', 'Sunset Motor Inn', 'Pine Lodge Motel'][(hi + i) % 4], door: { dir: dd } });
    if (h.a === 'h') L.lots.push({ id: nextId(), ...rect(0, 130, 680, 300), dealer: false });
    const c = pt(0, 400); L.services.push({ x: Math.round(c.x), y: Math.round(c.y), name: 'Service area' });
    return true;
}

function buildWorldLayout(seed) {
    const L = { seed, roads: [], xroads: [], junctions: [], xjunctions: [], blocks: [], buildings: [], props: [], lots: [], fields: [], pcars: [], colliders: [], houses: [], works: [], highways: [], airports: [], cities: W_CITIES, rv: {}, rh: {} };
    const ends = new Map();
    W_CITIES.forEach((city, idx) => {
        const C = buildCityLayout((seed + (city.seedAdd || 0)) | 0, city, idx);
        if (city.home) { L.roads = C.roads; L.junctions = C.junctions; L.rv = C.rv; L.rh = C.rh; L.bank = C.bank; L.dealer = C.dealer; L.dealerLot = C.dealerLot; L.spawn = C.spawn; }
        else { for (const r of C.roads) { r.f = 1; L.xroads.push(r); } for (const j of C.junctions) { j.f = 1; L.xjunctions.push(j); } }
        for (const k of ['blocks', 'buildings', 'props', 'lots', 'fields', 'pcars', 'colliders', 'houses', 'works']) { const src = C[k], dst = L[k]; for (let i = 0; i < src.length; i++) dst.push(src[i]); }
        if (C.airport) L.airports.push(C.airport);
        city.bp = cityBorderOutline(C, city); city.border = Math.max(...city.bp);
        let ext = 0; for (const bl of C.blocks) ext = Math.max(ext, Math.hypot(Math.max(Math.abs(bl.x - city.cx), Math.abs(bl.x + bl.w - city.cx)), Math.max(Math.abs(bl.y - city.cy), Math.abs(bl.y + bl.h - city.cy))));
        Object.defineProperty(city, 'extR', { value: ext + 400, writable: true, configurable: true, enumerable: false });
        const h0 = C.rh[0], v0 = C.rv[0];                         // the avenues through the centre carry the highways
        ends.set(city.id, { w: h0.o - h0.e, e: h0.o + h0.e, n: v0.o - v0.e, s: v0.o + v0.e });
    });
    // Highway grid: along each row of cities (north, middle, south) and down each time-zone column. The crossroads towns
    // between the columns also link north and south with T-junctions onto the row highways. No road crosses the ocean.
    const add = (a, p, s0, s1) => {
        L.xroads.push({ a, k: 'hw' + L.highways.length, p, c: 'x', hw: 130, ln: 4, e: (s1 - s0) / 2, o: (s0 + s1) / 2, f: 1 }); L.highways.push({ a, p, s0, s1 });
    };
    const rows = [...new Set(W_CITIES.map(c => c.row))].sort((p, q) => p - q);
    for (const row of rows) {
        const cs = W_CITIES.filter(c => c.row === row).sort((p, q) => p.cx - q.cx);
        for (let i = 0; i + 1 < cs.length; i++) add('h', cs[i].cy, ends.get(cs[i].id).e, ends.get(cs[i + 1].id).w);
    }
    for (const col of [...new Set(W_CITIES.map(c => c.col))]) {
        const cs = W_CITIES.filter(c => c.col === col).sort((p, q) => p.cy - q.cy);
        if (Number.isInteger(col)) { for (let i = 0; i + 1 < cs.length; i++) add('v', cs[i].cx, ends.get(cs[i].id).s, ends.get(cs[i + 1].id).n); continue; }
        for (const t of cs) {                                       // crossroads town: spurs up and down to the row highways
            const north = W_CITIES.filter(c => c.row < t.row).reduce((m, c) => Math.max(m, c.cy), -Infinity), south = W_CITIES.filter(c => c.row > t.row).reduce((m, c) => Math.min(m, c.cy), Infinity);
            if (isFinite(north)) { add('v', t.cx, north, ends.get(t.id).n); L.xjunctions.push({ id: 60000000 + L.xjunctions.length, x: t.cx, y: north, n: 0, s: 130, e: 130, w: 130, hv: 130, hh: 130, f: 1, tj: 1 }); }
            if (isFinite(south)) { add('v', t.cx, ends.get(t.id).s, south); L.xjunctions.push({ id: 60000000 + L.xjunctions.length, x: t.cx, y: south, n: 130, s: 0, e: 130, w: 130, hv: 130, hh: 130, f: 1, tj: 1 }); }
        }
    }
    addCountryside(L, seed);
    for (const b of L.buildings) if (b.shop && !b.sn) b.sn = SHOP_KINDS[b.shop].ic + ' ' + SHOP_KINDS[b.shop].name;
    L.allRoads = L.roads.concat(L.xroads);
    indexLayout(L);
    return L;
}

// ---- flights -------------------------------------------------------------------------------------------------
// A flight is a small state machine that moves a plane (and the tank riding in it) through the open world:
// taxi from gate B to the runway end, take-off roll, climb, a straight cruise towards the destination's
// approach fix (the short way round the globe, so it may cross the date line), final approach, landing roll,
// taxi to gate B. Pure functions of plain data so they can be simulated without a server.
const FL_TAXI = 5, FL_VR = 26, FL_FINAL = 22000, FL_CLIMB = 14000, FL_DESC = 42000;
function flAng(a) { a = ((a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a; }
function flTurn(a, b, rate) { const d = flAng(b - a); return flAng(a + Math.max(-rate, Math.min(rate, d))); }
// sDep / sArr: the stands (index into A.stands / B.stands) the flight leaves from and parks at.
function flightCreate(A, B, cruise, sDep = 0, sArr = 0) {
    const S = A.stands[sDep % A.stands.length], T = B.stands[sArr % B.stands.length];
    const g = wGC(A.sb.x, A.sb.y, B.sb.x, B.sb.y), gB = wGC(B.sb.x, B.sb.y, A.sb.x, A.sb.y), dx = wrapDx(B.sb.x - A.sb.x);
    const east = Math.abs(Math.sin(g.brg)) > 0.2 ? Math.sin(g.brg) > 0 : dx >= 0;
    const arrE = -Math.sin(gB.brg), landDir = Math.abs(arrE) > 0.25 ? (arrE > 0 ? 1 : -1) : (dx >= 0 ? 1 : -1);   // land in the direction we arrive from
    const tdx = landDir > 0 ? B.x0 + 220 : B.x1 - 220, startX = east ? A.endW : A.endE, ifx = tdx - landDir * FL_FINAL;
    const cb = Math.cos(g.brg), head = cb > 0.7 ? 'north' : cb < -0.7 ? 'south' : east ? 'east' : 'west';
    return {
        from: A.city, to: B.city, dir: east ? 'east' : 'west', head, cruise, cs: cruise * FL_SPH, dist: Math.round(g.d), poles: 0, viaPole: wGCPole(A.sb.x, A.sb.y, B.sb.x, B.sb.y) || null,
        x: S.x, y: S.y, a: S.a, v: 0, vs: 0, gate: S.g, agate: T.g, q: null, h: null, pz: 0, polar: false, alt: 0, ph: 'taxi', t: 0, climb: 0, wraps: 0, prevDI: Infinity, kA: wSec(A.ry),
        wp: [[S.ox, S.oy, 1], [S.ex ?? S.ox, S.oy], [S.ex ?? S.ox, A.ty], [startX, A.ty], [startX, A.ry]],        // push back, along the apron lane, out to the taxiway and the runway end
        roll: { a: east ? 0 : Math.PI, y: A.ry },
        land: { tx: tdx, ty: B.ry, dir: landDir, ifx, exitX: landDir > 0 ? B.endE : B.endW, taxiY: B.ty, st: T, sb: B.sb, T: wVec(ifx, B.ry), kT: wSec(B.ry) }
    };
}
// Distance still to fly in true (sphere) units: great circle to the approach fix + final + landing roll, for the HUD / ETA.
function flightRemaining(f) {
    const L = f.land, tail = (FL_FINAL + 3000) / L.kT;
    if (f.ph === 'air' && f.q) return wDistV(f.q, L.T) + tail;
    if (f.ph === 'taxi' || f.ph === 'lineup' || f.ph === 'roll' || f.ph === 'air') return wDistV(wVec(f.x, f.y), L.T) + tail;
    if (f.ph === 'final') return (Math.max(0, -wrapDx(f.x - L.tx) * L.dir) + 3000) / L.kT;
    return 0;
}
function flightSpeed(f) { return f.ph === 'air' && f.q ? f.vs : f.v / f.land.kT; }   // true ground speed, sphere units per tick
// Advances one tick. Returns 'wrap' (date line), 'pole' (just passed over a pole) or 'done' (parked at the gate).
function flightStep(f) {
    f.t++;
    const L = f.land; let ev = null;
    const move = () => { f.x = wrapX(f.x + Math.cos(f.a) * f.v); f.y += Math.sin(f.a) * f.v; };   // on the ground / near the runways: the chart is exact
    switch (f.ph) {
        case 'board': f.v = 0; if (Date.now() >= f.dep) { f.ph = 'taxi'; ev = 'push'; } break;     // doors open at the stand; push back on the minute
        case 'taxi': case 'taxiin': {
            const w = f.wp[0];
            if (!w) { f.ph = f.ph === 'taxi' ? 'lineup' : 'park'; break; }
            const dx = w[0] - f.x, dy = w[1] - f.y, d = Math.hypot(dx, dy), last = f.wp.length === 1 && f.ph === 'taxiin', push = !!w[2];
            const want = push ? Math.min(1.6, Math.max(0.5, d * 0.02)) : last ? Math.min(FL_TAXI, Math.max(0.8, d * 0.03)) : FL_TAXI;
            f.v += Math.max(-0.25, Math.min(push ? 0.04 : 0.12, want - f.v));
            if (d > 2 && !push) f.a = flTurn(f.a, Math.atan2(dy, dx), 0.1);    // pushing back: the tug moves us, the nose stays put
            if (d <= Math.max(3, f.v)) { f.x = w[0]; f.y = w[1]; f.wp.shift(); }
            else { f.x += dx / d * f.v; f.y += dy / d * f.v; }        // the wheels follow the taxi line exactly; the nose turns smoothly
            break;
        }
        case 'lineup':
            f.v = Math.max(0, f.v - 0.3); f.a = flTurn(f.a, f.roll.a, 0.05);
            if (Math.abs(flAng(f.a - f.roll.a)) < 0.002) { f.a = f.roll.a; f.ph = 'roll'; }
            break;
        case 'roll':
            f.v += 0.22; f.a = f.roll.a; f.y += (f.roll.y - f.y) * 0.2; move();
            if (f.v >= FL_VR) f.ph = 'air';
            break;
        case 'air': {
            // Airborne the plane is a point q on the sphere with heading h (unit vectors). Each tick it turns h towards
            // the great circle to the approach fix and moves along its own great circle; the chart x/y/a are derived from
            // q and h. Close to the destination (always well inside the land zone) it flies the conformal chart directly.
            if (!f.q) { f.q = wVec(f.x, f.y); f.h = wTan(f.q, f.a); f.vs = f.v / wSec(f.y); }
            f.climb += f.vs * f.kA;
            const dxI = wrapDx(L.ifx - f.x), dyI = L.ty - f.y, dLoc = Math.hypot(dxI, dyI);
            const rem = wDistV(f.q, L.T) * L.kT + FL_FINAL;                                    // in destination chart units
            f.alt = Math.max(0, Math.min(1, f.climb / FL_CLIMB, rem / FL_DESC));
            const vr = FL_VR / L.kT, tv = Math.min(f.cs, vr + (f.cs - vr) * Math.max(0, Math.min(1, (rem - 9000) / 38000)));
            f.vs += Math.max(-0.04, Math.min(0.04, tv - f.vs));
            const rate = f.climb < 2500 ? 0 : rem < 70000 ? 0.012 : 0.02;
            if (dLoc < 60000) {
                f.a = flTurn(f.a, Math.atan2(dyI, dxI), rate);
                f.v = f.vs * wSec(f.y); move();
                f.q = wVec(f.x, f.y); f.h = wTan(f.q, f.a);
            } else {
                const q = f.q, T = L.T, qt = wDot(q, T);
                let d = [T[0] - q[0] * qt, T[1] - q[1] * qt, T[2] - q[2] * qt];
                d = Math.hypot(d[0], d[1], d[2]) < 1e-7 ? wEN(q).n : wNorm(d);                     // dead antipode: any way works, go north
                const s = Math.atan2(wDot(q, wCross(f.h, d)), wDot(f.h, d)), tr = Math.max(-rate, Math.min(rate, s));
                const qh = wCross(q, f.h), ct = Math.cos(tr), st = Math.sin(tr);
                const h = [f.h[0] * ct + qh[0] * st, f.h[1] * ct + qh[1] * st, f.h[2] * ct + qh[2] * st];
                const th = f.vs / W_R, c = Math.cos(th), sn = Math.sin(th);                         // along our own great circle
                const nq = wNorm([q[0] * c + h[0] * sn, q[1] * c + h[1] * sn, q[2] * c + h[2] * sn]);
                let nh = [h[0] * c - q[0] * sn, h[1] * c - q[1] * sn, h[2] * c - q[2] * sn]; const r = wDot(nh, nq);
                nh = wNorm([nh[0] - nq[0] * r, nh[1] - nq[1] * r, nh[2] - nq[2] * r]);
                f.q = nq; f.h = nh;
                const p = wChart(nq), ox = f.x; f.x = p.x; f.y = p.y; f.a = wAng(nq, nh); f.v = f.vs * Math.min(8, wSec(f.y));
                if (Math.abs(p.x - ox) > W_CIRC * 0.75) { f.wraps++; f.wrapEast = p.x < ox; ev = 'wrap'; }
            }
            const az = Math.abs(f.q[2]);
            if (az > 0.9903 && az < f.pz && !f.polar) { f.polar = true; f.poles++; f.poleKm = Math.round((Math.PI / 2 - Math.asin(f.pz)) * W_R / 1000); ev = 'pole'; }   // just passed closest to a pole (within 8°)
            if (az < 0.985) f.polar = false;
            f.pz = az;
            if (dLoc < 2600 || (dLoc < 9000 && dLoc > f.prevDI)) { f.ph = 'final'; f.q = f.h = null; f.v = f.vs * wSec(f.y); }
            f.prevDI = dLoc;
            break;
        }
        case 'final': {
            const s = wrapDx(f.x - L.tx) * L.dir, cross = f.y - L.ty;
            if (s < -FL_FINAL * 1.6 || Math.abs(cross) > 12000) { f.ph = 'air'; f.prevDI = Infinity; break; }   // too wide: fly the approach again
            const tgx = L.tx + L.dir * (s + 2600);
            f.a = flTurn(f.a, Math.atan2(L.ty - f.y, wrapDx(tgx - f.x)), 0.018);
            if (s > -7000) { f.y += (L.ty - f.y) * 0.05; f.a = flTurn(f.a, L.dir > 0 ? 0 : Math.PI, 0.01); }
            f.alt = Math.min(f.alt, Math.max(0, -s / FL_DESC));
            f.v += Math.max(-0.05, Math.min(0.05, FL_VR - f.v));
            move();
            if (wrapDx(f.x - L.tx) * L.dir >= 0) { f.ph = 'rollout'; f.alt = 0; f.y = L.ty; f.a = L.dir > 0 ? 0 : Math.PI; }
            break;
        }
        case 'rollout':
            f.v = Math.max(FL_TAXI, f.v - 0.15); f.a = L.dir > 0 ? 0 : Math.PI; f.y = L.ty; move();
            if ((f.x - L.exitX) * L.dir >= 0) { f.x = L.exitX; f.ph = 'taxiin'; f.wp = [[L.exitX, L.taxiY], [L.st.ex ?? L.st.ox, L.taxiY], [L.st.ex ?? L.st.ox, L.st.oy], [L.st.ox, L.st.oy], [L.st.x, L.st.y]]; }
            break;
        case 'park':
            f.v = 0; f.a = flTurn(f.a, L.st.a, 0.04);
            if (Math.abs(flAng(f.a - L.st.a)) < 0.002) { f.a = L.st.a; f.ph = 'done'; ev = 'done'; }
            break;
    }
    return ev;
}
// Chunks are encoded once (binary, as a complete world_chunk message) and the same bytes are sent to every client.
function layoutChunkBin(L, cx, cy) {
    const key = cx + cy * W_NCH; L.chunkBin = L.chunkBin || new LruMap(CHUNK_CACHE_MAX);
    let b = L.chunkBin.get(key); if (b) return b;
    b = DTB.encode({ type: 'world_chunk', c: JSON.parse(layoutChunkJson(L, cx, cy)) }); L.chunkJson.delete(key);
    L.chunkBin.set(key, b); return b;
}
function layoutChunkJson(L, cx, cy) {
    const key = cx + cy * W_NCH;
    let s = L.chunkJson.get(key);
    if (s) return s;
    const c = L.chunks.get(key) || { blocks: [], buildings: [], props: [], lots: [], fields: [], pcars: [], junctions: [] };
    const slim = b => { const o = Object.assign({}, b); delete o.price; return o; };
    const props = c.propsJ || JSON.stringify(c.props);
    const J = JSON.stringify;
    s = `{"cx":${cx},"cy":${cy},"blocks":${J(c.blocks)},"buildings":${J(c.buildings.map(slim))},"props":${props},"lots":${J(c.lots)},"fields":${J(c.fields)},"pcars":${J(c.pcars)},"junctions":${J(c.junctions)}}`;
    L.chunkJson.set(key, s);
    return s;
}
// Circle-vs-static-collider push-out. Returns true when the position was moved.
function layoutPushOut(L, pos, r) {
    let moved = false;
    for (let pass = 0; pass < 3; pass++) {
        let any = false;
        for (let bx = Math.floor((pos.x - r) / 600); bx <= Math.floor((pos.x + r) / 600); bx++)
            for (let by = Math.floor((pos.y - r) / 600); by <= Math.floor((pos.y + r) / 600); by++) {
                const o = L.cbuckets.get(bx + by * W_NB); if (o === undefined) continue;
                const D = L.cdata, n = D[o];
                for (let i = 0, p = o + 1; i < n; i++, p += 5) any = collidePushRaw(pos, r, D[p], D[p + 1], D[p + 2], D[p + 3], D[p + 4]) || any;
            }
        moved = moved || any; if (!any) break;
    }
    return moved;
}
function collidePush(pos, r, c) { return c.t === 1 ? collidePushRaw(pos, r, 1, c.x, c.y, c.r, 0) : collidePushRaw(pos, r, 0, c.x, c.y, c.w, c.h); }
// t = 1: circle at (cx, cy) with radius a; t = 0: rectangle at (cx, cy), size a × b
function collidePushRaw(pos, r, t, cx, cy, a, b) {
    if (t === 1) {
        const dx = pos.x - cx, dy = pos.y - cy, rr = r + a, d2 = dx * dx + dy * dy;
        if (d2 >= rr * rr) return false;
        const d = Math.sqrt(d2) || 0.001; pos.x = cx + dx / d * rr; pos.y = cy + dy / d * rr; return true;
    }
    const nx = Math.max(cx, Math.min(pos.x, cx + a)), ny = Math.max(cy, Math.min(pos.y, cy + b));
    let dx = pos.x - nx, dy = pos.y - ny, d2 = dx * dx + dy * dy;
    if (d2 >= r * r) return false;
    if (d2 > 1e-6) { const d = Math.sqrt(d2); pos.x = nx + dx / d * r; pos.y = ny + dy / d * r; return true; }
    // centre is inside the rectangle: exit through the nearest face
    const l = pos.x - cx, rt = cx + a - pos.x, tp = pos.y - cy, bt = cy + b - pos.y, m = Math.min(l, rt, tp, bt);
    if (m === l) pos.x = cx - r; else if (m === rt) pos.x = cx + a + r; else if (m === tp) pos.y = cy - r; else pos.y = cy + b + r;
    return true;
}
// <<WORLD_LAYOUT_END>>
worldRoom.grid.wrap = W_CIRC;

// <<WORLD_INTERIORS_BEGIN>>
// ---------------------------------------------------------------------------
// Interior maps. Each interior is its own Room (a separate map the player is
// teleported into). Definitions are pure data: the server turns walls + solid
// furniture into colliders and the client draws the very same rectangles.
// ---------------------------------------------------------------------------
const INT_EXT = 1800, INT_WALL = 26;
function intWallsAround(fl, doorX, doorW) {
    const T = INT_WALL, w = [];
    w.push({ x: fl.x - T, y: fl.y - T, w: fl.w + 2 * T, h: T });                               // top
    w.push({ x: fl.x - T, y: fl.y, w: T, h: fl.h });                                           // left
    w.push({ x: fl.x + fl.w, y: fl.y, w: T, h: fl.h });                                        // right
    w.push({ x: fl.x - T, y: fl.y + fl.h, w: doorX - doorW / 2 - (fl.x - T), h: T });          // bottom-left of the door
    w.push({ x: doorX + doorW / 2, y: fl.y + fl.h, w: fl.x + fl.w + T - (doorX + doorW / 2), h: T }); // bottom-right of the door
    return w;
}
function buildOfficeInterior(co) {
    const X0 = 250, Y0 = 250, W = 1300, H = 1100, fl = { x: X0, y: Y0, w: W, h: H };
    const doorX = X0 + W / 2, doorW = 130;
    const D = {
        kind: 'office', ext: INT_EXT, floor: fl, theme: { accent: co.color, name: co.name },
        walls: intWallsAround(fl, doorX, doorW), furn: [], stations: [], rooms: [],
        door: { x: doorX - doorW / 2, y: Y0 + H, w: doorW, h: INT_WALL, px: doorX, py: Y0 + H - 36, r: 110 },
        spawn: { x: doorX, y: Y0 + H - 90 }
    };
    D.rooms.push({ x: X0, y: Y0, w: W, h: H - 300, c: 'office' }, { x: X0, y: Y0 + H - 300, w: W, h: 300, c: 'lobby' });
    const f = D.furn;
    // reception desk with the receptionist behind it
    f.push({ k: 'reception', x: doorX - 170, y: Y0 + H - 250, w: 340, h: 56, solid: 1 });
    f.push({ k: 'rug', x: doorX - 160, y: Y0 + H - 140, w: 320, h: 90 });
    f.push({ k: 'sofa', x: X0 + 50, y: Y0 + H - 160, w: 190, h: 70, solid: 1 }, { k: 'sofa', x: X0 + W - 240, y: Y0 + H - 160, w: 190, h: 70, solid: 1 });
    f.push({ k: 'plant', x: X0 + 40, y: Y0 + H - 290, r: 20, solid: 1 }, { k: 'plant', x: X0 + W - 40, y: Y0 + H - 290, r: 20, solid: 1 });
    f.push({ k: 'plant', x: X0 + 40, y: Y0 + H - 40, r: 20, solid: 1 }, { k: 'plant', x: X0 + W - 40, y: Y0 + H - 40, r: 20, solid: 1 });
    D.reception = { id: 'reception', x: doorX, y: Y0 + H - 196, r: 150 };
    // open-plan desks: 3 rows x 4 columns, every desk has its own work station
    let n = 0;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) {
        const dx = X0 + 110 + c * 300, dy = Y0 + 120 + r * 220;
        f.push({ k: 'desk', x: dx, y: dy, w: 140, h: 64, solid: 1 });
        f.push({ k: 'monitor', x: dx + 52, y: dy + 8, w: 36, h: 8 });
        f.push({ k: 'chair', x: dx + 55, y: dy + 80, r: 15 });
        D.stations.push({ id: 'desk' + n++, x: dx + 70, y: dy + 70, r: 80 });
    }
    for (let i = 0; i < 5; i++) f.push({ k: 'cabinet', x: X0 + 150 + i * 220, y: Y0 + 10, w: 90, h: 44, solid: 1 });
    f.push({ k: 'plant', x: X0 + 40, y: Y0 + 50, r: 20, solid: 1 }, { k: 'plant', x: X0 + W - 40, y: Y0 + 50, r: 20, solid: 1 });
    f.push({ k: 'cooler', x: X0 + W - 80, y: Y0 + 480, w: 34, h: 34, solid: 1 });
    return D;
}
function buildHouseInterior(tier) {
    const dims = [[960, 720], [1160, 820], [1360, 920]][Math.max(0, Math.min(2, tier | 0))];
    const W = dims[0], H = dims[1], X0 = (INT_EXT - W) / 2, Y0 = (INT_EXT - H) / 2, fl = { x: X0, y: Y0, w: W, h: H };
    const doorW = 120, doorX = X0 + W * 0.28, T = 20;
    const D = {
        kind: 'house', ext: INT_EXT, floor: fl, theme: { tier }, furn: [], stations: [], rooms: [],
        walls: intWallsAround(fl, doorX, doorW),
        door: { x: doorX - doorW / 2, y: Y0 + H, w: doorW, h: INT_WALL, px: doorX, py: Y0 + H - 36, r: 100 },
        spawn: { x: doorX, y: Y0 + H - 80 }
    };
    const sx = Math.round(W * 0.56), ky = Math.round(H * 0.42);
    // interior walls (with doorways)
    const vgap = [Math.round(H * 0.5), 120], hgap = [sx + Math.round((W - sx) * 0.55), 120];
    D.walls.push({ x: X0 + sx, y: Y0, w: T, h: vgap[0] });
    D.walls.push({ x: X0 + sx, y: Y0 + vgap[0] + vgap[1], w: T, h: H - vgap[0] - vgap[1] });
    D.walls.push({ x: X0 + sx + T, y: Y0 + ky, w: hgap[0] - sx - T, h: T });
    D.walls.push({ x: X0 + hgap[0] + hgap[1], y: Y0 + ky, w: W - hgap[0] - hgap[1], h: T });
    D.rooms.push({ x: X0, y: Y0, w: sx, h: H, c: 'living' }, { x: X0 + sx, y: Y0, w: W - sx, h: ky, c: 'kitchen' }, { x: X0 + sx, y: Y0 + ky, w: W - sx, h: H - ky, c: 'bedroom' });
    const f = D.furn, rx = X0 + sx;
    // living room
    f.push({ k: 'rug', x: X0 + 80, y: Y0 + 190, w: 330, h: 210 });
    f.push({ k: 'sofa', x: X0 + 110, y: Y0 + 300, w: 220, h: 80, solid: 1 });
    f.push({ k: 'table', x: X0 + 150, y: Y0 + 215, w: 140, h: 56, solid: 1 });
    f.push({ k: 'tv', x: X0 + 160, y: Y0 + 70, w: 120, h: 34, solid: 1 });
    f.push({ k: 'plant', x: X0 + 40, y: Y0 + 40, r: 18, solid: 1 });
    f.push({ k: 'dining', x: X0 + sx - 230, y: Y0 + H - 270, w: 150, h: 100, solid: 1 });
    f.push({ k: 'chair', x: X0 + sx - 262, y: Y0 + H - 220, r: 14 }, { k: 'chair', x: X0 + sx - 48, y: Y0 + H - 220, r: 14 });
    // kitchen
    f.push({ k: 'counter', x: rx + 30, y: Y0 + 20, w: W - sx - 60, h: 50, solid: 1 });
    f.push({ k: 'island', x: rx + 90, y: Y0 + ky - 160, w: Math.max(120, W - sx - 240), h: 60, solid: 1 });
    // bedroom
    f.push({ k: 'bed', x: rx + (W - sx) - 220, y: Y0 + H - 250, w: 190, h: 220, solid: 1 });
    f.push({ k: 'wardrobe', x: rx + 24, y: Y0 + ky + 34, w: 150, h: 56, solid: 1 });
    f.push({ k: 'nightstand', x: rx + (W - sx) - 262, y: Y0 + H - 250, w: 36, h: 36, solid: 1 });
    f.push({ k: 'rug', x: rx + 40, y: Y0 + H - 250, w: 170, h: 200 });
    D.stations.push({ id: 'bed', x: rx + (W - sx) - 125, y: Y0 + H - 260, r: 120 });
    if (tier >= 1) { f.push({ k: 'desk', x: X0 + 40, y: Y0 + H - 140, w: 130, h: 60, solid: 1 }, { k: 'chair', x: X0 + 95, y: Y0 + H - 70, r: 14 }); }
    if (tier >= 2) { f.push({ k: 'bath', x: X0 + sx - 170, y: Y0 + 24, w: 140, h: 70, solid: 1 }, { k: 'plant', x: X0 + sx - 40, y: Y0 + 180, r: 18, solid: 1 }); }
    return D;
}
// ---- interactive interiors ----------------------------------------------------------------------------------------------
// Furniture with a `use` gets a station in front of it. Toggles (TV, lamps, fireplace, radio, the lights) are shared by
// everyone in the room (room.fstate, broadcast as world_furn); the rest give you something (snack, shower, banking…).
function intUse(D, f, use, sx, sy, r = 80) { f.use = use; f.ui = D.furn.indexOf(f); D.stations.push({ id: 'u' + f.ui, use, fi: f.ui, x: Math.round(sx), y: Math.round(sy), r }); return f; }
function intAdd(D, f) { D.furn.push(f); return f; }
const INT_TOGGLES = { tv: ['TV', 'Turn on', 'Turn off'], lamp: ['Lamp', 'Switch on', 'Switch off'], fire: ['Fireplace', 'Light the fire', 'Put it out'], radio: ['Radio', 'Play music', 'Stop the music'], lights: ['Light switch', 'Lights on', 'Lights off'] };
function furnishHouse(D, tier) {
    const fl = D.floor, X0 = fl.x, Y0 = fl.y, W = fl.w, H = fl.h, f = D.furn;
    const tv = f.find(q => q.k === 'tv'); if (tv) intUse(D, tv, 'tv', tv.x + tv.w / 2, tv.y + tv.h + 70);
    const sofa = f.find(q => q.k === 'sofa');
    if (sofa) intUse(D, intAdd(D, { k: 'lamp', x: sofa.x - 34, y: sofa.y + 20, r: 14, solid: 1 }), 'lamp', sofa.x - 34, sofa.y + 70, 70);
    const dining = f.find(q => q.k === 'dining');
    if (dining) intUse(D, intAdd(D, { k: 'radio', x: dining.x + dining.w / 2 - 20, y: dining.y + 10, w: 40, h: 22 }), 'radio', dining.x + dining.w / 2, dining.y + dining.h + 50, 70);
    const counter = f.find(q => q.k === 'counter');
    if (counter) {
        intUse(D, intAdd(D, { k: 'fridge', x: counter.x + counter.w - 70, y: counter.y + counter.h + 6, w: 64, h: 56, solid: 1 }), 'fridge', counter.x + counter.w - 38, counter.y + counter.h + 110, 75);
        intUse(D, intAdd(D, { k: 'coffee', x: counter.x + 14, y: counter.y + 10, w: 30, h: 28 }), 'coffee', counter.x + 30, counter.y + counter.h + 50, 70);
    }
    if (tier >= 1) intUse(D, intAdd(D, { k: 'fireplace', x: X0 + 6, y: Y0 + 150, w: 34, h: 120, solid: 1 }), 'fire', X0 + 90, Y0 + 210, 80);
    if (tier >= 2) intAdd(D, { k: 'aquarium', x: X0 + 24, y: Y0 + H - 330, w: 150, h: 46, solid: 1 });
    const bath = f.find(q => q.k === 'bath');
    if (bath) intUse(D, bath, 'bath', bath.x + bath.w / 2, bath.y + bath.h + 50, 80);
    else intUse(D, intAdd(D, { k: 'shower', x: X0 + W - 110, y: Y0 + Math.round(H * 0.42) + 30, w: 90, h: 90, solid: 1 }), 'bath', X0 + W - 170, Y0 + Math.round(H * 0.42) + 75, 70);
    const desk = f.find(q => q.k === 'desk');
    if (desk) { intAdd(D, { k: 'laptop', x: desk.x + desk.w / 2 - 18, y: desk.y + 8, w: 36, h: 24 }); intUse(D, desk, 'pc', desk.x + desk.w / 2, desk.y + desk.h + 60, 75); }
    intUse(D, intAdd(D, { k: 'switch', x: D.door.px + 76, y: fl.y + fl.h - 10, w: 16, h: 10 }), 'lights', D.door.px + 84, fl.y + fl.h - 60, 55);
}
// Bottom strip of each mall level: elevator, directory, ATM and vending everywhere, then things that fit the floor's theme.
function furnishMall(D, b) {
    const fl = D.floor, X0 = fl.x, Y0 = fl.y, W = fl.w, H = fl.h, doorX = D.door.px, ft = D.theme.ft;
    if (ft === 'casino') return;
    intUse(D, intAdd(D, { k: 'elevator', x: X0 + 20, y: Y0 + 880, w: 140, h: 140, solid: 1 }), 'elevator', X0 + 210, Y0 + 950, 80);
    intUse(D, intAdd(D, { k: 'directory', x: doorX - 190, y: Y0 + H - 290, w: 56, h: 64, solid: 1 }), 'directory', doorX - 162, Y0 + H - 190, 70);
    intUse(D, intAdd(D, { k: 'vending', x: X0 + W - 330, y: Y0 + H - 70, w: 64, h: 56, solid: 1 }), 'vending', X0 + W - 298, Y0 + H - 120, 50);
    intUse(D, intAdd(D, { k: 'atmi', x: X0 + W - 410, y: Y0 + H - 64, w: 50, h: 50, solid: 1 }), 'atm', X0 + W - 385, Y0 + H - 115, 50);
    const fountain = () => intUse(D, intAdd(D, { k: 'fountain', x: doorX + 300, y: Y0 + H - 250, r: 62, solid: 1 }), 'fountain', doorX + 300, Y0 + H - 150, 70);
    const photo = () => intUse(D, intAdd(D, { k: 'photobooth', x: X0 + W - 170, y: Y0 + H - 170, w: 140, h: 130, solid: 1 }), 'photo', X0 + W - 230, Y0 + H - 105, 70);
    const cart = (i, shop) => { const x = X0 + 250 + i * 130, c = intAdd(D, { k: 'cart', x, y: Y0 + H - 190, w: 100, h: 48, solid: 1, shop, label: SHOP_KINDS[shop].name, ic: SHOP_KINDS[shop].ic, col: i + 2 }); D.stations.push({ id: 'cart' + i, shop, x: x + 50, y: Y0 + H - 90, r: 70 }); return c; };
    switch (ft) {
        case 'market': fountain(); cart(0, 'florist'); cart(1, 'candy'); intAdd(D, { k: 'floorart', x: doorX - 150, y: Y0 + 225, w: 300, h: 110, v: 0 }); break;
        case 'fashion':
            photo(); for (let i = 0; i < 3; i++) intAdd(D, { k: 'mannequin', x: X0 + 280 + i * 80, y: Y0 + H - 150, r: 18, solid: 1, col: i + (D.lv || 0) });
            intAdd(D, { k: 'runway', x: doorX - 300, y: Y0 + 240, w: 600, h: 90 }); break;
        case 'tech':
            for (let i = 0; i < 6; i++) intUse(D, intAdd(D, { k: 'arcade', x: X0 + 240 + i * 76, y: Y0 + H - 70, w: 60, h: 56, solid: 1, col: i }), 'arcade', X0 + 270 + i * 76, Y0 + H - 120, 45);
            intAdd(D, { k: 'ledwall', x: doorX + 30, y: Y0 + H - 34, w: 220, h: 28, solid: 1 });
            intUse(D, intAdd(D, { k: 'vrbooth', x: X0 + W - 160, y: Y0 + H - 220, w: 120, h: 110, solid: 1 }), 'vr', X0 + W - 210, Y0 + H - 140, 60);
            intAdd(D, { k: 'neonfloor', x: doorX - 300, y: Y0 + 240, w: 600, h: 90 }); break;
        case 'life':
            fountain(); intUse(D, intAdd(D, { k: 'petpen', x: X0 + 260, y: Y0 + H - 200, w: 200, h: 110, solid: 1 }), 'petpen', X0 + 360, Y0 + H - 245, 70);
            intAdd(D, { k: 'shelf', x: X0 + W - 290, y: Y0 + H - 220, w: 200, h: 30, solid: 1 });
            intAdd(D, { k: 'rugbig', x: doorX - 250, y: Y0 + 240, w: 500, h: 90 }); break;
        case 'gifts':
            photo(); fountain(); intAdd(D, { k: 'statue', x: X0 + 360, y: Y0 + H - 140, r: 34, solid: 1 });
            intAdd(D, { k: 'floorart', x: doorX - 150, y: Y0 + 225, w: 300, h: 110, v: 1 }); break;
        case 'food':
            for (const tx of [280, 400, 660, 780, 900]) for (const ty of [H - 180, H - 75]) {
                const x = X0 + tx, y = Y0 + ty; intAdd(D, { k: 'foodtable', x, y, r: 26, solid: 1, col: (tx + ty) % 5 });
                for (let q = 0; q < 4; q++) intAdd(D, { k: 'stool', x: x + Math.cos(q * Math.PI / 2 + 0.6) * 40, y: y + Math.sin(q * Math.PI / 2 + 0.6) * 40, r: 9 });
            }
            break;
    }
}
// Airport terminal: check-in hall (buy a boarding pass), security, departure lounge with shops, and the gate.
function buildTerminalInterior(ap) {
    const X0 = 150, Y0 = 300, W = 1500, H = 1200, fl = { x: X0, y: Y0, w: W, h: H }, doorX = X0 + W / 2, secY = Y0 + 520, T = 22;
    const city = W_CITIES.find(c => c.id === ap.city), AD = AP_DESIGNS[ap.city] || AP_DESIGNS.lakemont;
    const floor = { satellite: 'tech', piers: 'marble', curve: 'marble', linear: city.style === 'oldtown' || city.theme === 'mesa' ? 'market' : 'marble', lodge: 'wood', box: city.style === 'oldtown' ? 'market' : 'food' }[AD.kind] || 'marble';
    const D = {
        kind: 'terminal', ext: INT_EXT, floor: fl, theme: { accent: AD.acc, name: `${ap.name} (${ap.code})`, code: ap.code, city: ap.city, floor, wall: AD.wall },
        walls: intWallsAround(fl, doorX, 180), furn: [], stations: [], rooms: [{ x: X0, y: secY, w: W, h: H - (secY - Y0), c: 'hall' }, { x: X0, y: Y0, w: W, h: secY - Y0, c: 'lounge' }],
        door: { x: doorX - 90, y: Y0 + H, w: 180, h: INT_WALL, px: doorX, py: Y0 + H - 36, r: 120 },
        spawn: { x: doorX, y: Y0 + H - 110 }, ap: ap.city
    };
    // security line: a wall with two scanner lanes
    const lanes = [doorX - 260, doorX + 260];
    D.walls.push({ x: X0, y: secY, w: lanes[0] - 70 - X0, h: T }, { x: lanes[0] + 70, y: secY, w: lanes[1] - 70 - (lanes[0] + 70), h: T }, { x: lanes[1] + 70, y: secY, w: X0 + W - (lanes[1] + 70), h: T });
    for (const lx of lanes) { intAdd(D, { k: 'arch', x: lx - 60, y: secY - 14, w: 120, h: 50 }); intAdd(D, { k: 'scanner', x: lx + 74, y: secY + 30, w: 46, h: 170, solid: 1 }); }
    // check-in desks (each sells boarding passes)
    const cols = ['#1d6fa5', '#c0392b', '#2c7a5b', '#7a3f8f'];
    for (let i = 0; i < 4; i++) {
        const x = X0 + 130 + i * 330, y = Y0 + H - 420;
        intUse(D, intAdd(D, { k: 'checkin', x, y, w: 220, h: 54, solid: 1, col: cols[i], n: i + 1 }), 'tickets', x + 110, y + 120, 95);
        for (let q = 0; q < 4; q++) intAdd(D, { k: 'post', x: x + 20 + q * 60, y: y + 190, r: 6, solid: 1 });
    }
    intUse(D, intAdd(D, { k: 'board', x: doorX - 150, y: secY + 40, w: 300, h: 46, solid: 1 }), 'board', doorX, secY + 150, 110);   // between the two security lanes
    for (const [x, y] of [[X0 + 50, Y0 + H - 60], [X0 + W - 50, Y0 + H - 60], [X0 + 50, secY + 70], [X0 + W - 50, secY + 70]]) intAdd(D, { k: 'plant', x, y, r: 22, solid: 1 });
    // departure lounge: seats, café, duty free, panoramic window onto the apron, gate desk
    intAdd(D, { k: 'window', x: X0 + 40, y: Y0 + 6, w: W - 80, h: 26, solid: 1 });
    for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) intAdd(D, { k: 'seats', x: X0 + 140 + c * 330, y: Y0 + 230 + r * 130, w: 230, h: 40, solid: 1 });
    intUse(D, intAdd(D, { k: 'kiosk', x: X0 + 20, y: Y0 + 80, w: 200, h: 110, solid: 1, shop: 'cafe', label: 'Café', col: 3 }), 'shop:cafe', X0 + 120, Y0 + 230, 80);
    intUse(D, intAdd(D, { k: 'kiosk', x: X0 + W - 220, y: Y0 + 80, w: 200, h: 110, solid: 1, shop: 'souvenir', label: 'Duty Free', col: 4 }), 'shop:souvenir', X0 + W - 120, Y0 + 230, 80);
    intUse(D, intAdd(D, { k: 'gatedesk', x: doorX - 110, y: Y0 + 60, w: 220, h: 50, solid: 1 }), 'gate', doorX, Y0 + 170, 100);
    if (ap.big) {                                                       // big airports: more shops airside, picked per airport
        const pool = ['books', 'perfume', 'electronics', 'fashion', 'jewelry', 'toys', 'sushi', 'bubbletea', 'icecream', 'candy', 'music'], h = airHash(ap.city);
        const picks = [pool[h % pool.length], pool[(h >>> 5) % pool.length] === pool[h % pool.length] ? pool[((h >>> 5) + 1) % pool.length] : pool[(h >>> 5) % pool.length]];
        picks.forEach((k, i) => { const x = i ? X0 + W - 470 : X0 + 270; intUse(D, intAdd(D, { k: 'kiosk', x, y: Y0 + 80, w: 200, h: 110, solid: 1, shop: k, label: SHOP_KINDS[k].name, col: 5 + i }), 'shop:' + k, x + 100, Y0 + 230, 80); });
    }
    intAdd(D, { k: 'jetway', x: doorX - 60, y: Y0 - 22, w: 120, h: 30 });
    return D;
}
// ---- the mega hub's terminals: one big interior per terminal. Landside: twelve check-in desks, departures board, café,
// ATM, baggage reclaim and the landside SkyTrain; four-lane security; airside: a gate desk for every stand of this
// terminal with seating, a moving walkway, six shops, a food court, the Central Air lounge and the airside SkyTrain.
function worldTermKey(city, n) { return n > 1 ? `term:${city}:${n}` : 'term:' + city; }
function apTermOf(ap, S) { return ap && ap.mega && S ? (S.t || 0) : 0; }   // 0 = any terminal (bus gates, single-terminal airports)
function buildMegaTerminalInterior(ap, n) {
    const EXT = 4000, X0 = 200, Y0 = 420, W = 3600, H = 3300, fl = { x: X0, y: Y0, w: W, h: H }, doorX = X0 + W / 2, secY = Y0 + 1560, T = 22;
    const AD = AP_DESIGNS[ap.city] || AP_DESIGNS.lakemont, term = ap.terms.find(t => t.n === n) || ap.terms[0];
    const gates = ap.stands.filter(s => (s.t || 0) === n), lanes = [doorX - 900, doorX - 300, doorX + 300, doorX + 900];
    const D = {
        kind: 'terminal', mega: 1, tno: n, ext: EXT, floor: fl, lanes, secY,
        theme: { accent: AD.acc, name: `${ap.name} · Terminal ${n} (${ap.code})`, code: ap.code, city: ap.city, floor: ['tech', 'marble', 'tech'][(n - 1) % 3], wall: AD.wall },
        walls: intWallsAround(fl, doorX, 200), furn: [], stations: [], rooms: [{ x: X0, y: secY, w: W, h: H - (secY - Y0), c: 'hall' }, { x: X0, y: Y0, w: W, h: secY - Y0, c: 'lounge' }],
        door: { x: doorX - 100, y: Y0 + H, w: 200, h: INT_WALL, px: doorX, py: Y0 + H - 36, r: 130 },
        spawn: { x: doorX, y: Y0 + H - 130 }, ap: ap.city, bid: term.id
    };
    // security: a wall across the hall with four scanner lanes
    const xs = [X0, ...lanes.flatMap(l => [l - 70, l + 70]), X0 + W];
    for (let i = 0; i < xs.length; i += 2) D.walls.push({ x: xs[i], y: secY, w: xs[i + 1] - xs[i], h: T });
    for (const lx of lanes) { intAdd(D, { k: 'arch', x: lx - 60, y: secY - 14, w: 120, h: 50 }); intAdd(D, { k: 'scanner', x: lx + 74, y: secY + 30, w: 46, h: 170, solid: 1 }); }
    // ---- landside ----
    const als = Object.keys(AIRLINES), alFor = i => n === 1 ? 'CA' : als[(i + n * 3) % als.length];
    for (let r = 0; r < 2; r++) for (let c = 0; c < 6; c++) {
        const left = c < 3, k = left ? c : c - 3, x = left ? X0 + 150 + k * 480 : X0 + W - 370 - k * 480, y = secY + 400 + r * 460, i = r * 6 + c, al = alFor(i);
        intUse(D, intAdd(D, { k: 'checkin', x, y, w: 220, h: 54, solid: 1, col: AIRLINES[al].c1, n: i + 1, lbl: al }), 'tickets', x + 110, y + 120, 95);
        for (let q = 0; q < 4; q++) intAdd(D, { k: 'post', x: x + 20 + q * 60, y: y + 190, r: 6, solid: 1 });
    }
    intUse(D, intAdd(D, { k: 'board', x: doorX - 150, y: secY + 50, w: 300, h: 46, solid: 1 }), 'board', doorX, secY + 160, 110);
    intUse(D, intAdd(D, { k: 'atmi', x: X0 + W - 500, y: secY + 40, w: 50, h: 50, solid: 1 }), 'atm', X0 + W - 475, secY + 145, 55);
    intUse(D, intAdd(D, { k: 'kiosk', x: X0 + W - 260, y: secY + 50, w: 220, h: 110, solid: 1, shop: 'cafe', label: 'Café', col: 3 }), 'shop:cafe', X0 + W - 150, secY + 220, 80);
    for (const cx of [X0 + 640, X0 + W - 640]) { intAdd(D, { k: 'carousel', x: cx - 420, y: Y0 + H - 330, w: 840, h: 150, solid: 1 }); intAdd(D, { k: 'sign', x: cx - 200, y: Y0 + H - 390, w: 400, h: 34, txt: 'BAGGAGE RECLAIM' }); }
    intUse(D, intAdd(D, { k: 'skytrain', x: X0 + 14, y: secY + 50, w: 120, h: 300, solid: 1, side: 'land' }), 'train', X0 + 220, secY + 200, 100); D.stations[D.stations.length - 1].side = 'land';
    for (const [x, y] of [[X0 + 50, Y0 + H - 60], [X0 + W - 50, Y0 + H - 60], [doorX - 520, secY + 90], [doorX + 520, secY + 90]]) intAdd(D, { k: 'plant', x, y, r: 22, solid: 1 });
    // ---- airside ----
    intAdd(D, { k: 'window', x: X0 + 40, y: Y0 + 6, w: W - 80, h: 26, solid: 1 });
    const gl = gates.length ? gates : [{ g: '–', none: 1 }], bus = n === 1 ? ap.stands.filter(s => !(s.t || 0)) : [];
    const desks = gl.map(g => ({ lbl: `GATE ${g.g}` })).concat(bus.length ? [{ lbl: `BUS GATES ${bus[0].g}–${bus[bus.length - 1].g}` }] : []), sp = W / desks.length;
    desks.forEach((d, i) => {
        const x = X0 + (i + 0.5) * sp - 110;
        intUse(D, intAdd(D, { k: 'gatedesk', x, y: Y0 + 70, w: 220, h: 50, solid: 1, label: d.lbl }), 'gate', x + 110, Y0 + 180, 100);
        intAdd(D, { k: 'jetway', x: x + 50, y: Y0 - 22, w: 120, h: 30 });
        for (let r = 0; r < 2; r++) intAdd(D, { k: 'seats', x: x - 5, y: Y0 + 270 + r * 100, w: Math.min(230, sp - 40), h: 40, solid: 1 });
    });
    intAdd(D, { k: 'travelator', x: X0 + 160, y: Y0 + 500, w: W - 320, h: 56 });
    const pool = ['books', 'perfume', 'electronics', 'fashion', 'jewelry', 'toys', 'sushi', 'bubbletea', 'icecream', 'candy', 'music', 'sports'], h0 = airHash(ap.city + n), picks = ['souvenir', 'cafe'];
    for (let i = 0; picks.length < 6 && i < 40; i++) { const k = pool[(h0 + i * 7) % pool.length]; if (!picks.includes(k) && SHOP_KINDS[k]) picks.push(k); }
    const kx = [X0 + 100, X0 + 520, X0 + 940, X0 + W - 1140, X0 + W - 720, X0 + W - 300];
    picks.forEach((k, i) => intUse(D, intAdd(D, { k: 'kiosk', x: kx[i], y: Y0 + 640, w: 200, h: 110, solid: 1, shop: k, label: k === 'souvenir' ? 'Duty Free' : SHOP_KINDS[k].name, col: 3 + i, ic: SHOP_KINDS[k].ic }), 'shop:' + k, kx[i] + 100, Y0 + 810, 80));
    for (const tx of [-330, -110, 110, 330]) for (const ty of [Y0 + 1000, Y0 + 1180]) {        // food court
        const x = doorX + tx, y = ty; intAdd(D, { k: 'foodtable', x, y, r: 26, solid: 1, col: (tx + ty) & 7 });
        for (let q = 0; q < 4; q++) intAdd(D, { k: 'stool', x: x + Math.cos(q * Math.PI / 2 + 0.6) * 40, y: y + Math.sin(q * Math.PI / 2 + 0.6) * 40, r: 9 });
    }
    intAdd(D, { k: 'sign', x: doorX - 180, y: Y0 + 900, w: 360, h: 34, txt: 'FOOD COURT' });
    // the Central Air lounge (south-west of airside)
    const Lx = X0 + 40, Ly = secY - 560;
    intAdd(D, { k: 'rugbig', x: Lx, y: Ly + 60, w: 820, h: 440 });
    intAdd(D, { k: 'sign', x: Lx + 210, y: Ly + 10, w: 400, h: 34, txt: 'CENTRAL AIR LOUNGE' });
    intAdd(D, { k: 'sofa', x: Lx + 40, y: Ly + 120, w: 200, h: 70, solid: 1 }, { k: 'sofa', x: Lx + 300, y: Ly + 120, w: 200, h: 70, solid: 1 }, { k: 'sofa', x: Lx + 40, y: Ly + 330, w: 200, h: 70, solid: 1 });
    intUse(D, intAdd(D, { k: 'coffee', x: Lx + 600, y: Ly + 90, w: 30, h: 28 }), 'coffee', Lx + 615, Ly + 190, 70);
    intUse(D, intAdd(D, { k: 'tv', x: Lx + 560, y: Ly + 300, w: 140, h: 34, solid: 1 }), 'tv', Lx + 630, Ly + 400, 80);
    intAdd(D, { k: 'plant', x: Lx + 790, y: Ly + 470, r: 20, solid: 1 });
    intUse(D, intAdd(D, { k: 'atmi', x: X0 + W - 760, y: secY - 90, w: 50, h: 50, solid: 1 }), 'atm', X0 + W - 735, secY - 150, 55);
    intUse(D, intAdd(D, { k: 'skytrain', x: X0 + W - 134, y: secY - 700, w: 120, h: 560, solid: 1, side: 'air' }), 'train', X0 + W - 320, secY - 420, 110); D.stations[D.stations.length - 1].side = 'air';
    for (const [x, y] of [[X0 + 50, Y0 + 60], [X0 + W - 50, Y0 + 60], [X0 + 1300, secY - 60], [X0 + W - 1300, secY - 60]]) intAdd(D, { k: 'plant', x, y, r: 22, solid: 1 });
    return D;
}
function worldFurnPush(room) { for (const c of room.clients) sendWorld(c, 'world_furn', { key: room.scene, s: room.fstate || {} }); }
function worldUsePrompt(client, def, s) {
    const w = client.world, p = client.player, room = client.room, st = room.fstate || {}, f = def.furn[s.fi], d = Math.hypot(s.x - p.x, s.y - p.y);
    const cash = Math.floor(w.sessionCoins || 0), bank = w.bankCoins || 0, base = { id: s.id, kind: 'use', ctx: s, ax: s.x, ay: s.y - 80 };
    const T = INT_TOGGLES[s.use];
    if (T) { const on = s.use === 'lights' ? !st.off : !!st[s.fi]; return [d, { ...base, title: T[0], lines: [s.use === 'lights' ? (on ? 'The lights are on' : 'The lights are off') : on ? 'On' : 'Off'], actions: [{ a: 'toggle', label: on ? T[2] : T[1], on: true }], mini: true }]; }
    switch (s.use) {
        case 'fridge': return [d, { ...base, title: 'Fridge', lines: ['Grab a snack: +30% health'], actions: [{ a: 'go', label: 'Have a snack', on: true }], mini: true }];
        case 'coffee': return [d, { ...base, title: 'Coffee machine', lines: ['+25% speed for 30 s'], actions: [{ a: 'go', label: 'Make a coffee', on: true }], mini: true }];
        case 'bath': return [d, { ...base, title: f.k === 'bath' ? 'Bath' : 'Shower', lines: ['Freshen up: +20% health, +25% speed for 45 s'], actions: [{ a: 'go', label: f.k === 'bath' ? 'Take a bath' : 'Take a shower', on: true }], mini: true }];
        case 'pc': case 'atm': return [d, { ...base, title: s.use === 'pc' ? 'Laptop · online banking' : 'ATM', lines: [`Unbanked cash: ${fmtMoney(cash)}`, `Account balance: ${fmtMoney(bank)}`], actions: [{ a: 'deposit', label: cash > 0 ? `Deposit ${fmtMoney(cash)}` : 'Nothing to deposit', on: cash > 0 }], mini: true }];
        case 'arcade': return [d, { ...base, title: ['Neon Racer', 'Tank Blaster', 'Pixel Claw'][f.col % 3] + ' arcade', lines: ['5 coins a game · win up to 120'], actions: [{ a: 'go', label: 'Play (5)', on: cash + bank >= 5 }], mini: true }];
        case 'photo': return [d, { ...base, title: 'Photo booth', lines: ['A strip of 4 photos: +150 score'], actions: [{ a: 'go', label: 'Take photos (8)', on: cash + bank >= 8 }], mini: true }];
        case 'fountain': return [d, { ...base, title: 'Wishing fountain', lines: ['Toss a coin for luck'], actions: [{ a: 'go', label: 'Toss a coin (1)', on: cash + bank >= 1 }], mini: true }];
        case 'vending': { const b = WL.buildingById.get(def.bid), city = b && W_CITIES.find(c => c.id === b.city); return [d, { ...base, title: 'Vending machine', lines: [def.theme.name], actions: worldShopActions(client, ['drink', 'lemonade'], city), mini: true }]; }
        case 'directory': {
            const b = WL.buildingById.get(def.bid), lines = [];
            for (let lv = 1; lv <= def.levels; lv++) { const L2 = worldInteriorDef('mall:' + def.bid + ':' + lv); lines.push(L2.casino ? `Level ${lv} · 🎰 Casino: roulette, blackjack, slots, cocktail bar` : `Level ${lv} · ${MALL_FLOORS[L2.theme.ft].name}: ` + [...new Set(L2.stations.filter(q => q.shop).map(q => SHOP_KINDS[q.shop].ic + ' ' + SHOP_KINDS[q.shop].name))].join(', ')); }
            return [d, { ...base, title: (b && b.nm || 'Mall') + ' directory', lines, actions: [] }];
        }
        case 'roulette': return [d, { ...base, title: `🎡 Roulette · table ${f.n}`, lines: ['Bet on a number, red or black, odd/even, highs, lows, dozens or columns', 'A single number pays 35 to 1', `Cash ${fmtMoney(cash)} · bank ${fmtMoney(bank)}`], actions: [{ a: 'play', label: '🎡 Take a seat', on: cash + bank > 0 }] }];
        case 'blackjack': return [d, { ...base, title: `🃏 Blackjack · table ${f.n}`, lines: ['Beat the dealer without going over 21', 'Blackjack pays 3 to 2 · dealer stands on all 17s', `Cash ${fmtMoney(cash)} · bank ${fmtMoney(bank)}`], actions: [{ a: 'play', label: '🃏 Take a seat', on: cash + bank > 0 }] }];
        case 'slots': return [d, { ...base, title: `🎰 ${f.nm}`, lines: ['Three reels, one payline · 💎💎💎 pays 400×', `Cash ${fmtMoney(cash)} · bank ${fmtMoney(bank)}`], actions: [{ a: 'play', label: '🎰 Play', on: cash + bank > 0 }], mini: true }];
        case 'vr': return [d, { ...base, title: 'VR Arena', lines: ['Five minutes in a virtual dogfight: +400 score, +25% speed for 60 s'], actions: [{ a: 'go', label: 'Put on the headset (15)', on: cash + bank >= 15 }], mini: true }];
        case 'petpen': return [d, { ...base, title: 'Puppy pen', lines: ['Cuddle the puppies: +20% health'], actions: [{ a: 'go', label: 'Pet the puppies', on: true }], mini: true }];
        case 'elevator': return [d, { ...base, title: 'Glass elevator', lines: [`You are on level ${def.lv}`], actions: Array.from({ length: def.levels }, (_, i) => ({ a: 'lv' + (i + 1), label: i + 1 === def.lv ? `Level ${i + 1} (here)` : `Level ${i + 1}`, on: i + 1 !== def.lv })) }];
        case 'board': {
            const A = WL.airportByCity.get(def.ap), now = Date.now(), deps = [];
            for (const l of airNet().from.get(A.city) || []) for (let k = Math.ceil((now - 60000 - l.off) / l.per), n = 0; n < 2; k++, n++) deps.push({ l, k, dep: k * l.per + l.off });
            deps.sort((p, q) => p.dep - q.dep);
            const lines = deps.slice(0, A.mega ? 12 : 8).map(({ l, k, dep }) => { const B = WL.airportByCity.get(l.to), S = A.stands[airStands(l, k).sd], g = S.g, tg = apTermOf(A, S), left = dep - now;
                return `${worldLocalClockAt(A, dep)}  ${l.fn.padEnd(6)} ${B.code} ${W_CITIES.find(c => c.id === l.to).name.padEnd(17)} Gate ${String(g).padEnd(3)}${A.mega ? (tg ? ' T' + tg : ' Bus') + ' ' : ''}${left <= 0 ? 'Departed' : left < 40000 ? 'Final call' : left < AIR_BOARD ? 'Boarding' : 'in ' + worldMinSec(left)}`; });
            return [d, { ...base, title: '✈ Departures', lines: [...lines, 'Buy a boarding pass at any check-in desk'], actions: [] }];
        }
        case 'tickets': {
            const A = WL.airportByCity.get(def.ap), l = worldTicketLeg(w, A), it = w.itin;
            return [d, { ...base, kind: 'tickets', title: `✈ ${A.code} check-in · all airlines · desk ${f.n}`, cards: true, pick: true,
                lines: [l ? `Your ticket: ${AIRLINES[l.al].name} ${l.fn} ${A.code} → ${WL.airportByCity.get(l.to).code}${it.legs.length > 1 ? ` (then ${it.legs.slice(it.i + 1).map(q => q.fn).join(', ')})` : ''}. Go through security to the gate.` : 'Choose a flight. Direct, or change planes at a hub on one ticket. Pay with cash or from the bank.'],
                actions: airItinActions(client, A) }];
        }
        case 'train': {
            const A = WL.airportByCity.get(def.ap); if (!A || !A.mega) return null;
            const gt = m => { const g = A.stands.filter(q => (q.t || 0) === m).map(q => q.g); return g.length ? `gates ${Math.min(...g)}–${Math.max(...g)}` : ''; };
            return [d, { ...base, title: `🚝 SkyTrain · ${s.side === 'air' ? 'airside' : 'landside'}`, lines: [`You are in Terminal ${def.tno} (${gt(def.tno)})`, s.side === 'air' ? 'Airside: stay past security between terminals' : 'Landside: between the check-in halls'],
                actions: A.terms.filter(t => t.n !== def.tno).map(t => ({ a: 't' + t.n, label: `🚝 Terminal ${t.n} · ${gt(t.n)}`, on: true })) }];
        }
        case 'gate': {
            const A = WL.airportByCity.get(def.ap), l = worldTicketLeg(w, A), B = l && WL.airportByCity.get(l.to), cB = B && W_CITIES.find(c => c.id === B.city);
            if (!l) return [d, { ...base, title: `Gates · ${A.code}${def.tno ? ' · Terminal ' + def.tno : ''}`, lines: ['No boarding pass – buy one at check-in or on your phone'], actions: [] }];
            const tg = apTermOf(A, A.stands[(l.sd || 0) % A.stands.length]);
            if (def.tno && tg && tg !== def.tno) return [d, { ...base, title: `Gate ${l.gate} is in Terminal ${tg}`, lines: [`${AIRLINES[l.al].name} ${l.fn} · ${A.code} → ${B.code} ${cB.name}`, `Take the airside SkyTrain to Terminal ${tg} – departs ${worldLocalClockAt(A, l.dep)} local`], actions: [] }];
            const now = Date.now(), open = now >= l.dep - AIR_BOARD, left = l.dep - now;
            return [d, { ...base, title: `Gate ${l.gate} · ${A.code}`, dep: l.dep, lines: [`${AIRLINES[l.al].name} ${l.fn} · ${A.code} → ${B.code} ${cB.name}`, `${AIRCRAFT[l.ac].name} · ${w.itin.cls === 'J' ? 'Business' : 'Economy'} · departs ${worldLocalClockAt(A, l.dep)} local`,
                open ? (left < 40000 ? `🔴 Final call – doors close in ${worldMinSec(left)}` : `🟢 Boarding now – doors close in ${worldMinSec(left)}`) : `Boarding opens in ${worldMinSec(left - AIR_BOARD)} · have a coffee or browse the duty free`],
                actions: [{ a: 'board', label: open ? `Board ${l.fn} to ${cB.name}` : `Boarding opens in ${worldMinSec(left - AIR_BOARD)}`, on: open }] }];
        }
    }
    if (s.use.startsWith('shop:')) {
        const kind = s.use.slice(5), A = def.ap && WL.airportByCity.get(def.ap), city = W_CITIES.find(c => c.id === def.ap) || null;
        return [d, { ...base, kind: 'shop', ctx: { city, items: SHOP_KINDS[kind].items }, title: (kind === 'souvenir' ? 'Duty Free' : SHOP_KINDS[kind].name) + (A ? ' · ' + A.code : ''), lines: ['Airport prices'], actions: worldShopActions(client, SHOP_KINDS[kind].items, city), pick: true }];
    }
    return null;
}
// ---- casino: server-authoritative roulette, blackjack and slots ------------------------------------------------------
// Bets come out of cash first, then the bank (like any purchase). Winnings are paid into the bank, so they can't be lost on death.
const CASINO_MAX_BET = 100000;
const ROUL_RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const SLOT_W = [28, 24, 18, 14, 9, 5, 2], SLOT_3 = [6, 8, 15, 20, 40, 100, 400];     // cherry lemon bell melon star seven diamond; RTP about 95%
function casinoSlotSym() { let r = crypto.randomInt(100); for (let i = 0; i < SLOT_W.length; i++) { if (r < SLOT_W[i]) return i; r -= SLOT_W[i]; } return 0; }
function casinoSlotPay(l) {
    if (l[0] === l[1] && l[1] === l[2]) return SLOT_3[l[0]];
    const two = i => l.filter(x => x === i).length === 2;
    return two(6) ? 25 : two(5) ? 10 : two(0) ? 2 : two(2) ? 1 : 0;
}
function casinoRoulMul(t, k, n) {
    switch (t) {
        case 'num': return k === n ? 36 : 0;
        case 'red': return n && ROUL_RED.has(n) ? 2 : 0;
        case 'black': return n && !ROUL_RED.has(n) ? 2 : 0;
        case 'odd': return n && n % 2 ? 2 : 0;
        case 'even': return n && n % 2 === 0 ? 2 : 0;
        case 'low': return n >= 1 && n <= 18 ? 2 : 0;
        case 'high': return n >= 19 ? 2 : 0;
        case 'dozen': return n && Math.ceil(n / 12) === k ? 3 : 0;
        case 'col': return n && ((n - 1) % 3) + 1 === k ? 3 : 0;
    }
    return 0;
}
function bjVal(cards) { let t = 0, a = 0; for (const c of cards) { const r = c % 13; t += r === 0 ? 11 : r >= 9 ? 10 : r + 1; if (!r) a++; } while (t > 21 && a) { t -= 10; a--; } return { t, soft: a > 0 }; }
function bjDraw(w) {
    if (!w.bjShoe || w.bjShoe.length < 60) { const s = []; for (let d = 0; d < 6; d++) for (let c = 0; c < 52; c++) s.push(c); for (let i = s.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [s[i], s[j]] = [s[j], s[i]]; } w.bjShoe = s; }
    return w.bjShoe.pop();
}
function casinoStation(client, g, tid) {
    const def = client.room && client.room.def, p = client.player; if (!def || !def.casino || !p) return null;
    const s = def.stations.find(q => q.id === tid && q.use === g); if (!s) return null;
    return Math.hypot(s.x - p.x, s.y - p.y) < s.r + 90 ? s : null;
}
function casinoBalance(client) { const w = client.world; w.bankCoins = worldBankCoins(client); return { cash: Math.floor(w.sessionCoins || 0), bank: w.bankCoins }; }
function casinoPayout(client, amt) {
    if (amt <= 0) return; Users.addCoins(client.dbId, Math.round(amt));
    client.world.bankCoins = worldBankCoins(client); worldPushProfile(client); worldPushState(client);
}
function casinoFx(client, s, g, extra) {
    const room = client.room; if (!room) return;
    for (const c of room.clients) sendWorld(c, 'world_casino_fx', { key: room.scene, fi: s.fi, g, name: client.player ? client.player.name : '', ...extra });
}
function casinoOpen(client, s) {
    const room = client.room, f = room.def.furn[s.fi]; room.casinoHist = room.casinoHist || {};
    if (s.use === 'blackjack' && client.world.bj && !client.world.bj.done) { client.world.bj = null; }   // walking away forfeits a hand in play
    sendWorld(client, 'casino_open', { g: s.use, tid: s.id, name: s.use === 'slots' ? f.nm : (s.use === 'roulette' ? 'Roulette' : 'Blackjack') + ' · table ' + f.n, max: CASINO_MAX_BET, hist: room.casinoHist[s.id] || [], ...casinoBalance(client) });
}
function worldCasino(client, d) {
    const w = client.world, g = String(d.g || ''), s = casinoStation(client, g, String(d.tid || '')), now = Date.now();
    if (!s) { sendWorld(client, 'casino_res', { g, err: 'Walk back to the table to keep playing.' }); return; }
    w.casinoT = w.casinoT || {};
    const gap = { roulette: 2500, slots: 700, blackjack: 200 }[g] || 500;
    if (now - (w.casinoT[g] || 0) < gap) return; w.casinoT[g] = now;
    const room = client.room; room.casinoHist = room.casinoHist || {};
    const takeBet = amt => { if (!(amt >= 1) || amt > CASINO_MAX_BET) { sendWorld(client, 'casino_res', { g, err: `Bets are 1 to ${fmtMoney(CASINO_MAX_BET)} coins.` }); return false; } if (!worldPayToll(client, amt)) { sendWorld(client, 'casino_res', { g, err: "You don't have that much.", ...casinoBalance(client) }); return false; } return true; };
    if (g === 'roulette') {
        const OK = { num: [0, 36], red: 0, black: 0, odd: 0, even: 0, low: 0, high: 0, dozen: [1, 3], col: [1, 3] };
        const bets = (Array.isArray(d.bets) ? d.bets : []).slice(0, 60).map(b => ({ t: String(b.t), k: b.k | 0, amt: Math.floor(+b.amt || 0) })).filter(b => b.t in OK && b.amt >= 1 && (!Array.isArray(OK[b.t]) || (b.k >= OK[b.t][0] && b.k <= OK[b.t][1])));
        const total = bets.reduce((a, b) => a + b.amt, 0); if (!bets.length) return;
        if (!takeBet(total)) return;
        const n = crypto.randomInt(37); let win = 0; const res = bets.map(b => { const m = casinoRoulMul(b.t, b.k, n); win += b.amt * m; return m; });
        casinoPayout(client, win);
        const h = room.casinoHist[s.id] = [n, ...(room.casinoHist[s.id] || [])].slice(0, 14);
        sendWorld(client, 'casino_res', { g, n, res, win, total, hist: h, ...casinoBalance(client) });
        casinoFx(client, s, g, { n, win, big: win >= Math.max(500, total * 8) ? 1 : 0 });
        w.prog && client.player && client.player.addXP(Math.min(500, 5 + Math.floor(total / 20)));
    } else if (g === 'slots') {
        const bet = Math.floor(+d.bet || 0); if (!takeBet(bet)) return;
        const l = [casinoSlotSym(), casinoSlotSym(), casinoSlotSym()], mul = casinoSlotPay(l), win = bet * mul;
        casinoPayout(client, win);
        sendWorld(client, 'casino_res', { g, l, mul, win, bet, ...casinoBalance(client) });
        casinoFx(client, s, g, { l, win, big: mul >= 40 ? 1 : 0 });
        client.player && client.player.addXP(Math.min(300, 2 + Math.floor(bet / 25)));
    } else if (g === 'blackjack') {
        const act = String(d.act || ''); let bj = w.bj;
        const view = () => { const pv = bjVal(bj.p), dv = bjVal(bj.d); return { g, act, p: bj.p, d: bj.done ? bj.d : [bj.d[0], -1], pt: pv.t, psoft: pv.soft, dt: bj.done ? dv.t : bjVal([bj.d[0]]).t, done: bj.done ? 1 : 0, res: bj.res || '', bet: bj.bet, win: bj.win || 0, canDouble: !bj.done && bj.p.length === 2 ? 1 : 0, ...casinoBalance(client) }; };
        const finish = () => {
            const pv = bjVal(bj.p).t; let dv = bjVal(bj.d).t;
            if (pv > 21) bj.res = 'bust';
            else { while (dv < 17) { bj.d.push(bjDraw(w)); dv = bjVal(bj.d).t; } bj.res = dv > 21 ? 'dbust' : pv > dv ? 'win' : pv < dv ? 'lose' : 'push'; }
            bj.win = bj.res === 'win' || bj.res === 'dbust' ? bj.bet * 2 : bj.res === 'push' ? bj.bet : 0; bj.done = true;
            casinoPayout(client, bj.win);
            casinoFx(client, s, g, { win: bj.win, res: bj.res, big: bj.win >= Math.max(1000, bj.bet * 2) && bj.bet >= 500 ? 1 : 0 });
        };
        if (act === 'deal') {
            if (bj && !bj.done) return;
            const bet = Math.floor(+d.bet || 0); if (!takeBet(bet)) return;
            bj = w.bj = { bet, p: [bjDraw(w)], d: [bjDraw(w)], done: false, tid: s.id }; bj.p.push(bjDraw(w)); bj.d.push(bjDraw(w));
            const pb = bjVal(bj.p).t === 21, db = bjVal(bj.d).t === 21;
            if (pb || db) { bj.done = true; bj.res = pb && db ? 'push' : pb ? 'bj' : 'dbj'; bj.win = bj.res === 'push' ? bet : bj.res === 'bj' ? Math.floor(bet * 2.5) : 0; casinoPayout(client, bj.win); casinoFx(client, s, g, { win: bj.win, res: bj.res, big: bj.res === 'bj' && bet >= 200 ? 1 : 0 }); }
            client.player && client.player.addXP(Math.min(300, 3 + Math.floor(bet / 25)));
        } else {
            if (!bj || bj.done || bj.tid !== s.id) return;
            if (act === 'hit') { bj.p.push(bjDraw(w)); const t = bjVal(bj.p).t; if (t >= 21) finish(); }
            else if (act === 'stand') finish();
            else if (act === 'double') { if (bj.p.length !== 2) return; if (!takeBet(bj.bet)) return; bj.bet *= 2; bj.p.push(bjDraw(w)); finish(); }
            else return;
        }
        sendWorld(client, 'casino_res', view());
    }
}
function worldTicketValid(w, A) { return !!worldTicketLeg(w, A); }
function worldUse(client, s, a, extra) {
    const w = client.world, p = client.player, room = client.room, def = room.def, now = Date.now(), max = p.getEffectiveMaxHp();
    w.useCd = w.useCd || {};
    const cd = (k, ms) => { if (now - (w.useCd[k] || 0) < ms) { worldNotice(client, `Not yet – try again in ${Math.ceil((ms - (now - w.useCd[k])) / 1000)} s.`); return false; } w.useCd[k] = now; return true; };
    if (INT_TOGGLES[s.use]) {
        room.fstate = room.fstate || {};
        if (s.use === 'lights') room.fstate.off = room.fstate.off ? 0 : 1; else room.fstate[s.fi] = room.fstate[s.fi] ? 0 : 1;
        worldFurnPush(room); return;
    }
    switch (s.use) {
        case 'fridge': if (cd('fridge', 45000)) { p.hp = Math.min(max, p.hp + max * 0.3); worldNotice(client, '🥪 You grab a snack from the fridge: +30% health.', { level: 'good' }); } break;
        case 'coffee': if (cd('coffee', 60000)) { p.worldSpeedUntil = Math.max(now, p.worldSpeedUntil || 0) + 30000; worldNotice(client, '☕ Fresh coffee: +25% speed for 30 s.', { level: 'good' }); } break;
        case 'bath': if (cd('bath', 90000)) { p.hp = Math.min(max, p.hp + max * 0.2); p.worldSpeedUntil = Math.max(now, p.worldSpeedUntil || 0) + 45000; worldNotice(client, '🚿 Refreshed: +20% health, +25% speed for 45 s.', { level: 'good' }); } break;
        case 'pc': case 'atm': worldDeposit(client); break;
        case 'arcade': {
            if (!worldPayToll(client, 5)) return;
            const r = Math.random(), win = r < 0.05 ? 120 : r < 0.2 ? 25 + Math.floor(Math.random() * 16) : r < 0.5 ? 5 + Math.floor(Math.random() * 11) : 0;
            p.addXP(30); if (win) { w.sessionCoins += win; worldNotice(client, win >= 120 ? `🎰 JACKPOT! +${win} coins!` : `🕹 You win ${win} coins!`, { level: 'good', sessionCoins: w.sessionCoins }); } else worldNotice(client, '🕹 GAME OVER. Insert coin to continue…');
            worldPushState(client); break;
        }
        case 'photo': if (worldPayToll(client, 8)) { p.addXP(150); worldNotice(client, '📸 Flash! Flash! Flash! Flash! A photo strip to remember: +150 score.', { level: 'good' }); } break;
        case 'fountain': if (worldPayToll(client, 1)) { p.worldSpeedUntil = Math.max(now, p.worldSpeedUntil || 0) + 30000; worldNotice(client, ['🪙 Plop. You feel lucky: +25% speed for 30 s.', '🪙 Your wish is safe with the fountain (+25% speed for 30 s).'][Math.floor(Math.random() * 2)], { level: 'good' }); } break;
        case 'vending': if (a.startsWith('buy:')) { const b = WL.buildingById.get(def.bid); worldBuyItem(client, a.slice(4), b && W_CITIES.find(c => c.id === b.city)); } break;
        case 'elevator': { const lv = Number(a.slice(2)); if (lv >= 1 && lv <= def.levels && lv !== def.lv) { const key = 'mall:' + def.bid + ':' + lv, nd = worldInteriorDef(key), st = nd.stations.find(q => q.use === 'elevator'); worldGoto(client, key, st.x, st.y); } break; }
        case 'tickets': if (a.startsWith('tix:')) worldBuyItin(client, WL.airportByCity.get(def.ap), a.slice(4), extra && extra.cls === 'J' ? 'J' : 'Y'); break;
        case 'roulette': case 'blackjack': case 'slots': casinoOpen(client, s); break;
        case 'vr': if (cd('vr', 20000) && worldPayToll(client, 15)) { p.addXP(400); p.worldSpeedUntil = Math.max(now, p.worldSpeedUntil || 0) + 60000; worldNotice(client, '🥽 You shot down five drones in VR: +400 score, +25% speed for 60 s.', { level: 'good' }); } break;
        case 'petpen': if (cd('petpen', 45000)) { p.hp = Math.min(max, p.hp + max * 0.2); worldNotice(client, '🐶 The puppies love you: +20% health.', { level: 'good' }); } break;
        case 'gate': if (a === 'board') { const A = WL.airportByCity.get(def.ap), l = worldTicketLeg(w, A), tg = l ? apTermOf(A, A.stands[(l.sd || 0) % A.stands.length]) : 0; if (def.tno && tg && tg !== def.tno) { worldNotice(client, `Your gate is in Terminal ${tg} – take the SkyTrain.`); break; } worldBoardWithTicket(client, A); } break;
        case 'train': {
            const m = Number(String(a).slice(1)), A = WL.airportByCity.get(def.ap); if (!A || !A.mega || !A.terms.some(t => t.n === m) || m === def.tno) break;
            const key = worldTermKey(A.city, m), nd = worldInteriorDef(key), st = nd.stations.find(q => q.use === 'train' && q.side === s.side) || nd.spawn;
            worldGoto(client, key, st.x, st.y); worldNotice(client, `🚝 SkyTrain to Terminal ${m} – doors closing… ${A.name}, Terminal ${m}.`); break;
        }
        default: if (s.use.startsWith('shop:') && a.startsWith('buy:')) worldBuyItem(client, a.slice(4), W_CITIES.find(c => c.id === def.ap) || null);
    }
}
function worldBoardWithTicket(client, A) {
    const w = client.world; worldTicketCheck(client); const leg = worldTicketLeg(w, A); if (!leg) return;
    const now = Date.now(); if (leg.dep != null && now < leg.dep - AIR_BOARD) { worldNotice(client, `Boarding for ${leg.fn} opens in ${worldMinSec(leg.dep - AIR_BOARD - now)}.`); return; }
    const S = A.stands[(leg.sd || 0) % A.stands.length];
    if (w.scene !== 'ext') worldGoto(client, 'ext', S.x, S.y);
    worldBoardFlight(client, A, leg);
}
// ---- in-flight service (long-haul screen menu) ----
const INFLIGHT_MENU = {
    meal:      { name: 'In-flight meal', cat: 'dine', price: 28, heal: 100, ic: '🍱' },
    snack:     { name: 'Snack box', cat: 'dine', price: 9, heal: 30, ic: '🥨' },
    noodles:   { name: 'Cup noodles', cat: 'dine', price: 7, heal: 25, ic: '🍜' },
    coffee:    { name: 'Coffee', cat: 'dine', price: 6, heal: 15, speed: 30, ic: '☕' },
    juice:     { name: 'Tropical juice', cat: 'dine', price: 5, heal: 12, ic: '🧃' },
    champagne: { name: 'Glass of champagne', cat: 'dine', price: 35, xp: 300, ic: '🥂' },
    souvenir:  { name: 'Duty-free souvenir (destination)', cat: 'shop', price: 70, souvenir: true, ic: '🎁' },
    perfume:   { name: 'Eau de Nuage perfume', cat: 'shop', price: 60, xp: 500, ic: '🌸' },
    plush:     { name: 'Plush airliner', cat: 'shop', price: 25, xp: 150, ic: '🧸' },
    headset:   { name: 'Noise-cancelling headset', cat: 'shop', price: 45, speed: 60, ic: '🎧' },
    watch:     { name: 'World-time watch', cat: 'shop', price: 120, xp: 1100, ic: '⌚' },
    movie:     { name: 'Movie rental', cat: 'pay', price: 3, xp: 40, ic: '🎬' }
};
function worldInflightOrder(client, id) {
    const w = client.world, p = client.player, f = p && p.flight, it = INFLIGHT_MENU[id]; if (!f || !it) return;
    const city = W_CITIES.find(c => c.id === f.to);
    if (it.souvenir && w.souv.has(city.id)) { worldNotice(client, `You already have a ${city.name} souvenir.`); return; }
    const biz = f.cls === 'J', price = biz && it.cat === 'dine' ? 0 : it.cat === 'pay' && (biz || f.al !== 'HP') ? 0 : it.price;
    if (price && !worldPayToll(client, price)) { worldNotice(client, `That costs ${it.price} coins.`, { level: 'bad' }); return; }
    const max = p.getEffectiveMaxHp(), msg = [];
    if (it.heal) { p.hp = Math.min(max, p.hp + max * it.heal / 100); msg.push(`+${it.heal}% health`); }
    if (it.speed) { p.worldSpeedUntil = Math.max(Date.now(), p.worldSpeedUntil || 0) + it.speed * 1000; msg.push('+25% speed after landing'); }
    if (it.xp) { p.addXP(it.xp); msg.push(`+${it.xp} score`); }
    if (it.souvenir) { w.souv.add(city.id); msg.push(`souvenir ${w.souv.size}/${W_CITIES.length}`); }
    if (it.cat !== 'pay') worldNotice(client, `${it.ic || '🛎'} ${it.name} ${it.cat === 'shop' ? 'is yours' : 'served'} (${price ? '-' + price : biz ? 'complimentary in Business' : 'free'})${msg.length ? ': ' + msg.join(', ') : ''}`, { level: 'good' });
    else if (price) worldNotice(client, `🎬 Enjoy the film (-${price})`, { level: 'good' });
    worldPushState(client);
}

function interiorColliders(def) {
    const out = [];
    for (const w of def.walls) out.push({ t: 0, x: w.x, y: w.y, w: w.w, h: w.h });
    for (const f of def.furn) if (f.solid) out.push(f.r ? { t: 1, x: f.x, y: f.y, r: f.r } : { t: 0, x: f.x, y: f.y, w: f.w, h: f.h });
    return out;
}
// <<WORLD_INTERIORS_END>>

// ===================== PERSISTENT WORLD MODE =====================
// The exterior (WORLD room) is the city + suburbs + farmland built by buildWorldLayout().
// Houses and workplaces are separate interior Rooms players are teleported into.
const WORLD_LAYOUT_VERSION = 7;              // v4: city styles; v5: 1.5x larger continent, interior towns, highway grid, countryside; v6: world and cities 1.5x again, new airports; v7: Central City mega hub (3 terminals)
const WORLD_CARS = [
    { id: 'compact', name: 'Compact', price: 2500,  speed: 6.2,  accel: 0.15, turn: 0.052, color: '#e4e7eb' },
    { id: 'sedan',   name: 'Sedan',   price: 6500,  speed: 8.0,  accel: 0.19, turn: 0.046, color: '#2684d9' },
    { id: 'sport',   name: 'Sport',   price: 18000, speed: 10.4, accel: 0.27, turn: 0.042, color: '#e84d4d' }
];
const WORLD_FIRE_MS = 15 * 60 * 1000;      // online play time allowed between shifts before you are fired
const WORLD_WARN_MS = [5 * 60 * 1000, 60 * 1000];
const WORLD_TASK_MS = 8000;                // one shift task
const WORLD_REHIRE_MS = 3 * 60 * 1000;     // wait after being fired
const WORLD_SAVE_MS = 5000;
const WORLD_CAR_COLORS = ['#e2e7e9', '#286da5', '#b84e46', '#d0ad58', '#5c6975', '#f1f0e9', '#3d7a52', '#7a4f8a'];

// persistent columns: created / migrated by the database worker (see schema() in runDbWorker)

// ---- state ---------------------------------------------------------------------------
let WL = null, WSEED = 0;
const houseOwner = new Map();          // hid -> { owner_id, name, purchased_at }
const parkedCars = new Map();          // user id -> { uid, model, x, y, a, driven, pid }
const worldClients = new Set();
const interiorDefs = new Map();        // scene key -> def (cached)
const traffic = [], peds = [];
let worldNextDyn = 1, worldPidSeq = 1;
const junctionMap = new Map(), roadNodes = new Map(), pcarKeys = new Set(), lineRoads = new Map();

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function sendWorld(client, type, extra = {}) { if (client.ws.readyState === WebSocket.OPEN) wsSendObj(client.ws, ({ type, ...extra })); }
function worldNotice(client, message, extra = {}) { sendWorld(client, 'world_notice', { message, ...extra }); }
function fmtMoney(n) { return Math.floor(n).toLocaleString('en-US'); }
function angDiff(a, b) { let d = (a - b) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; }
function worldZone(x, y) {
    const c = worldCityAt(x, y); if (!c) return 3;
    const dx = wrapDx(x - c.cx), dy = y - c.cy, nd = Math.hypot(dx, dy) / cityBorderAt(c, Math.atan2(dy, dx));
    return nd < 0.2 ? 0 : nd < 0.5 ? 1 : nd < 0.95 ? 2 : 3;
}
function rectDist(x, y, r) { const dx = Math.max(r.x - x, 0, x - (r.x + r.w)), dy = Math.max(r.y - y, 0, y - (r.y + r.h)); return Math.hypot(dx, dy); }

// ---- world bootstrap -------------------------------------------------------------------
// worldInit (once, at startup): read the seed, build the layout (pure CPU work), migrate old saves, then load company
// levels, house ownership and parked cars – every database step awaited from the worker.
let WORLD_READY = null;
function ensureWorld() { return WORLD_READY || (WORLD_READY = worldInit().catch(e => { WORLD_READY = null; throw e; })); }
// ---- World Mode memory -------------------------------------------------------------------------------------------
// The world layout and everything derived from it is ~300 MB. It is built when the first player joins World Mode and
// released after WORLD_IDLE_UNLOAD_MIN minutes (default 20) with nobody in it. Everything that matters is already in
// the database (players save on leaving, houses / companies / cars save as they change), so the next join rebuilds it.
const WORLD_IDLE_UNLOAD_MS = Math.max(0, +(process.env.WORLD_IDLE_UNLOAD_MIN ?? 20)) * 60000;
let worldEmptySince = 0;
function worldUnload() {
    if (!WL || worldClients.size || taxiRides.size) return false;
    traffic.length = 0; peds.length = 0;
    worldRoom.entities = []; worldRoom.bullets = []; worldRoom.drones = [];
    for (const k of Object.keys(interiorRooms)) delete interiorRooms[k];
    houseOwner.clear(); parkedCars.clear(); junctionMap.clear(); roadNodes.clear(); pcarKeys.clear(); lineRoads.clear();
    AIR_DUR.clear(); AIR_NET = null; AIR_SLOTS.clear(); AIR_OCC.clear(); AIR_HORIZON = 0; AIR_SLOT_LOG = [];
    companyState.clear(); interiorDefs.clear(); fieldLastActive.clear();
    WL = null; WORLD_READY = null; worldEmptySince = 0;
    console.log('[World] nobody has played World Mode for a while – released its memory (it rebuilds on the next join).');
    return true;
}
setInterval(() => {
    if (!WL || !WORLD_IDLE_UNLOAD_MS) return;
    if (worldClients.size || taxiRides.size) { worldEmptySince = 0; return; }
    if (!worldEmptySince) worldEmptySince = Date.now();
    else if (Date.now() - worldEmptySince > WORLD_IDLE_UNLOAD_MS) worldUnload();
}, 30000);
async function worldInit() {
    let row = await DB.get('SELECT seed, layout_version FROM world_meta WHERE id=1');
    if (!row) {
        const seed = crypto.randomInt(1, 0x7fffffff);
        await DB.run('INSERT INTO world_meta(id,seed,created_at,layout_version) VALUES(1,?,?,?)', seed, Date.now(), WORLD_LAYOUT_VERSION);
        row = { seed, layout_version: WORLD_LAYOUT_VERSION };
    }
    worldBuild(row.seed);
    if (row.layout_version < WORLD_LAYOUT_VERSION) await worldMigrateLayout(row.layout_version);
    await worldLoadCompanies();
    houseOwner.clear();
    for (const h of await DB.all('SELECT h.id, h.owner_id, h.purchased_at, u.username FROM world_houses h LEFT JOIN users u ON u.id = h.owner_id WHERE h.owner_id IS NOT NULL'))
        houseOwner.set(h.id, { owner_id: h.owner_id, name: h.username || 'Resident', purchased_at: h.purchased_at || 0 });
    parkedCars.clear();
    for (const p of await DB.all('SELECT user_id, owned_car, car_x, car_y, car_a FROM world_players WHERE owned_car IS NOT NULL')) {
        if (!WORLD_CARS.find(c => c.id === p.owned_car)) continue;
        let pos = (p.car_x != null && p.car_y != null) ? { x: p.car_x, y: p.car_y, a: p.car_a || 0 } : worldFindFreeBay(p.user_id);
        parkedCars.set(p.user_id, { uid: p.user_id, model: p.owned_car, x: pos.x, y: pos.y, a: pos.a, driven: false, pid: worldPidSeq++ });
    }
    return WSEED;
}
// Builds the layout and the derived road / airport indexes for a seed. No database access.
function worldBuild(seed) {
    WSEED = seed;
    const t0 = Date.now();
    WL = buildWorldLayout(WSEED);
    console.log(`[World] Built ${W_CITIES.length} cities, ${WL.airports.length} airports, ${WL.buildings.length} buildings in ${Date.now() - t0} ms.`);
    WL.dealerLots = WL.lots.filter(l => l.dealer);
    WL.airportByCity = new Map(WL.airports.map(a => [a.city, a]));
    { const t1 = Date.now(); AIR_NET = null; AIR_DUR.clear(); for (const l of airNet().legs) { l.dur = airDur(l); l.mins = Math.round(l.dur / 6000) / 10; } for (const A of WL.airports) A._itins = null; console.log(`[World] Timetable: ${airNet().legs.length} legs, block times flown in ${Date.now() - t1} ms.`); }
    // Road network for NPC traffic, in every city: junctions keyed by their global grid position, roads found by line + position.
    junctionMap.clear(); roadNodes.clear(); pcarKeys.clear(); lineRoads.clear();
    for (const r of WL.allRoads) {
        if (r.c === 'x') continue;
        r.gk = Math.round((r.p - (r.a === 'v' ? W_CX : W_CY)) / W_S);
        const key = r.a + r.gk; if (!lineRoads.has(key)) lineRoads.set(key, []); lineRoads.get(key).push(r);
        roadNodes.set(r, []);
    }
    for (const j of WL.junctions.concat(WL.xjunctions)) {
        const kx = Math.round((j.x - W_CX) / W_S), ky = Math.round((j.y - W_CY) / W_S);
        junctionMap.set(kx + ',' + ky, j);
        const v = worldRoadFor('v', kx, j.y), h = worldRoadFor('h', ky, j.x);
        if (v) roadNodes.get(v).push(j.y); if (h) roadNodes.get(h).push(j.x);
    }
    for (const a of roadNodes.values()) a.sort((p, q) => p - q);
    for (const c of WL.pcars) pcarKeys.add(Math.round(c.x) + ',' + Math.round(c.y));
}
// The road (city street, not highway) on grid line `k` of `axis` that passes position `s` along it.
function worldRoadFor(axis, k, s) {
    const list = lineRoads.get(axis + k); if (!list) return null;
    for (const r of list) if (Math.abs(s - r.o) <= r.e + 1) return r;
    return null;
}
// Layout v3 (bigger organic cities, 8 cities on a wrapping globe): every coordinate changed. Saved players are
// moved to the same relative spot in their city, owned houses to the nearest free house there, and parked
// cars back to the dealership car park (they could otherwise end up inside a new building).
async function worldMigrateLayout(fromVersion) {
    const OLD_C = 25200, OLD = { central: [25200, 25200], port: [475200, 25200], highmoor: [25200, 475200], solana: [475200, 475200] };
    const V5 = { gap: 675000, cx: 1012500, cy: 75600 };
    const mapOld = (x, y) => {
        if (fromVersion >= 6) return { x, y };                         // v6 → v7: same world; only Central City's airport district was rebuilt
        if (fromVersion >= 5) {                                        // v5 (675 000-unit spacing): same spot relative to the nearest city, 1.5x further out
            let best = null, bd = Infinity;
            for (const c of W_CITIES) { const ox = V5.cx + Math.round((c.col - 1) * V5.gap / W_S) * W_S, oy = V5.cy + Math.round(c.row * V5.gap / W_S) * W_S, d = Math.hypot(x - ox, y - oy); if (d < bd) { bd = d; best = [c, ox, oy]; } }
            const [c, ox, oy] = best; return { x: c.cx + (x - ox) * W_SCALE, y: c.cy + (y - oy) * W_SCALE };
        }
        if (fromVersion >= 3) {                                        // v3/v4 continent (450 000-unit spacing): keep the offset from the nearest city
            let best = null, bd = Infinity;
            for (const c of W_CITIES) { if (!Number.isInteger(c.col) || !Number.isInteger(c.row)) continue; const ox = 225000 + c.col * 450000, oy = 50400 + c.row * 450000, d = Math.hypot(x - ox, y - oy); if (d < bd) { bd = d; best = [c, ox, oy]; } }
            const [c, ox, oy] = best; return { x: c.cx + (x - ox), y: c.cy + (y - oy) };
        }
        let best = 'central', bd = Infinity;
        for (const [id, [ox, oy]] of Object.entries(OLD)) { const d = Math.hypot(x - ox, y - oy); if (d < bd) { bd = d; best = id; } }
        const c = W_CITIES.find(q => q.id === best), o = OLD[best], k = c.size / 18000;
        return { x: c.cx + (x - o[0]) * k, y: c.cy + (y - o[1]) * k };
    };
    const players = await DB.all('SELECT user_id, x, y FROM world_players');
    const oldHouses = await DB.all('SELECT * FROM world_houses WHERE owner_id IS NOT NULL ORDER BY purchased_at');
    const taken = new Set(), list = [];                                // the whole migration is one transaction in the worker
    for (const p of players) {
        if (p.x == null || p.y == null) continue;
        const n = fromVersion >= 6 ? mapOld(W_CX + p.x, W_CY + p.y) : fromVersion >= 5 ? mapOld(V5.cx + p.x, V5.cy + p.y) : fromVersion >= 3 ? mapOld(450000 / 2 + 450000 + p.x, 50400 + p.y) : mapOld(OLD_C + p.x, OLD_C + p.y);   // v3/v4 stored positions relative to the old Central City
        list.push(['UPDATE world_players SET x=?, y=? WHERE user_id=?', [Math.round(n.x - W_CX), Math.round(n.y - W_CY), p.user_id]]);
    }
    if (fromVersion >= 6) {                                           // only cars parked in or near the rebuilt airport go back to the dealership
        const b = WL.airportByCity.get('central').blk, m = 3000;
        list.push(['UPDATE world_players SET car_x=NULL, car_y=NULL, car_a=NULL WHERE car_x BETWEEN ? AND ? AND car_y BETWEEN ? AND ?', [b.x - m, b.x + b.w + m, b.y - m, b.y + b.h + m]]);
    } else list.push(['UPDATE world_players SET car_x=NULL, car_y=NULL, car_a=NULL']);
    list.push(['UPDATE world_players SET stay_bid=NULL, stay_until=NULL']);   // hotel stays point at buildings that no longer exist
    list.push(['DELETE FROM world_houses']);
    for (const h of oldHouses) {
        const t = fromVersion < 2 ? mapOld(OLD_C + h.x, OLD_C + h.y) : mapOld(h.x, h.y);   // v2+ store absolute positions
        let best = null, bd = Infinity;
        for (const b of WL.houses) { if (taken.has(b.hid)) continue; const d = (b.x + b.w / 2 - t.x) ** 2 + (b.y + b.h / 2 - t.y) ** 2; if (d < bd) { bd = d; best = b; } }
        if (!best) continue;
        taken.add(best.hid);
        list.push(['INSERT OR REPLACE INTO world_houses(id,owner_id,price,x,y,purchased_at,last_seen) VALUES(?,?,?,?,?,?,?)', [best.hid, h.owner_id, h.price || best.price, best.x + best.w / 2, best.y + best.h / 2, h.purchased_at, h.last_seen]]);
    }
    list.push(['UPDATE world_meta SET layout_version=? WHERE id=1', [WORLD_LAYOUT_VERSION]]);
    await DB.tx(list);
    console.log(`[World] Migrated to layout v${WORLD_LAYOUT_VERSION}: ${players.length} player(s), ${taken.size} owned house(s); ${fromVersion >= 6 ? 'cars parked at the old Central City airport' : 'parked cars'} returned to the dealership.`);
}
// New seed: the layout is rebuilt here and now (no gap without a world); the database catches up in one transaction.
function worldRegenerate() {
    const seed = crypto.randomInt(1, 0x7fffffff);
    if (!WL) {                                          // not loaded right now: just change the seed; the next join builds it
        DB.wtx([['DELETE FROM world_meta WHERE id=1'], ['DELETE FROM world_houses'], ['UPDATE world_players SET car_x=NULL, car_y=NULL, car_a=NULL'],
            ['INSERT INTO world_meta(id,seed,created_at,layout_version) VALUES(1,?,?,?)', [seed, Date.now(), WORLD_LAYOUT_VERSION]]]);
        WSEED = seed; WORLD_READY = null; return;
    }
    DB.wtx([['DELETE FROM world_meta WHERE id=1'], ['DELETE FROM world_houses'], ['UPDATE world_players SET car_x=NULL, car_y=NULL, car_a=NULL'],
        ['INSERT INTO world_meta(id,seed,created_at,layout_version) VALUES(1,?,?,?)', [seed, Date.now(), WORLD_LAYOUT_VERSION]]]);
    for (const c of [...worldClients]) sendWorld(c, 'world_reload');
    worldRoom.entities = worldRoom.entities.filter(e => e.isPlayer);
    traffic.length = 0; peds.length = 0; WL = null;
    worldBuild(seed); worldAssignBranches();
    houseOwner.clear();
    const cars = [...parkedCars.values()]; parkedCars.clear();          // every car goes back to a dealership bay in the new world
    for (const pc of cars) { const pos = worldFindFreeBay(pc.uid); parkedCars.set(pc.uid, { ...pc, x: pos.x, y: pos.y, a: pos.a, driven: false }); }
    WORLD_READY = Promise.resolve(WSEED);
}

// ---- parking ------------------------------------------------------------------------------
function worldBayFree(bay, ignoreUid) {
    if (pcarKeys.has(Math.round(bay.x) + ',' + Math.round(bay.y))) return false;
    for (const pc of parkedCars.values()) if (pc.uid !== ignoreUid && Math.abs(pc.x - bay.x) < 34 && Math.abs(pc.y - bay.y) < 34) return false;
    return true;
}
function worldFindFreeBay(ignoreUid, nearX, nearY) {
    const nx = nearX ?? WL.dealer.x, ny = nearY ?? WL.dealer.y;
    for (const lots of [WL.dealerLots, WL.lots.filter(l => !l.dealer && Math.hypot(l.x + l.w / 2 - nx, l.y + l.h / 2 - ny) < 4000).sort((a, b) => Math.hypot(a.x - nx, a.y - ny) - Math.hypot(b.x - nx, b.y - ny))]) {
        const cands = [];
        for (const lot of lots) for (const bay of lotBays(lot)) if (worldBayFree(bay, ignoreUid)) cands.push(bay);
        if (cands.length) { cands.sort((a, b) => Math.hypot(a.x - nx, a.y - ny) - Math.hypot(b.x - nx, b.y - ny)); return cands[0]; }
    }
    return { x: WL.dealer.door.x + 80, y: WL.dealer.door.y + 120, a: 0 };
}
function worldSnapToBay(x, y, uid) {
    for (const lot of WL.lots) {
        if (x < lot.x - 20 || x > lot.x + lot.w + 20 || y < lot.y - 20 || y > lot.y + lot.h + 20) continue;
        let best = null, bd = 80;
        for (const bay of lotBays(lot)) { const d = Math.hypot(bay.x - x, bay.y - y); if (d < bd && worldBayFree(bay, uid)) { bd = d; best = bay; } }
        if (best) return best;
    }
    return null;
}

// ---- collision helpers ---------------------------------------------------------------------
const _circ = [];
function worldCarCircles(x, y, a) { const c = Math.cos(a), s = Math.sin(a); _circ.length = 0; for (const o of [-17, 0, 17]) _circ.push({ x: x + c * o, y: y + s * o, r: 14 }); return _circ; }
function worldDynCars(x, y, range, skipUid, skipTraffic) {
    const out = [];
    for (const pc of parkedCars.values()) { if (pc.driven || pc.uid === skipUid) continue; if (Math.abs(pc.x - x) < range && Math.abs(pc.y - y) < range) out.push(pc); }
    if (!skipTraffic) for (const t of traffic) if (Math.abs(t.x - x) < range && Math.abs(t.y - y) < range) out.push(t);
    return out;
}
function worldPushOutOfCars(pos, r, skipUid) {
    for (const car of worldDynCars(pos.x, pos.y, 90, skipUid, false)) {
        for (const c of worldCarCircles(car.x, car.y, car.a)) {
            const dx = pos.x - c.x, dy = pos.y - c.y, rr = r + c.r, d2 = dx * dx + dy * dy;
            if (d2 < rr * rr) { const d = Math.sqrt(d2) || 0.001; pos.x = c.x + dx / d * rr; pos.y = c.y + dy / d * rr; }
        }
    }
}
// On-foot tank vs buildings, trees, benches, walls and cars. Called from Entity.update().
function worldCollideEntity(e) {
    const room = e.room, pos = { x: e.x, y: e.y };
    if (room.worldKind === 'interior') { for (const c of room.colliders) collidePush(pos, e.radius, c); }
    else if (WL) { layoutPushOut(WL, pos, e.radius); worldPushOutOfCars(pos, e.radius, null); }
    e.x = pos.x; e.y = pos.y;
}
// Driven car: bicycle-style steering, 3-circle body against all static colliders and other cars.
function worldStepVehicle(e) {
    const v = e.vehicle, fx = e.worldFx || NO_FX, carK = 1 + (fx.car || 0), inp = e.inputs || {};
    const spec = carK > 1 ? { ...v.spec, speed: v.spec.speed * carK, accel: v.spec.accel * carK } : v.spec;   // garage: Racer
    const fc = e.room.clients.find(c => c.player === e), fw = fc && fc.world;
    if (fw) {                                                       // fuel: burns with distance; an empty tank only lets you coast
        fw.fuel = Math.max(0, (fw.fuel ?? 100) - Math.abs(v.v) * (FUEL_RATE[spec.id] || 0.0002) * (1 - (fx.fuel || 0)));
        if (fw.fuel <= 0 && inp.up) { inp.up = false; worldNoticeOnce(fc, 'nofuel', '⛽ Out of fuel! Buy a fuel can at a grocery, or hail a taxi (map).'); }
        else if (fw.fuel < 12 && fw.fuel > 0) worldNoticeOnce(fc, 'lowfuel', `⛽ Low fuel (${Math.round(fw.fuel)}%) – find a fuel station (map: ⛽).`);
    }
    if (inp.up) v.v += spec.accel;
    else if (inp.down) v.v -= (v.v > 0.2 ? spec.accel * 2.4 : spec.accel * 0.8);
    else v.v *= 0.985;
    if (inp.repel) v.v *= 0.92;                                    // Shift = handbrake
    v.v = clamp(v.v, -spec.speed * 0.35, spec.speed * (worldOnHighway(e.x, e.y) ? 2 : 1));   // highways: double top speed
    if (Math.abs(v.v) < 0.02 && !inp.up && !inp.down) v.v = 0;
    const steer = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    v.a += steer * spec.turn * Math.min(1, Math.abs(v.v) / 2.5) * (v.v >= 0 ? 1 : -1) / (1 + Math.abs(v.v) * 0.08);
    let nx = e.x + Math.cos(v.a) * v.v, ny = e.y + Math.sin(v.a) * v.v, hit = false;
    const uid = e.room.clients.find(c => c.player === e)?.dbId;
    if (WL) {
        for (let pass = 0; pass < 2; pass++) {
            const cs = worldCarCircles(nx, ny, v.a);
            let ox = 0, oy = 0;
            for (const c of cs) {
                const p = { x: c.x, y: c.y };
                if (layoutPushOut(WL, p, c.r)) { ox += p.x - c.x; oy += p.y - c.y; hit = true; }
                for (const car of worldDynCars(c.x, c.y, 90, uid, false)) for (const o of worldCarCircles(car.x, car.y, car.a).slice()) {
                    const dx = c.x + ox - o.x, dy = c.y + oy - o.y, rr = c.r + o.r, d2 = dx * dx + dy * dy;
                    if (d2 < rr * rr) { const d = Math.sqrt(d2) || 0.001; ox += dx / d * (rr - d); oy += dy / d * (rr - d); hit = true; if (car.v !== undefined) car.v = 0; }
                }
            }
            nx += ox / 3; ny += oy / 3;
            if (!hit) break;
        }
    }
    if (hit) v.v *= 0.55;
    // run over anything on foot
    if (Math.abs(v.v) > 3) {
        const now = Date.now();
        for (const o of e.room.entities) {
            if (o === e || !o.isPlayer || o.ghost || o.markedForDeletion) continue;
            if (Math.hypot(o.x - nx, o.y - ny) < o.radius + 24 && now - (o.lastCarHit || 0) > 700) {
                o.lastCarHit = now; if (!isShielded(o)) o.hp -= 12 + Math.abs(v.v) * 5; o.lastDamageTime = now; o.lastDamagedBy = e.id;
                o.vx += Math.cos(v.a) * v.v * 0.9; o.vy += Math.sin(v.a) * v.v * 0.9; v.v *= 0.7;
            }
        }
    }
    const tc = e.room.clients.find(c => c.player === e);
    if (tc && tc.world) {                                          // city-limit toll: charged whenever a car crosses the border
        const cOld = worldCityAt(e.x, e.y), cNew = worldCityAt(nx, ny);
        if (cOld !== cNew && Date.now() - (e.tollAt || 0) > 10000) {
            const toll = (cNew || cOld).toll;
            if (fx.toll) { e.tollAt = Date.now(); worldNotice(tc, `🏷 VIP: toll waived. ${cNew ? 'Welcome to ' + cNew.name : 'Leaving ' + cOld.name}.`); }
            else if (worldPayToll(tc, toll)) { e.tollAt = Date.now(); worldNotice(tc, `Toll gate: -${toll} coins. ${cNew ? 'Welcome to ' + cNew.name : 'Leaving ' + cOld.name}.`); }
            else { nx = e.x; ny = e.y; v.v = 0; if (Date.now() - (e.tollMsg || 0) > 3000) { e.tollMsg = Date.now(); worldNotice(tc, `Toll gate: you need ${toll} coins (cash or bank) to pass.`, { level: 'bad' }); } }
        }
    }
    e.x = clamp(nx, W_LAND.x0, W_LAND.x1); e.y = clamp(ny, W_LAND.y0, W_LAND.y1); e.vx = 0; e.vy = 0;
}

// ---- progress / persistence ------------------------------------------------------------------
function worldApplyProgress(ent, prog) {
    ent.score = Math.max(0, prog.score || 0);
    // Score is also the garage currency, so spending it never takes a level away: the level is the highest one reached.
    let lvl = 1;
    while (lvl < MAX_LEVEL && ent.score >= LEVEL_REQUIREMENTS[lvl + 1]) lvl++;
    lvl = clamp(Math.max(lvl, prog.level | 0), 1, MAX_LEVEL);
    ent.level = lvl; ent.maxHp = 100 + 15 * (lvl - 1); ent.radius = lvl > 1 ? 20 + lvl * 0.3 : 20;
    ent.stats = Array.isArray(prog.stats) && prog.stats.length === 8 ? prog.stats.map(n => clamp(n | 0, 0, 7)) : [0, 0, 0, 0, 0, 0, 0, 0];
    ent.statPoints = Math.max(0, Math.min(prog.statPoints | 0, MAX_STAT_POINTS - statsSpent(ent)));
    ent.tankType = TANK_SPECS[prog.tankType] ? prog.tankType : 'Basic';
    ent.worldFx = worldFxFor(ent.tankType);
    ent.xp = lvl >= MAX_LEVEL ? 0 : Math.max(0, ent.score - LEVEL_REQUIREMENTS[lvl]);
    ent.hp = ent.getEffectiveMaxHp(); ent.barrelTimers = [];
}
function worldSnapshot(client) {
    const w = client.world, p = client.player; if (!w || !p || w.dead) return;   // a dead tank must not overwrite the reset progress
    w.prog = { score: p.score, level: p.level, statPoints: p.statPoints, stats: [...p.stats], tankType: p.tankType };
    const { maxHealth, ...pu } = p.powerups || {}; w.buff = { su: p.worldSpeedUntil || 0, pu, hpf: Math.max(0.05, Math.min(1, p.hp / Math.max(1, p.getEffectiveMaxHp()))) };
}
// Persistent-world autosaves are a 'worldSave' transaction in the database worker (message order keeps save order).
function worldSave(client) {
    const w = client.world; if (!client.dbId || !w) return;
    worldSnapshot(client);
    const now = Date.now(), p = client.player;
    let ex = w.ext; if (p && w.scene === 'ext' && !p.vehicle) ex = { x: p.x, y: p.y };
    if (p && p.flight) { const B = WL.airportByCity.get(p.flight.pilot ? (p.flight.landAp || p.flight.from) : p.flight.ph === 'board' ? p.flight.from : p.flight.to); if (B) ex = { x: B.off.x, y: B.off.y }; }   // pilots who leave mid-flight are back at the airport they flew from (or landed at)   // leaving mid-flight: you arrive (still at the gate: you stay)
    const pc = parkedCars.get(client.dbId); let cx = pc?.x ?? null, cy = pc?.y ?? null, ca = pc?.a ?? null;
    if (p?.vehicle) { cx = p.x; cy = p.y; ca = p.vehicle.a; if (w.scene === 'ext') ex = { x: p.x, y: p.y }; }
    w.ext = ex;

    // Capture a plain-data snapshot on the main thread; all SQLite work happens
    // in the worker. Message ordering preserves save order for each player.
    const saveData = {
        userId: client.dbId,
        x: ex.x - W_CX, y: ex.y - W_CY,
        upgrades: JSON.stringify({ stats: w.prog.stats, tanks: [...(w.owned || [])], tut: w.tut ? 1 : 0 }),
        now, car: w.car || null,
        sessionCoins: Math.max(0, Math.floor(w.sessionCoins || 0)),
        score: w.prog.score, level: w.prog.level, tankType: w.prog.tankType,
        statPoints: w.prog.statPoints, carX: cx, carY: cy, carA: ca,
        job: w.job?.co || null, jobLast: Math.floor(w.jobLast || 0),
        playMs: Math.floor(w.playMs || 0), jobCd: Math.floor(w.jobCd || 0),
        fuel: w.fuel ?? 100, souv: JSON.stringify([...(w.souv || [])]),
        stayBid: w.stay?.bid ?? null, stayUntil: w.stay?.until ?? null,
        jobTasks: w.jobTasks || 0
    };
    try {
        DB.wop('worldSave', saveData);
        // Mark queued, not completed: prevents enqueueing another save every
        // 50 ms while the worker is processing this one.
        w.lastSave = now;
    } catch (err) {
        console.error('[DB] Could not queue world save for', client.dbId, err);
    }
}
// Bank balances, profiles and house ownership come from memory (Users / houseOwner); the database is written through.
function worldBankCoins(client) { return Users.get(client.dbId)?.coins || 0; }
function worldPushProfile(client) { const u = Users.get(client.dbId); if (u) sendWorld(client, 'profile_update', { profile: u }); }
function worldFirstHouse(uid) { let best = null, bt = Infinity; if (uid) for (const [hid, o] of houseOwner) if (o.owner_id === uid && (o.purchased_at || 0) < bt) { bt = o.purchased_at || 0; best = hid; } return best; }
function worldPushState(client) {
    const w = client.world; if (!w) return;
    const co = w.job ? W_COMPANIES.find(c => c.id === w.job.co) : null, pc = parkedCars.get(client.dbId);
    sendWorld(client, 'world_state', {
        sessionCoins: Math.floor(w.sessionCoins || 0), bank: w.bankCoins || 0, scene: w.scene,
        job: co ? { co: co.id, name: co.name, role: co.role, pay: co.pay, kind: co.kind, rank: WORLD_RANKS[worldRank(w)], tasks: w.jobTasks || 0, next: worldRank(w) < WORLD_RANKS.length - 1 ? WORLD_RANK_TASKS - (w.jobTasks || 0) % WORLD_RANK_TASKS : 0, perk: co.perk ? WORLD_PERKS[co.perk] : null, level: worldCoLevel(co), left: Math.max(0, worldFireMs(co) - (w.playMs - w.jobLast)) } : null,
        car: w.car ? { model: w.car, driven: !!client.player?.vehicle, x: pc?.x ?? null, y: pc?.y ?? null, a: pc?.a ?? 0, fuel: Math.round((w.fuel ?? 100) * 10) / 10 } : null,
        souv: [...(w.souv || [])], souvTotal: W_CITIES.length, stay: worldStayValid(w) ? { name: WL.buildingById.get(w.stay.bid).nm || 'Room', left: w.stay.until - Date.now() } : null,
        house: worldFirstHouse(client.dbId),
        garage: worldGarageState(client), ext: w.ext ? { x: Math.round(w.ext.x), y: Math.round(w.ext.y) } : null
    });
}

// ---- interiors ------------------------------------------------------------------------------
function worldInteriorDef(scene) {
    let d = interiorDefs.get(scene); if (d) return d;
    const [kind, key, lvs] = scene.split(':');
    if (kind === 'work') {
        const b = WL.buildingById.get(Number(key)); const co = W_COMPANIES.find(c => c.id === (b && worldWorkOf(b))) || W_COMPANIES[0]; d = buildOfficeInterior(co); d.coId = co.id; d.bid = b ? b.id : 0; if (co.kind === 'pilot') d.theme.name = 'Central Air · Flight Operations';
        if (b && (b.f || 0) > 3) { const fl = 2 + (b.id * 7) % Math.max(1, b.f - 2); d.theme.name += ' · Floor ' + fl; d.theme.alt = +Math.min(3.6, 1 + fl * 0.03).toFixed(2); d.theme.eh = Math.round(fl * 5.7); }
    }
    else if (kind === 'mall') { const b = WL.buildingById.get(Number(key)); d = buildMallInterior(b || { id: 0, lv: 3 }, Math.max(1, Math.min(b?.lv || 3, Number(lvs) || 1))); furnishMall(d, b); }
    else if (kind === 'stay') { const b = WL.buildingById.get(Number(key)); const tier = b?.k === 'hotel' ? 2 : b?.k === 'inn' ? 1 : 0; d = buildHouseInterior(tier); furnishHouse(d, tier); d.bid = b ? b.id : 0; d.stay = 1; d.theme.name = b?.nm || 'Room'; if (b && b.k === 'hotel') { const fl = 3 + (b.id * 5) % Math.max(1, (b.f || 10) - 3); d.theme.name += ' · Room ' + fl + String(b.id % 40 + 1).padStart(2, '0'); d.theme.alt = +Math.min(3, 1 + fl * 0.05).toFixed(2); d.theme.eh = Math.round(fl * 6.6); } }
    else if (kind === 'term') {
        const ap = WL.airportByCity.get(key) || WL.airports[0];
        if (ap.mega) { const n = Math.max(1, Math.min(ap.terms.length, Number(lvs) || 1)); d = buildMegaTerminalInterior(ap, n); }
        else { d = buildTerminalInterior(ap); d.bid = ap.term.id; }
    }
    else { const h = WL.houseById.get(key); const tier = h ? h.tier : 0; d = buildHouseInterior(tier); furnishHouse(d, tier); d.hid = key; }
    d.colliders = interiorColliders(d);
    interiorDefs.set(scene, d); return d;
}
function worldGetInterior(scene) {
    let room = interiorRooms[scene];
    if (room) { room.emptySince = null; return room; }
    const def = worldInteriorDef(scene);
    room = new Room('INT:' + scene, 'WORLD', { shapeCount: 0, botCount: 0, shapeRespawn: false });
    room.worldKind = 'interior'; room.worldExtent = def.ext || INT_EXT; room.grid = new SpatialGrid(def.ext || INT_EXT, 250);
    room.noCombat = true; room.def = def; room.colliders = def.colliders; room.scene = scene; room.emptySince = null;
    interiorRooms[scene] = room; return room;
}
function worldPublicInterior(def) { const { colliders, ...rest } = def; return rest; }

// ---- scene changes -----------------------------------------------------------------------
function worldDetach(client) {
    const room = client.room, p = client.player;
    if (p) { p.markedForDeletion = true; if (room) { room.entities = room.entities.filter(e => e !== p); room.drones = room.drones.filter(d => d.owner !== p); } client.player = null; }
    if (room) { room.clients = room.clients.filter(c => c !== client); if (room.worldKind === 'interior' && !room.clients.length) room.emptySince = Date.now(); }
    client.room = null;
}
function worldGoto(client, scene, x, y) {
    const w = client.world; if (!w) return;
    if (client.player) worldSnapshot(client);
    worldDetach(client);
    const room = scene === 'ext' ? worldRoom : worldGetInterior(scene);
    const user = Users.get(client.dbId);
    const ent = new Entity(room, x, y, 'tank', Profanity.cleanName(String(user?.username || '').replace(/#\d{4}$/, ''), 20, 'Player'), 0, true, client.ws);   // (the account name without its #tag)
    ent.nameColor = shownNameColor(user);
    worldApplyProgress(ent, w.prog);
    if (w.buff && !w.dead) { ent.worldSpeedUntil = w.buff.su; Object.assign(ent.powerups, w.buff.pu); if (w.buff.hpf != null) ent.hp = ent.getEffectiveMaxHp() * w.buff.hpf; }
    if (scene === 'ext' && WL) { const pos = { x, y }; layoutPushOut(WL, pos, ent.radius); ent.x = pos.x; ent.y = pos.y; }
    room.entities.push(ent); room.clients.push(client);
    client.room = room; client.player = ent; client.spectatingId = null;
    acOnSpawn(client);
    w.scene = scene; w.dead = false; w.task = null; w.promptKey = null; w.invulnerableUntil = Date.now() + 2500;
    if (ent) { ent.shieldUntil = w.invulnerableUntil; ent.shieldBreakOnInput = false; }   // (it used to be set but never checked)
    if (scene === 'ext') w.ext = { x: ent.x, y: ent.y };
    else { const at = worldSceneAnchor(scene, room.def); if (at) w.ext = at; }   // inside a building you "are" at its door (map, satnav, saves)
    sendWorld(client, 'world_scene', { scene: scene === 'ext' ? 'ext' : 'int', key: scene, interior: scene === 'ext' ? null : worldPublicInterior(room.def), fs: room.fstate || {}, x: ent.x, y: ent.y, ext: w.ext ? { x: Math.round(w.ext.x), y: Math.round(w.ext.y) } : null });
    wsSendObj(client.ws, ({ type: 'init', id: ent.id, team: 0, nc: ent.nameColor, name1: ent.name }));
    w.bankCoins = worldBankCoins(client);
    worldPushState(client);
    if (scene === 'ext') worldStreamChunks(client, true); else worldStreamView(client, room.def);
}
// Interiors look out over the real city, so the chunks round the building are sent while you're inside.
function worldStreamView(client, def) {
    const w = client.world; if (!w || !def || !WL) return;
    const b = def.hid ? WL.houseById.get(def.hid) : def.bid ? WL.buildingById.get(def.bid) : null; if (!b) return;
    const cx = clamp(Math.floor((b.x + b.w / 2) / W_CHUNK), 0, W_NCH - 1), cy = clamp(Math.floor((b.y + b.h / 2) / W_CHUNK), 0, W_NCH - 1), R = (def.theme && def.theme.alt > 1.6) ? 2 : 1;
    for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) {
        const x = cx + dx, y = cy + dy; if (x < 0 || y < 0 || x >= W_NCH || y >= W_NCH) continue;
        const key = x + y * W_NCH; if (w.sentChunks.has(key)) continue; w.sentChunks.add(key);
        if (client.ws.readyState === WebSocket.OPEN) client.ws.send(layoutChunkBin(WL, x, y));
    }
}
function worldGotoExterior(client, x, y) { worldGoto(client, 'ext', x, y); }
// Standing point just outside a building door.
function worldOutsideDoor(b, extra = 46) {
    const d = b.door; return { x: d.x + (d.dir === 'E' ? extra : d.dir === 'W' ? -extra : 0), y: d.y + (d.dir === 'S' ? extra : d.dir === 'N' ? -extra : 0) };
}
function worldHomeSpawn(uid) {
    const hid = worldFirstHouse(uid); if (!hid || !WL.houseById.has(hid)) return null;
    return { scene: 'house:' + hid, def: worldInteriorDef('house:' + hid) };
}
function worldSpawnNewlyOrAfterDeath(client) {
    const home = worldHomeSpawn(client.dbId), w = client.world;
    if (w && worldStayValid(w)) { const def = worldInteriorDef('stay:' + w.stay.bid); worldGoto(client, 'stay:' + w.stay.bid, def.spawn.x, def.spawn.y); }   // a booked room beats home
    else if (home) worldGoto(client, home.scene, home.def.spawn.x, home.def.spawn.y);
    else worldGoto(client, 'ext', WL.spawn.x + (Math.random() - 0.5) * 60, WL.spawn.y);
}

// ---- chunk streaming ---------------------------------------------------------------------------
// Arena view size for a tank: its FOV class and the FOV powerup.
function tankViewMul(p) { return (TANK_FOV[p.tankType] || 1) * (p.getPowerupActive('fov') ? 1.3 : 1); }
// Where a player looks. A scoping Predator looks ahead towards the mouse, so the server sends (and in World Mode streams
// map chunks for) that spot instead of only the area round the tank. k = the zoom factor the client uses for the same offset.
function viewFocus(p, k) {
    if (p.tankType !== 'Predator' || !p.inputs || !p.inputs.scope || p.vehicle || p.flight || (p.room && p.room.noCombat)) return { x: p.x, y: p.y, scoped: false };
    const dx = (p.inputs.mouseX ?? p.x) - p.x, dy = (p.inputs.mouseY ?? p.y) - p.y, a = dx || dy ? Math.atan2(dy, dx) : p.angle;
    return { x: p.x + Math.cos(a) * SCOPE_DIST * k, y: p.y + Math.sin(a) * SCOPE_DIST * k, scoped: true };
}
function worldViewScale(p) { return Math.max(1, (1 + ((p.level || 1) - 1) * 0.011) * (p.flight ? 1.4 + 1.6 * p.flight.alt : p.vehicle ? 1.5 : 1) * (p.getPowerupActive('fov') ? 1.3 : 1) * (1 + ((p.worldFx && p.worldFx.vision) || 0))); }
function worldStreamChunks(client, force) {
    const w = client.world, p = client.player; if (!w || !p || w.scene !== 'ext' || !WL) return;
    if (Math.abs(p.y - W_YEQ) > W_EXTY * 0.62) return;                     // out over the polar oceans: there is nothing to stream
    const vs = worldViewScale(p), f = viewFocus(p, 0.74 * vs);                // scoping: stream the chunks the camera is looking at
    const NX = Math.round(W_CIRC / W_CHUNK), cx = Math.floor(wrapX(f.x) / W_CHUNK) % NX, cy = clamp(Math.floor(f.y / W_CHUNK), 0, W_NCH - 1);
    const R = vs > 2.2 ? 3 : vs > 1.35 ? 2 : 1;
    // forget chunks far behind (the client drops them too), so long flights don't pile up memory on either side
    if (w.sentChunks.size > 120) for (const key of w.sentChunks) { const kx = key % W_NCH, ky = Math.floor(key / W_NCH), ddx = Math.abs(kx - cx), wdx = Math.min(ddx, NX - ddx); if (Math.max(wdx, Math.abs(ky - cy)) > 7) w.sentChunks.delete(key); }
    for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) {
        const x = ((cx + dx) % NX + NX) % NX, y = cy + dy; if (y < 0 || y >= W_NCH) continue;          // columns wrap round the date line
        const key = x + y * W_NCH; if (w.sentChunks.has(key)) continue;
        w.sentChunks.add(key);
        if (client.ws.readyState === WebSocket.OPEN) client.ws.send(layoutChunkBin(WL, x, y));
    }
}
function worldSendStatic(client) {
    const bld = b => b && { id: b.id, x: b.x, y: b.y, w: b.w, h: b.h, door: b.door };
    sendWorld(client, 'world_static', {
        now: Date.now(), globe: { R: W_R, yEq: W_YEQ, latMax: W_LATMAX, sph: FL_SPH }, cultures: W_CULTURES, dayMs: WORLD_DAY_MS,
        air: { airlines: AIRLINES, aircraft: AIRCRAFT, legs: airNet().legs.map(l => ({ al: l.al, ac: l.ac, fn: l.fn, from: l.from, to: l.to, mins: l.mins, dur: l.dur, per: l.per, off: l.off })), board: AIR_BOARD, slots: (airAlloc(Date.now() + 40 * 60000), airSlotsNow()), holdDep: AIR_HOLD_DEP, holdArr: AIR_HOLD_ARR },
        center: W_CX, centerY: W_CY, extent: W_CIRC, extentY: W_EXTY, circ: W_CIRC, gap: W_GAP, land: W_LAND, chunk: W_CHUNK, nch: W_NCH, roads: WL.allRoads,
        cities: W_CITIES.map(c => ({ id: c.id, name: c.name, code: c.code, cx: c.cx, cy: c.cy, tz: c.tz, theme: c.theme, style: c.style, culture: c.culture, toll: c.toll, home: !!c.home, size: c.size, border: c.border, bp: c.bp })),
        airports: WL.airports.map(a => ({ city: a.city, name: a.name, code: a.code, x0: a.x0, x1: a.x1, ry: a.ry, ty: a.ty, endW: a.endW, endE: a.endE, sb: a.sb, door: a.door, design: a.design, mega: a.mega || 0, stands: a.stands.map(q => [q.x, q.y, q.a, q.g, q.ox, q.oy, q.ex, q.remote, q.t || 0]), rws: a.rws || [], blk: a.blk || null, terms: (a.terms || []).map(t => ({ n: t.n, label: t.label, door: t.door })), crew: a.crew || [] })),
        cars: WORLD_CARS, carColors: WORLD_CAR_COLORS,
        companies: W_COMPANIES, spawn: WL.spawn, bank: bld(WL.bank), dealer: bld(WL.dealer), fireMs: WORLD_FIRE_MS, taskMs: WORLD_TASK_MS, items: WORLD_ITEMS, shopKinds: SHOP_KINDS, stallKinds: STALL_KINDS, ranks: WORLD_RANKS, inflight: INFLIGHT_MENU, tanks: WORLD_TANKS
    });
    sendWorld(client, 'world_houses', { list: [...houseOwner].map(([hid, o]) => [hid, o.name, o.owner_id === client.dbId ? 1 : 0]) });
    sendWorld(client, 'world_branches', { list: [...(WL.branch || [])] });
}

// ---- jobs / banking / houses / cars -------------------------------------------------------------
function worldEmployer(w) { return w.job ? W_COMPANIES.find(c => c.id === w.job.co) : null; }
function worldFire(client, reason) {
    const w = client.world, co = worldEmployer(w); if (!co) return;
    w.job = null; w.task = null; w.mission = null; w.jobTasks = 0; w.jobCd = Date.now() + WORLD_REHIRE_MS; worldPushMission(client);
    worldNotice(client, reason || `You were fired from ${co.name} for not working.`, { level: 'bad' });
    worldPushState(client); worldSave(client);
}
function worldPayToll(client, amt) {
    const w = client.world, cash = Math.floor(w.sessionCoins || 0);
    if (cash >= amt) w.sessionCoins = cash - amt;
    else {
        const bank = worldBankCoins(client); if (cash + bank < amt) return false;
        Users.addCoins(client.dbId, -(amt - cash)); w.sessionCoins = 0; w.bankCoins = worldBankCoins(client); worldPushProfile(client);
    }
    worldPushState(client); return true;
}
function worldDeposit(client) {
    const w = client.world, amt = Math.max(0, Math.floor(w.sessionCoins || 0));
    if (!amt) { worldNotice(client, 'You have no unbanked cash to deposit.'); return; }
    Users.addCoins(client.dbId, amt);
    w.sessionCoins = 0; w.bankCoins = worldBankCoins(client);
    worldSave(client); worldPushProfile(client); worldPushState(client);
    worldNotice(client, `Deposited ${fmtMoney(amt)} coins into your account.`, { level: 'good', sessionCoins: 0 });
}
function worldBuyHouse(client, b) {
    const w = client.world;
    if (houseOwner.has(b.hid)) { worldNotice(client, 'Someone already owns this house.'); return; }
    const price = worldCPrice(client, b.price), u = Users.get(client.dbId);
    if (!u || (u.coins || 0) < price) { worldNotice(client, `You need ${fmtMoney(price)} coins in your account. Deposit your cash at the bank first.`); return; }
    // ownership and the balance change in memory right away (the game thread is the only writer); the worker persists both together
    const now = Date.now(), name = u.username || 'Resident';
    u.coins -= price;
    houseOwner.set(b.hid, { owner_id: client.dbId, name, purchased_at: now });
    DB.wtx([['INSERT OR REPLACE INTO world_houses(id,owner_id,price,x,y,purchased_at,last_seen) VALUES(?,?,?,?,?,?,?)', [b.hid, client.dbId, price, b.x + b.w / 2, b.y + b.h / 2, now, now]],
        ['UPDATE users SET coins = coins - ? WHERE id = ?', [price, client.dbId]]]);
    w.bankCoins = worldBankCoins(client);
    for (const c of worldClients) sendWorld(c, 'world_house', { hid: b.hid, o: name, m: c.dbId === client.dbId ? 1 : 0 });
    worldPushProfile(client); worldPushState(client);
    worldNotice(client, 'You bought a house! It is now your spawn point. Walk to the door and press F to go inside.', { level: 'good' });
}
let worldExpiring = false;
function worldExpireHouses() {
    if (worldExpiring) return; worldExpiring = true;
    const cutoff = Date.now() - 7 * 86400000;
    DB.all('SELECT * FROM world_houses WHERE owner_id IS NOT NULL AND COALESCE(last_seen,purchased_at)< ?', cutoff).then(expired => {
        for (const h of expired) {
            const o = houseOwner.get(h.id); if (o && o.owner_id !== h.owner_id) continue;     // sold again since the query
            if ([...worldClients].some(c => c.dbId === h.owner_id)) continue;                 // the owner is online right now
            const refund = Math.floor(h.price / 2), u = Users.get(h.owner_id);
            if (u) u.coins = (u.coins || 0) + refund;
            DB.wtx([['UPDATE users SET coins = coins + ? WHERE id = ?', [refund, h.owner_id]], ['DELETE FROM world_houses WHERE id = ? AND owner_id = ?', [h.id, h.owner_id]]]);
            houseOwner.delete(h.id);
            for (const c of worldClients) sendWorld(c, 'world_house', { hid: h.id, o: null, m: 0 });
        }
    }).catch(err => console.error('[World] house expiry', err.message)).finally(() => { worldExpiring = false; });
}
function worldBuyCar(client, model) {
    const w = client.world, spec = WORLD_CARS.find(c => c.id === model);
    if (!spec) return;
    if (w.car === spec.id) { worldNotice(client, `You already own a ${spec.name}.`); return; }
    const old = w.car ? WORLD_CARS.find(c => c.id === w.car) : null, cost = Math.max(0, worldCPrice(client, spec.price) - (old ? Math.floor(old.price * 0.5) : 0));
    const u = Users.get(client.dbId);
    if (!u || (u.coins || 0) < cost) { worldNotice(client, `The ${spec.name} costs ${fmtMoney(cost)} coins${old ? ' after trade-in' : ''}. Deposit cash at the bank first.`); return; }
    Users.addCoins(client.dbId, -cost);
    const bay = worldFindFreeBay(client.dbId);
    w.car = spec.id; parkedCars.set(client.dbId, { uid: client.dbId, model: spec.id, x: bay.x, y: bay.y, a: bay.a, driven: false, pid: parkedCars.get(client.dbId)?.pid || worldPidSeq++ });
    w.bankCoins = worldBankCoins(client);
    worldSave(client); worldPushProfile(client); worldPushState(client);
    worldNotice(client, `Purchased ${spec.name}${old ? ' (old car traded in)' : ''}. It is parked in the dealership car park – walk to it and press F to drive.`, { level: 'good' });
}
function worldEnterCar(client) {
    const w = client.world, p = client.player, pc = parkedCars.get(client.dbId);
    if (!w || !p || !pc || pc.driven || w.scene !== 'ext') return;
    if (Math.hypot(pc.x - p.x, pc.y - p.y) > 95) { worldNotice(client, 'Walk up to your car first.'); return; }
    const spec = WORLD_CARS.find(c => c.id === pc.model);
    pc.driven = true; p.vehicle = { spec, a: pc.a, v: 0, model: spec.id }; p.ghost = true; p.x = pc.x; p.y = pc.y; p.vx = p.vy = 0;
    p.inputs = { up: false, down: false, left: false, right: false, shooting: false, angle: p.inputs?.angle || 0, repel: false };
    worldPushState(client);
}
function worldExitCar(client, force) {
    const w = client.world, p = client.player; if (!w || !p || !p.vehicle) return;
    const v = p.vehicle, pc = parkedCars.get(client.dbId);
    if (!force && Math.abs(v.v) > 3.5) { worldNotice(client, 'Slow down before getting out.'); return; }
    let cx = p.x, cy = p.y, ca = v.a;
    const bay = worldSnapToBay(cx, cy, client.dbId); if (bay) { cx = bay.x; cy = bay.y; ca = bay.a; }
    if (pc) { pc.x = cx; pc.y = cy; pc.a = ca; pc.driven = false; }
    else parkedCars.set(client.dbId, { uid: client.dbId, model: v.model, x: cx, y: cy, a: ca, driven: false, pid: worldPidSeq++ });
    p.vehicle = null; p.ghost = false; p.vx = p.vy = 0;
    const lx = Math.sin(ca), ly = -Math.cos(ca);
    for (const side of [1, -1]) { const pos = { x: cx + lx * 48 * side, y: cy + ly * 48 * side }; if (!layoutPushOut(WL, pos, p.radius + 2)) { p.x = pos.x; p.y = pos.y; break; } p.x = pos.x; p.y = pos.y; }
    w.ext = { x: p.x, y: p.y };
    worldPushState(client); worldSave(client);
}
// ---- flights ---------------------------------------------------------------------------------------------------
// Planes cruise at 3x a sport car's top speed on a highway (highways double a car's top speed).
const PLANE_CRUISE = 3 * WORLD_CARS.find(c => c.id === 'sport').speed * 2;
const WORLD_DAY_MS = 12 * 60 * 1000;                     // same shared day as the client's day/night cycle
const WORLD_HEAD_LABEL = { east: 'Eastbound ➜', west: '⬅ Westbound', north: '⬆ Northbound', south: '⬇ Southbound' };
function worldTzLabel(tz) { return tz === 0 ? 'CT' : 'CT' + (tz > 0 ? '+' : '') + tz; }
function worldLocalClockAt(A, t) { const c = W_CITIES.find(q => q.id === (A.city || A)), h = ((W_CLOCK_BASE + (t % WORLD_DAY_MS) / WORLD_DAY_MS * 24 + (c ? c.tz : 0)) % 24 + 24) % 24; return String(Math.floor(h)).padStart(2, '0') + ':' + String(Math.floor((h % 1) * 60)).padStart(2, '0'); }
function worldLocalClock(tz) { const h = ((W_CLOCK_BASE + (Date.now() % WORLD_DAY_MS) / WORLD_DAY_MS * 24 + tz) % 24 + 24) % 24; return String(Math.floor(h)).padStart(2, '0') + ':' + String(Math.floor((h % 1) * 60)).padStart(2, '0'); }
// ---- airlines -------------------------------------------------------------------------------------------------------
// Four flag carriers fly from their region's hub to the other hubs (wide-bodies on the long trunks) and out to every town
// in their region (turboprops to the small ones). Prairie Link flies turboprops between small towns and their nearest
// neighbour abroad; Hopper is the budget airline linking the big non-hub cities point to point. Everything else is a
// connection: one ticket, change planes airside at the hub.
const AIRLINES = {
    CA: { name: 'Central Air',       kind: 'flag',     hub: 'central', c1: '#c0392b', c2: '#f5c518', tail: '#14213d' },
    WR: { name: 'Westreach Airways', kind: 'flag',     hub: 'redmesa', c1: '#9a5b2a', c2: '#e8c53a', tail: '#4a2c14' },
    SJ: { name: 'Sunward Jet',       kind: 'flag',     hub: 'solana',  c1: '#f39c12', c2: '#1f6fd1', tail: '#0b3d91' },
    KW: { name: 'Kaimana Wings',     kind: 'flag',     hub: 'kaimana', c1: '#16a085', c2: '#ff7f50', tail: '#0b4f4a' },
    HP: { name: 'Hopper',            kind: 'budget',   c1: '#ff6f00', c2: '#ffd54f', tail: '#ff6f00' },
    PL: { name: 'Prairie Link',      kind: 'regional', c1: '#2e8b57', c2: '#f1f1f1', tail: '#1e5631' }
};
const AIRCRAFT = { prop: { name: 'Turboprop', speed: 0.66, seats: 70 }, narrow: { name: 'Narrow-body jet', speed: 1, seats: 180 }, wide: { name: 'Wide-body jet', speed: 1.12, seats: 320 }, quad: { name: 'Four-engine jumbo', speed: 1.16, seats: 480 } };
const AIR_HUB = { west: 'redmesa', central: 'central', sun: 'solana', isles: 'kaimana' }, AIR_FLAG = { west: 'WR', central: 'CA', sun: 'SJ', isles: 'KW' };
let AIR_NET = null;
function airSmall(c) { return c.style === 'rural' || c.size < 24000; }
function airHash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function airNet() {
    if (AIR_NET) return AIR_NET;
    const legs = [], from = new Map(), seen = new Set(), ap = c => WL.airportByCity.get(c), city = id => W_CITIES.find(c => c.id === id);
    const len = (a, b) => { const A = ap(a), B = ap(b); return wGC(A.sb.x, A.sb.y, B.sb.x, B.sb.y).d; };     // true great-circle distance
    const add = (al, a, b, ac) => {
        for (const [x, y] of [[a, b], [b, a]]) {
            const k = al + x + '>' + y; if (x === y || seen.has(k) || !ap(x) || !ap(y)) continue; seen.add(k);
            const L0 = len(x, y), AL = AIRLINES[al], h = airHash(k), mul = AL.kind === 'budget' ? 0.62 : AL.kind === 'regional' ? 0.85 : 1;
            const fare = Math.round((30 + L0 / 9000) * mul), per = (ac === 'quad' ? 18 : ac === 'wide' ? 16 : ac === 'prop' ? 10 : al === 'HP' ? 14 : 12) * 60000;
            const A = ap(x), B = ap(y), pole = wGCPole(A.sb.x, A.sb.y, B.sb.x, B.sb.y);
            const leg = { al, ac, pole, fn: al + (100 + h % 880), from: x, to: y, len: Math.round(L0), mins: Math.max(1, Math.round((L0 / (PLANE_CRUISE * FL_SPH * AIRCRAFT[ac].speed) + 2500) / 360) / 10), fare, fareJ: Math.round(fare * 2.8 + 60), per, off: h % per };
            legs.push(leg); (from.get(x) || from.set(x, []).get(x)).push(leg);
        }
    };
    const hubs = Object.values(AIR_HUB);
    for (const [cu, hub] of Object.entries(AIR_HUB)) {
        const al = AIR_FLAG[cu];
        for (const h2 of hubs) if (h2 !== hub) add(al, hub, h2, len(hub, h2) > 900000 ? (len(hub, h2) > 1700000 && AIRLINES[al].kind === 'flag' ? 'quad' : 'wide') : 'narrow');
        for (const c of W_CITIES) if (c.culture === cu && c.id !== hub) add(al, hub, c.id, airSmall(c) ? 'prop' : 'narrow');
    }
    for (const c of W_CITIES) if (airSmall(c)) {                 // Prairie Link: each small town to its nearest airport in another region
        const o = W_CITIES.filter(q => q.culture !== c.culture).sort((p, q) => len(c.id, p.id) - len(c.id, q.id))[0]; if (o) add('PL', c.id, o.id, 'prop');
    }
    const big = W_CITIES.filter(c => !airSmall(c) && !hubs.includes(c.id));
    for (const c of big) for (const o of big.filter(q => q.culture !== c.culture).sort((p, q) => len(c.id, p.id) - len(c.id, q.id)).slice(0, 2)) add('HP', c.id, o.id, len(c.id, o.id) > 1050000 ? 'wide' : 'narrow');
    AIR_NET = { legs, from };
    return AIR_NET;
}
// ---- the timetable: every leg departs every `per` ms; a departure is (leg, k) and leaves at k·per + off ------------
// Block times are measured once by flying each route in the simulator, so the timetable, the departures boards, the
// AI traffic and your own flight all agree. Boarding opens AIR_BOARD before departure; the doors close on time.
const AIR_BOARD = 150000, AIR_CONNECT = 45000, AIR_LEAD_DESK = 45000, AIR_LEAD_REMOTE = 150000;
const AIR_DUR = new Map();
function airDur(l) {
    const key = l.from + '>' + l.to + ':' + l.ac; let d = AIR_DUR.get(key); if (d) return d;
    const A = WL.airportByCity.get(l.from), B = WL.airportByCity.get(l.to), f = flightCreate(A, B, PLANE_CRUISE * AIRCRAFT[l.ac].speed, 0, 0);
    let t = 0; while (t < 400000 && flightStep(f) !== 'done') t++;
    d = Math.round(t / 60 * 1000); AIR_DUR.set(key, d); return d;
}
// Stand allocation: departures are given stands in time order, so a stand is never promised to two aircraft at once.
// A departure holds its stand from AIR_HOLD_DEP before push-back; an arrival from just before it parks until AIR_HOLD_ARR
// after. The server is the authority; clients get the allocations (world_air_slots) and draw the same thing.
const AIR_HOLD_DEP = 170000, AIR_HOLD_ARR = 110000, AIR_SLOTS = new Map(), AIR_OCC = new Map();
let AIR_HORIZON = 0, AIR_SLOT_LOG = [];
function airOcc(city) { let o = AIR_OCC.get(city); if (!o) { o = WL.airportByCity.get(city).stands.map(() => []); AIR_OCC.set(city, o); } return o; }
function airPickStand(city, t0, t1, pref) {
    const occ = airOcc(city), n = occ.length; let best = pref % n, bestC = Infinity;
    for (let j = 0; j < n; j++) {
        const i = (pref + j) % n; let c = 0;
        for (const [a, b] of occ[i]) if (a < t1 && t0 < b) c += Math.min(b, t1) - Math.max(a, t0);
        if (c === 0) return i; if (c < bestC) { bestC = c; best = i; }
    }
    return best;
}
function airAlloc(until) {
    if (until <= AIR_HORIZON) return;
    const from = AIR_HORIZON || Date.now() - 3600000, list = [];
    for (const l of airNet().legs) for (let k = Math.ceil((from - l.off) / l.per); k * l.per + l.off <= until; k++) { const dep = k * l.per + l.off; if (dep > from) list.push([dep, l, k]); }
    list.sort((p, q) => p[0] - q[0] || (p[1].fn < q[1].fn ? -1 : 1));
    for (const [dep, l, k] of list) {
        const key = l.fn + '@' + k; if (AIR_SLOTS.has(key)) continue;
        const arr = dep + airDur(l), h = airHash(l.fn + ':' + k);
        const sd = airPickStand(l.from, dep - AIR_HOLD_DEP, dep + 60000, h), sa = airPickStand(l.to, arr - 40000, arr + AIR_HOLD_ARR, h >>> 8);
        airOcc(l.from)[sd].push([dep - AIR_HOLD_DEP, dep + 60000]); airOcc(l.to)[sa].push([arr - 40000, arr + AIR_HOLD_ARR]);
        AIR_SLOTS.set(key, { sd, sa, t: dep }); AIR_SLOT_LOG.push([key, sd, sa]);
    }
    AIR_HORIZON = until;
    const cut = Date.now() - 2 * 3600000;                              // forget the past
    if (AIR_SLOTS.size > 4000) { for (const [k2, v] of AIR_SLOTS) if (v.t < cut) AIR_SLOTS.delete(k2); for (const o of AIR_OCC.values()) for (const st of o) { let i = 0; while (i < st.length && st[i][1] < cut) i++; if (i) st.splice(0, i); } }
}
function airStands(l, k) { const dep = k * l.per + l.off; if (dep > AIR_HORIZON) airAlloc(dep + 600000); return AIR_SLOTS.get(l.fn + '@' + k) || { sd: 0, sa: 0 }; }
// What a client needs to draw the airports right now: every allocation from an hour ago to the horizon.
function airSlotsNow() { const out = [], now = Date.now(); for (const [k, v] of AIR_SLOTS) if (v.t > now - 3600000) out.push([k, v.sd, v.sa]); return out; }
// Assign real departures to an itinerary's legs from time `start` on (connections need AIR_CONNECT after arrival).
function airPlan(legs, start) {
    let t = start;
    return legs.map(l => {
        const k = Math.ceil((t - l.off) / l.per), dep = k * l.per + l.off, arr = dep + airDur(l), st = airStands(l, k);
        t = arr + AIR_CONNECT;
        return { from: l.from, to: l.to, al: l.al, fn: l.fn, ac: l.ac, k, dep, arr, sd: st.sd, sa: st.sa, gate: WL.airportByCity.get(l.from).stands[st.sd].g, agate: WL.airportByCity.get(l.to).stands[st.sa].g };
    });
}
function airLegDef(fn, from) { return airNet().legs.find(l => l.fn === fn && l.from === from); }
// Missed a departure (or a connection ran late): rebook the rest of the trip onto the next departures, free of charge.
function worldTicketCheck(client) {
    const w = client.world, it = w && w.itin, p = client.player; if (!it || (p && p.flight)) return;
    const l = it.legs[it.i]; if (!l || l.dep == null || Date.now() < l.dep) return;
    const rest = it.legs.slice(it.i).map(q => airLegDef(q.fn, q.from)).filter(Boolean); if (rest.length !== it.legs.length - it.i) return;
    const plan = airPlan(rest, Date.now() + AIR_CONNECT);
    it.legs.splice(it.i, plan.length, ...plan); it.until = Math.max(it.until, plan[plan.length - 1].arr + 30 * 60000);
    worldNotice(client, `⌛ You missed ${AIRLINES[l.al].name} ${l.fn}. You're rebooked on the next departure at no charge: ${plan[0].fn} leaves in ${worldMinSec(plan[0].dep - Date.now())} from Gate ${plan[0].gate}.`, { level: 'warn' });
    worldPushState(client); if (w.phoneTrip) worldPhoneTrip(client);
}
function worldMinSec(ms) { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
// Every way to fly from airport A: direct, one stop, or (only where needed) two stops. Up to three choices per destination.
function airItins(A) {
    if (A._itins) return A._itins;
    const net = airNet(), byDest = new Map(), legsFrom = c => net.from.get(c) || [];
    const push = legs => {
        const cities = [A.city, ...legs.map(l => l.to)]; if (new Set(cities).size !== cities.length) return;
        const dest = legs[legs.length - 1].to, k = legs.length > 1 ? 0.85 : 1;
        const o = { key: legs.map(l => l.fn).join('+'), legs, stops: legs.length - 1, mins: Math.round((legs.reduce((t, l) => t + l.mins, 0) + (legs.length - 1) * 2) * 10) / 10,
            fare: Math.round(legs.reduce((t, l) => t + l.fare, 0) * k), fareJ: Math.round(legs.reduce((t, l) => t + l.fareJ, 0) * k) };
        (byDest.get(dest) || byDest.set(dest, []).get(dest)).push(o);
    };
    for (const l1 of legsFrom(A.city)) { push([l1]); for (const l2 of legsFrom(l1.to)) push([l1, l2]); }
    const reached = new Set(byDest.keys());
    for (const l1 of legsFrom(A.city)) for (const l2 of legsFrom(l1.to)) for (const l3 of legsFrom(l2.to)) if (!reached.has(l3.to)) push([l1, l2, l3]);
    const out = new Map();
    for (const [dest, list] of byDest) {
        if (dest === A.city) continue;
        list.sort((p, q) => p.mins - q.mins || p.fare - q.fare);
        const best = list[0].mins, keep = [], add = o => { if (o && !keep.includes(o) && keep.length < 3) keep.push(o); };
        list.filter(o => !o.stops).forEach(add);
        add(list[0]); add(list.slice().sort((p, q) => p.fare - q.fare)[0]);
        for (const o of list) if (o.mins <= best * 1.8 + 3 && !keep.some(k => k.legs[0].al === o.legs[0].al)) add(o);
        out.set(dest, keep.sort((p, q) => p.mins - q.mins));
    }
    return (A._itins = out);
}
function airFindItin(A, key) { for (const list of airItins(A).values()) for (const o of list) if (o.key === key) return o; return null; }
// The check-in / phone list: one entry per option, grouped by destination on the client.
function airItinActions(client, A, remote) {
    const w = client.world, money = Math.floor(w.sessionCoins || 0) + (w.bankCoins || 0), out = [];
    const dests = [...airItins(A)].sort((p, q) => p[1][0].mins - q[1][0].mins);
    for (const [dest, list] of dests) {
        const B = WL.airportByCity.get(dest), cB = W_CITIES.find(c => c.id === dest), g = wGC(A.sb.x, A.sb.y, B.sb.x, B.sb.y), cb = Math.cos(g.brg);
        const head = cb > 0.7 ? 'north' : cb < -0.7 ? 'south' : Math.sin(g.brg) > 0 ? 'east' : 'west';
        for (const o of list) { const plan = airPlan(o.legs, Date.now() + (remote ? AIR_LEAD_REMOTE : AIR_LEAD_DESK)), dep = plan[0].dep, arr = plan[plan.length - 1].arr; out.push({ a: 'tix:' + o.key, dep, arr, gate: plan[0].gate, mins: Math.round((arr - dep) / 6000) / 10, tz0: W_CITIES.find(c => c.id === A.city).tz, on: money >= o.fare, onJ: money >= o.fareJ, city: dest, code: B.code, name: cB.name, tz: cB.tz, head, km: Math.round(o.legs.reduce((t, l) => t + l.len, 0) / 1000),
            fare: o.fare, fareJ: o.fareJ, stops: o.stops, pole: (o.legs.find(l => l.pole) || {}).pole || '', via: o.legs.slice(0, -1).map(l => WL.airportByCity.get(l.to).code), legs: plan.map(l => ({ al: l.al, fn: l.fn, ac: l.ac, from: WL.airportByCity.get(l.from).code, to: WL.airportByCity.get(l.to).code, dep: l.dep, arr: l.arr, gate: l.gate })), label: `${B.code} · ${cB.name}` }); }
    }
    return out;
}
function worldBuyItin(client, A, key, cls, remote) {
    const w = client.world, o = A && airFindItin(A, key); if (!o) return false;
    const price = worldCPrice(client, cls === 'J' ? o.fareJ : o.fare), l0 = o.legs[0], B = WL.airportByCity.get(o.legs[o.legs.length - 1].to), cB = W_CITIES.find(c => c.id === B.city);
    if (!worldPayToll(client, price)) { worldNotice(client, `That ticket costs ${fmtMoney(price)} coins.`, { level: 'bad' }); return false; }
    const plan = airPlan(o.legs, Date.now() + (remote ? AIR_LEAD_REMOTE : AIR_LEAD_DESK));
    w.itin = { key, legs: plan, i: 0, cls, fare: price, until: plan[plan.length - 1].arr + 30 * 60000 };
    const via = o.stops ? ` via ${o.legs.slice(0, -1).map(l => WL.airportByCity.get(l.to).code).join(', ')}` : ' nonstop';
    worldNotice(client, `🎫 ${cls === 'J' ? 'Business' : 'Economy'} ticket ${A.code} → ${B.code} (${cB.name})${via}. ${AIRLINES[l0.al].name} ${l0.fn} departs in ${worldMinSec(plan[0].dep - Date.now())} from Gate ${plan[0].gate}; boarding opens ${Math.round(AIR_BOARD / 60000 * 10) / 10} min before. ${remote ? `Head to ${A.name} – your mobile boarding pass works at the gate.` : 'Go through security to the gate.'}`, { level: 'good' });
    w.promptKey = '\u0000'; worldPushState(client);
    return true;
}
function worldTicketLeg(w, A) { const it = w.itin; if (!it || it.until < Date.now()) return null; const l = it.legs[it.i]; return l && (!A || l.from === A.city) ? l : null; }
function worldBoardFlight(client, A, leg) {
    const w = client.world, p = client.player, B = leg && WL.airportByCity.get(leg.to);
    if (!w || !p || !B || B === A || p.vehicle || p.flight || w.scene !== 'ext') return;
    const ac = AIRCRAFT[leg.ac] || AIRCRAFT.narrow, AL = AIRLINES[leg.al], f = flightCreate(A, B, PLANE_CRUISE * ac.speed, leg.sd || 0, leg.sa || 0);
    f.al = leg.al; f.ac = leg.ac; f.fn = leg.fn; f.cls = w.itin ? w.itin.cls : 'Y'; f.liv = 0; f.svc = leg.fn + '@' + (leg.k ?? 0);
    if (leg.dep != null && Date.now() < leg.dep) { f.ph = 'board'; f.dep = leg.dep; }   // sit at the stand until the scheduled departure
    if (client.room) client.room.drones = client.room.drones.filter(d => d.owner !== p);
    p.activeDrones = 0; w.task = null;
    p.flight = f; p.ghost = true; p.x = f.x; p.y = f.y; p.vx = p.vy = 0;
    p.inputs = { up: false, down: false, left: false, right: false, shooting: false, angle: p.inputs?.angle || 0, repel: false };
    const fromCity = W_CITIES.find(c => c.id === A.city), toCity = W_CITIES.find(c => c.id === B.city), it = w.itin, last = !it || it.i >= it.legs.length - 1;
    worldNotice(client, `${AL.name} ${leg.fn} · ${A.code} → ${B.code} (${toCity.name}) · ${ac.name}${f.viaPole ? ` · over the ${f.viaPole === 'N' ? 'North' : 'South'} Pole` : ''}. ${f.cls === 'J' ? 'Welcome to Business – the menu is on us. ' : ''}${f.ph === 'board' ? `Find your seat – we push back from Gate ${leg.gate} in ${worldMinSec(f.dep - Date.now())}.` : 'Taxiing to the runway.'}`, { level: 'good' });
    w.flightInfo = { from: A.city, to: B.city, fromName: fromCity.name, toName: toCity.name, fromCode: A.code, toCode: B.code, dir: f.head, tz: toCity.tz, fromTz: fromCity.tz, total: flightRemaining(f), dist: f.dist,
        dep: f.dep || 0, gate: leg.gate || 0, agate: leg.agate || 0, svc: f.svc,
        long: leg.ac === 'wide' || leg.ac === 'quad' || f.dist > W_GAP * 0.9 ? 1 : 0, east: f.dir === 'east' ? 1 : 0, al: leg.al, alName: AL.name, fn: leg.fn, ac: leg.ac, acName: ac.name, cls: f.cls, pole: f.viaPole || '',
        next: !last ? (() => { const n = it.legs[it.i + 1]; return `${AIRLINES[n.al].name} ${n.fn} to ${WL.airportByCity.get(n.to).code}`; })() : '' };
    worldPushFlight(client);
    worldPushState(client);
}
function worldPushFlight(client) {
    const w = client.world, f = client.player?.flight;
    if (!w || !f || !w.flightInfo) { sendWorld(client, 'world_flight', { f: null }); return; }
    const rem = flightRemaining(f), gs = flightSpeed(f), sp = Math.max(FL_VR / f.land.kT, f.ph === 'air' ? gs : 0) * 60;
    sendWorld(client, 'world_flight', { f: { ...w.flightInfo, ph: f.ph, wait: f.ph === 'board' ? Math.max(0, Math.round((f.dep - Date.now()) / 1000)) : 0, rem: Math.round(rem), eta: Math.round(rem / sp + 25 + (f.ph === 'board' ? Math.max(0, f.dep - Date.now()) / 1000 : 0)), alt: Math.round(f.alt * 100) / 100, kmh: Math.round(gs * 60 * 3.6 / 10) } });
}
function worldStepFlight(e) {
    if (e.flight.pilot) return pilotStep(e);
    const f = e.flight, ev = flightStep(f);
    e.x = f.x; e.y = f.y; e.vx = 0; e.vy = 0;
    const c = e.room.clients.find(q => q.player === e);
    const north = e.flight && e.flight.q ? e.flight.q[2] > 0 : f.y < W_YEQ;
    if (ev === 'pole' && c && c.world && c.world.flightInfo) { c.world.flightInfo.dir = north ? 'south' : 'north'; worldPushFlight(c); }
    if (ev === 'pole' && c) worldNotice(c, `🧭 ${f.poleKm < 25 ? `Over the ${north ? 'North' : 'South'} Pole` : `Passing the ${north ? 'North' : 'South'} Pole, ${f.poleKm} km off the wing`} – every time zone meets there. You're heading ${north ? 'south' : 'north'} now, down the far side of the world.`, { level: 'warn' });
    if (ev === 'wrap' && c) worldNotice(c, f.wrapEast ? '✈ Crossing the International Date Line eastbound – calendars go back one day.' : '✈ Crossing the International Date Line westbound – calendars jump forward one day.', { level: 'warn' });
    if (ev === 'push' && c) { worldNotice(c, `🚪 Doors closed. ${AIRLINES[f.al] ? AIRLINES[f.al].name + ' ' : ''}${f.fn || ''} is pushing back from Gate ${f.gate} – right on time.`, { level: 'good' }); worldPushFlight(c); }
    if (ev === 'done') worldEndFlight(e, c);
}
function worldEndFlight(e, client) {
    const f = e.flight, B = WL.airportByCity.get(f.to), city = W_CITIES.find(q => q.id === f.to);
    e.flight = null; e.ghost = false; e.vx = e.vy = 0;
    const pos = { x: B.off.x, y: B.off.y }; layoutPushOut(WL, pos, e.radius); e.x = pos.x; e.y = pos.y;
    if (!client || !client.world) return;
    client.world.ext = { x: e.x, y: e.y }; client.world.flightInfo = null;
    sendWorld(client, 'world_flight', { f: null });
    const it = client.world.itin;
    if (it && it.legs[it.i] && it.legs[it.i].to === f.to) {
        it.i++;
        if (it.i < it.legs.length) {                                     // a connection: straight to the gate, airside, without going through the city
            const n = it.legs[it.i], key = worldTermKey(B.city, apTermOf(B, B.stands[(n.sd || 0) % B.stands.length]) || 1), def = worldInteriorDef(key), gs = def.stations.find(q => q.use === 'gate');
            it.until = Math.max(it.until, Date.now() + 30 * 60000);
            worldGoto(client, key, gs.x, gs.y + 70);
            if (n.dep != null && Date.now() > n.dep - 20000) { worldTicketCheck(client); worldPushState(client); return; }   // ran late: rebooked onto the next one
            const n2 = it.legs[it.i];
            worldNotice(client, `🔁 Welcome to ${city.name} (${worldTzLabel(city.tz)}). Your connection ${AIRLINES[n2.al].name} ${n2.fn} to ${WL.airportByCity.get(n2.to).code} leaves from Gate ${n2.gate || 1} in ${worldMinSec((n2.dep || Date.now()) - Date.now())}${Date.now() >= (n2.dep || 0) - AIR_BOARD ? ' – boarding now' : ''}.`, { level: 'good' });
            worldPushState(client); return;
        }
        client.world.itin = null;
    }
    worldNotice(client, `Welcome to ${city.name}! Local time ${worldLocalClock(city.tz)} (${worldTzLabel(city.tz)}).`, { level: 'good' });
    worldPushState(client); worldSave(client);
}
// ===================== Central Air pilots: fly the aircraft yourself =====================
// A pilot flight (p.flight.pilot) carries the fields the renderer already uses for airliners (x, y, a, v, alt, q, h, vs),
// so everyone sees the aircraft, but the cockpit controls drive it instead of the timetable autopilot:
//   ground: chart coordinates; true speed vs (sphere units/tick; chart speed v = vs·sec φ); nose-wheel steering, brakes
//   air:    a point q on the sphere with heading h (like the airliners); bank → turn rate, elevator → vertical speed
// Altitude is in feet. It changes PILOT_ALT_K times faster than the vertical speed shown (the world's time compression),
// so a 3° glide path is ≈ 172 ft per km to go and ≈ 800 ft/min on final, as in a real airliner.
// Touching the ground anywhere but a runway – or too hard, too fast, banked, sideways or with the gear up – is a crash:
// you die and respawn. A safe landing at the destination pays PILOT_PAY coins per 1000 km of route (±5% for the landing).
const PILOT_PAY = 7400, PILOT_ALT_K = 12, PILOT_KT = 7.5, PILOT_CEIL = 41000, PILOT_FT_KM = 172;
const PILOT_VS = [17, 15.2, 14, 13];                     // stall speed (true units/tick) with flaps 0, 1, 2, FULL
const PILOT_TD_MAX = 27, PILOT_SINK_MAX = 1100, PILOT_FLAP_MAX = [99, 42, 34, 28];   // touchdown limits; flap speed limits
function pilotKm(A, B) { return Math.max(1, Math.round(wGC(A.sb.x, A.sb.y, B.sb.x, B.sb.y).d / 1000)); }
function pilotPay(km) { return Math.round(km * PILOT_PAY / 1000); }
function pilotAc(km) { return km > 1150 ? 'wide' : 'narrow'; }
function pilotIsPilot(w) { const co = worldEmployer(w); return !!co && co.kind === 'pilot'; }
function pilotAirportAt(x, y, m = 0) {
    if (!WL) return null;
    for (const A of WL.airports) { const b = A.blk; if (!b) continue; const dx = wrapDx(x - b.x); if (dx >= -m && dx <= b.w + m && y >= b.y - m && y <= b.y + b.h + m) return A; }
    return null;
}
function pilotRunwayAt(A, x, y, m = 25) {
    if (!A) return null;
    for (const r of A.rws || []) { const dx = wrapDx(x - r.x); if (dx >= -m && dx <= r.w + m && y >= r.y - m && y <= r.y + r.h + m) return r; }
    return null;
}
// Runway names as painted: an east-west runway is 09 landing eastbound and 27 westbound, a north-south one 18 / 36.
function pilotRwName(r, dir) { if (r.v) return dir > 0 ? '18' : '36'; return (dir > 0 ? '09' : '27') + (r.nr ? (dir > 0 ? r.nr : r.nr === 'L' ? 'R' : 'L') : ''); }
function pilotThresholds(A) {
    if (A._thr) return A._thr;
    const out = [];
    for (const r of A.rws || []) {
        if (r.v) out.push({ r, x: r.x + r.w / 2, y: r.y + 150, dx: 0, dy: 1, n: pilotRwName(r, 1), len: r.h }, { r, x: r.x + r.w / 2, y: r.y + r.h - 150, dx: 0, dy: -1, n: pilotRwName(r, -1), len: r.h });
        else out.push({ r, x: r.x + 150, y: r.y + r.h / 2, dx: 1, dy: 0, n: pilotRwName(r, 1), len: r.w }, { r, x: r.x + r.w - 150, y: r.y + r.h / 2, dx: -1, dy: 0, n: pilotRwName(r, -1), len: r.w });
    }
    return (A._thr = out);
}
// Approach guidance for the destination: a runway end is picked by which final approach fix (PILOT_FAF out on the
// extended centreline) is nearest, re-picked every 10 s until you're established on the localiser. Distances in true
// units; cross > 0 means left of the centreline. fd is the flight-director course: to the fix, then an intercept.
const PILOT_FAF = 22000;
function pilotApp(f, B) {
    const ths = pilotThresholds(B); if (!ths.length) return null;
    const k = wSec(f.y), fafOf = q => ({ x: q.x - q.dx * PILOT_FAF * k, y: q.y - q.dy * PILOT_FAF * k });
    let A = f.appT && f.appT.ap === B.city ? f.appT : null;
    if (!A || (!A.loc && f.t - A.at > 600)) {
        let bi = 0, bd = Infinity;
        ths.forEach((q, i) => { const p = fafOf(q), d = Math.hypot(wrapDx(p.x - f.x), p.y - f.y) - q.len * 0.3; if (d < bd) { bd = d; bi = i; } });
        f.appT = A = { ap: B.city, i: bi, at: f.t, loc: A && A.i === bi ? A.loc : 0 };
    }
    const t = ths[A.i], rx = wrapDx(f.x - t.x), ry = f.y - t.y, along = -(rx * t.dx + ry * t.dy) / k, cross = (rx * t.dy - ry * t.dx) / k;
    const crs = Math.atan2(t.dy, t.dx), herr = Math.abs(flAng(f.a - crs)), p = fafOf(t), fafD = Math.hypot(wrapDx(p.x - f.x), p.y - f.y) / k, fafA = Math.atan2(p.y - f.y, wrapDx(p.x - f.x));
    if (!A.loc && along > 2500 && along < 60000 && Math.abs(cross) < Math.max(1200, along * 0.1) && herr < 0.9) A.loc = 1;
    if (A.loc && (along < -4000 || Math.abs(cross) > 9000)) A.loc = 0;
    const toFaf = !A.loc && fafD > 2500 && (along < 6000 || Math.abs(cross) > along * 0.35 + 1500);
    const fd = toFaf ? fafA : flAng(crs + clamp(cross / 1000 * 0.45, -0.8, 0.8));
    return { t, along, cross, crs, loc: A.loc, fafD, fafA, toFaf, fd, gp: Math.max(0, along / 1000) * PILOT_FT_KM };
}
function pilotNearestThreshold(A, x, y) { let best = null, bd = Infinity; for (const t of pilotThresholds(A)) { const d = Math.hypot(wrapDx(x - t.x), y - t.y); if (d < bd) { bd = d; best = t; } } return best && { t: best, d: bd }; }
function pilotDeg(a) { return ((a * 180 / Math.PI) % 360 + 360) % 360; }
function pilotHdg(a) { return pilotDeg(a + Math.PI / 2); }          // chart angle (0 = east, y grows south) → compass heading
// The destination menu: every other airport, with distance and pay. Pilots can get a flight at any airport.
function pilotHere(client) {
    const w = client.world, p = client.player; if (!w || !p || !WL) return null;
    if (w.scene === 'ext') return pilotAirportAt(p.x, p.y, 600);
    const def = client.room && client.room.def; if (!def) return null;
    if (def.ap) return WL.airportByCity.get(def.ap) || null;
    if (def.coId === 'centralair') return WL.airportByCity.get('central') || null;
    return null;
}
function worldPilotMenu(client) {
    const w = client.world, p = client.player; if (!w || !p) return;
    if (!pilotIsPilot(w)) { worldNotice(client, 'Only Central Air pilots can fly. Apply at Central Air Flight Ops, next to Terminal 3 at Central City International.', { level: 'warn' }); return; }
    if (p.flight || p.vehicle || p.taxiRide) { worldNotice(client, 'Finish what you are doing first.'); return; }
    const A = pilotHere(client);
    if (!A) { worldNotice(client, 'Go to an airport to pick up a flight – Central Air Flight Ops is at Central City International, or press J at any airport.', { level: 'warn' }); return; }
    const list = WL.airports.filter(B => B !== A).map(B => { const km = pilotKm(A, B), c = W_CITIES.find(q => q.id === B.city), ac = pilotAc(km); return { to: B.city, code: B.code, name: c.name, ap: B.name, km, pay: pilotPay(km), ac, acName: AIRCRAFT[ac].name, tz: c.tz }; }).sort((a, b) => a.km - b.km);
    sendWorld(client, 'world_pilot', { menu: { from: A.city, code: A.code, name: A.name, list, rate: PILOT_PAY } });
}
function worldPilotStart(client, toCity) {
    const w = client.world; let p = client.player; if (!w || !p || w.dead) return;
    if (!pilotIsPilot(w) || p.flight || p.vehicle || p.taxiRide) return;
    const A = pilotHere(client), B = WL.airportByCity.get(toCity); if (!A || !B || A === B) return;
    // where the aircraft waits: the Central Air crew apron at the hub, otherwise a free stand's push-back point, nose to the taxiway
    const busy = (x, y) => worldRoom.entities.some(e => e.flight && e.flight.pilot && Math.hypot(wrapDx(e.x - x), e.y - y) < 300);
    let spot = null;
    for (const c of A.crew || []) if (!busy(c.x, c.y)) { spot = { x: c.x, y: c.y, a: c.a, g: c.g }; break; }
    if (!spot) for (const S of [...A.stands].sort((p1, p2) => (p2.remote || 0) - (p1.remote || 0))) { if (busy(S.ox, S.oy)) continue; spot = { x: S.ox, y: S.oy, a: S.oy > A.ty ? -Math.PI / 2 : Math.PI / 2, g: S.g }; break; }
    if (!spot) { const S = A.stands[0]; spot = { x: S.ox, y: S.oy, a: S.oy > A.ty ? -Math.PI / 2 : Math.PI / 2, g: S.g }; }
    if (w.scene !== 'ext') worldGoto(client, 'ext', spot.x, spot.y);
    p = client.player; if (!p) return;
    if (client.room) client.room.drones = client.room.drones.filter(d => d.owner !== p);
    p.activeDrones = 0; w.task = null; w.mission = null;
    const km = pilotKm(A, B), ac = pilotAc(km), cB = W_CITIES.find(c => c.id === B.city), cA = W_CITIES.find(c => c.id === A.city);
    const f = {
        pilot: 1, from: A.city, to: B.city, km, pay: pilotPay(km), ac, al: 'CA', fn: 'CA' + (900 + airHash(String(client.dbId)) % 90), liv: 0, svc: 'pilot:' + p.id,
        x: spot.x, y: spot.y, a: spot.a, v: 0, vs: 0, q: null, h: null, alt: 0, ph: 'ground', ft: 0, fpm: 0, bank: 0,
        thr: 0, flaps: 1, gear: 1, br: 1, apOn: 0, atOn: 0, apAlt: 36000, apSpd: 440,
        ctl: { thr: 0, el: 0, ai: 0, fl: 1, gr: 1, br: 1, ap: 0, at: 0, alt: 36000, spd: 440, t: 0 },
        vmax: PLANE_CRUISE * AIRCRAFT[ac].speed * 1.1, t: 0, airT: 0, flown: 0, took: 0, landed: 0, landAp: null, stopT: 0, warn: [], maxAlt: 0, start: Date.now(), stand: spot.g
    };
    p.flight = f; p.ghost = true; p.x = f.x; p.y = f.y; p.vx = p.vy = 0;
    p.inputs = { up: false, down: false, left: false, right: false, shooting: false, angle: p.inputs?.angle || 0, repel: false };
    const vr = Math.round(PILOT_VS[1] * 1.1 * PILOT_KT);
    sendWorld(client, 'world_pilot', { start: { fn: f.fn, ac, acName: AIRCRAFT[ac].name, from: { code: A.code, name: cA.name, city: A.city }, to: { code: B.code, name: cB.name, city: B.city, ap: B.name }, km, pay: f.pay,
        vs: PILOT_VS.map(v => Math.round(v * PILOT_KT)), vr, vmo: Math.round(f.vmax * PILOT_KT), td: Math.round(PILOT_TD_MAX * PILOT_KT), sink: PILOT_SINK_MAX, fmax: PILOT_FLAP_MAX.map(v => Math.round(v * PILOT_KT)), ftkm: PILOT_FT_KM, stand: spot.g } });
    worldNotice(client, `🧑‍✈️ Captain, you have the aircraft: Central Air ${f.fn} (${AIRCRAFT[ac].name}) at stand ${spot.g}, ${A.code} → ${B.code} ${cB.name}, ${km.toLocaleString()} km. A safe landing pays ≈ ${fmtMoney(f.pay)} coins. Release the brakes (B), taxi to a runway, full throttle and rotate at ${vr} kt.`, { level: 'good' });
    worldPushState(client);
}
function pilotClient(e) { return e.room && e.room.clients.find(q => q.player === e); }
// One tick (60 Hz) of the aircraft.
function pilotStep(e) {
    const f = e.flight, client = pilotClient(e); f.t++;
    const c = f.ctl, fresh = Date.now() - (c.t || 0) < 700, inp = e.inputs || {};
    let el = fresh ? c.el : (inp.up ? 1 : 0) - (inp.down ? 1 : 0), ai = fresh ? c.ai : (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    el = clamp(el || 0, -1, 1); ai = clamp(ai || 0, -1, 1);
    f.flaps = c.fl; f.br = c.br; f.atOn = c.at; f.apAlt = c.alt; f.apSpd = c.spd;
    if (c.ap && !f.apOn && f.ph === 'air') { f.apOn = 1; }
    if (!c.ap || f.ph !== 'air') f.apOn = 0;
    if (f.apOn && (Math.abs(el) > 0.35 || Math.abs(ai) > 0.35) && fresh && c.man) { f.apOn = 0; c.ap = 0; if (client) worldNotice(client, '🔔 Autopilot disconnected – you have control.', { level: 'warn' }); }
    let thrCmd = c.thr;
    if (f.atOn && f.ph === 'air') thrCmd = clamp(f.thr + (f.apSpd / PILOT_KT - f.vs) * 0.02, 0, 1);    // autothrottle holds the selected speed
    f.thr += clamp(thrCmd - f.thr, -0.012, 0.012);                    // the engines spool up and down
    const Vs = PILOT_VS[f.flaps] || PILOT_VS[0], vmax = f.vmax;
    f.warn = [];
    if (f.ph === 'ground') {
        f.gear = 1;                                                    // weight on wheels: the gear stays down
        const thrust = f.thr * 0.075, roll = f.vs > 0 ? (f.br ? 0.42 : 0.004) : 0, drag = 0.075 / (vmax * vmax) * f.vs * f.vs * (1 + 0.25 * f.flaps);
        f.vs = Math.max(0, f.vs + thrust - roll - drag);
        if (f.br && f.vs < 0.45) f.vs = 0;
        const steer = ai * (f.vs < 6 ? 0.03 : 0.18 / f.vs) * Math.min(1, f.vs / 0.8);
        f.a = flAng(f.a + steer);
        f.v = f.vs * wSec(f.y); f.x = wrapX(f.x + Math.cos(f.a) * f.v); f.y += Math.sin(f.a) * f.v;
        f.fpm = 0; f.ft = 0; f.bank = 0; f.alt = 0;
        const A = pilotAirportAt(f.x, f.y);
        if (!A && f.vs > 1.2) return pilotCrash(e, client, f.landed ? 'You ran off the end of the runway' : 'You left the airport and ran onto rough ground');
        if (f.t % 3 === 0 && f.vs > 0) { const pr = { x: f.x, y: f.y }; if (layoutPushOut(WL, pr, 46)) { if (f.vs > 2.5) return pilotCrash(e, client, 'You crashed into an obstacle on the ground'); f.x = pr.x; f.y = pr.y; f.vs = 0; } }
        if (A && !pilotRunwayAt(A, f.x, f.y, 0) && f.vs > 4.5) f.warn.push('TAXI SPEED');
        if (f.vs >= Vs * 1.1 && el > 0.2 && !(f.landed && f.t - f.tdT < 90)) {   // rotate: lift off (not in the first moments after a touchdown)
            if (!pilotRunwayAt(A, f.x, f.y, 0)) return pilotCrash(e, client, 'You tried to take off without a runway under you');
            f.ph = 'air'; f.ft = 10; f.fpm = 1200; f.airT = 0; f.q = wVec(f.x, f.y); f.h = wTan(f.q, f.a); f.landed = 0; f.landAp = null; f.stopT = 0;
            if (!f.took && client) worldNotice(client, `🛫 Positive rate – you're airborne from ${WL.airportByCity.get(f.from).code}. Gear up (G), flaps up (Z) as you accelerate, and climb towards ${Math.round(f.apAlt / 1000)}000 ft.`, { level: 'good' });
            f.took = 1;
        }
        if (f.landed && f.vs < 0.6) { f.stopT++; if (f.stopT > 60 * 30 && client) return pilotFinish(client, true); } else f.stopT = 0;
    } else {
        f.airT++;
        if (c.gr !== f.gear) f.gear = c.gr ? 1 : 0;
        const s = f.vs, drag = 0.10 / (vmax * vmax) * s * s * (1 + 0.25 * f.flaps + (f.gear ? 0.35 : 0));
        f.vs = Math.max(5, s + f.thr * 0.10 - drag - f.fpm * 9e-6);
        // vertical: the stick commands a climb or descent rate; centred, it holds the altitude
        let tf = el * (el >= 0 ? 4500 : 5000), tb = ai * Math.PI / 6;
        if (f.apOn) {                                                  // autopilot: NAV (direct, then the approach), ALT hold, APP (localiser + glideslope)
            const B = WL.airportByCity.get(f.to), dB = wDistV(f.q, wVec(B.sb.x, B.sb.y)), ap = dB < 150000 ? pilotApp(f, B) : null;
            tf = clamp((f.apAlt - f.ft) * 1.2, -3000, 3000);
            if (ap) {
                tb = clamp(flAng(ap.fd - f.a) * 1.4, -Math.PI / 7, Math.PI / 7);
                if (c.app && ap.loc && f.ft >= ap.gp - 200) {                  // glideslope captured
                    tf = clamp(-f.vs * 3.6 * PILOT_FT_KM / PILOT_ALT_K + (ap.gp - f.ft) * 1.5, -2000, 500); f.gs = 1;
                    if (f.ft < 100) { f.apOn = 0; c.ap = 0; c.app = 0; f.gs = 0; if (client) worldNotice(client, '🔔 100 ft – autopilot off. Flare gently (W) and land it!', { level: 'warn' }); }
                }
            } else {
                const T = wVec(B.sb.x, B.sb.y), q = f.q, qt = wDot(q, T);
                let d = [T[0] - q[0] * qt, T[1] - q[1] * qt, T[2] - q[2] * qt]; d = Math.hypot(d[0], d[1], d[2]) < 1e-9 ? wEN(q).n : wNorm(d);
                const sg = Math.atan2(wDot(q, wCross(f.h, d)), wDot(f.h, d));  // > 0: the destination is to the left
                tb = clamp(-sg * 1.6, -Math.PI / 7, Math.PI / 7);
            }
        } else f.gs = 0;
        const margin = clamp((f.vs - Vs) / (Vs * 0.5), 0, 1);
        if (tf > 0) tf *= margin;                                      // a slow aircraft can't climb
        tf -= 900 * (1 - Math.cos(f.bank));                            // a steep bank loses lift
        if (f.vs < Vs) { tf = Math.min(tf, -2500 - (Vs - f.vs) * 900); f.warn.push('STALL'); }
        f.fpm += clamp(tf - f.fpm, -80, 80);
        f.ft += f.fpm / 3600 * PILOT_ALT_K;
        if (f.ft > PILOT_CEIL) { f.ft = PILOT_CEIL; f.fpm = Math.min(0, f.fpm); }
        f.maxAlt = Math.max(f.maxAlt, f.ft);
        f.bank += clamp(tb - f.bank, -0.02, 0.02);
        const tr = Math.tan(f.bank) / Math.tan(Math.PI / 6) * 0.012 * clamp(30 / f.vs, 0.5, 1.6);   // > 0: a right turn
        const q = f.q, qh = wCross(q, f.h), ct = Math.cos(-tr), st = Math.sin(-tr);
        const h = [f.h[0] * ct + qh[0] * st, f.h[1] * ct + qh[1] * st, f.h[2] * ct + qh[2] * st];
        const th = f.vs / W_R, cc = Math.cos(th), sn = Math.sin(th);
        const nq = wNorm([q[0] * cc + h[0] * sn, q[1] * cc + h[1] * sn, q[2] * cc + h[2] * sn]);
        let nh = [h[0] * cc - q[0] * sn, h[1] * cc - q[1] * sn, h[2] * cc - q[2] * sn]; const r = wDot(nh, nq);
        nh = wNorm([nh[0] - nq[0] * r, nh[1] - nq[1] * r, nh[2] - nq[2] * r]);
        f.q = nq; f.h = nh;
        const pc = wChart(nq), ox = f.x; f.x = pc.x; f.y = pc.y; f.a = wAng(nq, nh); f.v = f.vs * Math.min(8, wSec(f.y));
        if (Math.abs(pc.x - ox) > W_CIRC * 0.75 && client) worldNotice(client, pc.x < ox ? '✈ Crossing the International Date Line eastbound.' : '✈ Crossing the International Date Line westbound.', { level: 'warn' });
        f.alt = clamp(f.ft / 36000, 0, 1); f.flown += f.vs;
        // warnings
        if (f.vs > vmax * 1.04) f.warn.push('OVERSPEED');
        if (f.vs > (PILOT_FLAP_MAX[f.flaps] || 99)) f.warn.push('FLAP SPEED');
        if (f.ft < 2500 && f.fpm < -2200) f.warn.push('PULL UP');
        else if (f.ft < 1000 && f.fpm < -1300) f.warn.push('SINK RATE');
        if (!f.gear && f.ft < 1500 && f.fpm < -200) f.warn.push('GEAR');
        if (Math.abs(f.bank) > 0.6) f.warn.push('BANK ANGLE');
        if (f.vs > vmax * 1.3) return pilotCrash(e, client, 'The airframe broke up in an overspeed dive');
        if (f.ft <= 0) {                                               // touchdown (or not)
            f.ft = 0;
            const A = pilotAirportAt(f.x, f.y), rw = pilotRunwayAt(A, f.x, f.y), sink = -f.fpm, bankDeg = Math.abs(f.bank) * 180 / Math.PI;
            let why = null;
            if (!rw) why = A ? 'You touched down off the runway' : 'You flew into the ground';
            else if (!f.gear) why = 'You landed with the gear up';
            else if (sink > PILOT_SINK_MAX) why = `You slammed into the runway at ${Math.round(sink)} ft/min`;
            else if (f.vs > PILOT_TD_MAX) why = `You touched down far too fast (${Math.round(f.vs * PILOT_KT)} kt)`;
            else if (bankDeg > 12) why = 'A wingtip hit the runway – too much bank';
            else if (Math.abs(Math.sin(f.a - (rw.v ? Math.PI / 2 : 0))) > 0.42) why = 'You touched down across the runway';
            if (why) return pilotCrash(e, client, why);
            f.ph = 'ground'; f.q = f.h = null; f.fpm = 0; f.bank = 0; f.alt = 0; f.landed = 1; f.landAp = A.city; f.sink = Math.max(0, Math.round(sink)); f.stopT = 0; f.tdT = f.t; f.apOn = 0; c.ap = 0; c.at = 0;
            const dir = rw.v ? (Math.sin(f.a) > 0 ? 1 : -1) : (Math.cos(f.a) > 0 ? 1 : -1);
            f.rwName = pilotRwName(rw, dir);
            if (client) worldNotice(client, `🛬 Touchdown on runway ${f.rwName} at ${A.code}, ${f.sink} ft/min – ${f.sink < 250 ? 'butter-smooth!' : f.sink < 600 ? 'a good landing.' : 'firm, but safe.'} Brakes (B), throttle idle, then taxi clear and stop.`, { level: 'good' });
        }
    }
    e.x = f.x; e.y = f.y; e.vx = 0; e.vy = 0;
}
function pilotLandingFactor(f) { return f.sink < 250 ? 1.05 : f.sink < 600 ? 1 : 0.95; }
// Disembark: at the destination after a landing you're paid; anywhere else the flight is abandoned (no pay).
function pilotFinish(client, auto) {
    const w = client.world, e = client.player, f = e && e.flight; if (!f || !f.pilot || f.ph !== 'ground') return;
    const A = pilotAirportAt(f.x, f.y) || WL.airportByCity.get(f.from), cA = W_CITIES.find(c => c.id === A.city), co = worldEmployer(w);
    const atDest = f.landed && f.landAp === f.to && A.city === f.to;
    e.flight = null; e.ghost = false; e.vx = e.vy = 0;
    const pos = { x: A.off.x, y: A.off.y }; layoutPushOut(WL, pos, e.radius); e.x = pos.x; e.y = pos.y; w.ext = { x: e.x, y: e.y };
    let pay = 0;
    if (atDest && co && co.kind === 'pilot') {
        const k = pilotLandingFactor(f); pay = Math.round(f.pay * k * worldPayMul(client));
        w.sessionCoins += pay; w.jobLast = w.playMs; w.jobTasks = (w.jobTasks || 0) + 1; w.warned = Infinity;
        const sc = worldJobScore(client, f.pay, worldRank(w)); if (sc) worldNotice(client, `✈ Flight logged: +${fmtMoney(sc)} score.`, { level: 'good' });
        worldNotice(client, `✅ ${f.fn} complete: ${WL.airportByCity.get(f.from).code} → ${A.code}, ${f.km.toLocaleString()} km, landing ${f.sink} ft/min${k > 1 ? ' (smooth-landing bonus +5%)' : k < 1 ? ' (hard landing −5%)' : ''}. +${fmtMoney(pay)} coins (unbanked – deposit them!). Welcome to ${cA.name}, captain. Press J for your next flight.`, { level: 'good', sessionCoins: w.sessionCoins });
    } else if (f.landed && f.landAp !== f.from) worldNotice(client, `You diverted to ${A.code}. Central Air only pays for flights that reach their destination.`, { level: 'warn' });
    else worldNotice(client, f.took ? 'You brought the aircraft back. Flight cancelled – no pay.' : 'Flight cancelled. The ground crew takes the aircraft back.');
    sendWorld(client, 'world_pilot', { end: { ok: pay > 0, pay, code: A.code, km: f.km, sink: f.sink || 0 } });
    worldPushState(client); worldSave(client);
}
function pilotCrash(e, client, why) {
    const f = e.flight; if (!f) return;
    const x = f.x, y = f.y;
    e.flight = null; e.x = x; e.y = y; e.vx = e.vy = 0; e.ghost = true;
    for (const c2 of worldClients) { const p2 = c2.player; if (c2.world && c2.world.scene === 'ext' && p2 && (p2 === e || Math.hypot(wrapDx(p2.x - x), p2.y - y) < 25000)) sendWorld(c2, 'world_boom', { x: Math.round(x), y: Math.round(y), big: 1 }); }
    if (!client || !client.world) return;
    sendWorld(client, 'world_pilot', { end: { ok: false, crash: why } });
    worldOnPlayerDeath(client, e, `💥 ${why}. Central Air ${f.fn} was lost and you did not survive. You respawn – unbanked cash lost.`, 3000);
}
function worldPilotMsg(client, d) {
    const w = client.world, p = client.player; if (!w || !p) return;
    if (d.act === 'menu') return worldPilotMenu(client);
    if (d.act === 'fly') return worldPilotStart(client, String(d.to || ''));
    const f = p.flight; if (!f || !f.pilot) return;
    if (d.act === 'ctl') {
        const c = f.ctl, num = (v, a, b, def) => { v = Number(v); return Number.isFinite(v) ? clamp(v, a, b) : def; };
        c.thr = num(d.thr, 0, 1, c.thr); c.el = num(d.el, -1, 1, 0); c.ai = num(d.ai, -1, 1, 0); c.fl = Math.round(num(d.fl, 0, 3, c.fl)); c.gr = d.gr ? 1 : 0; c.br = d.br ? 1 : 0;
        c.ap = d.ap ? 1 : 0; c.app = d.app ? 1 : 0; c.at = d.at ? 1 : 0; c.alt = Math.round(num(d.alt, 1000, PILOT_CEIL, c.alt) / 100) * 100; c.spd = Math.round(num(d.spd, 120, 560, c.spd)); c.man = d.man ? 1 : 0; c.t = Date.now();
    } else if (d.act === 'park') pilotFinish(client, false);
}
function worldPushPilot(client) {
    const p = client.player, f = p && p.flight; if (!f || !f.pilot) return;
    const B = WL.airportByCity.get(f.to), here = f.ph === 'ground' ? pilotAirportAt(f.x, f.y) : null;
    const g = wGC(f.x, f.y, B.sb.x, B.sb.y), distKm = g.d / 1000, gs = f.vs * 60;   // sphere units per second
    const o = { ph: f.ph, kt: Math.round(f.vs * PILOT_KT), ft: Math.round(f.ft), fpm: Math.round(f.fpm), hdg: Math.round(pilotHdg(f.a) * 10) / 10, bank: Math.round(f.bank * 1800 / Math.PI) / 10,
        thr: Math.round(f.thr * 100), fl: f.flaps, gr: f.gear, br: f.br, ap: f.apOn, at: f.atOn, dist: Math.round(distKm), brg: Math.round(pilotDeg(g.brg)), eta: f.vs > 1 ? Math.round(g.d / gs) : 0,
        warn: f.warn, landed: f.landed, stop: f.ph === 'ground' && f.vs < 0.6 ? 1 : 0, here: here ? here.code : '', dest: here && here.city === f.to ? 1 : 0, stopT: Math.round(f.stopT / 60) };
    if (f.ph === 'ground' && here) {                                   // taxi guidance: the nearest runway threshold
        const n = pilotNearestThreshold(here, f.x, f.y), rw = pilotRunwayAt(here, f.x, f.y, 0);
        if (n) o.rw = { n: n.t.n, km: Math.round(n.d / wSec(f.y)) / 1000, brg: Math.round(pilotHdg(Math.atan2(n.t.y - f.y, wrapDx(n.t.x - f.x)))), on: rw ? 1 : 0, len: Math.round(n.t.len / wSec(f.y)) };
    }
    if (f.ph === 'air' && distKm < 150) {                               // approach guidance: fix, localiser and glideslope for the chosen runway
        const ap = pilotApp(f, B);
        if (ap) o.app = { n: ap.t.n, km: Math.round(ap.along / 100) / 10, loc: Math.round(ap.cross), gp: Math.round(ap.gp), crs: Math.round(pilotHdg(ap.crs)), est: ap.loc, faf: ap.toFaf ? 1 : 0, fafKm: Math.round(ap.fafD / 100) / 10, fafBrg: Math.round(pilotHdg(ap.fafA)), fd: Math.round(pilotHdg(ap.fd)), gs: f.gs || 0,
            vref: Math.round(PILOT_VS[f.flaps] * 1.3 * PILOT_KT), gfpm: Math.round(-f.vs * 3.6 * PILOT_FT_KM / PILOT_ALT_K) };
    }
    o.app2 = f.ctl.app || 0; o.vref = Math.round(PILOT_VS[3] * 1.3 * PILOT_KT);
    sendWorld(client, 'world_pilot', { s: o });
}
function worldDoRest(client) {
    const p = client.player, w = client.world; if (!p || Date.now() < (w.restUntil || 0)) { worldNotice(client, 'You are already well rested.'); return; }
    w.restUntil = Date.now() + 20000; p.hp = p.getEffectiveMaxHp(); worldSave(client); worldNotice(client, 'You rest in bed. Health restored and progress saved.', { level: 'good' });
}

// ---- interaction prompts ----------------------------------------------------------------------
// A prompt is what the player can currently interact with. The client anchors the bubble to
// (ax, ay) – e.g. on top of the bank building – and F triggers the first enabled action.
function worldComputePrompt(client) {
    if (client.world && client.world.itin && (worldTickN % 20 === 0)) worldTicketCheck(client);
    const w = client.world, p = client.player; if (!w || !p || !WL) return null;
    if (w.scene !== 'ext') return worldInteriorPrompt(client);
    if (p.flight && p.flight.pilot) {                                    // in the cockpit: once stopped on the ground, shut down and get out
        const f = p.flight; if (f.ph !== 'ground' || f.vs > 0.6) return null;
        const A = pilotAirportAt(f.x, f.y), atDest = A && f.landed && f.landAp === f.to && A.city === f.to;
        return { id: 'pilot', kind: 'pilot', ax: f.x, ay: f.y - 170, title: `✈ ${f.fn} · ${A ? A.code : ''}`, mini: !atDest,
            lines: atDest ? [`Arrived safely – ${f.km.toLocaleString()} km`, `Pay ≈ ${fmtMoney(Math.round(f.pay * pilotLandingFactor(f)))} coins · auto shut-down in ${Math.max(0, 30 - Math.round(f.stopT / 60))} s`] : [f.took ? 'Not at your destination' : 'Parked · brakes set'],
            actions: [{ a: 'park', label: atDest ? `✅ Shut down & collect ${fmtMoney(Math.round(f.pay * pilotLandingFactor(f)))}` : f.took ? 'Leave the aircraft (no pay)' : 'Cancel the flight', on: true }] };
    }
    if (p.flight) return null;
    if (p.taxiRide) { const r = p.taxiRide; return { id: 'taxiride', kind: 'taxiride', ax: p.x, ay: p.y - 60, title: '🚕 Taxi to ' + r.dest.label, lines: [`Meter: ${worldCPrice(client, worldTaxiFare(r))} coins`], actions: [{ a: 'stop', label: 'Stop here and pay', on: true }], mini: true }; }
    if (p.vehicle) {
        const spec = p.vehicle.spec, slow = Math.abs(p.vehicle.v) <= 3.5, fuel = Math.round(w.fuel ?? 100);
        if (Math.abs(p.vehicle.v) < 1.5) for (const q of worldChunkList(p.x, p.y, 1, 'props')) {
            if (q.k !== 'pump' || Math.hypot(q.x + q.w / 2 - p.x, q.y + q.h / 2 - p.y) > 140) continue;
            const per = worldFuelPrice(p) * (1 - ((p.worldFx && p.worldFx.discount) || 0)), need = Math.max(0, 100 - fuel);
            return { id: 'pump', kind: 'pump', ax: p.x, ay: p.y - 60, title: '⛽ Fuel pump', lines: [`Tank ${fuel}% · ${per.toFixed(2)} coins / L`], actions: [{ a: 'fill', label: need >= 1 ? `Fill up (${Math.round(need)} L · ${Math.round(need * per)})` : 'Tank is full', on: need >= 1 }, { a: 'exit', label: 'Get out', on: true }] };
        }
        return { id: 'exitcar', kind: 'exitcar', ax: p.x, ay: p.y - 56, title: spec.name, lines: [slow ? `Park up and get out · fuel ${fuel}%` : `Slow down to get out · fuel ${fuel}%`], actions: [{ a: 'exit', label: 'Get out', on: slow }], mini: true };
    }
    let best = null, bd = Infinity;
    const consider = (d, pr) => { if (d < bd) { bd = d; best = pr; } };
    const bank = WL.bank, dlr = WL.dealer;
    const dist = (pt) => Math.hypot(pt.x - p.x, pt.y - p.y);
    const coins = w.bankCoins || 0, cash = Math.floor(w.sessionCoins || 0);
    if (dist(bank.door) < 130) consider(dist(bank.door), { id: 'bank', kind: 'bank', ax: bank.x + bank.w / 2, ay: bank.y + bank.h / 2, title: 'Central Bank', lines: [`Unbanked cash: ${fmtMoney(cash)}`, `Account balance: ${fmtMoney(coins)}`, cash > 0 ? 'Deposit it before you lose it!' : 'Nothing to deposit'], actions: [{ a: 'deposit', label: 'Deposit all', on: cash > 0 }] });
    if (dist(dlr.door) < 150) {
        const old = w.car ? WORLD_CARS.find(c => c.id === w.car) : null;
        consider(dist(dlr.door), { id: 'dealer', kind: 'dealer', ax: dlr.x + dlr.w / 2, ay: dlr.y + dlr.h / 2, title: 'Car Dealership', lines: [`Account balance: ${fmtMoney(coins)}`, old ? `Trade-in: ${old.name} for ${fmtMoney(old.price * 0.5)}` : 'Cars are parked in the car park next door'],
            actions: WORLD_CARS.map(c => { const cost = Math.max(0, worldCPrice(client, c.price) - (old ? Math.floor(old.price * 0.5) : 0)); return { a: 'buy:' + c.id, label: c.id === w.car ? c.name + ' (owned)' : `${c.name} – ${fmtMoney(cost)}`, on: c.id !== w.car && coins >= cost }; }) });
    }
    for (const ap of WL.airports) {                                  // airport: the terminal door, and your own gate's stand out on the apron
        if (Math.abs(ap.door.x - p.x) > 7000 || Math.abs(ap.door.y - p.y) > 7000) continue;
        const dd = dist(ap.door), city = W_CITIES.find(c => c.id === ap.city), t = worldTicketLeg(w, ap), S = t && t.sd != null ? ap.stands[t.sd % ap.stands.length] : null, dg = S ? Math.hypot(S.x - p.x, S.y - p.y) : Infinity;
        if (dg < 340) {
            const B = WL.airportByCity.get(t.to), cB = W_CITIES.find(c => c.id === B.city), now = Date.now(), open = now >= t.dep - AIR_BOARD, left = t.dep - now;
            consider(dg - 60, { id: 'gate:' + ap.city, kind: 'gate', ctx: ap, ax: S.x, ay: S.y - 160, title: `✈ ${ap.code} · Gate ${S.g}`,
                lines: [`${AIRLINES[t.al].name} ${t.fn} · ${ap.code} → ${B.code} ${cB.name}`, open ? `Boarding now – doors close in ${worldMinSec(left)}` : `Boarding opens in ${worldMinSec(left - AIR_BOARD)}`],
                actions: [{ a: 'board', label: open ? `Board ${t.fn} to ${cB.name}` : `Boarding opens in ${worldMinSec(left - AIR_BOARD)}`, on: open }] });
        } else if (!ap.mega && dd < 160) {
            consider(dd, { id: 'terminal:' + ap.city, kind: 'terminal', ctx: { ap, n: 1 }, ax: ap.term.x + ap.term.w / 2, ay: ap.term.y + ap.term.h / 2, title: ap.name, lines: [`Check-in · security · departure lounge · gates 1–${ap.stands.length}`, t ? `Your flight ${t.fn} leaves from Gate ${t.gate} in ${worldMinSec(t.dep - Date.now())}` : `${airItins(ap).size} destinations`], actions: [{ a: 'enter', label: 'Enter the terminal', on: true }] });
        } else if (ap.mega) for (const T of ap.terms) {                    // the hub: one entrance per terminal
            const d2 = dist(T.door); if (d2 > 170) continue;
            const g = ap.stands.filter(q => (q.t || 0) === T.n).map(q => q.g), mine = t && apTermOf(ap, S) === T.n;
            consider(d2, { id: 'terminal:' + ap.city + ':' + T.n, kind: 'terminal', ctx: { ap, n: T.n }, ax: T.x + T.w / 2, ay: T.y + T.h / 2, title: `${ap.name} · Terminal ${T.n}`,
                lines: [`Check-in · security · gates ${g.length ? Math.min(...g) + '–' + Math.max(...g) : ''}${T.n === 1 ? ' · bus gates' : ''} · SkyTrain to the other terminals`, t ? `Your flight ${t.fn} leaves from Gate ${t.gate}${mine ? ' – this terminal' : apTermOf(ap, S) ? ` in Terminal ${apTermOf(ap, S)}` : ''} in ${worldMinSec(t.dep - Date.now())}` : `${airItins(ap).size} destinations from ${ap.code}`],
                actions: [{ a: 'enter', label: `Enter Terminal ${T.n}`, on: true }] });
        }
    }
    const cx = clamp(Math.floor(p.x / W_CHUNK), 0, W_NCH - 1), cy = clamp(Math.floor(p.y / W_CHUNK), 0, W_NCH - 1);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const ch = WL.chunks.get((cx + dx) + (cy + dy) * W_NCH); if (!ch) continue;
        for (const b of ch.buildings) {
            const work = worldWorkOf(b);
            if (!work && !b.hid && !b.shop && !b.attr && b.k !== 'hotel' && b.k !== 'inn' && b.k !== 'motel' && b.k !== 'megamall' && b.k !== 'cathedral') continue;
            const d = dist(b.door); if (d > 110 || d >= bd) continue;
            const ax = b.x + b.w / 2, ay = b.y + b.h / 2, city = W_CITIES.find(c => c.id === b.city) || null;
            if (b.attr || b.k === 'cathedral') {
                const co = work && W_COMPANIES.find(c => c.id === work), price = worldCPrice(client, worldItemPrice({ price: b.k === 'cathedral' ? 4 : 9 }, city));
                consider(d, { id: 'attr:' + b.id, kind: 'attraction', ctx: b, ax, ay, title: b.nm || (co ? co.name : 'Gallery'), lines: [b.k === 'cathedral' ? 'Historic cathedral · open to visitors' : 'Exhibition open to the public', co ? `Hiring: ${co.role} (staff entrance)` : ''].filter(Boolean),
                    actions: [{ a: 'visit', label: `Visit (${price})`, on: true }, ...(co ? [{ a: 'enter', label: 'Staff entrance', on: true }] : [])] });
            } else if (work) {
                const co = W_COMPANIES.find(c => c.id === work), mine = w.job?.co === co.id, branch = !b.work;
                consider(d, { id: 'work:' + b.id, kind: 'work', ctx: b, ax, ay, title: co.name + (branch ? ' (branch)' : ''), lines: [mine ? `You work here as ${WORLD_RANKS[worldRank(w)]} ${co.role}` : co.kind === 'pilot' ? `Hiring: Pilots · ${fmtMoney(co.pay)} coins per 1000 km flown` : `Hiring: ${co.role} · ~${worldPayFor(co, b.door)} coins per ${co.kind === 'desk' ? 'task' : co.kind === 'farm' ? '5 crops' : 'job'}`, co.perk ? 'Perk: ' + WORLD_PERKS[co.perk] : 'Staff entrance – reception inside'], actions: [{ a: 'enter', label: 'Go inside', on: true }] });
            } else if (b.shop) {
                const sk = SHOP_KINDS[b.shop], sp = worldShopPrompt(client, b.shop, sk.items, city, b.fuel ? 'airport' : 'street');
                consider(d, { id: 'shop:' + b.id, kind: 'shop', ctx: { city, items: worldCultureItems(b.shop, sk.items, city) }, ax, ay, title: (b.fuel ? '⛽ ' : '') + (b.sn || sk.name), lines: [`${city ? city.name + ' prices' : 'Roadside prices'} · cash ${fmtMoney(cash)} · bank ${fmtMoney(coins)}`, ...(sp.greet ? [sp.greet] : [])], actions: sp.actions, pick: true });
            } else if (b.k === 'megamall') {
                consider(d, { id: 'mall:' + b.id, kind: 'mallenter', ctx: b, ax, ay, title: b.nm || 'Shopping mall', lines: [`${b.lv || 3} levels of shops, cafés and souvenirs`], actions: [{ a: 'enter', label: 'Go inside', on: true }] });
            } else if (b.k === 'hotel' || b.k === 'inn' || b.k === 'motel') {
                const mine = worldStayValid(w) && w.stay.bid === b.id, price = worldCPrice(client, worldStayPrice(b)), stars = b.k === 'hotel' ? '★'.repeat(b.stars || 4) : b.k === 'inn' ? 'Inn' : 'Motel';
                consider(d, { id: 'hotel:' + b.id, kind: 'hotel', ctx: b, ax, ay, title: `${b.nm || 'Hotel'} · ${stars}`, lines: mine ? [`Your room is booked for ${worldFmtMs(w.stay.until - Date.now())} more`] : [`A room for 30 min: rest, heal and respawn here`, `Price ${fmtMoney(price)} (cash or bank)`],
                    actions: mine ? [{ a: 'room', label: 'Go to your room', on: true }] : [{ a: 'book', label: `Book a room · ${fmtMoney(price)}`, on: cash + coins >= price }] });
            } else if (b.hid) {
                const o = houseOwner.get(b.hid);
                if (!o) { const hp = worldCPrice(client, b.price); consider(d, { id: 'house:' + b.hid, kind: 'house', ctx: b, ax, ay, title: 'House for sale', lines: [`${['Cosy', 'Family', 'Large'][b.tier || 0]} home · ${fmtMoney(hp)} coins`, `Account balance: ${fmtMoney(coins)}`], actions: [{ a: 'buy', label: `Buy for ${fmtMoney(hp)}`, on: coins >= hp }] }); }
                else if (o.owner_id === client.dbId) consider(d, { id: 'house:' + b.hid, kind: 'house', ctx: b, ax, ay, title: 'Your house', lines: ['Your private home – only you can enter'], actions: [{ a: 'enter', label: 'Go inside', on: true }] });
                else consider(d, { id: 'house:' + b.hid, kind: 'house', ctx: b, ax, ay, title: `${o.name}'s house`, lines: ['Locked'], actions: [] });
            }
        }
    }
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const ch = WL.chunks.get((cx + dx) + (cy + dy) * W_NCH); if (!ch) continue;
        for (const a of ch.props) {
            if (a.k === 'stall') {
                const d = Math.hypot(a.x + 32 - p.x, a.y + 20 - p.y); if (d > 90) continue;
                const sk = STALL_KINDS[a.sk] || STALL_KINDS.food, city = W_CITIES.find(c => c.id === a.city) || null, sp = worldShopPrompt(client, a.sk || 'food', sk.items, city, 'street');
                consider(d, { id: 'stall:' + a.id, kind: 'stall', ctx: { city, items: worldCultureItems(a.sk || 'food', sk.items, city) }, ax: a.x + 32, ay: a.y - 30, title: sk.name, lines: [city ? city.name : '', ...(sp.greet ? [sp.greet] : [])], actions: sp.actions, pick: true });
                continue;
            }
            if (a.k !== 'atm') continue;
            const d = Math.hypot(a.x + 13 - p.x, a.y + 7 - p.y); if (d > 85) continue;
            consider(d, { id: 'atm:' + a.x + ',' + a.y, kind: 'atm', ax: a.x + 13, ay: a.y - 36, title: 'ATM', lines: [`Unbanked cash: ${fmtMoney(cash)}`, `Account balance: ${fmtMoney(coins)}`], actions: [{ a: 'deposit', label: cash > 0 ? `Deposit ${fmtMoney(cash)}` : 'Nothing to deposit', on: cash > 0 }], mini: true });
        }
    }
    const tr = taxiRides.get(client);
    if (tr && tr.phase === 'waiting') { const d = Math.hypot(tr.x - p.x, tr.y - p.y); if (d < 140) consider(d - 50, { id: 'taxi', kind: 'taxi', ax: tr.x, ay: tr.y - 50, title: '🚕 Your taxi', lines: [`To ${tr.dest.label}`], actions: [{ a: 'board', label: 'Get in', on: true }, { a: 'cancel', label: 'Cancel', on: true }], mini: true }); }
    const pc = parkedCars.get(client.dbId);
    if (pc && !pc.driven) { const d = Math.hypot(pc.x - p.x, pc.y - p.y); if (d < 85) { const spec = WORLD_CARS.find(c => c.id === pc.model); consider(d - 40, { id: 'car', kind: 'car', ax: pc.x, ay: pc.y - 50, title: 'Your ' + spec.name, lines: ['Press F to get in'], actions: [{ a: 'drive', label: 'Get in', on: true }], mini: true }); } }
    return best;
}
function worldInteriorPrompt(client) {
    const w = client.world, p = client.player, room = client.room, def = room.def; if (!def) return null;
    const near = (o, r) => Math.hypot(o.x - p.x, o.y - p.y) < (r || o.r || 90);
    const exitD = Math.hypot(def.door.px - p.x, def.door.py - p.y);
    let best = null, bd = Infinity;
    const consider = (d, pr) => { if (d < bd) { bd = d; best = pr; } };
    for (const s of def.stations) if (s.use && near(s)) { const r = worldUsePrompt(client, def, s); if (r) consider(r[0] - 10, r[1]); }
    if (exitD < def.door.r) consider(exitD, { id: 'exit', kind: 'exit', ax: def.door.px, ay: def.door.py - 40, title: def.stay ? 'Leave your room' : def.kind === 'house' ? 'Front door' : 'Exit building', lines: ['Back to the street'], actions: [{ a: 'exit', label: 'Go outside', on: true }], mini: true });
    if (def.kind === 'office') {
        const co = W_COMPANIES.find(c => c.id === def.coId), emp = worldEmployer(w), mine = emp && emp.id === co.id, now = Date.now();
        if (near(def.reception)) {
            const lines = [co.name, co.kind === 'pilot' ? `${co.role} · ${fmtMoney(co.pay)} coins per 1000 km, paid on a safe landing` : `${co.role} · ${worldPayFor(co, w.ext)} coins per shift`]; const actions = [];
            const how = { desk: `Desk tasks take ${co.task}s`, courier: 'Pick up and deliver parcels around town (J: next job)', taxi: 'Drive passengers in your own car (J: next fare)', guide: 'Lead tour groups round the sights (J: next tour)', farm: 'Harvest crops: shoot the shapes in farm fields', pilot: 'Fly Central Air jets yourself from any airport (J: flight dispatch). Crash and you die.' }[co.kind];
            lines.push(how); if (co.perk) lines.push('Perk: ' + WORLD_PERKS[co.perk]);
            lines.push(co.kind === 'pilot' ? `${WORLD_RANK_TASKS} flights per promotion · type rating: narrow-body and wide-body jets` : `Company level ${worldCoLevel(co)} · promotion every ${WORLD_RANK_TASKS} tasks (+15% pay each)`);
            if (mine) { lines.push(`${WORLD_RANKS[worldRank(w)]} · shift due in ${worldFmtMs(worldFireMs(co) - (w.playMs - w.jobLast))}`); actions.push({ a: 'quit', label: 'Resign', on: true }); }
            else if (emp) lines.push(`Resign from ${emp.name} first`);
            else if (now < (w.jobCd || 0)) lines.push(`Recently fired – retry in ${worldFmtMs((w.jobCd || 0) - now)}`);
            else { lines.push(`Work at least every ${Math.round(worldFireMs(co) / 60000)} min of play or you will be fired`); actions.push({ a: 'apply', label: 'Apply for the job', on: true }); }
            consider(Math.hypot(def.reception.x - p.x, def.reception.y - p.y) - 60, { id: 'reception', kind: 'reception', ax: def.reception.x, ay: def.reception.y - 90, title: 'Reception', lines, actions });
        }
        for (const s of def.stations) if (!s.use && near(s) && co.kind === 'pilot') {
            consider(Math.hypot(s.x - p.x, s.y - p.y) - 30, { id: s.id, kind: 'desk', ctx: s, ax: s.x, ay: s.y - 70, title: '🛫 Flight dispatch', lines: mine ? ['Pick a route – your aircraft waits on the crew apron', `${fmtMoney(co.pay)} coins per 1000 km on a safe landing`] : ['Pilots only – apply at reception'], actions: mine ? [{ a: 'dispatch', label: '✈ Open flight dispatch', on: true }] : [] });
        }
        for (const s of def.stations) if (!s.use && near(s) && co.kind !== 'pilot') {
            const t = w.task && w.task.desk === s.id;
            const desk = co.kind === 'desk', lines = !mine ? ['You need a job here – apply at reception'] : !desk ? ['Your work is out in the city – press J for the next job'] : (t ? ['Working…'] : [`Earn ~${Math.round(worldPayFor(co, w.ext) * (1 + 0.15 * worldRank(w)))} coins · takes ${co.task}s`, 'Stay at your desk until finished']);
            consider(Math.hypot(s.x - p.x, s.y - p.y) - 30, { id: s.id, kind: 'desk', ctx: s, ax: s.x, ay: s.y - 70, title: 'Work station', lines, actions: mine && desk ? [t ? { a: 'cancel', label: 'Stop', on: true } : { a: 'work', label: 'Start work', on: true }] : [] });
        }
    } else if (def.kind === 'mall') {
        const b = WL.buildingById.get(def.bid), city = b && W_CITIES.find(c => c.id === b.city);
        for (const s of def.stations) if (!s.use && near(s)) {
            if (s.shop) { const sp = worldShopPrompt(client, s.shop, SHOP_KINDS[s.shop].items, city, def.casino ? 'casino' : 'mall'); consider(Math.hypot(s.x - p.x, s.y - p.y), { id: s.id, kind: 'shop', ctx: { city, items: worldCultureItems(s.shop, SHOP_KINDS[s.shop].items, city) }, ax: s.x, ay: s.y - 80, title: SHOP_KINDS[s.shop].name, lines: [def.theme.name, ...(sp.greet ? [sp.greet] : [])], actions: sp.actions, pick: true }); }
            else consider(Math.hypot(s.x - p.x, s.y - p.y), { id: s.id, kind: 'escalator', ax: s.x, ay: s.y - 70, title: 'Escalator', lines: [s.id === 'up' ? `Up to level ${def.lv + 1}` : `Down to level ${def.lv - 1}`], actions: [{ a: s.id, label: s.id === 'up' ? '⬆ Go up' : '⬇ Go down', on: true }], mini: true });
        }
    } else {
        for (const s of def.stations) if (s.id === 'bed' && near(s)) consider(Math.hypot(s.x - p.x, s.y - p.y) - 30, { id: 'bed', kind: 'bed', ax: s.x, ay: s.y - 90, title: 'Bed', lines: ['Rest to restore health and save your progress'], actions: [{ a: 'rest', label: 'Rest', on: true }] });
    }
    return best;
}
function worldFmtMs(ms) { ms = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(ms / 60) + ':' + String(ms % 60).padStart(2, '0'); }
function worldPromptForSend(pr) { if (!pr) return null; const { ctx, ...rest } = pr; return rest; }

function worldInteract(client, d) {
    const w = client.world, p = client.player; if (!w || !p || w.dead) return;
    const pr = worldComputePrompt(client); if (!pr || pr.id !== d.id) return;
    const act = (pr.actions || []).find(a => a.a === d.a); if (!act || act.on === false) return;
    switch (pr.kind) {
        case 'bank': case 'atm': worldDeposit(client); break;
        case 'dealer': if (act.a.startsWith('buy:')) worldBuyCar(client, act.a.slice(4)); break;
        case 'work': { const def = worldInteriorDef('work:' + pr.ctx.id); worldGoto(client, 'work:' + pr.ctx.id, def.spawn.x, def.spawn.y); break; }
        case 'house':
            if (act.a === 'buy') worldBuyHouse(client, pr.ctx);
            else { const def = worldInteriorDef('house:' + pr.ctx.hid); w.homeDoor = worldOutsideDoor(pr.ctx); worldGoto(client, 'house:' + pr.ctx.hid, def.spawn.x, def.spawn.y); }
            break;
        case 'car': worldEnterCar(client); break;
        case 'exitcar': worldExitCar(client, false); break;
        case 'exit': {
            const def = client.room.def, b = def.hid ? WL.houseById.get(def.hid) : WL.buildingById.get(def.bid);
            const pos = b ? worldOutsideDoor(b) : WL.spawn; worldGoto(client, 'ext', pos.x, pos.y); break;
        }
        case 'reception': {
            const def = client.room.def, co = W_COMPANIES.find(c => c.id === def.coId);
            if (act.a === 'apply') { w.job = { co: co.id }; w.jobLast = w.playMs; w.jobTasks = 0; w.mission = null; worldNotice(client, co.kind === 'pilot' ? `🧑‍✈️ Welcome to ${co.name}, ${WORLD_RANKS[0]} ${co.role}! Use a dispatch console here (or press J at any airport) to pick a route. You earn ${fmtMoney(co.pay)} coins per 1000 km on a safe landing – a crash costs your life. Fly at least every ${Math.round(worldFireMs(co) / 60000)} minutes of play.` : `You're hired as ${WORLD_RANKS[0]} ${co.role} at ${co.name}! ${co.kind === 'desk' ? 'Complete a task at any desk' : co.kind === 'farm' ? 'Harvest crops in the fields' : 'Press J outside for your next job'} at least every ${Math.round(worldFireMs(co) / 60000)} minutes of play.`, { level: 'good' }); }
            else if (act.a === 'quit') { w.job = null; w.task = null; w.mission = null; w.jobTasks = 0; worldNotice(client, `You resigned from ${co.name}.`); worldPushMission(client); }
            worldPushState(client); worldSave(client); break;
        }
        case 'desk':
            if (act.a === 'dispatch') { worldPilotMenu(client); break; }
            if (act.a === 'work') { w.task = { desk: pr.id, start: Date.now(), x: p.x, y: p.y }; }
            else w.task = null;
            break;
        case 'bed': worldDoRest(client); break;
        case 'pilot': pilotFinish(client, false); break;
        case 'gate': if (act.a === 'board') worldBoardWithTicket(client, pr.ctx); else if (act.a === 'enter') { const key = worldTermKey(pr.ctx.city, 1), def = worldInteriorDef(key); worldGoto(client, key, def.spawn.x, def.spawn.y); } break;
        case 'terminal': if (act.a === 'enter') { const key = worldTermKey(pr.ctx.ap.city, pr.ctx.n || 1), def = worldInteriorDef(key); worldGoto(client, key, def.spawn.x, def.spawn.y); } break;
        case 'use': case 'tickets': worldUse(client, pr.ctx, act.a, d); break;
        case 'shop': case 'stall': if (act.a.startsWith('buy:')) worldBuyItem(client, act.a.slice(4), pr.ctx.city); break;
        case 'attraction': if (act.a === 'visit') worldVisit(client, pr.ctx); else if (act.a === 'enter') { const def = worldInteriorDef('work:' + pr.ctx.id); worldGoto(client, 'work:' + pr.ctx.id, def.spawn.x, def.spawn.y); } break;
        case 'hotel':
            if (act.a === 'book') worldBookStay(client, pr.ctx);
            else if (act.a === 'room') { const def = worldInteriorDef('stay:' + pr.ctx.id); worldGoto(client, 'stay:' + pr.ctx.id, def.spawn.x, def.spawn.y); }
            break;
        case 'mallenter': { const def = worldInteriorDef('mall:' + pr.ctx.id + ':1'); worldGoto(client, 'mall:' + pr.ctx.id + ':1', def.spawn.x, def.spawn.y); break; }
        case 'escalator': {
            const def = client.room.def, lv = def.lv + (act.a === 'up' ? 1 : -1), key = 'mall:' + def.bid + ':' + lv, nd = worldInteriorDef(key), st = nd.stations.find(q => q.id === (act.a === 'up' ? 'down' : 'up'));
            worldGoto(client, key, st ? st.x : nd.spawn.x, st ? st.y - 40 : nd.spawn.y); break;
        }
        case 'pump': if (act.a === 'fill') worldRefuel(client); else if (act.a === 'exit') worldExitCar(client, false); break;
        case 'taxi': if (act.a === 'board') worldBoardTaxi(client); else if (act.a === 'cancel') { taxiRides.delete(client); worldPushTaxi(client); } break;
        case 'taxiride': if (act.a === 'stop') worldEndTaxi(client, false); break;
    }
    w.promptKey = '\u0000';                       // force the next prompt (even "none") to be sent
}

// ===================== JOBS, SHOPS, HOTELS, FUEL, TAXIS ======================================================
// ---- employment: ranks, perks, per-company conditions ----------------------------------------------------------
const WORLD_RANKS = ['Trainee', 'Junior', 'Senior', 'Lead', 'Manager'];
const WORLD_RANK_TASKS = 8;                                   // tasks per promotion
const WORLD_PERKS = {
    bonus: '15% chance of a double-pay task', tips: 'Tips: up to +40% on each task', meal: 'Free meal: each task restores 25% health',
    hazard: 'Hazard pay +30% (each task costs a little health)', flex: 'Flexible hours: twice as long before you are fired', fuel: 'Fuel card: +8 L in your car per task'
};
const COMPANY_LEVEL_XP = [0, 20, 60, 150, 350, 800];       // xp needed for levels 1..6; each level: +6% pay and 2 more branch offices
function worldRank(w) { return Math.min(WORLD_RANKS.length - 1, Math.floor((w.jobTasks || 0) / WORLD_RANK_TASKS)); }
function worldFireMs(co) { return (co ? co.strict : 15) * 60000 * (co && co.perk === 'flex' ? 2 : 1); }
function worldCoLevel(co) { return companyState.get(co.id)?.level || 1; }
function worldCityMul(pos) { return ((pos && worldCityAt(pos.x, pos.y)) || null); }
// Score for one unit of work: roughly 30 + half the base pay (capped), +10% per rank, then the admin multiplier.
// Goes through addXP, so the equipped tank's score perk applies. Returns the score actually added.
function worldJobScore(client, basePay, rank) {
    const p = client.player; if (!p || !client.world || client.world.dead) return 0;
    const base = clamp(Math.round(30 + (basePay || 0) * 0.5), 30, 1500) * (1 + 0.1 * (rank || 0)) * GameConfig.scoreMul;
    return base > 0 ? p.addXP(Math.round(base)) || 0 : 0;
}
// Coins earned from work: the equipped tank's pay perk and the admin coin multiplier.
function worldPayMul(client) { const fx = (client.player && client.player.worldFx) || NO_FX; return (1 + (fx.pay || 0)) * GameConfig.coinMul; }
// What a purchase costs this player (garage: VIP discount).
function worldCPrice(client, n) { const fx = (client && client.player && client.player.worldFx) || NO_FX; return fx.discount ? Math.max(1, Math.round(n * (1 - fx.discount))) : n; }
// One completed unit of work of any kind: pays, applies perks, counts towards promotion and the company's expansion.
function worldCompleteWork(client, co, basePay, what, xpGain = 1, scoreBase = basePay) {
    const w = client.world, p = client.player, rankBefore = worldRank(w);
    let pay = basePay * (1 + 0.15 * rankBefore) * (1 + 0.06 * (worldCoLevel(co) - 1)) * worldPayMul(client), extra = '';
    if (co.perk === 'bonus' && Math.random() < 0.15) { pay *= 2; extra = ' · double-pay bonus!'; }
    if (co.perk === 'tips') { const t = Math.random() * 0.4; pay *= 1 + t; if (t > 0.05) extra = ` · tips +${Math.round(t * 100)}%`; }
    if (co.perk === 'hazard') { pay *= 1.3; if (p) p.hp = Math.max(1, p.hp - p.getEffectiveMaxHp() * 0.06); }
    if (co.perk === 'meal' && p) p.hp = Math.min(p.getEffectiveMaxHp(), p.hp + p.getEffectiveMaxHp() * 0.25);
    if (co.perk === 'fuel' && w.car) w.fuel = Math.min(100, (w.fuel ?? 100) + 8);
    pay = Math.max(1, Math.round(pay));
    w.sessionCoins += pay; w.jobLast = w.playMs; w.jobTasks = (w.jobTasks || 0) + 1;
    const sc = worldJobScore(client, scoreBase, rankBefore);
    worldNotice(client, `${what}: +${fmtMoney(pay)} coins (unbanked) · +${fmtMoney(sc)} score${extra}`, { level: 'good', sessionCoins: w.sessionCoins });
    const rank = worldRank(w);
    if (rank > rankBefore) worldNotice(client, `Promoted to ${WORLD_RANKS[rank]} ${co.role} at ${co.name}! Pay +${rank * 15}%.`, { level: 'good' });
    worldCompanyXp(co, xpGain);
    worldPushState(client); worldSave(client);
}

// ---- company expansion: shared progress of every player's work; growing companies open branch offices -------------
const companyState = new Map();                            // id -> { xp, level }
async function worldLoadCompanies() {
    const rows = await DB.all('SELECT * FROM world_companies');
    companyState.clear();
    for (const r of rows) companyState.set(r.id, { xp: r.xp, level: r.level });
    for (const co of W_COMPANIES) if (!companyState.has(co.id)) companyState.set(co.id, { xp: 0, level: 1 });
    worldAssignBranches();
}
function worldCompanyXp(co, n) {
    const st = companyState.get(co.id); st.xp += n;
    let lv = 1; while (lv < COMPANY_LEVEL_XP.length && st.xp >= COMPANY_LEVEL_XP[lv]) lv++;
    DB.w('INSERT INTO world_companies(id,xp,level) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET xp=excluded.xp, level=excluded.level', co.id, st.xp, lv);
    if (lv > st.level) {
        st.level = lv; worldAssignBranches();
        const list = [...WL.branch];
        for (const c of worldClients) { sendWorld(c, 'world_branches', { list }); worldNotice(c, `📈 ${co.name} expanded to level ${lv}: pay +${(lv - 1) * 6}% and ${(lv - 1) * 2} branch offices around the world.`, { level: 'good' }); }
    }
}
// Deterministic: each company has its own ordering of suitable buildings; the first (level-1)*2 free ones become branches.
function worldAssignBranches() {
    if (!WL) return;
    WL.branch = new Map(); WL.mapJ = null;
    const okKinds = { desk: ['tower', 'mid', 'apt'], courier: ['mid', 'apt', 'shop'], taxi: ['mid', 'apt', 'tower'], guide: ['old'], farm: ['barn'] };
    W_COMPANIES.forEach((co, ci) => {
        const n = (worldCoLevel(co) - 1) * 2; if (!n) return;
        const style = id => (W_CITIES.find(c => c.id === id) || {}).style;
        const cand = WL.buildings.filter(b => !b.work && !b.shop && !b.hid && (okKinds[co.kind] || okKinds.desk).includes(b.k) && co.styles.includes(style(b.city)));
        cand.sort((a, b) => wHash(WSEED, a.id, ci + 1) - wHash(WSEED, b.id, ci + 1));
        let k = 0; for (const b of cand) { if (k >= n) break; if (WL.branch.has(b.id)) continue; WL.branch.set(b.id, co.id); k++; }
    });
}
function worldWorkOf(b) { return b.work || (WL.branch && WL.branch.get(b.id)) || null; }

// ---- gigs: courier runs, taxi fares, guided tours (point-to-point missions in the open world) ------------------
function worldDoorsNear(x, y, rmin, rmax, filter) {
    const out = [];
    for (const b of WL.buildings) { if (!filter(b)) continue; const d = Math.hypot(wrapDx(b.door.x - x), b.door.y - y); if (d >= rmin && d <= rmax) out.push(b); }
    return out;
}
function worldGigLabel(b) { const c = W_CITIES.find(q => q.id === b.city); return (b.sn || b.nm || b.sign || ({ house: 'a house', old: 'a townhouse', apt: 'an apartment block', farmhouse: 'a farmhouse', mid: 'an office block', tower: 'a tower', terminal: 'the airport' }[b.k]) || 'an address') + (c ? ' (' + c.name + ')' : ''); }
function worldStartGig(client) {
    const w = client.world, p = client.player, co = worldEmployer(w);
    if (co && co.kind === 'pilot') { worldPilotMenu(client); return; }      // pilots: flight dispatch, at any airport (inside or out)
    if (!w || !p || w.scene !== 'ext') { worldNotice(client, 'Go outside to take a job.'); return; }
    if (!co || !['courier', 'taxi', 'guide'].includes(co.kind)) { worldNotice(client, 'Your job has no gigs – work at your desk instead.'); return; }
    if (w.mission) { worldNotice(client, 'Finish (or cancel) your current job first.'); return; }
    const city = worldCityAt(p.x, p.y), mul = city ? city.wageMul : 0.8, now = Date.now(), pick = a => a[Math.floor(Math.random() * a.length)];
    let m = null;
    if (co.kind === 'courier') {
        const depots = WL.buildings.filter(b => worldWorkOf(b) === co.id).sort((a, b) => Math.hypot(a.door.x - p.x, a.door.y - p.y) - Math.hypot(b.door.x - p.x, b.door.y - p.y));
        const depot = depots[0]; if (!depot) return;
        const drops = worldDoorsNear(depot.door.x, depot.door.y, 1500, 9000, b => ['house', 'shop', 'old', 'apt', 'mid', 'farmhouse'].includes(b.k));
        const drop = drops.length ? pick(drops) : null; if (!drop) { worldNotice(client, 'No deliveries right now.'); return; }
        const d = Math.hypot(depot.door.x - p.x, depot.door.y - p.y) + Math.hypot(drop.door.x - depot.door.x, drop.door.y - depot.door.y);
        m = { kind: 'courier', title: `Deliver a parcel for ${co.name}`, stops: [{ ...worldOutsideDoor(depot), label: 'Pick up at ' + co.name }, { ...worldOutsideDoor(drop), label: 'Deliver to ' + worldGigLabel(drop) }], pay: co.pay * mul * (0.8 + d / 3000), deadline: now + (75 + d / 110) * 1000 };
    } else if (co.kind === 'taxi') {
        if (!p.vehicle) { worldNotice(client, 'Get in your car first – CityCab drivers use their own car.'); return; }
        const js = worldChunkList(p.x, p.y, 2, 'junctions').filter(j => { const d = Math.hypot(j.x - p.x, j.y - p.y); return d > 700 && d < 3400; });
        if (!js.length) { worldNotice(client, 'No fares around here – drive into town.'); return; }
        const j = pick(js), pu = { x: j.x + 150, y: j.y + j.hh + 34 };
        const drops = worldDoorsNear(pu.x, pu.y, 2500, 12000, b => ['house', 'shop', 'old', 'hotel', 'inn', 'megamall', 'mall', 'tower', 'terminal'].includes(b.k));
        const drop = drops.length ? pick(drops) : null; if (!drop) return;
        const d = Math.hypot(drop.door.x - pu.x, drop.door.y - pu.y);
        m = { kind: 'taxi', title: 'CityCab fare', stops: [{ ...pu, label: 'Pick up the passenger', car: 1, pax: 1 }, { ...worldOutsideDoor(drop, 90), label: 'Drop off at ' + worldGigLabel(drop), car: 1 }], pay: co.pay * mul * (0.6 + d / 2500), deadline: now + (90 + d / 220) * 1000 };
    } else if (co.kind === 'guide') {
        const sights = WL.buildings.filter(b => (b.attr || b.k === 'cathedral' || b.k === 'hall') && Math.hypot(b.door.x - p.x, b.door.y - p.y) < 9000);
        if (sights.length < 2) { worldNotice(client, 'Tours run in the old town – head to Highmoor.'); return; }
        sights.sort(() => Math.random() - 0.5);
        const stops = sights.slice(0, 3).map(b => ({ ...worldOutsideDoor(b, 70), label: 'Show the group ' + (b.nm || b.sign || 'the gallery') }));
        let d = 0, q = p; for (const s of stops) { d += Math.hypot(s.x - q.x, s.y - q.y); q = s; }
        m = { kind: 'guide', title: 'Guided tour', stops, pay: co.pay * mul * (1.2 + d / 4000), deadline: now + (90 + d / 90) * 1000, group: 1 };
    }
    if (!m) return;
    if (p.worldFx && p.worldFx.work) m.deadline = now + (m.deadline - now) * (1 + p.worldFx.work);   // garage: Hustler
    m.co = co.id; m.i = 0; m.pay = Math.round(m.pay);
    w.mission = m;
    worldNotice(client, `${m.title}: ${m.stops[0].label}. Pays ~${m.pay}.`);
    worldPushMission(client);
}
function worldPushMission(client) {
    const m = client.world?.mission;
    sendWorld(client, 'world_mission', { m: m ? { kind: m.kind, title: m.title, i: m.i, n: m.stops.length, label: m.stops[m.i].label, x: Math.round(m.stops[m.i].x), y: Math.round(m.stops[m.i].y), pay: m.pay, left: Math.max(0, m.deadline - Date.now()), pax: m.kind === 'taxi' && m.i === 0 ? 1 : 0, rider: m.kind === 'taxi' && m.i > 0 ? 1 : 0, group: m.group || 0 } : null });
}
function worldMissionTick(client) {
    const w = client.world, p = client.player, m = w.mission; if (!m || !p) return;
    if (Date.now() > m.deadline) { w.mission = null; worldNotice(client, `Too slow – the ${m.kind === 'taxi' ? 'passenger got another cab' : m.kind === 'guide' ? 'tour group wandered off' : 'parcel was re-assigned'}.`, { level: 'bad' }); worldPushMission(client); return; }
    if (w.scene !== 'ext') return;
    const s = m.stops[m.i], d = Math.hypot(wrapDx(s.x - p.x), s.y - p.y);
    if (s.car && !(p.vehicle && Math.abs(p.vehicle.v) < 2.6)) { if (d < 160 && !p.vehicle) worldNoticeOnce(client, 'gigcar', 'Do this in your car.'); return; }
    if (d > (s.car ? 170 : 130)) return;
    m.i++;
    if (m.i >= m.stops.length) {
        const co = W_COMPANIES.find(c => c.id === m.co); w.mission = null; worldPushMission(client);
        if (co && worldEmployer(w) === co) worldCompleteWork(client, co, m.pay, { courier: 'Parcel delivered', taxi: 'Fare complete', guide: 'Tour finished' }[m.kind], 2);
        return;
    }
    worldNotice(client, m.kind === 'taxi' && m.i === 1 ? 'Passenger on board – ' + m.stops[1].label : m.stops[m.i].label);
    worldPushMission(client);
}
function worldNoticeOnce(client, key, msg) { const w = client.world; w._once = w._once || {}; if (Date.now() - (w._once[key] || 0) > 6000) { w._once[key] = Date.now(); worldNotice(client, msg); } }
// Farm hands: harvesting crops (shapes in fields) pays per crop; every 5 counts as a task.
function worldFarmHarvest(owner, e) {
    const w = owner.world, co = worldEmployer(w); if (!co || co.kind !== 'farm') return;
    const f = WL.fieldById.get(e.fieldId), city = f && worldCityAt(f.x, f.y), mul = city ? city.wageMul : 0.6;
    const val = { square: 1, triangle: 2, pentagon: 5, hexagon: 12 }[e.type] || 1;
    const pay = Math.max(1, Math.round(co.pay * val * mul * (1 + 0.15 * worldRank(w)) * worldPayMul(owner)));
    w.sessionCoins += pay; w.harvest = (w.harvest || 0) + 1;
    sendWorld(owner, 'world_notice', { message: `Harvest +${pay}`, sessionCoins: w.sessionCoins });
    if (w.harvest % 5 === 0) worldCompleteWork(owner, co, 0, 'Harvest quota', 1, 40);
}

// ---- shops, stalls, attractions ---------------------------------------------------------------------------------
function worldItemPrice(it, city) { return Math.max(1, Math.round(it.price * (city ? city.priceMul : 1))); }
const WORLD_PU_NAMES = { fov: '🔭 wider view', forceField: '🛡 shield', reload: '⚡ faster reload', damage: '💥 +50% damage', healthRegen: '❤ health regen', bulletSpeed: '🎯 faster shots', movementSpeed: '+50% speed' };
const W_FOOD_SHOPS = new Set(['cafe', 'bakery', 'noodle', 'grocery', 'general', 'sushi', 'pizza', 'burger', 'tacos', 'bubbletea', 'icecream', 'donut', 'deli', 'candy', 'food', 'farm']);
function worldLocalHour(tz) { return ((W_CLOCK_BASE + (Date.now() % WORLD_DAY_MS) / WORLD_DAY_MS * 24 + tz) % 24 + 24) % 24; }
// Opening hours follow the local culture: Central never sleeps, the Sunward Coast closes for siesta, farm towns shut early.
function worldShopClosed(city, where) {
    const cu = city && W_CULTURES[city.culture]; if (!cu || where === 'airport' || where === 'casino') return null;
    let open = cu.open, close = cu.close; if (city.style === 'rural') close = Math.min(close, 19);
    if (where === 'mall' && city.culture !== 'central') { open = Math.max(open, 9); close = Math.min(close, 23); }
    const h = worldLocalHour(city.tz), hh = v => String(v).padStart(2, '0') + ':00';
    if (!(open === 0 && close === 24) && (h < open || h >= close)) return `Closed · opens ${hh(open)} local time`;
    if (cu.siesta && where !== 'mall' && h >= cu.siesta[0] && h < cu.siesta[1]) return `Closed for siesta · back at ${hh(cu.siesta[1])}`;
    return null;
}
function worldCultureItems(kind, items, city) { const cu = city && W_CULTURES[city.culture]; return cu && W_FOOD_SHOPS.has(kind) ? items.concat(cu.spec) : items; }
function worldShopPrompt(client, kind, items, city, where) {          // greeting line + actions (or the closed sign)
    const cu = city && W_CULTURES[city.culture], closed = worldShopClosed(city, where);
    return { greet: cu ? `${cu.greet} · ${cu.name}` : '', actions: closed ? [{ a: 'closed', label: '🔒 ' + closed, on: false }] : worldShopActions(client, worldCultureItems(kind, items, city), city) };
}
function worldShopActions(client, items, city) {
    const w = client.world, money = Math.floor(w.sessionCoins || 0) + (w.bankCoins || 0);
    return items.map(id => {
        const it = WORLD_ITEMS[id], price = worldCPrice(client, worldItemPrice(it, city));
        if (it.souvenir) { const have = city && w.souv.has(city.id); return { a: 'buy:' + id, label: have ? `${city ? city.name : ''} souvenir (collected)` : `🎁 ${city ? city.name : ''} souvenir · ${price}`, on: !!city && !have && money >= price }; }
        return { a: 'buy:' + id, label: `${it.ic ? it.ic + ' ' : ''}${it.name} · ${price}`, on: money >= price };
    });
}
function worldBuyItem(client, id, city) {
    const w = client.world, p = client.player, it = WORLD_ITEMS[id]; if (!it || !p) return;
    if (it.souvenir && (!city || w.souv.has(city.id))) return;
    if (it.fuel && !w.car) { worldNotice(client, 'You have no car to put fuel in.'); return; }
    const price = worldCPrice(client, worldItemPrice(it, city));
    if (!worldPayToll(client, price)) { worldNotice(client, `That costs ${price} coins.`, { level: 'bad' }); return; }
    const max = p.getEffectiveMaxHp(), msg = [];
    if (it.heal) { p.hp = Math.min(max, p.hp + max * it.heal / 100); msg.push(`+${it.heal}% health`); }
    if (it.speed) { p.worldSpeedUntil = Math.max(Date.now(), p.worldSpeedUntil || 0) + it.speed * 1000; msg.push(`+25% speed for ${it.speed}s`); }
    if (it.fuel) { w.fuel = Math.min(100, (w.fuel ?? 100) + it.fuel); msg.push(`+${it.fuel} L in your car (${Math.round(w.fuel)}%)`); }
    if (it.xp) { p.addXP(it.xp); msg.push(`+${it.xp} score`); }
    if (it.pu) { const [t, secs] = it.pu; p.powerups[t] = Math.max(Date.now(), p.powerups[t] || 0) + secs * 1000; msg.push(`${WORLD_PU_NAMES[t] || t} for ${secs >= 120 ? Math.round(secs / 60) + ' min' : secs + 's'}`); }
    if (it.souvenir) {
        w.souv.add(city.id); msg.push(`souvenir ${w.souv.size}/${W_CITIES.length}`);
        if (w.souv.size === W_CITIES.length && !w.souvDone) { w.souvDone = true; Users.addCoins(client.dbId, 2500); worldPushProfile(client); worldNotice(client, '🏆 World traveller! You collected a souvenir from every city: +2,500 coins in the bank.', { level: 'good' }); }
    }
    worldNotice(client, `Bought ${it.souvenir ? city.name + ' souvenir' : it.name} (-${price})${msg.length ? ': ' + msg.join(', ') : ''}`, { level: 'good' });
    worldPushState(client); worldSave(client);
}
function worldVisit(client, b) {
    const w = client.world, p = client.player, city = W_CITIES.find(c => c.id === b.city), price = worldCPrice(client, worldItemPrice({ price: b.k === 'cathedral' ? 4 : 9 }, city));
    w.visited = w.visited || new Map();
    if (Date.now() - (w.visited.get(b.id) || 0) < 10 * 60000) { worldNotice(client, 'You visited here recently – come back later.'); return; }
    if (!worldPayToll(client, price)) { worldNotice(client, `Tickets cost ${price}.`, { level: 'bad' }); return; }
    w.visited.set(b.id, Date.now());
    const xp = 200 + 30 * (p.level || 1); p.addXP(xp);
    worldNotice(client, b.k === 'cathedral' ? `You admire the vaulted ceiling and stained glass: +${xp} score.` : `You tour the exhibition: +${xp} score.`, { level: 'good' });
}

// ---- hotels, inns, motels -----------------------------------------------------------------------------------------
const STAY_MS = 30 * 60 * 1000;
function worldStayPrice(b) { const city = W_CITIES.find(c => c.id === b.city); return Math.round((b.k === 'hotel' ? (b.stars >= 5 ? 150 : 110) : b.k === 'inn' ? 55 : 35) * (city ? city.priceMul : 1)); }
function worldStayValid(w) { return w.stay && w.stay.until > Date.now() && WL.buildingById.has(w.stay.bid); }
function worldBookStay(client, b) {
    const w = client.world, price = worldCPrice(client, worldStayPrice(b));
    if (!worldPayToll(client, price)) { worldNotice(client, `A room costs ${price} coins.`, { level: 'bad' }); return; }
    w.stay = { bid: b.id, until: Date.now() + STAY_MS };
    worldNotice(client, `Room booked at ${b.nm || 'the ' + b.k} for 30 minutes. Until it runs out you'll wake up here when you log in or respawn, even if you own a house.`, { level: 'good' });
    worldSave(client); worldPushState(client);
    const def = worldInteriorDef('stay:' + b.id); worldGoto(client, 'stay:' + b.id, def.spawn.x, def.spawn.y);
}

// ---- the phone ---------------------------------------------------------------------------------------------------
// Book flights and hotels from anywhere, see your trip, message other players. Everything the phone can do is also
// possible in person; the phone just saves the walk.
function worldWhere(client) { const w = client.world, p = client.player; return w.scene === 'ext' && p ? { x: p.x, y: p.y } : (w.ext || WL.spawn); }
function worldPhoneTrip(client) {
    client.world.phoneTrip = 1;
    const it = client.world.itin, ok = it && it.until > Date.now();
    sendWorld(client, 'phone', { act: 'trip', trip: ok ? { cls: it.cls, i: it.i, left: it.until - Date.now(), legs: it.legs.map(l => ({ fn: l.fn, al: l.al, alName: AIRLINES[l.al].name, ac: AIRCRAFT[l.ac].name, from: WL.airportByCity.get(l.from).code, to: WL.airportByCity.get(l.to).code, fromName: W_CITIES.find(c => c.id === l.from).name, toName: W_CITIES.find(c => c.id === l.to).name, dep: l.dep, arr: l.arr, gate: l.gate, agate: l.agate, tzFrom: W_CITIES.find(c => c.id === l.from).tz, tzTo: W_CITIES.find(c => c.id === l.to).tz })), now: Date.now(), board: AIR_BOARD } : null });
}
function worldPhone(client, d) {
    const w = client.world, p = client.player; if (!w || !p || !WL) return;
    const now = Date.now(); if (now - (w.phoneT || 0) < 150) return; w.phoneT = now;
    const at = worldWhere(client);
    switch (String(d.act || '')) {
        case 'flights': {
            let A = d.from && WL.airportByCity.get(String(d.from));
            if (!A) { let bd = Infinity; for (const a of WL.airports) { const dd = Math.hypot(wrapDx(a.door.x - at.x), a.door.y - at.y); if (dd < bd) { bd = dd; A = a; } } }
            sendWorld(client, 'phone', { act: 'flights', from: A.city, fromCode: A.code, fromName: A.name, list: airItinActions(client, A, true), airports: WL.airports.map(a => ({ city: a.city, code: a.code })) });
            break;
        }
        case 'buy': { const A = WL.airportByCity.get(String(d.from)); if (A && worldBuyItin(client, A, String(d.key), d.cls === 'J' ? 'J' : 'Y', true)) worldPhoneTrip(client); break; }
        case 'trip': worldPhoneTrip(client); break;
        case 'hotels': {
            const list = WL.buildings.filter(b => b.k === 'hotel' || b.k === 'inn' || b.k === 'motel').map(b => ({ b, d: Math.hypot(wrapDx(b.door.x - at.x), b.door.y - at.y) })).sort((a, b) => a.d - b.d).slice(0, 10);
            sendWorld(client, 'phone', { act: 'hotels', list: list.map(({ b, d }) => ({ bid: b.id, name: b.nm || (b.k === 'inn' ? 'Inn' : b.k === 'motel' ? 'Motel' : 'Hotel'), k: b.k, stars: b.stars || 0, price: worldCPrice(client, worldStayPrice(b)), km: Math.round(d / 100) / 10, x: Math.round(b.door.x), y: Math.round(b.door.y), city: (W_CITIES.find(c => c.id === b.city) || {}).name || 'Roadside' })), stay: worldStayValid(w) ? w.stay.bid : 0 });
            break;
        }
        case 'book': {
            const b = WL.buildingById.get(Number(d.bid)); if (!b || !['hotel', 'inn', 'motel'].includes(b.k)) return;
            const price = worldCPrice(client, worldStayPrice(b)); if (!worldPayToll(client, price)) { worldNotice(client, `A room there costs ${price} coins.`, { level: 'bad' }); return; }
            w.stay = { bid: b.id, until: Date.now() + STAY_MS }; worldSave(client); worldPushState(client);
            worldNotice(client, `🏨 Booked ${b.nm || 'a room'} for 30 minutes (-${price}). Until it runs out you'll wake up there. Tap "Navigate" to get directions.`, { level: 'good' });
            break;
        }
        case 'players': {
            const list = [...worldRoom.clients, ...Object.values(interiorRooms).flatMap(r => r.clients || [])].filter(c => c.world && c.player).map(c => { const q = worldWhere(c), city = worldCityAt(wrapX(q.x), q.y); return { name: c.player.name, city: city ? city.name : 'On the road', me: c === client ? 1 : 0 }; });
            sendWorld(client, 'phone', { act: 'players', list });
            break;
        }
        case 'dm': {
            const to = String(d.to || '').slice(0, 40), text = Profanity.clean(String(d.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200)); if (!to || !text) return;
            if (now - (w.dmT || 0) < 1500) { worldNotice(client, 'Slow down a little.'); return; } w.dmT = now;
            const all = [...worldRoom.clients, ...Object.values(interiorRooms).flatMap(r => r.clients || [])], tgt = all.filter(c => c.player && c.player.name === to && c !== client);
            if (!tgt.length) { sendWorld(client, 'phone', { act: 'msg', from: 'System', to: p.name, text: `${to} isn't online.`, t: now }); return; }
            for (const c of tgt) sendWorld(c, 'phone', { act: 'msg', from: p.name, to, text, t: now });
            sendWorld(client, 'phone', { act: 'msg', from: p.name, to, text, t: now, mine: 1 });
            break;
        }
    }
}

// ---- fuel -----------------------------------------------------------------------------------------------------
const FUEL_RATE = { compact: 0.00016, sedan: 0.0002, sport: 0.00028 };      // litres per world unit driven
function worldFuelPrice(pos) { const c = worldCityAt(pos.x, pos.y); return 1.2 * (c ? c.priceMul : 1); }
function worldRefuel(client) {
    const w = client.world, p = client.player, need = Math.max(0, 100 - (w.fuel ?? 100)); if (need < 0.5) return;
    const per = worldFuelPrice(p) * (1 - ((p.worldFx && p.worldFx.discount) || 0)), cash = Math.floor(w.sessionCoins || 0) + worldBankCoins(client);
    const litres = Math.min(need, Math.floor(cash / per)); if (litres < 1) { worldNotice(client, 'Not enough money for fuel.', { level: 'bad' }); return; }
    const cost = Math.max(1, Math.round(litres * per));
    if (!worldPayToll(client, cost)) return;
    w.fuel = Math.min(100, (w.fuel ?? 100) + litres);
    worldNotice(client, `Refuelled ${Math.round(litres)} L for ${cost} coins. Tank ${Math.round(w.fuel)}%.`, { level: 'good' });
    worldPushState(client); worldSave(client);
}

// ---- taxi hailing: an NPC cab drives to you along the roads, then drives you to your destination --------------------
const taxiRides = new Map();                               // client -> ride
let taxiSeq = 1;
function worldTaxiFare(ride) { return Math.max(5, Math.round((12 + ride.dist * 0.0025) * ride.mul)); }
// The cab keeps to the road: it stops at the kerb nearest the target (the last leg of a route is the walk to the door).
function worldTaxiPath(from, to) {
    const r = worldRoute(from, to); if (!r || r.pts.length < 2) return [[from.x, from.y], [to.x, to.y]];
    const pts = r.pts.map(q => [q[0], q[1]]); if (pts.length > 2) pts.pop();
    return pts;
}
function worldHailTaxi(client, tgt) {
    const w = client.world, p = client.player;
    if (!w || !p || w.scene !== 'ext' || p.vehicle || p.flight || p.taxiRide) { worldNotice(client, 'You can only hail a taxi on foot, outside.'); return; }
    if (!tgt) { worldNotice(client, 'Pick a destination for the taxi first.'); return; }
    taxiRides.delete(client);
    const js = worldChunkList(p.x, p.y, 2, 'junctions').filter(j => { const d = Math.hypot(j.x - p.x, j.y - p.y); return d > 600 && d < 2600; });
    const j = js.length ? js[Math.floor(Math.random() * js.length)] : { x: p.x + 500, y: p.y };
    const pts = worldTaxiPath({ x: j.x, y: j.y }, { x: p.x, y: p.y });
    const city = worldCityAt(p.x, p.y);
    const ride = { client, id: taxiSeq++, phase: 'coming', pts, i: 0, x: pts[0][0], y: pts[0][1], a: 0, v: 0, dest: tgt, dist: 0, mul: city ? city.priceMul : 1, t0: Date.now() };
    taxiRides.set(client, ride);
    worldNotice(client, `🚕 Taxi hailed to ${tgt.label}. It's on its way – wait nearby.`);
    worldPushTaxi(client);
}
// Moves a ride along its polyline; returns true at the end of the path.
function worldTaxiAdvance(r, step) {
    let left = step;
    while (left > 0 && r.i < r.pts.length - 1) {
        const a = r.pts[r.i], b = r.pts[r.i + 1], dx = b[0] - r.x, dy = b[1] - r.y, d = Math.hypot(dx, dy);
        if (d < 0.5) { r.i++; continue; }
        r.a = flTurn(r.a, Math.atan2(dy, dx), 0.35);
        const m = Math.min(left, d); r.x += dx / d * m; r.y += dy / d * m; left -= m; if (r.phase === 'riding') r.dist += m;
        if (m >= d) r.i++;
    }
    r.v = step / 3;
    return r.i >= r.pts.length - 1;
}
function worldTaxiStep() {                                  // 20 Hz
    for (const [client, r] of taxiRides) {
        const p = client.player, w = client.world;
        if (!p || !w || !worldClients.has(client)) { taxiRides.delete(client); continue; }
        if (r.phase === 'coming') {
            if (worldTaxiAdvance(r, 9 * 3 * (worldOnHighway(r.x, r.y) ? 2.5 : 1))) { r.phase = 'waiting'; r.waitUntil = Date.now() + 75000; worldNotice(client, '🚕 Your taxi is here – walk up to it and press F.'); worldPushTaxi(client); }
        } else if (r.phase === 'waiting') {
            if (Date.now() > r.waitUntil || w.scene !== 'ext' || Math.hypot(r.x - p.x, r.y - p.y) > 3000) { taxiRides.delete(client); worldNotice(client, 'The taxi gave up waiting and left.', { level: 'bad' }); worldPushTaxi(client); }
        }
        if (worldTickN % 10 === 0) worldPushTaxi(client);
    }
}
function worldBoardTaxi(client) {
    const r = taxiRides.get(client), p = client.player; if (!r || r.phase !== 'waiting' || !p) return;
    r.phase = 'riding'; r.pts = worldTaxiPath({ x: r.x, y: r.y }, r.dest); r.i = 0; r.dist = 0;
    p.taxiRide = r; p.ghost = true; p.x = r.x; p.y = r.y; p.vx = p.vy = 0;
    p.inputs = { up: false, down: false, left: false, right: false, shooting: false, angle: p.inputs?.angle || 0, repel: false };
    worldNotice(client, `🚕 "${r.dest.label}? Sure thing." The meter is running.`);
    worldPushTaxi(client);
}
function worldStepTaxiRide(e) {                             // 60 Hz while riding
    const r = e.taxiRide, done = worldTaxiAdvance(r, 9 * (worldOnHighway(r.x, r.y) ? 2.5 : 1));
    e.x = r.x; e.y = r.y; e.vx = e.vy = 0;
    if (done) worldEndTaxi(r.client, true);
}
function worldEndTaxi(client, arrived) {
    const r = taxiRides.get(client), p = client.player; if (!r) return;
    taxiRides.delete(client);
    if (p && p.taxiRide) {
        p.taxiRide = null; p.ghost = false;
        const side = { x: r.x - Math.sin(r.a) * 50, y: r.y + Math.cos(r.a) * 50 }; layoutPushOut(WL, side, p.radius + 2); p.x = side.x; p.y = side.y;
        client.world.ext = { x: p.x, y: p.y };
        const fare = worldCPrice(client, worldTaxiFare(r));
        if (worldPayToll(client, fare)) worldNotice(client, `🚕 ${arrived ? 'Arrived at ' + r.dest.label : 'Dropped off'}. Fare: ${fare} coins.`, { level: 'good' });
        else worldNotice(client, `🚕 You couldn't pay the ${fare}-coin fare. The driver sighs and lets it go this time.`, { level: 'warn' });
        worldSave(client);
    }
    worldPushTaxi(client);
}
function worldPushTaxi(client) {
    const r = taxiRides.get(client);
    sendWorld(client, 'world_taxi', { r: r ? { phase: r.phase, label: r.dest.label, fare: worldCPrice(client, worldTaxiFare(r)), x: Math.round(r.x), y: Math.round(r.y), eta: r.phase === 'coming' ? Math.round(worldTaxiRemaining(r) / (27 * 20)) : r.phase === 'riding' ? Math.round(worldTaxiRemaining(r) / (9 * 60)) : 0, wait: r.waitUntil ? Math.max(0, Math.round((r.waitUntil - Date.now()) / 1000)) : 0 } : null });
}
function worldTaxiRemaining(r) { let d = 0, q = [r.x, r.y]; for (let i = r.i + 1; i < r.pts.length; i++) { d += Math.hypot(r.pts[i][0] - q[0], r.pts[i][1] - q[1]); q = r.pts[i]; } return d; }

// ---- interiors: multi-level malls ------------------------------------------------------------------------------
// Every level of a mall has a theme: market hall at the entrance, a food court near the top, and in between fashion,
// tech & play, home & lifestyle or gifts. Six-level malls put a casino on the top floor.
const MALL_FLOORS = {
    market:  { name: 'Market Hall',       floor: 'market', shops: ['grocery', 'bakery', 'pharmacy', 'deli', 'icecream', 'donut', 'souvenir', 'hardware'] },
    fashion: { name: 'Fashion Avenue',    floor: 'marble', shops: ['fashion', 'jewelry', 'perfume', 'sports', 'fashion', 'jewelry', 'cafe'] },
    tech:    { name: 'Tech & Play',       floor: 'tech',   shops: ['electronics', 'games', 'toys', 'music', 'electronics', 'cinema', 'bubbletea'] },
    life:    { name: 'Home & Lifestyle',  floor: 'wood',   shops: ['books', 'pets', 'florist', 'music', 'cafe', 'perfume', 'toys'] },
    gifts:   { name: 'Gifts & Souvenirs', floor: 'marble', shops: ['souvenir', 'souvenir', 'candy', 'florist', 'books', 'jewelry', 'cafe'] },
    food:    { name: 'Food Court',        floor: 'food',   shops: ['noodle', 'sushi', 'pizza', 'burger', 'bubbletea', 'tacos', 'icecream', 'cafe'] },
    casino:  { name: 'Casino',            floor: 'casino', shops: [] }
};
const CASINO_NAMES = ['The Golden Ace', 'Lucky Neon', 'Velvet Jackpot', 'Diamond Dunes', 'Royal Flush Club', 'High Roller Lounge'];
function mallFloorTheme(b, lv) {
    const n = b.lv || 3;
    if (lv === 1) return 'market';
    if (n >= 6 && lv === n) return 'casino';
    if (lv === (n >= 6 ? n - 1 : n)) return 'food';
    const mids = ['fashion', 'tech', 'life', 'gifts'];
    return mids[(lv - 2 + (b.id || 0)) % mids.length];
}
function buildMallInterior(b, lv) {
    const X0 = 200, Y0 = 200, W = 1400, H = 1100, fl = { x: X0, y: Y0, w: W, h: H }, doorX = X0 + W / 2, levels = b.lv || 3, ft = mallFloorTheme(b, lv), FT = MALL_FLOORS[ft];
    const D = {
        kind: 'mall', ext: INT_EXT, floor: fl,
        theme: { accent: ft === 'casino' ? '#d4a017' : b.neon ? '#ff2bd6' : '#c9a227', name: (b.nm || 'Mall') + ' · Level ' + lv + ' · ' + (ft === 'casino' ? '🎰 ' + CASINO_NAMES[(b.id || 0) % CASINO_NAMES.length] : FT.name), neon: b.neon ? 1 : 0, ft, floor: FT.floor, alt: +(1 + 0.45 * (lv - 1)).toFixed(2), eh: (lv - 1) * 40 },
        walls: intWallsAround(fl, doorX, lv === 1 ? 160 : 0), furn: [], stations: [], rooms: [{ x: X0, y: Y0, w: W, h: H, c: 'mall' }],
        door: { x: doorX - 80, y: Y0 + H, w: lv === 1 ? 160 : 0, h: INT_WALL, px: doorX, py: Y0 + H - 36, r: lv === 1 ? 120 : 0 },
        spawn: { x: doorX, y: Y0 + H - 110 }, lv, levels, bid: b.id
    };
    if (ft === 'casino') { buildCasinoFloor(D, b); return D; }
    const f = D.furn, cx = X0 + W / 2, cy = Y0 + H / 2 - 40;
    f.push({ k: 'atrium', x: cx - 220, y: cy - 150, w: 440, h: 300, solid: 1 });
    const rng = wRng((b.id * 31 + lv * 7) >>> 0), pool = FT.shops.slice();
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    // shop units round the walls: 3 along the top, 2 on each side
    const units = [[X0 + 60, Y0 + 20], [X0 + W / 2 - 150, Y0 + 20], [X0 + W - 360, Y0 + 20], [X0 + 20, Y0 + 300], [X0 + W - 320, Y0 + 300], [X0 + 20, Y0 + 640], [X0 + W - 320, Y0 + 640]];
    units.forEach(([x, y], i) => {
        const kind = pool[i % pool.length], top = y === Y0 + 20, w = 300, h = top ? 130 : 200, sk = SHOP_KINDS[kind];
        f.push({ k: 'kiosk', x, y, w, h, solid: 1, shop: kind, label: sk.name, ic: sk.ic, col: Math.floor(rng() * 6) });
        D.stations.push({ id: 'shop' + i, shop: kind, x: top ? x + w / 2 : (x < cx ? x + w + 40 : x - 40), y: top ? y + h + 40 : y + h / 2, r: 95 });
    });
    if (lv < levels) { f.push({ k: 'escalator', x: cx - 330, y: cy - 60, w: 90, h: 200, dir: 1 }); D.stations.push({ id: 'up', x: cx - 285, y: cy + 160, r: 90 }); }
    if (lv > 1) { f.push({ k: 'escalator', x: cx + 240, y: cy - 60, w: 90, h: 200, dir: -1 }); D.stations.push({ id: 'down', x: cx + 285, y: cy + 160, r: 90 }); }
    for (const x of [cx - 130, cx + 10]) f.push({ k: 'sofa', x, y: cy + 152, w: 120, h: 40, solid: 1 });   // against the atrium railing, out of the walkways
    for (const [x, y] of [[cx - 250, cy - 200], [cx + 250, cy - 200], [cx - 250, cy + 200], [cx + 250, cy + 200]]) f.push({ k: 'plant', x, y, r: 20, solid: 1 });
    return D;
}
// The casino: slot banks on the north wall and by the lifts, blackjack to the west, roulette to the east,
// a round cocktail bar where the atrium would be and a lounge stage. Regulars sit at a few machines and tables.
function buildCasinoFloor(D, b) {
    const fl = D.floor, X0 = fl.x, Y0 = fl.y, W = fl.w, H = fl.h, cx = X0 + W / 2, cy = Y0 + H / 2 - 40, f = D.furn;
    D.casino = 1; D.spawn = { x: X0 + 210, y: Y0 + 950 };
    f.push({ k: 'escalator', x: cx + 240, y: cy - 60, w: 90, h: 200, dir: -1 }); D.stations.push({ id: 'down', x: cx + 285, y: cy + 160, r: 90 });
    intUse(D, intAdd(D, { k: 'elevator', x: X0 + 20, y: Y0 + 880, w: 140, h: 140, solid: 1 }), 'elevator', X0 + 210, Y0 + 950, 80);
    intUse(D, intAdd(D, { k: 'atmi', x: X0 + W - 410, y: Y0 + H - 64, w: 50, h: 50, solid: 1 }), 'atm', X0 + W - 385, Y0 + H - 115, 50);
    const SN = ['Lucky 7s', 'Diamond Rush', 'Neon Nights', 'Fruit Fiesta', 'Golden Bell', 'Star Burst'];
    for (let i = 0; i < 12; i++) {
        const x = X0 + 40 + i * 108, m = intAdd(D, { k: 'slot', x, y: Y0 + 12, w: 64, h: 66, solid: 1, col: i % 6, nm: SN[i % 6] });
        if (i === 2 || i === 5 || i === 9) f.push({ k: 'patron', x: x + 32, y: Y0 + 112, r: 15, solid: 1, col: i, sit: 'slot' });
        else intUse(D, m, 'slots', x + 32, Y0 + 128, 50);
    }
    for (let i = 0; i < 3; i++) { const x = X0 + 250 + i * 80, m = intAdd(D, { k: 'slot', x, y: Y0 + H - 78, w: 64, h: 66, solid: 1, col: (i + 3) % 6, nm: SN[(i + 3) % 6], flip: 1 }); intUse(D, m, 'slots', x + 32, Y0 + H - 128, 46); }
    [Y0 + 220, Y0 + 560].forEach((y, i) => {
        const t = intAdd(D, { k: 'bjtable', x: X0 + 40, y, w: 250, h: 160, solid: 1, n: i + 1 });
        intUse(D, t, 'blackjack', X0 + 340, y + 80, 80);
        f.push({ k: 'patron', x: X0 + 312, y: y + 18, r: 14, solid: 1, col: 7 + i, sit: 'bj' });
    });
    [Y0 + 200, Y0 + 680].forEach((y, i) => {
        const t = intAdd(D, { k: 'roulette', x: X0 + W - 330, y, w: 300, h: 170, solid: 1, n: i + 1 });
        intUse(D, t, 'roulette', X0 + W - 380, y + 85, 80);
        f.push({ k: 'patron', x: X0 + W - 180, y: y + 192, r: 14, solid: 1, col: 9 + i, sit: 'roulette' });
    });
    intAdd(D, { k: 'casinobar', x: cx, y: cy - 20, r: 120, solid: 1 });
    D.stations.push({ id: 'bar', shop: 'bar', x: cx, y: cy + 165, r: 80 });
    for (const a of [-2.4, -0.75]) f.push({ k: 'patron', x: cx + Math.cos(a) * 150, y: cy - 20 + Math.sin(a) * 150, r: 14, solid: 1, col: Math.round(a * 10) & 15, sit: 'bar' });
    intAdd(D, { k: 'stage', x: cx - 180, y: Y0 + H - 130, w: 360, h: 118, solid: 1 });
    for (const [x, y] of [[X0 + 40, Y0 + 830], [X0 + W - 40, Y0 + 830]]) f.push({ k: 'plant', x, y, r: 20, solid: 1 });
    D.theme.chand = [[cx - 330, Y0 + 420], [cx + 330, Y0 + 420], [cx - 330, Y0 + 840], [cx + 330, Y0 + 840], [cx, Y0 + 160]];
}

// ---- tank garage: buy (with score, once unlocked by level) and equip tanks; each tank gives its own benefit -----------
function worldGarageState(client) {
    const w = client.world, p = client.player; if (!w) return null;
    return { owned: [...(w.owned || ['Basic'])], tank: p ? p.tankType : w.prog.tankType };
}
function worldSetTank(client, name) {
    const p = client.player; if (!p || !TANK_SPECS[name]) return;
    const f = p.hp / Math.max(1, p.getEffectiveMaxHp());
    if (p.room) p.room.drones = p.room.drones.filter(d => d.owner !== p);    // drones belong to the old hull
    p.activeDrones = 0; p.tankType = name; p.barrelTimers = []; p.worldFx = worldFxFor(name);
    p.hp = Math.max(1, p.getEffectiveMaxHp() * f);
    client.world.prog.tankType = name;
}
function worldEquipTank(client, name) {
    const w = client.world, p = client.player, t = WORLD_TANKS[name]; if (!w || !p || !t) return;
    if (!w.owned.has(name)) { worldNotice(client, `You don't own the ${name} yet – buy it in the garage.`, { level: 'bad' }); return; }
    if (p.tankType === name) return;
    worldSetTank(client, name);
    worldNotice(client, `${t.ic} ${name} equipped – ${t.perk}: ${t.desc}.`, { level: 'good' });
    worldPushState(client); worldSave(client);
}
function worldBuyTank(client, name) {
    const w = client.world, p = client.player, t = WORLD_TANKS[name]; if (!w || !p || !t || w.dead) return;
    if (w.owned.has(name)) return worldEquipTank(client, name);
    if (p.level < t.lvl) { worldNotice(client, `🔒 The ${name} unlocks at level ${t.lvl} (you are level ${p.level}).`, { level: 'bad' }); return; }
    if (t.from.length && !t.from.some(f => w.owned.has(f))) { worldNotice(client, `🔒 The ${name} upgrades from the ${t.from.join(' or ')} – buy ${t.from.length > 1 ? 'one of those' : 'that'} first.`, { level: 'bad' }); return; }
    if (p.score < t.price) { worldNotice(client, `The ${name} costs ${fmtMoney(t.price)} score – you have ${fmtMoney(p.score)}. Work a few more shifts!`, { level: 'bad' }); return; }
    p.score -= t.price; p.xp = p.level >= MAX_LEVEL ? 0 : Math.max(0, p.score - LEVEL_REQUIREMENTS[p.level]);
    w.owned.add(name);
    worldSetTank(client, name);
    worldNotice(client, `🛡 Bought the ${name} for ${fmtMoney(t.price)} score! ${t.ic} ${t.perk}: ${t.desc}.`, { level: 'good' });
    worldPushState(client); worldSave(client);
}
// Where a scene "is" in the world: the street outside the building you are in (used for the map, saving and nav).
function worldSceneAnchor(scene, def) {
    if (!WL || !def) return null;
    if (scene.startsWith('term:')) { const ap = WL.airportByCity.get(scene.split(':')[1]); if (!ap) return null; const n = Number(scene.split(':')[2]) || 1, T = ap.mega && ap.terms ? ap.terms.find(q => q.n === n) : null; const d = (T && T.door) || ap.door; return d ? { x: d.x, y: d.y + 60 } : null; }
    const b = def.hid ? WL.houseById.get(def.hid) : def.bid ? WL.buildingById.get(def.bid) : null;
    return b && b.door ? worldOutsideDoor(b, 60) : null;
}

// ---- join / leave / message router ---------------------------------------------------------
// The saved state is fetched from the database worker first (after queueing a save of the current state, so a rejoin
// reads it back); everything after the await is synchronous, so the client is never half-joined.
async function worldJoin(client) {
    if (!client.dbId) { sendWorld(client, 'world_error', { message: 'Log in to play World Mode.' }); return; }
    if (GameConfig.maintenance && !isAdminClient(client) && !client.world) { sendWorld(client, 'world_error', { message: 'World Mode is in maintenance – please try again in a little while.' }); return; }
    if (client.worldJoining) return;
    client.worldJoining = true;
    let saved;
    try {
        await ensureWorld();
        await Users.load(client.dbId);
        if (client.world) worldSave(client);
        saved = await DB.get('SELECT * FROM world_players WHERE user_id=?', client.dbId);
    } catch (err) { console.error('[World] join failed', err); sendWorld(client, 'world_error', { message: 'World Mode is unavailable right now – try again in a moment.' }); return; }
    finally { client.worldJoining = false; }
    if (client.closed || !client.dbId) return;
    if (client.world) { worldDetach(client); worldClients.delete(client); }
    else {
        if (client.room) client.room.clients = client.room.clients.filter(c => c !== client);
        if (client.player) { const old = client.player; if (client.room) { client.room.entities = client.room.entities.filter(e => e !== old); client.room.drones = client.room.drones.filter(d => d.owner !== old); } old.markedForDeletion = true; client.player = null; }
    }
    let stats = [0, 0, 0, 0, 0, 0, 0, 0], owned = ['Basic'], tut = false;
    try {
        const u = JSON.parse(saved?.upgrades || '{}'); if (Array.isArray(u.stats) && u.stats.length === 8) stats = u.stats;
        if (Array.isArray(u.tanks)) owned = owned.concat(u.tanks.filter(t => WORLD_TANKS[t])); tut = !!u.tut;
    } catch { }
    const savedTank = saved?.tank_type && WORLD_TANKS[saved.tank_type] ? saved.tank_type : 'Basic';
    if (!owned.includes(savedTank)) owned.push(savedTank);           // tanks upgraded to before the garage existed are kept
    const car = saved?.owned_car && WORLD_CARS.find(c => c.id === saved.owned_car) ? saved.owned_car : null;
    client.world = {
        prog: { score: saved?.score || 0, level: saved?.level || 1, statPoints: saved?.stat_points || 0, stats, tankType: savedTank },
        owned: new Set(owned), tut,
        sessionCoins: saved?.session_coins || 0, car, playMs: saved?.play_ms || 0, jobLast: saved?.job_last || 0, jobCd: saved?.job_cd || 0,
        job: saved?.job && W_COMPANIES.find(c => c.id === saved.job) ? { co: saved.job } : null,
        ext: saved ? { x: W_CX + saved.x, y: W_CY + saved.y } : { x: WL.spawn.x, y: WL.spawn.y },
        scene: 'ext', sentChunks: new Set(), lastTick: Date.now(), lastSave: Date.now(), bankCoins: 0, task: null, dead: false,
        fuel: saved?.car_fuel ?? 100, jobTasks: saved?.job_tasks || 0, stay: saved?.stay_bid ? { bid: saved.stay_bid, until: saved.stay_until || 0 } : null,
        souv: new Set((() => { try { return JSON.parse(saved?.souv || '[]'); } catch { return []; } })().filter(id => W_CITIES.some(c => c.id === id)))
    };
    client.world.souvDone = client.world.souv.size === W_CITIES.length;
    // a player who left mid-shift while far over their deadline gets the usual grace, never an instant firing
    if (client.world.job) client.world.jobLast = Math.max(client.world.jobLast, client.world.playMs - (worldFireMs(worldEmployer(client.world)) - 2 * 60 * 1000));
    worldClients.add(client);
    worldSendStatic(client);
    const home = worldHomeSpawn(client.dbId), w0 = client.world;
    if (worldStayValid(w0)) { const def = worldInteriorDef('stay:' + w0.stay.bid); worldGoto(client, 'stay:' + w0.stay.bid, def.spawn.x, def.spawn.y); }   // a booked room beats home
    else if (home) worldGoto(client, home.scene, home.def.spawn.x, home.def.spawn.y);
    else if (saved) worldGoto(client, 'ext', client.world.ext.x, client.world.ext.y);
    else worldGoto(client, 'ext', WL.spawn.x + (Math.random() - 0.5) * 60, WL.spawn.y);
    worldRoom.worldKind = 'exterior';
    DB.w('UPDATE world_houses SET last_seen=? WHERE owner_id=?', Date.now(), client.dbId);
    if (!client.world.tut) sendWorld(client, 'world_tutorial', { first: 1 });   // first time in the world: the walkthrough
}
function worldOnDisconnect(client) {
    const w = client.world; if (!w) return;
    if (client.player?.vehicle) worldExitCar(client, true);
    if (client.player?.taxiRide) worldEndTaxi(client, false); else taxiRides.delete(client);
    worldSave(client); worldClients.delete(client);
    worldDetach(client); client.world = null;
}
function worldHandle(client, d) {
    const w = client.world; if (!w || !client.dbId) return;
    if (d.type === 'world_interact') worldInteract(client, { id: String(d.id), a: String(d.a), cls: d.cls === 'J' ? 'J' : 'Y' });
    else if (d.type === 'world_leave') { worldOnDisconnect(client); }
    else if (d.type === 'world_nav') worldNav(client, String(d.t), d);
    else if (d.type === 'world_inflight') worldInflightOrder(client, String(d.item || ''));
    else if (d.type === 'world_pilot') worldPilotMsg(client, d);
    else if (d.type === 'world_casino') worldCasino(client, d);
    else if (d.type === 'world_phone') worldPhone(client, d);
    else if (d.type === 'world_gig') { if (d.act === 'cancel') { if (w.mission) { w.mission = null; worldNotice(client, 'Job cancelled.'); worldPushMission(client); } } else worldStartGig(client); }
    else if (d.type === 'world_taxi') { if (d.act === 'cancel') { if (client.player?.taxiRide) worldEndTaxi(client, false); else { taxiRides.delete(client); worldPushTaxi(client); } } else worldHailTaxi(client, worldResolveTarget(client, String(d.t || 'pin'), d)); }
    else if (d.type === 'world_map' && WL) sendWorld(client, 'world_map', { p: worldMapPlaces() });
    else if (d.type === 'world_tank') { const t = String(d.tank || ''); if (d.act === 'buy') worldBuyTank(client, t); else if (d.act === 'equip') worldEquipTank(client, t); }
    else if (d.type === 'world_tutorial') { if (!w.tut) { w.tut = true; worldSave(client); } }
}
// Road graph for the satnav: nodes are junctions, edges join neighbouring junctions on the same road line.
function worldNavGraph() {
    if (WL.navG) return WL.navG;
    const nodes = [], byV = new Map(), byH = new Map(), segs = [];
    for (const j of WL.junctions.concat(WL.xjunctions || [])) {
        const n = { x: j.x, y: j.y, kx: Math.round((j.x - W_CX) / W_S), ky: Math.round((j.y - W_CY) / W_S), adj: [] };
        nodes.push(n);
        if (!byV.has(n.kx)) byV.set(n.kx, []); byV.get(n.kx).push(n);
        if (!byH.has(n.ky)) byH.set(n.ky, []); byH.get(n.ky).push(n);
    }
    const link = (arr, ax) => {
        arr.sort((a, b) => a[ax] - b[ax]);
        const hwa = ax === 'y' ? 'v' : 'h';
        for (let i = 0; i + 1 < arr.length; i++) {
            const a = arr[i], b = arr[i + 1], d = Math.hypot(a.x - b.x, a.y - b.y), line = ax === 'y' ? a.x : a.y;
            if (d > 3700 && !(WL.highways || []).some(h => h.a === hwa && Math.abs(h.p - line) < 1 && h.s0 - 1 <= a[ax] && b[ax] <= h.s1 + 1)) continue;   // no road there
            a.adj.push([b, d]); b.adj.push([a, d]); segs.push({ a, b }); }
    };
    for (const arr of byV.values()) link(arr, 'y');
    for (const arr of byH.values()) link(arr, 'x');
    return (WL.navG = { nodes, segs });
}
function navSnap(g, x, y) {
    let best = null, bd = Infinity;
    for (const sg of g.segs) {
        const dx = sg.b.x - sg.a.x, dy = sg.b.y - sg.a.y, t = Math.max(0, Math.min(1, ((x - sg.a.x) * dx + (y - sg.a.y) * dy) / (dx * dx + dy * dy)));
        const px = sg.a.x + dx * t, py = sg.a.y + dy * t, d = Math.hypot(x - px, y - py);
        if (d < bd) { bd = d; best = { sg, x: px, y: py }; }
    }
    return best;
}
// Returns { pts: [[x,y]...], turns: ['', 'left', ..., 'arrive'], len } following the roads from `from` to `to`.
function worldRoute(from, to) {
    const g = worldNavGraph(), A = navSnap(g, from.x, from.y), B = navSnap(g, to.x, to.y); if (!A || !B) return null;
    let mid = [];
    if (A.sg !== B.sg) {
        const dist = new Map(), prev = new Map(), done = new Set(), heap = [];
        const hpush = it => { heap.push(it); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
        const hpop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
        for (const n of [A.sg.a, A.sg.b]) { const d = Math.hypot(n.x - A.x, n.y - A.y); dist.set(n, d); hpush([d, n]); }
        const ends = [B.sg.a, B.sg.b].map(n => [n, Math.hypot(n.x - B.x, n.y - B.y)]);
        while (heap.length) {
            const [d, n] = hpop(); if (done.has(n)) continue; done.add(n);
            if (ends.every(e => done.has(e[0]))) break;
            for (const [m, w] of n.adj) { const nd = d + w; if (nd < (dist.get(m) ?? Infinity)) { dist.set(m, nd); prev.set(m, n); hpush([nd, m]); } }
        }
        let endN = null, bt = Infinity;
        for (const [n, e] of ends) { const t = (dist.get(n) ?? Infinity) + e; if (t < bt) { bt = t; endN = n; } }
        if (!endN) return null;
        for (let n = endN; n; n = prev.get(n)) mid.push(n);
        mid.reverse();
    }
    let poly = [[from.x, from.y], [A.x, A.y], ...mid.map(n => [n.x, n.y]), [B.x, B.y], [to.x, to.y]];
    poly = poly.filter((p, i) => !i || Math.hypot(p[0] - poly[i - 1][0], p[1] - poly[i - 1][1]) > 1);
    if (poly.length < 2) return null;
    const n = poly.length, turns = new Array(n).fill('');
    for (let i = 2; i < n - 2; i++) {                      // skip the join/leave points at either end
        const ax = poly[i][0] - poly[i - 1][0], ay = poly[i][1] - poly[i - 1][1], bx = poly[i + 1][0] - poly[i][0], by = poly[i + 1][1] - poly[i][1];
        const l = Math.hypot(ax, ay) * Math.hypot(bx, by) || 1, cr = (ax * by - ay * bx) / l, dt = (ax * bx + ay * by) / l;
        if (dt < -0.8) turns[i] = 'uturn'; else if (Math.abs(cr) >= 0.35 || dt < 0) turns[i] = cr > 0 ? 'right' : 'left';
    }
    turns[n - 1] = 'arrive';
    const pts = [], tn = []; let len = 0;
    for (let i = 0; i < n; i++) {
        if (i > 0) len += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
        if (i <= 1 || i >= n - 2 || turns[i]) { pts.push([Math.round(poly[i][0]), Math.round(poly[i][1])]); tn.push(turns[i]); }
    }
    return { pts, turns: tn, len: Math.round(len) };
}
// Satnav: nearest workplace of your employer (any company if unemployed), your first house, or your parked car.
function worldMapPlaces() {
    if (WL.mapJ) return WL.mapJ;
    const P = [], names = { bank: 'Central Bank', dealer: 'Car Dealership', hall: 'City Hall', mall: 'Shopping Mall', school: 'School' };
    for (const b of WL.buildings) {
        if (b.work) P.push(['w', b.door.x, b.door.y, b.sign, b.col]);
        else if (names[b.k]) P.push([b.k, b.door.x, b.door.y, names[b.k]]);
    }
    for (const p of WL.atms || []) P.push(['a', p.x + 13, p.y + 7, 'ATM']);
    for (const a of WL.airports) P.push(['airport', a.door.x, a.door.y, a.name]);
    for (const [id, co] of WL.branch || []) { const b = WL.buildingById.get(id), c = W_COMPANIES.find(q => q.id === co); if (b && c) P.push(['w', b.door.x, b.door.y, c.name + ' (branch)', c.color]); }
    for (const b of WL.buildings) {
        if (b.k === 'hotel' || b.k === 'inn' || b.k === 'motel') P.push(['hotel', b.door.x, b.door.y, b.nm || 'Hotel']);
        else if (b.fuel) P.push(['fuel', b.door.x, b.door.y, 'Fuel station']);
        else if (b.k === 'megamall') P.push(['megamall', b.door.x, b.door.y, b.nm || 'Mall']);
        else if (b.k === 'cathedral' || b.k === 'gallery') P.push(['attr', b.door.x, b.door.y, b.nm || b.sign || 'Gallery']);
    }
    return (WL.mapJ = P);
}
function worldResolveTarget(client, t, d = {}) {
    const w = client.world; if (!w || !client.player || !WL) return null;
    const p = worldWhere(client);                  // inside a building: measured from its entrance, not from the interior's own coordinates
    let tgt = null;
    const nearestB = (f, label) => { let bd = Infinity; for (const b of WL.buildings) { if (!f(b)) continue; const dd = Math.hypot(wrapDx(b.door.x - p.x), b.door.y - p.y); if (dd < bd) { bd = dd; tgt = { x: b.door.x, y: b.door.y, label: label(b) }; } } };
    if (t === 'mission') { const m = w.mission; if (m) tgt = { x: Math.round(m.stops[m.i].x), y: Math.round(m.stops[m.i].y), label: m.stops[m.i].label }; return tgt; }
    if (t === 'fuel') { nearestB(b => b.fuel, () => 'Fuel station'); return tgt; }
    if (t === 'hotel') { if (worldStayValid(w)) { const b = WL.buildingById.get(w.stay.bid); return { x: b.door.x, y: b.door.y, label: b.nm || 'Your hotel' }; } nearestB(b => b.k === 'hotel' || b.k === 'inn' || b.k === 'motel', b => b.nm || 'Hotel'); return tgt; }
    if (t === 'shop') { nearestB(b => b.shop === 'grocery' || b.shop === 'general', b => b.sn || 'Shop'); return tgt; }
    if (t === 'mall') { nearestB(b => b.k === 'megamall', b => b.nm || 'Mall'); return tgt; }
    if (t === 'work') {
        const co = w.job?.co; let bd = Infinity;
        for (const b of WL.works.concat([...(WL.branch || [])].map(([id]) => WL.buildingById.get(id)))) { if (co && worldWorkOf(b) !== co) continue; const d = Math.hypot(b.door.x - p.x, b.door.y - p.y); if (d < bd) { bd = d; tgt = { x: b.door.x, y: b.door.y, label: b.sign || 'Workplace' }; } }
    } else if (t === 'atm' || t === 'bank' || t === 'dealer') {
        const list = t === 'atm' ? worldMapPlaces().filter(q => q[0] === 'a') : worldMapPlaces().filter(q => q[0] === t); let bd = Infinity;
        for (const q of list) { const dd = Math.hypot(q[1] - p.x, q[2] - p.y); if (dd < bd) { bd = dd; tgt = { x: q[1], y: q[2], label: q[3] }; } }
    } else if (t === 'pin') {
        const x = +d.x, y = +d.y; if (isFinite(x) && isFinite(y)) tgt = { x: Math.round(clamp(wrapX(x), W_LAND.x0, W_LAND.x1)), y: Math.round(clamp(y, W_LAND.y0, W_LAND.y1)), label: String(d.label || 'Destination').slice(0, 40) };
    } else if (t === 'airport') {
        let bd = Infinity;
        for (const a of WL.airports) { const dd = Math.hypot(wrapDx(a.door.x - p.x), a.door.y - p.y); if (dd < bd) { bd = dd; tgt = { x: a.door.x, y: a.door.y, label: a.name }; } }
    } else if (t === 'home') {
        const hid = worldFirstHouse(client.dbId), b = hid && WL.houseById.get(hid); if (b) tgt = { x: b.door.x, y: b.door.y, label: 'Home' };
    } else if (t === 'car') {
        const pc = parkedCars.get(client.dbId); if (pc && !pc.driven) tgt = { x: Math.round(pc.x), y: Math.round(pc.y), label: 'Your car' };
    }
    return tgt;
}
function worldNav(client, t, d = {}) {
    const w = client.world, p = client.player; if (!w || !p || !WL) return;
    const tgt = worldResolveTarget(client, t, d), from = worldWhere(client);   // from indoors the route starts at the building's door
    sendWorld(client, 'world_nav', { t, tgt, route: tgt ? worldRoute({ x: from.x, y: from.y }, tgt) : null });
}
function worldOnPlayerDeath(owner, e, reason, delay) {
    const w = owner.world; if (!w || w.dead) return;
    const keep = (e.worldFx && e.worldFx.insure) || 0;                 // garage: Insured keeps part of the cash and score
    w.dead = true; w.task = null; w.sessionCoins = Math.floor((w.sessionCoins || 0) * keep); w.buff = null;
    if (e.vehicle) { e.vehicle = null; e.ghost = false; const pc = parkedCars.get(owner.dbId); if (pc) pc.driven = false; }
    // Progress resets on death (permanent stat upgrades are kept, as before); unbanked cash is lost.
    // Tanks bought in the garage are owned for good, so the equipped one stays equipped.
    w.prog = { score: Math.floor((e.score || 0) * keep), level: 1, statPoints: 0, stats: [...e.stats], tankType: w.owned && w.owned.has(e.tankType) ? e.tankType : 'Basic' };
    if (keep) reason = (reason || 'Your tank was destroyed.') + ` 🧾 Insurance kept ${Math.round(keep * 100)}% of your cash and score.`;
    w.respawnAt = Date.now() + (delay || 60);
    sendWorld(owner, 'world_death', { reason: reason || 'Your tank was destroyed. Unbanked cash lost.' });
}

// ---- farms: shapes only exist inside designated fields ------------------------------------------
const FARM_SHAPE_WEIGHTS = { farm: [['square', 62], ['triangle', 28], ['pentagon', 9], ['hexagon', 1]], ranch: [['square', 40], ['triangle', 35], ['pentagon', 22], ['hexagon', 3]] };
function worldPickShape(kind) { const t = FARM_SHAPE_WEIGHTS[kind] || FARM_SHAPE_WEIGHTS.farm; let r = Math.random() * 100; for (const [n, wgt] of t) { if ((r -= wgt) < 0) return n; } return 'square'; }
const fieldLastActive = new Map();
function worldFarmTick() {
    if (!WL) return;
    const now = Date.now(), active = new Set();
    for (const c of worldClients) {
        const p = c.player; if (!p || p.flight || c.world?.scene !== 'ext') continue;
        const cx = clamp(Math.floor(p.x / W_CHUNK), 0, W_NCH - 1), cy = clamp(Math.floor(p.y / W_CHUNK), 0, W_NCH - 1);
        for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
            const ch = WL.chunks.get((cx + dx) + (cy + dy) * W_NCH); if (!ch) continue;
            for (const f of ch.fields) if ((f.kind === 'farm' || f.kind === 'ranch') && rectDist(p.x, p.y, f) < 2400) { active.add(f.id); fieldLastActive.set(f.id, now); }
        }
    }
    const counts = new Map(); let total = 0;
    for (const e of worldRoom.entities) if (e.fieldId) { counts.set(e.fieldId, (counts.get(e.fieldId) || 0) + 1); total++; }
    // spawn into active fields (a few per second so shapes appear gradually, never in a burst)
    for (const id of active) {
        const f = WL.fieldById.get(id), have = counts.get(id) || 0;
        for (let i = have, n = 0; i < f.target && n < 4 && total < 1600; i++, n++, total++) {
            const sx = f.x + 30 + Math.random() * Math.max(1, f.w - 60), sy = f.y + 30 + Math.random() * Math.max(1, f.h - 60);
            const shape = new Entity(worldRoom, sx, sy, worldPickShape(f.kind));
            if (Math.random() < POWERUP_SPAWN_CHANCE) { shape.type = 'powerup'; shape.powerupType = POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)]; shape.hp = 550; shape.maxHp = 550; shape.radius = 30; shape.xpVal = 4000; }
            shape.fieldId = id; shape.noReward = true; shape.xpAwarded = true; worldRoom.entities.push(shape);
        }
    }
    // keep shapes inside their field (knock-back can push them out) and cull fields nobody is near
    for (const e of worldRoom.entities) {
        if (!e.fieldId) continue;
        const f = WL.fieldById.get(e.fieldId);
        if (!active.has(e.fieldId) && now - (fieldLastActive.get(e.fieldId) || 0) > 25000) { e.culled = true; e.markedForDeletion = true; e.hp = 0; e.xpAwarded = true; e.noReward = true; continue; }
        const nx = clamp(e.x, f.x + 14, f.x + f.w - 14), ny = clamp(e.y, f.y + 14, f.y + f.h - 14);
        if (nx !== e.x || ny !== e.y) { e.x = nx; e.y = ny; e.vx = 0; e.vy = 0; }
    }
}

// ---- NPC traffic and pedestrians --------------------------------------------------------------------
function worldChunkList(x, y, R, name) {
    const NX = Math.round(W_CIRC / W_CHUNK), cx = Math.floor(wrapX(x) / W_CHUNK) % NX, cy = clamp(Math.floor(y / W_CHUNK), 0, W_NCH - 1), out = [];
    for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) { const ch = WL.chunks.get(((cx + dx) % NX + NX) % NX + (cy + dy) * W_NCH); if (ch) for (const o of ch[name]) out.push(o); }
    return out;
}
function worldAssignRoad(car, road, dir, fromS) {
    car.road = road; car.dir = dir;
    const hv = road.hw, lane = road.ln === 4 ? (Math.random() < 0.5 ? 0.3 : 0.72) : 0.5; car.off = hv * lane;
    const rx = road.a === 'v' ? road.p : fromS, cu = W_CULTURES[W_CULTURE_COL((rx - (W_CX - W_GAP)) / W_GAP)];
    if (cu && cu.lht) car.off = -car.off;                                       // the Kaimana Isles drive on the left
    const nodes = roadNodes.get(road); let next = null;
    if (!nodes) return false;
    if (dir > 0) { for (let i = 0; i < nodes.length; i++) if (nodes[i] > fromS + 8) { next = nodes[i]; break; } }
    else for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i] < fromS - 8) { next = nodes[i]; break; }
    car.nextS = next;
    if (next == null) return false;
    // plan the manoeuvre at the next junction now, so the car can slow for a turn
    const jx = road.a === 'v' ? road.gk : Math.round((next - W_CX) / W_S), jy = road.a === 'v' ? Math.round((next - W_CY) / W_S) : road.gk;
    const j = junctionMap.get(jx + ',' + jy); const opts = [];
    if (j) {
        const hx = road.a === 'v' ? 0 : dir, hy = road.a === 'v' ? dir : 0;
        const arms = [{ dx: 0, dy: -1, ok: j.n > 0 }, { dx: 0, dy: 1, ok: j.s > 0 }, { dx: -1, dy: 0, ok: j.w > 0 }, { dx: 1, dy: 0, ok: j.e > 0 }];
        for (const a of arms) { if (!a.ok || (a.dx === -hx && a.dy === -hy && (a.dx || a.dy))) continue; opts.push({ dx: a.dx, dy: a.dy, wgt: (a.dx === hx && a.dy === hy) ? 6 : 2 }); }
        if (!opts.length) opts.push({ dx: -hx, dy: -hy, wgt: 1 });
        let r = Math.random() * opts.reduce((s, o) => s + o.wgt, 0), pick = opts[0];
        for (const o of opts) { if ((r -= o.wgt) < 0) { pick = o; break; } }
        car.plan = pick; car.jx = jx; car.jy = jy; car.turning = !(pick.dx === hx && pick.dy === hy);
    } else car.plan = null;
    return true;
}
function worldSpawnTraffic(client) {
    const p = client.player; if (!p || p.flight) return;
    const zone = worldZone(p.x, p.y), want = [18, 14, 8, 3][zone];
    let near = 0; for (const t of traffic) if (Math.abs(t.x - p.x) < 2800 && Math.abs(t.y - p.y) < 2800) near++;
    if (near >= want || traffic.length >= 110) return;
    const cands = worldChunkList(p.x, p.y, 2, 'junctions').filter(j => { const d = Math.hypot(j.x - p.x, j.y - p.y); return d > 1500 && d < 2900; });
    if (!cands.length) return;
    const j = cands[Math.floor(Math.random() * cands.length)];
    const arms = [{ dx: 0, dy: -1, ok: j.n > 0 }, { dx: 0, dy: 1, ok: j.s > 0 }, { dx: -1, dy: 0, ok: j.w > 0 }, { dx: 1, dy: 0, ok: j.e > 0 }].filter(a => a.ok);
    if (!arms.length) return;
    const a = arms[Math.floor(Math.random() * arms.length)];
    const kx = Math.round((j.x - W_CX) / W_S), ky = Math.round((j.y - W_CY) / W_S);
    const road = a.dx ? worldRoadFor('h', ky, j.x) : worldRoadFor('v', kx, j.y), dir = a.dx ? a.dx : a.dy, fromS = a.dx ? j.x : j.y;
    if (!road) return;
    const car = { id: worldNextDyn++, x: 0, y: 0, a: Math.atan2(a.dy, a.dx), v: 0, max: 3.4 + Math.random() * 1.9, c: Math.floor(Math.random() * WORLD_CAR_COLORS.length), t: Math.random() < 0.12 ? 5 : Math.floor(Math.random() * 3), stuck: 0, lastHit: 0 };
    if (!worldAssignRoad(car, road, dir, fromS + dir * 150)) return;
    const hx = a.dx, hy = a.dy, off = car.off;
    car.x = j.x + hx * 150 + (-hy) * off; car.y = j.y + hy * 150 + hx * off;
    for (const t of traffic) if (Math.hypot(t.x - car.x, t.y - car.y) < 110) return;
    traffic.push(car);
}
function worldTrafficStep() {
    const clients = [...worldClients].filter(c => c.player && c.world && c.world.scene === 'ext');
    if (!clients.length) { traffic.length = 0; peds.length = 0; return; }
    if (Math.random() < 0.5) for (const c of clients) worldSpawnTraffic(c);
    const now = Date.now(), STEP = 3;
    // obstacles cars must brake for: tanks on foot, driven cars, other owners' parked cars
    const obs = [];
    for (const c of clients) { const p = c.player; if (p.flight || p.taxiRide) continue; obs.push({ x: p.x, y: p.y, r: p.vehicle ? 24 : p.radius + 4, tank: p.vehicle ? null : p }); }
    for (const pc of parkedCars.values()) if (!pc.driven) obs.push({ x: pc.x, y: pc.y, r: 22 });
    for (let i = traffic.length - 1; i >= 0; i--) {
        const car = traffic[i];
        if (!clients.some(c => Math.abs(c.player.x - car.x) < 3800 && Math.abs(c.player.y - car.y) < 3800) || car.stuck > 200 || car.nextS == null) { traffic.splice(i, 1); continue; }
        const road = car.road, axis = road.a, hx = axis === 'v' ? 0 : car.dir, hy = axis === 'v' ? car.dir : 0;
        // steer toward the lane centre-line a little way ahead
        const s = axis === 'v' ? car.y : car.x, ahead = s + car.dir * 80;
        const tx = axis === 'v' ? road.p + (-hy) * car.off : ahead, ty = axis === 'v' ? ahead : road.p + hx * car.off;
        const want = Math.atan2(ty - car.y, tx - car.x);
        car.a += clamp(angDiff(want, car.a), -0.16, 0.16);
        // speed: slow for turns and for anything in front
        let target = car.max; const distNode = Math.abs(car.nextS - s);
        if (car.turning && distNode < 150) target = Math.min(target, 1.6 + distNode * 0.012);
        const cs = Math.cos(car.a), sn = Math.sin(car.a);
        const check = (ox, oy, r) => {
            const dx = ox - car.x, dy = oy - car.y; if (dx * dx + dy * dy > 40000) return;
            const f = dx * cs + dy * sn, l = Math.abs(-dx * sn + dy * cs);
            if (f > 0 && f < 60 + car.v * 22 && l < r + 22) { const gap = f - (r + 26); target = Math.min(target, gap < 6 ? 0 : gap * 0.09); }
        };
        for (const o of obs) check(o.x, o.y, o.r);
        for (const t of traffic) if (t !== car) check(t.x, t.y, 20);
        car.v += (target - car.v) * (target < car.v ? 0.35 : 0.08);
        if (car.v < 0.05 && target < 0.1) car.stuck++; else car.stuck = 0;
        car.x += cs * car.v * STEP; car.y += sn * car.v * STEP;
        // hit someone on foot
        if (car.v > 1.2 && now - car.lastHit > 600) {
            for (const o of obs) if (o.tank && Math.hypot(o.x - car.x, o.y - car.y) < o.r + 22 && now > (o.tank.lastCarHit || 0) + 700) {
                o.tank.lastCarHit = now; if (!isShielded(o.tank)) o.tank.hp -= 14 + car.v * 5; o.tank.lastDamageTime = now; o.tank.vx += cs * car.v; o.tank.vy += sn * car.v; car.v = 0; car.lastHit = now;
            }
        }
        // reached the junction: commit to the planned manoeuvre
        const sNow = axis === 'v' ? car.y : car.x;
        if ((sNow - car.nextS) * car.dir >= 0) {
            const plan = car.plan;
            if (!plan) { traffic.splice(i, 1); continue; }
            const jX = W_CX + car.jx * W_S, jY = W_CY + car.jy * W_S;
            const nroad = plan.dx ? worldRoadFor('h', car.jy, jX) : worldRoadFor('v', car.jx, jY);
            const ndir = plan.dx ? plan.dx : plan.dy;
            const jxS = plan.dx ? jX : jY;
            if (!nroad || !worldAssignRoad(car, nroad, ndir, jxS)) traffic.splice(i, 1);
        }
    }
    // pedestrians walk along pavements
    for (let i = peds.length - 1; i >= 0; i--) {
        const pd = peds[i];
        if (!clients.some(c => Math.abs(c.player.x - pd.x) < 2800 && Math.abs(c.player.y - pd.y) < 2800)) { peds.splice(i, 1); continue; }
        pd.t += pd.dir * pd.sp * STEP; if (Math.random() < 0.004) pd.dir *= -1;
        const q = worldLoopPos(pd.blk, pd.t); pd.x = q[0]; pd.y = q[1];
    }
    if (Math.random() < 0.6) for (const c of clients) worldSpawnPed(c);
}
function worldLoopPos(b, t) {
    const o = b.sw / 2, x0 = b.x + o, y0 = b.y + o, w = b.w - 2 * o, h = b.h - 2 * o, P = 2 * (w + h);
    t = ((t % P) + P) % P;
    if (t < w) return [x0 + t, y0]; t -= w; if (t < h) return [x0 + w, y0 + t]; t -= h; if (t < w) return [x0 + w - t, y0 + h]; t -= w; return [x0, y0 + h - t];
}
function worldSpawnPed(client) {
    const p = client.player; if (p.flight) return;
    const zone = worldZone(p.x, p.y), want = [20, 14, 8, 0][zone];
    if (!want || peds.length >= 160) return;
    let near = 0; for (const q of peds) if (Math.abs(q.x - p.x) < 2200 && Math.abs(q.y - p.y) < 2200) near++;
    if (near >= want) return;
    const blocks = worldChunkList(p.x, p.y, 1, 'blocks').filter(b => b.sw > 0 && b.g !== 'farm' && Math.hypot(b.x + b.w / 2 - p.x, b.y + b.h / 2 - p.y) > 700);
    if (!blocks.length) return;
    const blk = blocks[Math.floor(Math.random() * blocks.length)], P = 2 * (blk.w + blk.h - 2 * blk.sw), t = Math.random() * P, q = worldLoopPos(blk, t);
    peds.push({ id: worldNextDyn++, blk, t, dir: Math.random() < 0.5 ? 1 : -1, sp: 0.35 + Math.random() * 0.4, skin: Math.floor(Math.random() * 8), x: q[0], y: q[1] });
}
function worldBroadcastDyn() {
    for (const c of worldClients) {
        const p = c.player; if (!p || !c.world || c.world.scene !== 'ext' || c.ws.readyState !== WebSocket.OPEN) continue;
        const R = 2600 * Math.max(1, worldViewScale(p) / 1.5 + 0.35), cars = [], pd = [];
        for (const t of traffic) if (Math.abs(t.x - p.x) < R && Math.abs(t.y - p.y) < R) cars.push([t.id, Math.round(t.x), Math.round(t.y), Math.round(t.a * 100) / 100, t.c, t.t]);
        for (const pc of parkedCars.values()) if (!pc.driven && Math.abs(pc.x - p.x) < R && Math.abs(pc.y - p.y) < R)
            cars.push([-pc.pid, Math.round(pc.x), Math.round(pc.y), Math.round(pc.a * 100) / 100, WORLD_CARS.findIndex(m => m.id === pc.model), 3 + (pc.uid === c.dbId ? 1 : 0)]);
        for (const q of peds) if (Math.abs(q.x - p.x) < R && Math.abs(q.y - p.y) < R) pd.push([q.id, Math.round(q.x), Math.round(q.y), q.skin]);
        for (const r of taxiRides.values()) if (r.phase !== 'riding' && Math.abs(r.x - p.x) < R && Math.abs(r.y - p.y) < R) cars.push([-(1000000 + r.id), Math.round(r.x), Math.round(r.y), Math.round(r.a * 100) / 100, 0, r.client === c ? 6 : 5]);
        wsSendObj(c.ws, ({ type: 'world_dyn', cars, peds: pd }));
    }
}

// ---- main world loop (20 Hz) ------------------------------------------------------------------------
let worldTickN = 0;
setInterval(() => {
    if (!WL) return;
    worldTickN++;
    const now = Date.now();
    // nobody in the world: traffic only needs to keep drifting, at 2 Hz instead of 20 Hz
    const worldIdle = !worldClients.size;
    if (!worldIdle || worldTickN % 10 === 0) worldTrafficStep();
    if (!worldIdle) worldTaxiStep();
    if (!worldIdle && worldTickN % 2 === 0) worldBroadcastDyn();
    if (worldTickN % 20 === 0) { worldFarmTick(); }
    if (worldTickN % 200 === 1) {                                         // stand allocations for the next 40 minutes, sent as they are made
        airAlloc(now + 40 * 60000);
        if (AIR_SLOT_LOG.length) { const s = AIR_SLOT_LOG; AIR_SLOT_LOG = []; for (const c of worldClients) if (c.world) sendWorld(c, 'world_air_slots', { s }); }
    }
    if (worldTickN % 1200 === 0) worldExpireHouses();
    if (worldTickN % 100 === 0) for (const [k, r] of Object.entries(interiorRooms)) if (!r.clients.length && r.emptySince && now - r.emptySince > 20000) delete interiorRooms[k];
    for (const c of [...worldClients]) {
        const w = c.world; if (!w) continue;
        const dt = now - w.lastTick; w.lastTick = now; w.playMs += dt;
        if (w.dead && now >= w.respawnAt) { worldSpawnNewlyOrAfterDeath(c); worldSave(c); continue; }
        const p = c.player; if (!p) continue;
        // work task progress
        if (w.task) {
            const def = c.room.def, st = def?.stations.find(s => s.id === w.task.desk), co = worldEmployer(w);
            if (!st || !co || Math.hypot(st.x - p.x, st.y - p.y) > st.r + 30) { w.task = null; worldNotice(c, 'You left your desk – task cancelled.'); sendWorld(c, 'world_task', { p: -1 }); }
            else {
                const prog = (now - w.task.start) / ((co.task || 8) * 1000 * (1 - ((p.worldFx && p.worldFx.work) || 0)));   // garage: Hustler
                if (prog >= 1) { w.task = null; sendWorld(c, 'world_task', { p: -1 }); worldCompleteWork(c, co, worldPayFor(co, w.ext), 'Task complete'); }
                else if (worldTickN % 2 === 0) sendWorld(c, 'world_task', { p: Math.round(prog * 100) / 100 });
            }
        }
        // prompts
        if (worldTickN % 3 === 0) {
            const pr = worldPromptForSend(worldComputePrompt(c)), key = pr ? JSON.stringify(pr) : '';
            if (key !== (w.promptKey || '')) { w.promptKey = key; sendWorld(c, 'world_prompt', { p: pr }); }
        }
        // job deadline
        const co = worldEmployer(w);
        if (co && worldTickN % 20 === 0) {
            const left = worldFireMs(co) - (w.playMs - w.jobLast);
            if (left <= 0) worldFire(c);
            else for (const th of WORLD_WARN_MS) if (left <= th && (w.warned || Infinity) > th) { w.warned = th; worldNotice(c, `Warning: you will be fired from ${co.name} in ${worldFmtMs(left)} unless you ${co.kind === 'desk' ? 'complete a task at your desk' : co.kind === 'farm' ? 'harvest some crops' : co.kind === 'pilot' ? 'complete a flight (press J at an airport)' : 'finish a job (press J)'}.`, { level: 'warn' }); }
            if (left > WORLD_WARN_MS[0]) w.warned = Infinity;
        }
        if (worldTickN % 20 === 0) { w.bankCoins = worldBankCoins(c); worldPushState(c); }
        if (w.scene === 'ext' && !p.vehicle && !p.flight) w.ext = { x: p.x, y: p.y };
        if (w.scene === 'ext' && worldTickN % (p.flight ? 2 : 10) === 0) worldStreamChunks(c);
        if (p.flight && p.flight.pilot) worldPushPilot(c);
        else if (p.flight && worldTickN % 10 === 0) worldPushFlight(c);
        if (w.mission && worldTickN % 4 === 0) { worldMissionTick(c); if (w.mission && worldTickN % 20 === 0) worldPushMission(c); }
        if (now - w.lastSave > WORLD_SAVE_MS) worldSave(c);
    }
}, 50);

// ===================== WEBSOCKET CONNECTION HANDLER =====================

wss.on('connection', (ws, req) => {
    // a socket error (e.g. a message over maxPayload) must only drop that connection – unhandled, it would stop the server
    ws.on('error', e => { try { ws.terminate(); } catch (x) { } });
    const rawIp = ((DEPLOY.trustProxy && req.headers['x-forwarded-for']) || req.socket.remoteAddress || '').split(',')[0].trim().replace(/^::ffff:/, '');
    const ipHash = rawIp

    if (bannedIps.has(ipHash)) {
        ws.close(4000, "Banned");
        return;
    }

    // Clients that connect with ?p=2 understand the compact snapshot format (see slimState); older pages still open
    // during a deploy get the original format, so they keep working until they reload.
    const wsProto = (() => { try { return Number(new URL(req.url || '/', 'http://x').searchParams.get('p')) || 1; } catch (e) { return 1; } })();
    let client = { ws: ws, player: null, room: null, spectatingId: null, ipHash: ipHash, country: 'xx', cid: ++clientSeq, connectedAt: Date.now(), slim: wsProto >= 2 };
    allClients.add(client);
    if (!acOnConnect(client)) { allClients.delete(client); client.closed = true; return; }   // banned by an officer
    if (GameConfig.motd) wsSendObj(ws, { type: 'broadcast', msgType: 'motd', message: GameConfig.motd });
    if (GameConfig.maintenance) wsSendObj(ws, { type: 'broadcast', msgType: 'maintenance', message: 'Maintenance mode is on – new games cannot be started for now.' });

    // the country flag comes from Sentinel's address check (acIpLookup), which also spots proxies and VPNs

    ws.on('message', (message, isBinary) => {
    let data;

    try {
        if (isBinary) {
            const buffer = Buffer.from(message);
            const view = new DataView(
                buffer.buffer,
                buffer.byteOffset,
                buffer.byteLength
            );

            const messageType = view.getUint8(0);

            switch (messageType) {
                case 1: {
                    const flags = view.getUint8(1);

                    data = {
                        type: 'input',
                        up: !!(flags & 1),
                        down: !!(flags & 2),
                        left: !!(flags & 4),
                        right: !!(flags & 8),
                        shooting: !!(flags & 16),
                        repel: !!(flags & 32),
                        levelUp: !!(flags & 64),          // K held (only does anything in a sandbox)
                        scope: !!(flags & 128),           // Predator scoping (right mouse / Shift)
                        angle: view.getFloat32(2, true),
                        mouseX: view.getFloat32(6, true),
                        mouseY: view.getFloat32(10, true),
                        acted: buffer.byteLength > 14 ? !!(view.getUint8(14) & 1) : false,   // (old spawn-shield flag, unused)
                        hidden: buffer.byteLength > 14 ? !!(view.getUint8(14) & 2) : false,  // the game's tab is hidden
                        touch: buffer.byteLength > 14 ? !!(view.getUint8(14) & 4) : false    // aiming by touch (mobile)
                    };

                    break;
                }

                case DTB_MAGIC:
                    data = DTB.decode(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength));
                    break;

                default:
                    return;
            }
        } else {
            data = JSON.parse(message.toString());
        }
    } catch (err) {
        console.error('Malformed packet:', err);
        return;
    }

    if (!data) return;


        if (data.type === 'ac_hello') { acOnHello(client, data); return; }
        if (data.type === 'ac_res') { acOnReport(client, data); return; }
        if (data.type === 'ac_snap_res') { acOnSnap(client, data); return; }
        if (data.type === 'world_join') { afterAuth(client, () => worldJoin(client)); return; }
        if (data.type && data.type.startsWith('world_') && data.type !== 'world_join') { worldHandle(client,data); return; }
        if(data.type === 'ping') {
            wsSendObj(ws, ({ type: 'pong', time: data.time, location: SERVER_LOCATION }));   // was "locationl", so the client never showed it
            client.lastPingTime = data.time;
        }
        else if (data.type === 'spectate') {
            if (client.world) return;                                     // World Mode has its own rooms
            if (client.player) {                                          // switching arena on the same connection: the old tank goes
                const old = client.player, r0 = client.room;
                if (r0) { r0.entities = r0.entities.filter(e => e !== old); r0.drones = r0.drones.filter(d => d.owner !== old); }
                old.markedForDeletion = true; client.player = null;
            }
            leaveRoom(client);
            client.room = null;
            let roomToJoin;
            if (data.mode === 'SANDBOX') {
                roomToJoin = sandboxRoomFor(client, data.region);
                if (!roomToJoin) { wsSendObj(ws, { type: 'sandbox_full', message: 'Too many sandboxes are open right now - try again in a minute.' }); return; }
            } else {
                roomToJoin = data.mode === 'WORLD' ? null : rooms[`${data.mode}-${data.region}`];
            }
            if (!roomToJoin || roomToJoin.status === 'stopped') return;
            client.room = roomToJoin;
            client.room.clients.push(client);
            // came here from the friends list: watch that friend (spectate) or join their team (the next spawn).
            // Only for real friends – checked once the login is known.
            client.followUser = null; client.friendOk = null; client.friendP = null;
            // a party link (team modes): spawn on the party's team
            client.party = null;
            if (typeof data.party === 'string' && (roomToJoin.mode === '2TDM' || roomToJoin.mode === '4TDM')) {
                const code = partyCodeOf(data.party), p = code && roomToJoin.parties && roomToJoin.parties.get(code);
                if (p) { p.at = Date.now(); client.party = { code, team: p.team }; wsSendObj(ws, { type: 'party', code, team: p.team, joined: true }); }
                else if (code) wsSendObj(ws, { type: 'party', code, error: 'This party link has expired – pick a team by playing, then share a new one.' });
            }
            const fid = typeof data.friend === 'string' ? data.friend.slice(0, 80) : '';
            if (fid) client.friendP = new Promise(done => {
                const check = () => {
                    if (!client.dbId) return done();
                    DB.get('SELECT 1 AS x FROM friends WHERE user_id = ? AND friend_id = ?', client.dbId, fid).then(r => {
                        if (r && client.room === roomToJoin) { client.friendOk = fid; if (data.follow) { client.followUser = fid; followFriend(client); } }
                    }).catch(() => { }).finally(done);
                };
                // the page sends this before its login: wait for the login (auth_login runs friendWait), at most 5 s
                if (client.dbId) afterAuth(client, check);
                else { client.friendWait = check; setTimeout(() => { if (client.friendWait === check) { client.friendWait = null; done(); } }, 5000); }
            });
            if (roomToJoin.isSandbox) roomToJoin.broadcastArena();        // includes the newcomer; everyone's player count updates
            else wsSendObj(ws, roomToJoin.arenaInfo(client));
        }
        else if (data.type === 'sandbox_settings') {
            const room = client.room;
            if (room && room.isSandbox && room.owner && !room.clients.includes(room.owner)) room.owner = client;
            if (room && room.isSandbox && room.owner === client) room.applySandboxSettings(data);
        }
        else if (data.type === 'party_link') {
            // "Copy party link" (team modes): the page made the code (so it could copy the link straight away); the
            // party gets this player's team – the one they're on, or the smallest team if they haven't spawned yet
            const room = client.room; if (!room || (room.mode !== '2TDM' && room.mode !== '4TDM')) return;
            if (!rateOk(client, 'party', 10, 60000)) return;
            const code = partyCodeOf(data.code); if (!code) return;
            if (!room.parties) room.parties = new Map();
            const now = Date.now();
            for (const [k, p] of room.parties) if (now - p.at > PARTY_TTL) room.parties.delete(k);
            if (room.parties.size > 2000) return;
            let party = client.party && room.parties.get(client.party.code);
            if (!party) {
                const alive = client.player && !client.player.markedForDeletion && client.player.hp > 0;
                const team = alive ? client.player.team : balancedTeam(room, client);
                if (room.parties.has(code)) return wsSendObj(ws, { type: 'party', code, error: 'retry' });
                party = { team, at: now }; room.parties.set(code, party); client.party = { code, team };
            }
            party.at = now;
            wsSendObj(ws, { type: 'party', code: client.party.code, team: party.team, created: true });
        }
        else if (data.type === 'spawn') {
          const doSpawn = () => {
            const room = client.room;
            if (!room || room.status === 'stopped') return;
            if (GameConfig.maintenance && !isAdminClient(client)) { wsSendObj(ws, { type: 'broadcast', msgType: 'maintenance', message: 'The game is in maintenance mode – please try again in a little while.' }); return; }
            if (client.player && !client.player.markedForDeletion) return;   // already alive
            let team;
            if (room.mode === '2TDM' || room.mode === '4TDM') team = balancedTeam(room, client);   // the team with the fewest players
            else team = room.nextEntityId + 100;
            // a party link: the party's team (and the party stays alive while its players keep playing)
            if (client.party && (room.mode === '2TDM' || room.mode === '4TDM') && room.parties && room.parties.has(client.party.code)) {
                const p = room.parties.get(client.party.code); p.at = Date.now(); team = p.team;
            }
            // "Join" from the friends list: the friend's team, if they're alive in this team arena
            if (data.friend && client.friendOk === data.friend && (room.mode === '2TDM' || room.mode === '4TDM')) {
                const f = room.clients.find(c => c.dbId === client.friendOk && c.player && !c.player.markedForDeletion && c.player.hp > 0);
                if (f && f.player.team >= 1 && f.player.team <= (room.mode === '2TDM' ? 2 : 4)) team = f.player.team;
            }
            client.followUser = null;

            let px, py;
            if (room.mode === "2TDM") {
                px = team === 1 ? 200 : WORLD_SIZE - 200;
                py = Math.random() * WORLD_SIZE;
            } else if (room.mode === "4TDM") {
                let offset = 300;
                if (team === 1) { px = offset; py = offset; }
                else if (team === 2) { px = WORLD_SIZE - offset; py = WORLD_SIZE - offset; }
                else if (team === 3) { px = WORLD_SIZE - offset; py = offset; }
                else if (team === 4) { px = offset; py = WORLD_SIZE - offset; }
            } else {
                // FFA-style arenas: random point away from the middle, never inside a maze wall
                const p = room.randomSpawnPoint(45, true);
                px = p.x; py = p.y;
            }
            
            // names are capped and run through the profanity filter here (the input box's limit is only a suggestion)
            client.player = new Entity(room, px, py, 'tank', Profanity.cleanName(data.name, 15, 'Unnamed'), team, true, ws);
            acOnSpawn(client);
            if (room.mode !== 'WORLD' && !room.isSandbox) giveSpawnShield(client.player, PLAYER_SPAWN_SHIELD_MS, true);   // every public arena
            if (sandboxMode && !room.isSandbox) {            // a private sandbox always starts you at level 1
                client.player.boosted = true;                   // started at the top level: the level achievements don't count
                client.player.addXP(SANDBOX_SPAWN_SCORE);
            }
            client.spectatingId = null;
            if (client.dbId) {
                let user = Users.get(client.dbId);
                if (user) {
                    client.player.nameColor = shownNameColor(user);
                    client.player.skin = shownSkin(user);
                }
            }
            room.entities.push(client.player);
            client.everSpawned = true;
            
            wsSendObj(ws, ({ type: 'init', id: client.player.id, team: team, nc: client.player.nameColor, name1: client.player.name }));
          };
            if (data.friend && client.friendP) client.friendP.then(() => { if (!client.closed) doSpawn(); }); else doSpawn();
        }
        else if (data.type === 'input' && client.player && !client.player.markedForDeletion) {
            const p = client.player;
            // the spawn shield drops when the player moves or fires (drones pushed with repel count as firing). Aiming,
            // scoping and upgrading (tank or stats) keep it.
            if (p.shieldBreakOnInput && p.shieldUntil > Date.now() && Date.now() - (p.shieldFrom || 0) > SHIELD_GRACE_MS &&
                (data.up || data.down || data.left || data.right || data.shooting || data.repel)) dropShield(p);
            p.inputs = data;
            acOnInput(client, p, data);
        }
        else if (data.type === 'upgradeStat' && client.player && !client.player.markedForDeletion) {
            let i = data.statIndex;
            if(Number.isInteger(i) && i >= 0 && i < 8 && client.player.statPoints > 0 && client.player.stats[i] < 7 && statsSpent(client.player) < MAX_STAT_POINTS) {
                client.player.stats[i]++; client.player.statPoints--;
                if(client.room?.mode === 'WORLD' && client.world) worldSave(client);
            }
        }
        else if (data.type === 'upgradeTank' && client.player && !client.player.markedForDeletion) {
            if (client.world) { worldNotice(client, 'In World Mode tanks are bought in the Tank Garage – press G.'); return; }
            const player = client.player;
            const current = player.tankType;
            const possible = UPGRADE_TREE[current] || [];
            if (!possible.includes(data.tank) || player.level < (TANK_LEVEL[data.tank] || 99)) return;   // next tier only, once the level allows it
            
            if (player.room) player.room.drones = player.room.drones.filter(d => d.owner !== player);   // drones belong to the old hull
            player.activeDrones = 0;
            player.tankType = data.tank;
            player.barrelTimers = [];
            if (client.room?.mode === 'WORLD' && client.world) worldSave(client);
        }
        if (data.type === 'auth_login') {
            // looked up by the database worker; world_join / shop messages that arrive meanwhile wait for it (afterAuth)
            client.authPending = true;
            const p = client.authP = Users.byToken(data.token).then(user => {
                if (!user || client.closed) return;
                if (client.dbId !== user.id) { Users.unref(client.dbId); Users.ref(user.id); }
                client.dbId = user.id;
                staffRole(user.id, user.username).catch(() => {});      // warms the staff cache (maintenance bypass)
                acOnAuth(client);
                if (client.player) { client.player.nameColor = shownNameColor(user); if (client.room && client.room.mode !== 'WORLD') client.player.skin = shownSkin(user); }
                wsSendObj(client.ws, ({ type: 'profile_update', profile: user }));
                achSync(user.id, client.ws);                              // tiers earned by older progress (and their coins)
            }).catch(err => console.error('[Auth]', err.message)).finally(() => {
                if (client.authP === p) client.authPending = false;
                if (client.friendWait) { const f = client.friendWait; client.friendWait = null; f(); }      // a friend's arena joined before the login
            });
        }

        if (data.type === 'buy_item') afterAuth(client, () => {
            const user = Users.get(client.dbId); if (!user) return;
            let unlocked; try { unlocked = JSON.parse(user.unlocked_colors || '["#ffffff"]'); } catch (e) { unlocked = ['#ffffff']; }
            if (data.category === 'colors') {
                let item = SHOP_COLOR.get(data.itemId);
                if (item && !item.sub && item.cost > 0 && user.coins >= item.cost && !unlocked.includes(item.id)) {   // subscriber colours aren't for sale
                    unlocked.push(item.id);
                    Users.addCoins(client.dbId, -item.cost); Users.set(client.dbId, { unlocked_colors: JSON.stringify(unlocked) });
                    wsSendObj(client.ws, ({ type: 'profile_update', profile: Users.get(client.dbId) }));
                }
            } else if (data.category === 'card_items') {
                // a profile frame or avatar decoration
                const id = String(data.itemId || ''), it = CARD_ITEMS[id], owned = ownedCardItems(user);
                if (it && user.coins >= it.cost && !owned.includes(id)) {
                    owned.push(id);
                    Users.addCoins(client.dbId, -it.cost); Users.set(client.dbId, { card_items: JSON.stringify(owned) });
                    wsSendObj(client.ws, ({ type: 'profile_update', profile: Users.get(client.dbId) }));
                }
            } else if (data.category === 'skins') {
                const sk = SKIN_BY_ID.get(String(data.itemId || '')), owned = ownedSkins(user), cost = sk ? skinCost(sk) : 0;
                if (sk && skinOnSale(sk) && cost > 0 && user.coins >= cost && !owned.includes(sk.id)) {
                    owned.push(sk.id);
                    Users.addCoins(client.dbId, -cost); Users.set(client.dbId, { unlocked_skins: JSON.stringify(owned) });
                    wsSendObj(client.ws, ({ type: 'profile_update', profile: Users.get(client.dbId) }));
                }
            }
        });

        if (data.type === 'equip_item') afterAuth(client, () => {
            const user = Users.get(client.dbId); if (!user) return;
            let unlocked; try { unlocked = JSON.parse(user.unlocked_colors || '["#ffffff"]'); } catch (e) { unlocked = ['#ffffff']; }
            const item = SHOP_COLOR.get(data.itemId);
            const allowed = data.itemId === '#ffffff' || (item && (item.sub ? isSubscriber(user) : unlocked.includes(item.id))) || (!item && unlocked.includes(data.itemId));
            if (data.category === 'colors' && allowed) {
                Users.set(client.dbId, { selected_color: data.itemId });
                if (client.player) client.player.nameColor = shownNameColor(Users.get(client.dbId));
                wsSendObj(client.ws, ({ type: 'profile_update', profile: Users.get(client.dbId) }));
            }
            if (data.category === 'skins') {
                const id = String(data.itemId || '');
                if (id && !(SKIN_BY_ID.has(id) && ownedSkins(user).includes(id))) return;      // '' takes the skin off
                Users.set(client.dbId, { selected_skin: id });
                if (client.player) client.player.skin = shownSkin(Users.get(client.dbId));
                wsSendObj(client.ws, ({ type: 'profile_update', profile: Users.get(client.dbId) }));
            }
        });
    });

    ws.on('close', () => {
        client.closed = true; allClients.delete(client); acOnClose(client);
        if (client.world) { worldOnDisconnect(client); }
        if (client.dbId) Users.unref(client.dbId);
        if (client.player && !client.player.markedForDeletion && client.player.hp > 0) recordRunStats(client, client.player, false, 0);
        if (client.player) {
            // Immediately remove the player entity from the room so it leaves no hitbox
            // and doesn't appear in broadcasts or the room-players API
            if (client.room) {
                client.room.entities = client.room.entities.filter(e => e !== client.player);
                // Also clean up any drones owned by this player
                client.room.drones = client.room.drones.filter(d => {
                    if (d.owner === client.player) {
                        if (client.player.activeDrones > 0) client.player.activeDrones--;
                        return false;
                    }
                    return true;
                });
            }
            client.player.markedForDeletion = true;
            client.player = null;
        }
        leaveRoom(client);
    });
});

// at most max actions of one kind per connection in windowMs
function rateOk(c, key, max, windowMs) {
    const now = Date.now(), r = (c.rates || (c.rates = {}))[key] || (c.rates[key] = { n: 0, t: now });
    if (now - r.t > windowMs) { r.n = 0; r.t = now; }
    return ++r.n <= max;
}
// Party links: room.parties = code -> { team, at }. A party is forgotten 6 hours after anyone last used it.
const PARTY_TTL = 6 * 3600 * 1000;
const partyCodeOf = c => { const v = String(c || '').toLowerCase(); return /^[a-z0-9]{6,12}$/.test(v) ? v : null; };
// Team modes: a new player goes to the team with the fewest players (bots only break ties, then chance decides).
// A party link or "Join" on a friend overrides this – see the spawn handler.
function balancedTeam(room, except) {
    const n = room.mode === '2TDM' ? 2 : 4, humans = new Array(n + 1).fill(0), all = new Array(n + 1).fill(0);
    for (const e of room.entities) {
        if (!e || e.markedForDeletion || !(e.team >= 1 && e.team <= n) || (e.type !== 'tank' && e.type !== 'ai')) continue;
        if (except && except.player === e) continue;
        all[e.team]++; if (e.type === 'tank') humans[e.team]++;
    }
    let best = [];
    for (let t = 1; t <= n; t++) {
        if (!best.length) { best = [t]; continue; }
        const b = best[0], d = humans[t] - humans[b] || all[t] - all[b];
        if (d < 0) best = [t]; else if (d === 0) best.push(t);
    }
    return best[Math.floor(Math.random() * best.length)];
}

// Spectating a friend (picked in the friends list): the camera follows their tank, and finds it again when they respawn
function followFriend(c) {
    const room = c.room; if (!room || c.player) return;
    const f = room.clients.find(x => x.dbId === c.followUser && x.player && !x.player.markedForDeletion && x.player.hp > 0);
    if (f) c.spectatingId = f.player.id;
}

// ===================== BROADCAST INTERVAL =====================

let tickCount = 0;

// Payload objects are built once per broadcast for each tank / shape / bullet / drone and shared by every client that
// sees it. They used to be rebuilt per client per packet, which made the broadcast one of the biggest sources of garbage.
function bcTank(e, visible, tick, now) {
    if (e._bcTick !== tick) { e._bcTick = tick; e._bcVis = null; e._bcHid = null; }
    const slot = visible ? '_bcVis' : '_bcHid';
    if (e[slot]) return e[slot];
    return (e[slot] = {
        id: e.id,
        x: visible ? Math.round(e.x) : null,
        y: visible ? Math.round(e.y) : null,
        powerupType: e.powerupType || null,
        type: e.type, team: e.team, hp: e.hp, maxHp: e.getEffectiveMaxHp ? e.getEffectiveMaxHp() : e.maxHp,
        radius: e.radius, angle: Math.round(e.angle * 100) / 100, tankType: e.tankType,
        name: e.name, score: e.score, nameColor: e.nameColor,
        skin: e.skin || undefined,
        inView: visible,
        opacity: (e.opacity !== undefined) ? Math.round(e.opacity * 100) / 100 : 1,
        powerups: getActivePowerups(e, now),
        sh: e.shieldUntil > now ? Math.ceil((e.shieldUntil - now) / 1000) : undefined,          // spawn shield: seconds left
        shb: e.shieldUntil > now && e.shieldBreakOnInput ? 1 : undefined,                         // …and it drops on input
        veh: e.vehicle ? { a: Math.round(e.vehicle.a * 100) / 100, v: Math.round(e.vehicle.v * 10) / 10, m: e.vehicle.model } : e.taxiRide ? { a: Math.round(e.taxiRide.a * 100) / 100, v: Math.round(e.taxiRide.v * 10) / 10, m: 'taxi' } : undefined,
        fl: e.flight ? { a: Math.round(e.flight.a * 1000) / 1000, alt: Math.round(e.flight.alt * 1000) / 1000, v: Math.round(e.flight.v * 10) / 10, liv: e.flight.liv, al: e.flight.al, ac: e.flight.ac, svc: e.flight.svc, ph: e.flight.ph === 'board' ? 'board' : undefined, vs: e.flight.q ? Math.round(e.flight.vs * 10) / 10 : undefined, q: e.flight.q ? e.flight.q.map(v => Math.round(v * 1e6) / 1e6) : undefined, h: e.flight.h ? e.flight.h.map(v => Math.round(v * 1e6) / 1e6) : undefined } : undefined
    });
}
function bcShape(e, tick, now) {
    if (e._bsTick === tick) return e._bs;
    e._bsTick = tick;
    return (e._bs = {
        id: e.id, x: Math.round(e.x), y: Math.round(e.y), type: e.type, team: e.team, hp: e.hp, maxHp: e.maxHp,
        radius: e.radius, angle: Math.round(e.angle * 100) / 100, inView: true, powerupType: e.powerupType || null,
        powerups: getActivePowerups(e, now)
    });
}
function bcBullet(b, tick) {
    if (b._bTick === tick) return b._b;
    b._bTick = tick;
    return (b._b = { id: b.id, x: Math.round(b.x), y: Math.round(b.y), r: b.r, team: b.team, powerupEffects: b.powerupEffects || [] });
}
function bcDrone(d, tick) {
    if (d._dTick === tick) return d._d;
    d._dTick = tick;
    const o = { id: d.id, x: Math.round(d.x), y: Math.round(d.y), radius: d.radius, angle: Math.round(d.angle * 100) / 100, team: d.team };
    if (d.owner && d.owner.tankType === 'Necromancer') o.square = true;
    if (d.owner && d.owner.powerups) {                                   // glow for the bullet powerups, like bullets get
        const pe = []; if (d.owner.getPowerupActive('damage')) pe.push('damage'); if (d.owner.getPowerupActive('bulletSpeed')) pe.push('bulletSpeed'); if (d.owner.getPowerupActive('reload')) pe.push('reload');
        if (pe.length) o.pe = pe;
    }
    return (d._d = o);
}
// ---- compact snapshot format (clients that connect with ?p=2; restored by normalizeState in client.js) ----
// Default values are left out (inView true, powerupType null, no powerups, opacity 1, no bullet effects), health is
// whole numbers, angles are sent as hundredths of a radian and radii as tenths (integers are 1–3 bytes, floats 5–9),
// and tanks outside the view only carry what the scoreboard needs. Together with compression this roughly halves the
// traffic again. The bc* objects above are rebuilt every tick, so a WeakMap caches one slim copy per object per tick
// however many players see it. The copy hangs off a Symbol key: faster than a WeakMap, and the encoder's for..in skips it.
const SLIM = Symbol('slim');
const SLIM_HIDDEN_KEEP = new Set(['id', 'type', 'team', 'tankType', 'name', 'score', 'nameColor', 'inView']);
function slimEntity(e) {
    let o = e[SLIM]; if (o) return o;
    o = {};
    const hiddenTank = e.inView === false && 'tankType' in e;
    for (const k in e) {
        const v = e[k];
        if (v === undefined || (hiddenTank && !SLIM_HIDDEN_KEEP.has(k))) continue;
        switch (k) {
            case 'inView': if (v === true) continue; o.inView = false; break;
            case 'powerupType': if (v != null) o.powerupType = v; break;
            case 'powerups': if (v && typeof v === 'object' && Object.keys(v).length) o.powerups = v; break;
            case 'opacity': if (v !== 1) o.opacity = v; break;
            case 'hp': o.hp = typeof v === 'number' ? Math.ceil(v) : v; break;            // ceil: a living thing never shows 0
            case 'maxHp': o.maxHp = typeof v === 'number' ? Math.round(v) : v; break;
            case 'angle': o.angle = typeof v === 'number' ? Math.round(v * 100) : v; break;
            case 'radius': o.radius = typeof v === 'number' ? Math.round(v * 10) : v; break;
            case 'x': case 'y': if (v !== null) o[k] = v; break;
            default: o[k] = v;
        }
    }
    e[SLIM] = o; return o;
}
function slimBullet(b) {
    let o = b[SLIM]; if (o) return o;
    o = { id: b.id, x: b.x, y: b.y, r: typeof b.r === 'number' ? Math.round(b.r * 10) : b.r, team: b.team };
    if (b.powerupEffects && b.powerupEffects.length) o.powerupEffects = b.powerupEffects;
    b[SLIM] = o; return o;
}
function slimDrone(d) {
    let o = d[SLIM]; if (o) return o;
    o = { ...d };
    if (typeof o.angle === 'number') o.angle = Math.round(o.angle * 100);
    if (typeof o.radius === 'number') o.radius = Math.round(o.radius * 10);
    d[SLIM] = o; return o;
}

setInterval(() => {
    tickCount++;
    let shouldSend = (tickCount % 2 === 0);

    if (!shouldSend) return;
    const now = Date.now();

    allRooms().forEach(room => {
        if (room.status === 'stopped' || !room.clients.length) return;
        const tanks = [];
        for (const e of room.entities) if (!e.markedForDeletion && isTankType(e.type)) tanks.push(e);
        room.clients.forEach(c => {
            if(c.ws.readyState === WebSocket.OPEN) {
                
                let focalX = room.mode === 'WORLD' ? W_CX : (room.size || WORLD_SIZE) / 2;
                let focalY = room.mode === 'WORLD' ? W_CY : (room.size || WORLD_SIZE) / 2;

                if (c.player && !c.player.markedForDeletion) {
                    const f = viewFocus(c.player, room.mode === 'WORLD' ? 0.74 * worldViewScale(c.player) : tankViewMul(c.player));
                    focalX = f.x; focalY = f.y;
                } else if (c.spectatingId) {
                    let specTarget = room.entities.find(en => en.id === c.spectatingId);
                    if (specTarget) { focalX = specTarget.x; focalY = specTarget.y; }
                }

                let payloadEntities = [], payloadBullets = [], payloadDrones = [];
                // World mode zooms out as you grow / drive, so the area we send grows with it (and is square).
                const VD = VIEW_DISTANCE * (!c.player ? 1 : room.mode === 'WORLD' ? worldViewScale(c.player) : tankViewMul(c.player));   // tank FOV class + FOV powerup
                const VDY = room.mode === 'WORLD' ? VD : VD / 1.8;

                const vq = room.worldKind === 'exterior' && c.player && c.player.flight && c.player.flight.q, vk = vq ? Math.min(8, wSec(focalY)) : 1;   // flying: compare on the sphere

                // every tank is listed (the scoreboard needs them all); only the ones in view carry a position
                for (let i = 0; i < tanks.length; i++) {
                    const e = tanks[i];
                    let isVisible = Math.abs(room.worldKind === 'exterior' ? wrapDx(e.x - focalX) : e.x - focalX) < VD && 
                                    Math.abs(e.y - focalY) < VDY;
                    if (vq && e.flight && e.flight.q) isVisible = wDistV(vq, e.flight.q) * vk < VD;     // chart x/y mean nothing near a pole

                    // Invisible Manager: hide coordinates from everyone except the player themselves.
                    // This prevents scripted clients from tracking the manager's position.
                    const isSelf = (c.player === e);
                    const isInvisible = !isSelf && e.tankType === 'Manager' && e.opacity < 0.15;
                    payloadEntities.push(bcTank(e, isVisible && !isInvisible, tickCount, now));
                }

                // getNearby returns a shared object: it is only read here, before any other grid query
                let nearby = room.grid.getNearby(focalX, focalY, VD);
                for (let i = 0; i < nearby.entities.length; i++) {
                    const e = nearby.entities.a[i];
                    if (!isTankType(e.type) && !e.markedForDeletion) payloadEntities.push(bcShape(e, tickCount, now));
                }

                for(let i=0; i<nearby.bullets.length; i++) {
                    let b = nearby.bullets.a[i];
                    if (b.life > 0 && Math.abs(b.y - focalY) < VDY) payloadBullets.push(bcBullet(b, tickCount));
                }

                for(let i=0; i<nearby.drones.length; i++) {
                    let d = nearby.drones.a[i];
                    if (!d.markedForDeletion && Math.abs(d.y - focalY) < VDY) payloadDrones.push(bcDrone(d, tickCount));
                }

                if (c.slim) wsSendObj(c.ws, ({ type: 'state', f: 2, entities: payloadEntities.map(slimEntity), bullets: payloadBullets.map(slimBullet), drones: payloadDrones.map(slimDrone) }));
                else wsSendObj(c.ws, ({ type: 'state', entities: payloadEntities, bullets: payloadBullets, drones: payloadDrones }));
                
                if(c.player && !c.player.markedForDeletion) {
                    const ps = { type: 'playerStats', xp: c.player.xp, level: c.player.level, statPoints: c.player.statPoints, stats: c.player.stats, tankType: c.player.tankType, score: c.player.score, powerups: getActivePowerups(c.player, now),
                        xpNeed: c.player.level >= MAX_LEVEL ? 0 : LEVEL_REQUIREMENTS[c.player.level + 1] - LEVEL_REQUIREMENTS[c.player.level] };   // for a true XP bar
                    const psKey = ps.xp + '|' + ps.level + '|' + ps.statPoints + '|' + ps.stats.join(',') + '|' + ps.tankType + '|' + ps.score + '|' + Object.keys(ps.powerups).join(',');
                    if (psKey !== c.lastStatsKey || tickCount - (c.lastStatsTick || 0) > 120) { c.lastStatsKey = psKey; c.lastStatsTick = tickCount; wsSendObj(c.ws, ps); }   // only when something changed (plus a 2 s refresh)
                } else {
                    if (c.followUser) followFriend(c);
                    if (!c.spectatingId) {
                        let top = null; for (const t of tanks) if (!top || t.score > top.score) top = t;
                        c.spectatingId = top ? top.id : null;
                    }
                    if (c.spectatingId) wsSendObj(c.ws, ({ type: 'spectate_update', id: c.spectatingId }));
                }
            }
        });
    });
}, 1000 / TICK_RATE);

// ===================== DISCORD BOT =====================

const discordClient = new Client({ 
    intents: [GatewayIntentBits.Guilds] 
});
// ---- discord bot: embed config ----

const EMBED_COLOR = '#5865F2';

// ---- discord bot: database backup ----
const commands = [
    {
        name: 'account',
        description: 'View your game account details, coins, and cosmetics',
    },
    {
        name: 'lobbies',
        description: 'View active game servers and their live leaderboards',
    },
    { name: 'world-regenerate', description: 'ADMIN: regenerate the persistent World Mode terrain' },
    {
        name: 'z-importbackup',
        description: 'Restore the database from a backup zip',
        options: [
            {
                name: 'file',
                description: 'Backup zip exported by the bot',
                type: 11,
                required: true
            }
        ]
    }
];
async function updateLeaderboard() {
    if (!discordClient.isReady()) return;
    try {
        const channel = await discordClient.channels.fetch(LEADERBOARD_CHANNEL_ID);
        if (!channel) return;

        const topUsers = await DB.all(`
            SELECT id, username, high_score 
            FROM users 
            WHERE provider = 'discord' AND high_score > 0 
            ORDER BY high_score DESC 
            LIMIT 10
        `);

        const embed = new EmbedBuilder()
            .setColor('#FFD700')
            .setTitle('🏆 All-Time Highest Scores')
            .setDescription('The top 10 highest scores achieved!')
            .setTimestamp();

        if (topUsers.length === 0) {
            embed.addFields({ name: 'No scores yet!', value: 'Play the game and set a record!' });
        } else {
            let boardText = topUsers.map((u, i) => {
                const rawDiscordId = u.id.replace('discord_', '');
                return `**${i + 1}.** <@${rawDiscordId}> - ${Math.floor(u.high_score).toLocaleString()} pts`;
            }).join('\n\n');
            embed.addFields({ name: 'Top 10 Players', value: boardText });
        }

        const msgRecord = "1494846178263568547";        // pinned leaderboard message (bot_config.leaderboard_msg_id is only written as a fallback)
        
        if (msgRecord) {
            try {
                const msg = await channel.messages.fetch(msgRecord);
                await msg.edit({ embeds: [embed] });
                return;
            } catch (err) {
                console.log('could not edit old leaderboard message');
            }
        }

        const newMsg = await channel.send({ embeds: [embed] });
        DB.w("INSERT OR REPLACE INTO bot_config (key, value) VALUES ('leaderboard_msg_id', ?)", newMsg.id);

    } catch (err) {
        console.error('failed to update leaderboard ', err);
    }
}
async function createDatabaseBackup() {
    try {
        if (!discordClient.isReady()) return;

        const channel = await discordClient.channels.fetch(BACKUP_CHANNEL_ID);
        if (!channel) return;

        // the database worker takes a consistent online copy and zips it (no file work on the game thread)
        const { zipPath } = await DB.op('backup', { folder: path.join(__dirname, 'backups') });

        const embed = new EmbedBuilder()
            .setColor(EMBED_COLOR)
            .setTitle('Datasave Created')
            .addFields(
                {
                    name: 'Timestamp',
                    value: `<t:${Math.floor(Date.now() / 1000)}:F>`
                }
            )
            .setTimestamp();

        await channel.send({
            embeds: [embed],
            files: [zipPath]
        });

        await fs.promises.unlink(zipPath).catch(() => {});

        console.log('Backup uploaded successfully');

    } catch (err) {
        console.error('fail backup ', err);
    }
}

// ---- discord bot: client ready ----

discordClient.once('clientReady', async () => {
    try {
        await discordClient.application.commands.set(commands);

        updateLeaderboard();

        createDatabaseBackup();

        setInterval(createDatabaseBackup, BACKUP_INTERVAL);

    } catch (error) {
        console.error('cant register commands', error);
    }
});

// ---- discord bot: interactions ----

discordClient.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;

    if (interaction.commandName === 'world-regenerate') {
        const allowed=(process.env.ADMIN_DISCORD_IDS||'').split(',').map(v=>v.trim()).filter(Boolean);
        if (!allowed.includes(interaction.user.id)) return interaction.reply({content:'Not authorized.',ephemeral:true});
        worldRegenerate();
        return interaction.reply({content:'World regenerated with a new seed. Player progress, levels and balances were preserved; all house ownership was cleared. Connected players were told to reload.',ephemeral:true});
    }

    // ======================
    // ACCOUNT COMMAND
    // ======================

    if (interaction.commandName === 'account') {

        const dbId = `discord_${interaction.user.id}`;

        const user = await Users.load(dbId);

        if (!user) {

            const embed = new EmbedBuilder()
                .setColor(EMBED_COLOR)
                .setDescription(
                    "You don't have a linked game discord account yet!\n\nPlease log in via Discord on the game's web interface first to create your profile."
                )
                .setTimestamp();

            return interaction.reply({
                embeds: [embed],
                ephemeral: true
            });
        }

        const unlockedColors = JSON.parse(
            user.unlocked_colors || '["#ffffff"]'
        );

        const embed = new EmbedBuilder()
            .setColor(user.selected_color || EMBED_COLOR)
            .setTitle(`🎮 ${user.username}'s Profile`)
            .setThumbnail(user.pfp)
            .addFields(
                {
                    name: '🪙 Coins',
                    value: user.coins.toString(),
                    inline: true
                },
                {
                    name: '🏆 High Score',
                    value: Math.floor(user.high_score || 0).toLocaleString(),
                    inline: true
                },
                {
                    name: '🎨 Unlocked Colors',
                    value: unlockedColors.length.toString(),
                    inline: true
                }
            )
            .setFooter({
                text: `Account Provider: ${user.provider}`
            })
            .setTimestamp();

        await interaction.reply({
            embeds: [embed]
        });
    }

    // ======================
    // LOBBIES COMMAND
    // ======================

    if (interaction.commandName === 'lobbies') {

        const embed = new EmbedBuilder()
            .setColor(EMBED_COLOR)
            .setTitle('Active Game Lobbies & Leaderboards')
            .setTimestamp();

        let activeLobbies = 0;

        for (const roomId in rooms) {

            const room = rooms[roomId];

            if (room.status === 'stopped') continue;

            activeLobbies++;

            const topPlayers = room.entities
                .filter(e => ['tank', 'ai'].includes(e.type))
                .sort((a, b) => b.score - a.score)
                .slice(0, 5);

            let leaderboardStr = '';

            if (topPlayers.length === 0) {

                leaderboardStr = '*No players or bots in this lobby.*';

            } else {

                leaderboardStr = topPlayers
                    .map((p, index) => {
                        const icon = '👤';

                        return `**${index + 1}.** ${icon} ${p.name || 'Unnamed'} - ${Math.floor(p.score)} pts`;
                    })
                    .join('\n');
            }

            const humanCount = room.clients.filter(
                c => c.player
            ).length;

            embed.addFields({
                name: `🟢 ${roomId} | Mode: ${room.mode} | Human Players: ${humanCount}`,
                value: leaderboardStr + '\n\u200B',
                inline: false
            });
        }

        if (activeLobbies === 0) {
            embed.setDescription(
                'No active game servers at the moment.'
            );
        }

        await interaction.reply({
            embeds: [embed]
        });
    }

    // ======================
    // IMPORT BACKUP COMMAND
    // ======================

    if (interaction.commandName === 'z-importbackup') {

        if (!interaction.memberPermissions.has('Administrator')) {

            const embed = new EmbedBuilder()
                .setColor(EMBED_COLOR)
                .setDescription(
                    'You do not have permission to run this command.'
                )
                .setTimestamp();

            return interaction.reply({
                embeds: [embed],
                ephemeral: true
            });
        }

        const attachment = interaction.options.getAttachment('file');

        if (!attachment) {

            const embed = new EmbedBuilder()
                .setColor(EMBED_COLOR)
                .setDescription('No file was attached.')
                .setTimestamp();

            return interaction.reply({
                embeds: [embed],
                ephemeral: true
            });
        }

        if (!attachment.name.endsWith('.zip')) {

            const embed = new EmbedBuilder()
                .setColor(EMBED_COLOR)
                .setDescription('You must upload a `.zip` backup file.')
                .setTimestamp();

            return interaction.reply({
                embeds: [embed],
                ephemeral: true
            });
        }

        const loadingEmbed = new EmbedBuilder()
            .setColor(EMBED_COLOR)
            .setDescription('Please wait while the backup is restored...')
            .setTimestamp();

        await interaction.reply({
            embeds: [loadingEmbed],
            ephemeral: true
        });

        try {

            // download here (async I/O); unzip, validate, swap the file and reopen in the database worker
            const dlFolder = path.join(__dirname, 'temp_restore_dl');
            await fs.promises.mkdir(dlFolder, { recursive: true });
            const zipFilePath = path.join(dlFolder, path.basename(attachment.name));
            const response = await fetch(attachment.url);
            await fs.promises.writeFile(zipFilePath, Buffer.from(await response.arrayBuffer()));
            try { await DB.op('restore', { zipPath: zipFilePath, tempFolder: path.join(__dirname, 'temp_restore') }); }
            finally { await fs.promises.rm(dlFolder, { recursive: true, force: true }).catch(() => {}); }
            await reloadAfterRestore();

            const successEmbed = new EmbedBuilder()
                .setColor('#57F287')
                .setTitle('Backup Restored')
                .setDescription(
                    'The live database has been updated successfully.'
                )
                .setTimestamp();

            await interaction.editReply({
                embeds: [successEmbed]
            });

            console.log(
                '[Backup] Database restored successfully'
            );

        } catch (err) {

            console.error(
                'Backup Restore Error',
                err
            );

            const errorEmbed = new EmbedBuilder()
                .setColor('#ED4245')
                .setTitle('Restore Failed')
                .setDescription(
                    `\`\`\`${err.message}\`\`\``
                )
                .setTimestamp();

            await interaction.editReply({
                embeds: [errorEmbed]
            });
        }
    }
});

// ---- discord bot: login ----

function discordLogin() {
if (process.env.DISCORD_BOT_TOKEN) {

    discordClient.login(
        process.env.DISCORD_BOT_TOKEN
    ).catch(err => {

        console.error(
            'login failed',
            err
        );
    });
}
}

// ===================== STARTUP & SHUTDOWN =====================
// Nothing is served until the database worker has the schema ready and the persistent state is in memory.
async function reloadAfterRestore() {
    await Users.reloadAll();
    bannedIps.clear(); for (const r of await DB.all('SELECT ip_hash FROM banned_ips_v2')) bannedIps.add(r.ip_hash);
    houseOwner.clear();
    for (const h of await DB.all('SELECT h.id, h.owner_id, h.purchased_at, u.username FROM world_houses h LEFT JOIN users u ON u.id = h.owner_id WHERE h.owner_id IS NOT NULL'))
        houseOwner.set(h.id, { owner_id: h.owner_id, name: h.username || 'Resident', purchased_at: h.purchased_at || 0 });
    await worldLoadCompanies();
    await loadIcons();
    staffCache.clear();
}
// World Mode keeps ~300 MB of map data in memory for good. If Node's heap limit is not far above that, V8 has to run a
// full garbage collection every few seconds, and every one of them freezes the game loop - the "interrupts every 4-5
// seconds" problem. Warn loudly when the limit is too low (start with `npm start`, or pass the flag yourself).
function checkHeapLimit() {
    const limitMb = Math.round(require('v8').getHeapStatistics().heap_size_limit / 1048576);
    if (limitMb < 1500) console.warn(`[Memory] Node heap limit is only ${limitMb} MB. World Mode needs ~300 MB permanently, so the game will freeze for a moment every few seconds while V8 collects garbage. Start the server with "npm start" (or node --max-old-space-size=2048 server.js; with PM2: pm2 start server.js --node-args="--max-old-space-size=2048").`);
    else console.log(`[Memory] Node heap limit: ${limitMb} MB.`);
}
async function serverStart() {
    const t0 = Date.now();
    checkHeapLimit();
    await waitForHub();
    await DB.op('seedAchievements', { rows: ACH_ROWS, legacy: ACH_LEGACY });
    await loadGameConfig();
    await loadIcons();
    await acLoadConfig(); await acLoadBans();
    for (const r of await DB.all('SELECT ip_hash FROM banned_ips_v2')) bannedIps.add(r.ip_hash);
    await halveSavedBotCounts();
    if (REGION.isHub) { await refundRemovedSkins(); await refundRemovedColors(); }
    for (const [id, mode] of DEFAULT_ROOMS) rooms[id] = new Room(id, mode, { ...(ROOM_DEFAULTS[mode] || {}), ...((await loadLobbyConfig(id)) || {}) });

    // World Mode is built when the first player enters it (and released again when nobody has used it for a while),
    // so a server that is only running arenas doesn't hold its ~300 MB. WORLD_PRELOAD=true builds it at startup.
    if (process.env.WORLD_PRELOAD === 'true') await ensureWorld();
    console.log(`[Startup] Database ready in ${Date.now() - t0} ms${WL ? ' (world built)' : ' (World Mode loads on first use)'}.`);
    if (DEPLOY.discordBot) discordLogin(); else console.log('[Discord] bot not started (local mode – set LOCAL_DISCORD_BOT=true to run it here too)');
    server.listen(DEPLOY.port, DEPLOY.host, () => {
        console.log(`server is live – ${DEPLOY.target} mode on ${DEPLOY.host}:${DEPLOY.port} (${REGION.isHub ? DEPLOY.baseUrl : REGION.publicUrl}) – region ${REGION.name}${REGION.isHub ? ' [hub]' : ''}`);
        regionHeartbeat();
    });
    // Shared data that other regions can change: IP bans, and the accounts of players who are online here (coins
    // earned or spent in another region, an admin's edit). Local changes made while the read was on its way are kept.
    setInterval(async () => {
        try { const rows = await DB.all('SELECT ip_hash FROM banned_ips_v2'); bannedIps.clear(); for (const r of rows) bannedIps.add(r.ip_hash); } catch (e) { }
        const ids = [...Users.map.keys()]; if (!ids.length) return;
        const before = new Map(ids.map(id => [id, (Users.map.get(id) || {}).coins || 0]));
        try {
            for (let i = 0; i < ids.length; i += 200) {
                const part = ids.slice(i, i + 200), rows = await DB.all(`SELECT * FROM users WHERE id IN (${part.map(() => '?').join(',')})`, ...part);
                for (const row of rows) { const r = Users.map.get(row.id); if (!r) continue; const localDelta = (r.coins || 0) - before.get(row.id); Object.assign(r, row); r.coins = (row.coins || 0) + localDelta; }
            }
        } catch (e) { }
    }, REGION.isHub ? 60000 : 20000);
}
serverStart().catch(err => { console.error('[Startup] failed:', err); process.exit(1); });

// On shutdown, queue a final save for everyone in World Mode and wait for the database worker to finish every
// pending write before exiting.
async function serverShutdown(sig) {
    if (shuttingDown) return; shuttingDown = true;
    console.log(`[Shutdown] ${sig}: saving and flushing the database${REGION.isHub ? '' : ' (to the hub)'}…`);
    try { for (const c of [...worldClients]) { try { worldSave(c); } catch (e) { } } await Promise.race([DB.barrier(), new Promise(r => setTimeout(r, 8000))]); }
    catch (err) { console.error('[Shutdown]', err.message); }
    process.exit(0);
}
process.on('SIGTERM', () => serverShutdown('SIGTERM'));
process.on('SIGINT', () => serverShutdown('SIGINT'));
