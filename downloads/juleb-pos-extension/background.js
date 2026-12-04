const DEFAULT_SETTINGS = {
    serverUrl: "http://127.0.0.1:8080",
    depositAppUrl: "https://deposit-rust-three.vercel.app/",
    autoPromptOpen: true,
    autoPromptClose: true
};

async function getSettings() {
    const data = await chrome.storage.local.get(["pfsSettings"]);
    return { ...DEFAULT_SETTINGS, ...(data.pfsSettings || {}) };
}

async function saveSettings(partial) {
    const current = await getSettings();
    const next = {
        ...current,
        ...partial,
        serverUrl: (partial.serverUrl || current.serverUrl || DEFAULT_SETTINGS.serverUrl).trim().replace(/\/+$/, ""),
        depositAppUrl: (partial.depositAppUrl || current.depositAppUrl || DEFAULT_SETTINGS.depositAppUrl).trim()
    };
    await chrome.storage.local.set({ pfsSettings: next });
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
            allowCustodyFromDrawer: false
        },
        activeMonth,
        carriedOverBalance: 0,
        carriedOverDrawerBalance: 0,
        carriedOverSystemBalance: 0,
        carriedOverCustodyBalance: 0,
        activeCustodyMonth: activeMonth,
        closedCustodyMonths: [],
        reconciliations: [],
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
    try {
        const res = await fetchJsonWithTimeout(`${settings.serverUrl}/api/ping`, {}, 2000);
        return { ok: Boolean(res.ok && res.data && res.data.ok), serverUrl: settings.serverUrl, data: res.data };
    } catch (err) {
        return { ok: false, serverUrl: settings.serverUrl, error: err.message };
    }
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
    } else {
        await chrome.storage.local.set({ pfsActivePosSession: activeSession });
    }

    const effectiveState = state || createFreshDefaultState();
    const shiftCtx = computeShiftCashContext(effectiveState, dateStr, timeStr);
    const monthId = dateStr.substring(0, 7);

    return {
        ok: true,
        serverOnline,
        serverUrl: settings.serverUrl,
        depositAppUrl: settings.depositAppUrl,
        autoPromptOpen: settings.autoPromptOpen !== false,
        autoPromptClose: settings.autoPromptClose !== false,
        activeSession,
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
    const sessionRecord = {
        id: payload.id || `pos-open-${Date.now()}`,
        posSessionId: payload.posSessionId || null,
        posSessionName: payload.posSessionName || null,
        configId: payload.configId || null,
        cashierName: payload.cashierName || "كاشير جوليب",
        openedAt: payload.openedAt || Date.now(),
        date: payload.date || getLocalDateString(),
        time: payload.time || `${String(new Date().getHours()).padStart(2, "0")}:${String(new Date().getMinutes()).padStart(2, "0")}`,
        openingCash: Number(payload.openingCash) || 0,
        denominations: payload.denominations || {},
        notes: payload.notes || "",
        sourceUrl: payload.sourceUrl || ""
    };

    await chrome.storage.local.set({ pfsActivePosSession: sessionRecord });

    try {
        const res = await fetchJsonWithTimeout(`${settings.serverUrl}/api/pos/session-open`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(sessionRecord)
        }, 3500);
        if (res.ok && res.data && res.data.ok) {
            return { ok: true, savedToServer: true, session: sessionRecord };
        }
        return { ok: false, savedToServer: false, session: sessionRecord, error: (res.data && res.data.error) || `HTTP ${res.status}` };
    } catch (err) {
        return { ok: false, savedToServer: false, session: sessionRecord, error: err.message };
    }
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

    let baselineCash = shiftCtx.prevShiftCash;
    let baselineSource = "deposit-prev-shift";
    if (payload.baselineMode === "opening" && openingCash !== null) {
        baselineCash = openingCash;
        baselineSource = "pos-opening";
    } else if (payload.baselineMode === "zero") {
        baselineCash = 0;
        baselineSource = "zero";
    }

    const todayActualCash = closingCash - baselineCash + shiftCtx.shiftDeposits + shiftCtx.shiftDrawerExpenses;
    const difference = todayActualCash - systemCash;
    let status = "متطابق";
    if (difference > 0.005) status = "زيادة";
    else if (difference < -0.005) status = "عجز";

    const nowMs = Date.now();
    const timestamp = new Date(`${dateStr}T${timeStr}`).getTime() || nowMs;
    const performedBy = payload.cashierName || "جوليب POS";

    const noteParts = [];
    if (payload.posSessionName) noteParts.push(`جلسة جوليب: ${payload.posSessionName}`);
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
            sessionId: payload.posSessionId || null,
            sessionName: payload.posSessionName || null,
            configId: payload.configId || null,
            extractionMethod: payload.extractionMethod || "manual"
        }
    };

    state.reconciliations.push(reconRecord);
    state.posSessions.push({
        id: `pos-sess-${nowMs}`,
        closedAt: nowMs,
        date: dateStr,
        time: timeStr,
        posSessionId: payload.posSessionId || null,
        posSessionName: payload.posSessionName || null,
        configId: payload.configId || null,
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
            default:
                sendResponse({ ok: false, error: `Unknown message type: ${msg.type}` });
        }
    })().catch(err => {
        sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
    });
    return true;
});
