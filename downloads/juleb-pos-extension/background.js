const DEFAULT_SETTINGS = {
    serverUrl: "http://127.0.0.1:8080",
    printServerUrl: "http://127.0.0.1:9123",
    depositAppUrl: "https://deposit-rust-three.vercel.app/",
    labelAppUrl: "https://label.ahesolu.com",
    dataSoluAppUrl: "https://data.ahesolu.com",
    autoPromptOpen: false,
    autoPromptClose: false,
    autoBackgroundSync: false,
    posLockMode: "daily",
    extensionEnabled: true,
    barcodeArabicFix: true,
    themeMode: "system"
};

function updateExtensionActionBadge(enabled) {
    try {
        if (!chrome.action || !chrome.action.setBadgeText) return;
        if (enabled === false) {
            chrome.action.setBadgeText({ text: "OFF" });
            chrome.action.setBadgeBackgroundColor({ color: "#ef4444" });
        } else {
            chrome.action.setBadgeText({ text: "" });
        }
    } catch (_) {}
}

async function broadcastSettingsUpdate(settings) {
    try {
        const tabs = await chrome.tabs.query({
            url: [
                "https://*.juleb.com/*",
                "https://label.ahesolu.com/*",
                "https://data.ahesolu.com/*",
                "http://localhost/*",
                "http://127.0.0.1/*"
            ]
        });
        for (const t of tabs || []) {
            if (!t || !t.id) continue;
            try {
                chrome.tabs.sendMessage(t.id, { type: "PFS_SETTINGS_UPDATED", settings }, () => {
                    void chrome.runtime.lastError;
                });
            } catch (_) {}
        }
    } catch (_) {}
}

async function getSettings() {
    const data = await chrome.storage.local.get(["pfsSettings"]);
    return { ...DEFAULT_SETTINGS, ...(data.pfsSettings || {}) };
}

async function saveSettings(partial) {
    const current = await getSettings();
    const lockMode = ["daily", "shift", "unlimited"].includes(partial.posLockMode)
        ? partial.posLockMode
        : (["daily", "shift", "unlimited"].includes(current.posLockMode) ? current.posLockMode : "daily");
    const themeMode = ["dark", "light", "system"].includes(partial.themeMode)
        ? partial.themeMode
        : (["dark", "light", "system"].includes(current.themeMode) ? current.themeMode : "system");
    const next = {
        ...current,
        ...partial,
        posLockMode: lockMode,
        themeMode,
        extensionEnabled: partial.extensionEnabled !== undefined ? Boolean(partial.extensionEnabled) : current.extensionEnabled !== false,
        barcodeArabicFix: partial.barcodeArabicFix !== undefined ? Boolean(partial.barcodeArabicFix) : current.barcodeArabicFix !== false,
        autoPromptOpen: partial.autoPromptOpen !== undefined ? Boolean(partial.autoPromptOpen) : Boolean(current.autoPromptOpen),
        autoPromptClose: false,
        autoBackgroundSync: partial.autoBackgroundSync !== undefined ? Boolean(partial.autoBackgroundSync) : Boolean(current.autoBackgroundSync),
        serverUrl: (partial.serverUrl || current.serverUrl || DEFAULT_SETTINGS.serverUrl).trim().replace(/\/+$/, ""),
        printServerUrl: (partial.printServerUrl || current.printServerUrl || DEFAULT_SETTINGS.printServerUrl).trim().replace(/\/+$/, ""),
        depositAppUrl: (partial.depositAppUrl || current.depositAppUrl || DEFAULT_SETTINGS.depositAppUrl).trim(),
        labelAppUrl: (partial.labelAppUrl || current.labelAppUrl || DEFAULT_SETTINGS.labelAppUrl).trim(),
        dataSoluAppUrl: (partial.dataSoluAppUrl || current.dataSoluAppUrl || DEFAULT_SETTINGS.dataSoluAppUrl).trim()
    };
    await chrome.storage.local.set({ pfsSettings: next });
    updateExtensionActionBadge(next.extensionEnabled);
    await broadcastSettingsUpdate(next);

    if (partial.posLockMode !== undefined) {
        try {
            const stateRes = await fetchJsonWithTimeout(`${next.serverUrl}/api/state`, {}, 2500);
            if (stateRes.ok && stateRes.data && stateRes.data.ok) {
                const st = stateRes.data.exists && stateRes.data.state
                    ? normalizeState(stateRes.data.state)
                    : createFreshDefaultState();
                st.settings.posLockMode = lockMode;
                st._updatedAt = Date.now();
                st.currentUser = null;
                await fetchJsonWithTimeout(`${next.serverUrl}/api/state`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ state: st })
                }, 3000);
            }
        } catch (_) {}
    }

    return next;
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 3500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
        const text = await res.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch (_) {
            json = null;
        }
        return { ok: res.ok, status: res.status, data: json };
    } finally {
        clearTimeout(timer);
    }
}

