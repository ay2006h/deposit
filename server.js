/**
 * Pharmacy Financial System - Local Shared Server (Zero Dependencies)
 * Unifies data across all browsers (Chrome, Edge, Firefox, etc.) and LAN devices
 * by storing the database on disk at ./data/pharmacy_db.json
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");

const PORT = Number(process.env.PORT) || 8080;
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, "data");
const DB_FILE = path.join(DATA_DIR, "pharmacy_db.json");
const DB_TMP_FILE = path.join(DATA_DIR, "pharmacy_db.tmp.json");
const DB_BACKUP_FILE = path.join(DATA_DIR, "pharmacy_db.backup.json");
const POS_SESSION_FILE = path.join(DATA_DIR, "pos_sessions.json");
const POS_SESSION_TMP_FILE = path.join(DATA_DIR, "pos_sessions.tmp.json");
const LABEL_RECIPES_FILE = path.join(DATA_DIR, "label_recipes.json");
const LABEL_RECIPES_TMP_FILE = path.join(DATA_DIR, "label_recipes.tmp.json");

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon"
};

function setCorsAndCacheHeaders(req, res) {
    const origin = req && req.headers ? req.headers.origin : null;
    if (origin && origin !== "null") {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
    } else {
        res.setHeader("Access-Control-Allow-Origin", "*");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Access-Control-Request-Private-Network");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
}

function sendJson(req, res, statusCode, payload) {
    setCorsAndCacheHeaders(req, res);
    res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(payload));
}

function readDatabaseEnvelope() {
    if (!fs.existsSync(DB_FILE)) {
        return { exists: false, updatedAt: 0, state: null };
    }
    try {
        const raw = fs.readFileSync(DB_FILE, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.state) {
            return {
                exists: true,
                updatedAt: Number(parsed.updatedAt) || fs.statSync(DB_FILE).mtimeMs,
                state: parsed.state
            };
        }
        // Support direct state object if manually placed
        return {
            exists: true,
            updatedAt: Number(parsed._updatedAt) || fs.statSync(DB_FILE).mtimeMs,
            state: parsed
        };
    } catch (err) {
        console.error("[DB READ ERROR]", err.message);
        if (fs.existsSync(DB_BACKUP_FILE)) {
            try {
                const backupRaw = fs.readFileSync(DB_BACKUP_FILE, "utf8");
                const backupParsed = JSON.parse(backupRaw);
                return {
                    exists: true,
                    updatedAt: Number(backupParsed.updatedAt) || Date.now(),
                    state: backupParsed.state || backupParsed
                };
            } catch (_) {}
        }
        return { exists: false, updatedAt: 0, state: null };
    }
}

function writeDatabaseEnvelope(stateObj) {
    const updatedAt = Date.now();
    const cleanState = { ...stateObj, currentUser: null, _updatedAt: updatedAt };
    const envelope = {
        updatedAt,
        savedAtIso: new Date(updatedAt).toISOString(),
        state: cleanState
    };
    const serialized = JSON.stringify(envelope, null, 2);

    if (fs.existsSync(DB_FILE)) {
        try {
            fs.copyFileSync(DB_FILE, DB_BACKUP_FILE);
        } catch (_) {}
    }

    fs.writeFileSync(DB_TMP_FILE, serialized, "utf8");
    fs.renameSync(DB_TMP_FILE, DB_FILE);
    return updatedAt;
}

function readPosSessionEnvelope() {
    if (!fs.existsSync(POS_SESSION_FILE)) {
        return { updatedAt: 0, activeSession: null, lastClosed: null };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(POS_SESSION_FILE, "utf8"));
        return {
            updatedAt: Number(parsed.updatedAt) || 0,
            activeSession: parsed.activeSession || null,
            lastClosed: parsed.lastClosed || null
        };
    } catch (_) {
        return { updatedAt: 0, activeSession: null, lastClosed: null };
    }
}

function writePosSessionEnvelope(activeSession, lastClosed) {
    const updatedAt = Date.now();
    const serialized = JSON.stringify({ updatedAt, activeSession: activeSession || null, lastClosed: lastClosed || null }, null, 2);
    fs.writeFileSync(POS_SESSION_TMP_FILE, serialized, "utf8");
    fs.renameSync(POS_SESSION_TMP_FILE, POS_SESSION_FILE);
    return updatedAt;
}

function readLabelRecipesEnvelope() {
    if (!fs.existsSync(LABEL_RECIPES_FILE)) {
        return { updatedAt: 0, pinnedRecipes: [], customMedicines: [], printHistory: [], settings: {} };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(LABEL_RECIPES_FILE, "utf8"));
        return {
            updatedAt: Number(parsed.updatedAt) || 0,
            pinnedRecipes: Array.isArray(parsed.pinnedRecipes) ? parsed.pinnedRecipes : [],
            customMedicines: Array.isArray(parsed.customMedicines) ? parsed.customMedicines : [],
            printHistory: Array.isArray(parsed.printHistory) ? parsed.printHistory : [],
            settings: parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {}
        };
    } catch (_) {
        return { updatedAt: 0, pinnedRecipes: [], customMedicines: [], printHistory: [], settings: {} };
    }
}

function writeLabelRecipesEnvelope(payload) {
    const updatedAt = Date.now();
    const out = {
        updatedAt,
        pinnedRecipes: Array.isArray(payload.pinnedRecipes) ? payload.pinnedRecipes : [],
        customMedicines: Array.isArray(payload.customMedicines) ? payload.customMedicines : [],
        printHistory: Array.isArray(payload.printHistory) ? payload.printHistory : [],
        settings: payload.settings && typeof payload.settings === "object" ? payload.settings : {}
    };
    fs.writeFileSync(LABEL_RECIPES_TMP_FILE, JSON.stringify(out, null, 2), "utf8");
    fs.renameSync(LABEL_RECIPES_TMP_FILE, LABEL_RECIPES_FILE);
    return updatedAt;
}

function readJsonBody(req, callback) {
    let body = "";
    let tooLarge = false;
    req.on("data", chunk => {
        body += chunk;
        if (body.length > 20 * 1024 * 1024) {
            tooLarge = true;
            req.destroy();
        }
    });
    req.on("end", () => {
        if (tooLarge) {
            callback(new Error("Payload too large"), null, 413);
            return;
        }
        try {
            callback(null, body.trim() ? JSON.parse(body) : {}, 200);
        } catch (err) {
            callback(err, null, 400);
        }
    });
}

const server = http.createServer((req, res) => {
    setCorsAndCacheHeaders(req, res);

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = decodeURIComponent(parsedUrl.pathname);

    if (pathname === "/api/ping" && req.method === "GET") {
        sendJson(req, res, 200, { ok: true, serverId: "pharmacy-unified-server", version: "3.3.1", unified: true, port: PORT, posBridge: true, labelBridge: true });
        return;
    }

    if (pathname === "/api/pos/session" && req.method === "GET") {
        const pos = readPosSessionEnvelope();
        sendJson(req, res, 200, { ok: true, updatedAt: pos.updatedAt, activeSession: pos.activeSession, lastClosed: pos.lastClosed });
        return;
    }

    if (pathname === "/api/pos/session-open" && req.method === "POST") {
        readJsonBody(req, (err, payload, status) => {
            if (err || !payload || typeof payload !== "object") {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: err ? err.message : "Invalid JSON body" });
                return;
            }
            const existing = readPosSessionEnvelope();
            const updatedAt = writePosSessionEnvelope(payload, existing.lastClosed);
            sendJson(req, res, 200, { ok: true, updatedAt });
        });
        return;
    }

    if (pathname === "/api/pos/session-close" && req.method === "POST") {
        readJsonBody(req, (err, payload, status) => {
            if (err) {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: err.message });
                return;
            }
            const lastClosed = payload && Object.keys(payload).length > 0 ? payload : null;
            const updatedAt = writePosSessionEnvelope(null, lastClosed);
            sendJson(req, res, 200, { ok: true, updatedAt });
        });
        return;
    }

    if (pathname === "/api/label/recipes" && req.method === "GET") {
        const lbl = readLabelRecipesEnvelope();
        sendJson(req, res, 200, { ok: true, ...lbl });
        return;
    }

    if (pathname === "/api/label/recipes" && req.method === "POST") {
        readJsonBody(req, (err, payload, status) => {
            if (err || !payload || typeof payload !== "object") {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: err ? err.message : "Invalid JSON body" });
                return;
            }
            const updatedAt = writeLabelRecipesEnvelope(payload);
            sendJson(req, res, 200, { ok: true, updatedAt });
        });
        return;
    }

    // Health & API endpoints
    if (pathname === "/api/state" && req.method === "GET") {
        const db = readDatabaseEnvelope();
        if (parsedUrl.searchParams.get("meta") === "1") {
            sendJson(req, res, 200, { ok: true, exists: db.exists, updatedAt: db.updatedAt });
            return;
        }
        sendJson(req, res, 200, { ok: true, exists: db.exists, updatedAt: db.updatedAt, state: db.state });
        return;
    }

    if (pathname === "/api/state" && req.method === "POST") {
        let body = "";
        let tooLarge = false;
        req.on("data", chunk => {
            body += chunk;
            if (body.length > 20 * 1024 * 1024) {
                tooLarge = true;
                req.destroy();
            }
        });
        req.on("end", () => {
            if (tooLarge) {
                sendJson(req, res, 413, { ok: false, error: "Payload too large" });
                return;
            }
            try {
                const payload = JSON.parse(body || "{}");
                const nextState = payload.state || payload;
                if (!nextState || typeof nextState !== "object") {
                    sendJson(req, res, 400, { ok: false, error: "Invalid state object" });
                    return;
                }
                const updatedAt = writeDatabaseEnvelope(nextState);
                sendJson(req, res, 200, { ok: true, updatedAt });
            } catch (err) {
                console.error("[DB WRITE ERROR]", err.message);
                sendJson(req, res, 500, { ok: false, error: err.message });
            }
        });
        return;
    }

    // Static files serving
    let relPath = pathname === "/" ? "/index.html" : pathname;
    if (relPath === "/favicon.ico" && !fs.existsSync(path.join(ROOT_DIR, "favicon.ico"))) {
        relPath = "/favicon.svg";
    }

    const safeTarget = path.normalize(path.join(ROOT_DIR, relPath));
    if (!safeTarget.startsWith(ROOT_DIR) || safeTarget.startsWith(DATA_DIR)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
    }

    fs.stat(safeTarget, (err, stats) => {
        if (err || !stats.isFile()) {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not Found");
            return;
        }
        const ext = path.extname(safeTarget).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": contentType });
        fs.createReadStream(safeTarget).pipe(res);
    });
});

function getLocalLanIps() {
    const nets = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(nets)) {
        for (const net of nets[name] || []) {
            if (net.family === "IPv4" && !net.internal) {
                ips.push(net.address);
            }
        }
    }
    return ips;
}

server.listen(PORT, "0.0.0.0", () => {
    const lanIps = getLocalLanIps();
    console.log("==========================================================");
    console.log("  Pharmacy Financial System - Shared Local Server Running");
    console.log("==========================================================");
    console.log(`  Local Browser URL : http://localhost:${PORT}`);
    lanIps.forEach(ip => {
        console.log(`  Network (LAN) URL : http://${ip}:${PORT}`);
    });
    console.log(`  Shared Database   : ${DB_FILE}`);
    console.log("  Keep this window open while using the system.");
    console.log("==========================================================");
});
