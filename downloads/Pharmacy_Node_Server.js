/**
 * Pharmacy Financial System - Standalone Node.js Local Sync Server
 * Run with: node Pharmacy_Node_Server.js
 * Compatible with Vercel HTTPS hosting & Local LAN browsers (Port 8080)
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");

const PORT = Number(process.env.PORT) || 8080;
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, "PharmacyData");
const DB_FILE = path.join(DATA_DIR, "pharmacy_db.json");
const DB_TMP_FILE = path.join(DATA_DIR, "pharmacy_db.tmp.json");
const DB_BACKUP_FILE = path.join(DATA_DIR, "pharmacy_db.backup.json");
const POS_SESSION_FILE = path.join(DATA_DIR, "pos_sessions.json");
const POS_SESSION_TMP_FILE = path.join(DATA_DIR, "pos_sessions.tmp.json");
const LABEL_RECIPES_FILE = path.join(DATA_DIR, "label_recipes.json");
const LABEL_RECIPES_TMP_FILE = path.join(DATA_DIR, "label_recipes.tmp.json");
const LABEL_RECIPES_BACKUP_FILE = path.join(DATA_DIR, "label_recipes.backup.json");
const LABEL_CATALOG_FILE = path.join(DATA_DIR, "label_catalog.json");
const LABEL_CATALOG_TMP_FILE = path.join(DATA_DIR, "label_catalog.tmp.json");
const ANALYTICS_SNAPSHOT_FILE = path.join(DATA_DIR, "analytics_snapshot.json");
const ANALYTICS_SNAPSHOT_TMP_FILE = path.join(DATA_DIR, "analytics_snapshot.tmp.json");
const ANALYTICS_SNAPSHOT_BACKUP_FILE = path.join(DATA_DIR, "analytics_snapshot.backup.json");
const ANALYTICS_META_FILE = path.join(DATA_DIR, "analytics_snapshot.meta.json");
const ANALYTICS_META_TMP_FILE = path.join(DATA_DIR, "analytics_snapshot.meta.tmp.json");
const ANALYTICS_STATE_FILE = path.join(DATA_DIR, "analytics_state.json");
const ANALYTICS_STATE_TMP_FILE = path.join(DATA_DIR, "analytics_state.tmp.json");
const STOCKTAKE_HUB_FILE = path.join(DATA_DIR, "stocktake_lan_hub.json");
const STOCKTAKE_HUB_TMP_FILE = path.join(DATA_DIR, "stocktake_lan_hub.tmp.json");

function getLanIpv4s() {
    const out = [];
    const nets = os.networkInterfaces();
    for (const k of Object.keys(nets)) {
        for (const n of nets[k] || []) {
            if (n.family === "IPv4" && !n.internal && !String(n.address).startsWith("169.254.")) {
                out.push(n.address);
            }
        }
    }
    return out;
}

const stocktakeHub = {
    sessionId: "",
    roomCode: "",
    title: "",
    branchName: "",
    currencyCode: "SAR",
    blindCount: false,
    catalogSig: "",
    catalogVersion: 0,
    stateVersion: 0,
    eventsSeq: 0,
    sections: [],
    products: [],
    records: {},
    events: [],
    seenEventIds: new Set(),
    phones: new Map(),
    lookupRequests: new Map(),
    lookupResults: new Map(),
};

try {
    if (fs.existsSync(STOCKTAKE_HUB_FILE)) {
        const saved = JSON.parse(fs.readFileSync(STOCKTAKE_HUB_FILE, "utf8"));
        if (saved && typeof saved === "object") {
            stocktakeHub.sessionId = saved.sessionId || "";
            stocktakeHub.roomCode = saved.roomCode || "";
            stocktakeHub.title = saved.title || "";
            stocktakeHub.branchName = saved.branchName || "";
            stocktakeHub.currencyCode = saved.currencyCode || "SAR";
            stocktakeHub.blindCount = Boolean(saved.blindCount);
            stocktakeHub.catalogSig = saved.catalogSig || "";
            stocktakeHub.catalogVersion = Number(saved.catalogVersion) || 0;
            stocktakeHub.stateVersion = Number(saved.stateVersion) || 0;
            stocktakeHub.eventsSeq = Number(saved.eventsSeq) || 0;
            stocktakeHub.sections = Array.isArray(saved.sections) ? saved.sections : [];
            stocktakeHub.products = Array.isArray(saved.products) ? saved.products : [];
            stocktakeHub.records = saved.records && typeof saved.records === "object" ? saved.records : {};
        }
    }
} catch (_) {}

function saveStocktakeHubSnapshot() {
    try {
        const payload = {
            updatedAt: Date.now(),
            sessionId: stocktakeHub.sessionId,
            roomCode: stocktakeHub.roomCode,
            title: stocktakeHub.title,
            branchName: stocktakeHub.branchName,
            currencyCode: stocktakeHub.currencyCode,
            blindCount: stocktakeHub.blindCount,
            catalogSig: stocktakeHub.catalogSig,
            catalogVersion: stocktakeHub.catalogVersion,
            stateVersion: stocktakeHub.stateVersion,
            eventsSeq: stocktakeHub.eventsSeq,
            sections: stocktakeHub.sections,
            products: stocktakeHub.products,
            records: stocktakeHub.records,
        };
        fs.writeFileSync(STOCKTAKE_HUB_TMP_FILE, JSON.stringify(payload), "utf8");
        fs.renameSync(STOCKTAKE_HUB_TMP_FILE, STOCKTAKE_HUB_FILE);
    } catch (_) {}
}

function applyOptimisticStocktakeCommit(productKey, sectionId, mode, qty, lockAfter, unlockFirst) {
    if (!productKey || !sectionId) return;
    if (!stocktakeHub.records[productKey] || typeof stocktakeHub.records[productKey] !== "object") {
        stocktakeHub.records[productKey] = { sc: {}, ls: {}, lk: false };
    }
    const rec = stocktakeHub.records[productKey];
    rec.sc = rec.sc && typeof rec.sc === "object" ? rec.sc : {};
    rec.ls = rec.ls && typeof rec.ls === "object" ? rec.ls : {};
    const prev = Number(rec.sc[sectionId]) || 0;
    let next = mode === "add" ? prev + Number(qty || 0) : Number(qty || 0);
    if (next < 0) next = 0;
    rec.sc[sectionId] = Math.round(next * 1000) / 1000;
    if (lockAfter) rec.ls[sectionId] = true;
    else if (unlockFirst) rec.ls[sectionId] = false;
    rec.u = 1;
}

function touchStocktakePhone(deviceId, deviceName, sectionId, sectionName, addScans) {
    if (!deviceId) return;
    const now = Date.now();
    let ph = stocktakeHub.phones.get(deviceId);
    if (!ph) {
        ph = { deviceId, deviceName: deviceName || "Android Scanner", sectionId: sectionId || "", sectionName: sectionName || "", scanCount: 0, connectedAt: now, lastSeenAt: now, revoked: false, transport: "lan_app" };
        stocktakeHub.phones.set(deviceId, ph);
    }
    if (deviceName) ph.deviceName = deviceName;
    if (sectionId) ph.sectionId = sectionId;
    if (sectionName) ph.sectionName = sectionName;
    ph.lastSeenAt = now;
    if (addScans > 0) ph.scanCount = (Number(ph.scanCount) || 0) + addScans;
}

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

function setCorsAndPnaHeaders(req, res) {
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
    setCorsAndPnaHeaders(req, res);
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
        return {
            exists: true,
            updatedAt: Number(parsed._updatedAt) || fs.statSync(DB_FILE).mtimeMs,
            state: parsed
        };
    } catch (_) {
        if (fs.existsSync(DB_BACKUP_FILE)) {
            try {
                const bp = JSON.parse(fs.readFileSync(DB_BACKUP_FILE, "utf8"));
                return { exists: true, updatedAt: Number(bp.updatedAt) || Date.now(), state: bp.state || bp };
            } catch (__) {}
        }
        return { exists: false, updatedAt: 0, state: null };
    }
}

function writeDatabaseEnvelope(stateObj) {
    const updatedAt = Date.now();
    const cleanState = { ...stateObj, currentUser: null, _updatedAt: updatedAt };
    const serialized = JSON.stringify({ updatedAt, savedAtIso: new Date(updatedAt).toISOString(), state: cleanState }, null, 2);
    if (fs.existsSync(DB_FILE)) {
        try { fs.copyFileSync(DB_FILE, DB_BACKUP_FILE); } catch (_) {}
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
    for (const candidate of [LABEL_RECIPES_FILE, LABEL_RECIPES_BACKUP_FILE]) {
        if (!fs.existsSync(candidate)) continue;
        try {
            const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
            return {
                exists: true,
                updatedAt: Number(parsed.updatedAt) || fs.statSync(candidate).mtimeMs,
                pinnedRecipes: Array.isArray(parsed.pinnedRecipes) ? parsed.pinnedRecipes : [],
                customMedicines: Array.isArray(parsed.customMedicines) ? parsed.customMedicines : [],
                defaultMedicineEdits: parsed.defaultMedicineEdits && typeof parsed.defaultMedicineEdits === "object" && !Array.isArray(parsed.defaultMedicineEdits) ? parsed.defaultMedicineEdits : {},
                printHistory: Array.isArray(parsed.printHistory) ? parsed.printHistory : [],
                pharmacists: Array.isArray(parsed.pharmacists) ? parsed.pharmacists : [],
                settings: parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {}
            };
        } catch (_) {}
    }
    return { exists: false, updatedAt: 0, pinnedRecipes: [], customMedicines: [], defaultMedicineEdits: {}, printHistory: [], pharmacists: [], settings: {} };
}

function writeLabelRecipesEnvelope(payload) {
    const updatedAt = Date.now();
    const out = {
        updatedAt,
        pinnedRecipes: Array.isArray(payload.pinnedRecipes) ? payload.pinnedRecipes : [],
        customMedicines: Array.isArray(payload.customMedicines) ? payload.customMedicines : [],
        defaultMedicineEdits: payload.defaultMedicineEdits && typeof payload.defaultMedicineEdits === "object" && !Array.isArray(payload.defaultMedicineEdits) ? payload.defaultMedicineEdits : {},
        printHistory: Array.isArray(payload.printHistory) ? payload.printHistory : [],
        pharmacists: Array.isArray(payload.pharmacists) ? payload.pharmacists : [],
        settings: payload.settings && typeof payload.settings === "object" ? payload.settings : {}
    };
    if (fs.existsSync(LABEL_RECIPES_FILE)) {
        try { fs.copyFileSync(LABEL_RECIPES_FILE, LABEL_RECIPES_BACKUP_FILE); } catch (_) {}
    }
    fs.writeFileSync(LABEL_RECIPES_TMP_FILE, JSON.stringify(out, null, 2), "utf8");
    fs.renameSync(LABEL_RECIPES_TMP_FILE, LABEL_RECIPES_FILE);
    return updatedAt;
}

function readLabelCatalogEnvelope() {
    if (!fs.existsSync(LABEL_CATALOG_FILE)) {
        return { exists: false, updatedAt: 0, items: [] };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(LABEL_CATALOG_FILE, "utf8"));
        return {
            exists: true,
            updatedAt: Number(parsed.updatedAt) || fs.statSync(LABEL_CATALOG_FILE).mtimeMs,
            items: Array.isArray(parsed.items) ? parsed.items : []
        };
    } catch (_) {
        return { exists: false, updatedAt: 0, items: [] };
    }
}

function writeLabelCatalogEnvelope(payload) {
    const updatedAt = Date.now();
    const out = {
        updatedAt,
        items: Array.isArray(payload.items) ? payload.items : []
    };
    fs.writeFileSync(LABEL_CATALOG_TMP_FILE, JSON.stringify(out), "utf8");
    fs.renameSync(LABEL_CATALOG_TMP_FILE, LABEL_CATALOG_FILE);
    return updatedAt;
}

function readAnalyticsSnapshotMeta() {
    if (fs.existsSync(ANALYTICS_META_FILE)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(ANALYTICS_META_FILE, "utf8"));
            if (parsed && typeof parsed === "object") {
                return { exists: true, ...parsed };
            }
        } catch (_) {}
    }
    if (fs.existsSync(ANALYTICS_SNAPSHOT_FILE)) {
        try {
            return { exists: true, updatedAt: Math.round(fs.statSync(ANALYTICS_SNAPSHOT_FILE).mtimeMs) };
        } catch (_) {}
    }
    return { exists: false, updatedAt: 0 };
}

function readAnalyticsSnapshotEnvelope() {
    for (const candidate of [ANALYTICS_SNAPSHOT_FILE, ANALYTICS_SNAPSHOT_BACKUP_FILE]) {
        if (!fs.existsSync(candidate)) continue;
        try {
            const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
            if (parsed && typeof parsed === "object") {
                return { exists: true, ...parsed, updatedAt: Number(parsed.updatedAt) || Math.round(fs.statSync(candidate).mtimeMs) };
            }
        } catch (_) {}
    }
    return { exists: false, updatedAt: 0, snapshot: null };
}

function writeAnalyticsSnapshotEnvelope(payload) {
    const updatedAt = Date.now();
    const out = { ...payload, updatedAt };
    const meta = {
        updatedAt,
        branchName: payload.branchName || (payload.branch && payload.branch.name) || "",
        periodDays: Number(payload.periodDays) || 90,
        productsCount: Number(payload.productsCount) || (Array.isArray(payload.products) ? payload.products.length : 0),
        dailySalesCount: Number(payload.dailySalesCount) || (Array.isArray(payload.dailyItemSales) ? payload.dailyItemSales.length : 0),
        syncedAtIso: payload.syncedAtIso || new Date(updatedAt).toISOString()
    };
    fs.writeFileSync(ANALYTICS_META_TMP_FILE, JSON.stringify(meta), "utf8");
    fs.renameSync(ANALYTICS_META_TMP_FILE, ANALYTICS_META_FILE);
    if (fs.existsSync(ANALYTICS_SNAPSHOT_FILE)) {
        try { fs.copyFileSync(ANALYTICS_SNAPSHOT_FILE, ANALYTICS_SNAPSHOT_BACKUP_FILE); } catch (_) {}
    }
    fs.writeFileSync(ANALYTICS_SNAPSHOT_TMP_FILE, JSON.stringify(out), "utf8");
    fs.renameSync(ANALYTICS_SNAPSHOT_TMP_FILE, ANALYTICS_SNAPSHOT_FILE);
    return updatedAt;
}

function readAnalyticsStateEnvelope() {
    if (!fs.existsSync(ANALYTICS_STATE_FILE)) {
        return { exists: false, updatedAt: 0, state: {} };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(ANALYTICS_STATE_FILE, "utf8"));
        return { exists: true, updatedAt: Number(parsed.updatedAt) || 0, state: parsed.state || parsed };
    } catch (_) {
        return { exists: false, updatedAt: 0, state: {} };
    }
}

function writeAnalyticsStateEnvelope(payload) {
    const updatedAt = Date.now();
    const out = { updatedAt, state: payload && payload.state ? payload.state : (payload || {}) };
    fs.writeFileSync(ANALYTICS_STATE_TMP_FILE, JSON.stringify(out, null, 2), "utf8");
    fs.renameSync(ANALYTICS_STATE_TMP_FILE, ANALYTICS_STATE_FILE);
    return updatedAt;
}

function readJsonBody(req, callback) {
    let body = "";
    let tooLarge = false;
    req.on("data", chunk => {
        body += chunk;
        if (body.length > 50 * 1024 * 1024) {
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
    setCorsAndPnaHeaders(req, res);
    if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = decodeURIComponent(parsedUrl.pathname);

    if (pathname === "/api/ping" && req.method === "GET") {
        sendJson(req, res, 200, { ok: true, serverId: "pharmacy-unified-server", version: "3.6.0", unified: true, port: PORT, syncPort: PORT, lanPort: PORT, lanIps: getLanIpv4s(), posBridge: true, labelBridge: true, analyticsBridge: true, stocktakeLanBridge: true });
        return;
    }

    if (pathname === "/api/stocktake/ping" && req.method === "GET") {
        sendJson(req, res, 200, {
            ok: true,
            serverId: "pharmacy-unified-server",
            version: "3.6.0",
            unified: true,
            stocktakeLanBridge: true,
            lanPort: PORT,
            lanIps: getLanIpv4s(),
            hasSession: Boolean(stocktakeHub.sessionId),
            sessionId: stocktakeHub.sessionId,
            roomCode: stocktakeHub.roomCode,
            title: stocktakeHub.title,
            branchName: stocktakeHub.branchName,
            catalogVersion: stocktakeHub.catalogVersion,
            stateVersion: stocktakeHub.stateVersion,
            eventsSeq: stocktakeHub.eventsSeq,
            blindCount: stocktakeHub.blindCount,
            productsCount: stocktakeHub.products.length,
        });
        return;
    }

    if (pathname === "/api/stocktake/host-sync" && req.method === "POST") {
        readJsonBody(req, (err, d, status) => {
            if (err || !d || typeof d !== "object") {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: err ? err.message : "Invalid JSON" });
                return;
            }
            const inSessionId = String(d.sessionId || stocktakeHub.sessionId || "");
            if (inSessionId !== stocktakeHub.sessionId) {
                stocktakeHub.sessionId = inSessionId;
                stocktakeHub.events = [];
                stocktakeHub.seenEventIds.clear();
                stocktakeHub.lookupRequests.clear();
                stocktakeHub.lookupResults.clear();
                stocktakeHub.stateVersion += 1;
            }
            if (d.roomCode !== undefined) stocktakeHub.roomCode = String(d.roomCode || "");
            if (d.title !== undefined) stocktakeHub.title = String(d.title || "");
            if (d.branchName !== undefined) stocktakeHub.branchName = String(d.branchName || "");
            if (d.currencyCode !== undefined) stocktakeHub.currencyCode = String(d.currencyCode || "SAR");
            if (typeof d.blindCount === "boolean" && d.blindCount !== stocktakeHub.blindCount) {
                stocktakeHub.blindCount = d.blindCount;
                stocktakeHub.catalogVersion += 1;
                stocktakeHub.stateVersion += 1;
            }
            if (Array.isArray(d.sections)) stocktakeHub.sections = d.sections;
            const inSig = String(d.catalogSig || "");
            let needCatalog = false;
            if (Array.isArray(d.products)) {
                stocktakeHub.products = d.products;
                stocktakeHub.catalogSig = inSig;
                stocktakeHub.catalogVersion += 1;
                stocktakeHub.stateVersion += 1;
            } else if (stocktakeHub.products.length === 0 || (inSig && stocktakeHub.catalogSig !== inSig)) {
                needCatalog = true;
            }
            const ackSeq = d.ackSeq !== undefined ? Number(d.ackSeq) : stocktakeHub.eventsSeq;
            if (d.records && typeof d.records === "object") {
                stocktakeHub.records = d.records;
                for (const ev of stocktakeHub.events) {
                    if (ev.seq > ackSeq && ev.type === "COMMIT_COUNT") {
                        applyOptimisticStocktakeCommit(ev.productKey, ev.sectionId, ev.mode, ev.qty, ev.lock, ev.unlockFirst);
                    }
                }
                stocktakeHub.stateVersion += 1;
            }
            saveStocktakeHubSnapshot();
            sendJson(req, res, 200, {
                ok: true,
                needCatalog,
                catalogVersion: stocktakeHub.catalogVersion,
                stateVersion: stocktakeHub.stateVersion,
                eventsSeq: stocktakeHub.eventsSeq,
                lanPort: PORT,
                lanIps: getLanIpv4s(),
            });
        });
        return;
    }

    if (pathname === "/api/stocktake/bootstrap" && req.method === "GET") {
        const token = parsedUrl.searchParams.get("token") || "";
        const deviceId = parsedUrl.searchParams.get("deviceId") || "";
        const deviceName = parsedUrl.searchParams.get("deviceName") || "Android Scanner";
        const sectionId = parsedUrl.searchParams.get("sectionId") || "";
        const sectionName = parsedUrl.searchParams.get("sectionName") || "";
        if (!stocktakeHub.sessionId) {
            sendJson(req, res, 404, { ok: false, error: "No active stocktake session on PC" });
            return;
        }
        if (stocktakeHub.roomCode && token !== stocktakeHub.roomCode) {
            sendJson(req, res, 401, { ok: false, error: "Invalid pairing code" });
            return;
        }
        if (deviceId) {
            const ph = stocktakeHub.phones.get(deviceId);
            if (ph) ph.revoked = false;
            touchStocktakePhone(deviceId, deviceName, sectionId, sectionName, 0);
        }
        const prods = stocktakeHub.blindCount
            ? stocktakeHub.products.map((p) => ({ ...p, st: 0 }))
            : stocktakeHub.products;
        sendJson(req, res, 200, {
            ok: true,
            sessionId: stocktakeHub.sessionId,
            title: stocktakeHub.title,
            branchName: stocktakeHub.branchName,
            currencyCode: stocktakeHub.currencyCode,
            blindCount: stocktakeHub.blindCount,
            catalogVersion: stocktakeHub.catalogVersion,
            stateVersion: stocktakeHub.stateVersion,
            sections: stocktakeHub.sections,
            products: prods,
            records: stocktakeHub.records,
        });
        return;
    }

    if (pathname === "/api/stocktake/state" && req.method === "GET") {
        const token = parsedUrl.searchParams.get("token") || "";
        const deviceId = parsedUrl.searchParams.get("deviceId") || "";
        const deviceName = parsedUrl.searchParams.get("deviceName") || "";
        const sectionId = parsedUrl.searchParams.get("sectionId") || "";
        const sectionName = parsedUrl.searchParams.get("sectionName") || "";
        const sinceVer = Number(parsedUrl.searchParams.get("sinceVersion") || 0);
        if (stocktakeHub.roomCode && token !== stocktakeHub.roomCode) {
            sendJson(req, res, 401, { ok: false, error: "Invalid pairing code" });
            return;
        }
        const ph = deviceId ? stocktakeHub.phones.get(deviceId) : null;
        if (ph && ph.revoked) {
            sendJson(req, res, 403, { ok: false, revoked: true, error: "Disconnected by PC" });
            return;
        }
        if (deviceId) touchStocktakePhone(deviceId, deviceName, sectionId, sectionName, 0);
        if (sinceVer === stocktakeHub.stateVersion && sinceVer > 0) {
            sendJson(req, res, 200, {
                ok: true,
                unchanged: true,
                sessionId: stocktakeHub.sessionId,
                catalogVersion: stocktakeHub.catalogVersion,
                stateVersion: stocktakeHub.stateVersion,
                blindCount: stocktakeHub.blindCount,
            });
            return;
        }
        sendJson(req, res, 200, {
            ok: true,
            unchanged: false,
            sessionId: stocktakeHub.sessionId,
            catalogVersion: stocktakeHub.catalogVersion,
            stateVersion: stocktakeHub.stateVersion,
            blindCount: stocktakeHub.blindCount,
            sections: stocktakeHub.sections,
            records: stocktakeHub.records,
        });
        return;
    }

    if (pathname === "/api/stocktake/commit" && req.method === "POST") {
        readJsonBody(req, (err, d, status) => {
            if (err || !d || typeof d !== "object") {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: "Invalid JSON" });
                return;
            }
            const token = String(d.token || "");
            const deviceId = String(d.deviceId || "");
            const deviceName = String(d.deviceName || "Android Scanner");
            const eventId = String(d.eventId || `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
            const sectionId = String(d.sectionId || "");
            const sectionName = String(d.sectionName || "");
            if (stocktakeHub.roomCode && token !== stocktakeHub.roomCode) {
                sendJson(req, res, 401, { ok: false, error: "Invalid pairing code" });
                return;
            }
            const ph = deviceId ? stocktakeHub.phones.get(deviceId) : null;
            if (ph && ph.revoked) {
                sendJson(req, res, 403, { ok: false, revoked: true, error: "Disconnected by PC" });
                return;
            }
            if (stocktakeHub.seenEventIds.has(eventId)) {
                touchStocktakePhone(deviceId, deviceName, sectionId, sectionName, 0);
                sendJson(req, res, 200, { ok: true, duplicate: true, seq: stocktakeHub.eventsSeq, eventId, stateVersion: stocktakeHub.stateVersion });
                return;
            }
            stocktakeHub.seenEventIds.add(eventId);
            stocktakeHub.eventsSeq += 1;
            const ev = {
                seq: stocktakeHub.eventsSeq,
                type: "COMMIT_COUNT",
                eventId,
                createdAt: Date.now(),
                deviceId,
                deviceName,
                productKey: String(d.productKey || ""),
                rawCode: String(d.rawCode || ""),
                parsedCode: String(d.parsedCode || ""),
                sectionId,
                mode: String(d.mode || "set"),
                qty: Number(d.qty) || 0,
                lock: Boolean(d.lock),
                unlockFirst: Boolean(d.unlockFirst),
                customName: String(d.customName || ""),
            };
            stocktakeHub.events.push(ev);
            if (stocktakeHub.events.length > 2000) stocktakeHub.events.shift();
            applyOptimisticStocktakeCommit(ev.productKey, ev.sectionId, ev.mode, ev.qty, ev.lock, ev.unlockFirst);
            stocktakeHub.stateVersion += 1;
            touchStocktakePhone(deviceId, deviceName, sectionId, sectionName, 1);
            sendJson(req, res, 200, { ok: true, duplicate: false, seq: stocktakeHub.eventsSeq, eventId, stateVersion: stocktakeHub.stateVersion });
        });
        return;
    }

    if (pathname === "/api/stocktake/create-section" && req.method === "POST") {
        readJsonBody(req, (err, d, status) => {
            if (err || !d || typeof d !== "object") {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: "Invalid JSON" });
                return;
            }
            const token = String(d.token || "");
            const deviceId = String(d.deviceId || "");
            const deviceName = String(d.deviceName || "Android Scanner");
            const name = String(d.name || "").trim();
            if (!name) { sendJson(req, res, 400, { ok: false, error: "Missing section name" }); return; }
            if (stocktakeHub.roomCode && token !== stocktakeHub.roomCode) { sendJson(req, res, 401, { ok: false, error: "Invalid pairing code" }); return; }
            let sec = stocktakeHub.sections.find((s) => String(s.name || "").toLowerCase() === name.toLowerCase());
            if (!sec) {
                sec = { id: `sec_${Date.now()}_${stocktakeHub.sections.length + 1}`, name, createdAt: Date.now(), order: stocktakeHub.sections.length + 1 };
                stocktakeHub.sections.push(sec);
                stocktakeHub.eventsSeq += 1;
                stocktakeHub.events.push({ seq: stocktakeHub.eventsSeq, type: "CREATE_SECTION", eventId: `sec_ev_${stocktakeHub.eventsSeq}`, createdAt: Date.now(), deviceId, deviceName, sectionId: sec.id, name });
                stocktakeHub.stateVersion += 1;
            }
            touchStocktakePhone(deviceId, deviceName, sec.id, name, 0);
            sendJson(req, res, 200, { ok: true, section: sec, stateVersion: stocktakeHub.stateVersion });
        });
        return;
    }

    if (pathname === "/api/stocktake/lookup-request" && req.method === "POST") {
        readJsonBody(req, (err, d) => {
            if (err || !d) { sendJson(req, res, 400, { ok: false, error: "Invalid JSON" }); return; }
            const token = String(d.token || "");
            if (stocktakeHub.roomCode && token !== stocktakeHub.roomCode) { sendJson(req, res, 401, { ok: false, error: "Invalid pairing code" }); return; }
            const requestId = String(d.requestId || `lk_${Date.now()}`);
            stocktakeHub.lookupRequests.set(requestId, { requestId, rawCode: String(d.rawCode || ""), parsedCode: String(d.parsedCode || ""), sectionId: String(d.sectionId || ""), createdAt: Date.now() });
            sendJson(req, res, 200, { ok: true, requestId });
        });
        return;
    }

    if (pathname === "/api/stocktake/lookup-result" && req.method === "GET") {
        const reqId = parsedUrl.searchParams.get("requestId") || "";
        const resObj = stocktakeHub.lookupResults.get(reqId);
        if (resObj) sendJson(req, res, 200, { ok: true, ready: true, result: resObj });
        else sendJson(req, res, 200, { ok: true, ready: false });
        return;
    }

    if (pathname === "/api/stocktake/lookup-respond" && req.method === "POST") {
        readJsonBody(req, (err, d) => {
            if (err || !d) { sendJson(req, res, 400, { ok: false, error: "Invalid JSON" }); return; }
            const reqId = String(d.requestId || "");
            const resObj = d.result && typeof d.result === "object" ? { ...d.result } : { ...d };
            if (stocktakeHub.blindCount) delete resObj.systemStock;
            stocktakeHub.lookupResults.set(reqId, resObj);
            stocktakeHub.lookupRequests.delete(reqId);
            sendJson(req, res, 200, { ok: true });
        });
        return;
    }

    if (pathname === "/api/stocktake/events" && req.method === "GET") {
        const sinceSeq = Number(parsedUrl.searchParams.get("sinceSeq") || 0);
        const now = Date.now();
        const outEvents = stocktakeHub.events.filter((e) => e.seq > sinceSeq);
        const outLookups = [];
        for (const [k, v] of stocktakeHub.lookupRequests.entries()) {
            if (now - v.createdAt > 30000) stocktakeHub.lookupRequests.delete(k);
            else if (!stocktakeHub.lookupResults.has(k)) outLookups.push(v);
        }
        const outPhones = Array.from(stocktakeHub.phones.values()).map((ph) => ({
            ...ph,
            online: !ph.revoked && (now - ph.lastSeenAt < 15000),
        }));
        sendJson(req, res, 200, { ok: true, lastSeq: stocktakeHub.eventsSeq, events: outEvents, pendingLookups: outLookups, phones: outPhones, lanPort: PORT, lanIps: getLanIpv4s() });
        return;
    }

    if (pathname === "/api/stocktake/disconnect-phone" && req.method === "POST") {
        readJsonBody(req, (err, d) => {
            const deviceId = d && d.deviceId ? String(d.deviceId) : "";
            if (deviceId && stocktakeHub.phones.has(deviceId)) {
                stocktakeHub.phones.get(deviceId).revoked = true;
            }
            sendJson(req, res, 200, { ok: true });
        });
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
        if (parsedUrl.searchParams.get("meta") === "1") {
            sendJson(req, res, 200, { ok: true, exists: lbl.exists, updatedAt: lbl.updatedAt });
            return;
        }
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

    if (pathname === "/api/label/catalog" && req.method === "GET") {
        const cat = readLabelCatalogEnvelope();
        if (parsedUrl.searchParams.get("meta") === "1") {
            sendJson(req, res, 200, { ok: true, exists: cat.exists, updatedAt: cat.updatedAt });
            return;
        }
        sendJson(req, res, 200, { ok: true, ...cat });
        return;
    }

    if (pathname === "/api/label/catalog" && req.method === "POST") {
        readJsonBody(req, (err, payload, status) => {
            if (err || !payload || typeof payload !== "object") {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: err ? err.message : "Invalid JSON body" });
                return;
            }
            const updatedAt = writeLabelCatalogEnvelope(payload);
            sendJson(req, res, 200, { ok: true, updatedAt });
        });
        return;
    }

    if (pathname === "/api/analytics/snapshot" && req.method === "GET") {
        if (parsedUrl.searchParams.get("meta") === "1") {
            const meta = readAnalyticsSnapshotMeta();
            sendJson(req, res, 200, { ok: true, ...meta });
            return;
        }
        const snap = readAnalyticsSnapshotEnvelope();
        sendJson(req, res, 200, { ok: true, ...snap });
        return;
    }

    if (pathname === "/api/analytics/snapshot" && req.method === "POST") {
        readJsonBody(req, (err, payload, status) => {
            if (err || !payload || typeof payload !== "object") {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: err ? err.message : "Invalid JSON body" });
                return;
            }
            const updatedAt = writeAnalyticsSnapshotEnvelope(payload);
            sendJson(req, res, 200, { ok: true, updatedAt });
        });
        return;
    }

    if (pathname === "/api/analytics/state" && req.method === "GET") {
        const st = readAnalyticsStateEnvelope();
        if (parsedUrl.searchParams.get("meta") === "1") {
            sendJson(req, res, 200, { ok: true, exists: st.exists, updatedAt: st.updatedAt });
            return;
        }
        sendJson(req, res, 200, { ok: true, ...st });
        return;
    }

    if (pathname === "/api/analytics/state" && req.method === "POST") {
        readJsonBody(req, (err, payload, status) => {
            if (err || !payload || typeof payload !== "object") {
                sendJson(req, res, status === 413 ? 413 : 400, { ok: false, error: err ? err.message : "Invalid JSON body" });
                return;
            }
            const updatedAt = writeAnalyticsStateEnvelope(payload);
            sendJson(req, res, 200, { ok: true, updatedAt });
        });
        return;
    }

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
        req.on("data", chunk => {
            body += chunk;
            if (body.length > 20 * 1024 * 1024) req.destroy();
        });
        req.on("end", () => {
            try {
                const payload = JSON.parse(body || "{}");
                const nextState = payload.state || payload;
                const updatedAt = writeDatabaseEnvelope(nextState);
                sendJson(req, res, 200, { ok: true, updatedAt });
            } catch (err) {
                sendJson(req, res, 500, { ok: false, error: err.message });
            }
        });
        return;
    }

    const srvLogoSvg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64' width='64' height='64'><defs><linearGradient id='sb' x1='0%' y1='0%' x2='100%' y2='100%'><stop offset='0%' stop-color='#0f172a'/><stop offset='55%' stop-color='#1e3a8a'/><stop offset='100%' stop-color='#0284c7'/></linearGradient></defs><rect x='2' y='2' width='60' height='60' rx='15' fill='url(#sb)' stroke='#38bdf8' stroke-width='2'/><path d='M12 22 C8 26, 8 38, 12 42' fill='none' stroke='#38bdf8' stroke-width='2.8' stroke-linecap='round'/><rect x='15' y='15' width='37' height='13' rx='4.5' fill='#f1f5f9'/><circle cx='22.5' cy='21.5' r='3' fill='#10b981'/><rect x='29' y='19.8' width='17' height='3.4' rx='1.7' fill='#1e3a8a' opacity='0.45'/><rect x='15' y='36' width='37' height='13' rx='4.5' fill='#f1f5f9'/><circle cx='22.5' cy='42.5' r='3' fill='#f59e0b'/><rect x='29' y='40.8' width='17' height='3.4' rx='1.7' fill='#1e3a8a' opacity='0.45'/></svg>";
    const srvFavB64 = Buffer.from(srvLogoSvg, "utf8").toString("base64");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html><html lang='ar' dir='rtl'><head><meta charset='UTF-8'><title>Pharmacy Unified Sync Server</title><link rel='icon' type='image/svg+xml' href='data:image/svg+xml;base64,${srvFavB64}'></head><body style='font-family:Segoe UI,Tahoma,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='background:#1e293b;border:2px solid #38bdf8;border-radius:16px;padding:32px;max-width:520px;text-align:center'><div>${srvLogoSvg}</div><h2 style='color:#38bdf8;margin:12px 0 8px'>سيرفر مزامنة الصيدلية الموحّد يعمل بنجاح</h2><p>المنفذ 8080 نشط الآن وجاهز لمزامنة البيانات عبر جميع المتصفحات.</p></div></body></html>`);
});

server.listen(PORT, "0.0.0.0", () => {
    console.log("==============================================================");
    console.log("  Pharmacy Financial System - Node.js Sync Server is ACTIVE!");
    console.log("==============================================================");
    console.log(`  Local Endpoint  : http://localhost:${PORT}`);
    const nets = os.networkInterfaces();
    for (const k of Object.keys(nets)) {
        for (const n of nets[k] || []) {
            if (n.family === "IPv4" && !n.internal) {
                console.log(`  LAN Endpoint    : http://${n.address}:${PORT}`);
            }
        }
    }
    console.log(`  Database File   : ${DB_FILE}`);
    console.log("==============================================================");
});