function getLocalDateString(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

function getCurrentYearMonthString(d = new Date()) {
    return getLocalDateString(d).substring(0, 7);
}

function createFreshDefaultState() {
    const activeMonth = getCurrentYearMonthString();
    return {
        settings: {
            pharmacyName: "صيدلية الوفاء النموذجية",
            pharmacyLogo: null,
            country: "مصر",
            currencySymbol: "ج.م",
            allowCustodyFromDrawer: false,
            posLockMode: "daily"
        },
        activeMonth,
        carriedOverBalance: 0,
        carriedOverDrawerBalance: 0,
        carriedOverSystemBalance: 0,
        carriedOverCustodyBalance: 0,
        activeCustodyMonth: activeMonth,
        closedCustodyMonths: [],
        reconciliations: [],
        posOpeningCounts: [],
        deposits: [],
        closedMonths: [],
        custodyReceived: [],
        expenses: [],
        employees: [],
        posSessions: [],
        users: [{ id: "user-admin", username: "admin", password: "123", role: "admin" }],
        activityLogs: [],
        theme: "dark",
        currentUser: null,
        _adminAccountMigrated: true
    };
}

function normalizeState(targetState) {
    if (!targetState || typeof targetState !== "object") return createFreshDefaultState();
    if (!Array.isArray(targetState.closedMonths)) targetState.closedMonths = [];
    targetState.closedMonths.forEach(m => {
        if (m.startingSystemBalance === undefined) {
            m.startingSystemBalance = m.startingBalance !== undefined ? m.startingBalance : 0;
        }
        if (m.remainingSystemBalance === undefined) {
            m.remainingSystemBalance = m.remainingBalance !== undefined ? m.remainingBalance : 0;
        }
    });
    if (!Array.isArray(targetState.reconciliations)) targetState.reconciliations = [];
    if (!Array.isArray(targetState.posOpeningCounts)) targetState.posOpeningCounts = [];
    if (!Array.isArray(targetState.deposits)) targetState.deposits = [];
    if (!Array.isArray(targetState.custodyReceived)) targetState.custodyReceived = [];
    if (!Array.isArray(targetState.expenses)) targetState.expenses = [];
    if (!Array.isArray(targetState.employees)) targetState.employees = [];
    if (!Array.isArray(targetState.posSessions)) targetState.posSessions = [];
    if (!Array.isArray(targetState.activityLogs)) targetState.activityLogs = [];
    if (targetState.carriedOverBalance === undefined) targetState.carriedOverBalance = 0;
    if (targetState.carriedOverDrawerBalance === undefined) {
        targetState.carriedOverDrawerBalance = targetState.carriedOverBalance || 0;
    }
    if (targetState.carriedOverSystemBalance === undefined) {
        targetState.carriedOverSystemBalance = targetState.carriedOverBalance || 0;
    }
    if (targetState.carriedOverCustodyBalance === undefined) targetState.carriedOverCustodyBalance = 0;
    if (!targetState.activeMonth) targetState.activeMonth = getCurrentYearMonthString();
    if (!targetState.activeCustodyMonth) targetState.activeCustodyMonth = targetState.activeMonth;
    if (!Array.isArray(targetState.closedCustodyMonths)) targetState.closedCustodyMonths = [];
    if (!targetState.settings) targetState.settings = {};
    if (!targetState.settings.pharmacyName) targetState.settings.pharmacyName = "صيدلية الوفاء النموذجية";
    if (!targetState.settings.currencySymbol) targetState.settings.currencySymbol = "ج.م";
    if (!["daily", "shift", "unlimited"].includes(targetState.settings.posLockMode)) {
        targetState.settings.posLockMode = "daily";
    }
    if (!Array.isArray(targetState.users) || targetState.users.length === 0) {
        targetState.users = [{ id: "user-admin", username: "admin", password: "123", role: "admin" }];
    }
    return targetState;
}

function getRecordOrderTime(rec, prefix) {
    if (!rec) return 0;
    if (rec.createdAt) return Number(rec.createdAt);
    if (rec.id && typeof rec.id === "string" && rec.id.startsWith(prefix)) {
        const parsed = parseFloat(rec.id.replace(prefix, ""));
        if (!isNaN(parsed) && parsed > 0) return parsed;
    }
    if (rec.timestamp) return Number(rec.timestamp);
    if (rec.date) {
        const timePart = rec.time || "00:00";
        return new Date(`${rec.date}T${timePart}`).getTime() || 0;
    }
    return 0;
}

function getClosedMonthCutoff(closedEntry, mId) {
    if (!closedEntry) return null;
    if (closedEntry.cutoffDate) return closedEntry.cutoffDate;
    if (closedEntry.closeDate && typeof closedEntry.closeDate === "string") {
        const isoDate = closedEntry.closeDate.substring(0, 10);
        if (isoDate.startsWith(mId)) return isoDate;
    }
    return null;
}

function isDrawerPaidExpense(exp) {
    return Boolean(exp && exp.paymentSource === "drawer");
}

function isCashMonthClosed(state, monthId) {
    if (!monthId || !state || !Array.isArray(state.closedMonths)) return false;
    return state.closedMonths.some(m => m.monthId === monthId);
}

function computeCashLedger(state) {
    const monthIds = new Set();
    if (state.activeMonth) monthIds.add(state.activeMonth);
    (state.closedMonths || []).forEach(m => { if (m.monthId) monthIds.add(m.monthId); });
    (state.reconciliations || []).forEach(r => { if (r.monthId) monthIds.add(r.monthId); });
    (state.deposits || []).forEach(d => { if (d.monthId) monthIds.add(d.monthId); });
    (state.expenses || []).forEach(e => {
        if (isDrawerPaidExpense(e) && e.date) monthIds.add(e.date.substring(0, 7));
    });

    const sortedMonths = Array.from(monthIds).sort((a, b) => a.localeCompare(b));
    const ledger = {};

    let carryPostRecons = [];
    let carryPostDeposits = [];
    let carryPostDrawerExp = [];

    sortedMonths.forEach((mId, index) => {
        let startingDrawer = 0;
        let startingSystem = 0;
        const closedEntry = (state.closedMonths || []).find(m => m.monthId === mId) || null;

        if (index === 0) {
            if (closedEntry) {
                startingDrawer = closedEntry.startingBalance !== undefined ? Number(closedEntry.startingBalance) : 0;
                startingSystem = closedEntry.startingSystemBalance !== undefined
                    ? Number(closedEntry.startingSystemBalance)
                    : (closedEntry.startingBalance !== undefined ? Number(closedEntry.startingBalance) : 0);
            } else if (mId === state.activeMonth) {
                startingDrawer = state.carriedOverDrawerBalance !== undefined ? Number(state.carriedOverDrawerBalance) : 0;
                startingSystem = state.carriedOverSystemBalance !== undefined ? Number(state.carriedOverSystemBalance) : 0;
            }
        } else {
            const prevMonthId = sortedMonths[index - 1];
            startingDrawer = ledger[prevMonthId].remainingDrawer;
            startingSystem = ledger[prevMonthId].remainingSystem;
        }

        const cutoff = getClosedMonthCutoff(closedEntry, mId);
        const allMonthRecons = (state.reconciliations || []).filter(r => r.monthId === mId);
        const allMonthDeposits = (state.deposits || []).filter(d => d.monthId === mId);
        const allMonthDrawerExp = (state.expenses || []).filter(e => isDrawerPaidExpense(e) && e.date && e.date.startsWith(mId));

        let ownRecons = allMonthRecons;
        let ownDeposits = allMonthDeposits;
        let ownDrawerExp = allMonthDrawerExp;
        let nextPostRecons = [];
        let nextPostDeposits = [];
        let nextPostDrawerExp = [];

        if (cutoff) {
            ownRecons = allMonthRecons.filter(r => r.date <= cutoff);
            nextPostRecons = allMonthRecons.filter(r => r.date > cutoff);
            ownDeposits = allMonthDeposits.filter(d => d.date <= cutoff);
            nextPostDeposits = allMonthDeposits.filter(d => d.date > cutoff);
            ownDrawerExp = allMonthDrawerExp.filter(e => e.date <= cutoff);
            nextPostDrawerExp = allMonthDrawerExp.filter(e => e.date > cutoff);
        }

        const effectiveRecons = [...carryPostRecons, ...ownRecons];
        const effectiveDeposits = [...carryPostDeposits, ...ownDeposits];
        const effectiveDrawerExp = [...carryPostDrawerExp, ...ownDrawerExp];

        carryPostRecons = nextPostRecons;
        carryPostDeposits = nextPostDeposits;
        carryPostDrawerExp = nextPostDrawerExp;

        const monthDeposits = effectiveDeposits.reduce((sum, d) => sum + Number(d.amount), 0);
        const monthDrawerExpenses = effectiveDrawerExp.reduce((sum, e) => sum + Number(e.totalAmount), 0);
        const monthDrawerCash = effectiveRecons.reduce((sum, r) => sum + Number(r.drawerCash), 0);
        const monthSystemCash = effectiveRecons.reduce((sum, r) => sum + Number(r.systemCash), 0);

        ledger[mId] = {
            monthId: mId,
            startingDrawer,
            startingSystem,
            remainingDrawer: startingDrawer + monthDrawerCash - monthDeposits - monthDrawerExpenses,
            remainingSystem: startingSystem + monthSystemCash - monthDeposits - monthDrawerExpenses,
            effectiveRecons,
            effectiveDeposits,
            effectiveDrawerExp
        };
    });

    return ledger;
}

function computeShiftCashContext(state, dateStr, timeStr = "23:59") {
    const monthId = dateStr.substring(0, 7);
    const ledger = computeCashLedger(state);
    const monthData = ledger[monthId] || {
        startingDrawer: Number(state.carriedOverDrawerBalance) || 0,
        effectiveRecons: [],
        effectiveDeposits: [],
        effectiveDrawerExp: []
    };

    const startingDrawer = monthData.startingDrawer;
    const sourceRecons = monthData.effectiveRecons || (state.reconciliations || []).filter(r => r.monthId === monthId);
    const sourceDeposits = monthData.effectiveDeposits || (state.deposits || []).filter(d => d.monthId === monthId);
    const sourceDrawerExp = monthData.effectiveDrawerExp || (state.expenses || []).filter(e => isDrawerPaidExpense(e) && e.date && e.date.startsWith(monthId));

    const priorRecons = sourceRecons.filter(r => {
        if (r.date < dateStr) return true;
        if (r.date === dateStr) {
            if (timeStr && r.time && timeStr < r.time) return false;
            return true;
        }
        return false;
    });

    priorRecons.sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return getRecordOrderTime(a, "recon-") - getRecordOrderTime(b, "recon-");
    });

    const prevRecon = priorRecons.length > 0 ? priorRecons[priorRecons.length - 1] : null;
    const lastSameDayPriorRecon = [...priorRecons].reverse().find(r => r.date === dateStr) || null;
    const lastPriorOrderTime = lastSameDayPriorRecon ? getRecordOrderTime(lastSameDayPriorRecon, "recon-") : null;
    const sumPriorReconCash = priorRecons.reduce((sum, r) => sum + Number(r.drawerCash), 0);

    let depositsBeforeShift = 0;
    let shiftDeposits = 0;
    sourceDeposits.forEach(d => {
        if (d.date < dateStr) {
            depositsBeforeShift += Number(d.amount);
        } else if (d.date === dateStr) {
            const depOrderTime = getRecordOrderTime(d, "deposit-");
            const hasExplicitOrder = Boolean(d.createdAt || (d.id && d.id.startsWith("deposit-")));
            if (lastSameDayPriorRecon) {
                if (!hasExplicitOrder || depOrderTime <= lastPriorOrderTime) {
                    depositsBeforeShift += Number(d.amount);
                } else {
                    shiftDeposits += Number(d.amount);
                }
            } else {
                shiftDeposits += Number(d.amount);
            }
        }
    });

    let drawerExpBeforeShift = 0;
    let shiftDrawerExpenses = 0;
    sourceDrawerExp.forEach(e => {
        if (e.date < dateStr) {
            drawerExpBeforeShift += Number(e.totalAmount);
        } else if (e.date === dateStr) {
            const expOrderTime = getRecordOrderTime(e, "exp-");
            const hasExplicitOrder = Boolean(e.createdAt || (e.id && e.id.startsWith("exp-")));
            if (lastSameDayPriorRecon) {
                if (!hasExplicitOrder || expOrderTime <= lastPriorOrderTime) {
                    drawerExpBeforeShift += Number(e.totalAmount);
                } else {
                    shiftDrawerExpenses += Number(e.totalAmount);
                }
            } else {
                shiftDrawerExpenses += Number(e.totalAmount);
            }
        }
    });

    const prevShiftCash = startingDrawer + sumPriorReconCash - depositsBeforeShift - drawerExpBeforeShift;
    const hasPriorRecords = priorRecons.length > 0 || startingDrawer !== 0 || depositsBeforeShift !== 0 || drawerExpBeforeShift !== 0;

    return {
        prevShiftCash,
        shiftDeposits,
        shiftDrawerExpenses,
        prevRecon,
        startingDrawer,
        hasPriorRecords
    };
}

