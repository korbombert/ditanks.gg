// =====================================================================================================================
// WEBSITE FILES, MINIFIED AND PRE-COMPRESSED
// Every visitor downloads the page, client.js and the favicon. Sent as they are, that was ~1 MB per visit; minified
// and pre-compressed with Brotli at its strongest setting it is ~130 KB. The work (a few seconds of CPU) runs once, at
// startup, on a worker thread, so the game loop never waits. Until it is done the files are served the old way.
//   - JavaScript is minified with terser (top-level names are kept: the anticheat checks that game functions are the
//     ones that were loaded, and HTML onclick="..." handlers call them by name).
//   - HTML is minified conservatively (whitespace and comments; inline CSS / JS too).
//   - Each file is stored as Brotli (quality 11), gzip (level 9) and plain, and sent in the best one the browser takes.
//   - Scripts and images that index.html links to get ?v=<hash> added, so browsers can cache them for a year and only
//     download them again after a change. Everything else is revalidated with an ETag (a 304 costs a few bytes).
// MINIFY=off turns minifying off (files are still compressed). If minifying a file fails, its original is used.
// =====================================================================================================================
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const zlib = require('zlib');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const hashOf = buf => crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 12);

if (!isMainThread && workerData && workerData.role === 'assets') {
    (async () => {
        const { files, minify, htmlInject } = workerData;
        let terser = null, htmlMin = null;
        if (minify) {
            try { terser = require('terser'); } catch (e) { }
            try { htmlMin = require('html-minifier-terser'); } catch (e) { }
        }
        const out = {}, versions = {};
        const br = b => zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length } });
        const gz = b => zlib.gzipSync(b, { level: 9 });
        const compressible = t => /^(text\/|application\/(javascript|json|xml)|image\/svg)/.test(t);
        // HTML last: it links to the others and needs their version hashes
        const order = files.slice().sort((a, b) => (a.type.startsWith('text/html') ? 1 : 0) - (b.type.startsWith('text/html') ? 1 : 0));
        for (const f of order) {
            try {
                let body = fs.readFileSync(f.file);
                const before = body.length;
                if (f.type.startsWith('application/javascript') && terser) {
                    try {
                        const r = await terser.minify(body.toString('utf8'), { compress: { passes: 2 }, mangle: true, toplevel: false, format: { comments: false } });
                        if (r && r.code) body = Buffer.from(r.code);
                    } catch (e) { parentPort.postMessage({ log: `[Assets] could not minify ${f.route} (${e.message}) – sending it as it is` }); }
                }
                if (f.type.startsWith('text/html')) {
                    let html = body.toString('utf8');
                    if (f.route === '/index.html') {
                        html = html.replace(/(<(?:script|link|img)\b[^>]*?\s(?:src|href)=")(\/[^"?#]+\.(?:js|png|ico|css|svg|webp))(")/g,
                            (m, a, url, b) => versions[url] ? `${a}${url}?v=${versions[url]}${b}` : m);
                        if (htmlInject) html = html.replace(/<\/head>/i, htmlInject + '\n</head>');
                    }
                    if (htmlMin) {
                        try {
                            html = await htmlMin.minify(html, { collapseWhitespace: true, conservativeCollapse: true, removeComments: true, minifyCSS: true, minifyJS: true, keepClosingSlash: true });
                        } catch (e) { parentPort.postMessage({ log: `[Assets] could not minify ${f.route} (${e.message}) – sending it as it is` }); }
                    }
                    body = Buffer.from(html);
                }
                const etag = '"' + hashOf(body) + '"';
                versions[f.route] = etag.slice(1, -1);
                const entry = { route: f.route, type: f.type, etag, raw: body, before, internal: !!f.internal };
                if (compressible(f.type)) { entry.br = br(body); entry.gz = gz(body); }
                out[f.route] = entry;
            } catch (e) { parentPort.postMessage({ log: `[Assets] skipped ${f.route}: ${e.message}` }); }
        }
        parentPort.postMessage({ done: out });
    })().catch(e => parentPort.postMessage({ log: '[Assets] failed: ' + e.message, done: {} }));
    return;
}

// ---- main thread ----
// files: [{ route: '/client.js', file: '/abs/path/client.js', type: 'application/javascript; charset=utf-8', internal?: true }, ...]
// opts:  { minify: true, htmlInject: '<script>…</script>' (put before </head> of /index.html) }
function createAssets(files, opts = {}) {
    let table = null;
    const pending = [];
    const w = new Worker(__filename, { workerData: { role: 'assets', files, minify: opts.minify !== false, htmlInject: opts.htmlInject || '' } });
    w.on('message', m => {
        if (m.log) console.log(m.log);
        if (m.done) {
            table = new Map(Object.entries(m.done));
            let a = 0, b = 0, c = 0;
            for (const e of table.values()) { a += e.before; b += (e.br || e.raw).length; c++; }
            console.log(`[Assets] ${c} files ready: ${(a / 1024).toFixed(0)} KB → ${(b / 1024).toFixed(0)} KB sent to a Brotli browser`);
            w.terminate().catch(() => { });
            pending.splice(0).forEach(f => f());
        }
    });
    w.on('error', e => { console.error('[Assets] worker error – serving files uncompressed:', e.message); table = table || new Map(); });

    function pick(req, e) {
        const ae = String(req.headers['accept-encoding'] || '');
        if (e.br && /\bbr\b/.test(ae)) return ['br', e.br];
        if (e.gz && /\bgzip\b/.test(ae)) return ['gzip', e.gz];
        return [null, e.raw];
    }
    // Sends a prepared file. Returns false (and sends nothing) if that file isn't ready, so the caller can fall back.
    function send(req, res, route, status = 200) {
        const e = table && table.get(route);
        if (!e) return false;
        const versioned = typeof req.query === 'object' && req.query && req.query.v && req.query.v === e.etag.slice(1, -1);
        res.setHeader('Content-Type', e.type);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('ETag', e.etag);
        res.setHeader('Cache-Control', versioned ? 'public, max-age=31536000, immutable' : 'no-cache');
        if (status === 200 && req.headers['if-none-match'] === e.etag) { res.statusCode = 304; res.end(); return true; }
        const [enc, body] = pick(req, e);
        if (enc) res.setHeader('Content-Encoding', enc);
        res.setHeader('Content-Length', body.length);
        res.statusCode = status;
        if (req.method === 'HEAD') res.end(); else res.end(body);
        return true;
    }
    function middleware(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        const route = req.path === '/' ? '/index.html' : req.path;
        const e = table && table.get(route);
        if (!e || e.internal) return next();          // internal files (e.g. the admin panel) are only sent by their own guarded routes
        send(req, res, route);
    }
    return { middleware, send, ready: () => !!table, whenReady: f => table ? f() : pending.push(f) };
}

// Every file of a folder (not sub-folders), with its content type.
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8' };
function folderFiles(dir, prefix = '/') {
    try {
        return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isFile() && TYPES[path.extname(d.name).toLowerCase()])
            .map(d => ({ route: prefix + d.name, file: path.join(dir, d.name), type: TYPES[path.extname(d.name).toLowerCase()] }));
    } catch (e) { return []; }
}

module.exports = { createAssets, folderFiles, TYPES };