async function handlePing() {
    const settings = await getSettings();
    let syncOk = false;
    let printOk = false;
    let syncData = null;
    let printData = null;

    const [rSync, rPrint] = await Promise.allSettled([
        fetchJsonWithTimeout(`${settings.serverUrl}/api/ping`, {}, 2000),
        fetchJsonWithTimeout(`${settings.printServerUrl}/status`, {}, 2000)
    ]);

    if (rSync.status === "fulfilled" && rSync.value.ok && rSync.value.data && rSync.value.data.ok) {
        syncOk = true;
        syncData = rSync.value.data;
    }
    if (rPrint.status === "fulfilled" && rPrint.value.ok && rPrint.value.data && rPrint.value.data.status === "online") {
        printOk = true;
        printData = rPrint.value.data;
    }

    return {
        ok: syncOk,
        printOk,
        serverUrl: settings.serverUrl,
        printServerUrl: settings.printServerUrl,
        data: syncData,
        printer: (printData && printData.config && printData.config.printer) || (syncData && syncData.printer) || ""
    };
}

function normalizeBarcodeKey(code) {
    if (!code) return "";
    const digits = String(code).replace(/\D/g, "");
    if (!digits) return String(code).trim().toLowerCase();
    return digits.replace(/^0+/, "") || digits;
}

function normalizeMedNameKey(name) {
    if (!name) return "";
    return String(name).toLowerCase().replace(/\s+/g, " ").trim();
}

function mergePinnedRecipeLists(existingList = [], incomingList = [], preferIncoming = false) {
    const map = new Map();
    const putRecord = (rec, overwrite) => {
        if (!rec || typeof rec !== "object") return;
        const gtinKey = normalizeBarcodeKey(rec.gtin || rec.barcode);
        const nameKey = normalizeMedNameKey(rec.medicineName || rec.nameEn || rec.nameAr);
        const key = gtinKey ? `g:${gtinKey}` : (nameKey ? `n:${nameKey}` : `id:${rec.id}`);
        if (!map.has(key) || overwrite) {
            map.set(key, rec);
        }
    };
    (Array.isArray(existingList) ? existingList : []).forEach(r => putRecord(r, false));
    (Array.isArray(incomingList) ? incomingList : []).forEach(r => putRecord(r, preferIncoming));
    return Array.from(map.values());
}

function mergeCustomMedicines(existingList = [], incomingList = []) {
    const map = new Map();
    const putMed = (m) => {
        if (!m || typeof m !== "object") return;
        const g = normalizeBarcodeKey(m.gtin || m.barcode);
        const n = normalizeMedNameKey(m.nameEn || m.nameAr || m.name);
        const key = g ? `g:${g}` : `n:${n}`;
        if (key && key !== "n:") map.set(key, m);
    };
    (Array.isArray(existingList) ? existingList : []).forEach(putMed);
    (Array.isArray(incomingList) ? incomingList : []).forEach(putMed);
    return Array.from(map.values());
}

async function readServerLabelData(settings) {
    const baseUrls = [settings.serverUrl, settings.printServerUrl].filter(Boolean);
    let recipesPayload = null;
    let catalogItems = null;
    let serverOnline = false;

    for (const base of baseUrls) {
        try {
            const [recRes, catRes] = await Promise.allSettled([
                fetchJsonWithTimeout(`${base}/api/label/recipes`, {}, 2500),
                fetchJsonWithTimeout(`${base}/api/label/catalog`, {}, 3500)
            ]);
            if (recRes.status === "fulfilled" && recRes.value.ok && recRes.value.data && recRes.value.data.ok) {
                serverOnline = true;
                const d = recRes.value.data;
                recipesPayload = {
                    updatedAt: Number(d.updatedAt) || 0,
                    pinnedRecipes: Array.isArray(d.pinnedRecipes) ? d.pinnedRecipes : [],
                    customMedicines: Array.isArray(d.customMedicines) ? d.customMedicines : [],
                    defaultMedicineEdits: d.defaultMedicineEdits && typeof d.defaultMedicineEdits === "object" && !Array.isArray(d.defaultMedicineEdits) ? d.defaultMedicineEdits : {},
                    printHistory: Array.isArray(d.printHistory) ? d.printHistory : [],
                    pharmacists: Array.isArray(d.pharmacists) ? d.pharmacists : [],
                    settings: d.settings && typeof d.settings === "object" ? d.settings : {}
                };
            }
            if (catRes.status === "fulfilled" && catRes.value.ok && catRes.value.data && catRes.value.data.ok) {
                if (Array.isArray(catRes.value.data.items)) {
                    catalogItems = catRes.value.data.items;
                }
            }
            if (serverOnline) break;
        } catch (_) {}
    }

    if (recipesPayload) {
        await chrome.storage.local.set({ pfsLabelData: recipesPayload });
    }
    if (catalogItems) {
        await chrome.storage.local.set({ pfsLabelCatalog: catalogItems });
    }

    const cached = await chrome.storage.local.get(["pfsLabelData", "pfsLabelCatalog"]);
    const baseData = recipesPayload || cached.pfsLabelData || {
        updatedAt: 0,
        pinnedRecipes: [],
        customMedicines: [],
        defaultMedicineEdits: {},
        printHistory: [],
        pharmacists: [],
        settings: {}
    };
    return {
        serverOnline,
        data: {
            ...baseData,
            medicineCatalog: Array.isArray(catalogItems) ? catalogItems : (Array.isArray(cached.pfsLabelCatalog) ? cached.pfsLabelCatalog : [])
        }
    };
}

async function writeServerLabelData(settings, labelData) {
    const cleanPayload = {
        updatedAt: Number(labelData && labelData.updatedAt) || Date.now(),
        pinnedRecipes: Array.isArray(labelData && labelData.pinnedRecipes) ? labelData.pinnedRecipes : [],
        customMedicines: Array.isArray(labelData && labelData.customMedicines) ? labelData.customMedicines : [],
        defaultMedicineEdits: labelData && labelData.defaultMedicineEdits && typeof labelData.defaultMedicineEdits === "object" && !Array.isArray(labelData.defaultMedicineEdits) ? labelData.defaultMedicineEdits : {},
        printHistory: Array.isArray(labelData && labelData.printHistory) ? labelData.printHistory : [],
        pharmacists: Array.isArray(labelData && labelData.pharmacists) ? labelData.pharmacists : [],
        settings: labelData && labelData.settings && typeof labelData.settings === "object" ? labelData.settings : {}
    };
    await chrome.storage.local.set({ pfsLabelData: cleanPayload });
    const baseUrls = [settings.serverUrl, settings.printServerUrl].filter(Boolean);
    for (const base of baseUrls) {
        try {
            const res = await fetchJsonWithTimeout(`${base}/api/label/recipes`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(cleanPayload)
            }, 3500);
            if (res.ok && res.data && res.data.ok) return true;
        } catch (_) {}
    }
    return false;
}

async function handleSyncLabelData(payload = {}) {
    const settings = await getSettings();
    const current = await readServerLabelData(settings);
    const existing = current.data;

    // Keep recipes created inside Juleb POS and never wipe server pinnedRecipes with an empty list from an unsynced tab
    const julebPinned = (existing.pinnedRecipes || []).filter(r => r && r.source === "juleb-pos");
    const fromLabelPinned = Array.isArray(payload.pinnedRecipes) ? payload.pinnedRecipes : [];
    const mergedPinned = fromLabelPinned.length === 0 && (existing.pinnedRecipes || []).length > 0
        ? existing.pinnedRecipes
        : mergePinnedRecipeLists(fromLabelPinned, julebPinned, false);

    const merged = {
        updatedAt: Date.now(),
        pinnedRecipes: mergedPinned,
        customMedicines: mergeCustomMedicines(existing.customMedicines, payload.customMedicines || []),
        defaultMedicineEdits: { ...(existing.defaultMedicineEdits || {}), ...(payload.defaultMedicineEdits || {}) },
        printHistory: Array.isArray(payload.printHistory) && payload.printHistory.length > 0
            ? payload.printHistory.slice(0, 300)
            : (existing.printHistory || []),
        pharmacists: Array.isArray(payload.pharmacists) && payload.pharmacists.length > 0
            ? payload.pharmacists
            : (existing.pharmacists || []),
        settings: { ...(existing.settings || {}), ...(payload.settings || {}) }
    };

    const savedToServer = await writeServerLabelData(settings, merged);
    return { ok: true, savedToServer, data: { ...merged, medicineCatalog: existing.medicineCatalog || [] } };
}

async function handleGetPrinterStatus() {
    const settings = await getSettings();
    for (const url of [`${settings.printServerUrl}/status`, `${settings.serverUrl}/api/label/status`]) {
        try {
            const res = await fetchJsonWithTimeout(url, {}, 2000);
            if (res.ok && res.data && res.data.status === "online") {
                const cfg = res.data.config || {};
                return {
                    ok: true,
                    printerOnline: true,
                    activePrinter: cfg.printer || "",
                    printers: Array.isArray(cfg.printers) ? cfg.printers : []
                };
            }
        } catch (_) {}
    }
    return { ok: true, printerOnline: false, activePrinter: "", printers: [] };
}

async function handleGetLabelData() {
    const settings = await getSettings();
    const [lbl, printerStatus] = await Promise.all([
        readServerLabelData(settings),
        handleGetPrinterStatus()
    ]);
    return {
        ok: true,
        serverOnline: lbl.serverOnline,
        data: lbl.data,
        printerOnline: printerStatus.printerOnline,
        activePrinter: printerStatus.activePrinter,
        printers: printerStatus.printers,
        labelAppUrl: settings.labelAppUrl
    };
}

async function handleSavePinnedRecipe(recipe = {}) {
    const settings = await getSettings();
    const current = await readServerLabelData(settings);
    const existing = current.data;

    const cleanRecipe = {
        id: recipe.id || Date.now(),
        gtin: recipe.gtin || "",
        barcode: recipe.barcode || "",
        medicineName: recipe.medicineName || "",
        doseForm: recipe.doseForm || "قرص",
        doseQty: recipe.doseQty || "1",
        doseFreq: recipe.doseFreq || "مرتين يومياً",
        doseTiming: recipe.doseTiming || "بعد الأكل",
        doseDuration: recipe.doseDuration || "",
        instructions: recipe.instructions || "",
        warnings: Array.isArray(recipe.warnings) ? recipe.warnings : [],
        pictograms: recipe.pictograms || { morning: true, noon: false, evening: true, bedtime: false },
        expiryDate: recipe.expiryDate || "",
        prescriptionNo: recipe.prescriptionNo || "",
        isPinnedTemplate: true,
        source: "juleb-pos",
        updatedAt: Date.now()
    };

    const mergedPinned = mergePinnedRecipeLists(existing.pinnedRecipes || [], [cleanRecipe], true);

    let customMeds = existing.customMedicines || [];
    if (cleanRecipe.gtin || cleanRecipe.barcode) {
        customMeds = mergeCustomMedicines(customMeds, [{
            id: `juleb_${cleanRecipe.id}`,
            gtin: cleanRecipe.gtin || cleanRecipe.barcode,
            nameAr: "",
            nameEn: cleanRecipe.medicineName,
            form: cleanRecipe.doseForm
        }]);
    }

    const updated = {
        ...existing,
        updatedAt: Date.now(),
        pinnedRecipes: mergedPinned,
        customMedicines: customMeds,
        defaultMedicineEdits: existing.defaultMedicineEdits || {},
        printHistory: existing.printHistory || [],
        pharmacists: existing.pharmacists || [],
        settings: existing.settings || {}
    };

    const savedToServer = await writeServerLabelData(settings, updated);
    return { ok: true, savedToServer, recipe: cleanRecipe, data: { ...updated, medicineCatalog: existing.medicineCatalog || [] } };
}

async function handlePrintLabelImages(payload = {}) {
    const settings = await getSettings();
    const body = JSON.stringify({
        images: Array.isArray(payload.images) ? payload.images : (payload.image ? [payload.image] : []),
        image: payload.image || (Array.isArray(payload.images) ? payload.images[0] : ""),
        width_mm: Number(payload.width_mm) || 101.6,
        height_mm: Number(payload.height_mm) || 50.8,
        printer: payload.printer || undefined
    });

    const targets = [`${settings.printServerUrl}/print_image`, `${settings.serverUrl}/api/label/print_image`];
    let lastErr = "خادم الطباعة غير متصل";
    for (const url of targets) {
        try {
            const res = await fetchJsonWithTimeout(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body
            }, 8000);
            if (res.ok && res.data && res.data.success) {
                return { ok: true, printer: res.data.printer || "", message: res.data.message || "تمت الطباعة" };
            }
            if (res.data && res.data.message) lastErr = res.data.message;
        } catch (err) {
            lastErr = err.message;
        }
    }
    return { ok: false, error: lastErr };
}

async function handleGetPosContext(payload = {}) {
    const settings = await getSettings();
    const now = new Date();
    const dateStr = payload.date || getLocalDateString(now);
    const timeStr = payload.time || `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    let serverOnline = false;
    let activeSession = null;
    let state = null;

    try {
        const [posRes, stateRes] = await Promise.all([
            fetchJsonWithTimeout(`${settings.serverUrl}/api/pos/session`, {}, 2500),
            fetchJsonWithTimeout(`${settings.serverUrl}/api/state`, {}, 3000)
        ]);
        if (posRes.ok && posRes.data && posRes.data.ok) {
            serverOnline = true;
            activeSession = posRes.data.activeSession || null;
        }
        if (stateRes.ok && stateRes.data && stateRes.data.ok) {
            serverOnline = true;
            if (stateRes.data.exists && stateRes.data.state) {
                state = normalizeState(stateRes.data.state);
            }
        }
    } catch (_) {
        serverOnline = false;
    }

    if (!activeSession) {
        const localData = await chrome.storage.local.get(["pfsActivePosSession"]);
        activeSession = localData.pfsActivePosSession || null;
    }

    const effectiveState = state || createFreshDefaultState();
    const openingCounts = Array.isArray(effectiveState.posOpeningCounts) ? effectiveState.posOpeningCounts : [];

    // Reconcile activeSession with deposit's persistent posOpeningCounts (handles delete in deposit!)
    let activeOpening = null;
    if (serverOnline && state) {
        const openCandidates = openingCounts
            .filter(oc => oc && !oc.closedReconId)
            .sort((a, b) => getRecordOrderTime(b, "pos-open-") - getRecordOrderTime(a, "pos-open-"));
        activeOpening = openCandidates[0] || null;

        if (activeSession && activeSession.id) {
            const matchInDb = openingCounts.find(oc => oc && oc.id === activeSession.id);
            if (!matchInDb || matchInDb.closedReconId) {
                activeSession = activeOpening || null;
                if (!activeSession) {
                    await chrome.storage.local.remove(["pfsActivePosSession"]);
                }
            }
        } else if (activeOpening) {
            activeSession = activeOpening;
        }
    } else {
        activeOpening = activeSession;
    }

    if (activeSession) {
        await chrome.storage.local.set({ pfsActivePosSession: activeSession });
    }

    const sortedOpenToday = openingCounts
        .filter(oc => oc && oc.date === dateStr)
        .sort((a, b) => getRecordOrderTime(b, "pos-open-") - getRecordOrderTime(a, "pos-open-"));
    const todayOpeningCount = sortedOpenToday[0] || null;

    const allRecons = Array.isArray(effectiveState.reconciliations) ? effectiveState.reconciliations : [];
    const sortedReconsDesc = [...allRecons].sort((a, b) => {
        if ((b.date || "") !== (a.date || "")) return (b.date || "").localeCompare(a.date || "");
        return getRecordOrderTime(b, "recon-") - getRecordOrderTime(a, "recon-");
    });
    const todayClosingRecon = sortedReconsDesc.find(r => r && r.date === dateStr) || null;
    const latestRecon = sortedReconsDesc[0] || null;

    const reconciledSessionIdsSet = new Set();
    allRecons.forEach(r => {
        const ref = r && r.posSessionRef;
        if (!ref) return;
        if (ref.sessionId) reconciledSessionIdsSet.add(Number(ref.sessionId));
        if (Array.isArray(ref.includedSessionIds)) {
            ref.includedSessionIds.forEach(sid => {
                if (sid) reconciledSessionIdsSet.add(Number(sid));
            });
        }
    });

    const shiftCtx = computeShiftCashContext(effectiveState, dateStr, timeStr);
    const monthId = dateStr.substring(0, 7);
    const posLockMode = (state && state.settings && ["daily", "shift", "unlimited"].includes(state.settings.posLockMode))
        ? state.settings.posLockMode
        : (settings.posLockMode || "daily");

    return {
        ok: true,
        serverOnline,
        serverUrl: settings.serverUrl,
        depositAppUrl: settings.depositAppUrl,
        autoPromptOpen: settings.autoPromptOpen !== false,
        autoPromptClose: settings.autoPromptClose !== false,
        posLockMode,
        activeSession,
        activeOpening,
        todayOpeningCount,
        todayClosingRecon,
        reconciledSessionIds: Array.from(reconciledSessionIdsSet),
        lastReconTimestamp: latestRecon ? (Number(latestRecon.createdAt) || Number(latestRecon.timestamp) || null) : null,
        lastReconDate: latestRecon ? (latestRecon.date || null) : null,
        prevShiftCash: shiftCtx.prevShiftCash,
        shiftDeposits: shiftCtx.shiftDeposits,
        shiftDrawerExpenses: shiftCtx.shiftDrawerExpenses,
        hasPriorRecords: shiftCtx.hasPriorRecords,
        isMonthClosed: isCashMonthClosed(effectiveState, monthId),
        currencySymbol: effectiveState.settings.currencySymbol || "ج.م",
        pharmacyName: effectiveState.settings.pharmacyName || "صيدلية الوفاء النموذجية"
    };
}

async function handleSaveOpeningCount(payload) {
    const settings = await getSettings();
    const now = new Date();
    const nowMs = Date.now();
    const dateStr = payload.date || getLocalDateString(now);
    const timeStr = payload.time || `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const monthId = dateStr.substring(0, 7);
    const openingCash = Number(payload.openingCash) || 0;
    const timestamp = new Date(`${dateStr}T${timeStr}`).getTime() || nowMs;

    const sessionRecord = {
        id: payload.id || `pos-open-${nowMs}`,
        createdAt: nowMs,
        monthId,
        timestamp,
        posSessionId: payload.posSessionId || null,
        posSessionName: payload.posSessionName || null,
        configId: payload.configId || null,
        cashierName: payload.cashierName || "كاشير جوليب",
        openedAt: payload.openedAt || nowMs,
        date: dateStr,
        time: timeStr,
        openingCash,
        expectedCash: openingCash,
        difference: 0,
        status: "متطابق",
        denominations: payload.denominations || {},
        notes: payload.notes || "",
        source: "juleb-pos",
        sourceUrl: payload.sourceUrl || "",
        closedReconId: null
    };

    let savedToDb = false;
    let dbError = null;
    try {
        const stateRes = await fetchJsonWithTimeout(`${settings.serverUrl}/api/state`, {}, 3500);
        if (stateRes.ok && stateRes.data && stateRes.data.ok) {
            const state = stateRes.data.exists && stateRes.data.state
                ? normalizeState(stateRes.data.state)
                : createFreshDefaultState();

            if (isCashMonthClosed(state, monthId)) {
                return { ok: false, error: `عذراً! شهر (${monthId}) مقفّل ومغلق في نظام الصيدلية المالي.` };
            }

            const shiftCtx = computeShiftCashContext(state, dateStr, timeStr);
            const expectedCash = Number(shiftCtx.prevShiftCash) || 0;
            const difference = openingCash - expectedCash;
            let status = "متطابق";
            if (difference > 0.005) status = "زيادة";
            else if (difference < -0.005) status = "عجز";

            sessionRecord.expectedCash = expectedCash;
            sessionRecord.difference = difference;
            sessionRecord.status = status;

            state.posOpeningCounts.push(sessionRecord);
            state.activityLogs.push({
                id: `log-open-${nowMs}`,
                timestamp: nowMs,
                username: sessionRecord.cashierName,
                action: "مطابقة فتح الدرج (جوليب POS)",
                details: `فتح الدرج يوم ${dateStr} ${timeStr}: المتوقع ${expectedCash.toFixed(2)}، المعدود ${openingCash.toFixed(2)}، الفارق ${difference.toFixed(2)} (${status}).`
            });
            delete state._isUntouchedDefault;
            state._updatedAt = nowMs;
            state.currentUser = null;

            const saveRes = await fetchJsonWithTimeout(`${settings.serverUrl}/api/state`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ state })
            }, 4000);
            if (saveRes.ok && saveRes.data && saveRes.data.ok) {
                savedToDb = true;
            } else {
                dbError = (saveRes.data && saveRes.data.error) || `HTTP ${saveRes.status}`;
            }
        }
    } catch (err) {
        dbError = err.message;
    }

    await chrome.storage.local.set({ pfsActivePosSession: sessionRecord });

    let savedToBridge = false;
    try {
        const res = await fetchJsonWithTimeout(`${settings.serverUrl}/api/pos/session-open`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(sessionRecord)
        }, 2500);
        if (res.ok && res.data && res.data.ok) savedToBridge = true;
    } catch (err) {
        if (!dbError) dbError = err.message;
    }

    return {
        ok: savedToDb || savedToBridge,
        savedToServer: savedToDb || savedToBridge,
        savedToDb,
        session: sessionRecord,
        error: dbError
    };
}

async function handleSaveClosingRecon(payload) {
    const settings = await getSettings();
    const now = new Date();
    const dateStr = payload.date || getLocalDateString(now);
    const timeStr = payload.time || `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const monthId = dateStr.substring(0, 7);

    let stateRes;
    try {
        stateRes = await fetchJsonWithTimeout(`${settings.serverUrl}/api/state`, {}, 4000);
    } catch (err) {
        return { ok: false, error: `تعذّر الاتصال بالسيرفر المحلي (${settings.serverUrl}): ${err.message}` };
    }

    if (!stateRes.ok || !stateRes.data || !stateRes.data.ok) {
        return { ok: false, error: "السيرفر المحلي لم يستجب لطلب قراءة قاعدة البيانات." };
    }

    const state = stateRes.data.exists && stateRes.data.state
        ? normalizeState(stateRes.data.state)
        : createFreshDefaultState();

    if (isCashMonthClosed(state, monthId)) {
        return { ok: false, error: `عذراً! شهر (${monthId}) مقفّل ومغلق في نظام الصيدلية المالي. افتح التقفيل أولاً أو سجّل بتاريخ الشهر المفتوح.` };
    }

    const shiftCtx = computeShiftCashContext(state, dateStr, timeStr);
    const closingCash = Number(payload.closingCash) || 0;
    const systemCash = Number(payload.systemCash) || 0;
    const openingCash = payload.openingCash !== undefined && payload.openingCash !== null ? Number(payload.openingCash) : null;

    // Always anchor to deposit's prevShiftCash so deposit's cumulative drawer total equals closingCash!
    const baselineCash = shiftCtx.prevShiftCash;
    const baselineSource = "deposit-prev-shift";

    const todayActualCash = closingCash - baselineCash + shiftCtx.shiftDeposits + shiftCtx.shiftDrawerExpenses;
    const difference = todayActualCash - systemCash;
    let status = "متطابق";
    if (difference > 0.005) status = "زيادة";
    else if (difference < -0.005) status = "عجز";

    const nowMs = Date.now();
    const timestamp = new Date(`${dateStr}T${timeStr}`).getTime() || nowMs;
    const performedBy = payload.cashierName || "جوليب POS";
    const includedSessionIds = Array.isArray(payload.includedSessionIds)
        ? payload.includedSessionIds.map(Number).filter(n => !isNaN(n) && n > 0)
        : (payload.posSessionId ? [Number(payload.posSessionId)] : []);
    const includedSessionsSummary = Array.isArray(payload.includedSessionsSummary)
        ? payload.includedSessionsSummary
        : [];

    const noteParts = [];
    if (includedSessionsSummary.length > 1) {
        const namesPreview = includedSessionsSummary.slice(0, 4).map(s => `${s.name || "POS"}(${s.cashierName || "-"})`).join("، ");
        const extraTxt = includedSessionsSummary.length > 4 ? ` +${includedSessionsSummary.length - 4}` : "";
        noteParts.push(`جلسات جوليب (${includedSessionsSummary.length}): ${namesPreview}${extraTxt}`);
    } else if (payload.posSessionName) {
        noteParts.push(`جلسة جوليب: ${payload.posSessionName}`);
    }
    if (openingCash !== null) noteParts.push(`افتتاحي: ${openingCash.toFixed(2)}`);
    noteParts.push(`إجمالي الدرج عند الغلق: ${closingCash.toFixed(2)}`);
    if (payload.notes) noteParts.push(payload.notes);

    const reconRecord = {
        id: `recon-${nowMs}`,
        createdAt: nowMs,
        monthId,
        date: dateStr,
        time: timeStr,
        timestamp,
        systemCash,
        drawerCash: todayActualCash,
        difference,
        status,
        notes: noteParts.join(" | "),
        performedBy,
        source: "juleb-pos",
        openingCash,
        closingCash,
        baselineCash,
        baselineSource,
        denominations: payload.denominations || {},
        posSessionRef: {
            sessionId: payload.posSessionId || includedSessionIds[0] || null,
            sessionName: payload.posSessionName || null,
            configId: payload.configId || null,
            includedSessionIds,
            includedSessionsSummary,
            extractionMethod: payload.extractionMethod || "manual"
        }
    };

    state.reconciliations.push(reconRecord);
    state.posOpeningCounts.forEach(oc => {
        if (oc && !oc.closedReconId) {
            oc.closedReconId = reconRecord.id;
            oc.closedAt = nowMs;
        }
    });
    state.posSessions.push({
        id: `pos-sess-${nowMs}`,
        closedAt: nowMs,
        date: dateStr,
        time: timeStr,
        posSessionId: payload.posSessionId || includedSessionIds[0] || null,
        posSessionName: payload.posSessionName || null,
        configId: payload.configId || null,
        includedSessionIds,
        includedSessionsSummary,
        cashierName: performedBy,
        openingCash,
        closingCash,
        systemCash,
        shiftCash: todayActualCash,
        difference,
        status,
        denominations: payload.denominations || {}
    });

    state.activityLogs.push({
        id: `log-${nowMs}`,
        timestamp: nowMs,
        username: performedBy,
        action: "تسوية كاش من جوليب POS",
        details: `إغلاق جلسة جوليب (${payload.posSessionName || "POS"}) يوم ${dateStr} ${timeStr}: مبيعات الكاش ${systemCash.toFixed(2)}، كاش الوردية الفعلي ${todayActualCash.toFixed(2)}، الحالة: ${status}.`
    });

    delete state._isUntouchedDefault;
    state._updatedAt = nowMs;
    state.currentUser = null;

    const saveRes = await fetchJsonWithTimeout(`${settings.serverUrl}/api/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state })
    }, 5000);

    if (!saveRes.ok || !saveRes.data || !saveRes.data.ok) {
        return { ok: false, error: (saveRes.data && saveRes.data.error) || "فشل حفظ التسوية في قاعدة البيانات المحلية." };
    }

    await chrome.storage.local.remove(["pfsActivePosSession"]);
    try {
        await fetchJsonWithTimeout(`${settings.serverUrl}/api/pos/session-close`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                closedAt: nowMs,
                reconId: reconRecord.id,
                posSessionId: payload.posSessionId || null,
                closingCash,
                systemCash,
                shiftCash: todayActualCash,
                difference,
                status
            })
        }, 2500);
    } catch (_) {}

    return {
        ok: true,
        recon: reconRecord
    };
}

function compareSemver(a, b) {
    const pa = String(a || "0").replace(/[^0-9.]/g, "").split(".");
    const pb = String(b || "0").replace(/[^0-9.]/g, "").split(".");
    for (let i = 0; i < 3; i++) {
        const va = parseInt(pa[i] || "0", 10) || 0;
        const vb = parseInt(pb[i] || "0", 10) || 0;
        if (va > vb) return 1;
        if (va < vb) return -1;
    }
    return 0;
}

let cachedRemoteManifest = { fetchedAt: 0, data: null };

async function handleCheckServerUpdate(payload = {}) {
    const settings = await getSettings();
    const force = Boolean(payload && payload.force);
    const now = Date.now();

    const ping = await handlePing();
    const syncOnline = Boolean(ping.ok);
    const printOnline = Boolean(ping.printOk);

    let runningVersion = null;
    let legacySyncConflict = false;
    if (syncOnline && ping.data && ping.data.version && ping.data.labelBridge) {
        runningVersion = String(ping.data.version);
    } else if (syncOnline) {
        runningVersion = "1.0.0";
        if (printOnline) legacySyncConflict = true;
    } else if (printOnline) {
        try {
            const st = await fetchJsonWithTimeout(`${settings.printServerUrl}/status`, {}, 1500);
            if (st.ok && st.data) {
                runningVersion = String(st.data.version || (st.data.config && st.data.config.version) || "3.0.0");
            }
        } catch (_) {}
    }

    if (force || !cachedRemoteManifest.data || now - cachedRemoteManifest.fetchedAt > 10 * 60 * 1000) {
        const baseDeposit = settings.depositAppUrl.replace(/\/+$/, "");
        const baseLabel = (settings.labelAppUrl || "https://label.ahesolu.com").replace(/\/+$/, "");
        const baseDataSolu = (settings.dataSoluAppUrl || "https://data.ahesolu.com").replace(/\/+$/, "");
        const [depRes, lblRes, dsRes] = await Promise.allSettled([
            fetchJsonWithTimeout(`${baseDeposit}/downloads/server_version.json?t=${now}`, {}, 3000),
            fetchJsonWithTimeout(`${baseLabel}/downloads/server_version.json?t=${now}`, {}, 3000),
            fetchJsonWithTimeout(`${baseDataSolu}/downloads/server_version.json?t=${now}`, {}, 3000)
        ]);
        let bestManifest = cachedRemoteManifest.data;
        for (const r of [depRes, lblRes, dsRes]) {
            if (r.status === "fulfilled" && r.value.ok && r.value.data && r.value.data.latestVersion) {
                if (!bestManifest || compareSemver(r.value.data.latestVersion, bestManifest.latestVersion) > 0) {
                    bestManifest = r.value.data;
                }
            }
        }
        if (bestManifest) {
            cachedRemoteManifest = { fetchedAt: now, data: bestManifest };
        }
    }

    const manifest = cachedRemoteManifest.data || {
        latestVersion: "3.4.0",
        latestExtensionVersion: "2.4.1",
        downloadUrl: "https://deposit-rust-three.vercel.app/downloads/Pharmacy_Local_Server.bat",
        extensionDownloadUrl: "https://data.ahesolu.com/downloads/Juleb_POS_Extension.zip",
        changelog: ""
    };

    const missingAnalyticsBridge = Boolean(syncOnline && ping.data && !ping.data.analyticsBridge);
    const updateAvailable = Boolean(
        runningVersion !== null && (compareSemver(runningVersion, manifest.latestVersion) < 0 || legacySyncConflict || missingAnalyticsBridge)
    );
    const runningExtensionVersion = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || "2.4.1";
    const latestExtensionVersion = manifest.latestExtensionVersion || "2.4.1";
    const extensionUpdateAvailable = compareSemver(runningExtensionVersion, latestExtensionVersion) < 0;

    return {
        ok: true,
        syncOnline,
        printOnline,
        legacySyncConflict,
        missingAnalyticsBridge,
        analyticsBridge: Boolean(ping.data && ping.data.analyticsBridge),
        runningVersion,
        latestVersion: manifest.latestVersion,
        downloadUrl: manifest.downloadUrl,
        changelog: manifest.changelog || "",
        updateAvailable,
        runningExtensionVersion,
        latestExtensionVersion,
        extensionUpdateAvailable,
        extensionDownloadUrl: manifest.extensionDownloadUrl || `${(settings.dataSoluAppUrl || "https://data.ahesolu.com").replace(/\/+$/, "")}/downloads/Juleb_POS_Extension.zip`
    };
}

async function findJulebTab() {
    const tabs = await chrome.tabs.query({ url: ["https://*.juleb.com/*"] });
    if (!Array.isArray(tabs) || tabs.length === 0) return null;
    const score = (tab) => {
        const u = String(tab.url || "");
        let s = 0;
        if (/\/pos\//i.test(u) || /#action=/i.test(u) || /\/web/i.test(u)) s += 10;
        if (/\/web\/login/i.test(u)) s -= 20;
        if (tab.active) s += 5;
        return s;
    };
    return [...tabs].sort((a, b) => score(b) - score(a))[0] || null;
}

function sendTabMessage(tabId, message) {
    return new Promise((resolve) => {
        try {
            chrome.tabs.sendMessage(tabId, message, (res) => {
                if (chrome.runtime.lastError) {
                    resolve({ ok: false, error: chrome.runtime.lastError.message });
                    return;
                }
                resolve(res || { ok: false });
            });
        } catch (err) {
            resolve({ ok: false, error: err && err.message ? err.message : String(err) });
        }
    });
}

async function handleSaveAnalyticsSnapshot(payload = {}) {
    const settings = await getSettings();
    const nowMs = Date.now();
    const meta = {
        updatedAt: nowMs,
        branchName: payload.branchName || (payload.branch && payload.branch.name) || "",
        periodDays: Number(payload.periodDays) || 90,
        productsCount: Number(payload.productsCount) || (Array.isArray(payload.products) ? payload.products.length : 0),
        dailySalesCount: Number(payload.dailySalesCount) || (Array.isArray(payload.dailyItemSales) ? payload.dailyItemSales.length : 0),
        syncedAtIso: payload.syncedAtIso || new Date(nowMs).toISOString()
    };
    await chrome.storage.local.set({ pfsAnalyticsMeta: meta });

    const bodyObj = {
        ...payload,
        ...meta
    };
    try {
        const res = await fetchJsonWithTimeout(`${settings.serverUrl}/api/analytics/snapshot`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(bodyObj)
        }, 25000);
        if (res.ok && res.data && res.data.ok) {
            return { ok: true, savedToServer: true, updatedAt: res.data.updatedAt || nowMs, meta };
        }
        return { ok: false, savedToServer: false, error: (res.data && res.data.error) || `HTTP ${res.status}`, meta };
    } catch (err) {
        return { ok: false, savedToServer: false, error: err && err.message ? err.message : String(err), meta };
    }
}

async function handleGetAnalyticsSnapshot(payload = {}) {
    const settings = await getSettings();
    const metaOnly = Boolean(payload && payload.metaOnly);
    const url = `${settings.serverUrl}/api/analytics/snapshot${metaOnly ? "?meta=1" : ""}`;
    try {
        const res = await fetchJsonWithTimeout(url, {}, metaOnly ? 2500 : 12000);
        if (res.ok && res.data && res.data.ok) {
            if (metaOnly) {
                return { ok: true, serverOnline: true, exists: Boolean(res.data.exists), updatedAt: Number(res.data.updatedAt) || 0, meta: res.data };
            }
            return { ok: true, serverOnline: true, exists: Boolean(res.data.exists), updatedAt: Number(res.data.updatedAt) || 0, snapshot: res.data.exists ? res.data : null };
        }
    } catch (_) {}
    const local = await chrome.storage.local.get(["pfsAnalyticsMeta"]);
    return {
        ok: true,
        serverOnline: false,
        exists: false,
        updatedAt: (local.pfsAnalyticsMeta && local.pfsAnalyticsMeta.updatedAt) || 0,
        meta: local.pfsAnalyticsMeta || null,
        snapshot: null
    };
}

async function handleRequestJulebAnalyticsSync(payload = {}) {
    const tab = await findJulebTab();
    if (!tab) {
        const cached = await handleGetAnalyticsSnapshot({ metaOnly: false });
        return {
            ok: Boolean(cached && cached.snapshot),
            julebTabOpen: false,
            fromCache: true,
            snapshot: cached ? cached.snapshot : null,
            serverOnline: Boolean(cached && cached.serverOnline),
            error: cached && cached.snapshot ? null : "افتح تبويب جوليب (juleb.com) وسجّل الدخول ثم أعد المحاولة لسحب أحدث بيانات الفرع."
        };
    }

    const tabRes = await sendTabMessage(tab.id, { type: "RUN_ANALYTICS_SYNC", payload });
    if (tabRes && tabRes.ok && tabRes.snapshot) {
        return {
            ok: true,
            julebTabOpen: true,
            savedToServer: Boolean(tabRes.savedToServer),
            snapshot: tabRes.snapshot
        };
    }
    const cached = await handleGetAnalyticsSnapshot({ metaOnly: false });
    return {
        ok: Boolean(cached && cached.snapshot),
        julebTabOpen: true,
        fromCache: Boolean(cached && cached.snapshot),
        snapshot: cached ? cached.snapshot : null,
        error: (tabRes && tabRes.error) || "تعذّر سحب البيانات من تبويب جوليب"
    };
}

async function handleRequestJulebItemCard(payload = {}) {
    const tab = await findJulebTab();
    if (!tab) {
        return {
            ok: false,
            julebTabOpen: false,
            error: "افتح تبويب جوليب أولاً لجلب حركة الصنف التفصيلية المباشرة (الوارد والصادر والرصيد)."
        };
    }
    return await sendTabMessage(tab.id, { type: "FETCH_ITEM_MOVEMENT_CARD", payload });
}

async function handleRequestJulebLookupBarcode(payload = {}) {
    const tab = await findJulebTab();
    if (!tab) {
        return {
            ok: false,
            julebTabOpen: false,
            error: "افتح تبويب جوليب للبحث عن الباركود في كامل الكتالوج."
        };
    }
    return await sendTabMessage(tab.id, { type: "LOOKUP_BARCODE_IN_JULEB", payload });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
        if (!msg || !msg.type) {
            sendResponse({ ok: false, error: "Invalid message" });
            return;
        }
        switch (msg.type) {
            case "PING_SERVER":
                sendResponse(await handlePing());
                break;
            case "GET_POS_CONTEXT":
                sendResponse(await handleGetPosContext(msg.payload || {}));
                break;
            case "SAVE_OPENING_COUNT":
                sendResponse(await handleSaveOpeningCount(msg.payload || {}));
                break;
            case "SAVE_CLOSING_RECON":
                sendResponse(await handleSaveClosingRecon(msg.payload || {}));
                break;
            case "GET_SETTINGS":
                sendResponse({ ok: true, settings: await getSettings() });
                break;
            case "SAVE_SETTINGS":
                sendResponse({ ok: true, settings: await saveSettings(msg.payload || {}) });
                break;
            case "SYNC_LABEL_DATA":
                sendResponse(await handleSyncLabelData(msg.payload || {}));
                break;
            case "GET_LABEL_DATA":
                sendResponse(await handleGetLabelData());
                break;
            case "SAVE_PINNED_RECIPE":
                sendResponse(await handleSavePinnedRecipe(msg.payload || {}));
                break;
            case "PRINT_LABEL_IMAGES":
                sendResponse(await handlePrintLabelImages(msg.payload || {}));
                break;
            case "GET_PRINTER_STATUS":
                sendResponse(await handleGetPrinterStatus());
                break;
            case "CHECK_SERVER_UPDATE":
                sendResponse(await handleCheckServerUpdate(msg.payload || {}));
                break;
            case "SAVE_ANALYTICS_SNAPSHOT":
                sendResponse(await handleSaveAnalyticsSnapshot(msg.payload || {}));
                break;
            case "GET_ANALYTICS_SNAPSHOT":
                sendResponse(await handleGetAnalyticsSnapshot(msg.payload || {}));
                break;
            case "REQUEST_JULEB_ANALYTICS_SYNC":
                sendResponse(await handleRequestJulebAnalyticsSync(msg.payload || {}));
                break;
            case "REQUEST_JULEB_ITEM_CARD":
                sendResponse(await handleRequestJulebItemCard(msg.payload || {}));
                break;
            case "REQUEST_JULEB_LOOKUP_BARCODE":
                sendResponse(await handleRequestJulebLookupBarcode(msg.payload || {}));
                break;
            default:
                sendResponse({ ok: false, error: `Unknown message type: ${msg.type}` });
        }
    })().catch(err => {
        sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
    });
    return true;
});

getSettings().then(s => updateExtensionActionBadge(s.extensionEnabled)).catch(() => {});
if (chrome.runtime && chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(() => {
        getSettings().then(s => updateExtensionActionBadge(s.extensionEnabled)).catch(() => {});
    });
}
if (chrome.runtime && chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(() => {
        getSettings().then(s => updateExtensionActionBadge(s.extensionEnabled)).catch(() => {});
    });
}
