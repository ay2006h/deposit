/* -------------------------------------------------------------
 * Pharmacy Deposit & Petty Cash Manager - Application Script
 * ------------------------------------------------------------- */

/// Main State Object
let state = {
    settings: {
        pharmacyName: "صيدلية الوفاء النموذجية",
        pharmacyLogo: null, // Base64 data URL
        country: "مصر",
        currencySymbol: "ج.م",
        allowCustodyFromDrawer: false,
        posLockMode: "daily"
    },
    activeMonth: "", // e.g., "2026-06"
    carriedOverBalance: 0, // Carried over from last closed month
    carriedOverDrawerBalance: 0,
    carriedOverSystemBalance: 0,
    carriedOverCustodyBalance: 0,
    activeCustodyMonth: "",
    closedCustodyMonths: [],
    reconciliations: [], // { id, monthId, date, systemCash, drawerCash, difference, status, notes, performedBy }
    posOpeningCounts: [], // { id, monthId, date, time, openingCash, expectedCash, difference, status, cashierName, posSessionName, closedReconId }
    deposits: [], // { id, monthId, date, amount, reference, performedBy }
    closedMonths: [], // { monthId, closeDate, totalDeposits, remainingBalance, startingBalance }
    custodyReceived: [], // { id, date, amount, recipient, performedBy }
    expenses: [], // { id, date, amount, destination, category, taxType, taxValue, taxAmount, totalAmount, paymentSource, notes, performedBy }
    users: [], // { id, username, password, role }
    activityLogs: [], // { id, timestamp, username, action, details }
    theme: "dark",
    currentUser: null
};

// Shared Local Server Synchronization State
const serverSyncState = {
    status: "checking", // "checking" | "connected" | "saving" | "offline"
    lastSyncedAt: 0,
    isSaving: false,
    watchersStarted: false
};

const LOCAL_SYNC_SERVER_URL = "http://127.0.0.1:8080";

function isLocalOrLanHost(hostname) {
    if (!hostname) return false;
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return true;
    return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname);
}

function getSharedServerBaseUrl() {
    const loc = window.location;
    // Served directly by the local sync server (localhost / LAN) -> same origin
    if ((loc.protocol === "http:" || loc.protocol === "https:") && isLocalOrLanHost(loc.hostname) && loc.port === "8080") {
        return loc.origin;
    }
    // Hosted online (Vercel) or opened via file:/// -> talk to the local sync server on this PC
    return LOCAL_SYNC_SERVER_URL;
}

// Manual connection test (used by the guide page "Test connection" button)
window.testLocalSyncServer = async function() {
    const statusEl = document.getElementById("guideServerStatus");
    if (statusEl) {
        statusEl.className = "status-badge status-gray";
        statusEl.textContent = "جاري فحص الاتصال بالسيرفر المحلي...";
    }
    try {
        const res = await fetchWithTimeout(`${getSharedServerBaseUrl()}/api/state?meta=1`, {}, 2500);
        if (res.ok) {
            if (statusEl) {
                statusEl.className = "status-badge status-green";
                statusEl.textContent = "✅ السيرفر المحلي يعمل والمزامنة بين المتصفحات مفعّلة";
            }
            await checkServerForUpdates();
            checkLocalServerVersionUpdate();
            return true;
        }
    } catch (_) {}
    if (statusEl) {
        statusEl.className = "status-badge status-red";
        statusEl.textContent = "❌ السيرفر المحلي غير مُشغّل على هذا الجهاز (المنفذ 8080)";
    }
    updateServerSyncBadge("offline");
    return false;
};

const EXPECTED_SERVER_VERSION = "3.4.0";
const SIBLING_SERVER_VERSION_URL = "https://label.ahesolu.com/downloads/server_version.json";
const DATASOLU_SERVER_VERSION_URL = "https://data.ahesolu.com/downloads/server_version.json";
let _serverUpdateBannerShown = false;
let _lastVersionCheckAt = 0;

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

async function checkLocalServerVersionUpdate(force = false) {
    const now = Date.now();
    if (!force && now - _lastVersionCheckAt < 30000) return;
    _lastVersionCheckAt = now;

    const bannerEl = document.getElementById("serverUpdateBanner");
    const detailsEl = document.getElementById("serverUpdateDetails");
    const dlLinkEl = document.getElementById("serverUpdateDownloadLink");
    if (!bannerEl) return;

    let runningVersion = null;
    let isUnified = false;
    try {
        const pingRes = await fetchWithTimeout(`${getSharedServerBaseUrl()}/api/ping`, {}, 2000);
        if (pingRes.ok) {
            const pingJson = await pingRes.json();
            if (pingJson && pingJson.ok) {
                runningVersion = pingJson.version || "1.0.0";
                isUnified = Boolean(pingJson.unified || pingJson.serverId === "pharmacy-unified-server" || compareSemver(runningVersion, "3.2.0") >= 0);
            }
        }
    } catch (_) {}

    let printUnified = false;
    try {
        const stRes = await fetchWithTimeout("http://127.0.0.1:9123/status", {}, 1200);
        if (stRes.ok) {
            const stJson = await stRes.json();
            if (stJson && stJson.status === "online") {
                printUnified = Boolean(stJson.unified || stJson.serverId === "pharmacy-unified-server");
                if (runningVersion === null) {
                    runningVersion = String(stJson.version || (stJson.config && stJson.config.version) || "3.0.0");
                    isUnified = printUnified;
                }
            }
        }
    } catch (_) {}

    if (runningVersion === null) return;

    let latestVersion = EXPECTED_SERVER_VERSION;
    let downloadUrl = "downloads/Pharmacy_Local_Server.bat";
    const [localManifestRes, siblingManifestRes, dataSoluManifestRes] = await Promise.allSettled([
        fetchWithTimeout(`downloads/server_version.json?t=${now}`, {}, 2500),
        fetchWithTimeout(`${SIBLING_SERVER_VERSION_URL}?t=${now}`, {}, 2500),
        fetchWithTimeout(`${DATASOLU_SERVER_VERSION_URL}?t=${now}`, {}, 2500)
    ]);

    const applyManifest = async (resPromise, isLocal) => {
        if (resPromise.status !== "fulfilled" || !resPromise.value || !resPromise.value.ok) return;
        try {
            const verJson = await resPromise.value.json();
            if (!verJson || !verJson.latestVersion) return;
            const cmp = compareSemver(verJson.latestVersion, latestVersion);
            if (cmp > 0) {
                latestVersion = verJson.latestVersion;
                if (verJson.downloadUrl) downloadUrl = verJson.downloadUrl;
            } else if (cmp === 0 && isLocal) {
                downloadUrl = "downloads/Pharmacy_Local_Server.bat";
            }
        } catch (_) {}
    };

    await applyManifest(localManifestRes, true);
    await applyManifest(siblingManifestRes, false);
    await applyManifest(dataSoluManifestRes, false);

    if (compareSemver(runningVersion, latestVersion) < 0 || !isUnified) {
        if (!window._serverUpdateDismissed) {
            if (detailsEl) {
                if (!isUnified && printUnified) {
                    detailsEl.textContent = `(يوجد سيرفر قديم لا يزال يشغّل المنفذ 8080 بجانب السيرفر الموحّد — نزّل وشغّل Pharmacy_Local_Server.bat v${latestVersion} لإغلاق النسخة القديمة وتوحيد المنفذين تلقائياً)`;
                } else {
                    detailsEl.textContent = !isUnified
                        ? `(الإصدار الحالي على جهازك قديم/غير موحّد: v${runningVersion} ← السيرفر الموحّد الجديد: v${latestVersion})`
                        : `(الإصدار الحالي على جهازك: v${runningVersion} ← الإصدار الجديد: v${latestVersion})`;
                }
            }
            if (dlLinkEl) dlLinkEl.href = downloadUrl;
            bannerEl.style.display = "flex";
        }
        _serverUpdateBannerShown = true;
    } else {
        bannerEl.style.display = "none";
        if (_serverUpdateBannerShown) {
            _serverUpdateBannerShown = false;
            window._serverUpdateDismissed = false;
            if (typeof showToast === "function") {
                showToast(`✅ تم تحديث السيرفر الموحّد بنجاح إلى الإصدار v${runningVersion}`, "success");
            }
        }
    }
}

function updateServerSyncBadge(status, customLabel = null) {
    serverSyncState.status = status;
    const badgeEl = document.getElementById("serverSyncBadge");
    const textEl = document.getElementById("serverSyncText");
    const guideStatusEl = document.getElementById("guideServerStatus");

    if (badgeEl && textEl) {
        badgeEl.classList.remove("sync-connected", "sync-offline", "sync-saving");
        if (status === "connected") {
            badgeEl.classList.add("sync-connected");
            textEl.textContent = customLabel || "متصل بالسيرفر المشترك";
            badgeEl.title = "جميع المتصفحات والأجهزة المتصلة تقرأ وتحفظ نفس البيانات تلقائياً";
        } else if (status === "saving") {
            badgeEl.classList.add("sync-saving");
            textEl.textContent = customLabel || "جاري مزامنة الحفظ...";
        } else if (status === "offline") {
            badgeEl.classList.add("sync-offline");
            textEl.textContent = customLabel || "متصفح منفرد (شغّل السيرفر للمشاركة)";
            badgeEl.title = "اضغط لتحميل وتشغيل سيرفر المزامنة (Pharmacy_Local_Server.bat) لمشاركة نفس البيانات بين جميع المتصفحات";
        } else {
            textEl.textContent = customLabel || "جاري فحص المزامنة...";
        }
    }

    if (guideStatusEl) {
        if (status === "connected") {
            guideStatusEl.className = "status-badge status-green";
            guideStatusEl.textContent = "✅ السيرفر المحلي يعمل والمزامنة بين المتصفحات مفعّلة";
        } else if (status === "saving") {
            guideStatusEl.className = "status-badge status-cyan";
            guideStatusEl.textContent = "⏳ جاري مزامنة الحفظ مع السيرفر المحلي...";
        } else if (status === "offline") {
            guideStatusEl.className = "status-badge status-red";
            guideStatusEl.textContent = "❌ السيرفر المحلي غير مُشغّل على هذا الجهاز (المنفذ 8080)";
        } else {
            guideStatusEl.className = "status-badge status-gray";
            guideStatusEl.textContent = "جاري فحص الاتصال بالسيرفر المحلي...";
        }
    }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 2000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
        return res;
    } finally {
        clearTimeout(timer);
    }
}

function normalizeStateStructure(targetState) {
    if (!targetState || typeof targetState !== "object") return false;
    let mutatedForMigration = false;

    if (!targetState.closedMonths) targetState.closedMonths = [];
    targetState.closedMonths.forEach(m => {
        if (m.startingSystemBalance === undefined) {
            m.startingSystemBalance = m.startingBalance !== undefined ? m.startingBalance : 0;
        }
        if (m.remainingSystemBalance === undefined) {
            m.remainingSystemBalance = m.remainingBalance !== undefined ? m.remainingBalance : 0;
        }
    });
    if (!targetState.custodyReceived) targetState.custodyReceived = [];
    if (!targetState.expenses) targetState.expenses = [];
    if (!targetState.deposits) targetState.deposits = [];
    if (!targetState.reconciliations) targetState.reconciliations = [];
    if (!targetState.employees) targetState.employees = [];
    if (targetState.carriedOverBalance === undefined) targetState.carriedOverBalance = 0;
    if (targetState.carriedOverDrawerBalance === undefined) {
        targetState.carriedOverDrawerBalance = targetState.carriedOverBalance !== undefined ? targetState.carriedOverBalance : 0;
    }
    if (targetState.carriedOverSystemBalance === undefined) {
        targetState.carriedOverSystemBalance = targetState.carriedOverBalance !== undefined ? targetState.carriedOverBalance : 0;
    }
    if (targetState.carriedOverCustodyBalance === undefined) targetState.carriedOverCustodyBalance = 0;

    if (!targetState.activeMonth) {
        targetState.activeMonth = getCurrentYearMonthString();
    }
    if (!targetState.activeCustodyMonth) targetState.activeCustodyMonth = targetState.activeMonth;
    if (!targetState.closedCustodyMonths) targetState.closedCustodyMonths = [];

    if (!targetState.settings) targetState.settings = {};
    if (!targetState.settings.pharmacyName) targetState.settings.pharmacyName = "صيدلية الوفاء النموذجية";
    if (!targetState.settings.country) targetState.settings.country = "مصر";
    if (!targetState.settings.currencySymbol) targetState.settings.currencySymbol = "ج.م";
    targetState.settings.allowCustodyFromDrawer = Boolean(targetState.settings.allowCustodyFromDrawer);
    if (!["daily", "shift", "unlimited"].includes(targetState.settings.posLockMode)) {
        targetState.settings.posLockMode = "daily";
    }

    if (!targetState.activityLogs) targetState.activityLogs = [];
    if (!targetState.posSessions) targetState.posSessions = [];
    if (!Array.isArray(targetState.posOpeningCounts)) targetState.posOpeningCounts = [];
    if (!targetState.theme) targetState.theme = "dark";

    if (!targetState.users || targetState.users.length === 0) {
        targetState.users = [
            { id: "user-admin", username: "admin", password: "123", role: "admin" }
        ];
        targetState._adminAccountMigrated = true;
        mutatedForMigration = true;
    } else if (!targetState._adminAccountMigrated) {
        const oldAdminIdx = targetState.users.findIndex(u => u.username === "ايمن" || u.id === "user-admin");
        const existingAdminIdx = targetState.users.findIndex(u => u.username.toLowerCase() === "admin");
        if (existingAdminIdx !== -1) {
            targetState.users[existingAdminIdx].username = "admin";
            targetState.users[existingAdminIdx].password = "123";
            targetState.users[existingAdminIdx].role = "admin";
            if (oldAdminIdx !== -1 && oldAdminIdx !== existingAdminIdx) {
                targetState.users.splice(oldAdminIdx, 1);
            }
        } else if (oldAdminIdx !== -1) {
            targetState.users[oldAdminIdx].username = "admin";
            targetState.users[oldAdminIdx].password = "123";
            targetState.users[oldAdminIdx].role = "admin";
        } else {
            targetState.users.unshift({ id: "user-admin", username: "admin", password: "123", role: "admin" });
        }
        if (sessionStorage.getItem("pharmacy_session_user") === "ايمن") {
            sessionStorage.setItem("pharmacy_session_user", "admin");
        }
        targetState._adminAccountMigrated = true;
        mutatedForMigration = true;
    }

    return mutatedForMigration;
}

function restoreBrowserSessionUser() {
    const sessionUser = sessionStorage.getItem("pharmacy_session_user");
    if (sessionUser) {
        const userExists = state.users && state.users.find(u => u.username === sessionUser);
        state.currentUser = userExists ? sessionUser : null;
        if (!userExists) sessionStorage.removeItem("pharmacy_session_user");
    } else {
        state.currentUser = null;
    }
}

async function pushStateToServer(keepDefaultFlag = false) {
    serverSyncState.isSaving = true;
    updateServerSyncBadge("saving");
    try {
        const payloadState = { ...state, currentUser: null };
        if (!keepDefaultFlag) {
            delete payloadState._isUntouchedDefault;
        }
        const res = await fetchWithTimeout(`${getSharedServerBaseUrl()}/api/state`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ state: payloadState })
        }, 4000);
        if (res.ok) {
            const data = await res.json();
            if (data && data.ok) {
                serverSyncState.lastSyncedAt = Number(data.updatedAt) || Date.now();
                updateServerSyncBadge("connected");
                return true;
            }
        }
        updateServerSyncBadge("offline");
        return false;
    } catch (_) {
        updateServerSyncBadge("offline");
        return false;
    } finally {
        serverSyncState.isSaving = false;
    }
}

function isAnyFormEditing() {
    const formIds = ["cashReconForm", "depositForm", "custodyReceivedForm", "custodyExpenseForm"];
    for (const fId of formIds) {
        const el = document.getElementById(fId);
        if (el && el._editingId) return true;
    }
    const userIdEl = document.getElementById("userId");
    if (userIdEl && userIdEl.value) return true;
    const empIdEl = document.getElementById("employeeId");
    if (empIdEl && empIdEl.value) return true;
    return false;
}

async function checkServerForUpdates() {
    if (serverSyncState.isSaving) return;
    try {
        const metaRes = await fetchWithTimeout(`${getSharedServerBaseUrl()}/api/state?meta=1`, {}, 1800);
        if (!metaRes.ok) {
            updateServerSyncBadge("offline");
            return;
        }
        const meta = await metaRes.json();
        if (!meta || !meta.ok) {
            updateServerSyncBadge("offline");
            return;
        }

        const wasOffline = serverSyncState.status === "offline";
        updateServerSyncBadge("connected");

        // If server has no DB yet and we have local state, push ours up
        if (!meta.exists) {
            await pushStateToServer(Boolean(state._isUntouchedDefault));
            return;
        }

        const remoteUpdatedAt = Number(meta.updatedAt) || 0;
        if (wasOffline || remoteUpdatedAt > serverSyncState.lastSyncedAt) {
            const fullRes = await fetchWithTimeout(`${getSharedServerBaseUrl()}/api/state`, {}, 3000);
            if (!fullRes.ok) return;
            const fullData = await fullRes.json();
            if (fullData && fullData.ok && fullData.exists && fullData.state) {
                // Preserve local tab UI selection & login session
                const preservedUi = {
                    selectedReconMonth: state.selectedReconMonth,
                    selectedDepositMonth: state.selectedDepositMonth,
                    selectedCustodyMonth: state.selectedCustodyMonth,
                    selectedOvertimeMonth: state.selectedOvertimeMonth,
                    selectedReportMonth: state.selectedReportMonth,
                    activeEmployeeId: state.activeEmployeeId
                };

                state = fullData.state;
                normalizeStateStructure(state);
                Object.assign(state, preservedUi);
                restoreBrowserSessionUser();

                serverSyncState.lastSyncedAt = Number(fullData.updatedAt) || remoteUpdatedAt || Date.now();
                localStorage.setItem("pharmacy_financial_state", JSON.stringify(state));

                if (!isAnyFormEditing()) {
                    applyTheme();
                    renderAll();
                }
            }
        }
    } catch (_) {
        updateServerSyncBadge("offline");
    }
}

function startServerSyncWatchers() {
    if (serverSyncState.watchersStarted) return;
    serverSyncState.watchersStarted = true;

    window.addEventListener("focus", () => {
        checkServerForUpdates();
    });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            checkServerForUpdates();
        }
    });
    // Poll lightweight metadata every 5 seconds (every 20s while the local server is offline)
    let offlineTicks = 0;
    let versionTicks = 0;
    setInterval(() => {
        if (serverSyncState.status === "offline") {
            offlineTicks++;
            if (offlineTicks % 4 !== 0) return;
        } else {
            offlineTicks = 0;
            versionTicks++;
            if (versionTicks % 6 === 0 || _serverUpdateBannerShown) {
                checkLocalServerVersionUpdate(true);
            }
        }
        checkServerForUpdates();
    }, 5000);
}

// Initial Setup & Event Listeners
document.addEventListener("DOMContentLoaded", async () => {
    // 1. Initialize State (Shared Server first -> LocalStorage fallback)
    await initAppState();

    // 2. Set Default Form Dates to Today
    setDefaultDates();

    // 3. Render all UI elements
    renderAll();

    // 4. Set up Form Submissions
    setupEventHandlers();

    // 5. Keep all open browsers synced automatically
    startServerSyncWatchers();

    // 6. Check if local unified server needs update
    checkLocalServerVersionUpdate(true);
});

// Initialize app state from Shared Local Server or LocalStorage fallback
async function initAppState() {
    let localParsed = null;
    const savedLocal = localStorage.getItem("pharmacy_financial_state");
    if (savedLocal) {
        try {
            localParsed = JSON.parse(savedLocal);
        } catch (e) {
            console.error("Error parsing local state", e);
        }
    }

    let loadedFromServer = false;
    try {
        const res = await fetchWithTimeout(`${getSharedServerBaseUrl()}/api/state`, {}, 2000);
        if (res.ok) {
            const data = await res.json();
            if (data && data.ok) {
                if (data.exists && data.state) {
                    // If server only has untouched demo data while this browser already had real user data, migrate local data up!
                    if (data.state._isUntouchedDefault && localParsed && !localParsed._isUntouchedDefault) {
                        state = localParsed;
                        normalizeStateStructure(state);
                        localStorage.setItem("pharmacy_financial_state", JSON.stringify(state));
                        await pushStateToServer(false);
                    } else {
                        state = data.state;
                        const migrated = normalizeStateStructure(state);
                        serverSyncState.lastSyncedAt = Number(data.updatedAt) || Date.now();
                        localStorage.setItem("pharmacy_financial_state", JSON.stringify(state));
                        updateServerSyncBadge("connected");
                        if (migrated) {
                            await pushStateToServer(Boolean(state._isUntouchedDefault));
                        }
                    }
                    loadedFromServer = true;
                } else {
                    // Server is online, but database file doesn't exist yet -> seed it!
                    if (localParsed) {
                        state = localParsed;
                        normalizeStateStructure(state);
                        localStorage.setItem("pharmacy_financial_state", JSON.stringify(state));
                        await pushStateToServer(Boolean(state._isUntouchedDefault));
                    } else {
                        setupDefaultState(true);
                        await pushStateToServer(true);
                    }
                    loadedFromServer = true;
                }
            }
        }
    } catch (_) {
        loadedFromServer = false;
    }

    if (!loadedFromServer) {
        updateServerSyncBadge("offline");
        if (localParsed) {
            state = localParsed;
            const migrated = normalizeStateStructure(state);
            if (migrated) {
                localStorage.setItem("pharmacy_financial_state", JSON.stringify(state));
            }
        } else {
            setupDefaultState(true);
        }
    }

    restoreBrowserSessionUser();
    applyTheme();
}

// Setup a default initial state for display purposes
function setupDefaultState(markUntouched = false) {
    state.settings = {
        pharmacyName: "صيدلية الوفاء النموذجية",
        pharmacyLogo: null,
        country: "مصر",
        currencySymbol: "ج.م",
        allowCustodyFromDrawer: false,
        posLockMode: "daily"
    };
    state.activeMonth = getCurrentYearMonthString();
    state.carriedOverBalance = 0;
    state.carriedOverDrawerBalance = 0;
    state.carriedOverSystemBalance = 0;
    state.carriedOverCustodyBalance = 0;
    state.activeCustodyMonth = getCurrentYearMonthString();
    state.closedCustodyMonths = [];
    state.theme = "dark";
    state.currentUser = null;
    state._adminAccountMigrated = true;
    state._isUntouchedDefault = Boolean(markUntouched);
    state.users = [
        { id: "user-admin", username: "admin", password: "123", role: "admin" }
    ];
    state.activityLogs = [];
    state.employees = [];
    
    // Add some demonstration data if completely empty, to show a beautiful UI out of the box!
    const today = getLocalDateString(new Date());
    const yesterday = getLocalDateString(new Date(Date.now() - 86400000));
    
    state.reconciliations = [
        {
            id: "demo-recon-1",
            monthId: state.activeMonth,
            date: yesterday,
            time: "15:00",
            timestamp: Date.now() - 86400000 - 3600000,
            systemCash: 1250.00,
            drawerCash: 1250.00,
            difference: 0,
            status: "متطابق",
            notes: "إغلاق وردية هادئ ومطابق للسيستم",
            performedBy: "admin"
        },
        {
            id: "demo-recon-2",
            monthId: state.activeMonth,
            date: today,
            time: "18:00",
            timestamp: Date.now() - 3600000,
            systemCash: 2450.00,
            drawerCash: 2435.00,
            difference: -15.00,
            status: "عجز",
            notes: "فرق كسر فكة مع أحد الزبائن",
            performedBy: "admin"
        }
    ];

    state.deposits = [
        {
            id: "demo-deposit-1",
            monthId: state.activeMonth,
            date: yesterday,
            amount: 1000.00,
            reference: "الأهلي - حوالة رقم 9081",
            performedBy: "admin"
        }
    ];

    state.custodyReceived = [
        {
            id: "demo-custody-1",
            date: yesterday,
            amount: 1500.00,
            recipient: "د. أحمد (الصيدلي المسؤول)",
            performedBy: "admin"
        }
    ];

    state.expenses = [
        {
            id: "demo-exp-1",
            date: today,
            amount: 300.00,
            destination: "شركة السلام للنظافة",
            category: "أدوات مكتبية ونظافة",
            taxType: "percent",
            taxValue: 14,
            taxAmount: 42.00,
            totalAmount: 342.00,
            paymentSource: "custody",
            notes: "شراء منظفات ومطهرات للفروع",
            performedBy: "admin"
        },
        {
            id: "demo-exp-2",
            date: today,
            amount: 150.00,
            destination: "صيانة التكييفات",
            category: "صيانة وإصلاحات",
            taxType: "none",
            taxValue: 0,
            taxAmount: 0.00,
            totalAmount: 150.00,
            paymentSource: "custody",
            notes: "تصليح مروحة التبريد بالفرع الرئيسي",
            performedBy: "admin"
        }
    ];

    localStorage.setItem("pharmacy_financial_state", JSON.stringify(state));
}


// Save current state to LocalStorage & Shared Local Server
function saveState(options = {}) {
    if (!options.keepDefaultFlag) {
        delete state._isUntouchedDefault;
    }
    state._updatedAt = Date.now();
    localStorage.setItem("pharmacy_financial_state", JSON.stringify(state));
    pushStateToServer(Boolean(options.keepDefaultFlag));
}

// -------------------------------------------------------------
// SECURITY, SANITIZATION & LOCAL DATE HELPERS
// -------------------------------------------------------------
function getLocalDateString(d = new Date()) {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function isMainAdmin() {
    return state.currentUser === "admin";
}

function isCurrentUserAdmin() {
    if (!state.currentUser) return false;
    if (state.currentUser === "admin") return true;
    const userObj = state.users ? state.users.find(u => u.username === state.currentUser) : null;
    return Boolean(userObj && userObj.role === "admin");
}

function isCashMonthClosed(monthId) {
    if (!monthId || !state.closedMonths) return false;
    return state.closedMonths.some(m => m.monthId === monthId);
}

function isCustodyMonthClosed(monthId) {
    if (!monthId || !state.closedCustodyMonths) return false;
    return state.closedCustodyMonths.some(m => m.monthId === monthId);
}

// -------------------------------------------------------------
// UI Render Orchestration
// -------------------------------------------------------------
function renderActiveTab(tabId) {
    if (!state.currentUser) return;
    switch (tabId) {
        case "dashboard":
            renderDashboard();
            break;
        case "cash":
            renderCashReconciliation();
            break;
        case "deposits":
            renderDepositsAndClosing();
            break;
        case "custody":
            renderCustody();
            break;
        case "overtime":
            renderOvertime();
            break;
        case "reports":
            renderReports();
            break;
        case "users":
            renderUsers();
            renderActivityLogs();
            break;
        case "settings":
            renderBranding();
            break;
        case "guide":
            if (window.testLocalSyncServer) window.testLocalSyncServer();
            break;
        default:
            renderDashboard();
            break;
    }
}

function renderAll() {
    // 1. Check Authentication Session and Role Security
    checkAuthSession();

    // 2. App Header & Sidebar details
    renderBranding();

    if (!state.currentUser) return;
    
    // 3. Active month labels
    const monthLabel = formatMonthArabic(state.activeMonth);
    document.getElementById("activeMonthLabel").textContent = monthLabel;
    
    // 4. Update dynamic form currency label suffixes
    updateFormLabelsCurrency();
    
    // 5. Tab Specific Renderers
    renderDashboard();
    renderCashReconciliation();
    renderDepositsAndClosing();
    renderCustody();
    renderUsers();
    renderActivityLogs();
    renderOvertime();
    renderReports();
}

// Set up branding on Header, Sidebar, and Settings Preview
function renderBranding() {
    const pharmacyName = state.settings.pharmacyName || "صيدلية الوفاء النموذجية";
    const pharmacyLogo = state.settings.pharmacyLogo;

    // Sidebar
    document.getElementById("sidebarPharmacyName").textContent = pharmacyName;
document.getElementById("loginBrandName").textContent = pharmacyName;
    const sidebarLogoContainer = document.getElementById("sidebarLogoContainer");
    
    // Settings Logo Preview
    const settingsLogoPreview = document.getElementById("settingsLogoPreview");
    
    // Reset control visibility in settings
    const btnResetLogo = document.getElementById("btnResetLogo");

    const logoHtml = pharmacyLogo 
        ? `<img src="${pharmacyLogo}" alt="لوجو الصيدلية">`
        : `<svg class="default-logo" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
            <g transform="translate(8.2 10.2) rotate(-38)">
                <rect x="-3" y="-6.2" width="6" height="12.4" rx="3"/>
                <line x1="-3" y1="0" x2="3" y2="0"/>
            </g>
            <line x1="13" y1="19" x2="13" y2="14"/>
            <line x1="16.8" y1="19" x2="16.8" y2="10.5"/>
            <line x1="20.6" y1="19" x2="20.6" y2="6.5"/>
           </svg>`;

    sidebarLogoContainer.innerHTML = logoHtml;
    settingsLogoPreview.innerHTML = logoHtml;

    if (pharmacyLogo) {
        btnResetLogo.style.display = "inline-flex";
    } else {
        btnResetLogo.style.display = "none";
    }

    // Populate Settings Inputs
    document.getElementById("settingsPharmacyName").value = pharmacyName;
    document.getElementById("settingsCountry").value = state.settings.country || "مصر";
    document.getElementById("settingsCurrency").value = state.settings.currencySymbol || "ج.م";
    const allowDrawerExpEl = document.getElementById("settingsAllowCustodyFromDrawer");
    if (allowDrawerExpEl) {
        allowDrawerExpEl.checked = Boolean(state.settings.allowCustodyFromDrawer);
    }
    const posLockModeEl = document.getElementById("settingsPosLockMode");
    if (posLockModeEl) {
        posLockModeEl.value = ["daily", "shift", "unlimited"].includes(state.settings.posLockMode)
            ? state.settings.posLockMode
            : "daily";
    }
    if (window.syncExpensePaymentSourceUI) {
        const expForm = document.getElementById("custodyExpenseForm");
        const editingExp = (expForm && expForm._editingId) ? state.expenses.find(ex => ex.id === expForm._editingId) : null;
        window.syncExpensePaymentSourceUI(Boolean(editingExp && editingExp.paymentSource === "drawer"));
    }
}

// Update form labels with active currency symbol dynamically
function updateFormLabelsCurrency() {
    const symbol = state.settings.currencySymbol || "ج.م";
    
    // Select all labels in forms to update currency symbol placeholders
    document.querySelectorAll("label").forEach(label => {
        if (label.hasAttribute("data-base-text")) {
            const baseText = label.getAttribute("data-base-text");
            label.textContent = `${baseText} (${symbol})`;
        } else {
            // Look for any bracketed currency hints like (ج.م) or previous currency symbol
            const text = label.textContent;
            if (text.includes("(") && text.includes(")")) {
                // Find parenthetical content
                const match = text.match(/\(([^)]+)\)/);
                if (match) {
                    const inner = match[1];
                    // If it looks like a currency symbol (not percentage %, not notes etc.)
                    if (inner.includes("ج.م") || inner === symbol || ["ج.م", "ر.س", "د.إ", "د.ك", "ر.ق", "د.أ", "$"].includes(inner)) {
                        label.textContent = text.replace(/\(([^)]+)\)/, `(${symbol})`);
                    }
                }
            }
        }
    });

    // Update all .currency elements in index.html
    document.querySelectorAll(".currency").forEach(el => {
        el.textContent = symbol;
    });

    // Update all .denom-label elements in index.html (e.g. "200 ج.m" -> "200 $")
    document.querySelectorAll(".denom-label").forEach(span => {
        const text = span.textContent;
        const parts = text.split(" ");
        if (parts.length >= 2) {
            const denomVal = parts[0];
            span.textContent = `${denomVal} ${symbol}`;
        }
    });
}

// Helper to set dates
function setDefaultDates() {
    const now = new Date();
    const today = getLocalDateString(now);
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const currentTime = `${hours}:${minutes}`;

    document.getElementById("reconDate").value = today;
    const timeEl = document.getElementById("reconTime");
    if (timeEl) {
        timeEl.value = currentTime;
    }
    document.getElementById("depositDate").value = today;
    document.getElementById("custodyRecDate").value = today;
    document.getElementById("expDate").value = today;
    
    const closeMonthDateEl = document.getElementById("closeMonthDate");
    if (closeMonthDateEl) {
        closeMonthDateEl.value = today;
    }

    const custodyCloseDateEl = document.getElementById("custodyCloseDate");
    if (custodyCloseDateEl) {
        custodyCloseDateEl.value = today;
    }

    // Update current date widget in header
    const dateStr = now.toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    document.getElementById("headerCurrentDate").textContent = dateStr;
}

// -------------------------------------------------------------
// TAB SWITCHING LOGIC
// -------------------------------------------------------------
window.switchTab = function(tabId) {
    if (!tabId) return;

    // If not logged in, block tab switching
    if (!state.currentUser) {
        showToast("عذراً! يرجى تسجيل الدخول أولاً للوصول إلى النظام المالي.", "warning");
        return;
    }

    // Security check: Only admins can access users, settings, and overtime/salaries tabs
    if (tabId === "users" || tabId === "settings" || tabId === "overtime") {
        if (!isCurrentUserAdmin()) {
            showToast("عذراً! هذا القسم متاح لمدير النظام فقط.", "danger");
            return;
        }
    }

    // Update Sidebar Active state
    document.querySelectorAll(".nav-item").forEach(btn => {
        if (btn.getAttribute("data-tab") === tabId) {
            btn.classList.add("active");
        } else {
            btn.classList.remove("active");
        }
    });

    // Toggle Content Containers with smooth animation
    document.querySelectorAll(".tab-content").forEach(tab => {
        if (tab.id === `tab-${tabId}`) {
            tab.style.display = "block";
            setTimeout(() => {
                tab.classList.add("active");
            }, 50);
        } else {
            tab.classList.remove("active");
            tab.style.display = "none";
        }
    });

    // Update page title in Header
    const titleMap = {
        dashboard: "لوحة التحكم الرئيسية",
        cash: "تسوية مقارنة الكاش اليومية",
        deposits: "الإيداعات البنكية وتقفيل الشهور",
        custody: "إدارة العهدة والمصروفات النثرية",
        overtime: "إدارة العمل الإضافي والرواتب",
        reports: "التقارير والتحليلات المالية",
        users: "لوحة التحكم وإدارة المستخدمين",
        settings: "إعدادات الصيدلية والبرنامج",
        guide: "معلومات تشغيل البرنامج والقوانين"
    };
    document.getElementById("pageTitle").textContent = titleMap[tabId] || "لوحة التحكم";

    // Refresh active month label & render only the requested tab for fast responsiveness
    checkAuthSession();
    document.getElementById("activeMonthLabel").textContent = formatMonthArabic(state.activeMonth);
    renderActiveTab(tabId);
};

// Hook tab buttons
document.querySelectorAll(".nav-item").forEach(button => {
    button.addEventListener("click", () => {
        const tabId = button.getAttribute("data-tab");
        if (tabId) {
            switchTab(tabId);
        }
    });
});

// -------------------------------------------------------------
// FINANCIAL CALCULATION CORE HELPERS
// -------------------------------------------------------------

// Helper to extract reliable chronological order timestamp from record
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

// Extract cutoff YYYY-MM-DD for a closed month entry (only if cutoff is within that month)
function getClosedMonthCutoff(closedEntry, mId) {
    if (!closedEntry) return null;
    if (closedEntry.cutoffDate) return closedEntry.cutoffDate;
    if (closedEntry.closeDate && typeof closedEntry.closeDate === "string") {
        const isoDate = closedEntry.closeDate.substring(0, 10);
        if (isoDate.startsWith(mId)) return isoDate;
    }
    return null;
}

// Check if a custody expense was funded directly from the cash drawer
function isDrawerPaidExpense(exp) {
    return Boolean(exp && exp.paymentSource === "drawer");
}

window.syncExpensePaymentSourceUI = function(forceShowDrawer = false) {
    const groupEl = document.getElementById("expPaymentSourceGroup");
    const selectEl = document.getElementById("expPaymentSource");
    if (!groupEl || !selectEl) return;

    const shouldShow = Boolean(state.settings && state.settings.allowCustodyFromDrawer) || Boolean(forceShowDrawer);
    groupEl.style.display = shouldShow ? "block" : "none";
    if (!shouldShow) {
        selectEl.value = "custody";
    }
};

function getActiveExpensePaymentSource() {
    const groupEl = document.getElementById("expPaymentSourceGroup");
    const selectEl = document.getElementById("expPaymentSource");
    if (!groupEl || !selectEl || groupEl.style.display === "none") {
        return "custody";
    }
    return selectEl.value === "drawer" ? "drawer" : "custody";
}

// Get cash starting and ending balances for all months chronologically
function getCashLedger() {
    const monthIds = new Set();
    if (state.activeMonth) monthIds.add(state.activeMonth);
    if (state.closedMonths) {
        state.closedMonths.forEach(m => {
            if (m.monthId) monthIds.add(m.monthId);
        });
    }
    state.reconciliations.forEach(r => {
        if (r.monthId) monthIds.add(r.monthId);
    });
    state.deposits.forEach(d => {
        if (d.monthId) monthIds.add(d.monthId);
    });
    state.expenses.forEach(e => {
        if (isDrawerPaidExpense(e) && e.date) {
            monthIds.add(e.date.substring(0, 7));
        }
    });
    
    const sortedMonths = Array.from(monthIds).sort((a, b) => a.localeCompare(b));
    const ledger = {};
    
    let carryPostCutoffRecons = [];
    let carryPostCutoffDeposits = [];
    let carryPostCutoffDrawerExp = [];
    
    sortedMonths.forEach((mId, index) => {
        let startingDrawer = 0;
        let startingSystem = 0;
        const closedEntry = state.closedMonths ? state.closedMonths.find(m => m.monthId === mId) : null;
        
        if (index === 0) {
            if (closedEntry) {
                startingDrawer = closedEntry.startingBalance !== undefined ? Number(closedEntry.startingBalance) : 0;
                startingSystem = closedEntry.startingSystemBalance !== undefined ? 
                                 Number(closedEntry.startingSystemBalance) : 
                                 (closedEntry.startingBalance !== undefined ? Number(closedEntry.startingBalance) : 0);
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
        const allMonthRecons = state.reconciliations.filter(r => r.monthId === mId);
        const allMonthDeposits = state.deposits.filter(d => d.monthId === mId);
        const allMonthDrawerExp = state.expenses.filter(e => isDrawerPaidExpense(e) && e.date && e.date.startsWith(mId));
        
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
        
        const effectiveRecons = [...carryPostCutoffRecons, ...ownRecons];
        const effectiveDeposits = [...carryPostCutoffDeposits, ...ownDeposits];
        const effectiveDrawerExp = [...carryPostCutoffDrawerExp, ...ownDrawerExp];
        
        carryPostCutoffRecons = nextPostRecons;
        carryPostCutoffDeposits = nextPostDeposits;
        carryPostCutoffDrawerExp = nextPostDrawerExp;
        
        const monthDeposits = effectiveDeposits.reduce((sum, d) => sum + Number(d.amount), 0);
        const monthDrawerExpenses = effectiveDrawerExp.reduce((sum, e) => sum + Number(e.totalAmount), 0);
        const monthDrawerCash = effectiveRecons.reduce((sum, r) => sum + Number(r.drawerCash), 0);
        const monthSystemCash = effectiveRecons.reduce((sum, r) => sum + Number(r.systemCash), 0);
        
        let remainingDrawer = startingDrawer + monthDrawerCash - monthDeposits - monthDrawerExpenses;
        let remainingSystem = startingSystem + monthSystemCash - monthDeposits - monthDrawerExpenses;
        
        ledger[mId] = {
            monthId: mId,
            startingDrawer,
            startingSystem,
            drawerCash: monthDrawerCash,
            systemCash: monthSystemCash,
            deposits: monthDeposits,
            drawerExpenses: monthDrawerExpenses,
            remainingDrawer,
            remainingSystem,
            effectiveRecons,
            effectiveDeposits,
            effectiveDrawerExp
        };
    });
    
    return ledger;
}

// Get cash ledger for a specific month, counting only transactions on or before cutoffDate
function getCashLedgerUpToDate(targetMonth, cutoffDate) {
    const fullLedger = getCashLedger();
    const monthData = fullLedger[targetMonth];
    if (!monthData) return { remainingDrawer: 0, remainingSystem: 0, deposits: 0, drawerExpenses: 0, startingDrawer: 0, startingSystem: 0 };

    const startingDrawer = monthData.startingDrawer;
    const startingSystem = monthData.startingSystem;

    // Filter effective reconciliations, deposits, and drawer expenses up to and including cutoffDate
    const sourceRecons = monthData.effectiveRecons || state.reconciliations.filter(r => r.monthId === targetMonth);
    const sourceDeposits = monthData.effectiveDeposits || state.deposits.filter(d => d.monthId === targetMonth);
    const sourceDrawerExp = monthData.effectiveDrawerExp || state.expenses.filter(e => isDrawerPaidExpense(e) && e.date && e.date.startsWith(targetMonth));

    const recons = cutoffDate ? sourceRecons.filter(r => r.date <= cutoffDate) : sourceRecons;
    const monthDrawerCash = recons.reduce((sum, r) => sum + Number(r.drawerCash), 0);
    const monthSystemCash = recons.reduce((sum, r) => sum + Number(r.systemCash), 0);

    const deposits = cutoffDate ? sourceDeposits.filter(d => d.date <= cutoffDate) : sourceDeposits;
    const monthDeposits = deposits.reduce((sum, d) => sum + Number(d.amount), 0);

    const drawerExps = cutoffDate ? sourceDrawerExp.filter(e => e.date <= cutoffDate) : sourceDrawerExp;
    const monthDrawerExpenses = drawerExps.reduce((sum, e) => sum + Number(e.totalAmount), 0);

    const remainingDrawer = startingDrawer + monthDrawerCash - monthDeposits - monthDrawerExpenses;
    const remainingSystem = startingSystem + monthSystemCash - monthDeposits - monthDrawerExpenses;

    return {
        startingDrawer,
        startingSystem,
        drawerCash: monthDrawerCash,
        systemCash: monthSystemCash,
        deposits: monthDeposits,
        drawerExpenses: monthDrawerExpenses,
        remainingDrawer,
        remainingSystem
    };
}

// Get custody starting and ending balances for all months chronologically
function getCustodyLedger() {
    const monthIds = new Set();
    monthIds.add(state.activeCustodyMonth || state.activeMonth);
    if (state.closedCustodyMonths) {
        state.closedCustodyMonths.forEach(m => {
            if (m.monthId) monthIds.add(m.monthId);
        });
    }
    state.custodyReceived.forEach(c => {
        if (c.date) monthIds.add(c.date.substring(0, 7));
    });
    state.expenses.forEach(e => {
        if (e.date) monthIds.add(e.date.substring(0, 7));
    });
    
    const sortedMonths = Array.from(monthIds).sort((a, b) => a.localeCompare(b));
    const ledger = {};
    
    let carryPostRec = [];
    let carryPostExp = [];
    
    sortedMonths.forEach((mId, index) => {
        let starting = 0.00;
        const closedEntry = state.closedCustodyMonths ? state.closedCustodyMonths.find(m => m.monthId === mId) : null;
        
        if (index === 0) {
            if (closedEntry) {
                starting = closedEntry.startingBalance !== undefined ? Number(closedEntry.startingBalance) : 0.00;
            } else if (mId === (state.activeCustodyMonth || state.activeMonth)) {
                starting = state.carriedOverCustodyBalance !== undefined ? Number(state.carriedOverCustodyBalance) : 0.00;
            }
        } else {
            const prevMonthId = sortedMonths[index - 1];
            starting = ledger[prevMonthId].remaining;
        }
        
        const cutoff = getClosedMonthCutoff(closedEntry, mId);
        const allMonthRec = state.custodyReceived.filter(c => c.date && c.date.startsWith(mId));
        const allMonthExp = state.expenses.filter(e => e.date && e.date.startsWith(mId));
        
        let ownRec = allMonthRec;
        let ownExp = allMonthExp;
        let nextPostRec = [];
        let nextPostExp = [];
        
        if (cutoff) {
            ownRec = allMonthRec.filter(c => c.date <= cutoff);
            nextPostRec = allMonthRec.filter(c => c.date > cutoff);
            ownExp = allMonthExp.filter(e => e.date <= cutoff);
            nextPostExp = allMonthExp.filter(e => e.date > cutoff);
        }
        
        const effectiveRec = [...carryPostRec, ...ownRec];
        const effectiveExp = [...carryPostExp, ...ownExp];
        
        carryPostRec = nextPostRec;
        carryPostExp = nextPostExp;
        
        const received = effectiveRec.reduce((sum, c) => sum + Number(c.amount), 0);
        const spent = effectiveExp.reduce((sum, e) => sum + Number(e.totalAmount), 0);
        const drawerSpent = effectiveExp.filter(isDrawerPaidExpense).reduce((sum, e) => sum + Number(e.totalAmount), 0);
        const custodySpent = spent - drawerSpent;
        const tax = effectiveExp.reduce((sum, e) => sum + Number(e.taxAmount), 0);
        
        const remaining = starting + received - custodySpent;
        
        ledger[mId] = {
            monthId: mId,
            starting,
            received,
            spent,
            custodySpent,
            drawerSpent,
            tax,
            remaining,
            effectiveRec,
            effectiveExp
        };
    });
    
    return ledger;
}

// Get custody ledger up to a specific cutoffDate
function getCustodyLedgerUpToDate(targetMonth, cutoffDate) {
    const fullLedger = getCustodyLedger();
    const monthData = fullLedger[targetMonth];
    if (!monthData) return { starting: 0, received: 0, spent: 0, custodySpent: 0, drawerSpent: 0, tax: 0, remaining: 0 };

    const starting = monthData.starting;
    const sourceRec = monthData.effectiveRec || state.custodyReceived.filter(c => c.date && c.date.startsWith(targetMonth));
    const sourceExp = monthData.effectiveExp || state.expenses.filter(e => e.date && e.date.startsWith(targetMonth));

    const recList = cutoffDate ? sourceRec.filter(c => c.date <= cutoffDate) : sourceRec;
    const expList = cutoffDate ? sourceExp.filter(e => e.date <= cutoffDate) : sourceExp;

    const received = recList.reduce((sum, c) => sum + Number(c.amount), 0);
    const spent = expList.reduce((sum, e) => sum + Number(e.totalAmount), 0);
    const drawerSpent = expList.filter(isDrawerPaidExpense).reduce((sum, e) => sum + Number(e.totalAmount), 0);
    const custodySpent = spent - drawerSpent;
    const tax = expList.reduce((sum, e) => sum + Number(e.taxAmount), 0);
    const remaining = starting + received - custodySpent;

    return { starting, received, spent, custodySpent, drawerSpent, tax, remaining };
}

// Calculate current available cash in safe/drawer
function calculateAvailableCash(monthId = null) {
    const target = monthId || state.activeMonth;
    const ledger = getCashLedger();
    const monthData = ledger[target] || { remainingDrawer: 0 };
    return monthData.remainingDrawer;
}

// Calculate current available cash on system
function calculateSystemCash(monthId = null) {
    const target = monthId || state.activeMonth;
    const ledger = getCashLedger();
    const monthData = ledger[target] || { remainingSystem: 0 };
    return monthData.remainingSystem;
}

// Compute shift cash context (supports multiple shifts on the same day + mid-day bank deposits + drawer expenses)
function getShiftCashContext(dateStr, excludeReconId = null) {
    if (!dateStr) {
        const fallback = state.carriedOverDrawerBalance !== undefined ? Number(state.carriedOverDrawerBalance) : 0;
        return { prevShiftCash: fallback, shiftDeposits: 0, shiftDrawerExpenses: 0, prevRecon: null, startingDrawer: fallback };
    }

    const monthId = dateStr.substring(0, 7);
    const ledger = getCashLedger();
    const monthData = ledger[monthId] || { startingDrawer: 0, effectiveRecons: [], effectiveDeposits: [], effectiveDrawerExp: [] };
    const startingDrawer = monthData.startingDrawer;

    const sourceRecons = monthData.effectiveRecons || state.reconciliations.filter(r => r.monthId === monthId);
    const sourceDeposits = monthData.effectiveDeposits || state.deposits.filter(d => d.monthId === monthId);
    const sourceDrawerExp = monthData.effectiveDrawerExp || state.expenses.filter(e => isDrawerPaidExpense(e) && e.date && e.date.startsWith(monthId));

    let targetOrderTime = Infinity;
    let targetTimeInput = document.getElementById("reconTime") ? document.getElementById("reconTime").value : null;
    if (excludeReconId) {
        const editingRecon = state.reconciliations.find(r => r.id === excludeReconId);
        if (editingRecon) {
            targetOrderTime = getRecordOrderTime(editingRecon, "recon-");
        }
    }

    // Prior reconciliations in this month before this shift
    const priorRecons = sourceRecons.filter(r => {
        if (excludeReconId && r.id === excludeReconId) return false;
        if (r.date < dateStr) return true;
        if (r.date === dateStr) {
            if (excludeReconId) {
                return getRecordOrderTime(r, "recon-") < targetOrderTime;
            }
            // When adding a new shift on dateStr, any already-saved shift on dateStr is prior unless time input is explicitly earlier
            if (targetTimeInput && r.time && targetTimeInput < r.time) {
                return false;
            }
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

    // Partition deposits on or before dateStr into before-shift vs during-shift
    let depositsBeforeShift = 0;
    let shiftDeposits = 0;

    sourceDeposits.forEach(d => {
        if (d.date < dateStr) {
            depositsBeforeShift += Number(d.amount);
        } else if (d.date === dateStr) {
            const depOrderTime = getRecordOrderTime(d, "deposit-");
            const hasExplicitCreationOrder = Boolean(d.createdAt || (d.id && d.id.startsWith("deposit-")));

            if (excludeReconId && hasExplicitCreationOrder && depOrderTime > targetOrderTime) {
                return;
            }

            if (lastSameDayPriorRecon) {
                if (!hasExplicitCreationOrder || depOrderTime <= lastPriorOrderTime) {
                    depositsBeforeShift += Number(d.amount);
                } else {
                    shiftDeposits += Number(d.amount);
                }
            } else {
                shiftDeposits += Number(d.amount);
            }
        }
    });

    // Partition drawer-paid custody expenses on or before dateStr into before-shift vs during-shift
    let drawerExpBeforeShift = 0;
    let shiftDrawerExpenses = 0;

    sourceDrawerExp.forEach(e => {
        if (e.date < dateStr) {
            drawerExpBeforeShift += Number(e.totalAmount);
        } else if (e.date === dateStr) {
            const expOrderTime = getRecordOrderTime(e, "exp-");
            const hasExplicitCreationOrder = Boolean(e.createdAt || (e.id && e.id.startsWith("exp-")));

            if (excludeReconId && hasExplicitCreationOrder && expOrderTime > targetOrderTime) {
                return;
            }

            if (lastSameDayPriorRecon) {
                if (!hasExplicitCreationOrder || expOrderTime <= lastPriorOrderTime) {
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
    return {
        prevShiftCash,
        shiftDeposits,
        shiftDrawerExpenses,
        prevRecon,
        startingDrawer
    };
}

// Calculate available cash in drawer before a specific date/shift (chronologically)
function getAvailableCashBefore(dateStr, excludeReconId = null) {
    return getShiftCashContext(dateStr, excludeReconId).prevShiftCash;
}

// Calculate Net Discrepancies (differences between drawer and system cash) in active month
function calculateNetDiscrepancy() {
    return calculateAvailableCash() - calculateSystemCash();
}

// -------------------------------------------------------------
// 1. DASHBOARD TAB RENDERER
// -------------------------------------------------------------
function renderDashboard() {
    // Metrics
    const availableCash = calculateAvailableCash();
    const systemCash = calculateSystemCash();
    const netDiscrepancy = calculateNetDiscrepancy();
    
    const activeDeposits = state.deposits.filter(d => d.monthId === state.activeMonth);
    const totalDeposits = activeDeposits.reduce((sum, d) => sum + Number(d.amount), 0);
    
    // Custody summary
    const custodyLedger = getCustodyLedger();
    const activeCustMonth = state.activeCustodyMonth || state.activeMonth;
    const custodyData = custodyLedger[activeCustMonth] || { starting: 0, received: 0, spent: 0, remaining: 0 };
    
    const remainingCustody = custodyData.remaining;
    const totalCustodySpent = custodyData.spent;
    const totalCustodyRec = custodyData.starting + custodyData.received;

    const ledger = getCashLedger();
    const activeData = ledger[state.activeMonth] || { startingDrawer: 0, startingSystem: 0 };

    // Write to DOM
    document.getElementById("dashAvailableCash").innerHTML = `${formatNumber(availableCash)} <span class="currency">${state.settings.currencySymbol}</span>`;
    document.getElementById("dashOpeningBalanceInfo").textContent = `رصيد مرحل من الشهر السابق: ${formatNumber(activeData.startingDrawer)} ${state.settings.currencySymbol}`;

    document.getElementById("dashSystemCash").innerHTML = `${formatNumber(systemCash)} <span class="currency">${state.settings.currencySymbol}</span>`;
    document.getElementById("dashSystemOpeningBalanceInfo").textContent = `رصيد مرحل من الشهر السابق: ${formatNumber(activeData.startingSystem)} ${state.settings.currencySymbol}`;

    document.getElementById("dashTotalDeposits").innerHTML = `${formatNumber(totalDeposits)} <span class="currency">${state.settings.currencySymbol}</span>`;
    document.getElementById("dashDepositsCount").textContent = `عدد العمليات البنكية: ${activeDeposits.length}`;

    // Discrepancy indicator formatting
    const discrepancyEl = document.getElementById("dashTotalDiscrepancy");
    const statusEl = document.getElementById("dashDiscrepancyStatus");
    discrepancyEl.innerHTML = `${formatNumber(netDiscrepancy)} <span class="currency">${state.settings.currencySymbol}</span>`;
    
    if (netDiscrepancy === 0) {
        discrepancyEl.className = "card-value font-number text-primary";
        statusEl.textContent = "حالة الكاش: متطابق ومتوازن";
        statusEl.className = "card-subtext text-primary";
    } else if (netDiscrepancy > 0) {
        discrepancyEl.className = "card-value font-number text-success";
        statusEl.innerHTML = `حالة الكاش: <strong>زيادة تراكمية (+${formatNumber(netDiscrepancy)})</strong>`;
        statusEl.className = "card-subtext text-success";
    } else {
        discrepancyEl.className = "card-value font-number text-danger";
        statusEl.innerHTML = `حالة الكاش: <strong>عجز تراكمي (${formatNumber(netDiscrepancy)})</strong>`;
        statusEl.className = "card-subtext text-danger";
    }

    const dashRemainingEl = document.getElementById("dashRemainingCustody");
    dashRemainingEl.innerHTML = `${formatNumber(remainingCustody)} <span class="currency">${state.settings.currencySymbol}</span>`;
    dashRemainingEl.style.color = remainingCustody < 0 ? 'var(--danger)' : '';
    const drawerSpentVal = Number(custodyData.drawerSpent || 0);
    document.getElementById("dashCustodySpentInfo").textContent = drawerSpentVal > 0
        ? `المصروف الكلي: ${formatNumber(totalCustodySpent)} ${state.settings.currencySymbol} (منها ${formatNumber(drawerSpentVal)} من الدرج)`
        : `المصروف: ${formatNumber(totalCustodySpent)} ${state.settings.currencySymbol} من أصل ${formatNumber(totalCustodyRec)} ${state.settings.currencySymbol}`;

    // Render Recent Activities list
    renderRecentActivities();

    // Render custody category breakdown visual bars
    renderDashboardCustodyCharts();
}

function renderRecentActivities() {
    const listContainer = document.getElementById("recentActivityList");
    const activeCustMonth = state.activeCustodyMonth || state.activeMonth;
    
    // Fetch all events across current active month only
    let activities = [];

    // 1. Reconciliations
    state.reconciliations.filter(r => r.monthId === state.activeMonth).forEach(r => {
        activities.push({
            type: "recon",
            date: r.date + (r.time ? ` (${r.time})` : ""),
            title: `تسوية الكاش اليومية - تاريخ ${escapeHtml(r.date)}`,
            detail: `كاش السيستم: ${formatNumber(r.systemCash)} ${escapeHtml(state.settings.currencySymbol)} | الدرج: ${formatNumber(r.drawerCash)} ${escapeHtml(state.settings.currencySymbol)}`,
            amount: r.difference,
            rawAmount: r.drawerCash,
            status: r.status,
            timestamp: getRecordOrderTime(r, "recon-")
        });
    });

    // 2. Deposits
    state.deposits.filter(d => d.monthId === state.activeMonth).forEach(d => {
        activities.push({
            type: "deposit",
            date: d.date,
            title: "إيداع بنكي صادر",
            detail: `مرجع: ${escapeHtml(d.reference)}`,
            amount: -d.amount,
            rawAmount: d.amount,
            status: "deposit",
            timestamp: getRecordOrderTime(d, "deposit-")
        });
    });

    // 3. Custody Received (filtered by active custody month)
    state.custodyReceived.filter(c => c.date && c.date.startsWith(activeCustMonth)).forEach(c => {
        activities.push({
            type: "custody_rec",
            date: c.date,
            title: `استلام عهدة جديدة - ${escapeHtml(c.recipient)}`,
            detail: `المستلم: ${escapeHtml(c.recipient)}`,
            amount: c.amount,
            rawAmount: c.amount,
            status: "custody_rec",
            timestamp: getRecordOrderTime(c, "custody-rec-")
        });
    });

    // 4. Expenses (filtered by active custody month)
    state.expenses.filter(e => e.date && e.date.startsWith(activeCustMonth)).forEach(e => {
        activities.push({
            type: "expense",
            date: e.date,
            title: `صرف مصروف عهدة (${escapeHtml(e.category)})`,
            detail: `إلى: ${escapeHtml(e.destination)} | ضريبة: ${formatNumber(e.taxAmount)} ${escapeHtml(state.settings.currencySymbol)}`,
            amount: -e.totalAmount,
            rawAmount: e.totalAmount,
            status: "expense",
            timestamp: getRecordOrderTime(e, "exp-")
        });
    });

    // Sort activities by timestamp descending
    activities.sort((a, b) => b.timestamp - a.timestamp);

    if (activities.length === 0) {
        listContainer.innerHTML = `<div class="no-data-placeholder">لا توجد أنشطة مسجلة للشهر الحالي حتى الآن.</div>`;
        return;
    }

    // Render top 5 recent activities
    let html = "";
    activities.slice(0, 6).forEach(act => {
        let iconSvg = "";
        let colorClass = "";
        let amountText = "";

        if (act.type === "recon") {
            colorClass = "act-recon";
            iconSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><line x1="16" y1="12" x2="18" y2="12"/><line x1="6" y1="12" x2="8" y2="12"/><rect x="2" y="4" width="20" height="16" rx="2"/></svg>`;
            
            if (act.amount === 0) {
                amountText = `<span class="text-primary">0.00 ${state.settings.currencySymbol}</span>`;
            } else if (act.amount > 0) {
                amountText = `<span class="text-success">+${formatNumber(act.amount)} ${state.settings.currencySymbol}</span>`;
            } else {
                amountText = `<span class="text-danger">${formatNumber(act.amount)} ${state.settings.currencySymbol}</span>`;
            }
        } else if (act.type === "deposit") {
            colorClass = "act-deposit";
            iconSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21h18M19 18v-8M5 18v-8M12 18v-8M12 3L3 8v2h18V8L12 3z"/></svg>`;
            amountText = `<span class="text-danger">-${formatNumber(act.rawAmount)} ${state.settings.currencySymbol}</span>`;
        } else if (act.type === "custody_rec") {
            colorClass = "act-recon";
            iconSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="20" height="14" rx="2"/><path d="M2 10h20"/><circle cx="17" cy="15" r="1.5"/></svg>`;
            amountText = `<span class="text-success">+${formatNumber(act.rawAmount)} ${state.settings.currencySymbol}</span>`;
        } else {
            colorClass = "act-expense";
            iconSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/><path d="M12 6v6l4 2"/></svg>`;
            amountText = `<span class="text-warning">-${formatNumber(act.rawAmount)} ${state.settings.currencySymbol}</span>`;
        }

        html += `
            <div class="activity-item">
                <div class="activity-icon-container ${colorClass}">
                    ${iconSvg}
                </div>
                <div class="activity-content">
                    <div class="activity-title">${act.title}</div>
                    <div class="activity-detail text-muted" style="font-size: 11px; margin-top: 3px;">${act.detail}</div>
                    <div class="activity-time">${act.date}</div>
                </div>
                <div class="activity-amount">
                    ${amountText}
                </div>
            </div>
        `;
    });

    listContainer.innerHTML = html;
}

function renderDashboardCustodyCharts() {
    const chartContainer = document.getElementById("custodyCategoryChart");
    const activeMonth = state.activeCustodyMonth || state.activeMonth;
    const monthExpenses = state.expenses.filter(e => e.date && e.date.startsWith(activeMonth));
    if (monthExpenses.length === 0) {
        chartContainer.innerHTML = `<div class="no-data-placeholder">لا توجد مصروفات مسجلة بعد في العهدة الحالية لهذا الشهر.</div>`;
        return;
    }

    // Calculate sum of expenses per category
    const categorySums = {};
    let grandTotal = 0;

    monthExpenses.forEach(e => {
        const cat = e.category || "أخرى";
        categorySums[cat] = (categorySums[cat] || 0) + Number(e.totalAmount);
        grandTotal += Number(e.totalAmount);
    });

    let html = "";
    
    // Sort categories by expenditure amount descending
    const sortedCats = Object.keys(categorySums).sort((a, b) => categorySums[b] - categorySums[a]);

    sortedCats.forEach(cat => {
        const amt = categorySums[cat];
        const pct = grandTotal > 0 ? Math.round((amt / grandTotal) * 100) : 0;

        html += `
            <div class="progress-category-bar">
                <div class="bar-meta">
                    <span class="bar-name">${escapeHtml(cat)}</span>
                    <span class="bar-val">${formatNumber(amt)} ${escapeHtml(state.settings.currencySymbol)} (${pct}%)</span>
                </div>
                <div class="bar-bg">
                    <div class="bar-fill" style="width: ${pct}%"></div>
                </div>
            </div>
        `;
    });

    chartContainer.innerHTML = html;
}

// -------------------------------------------------------------
// 2. DAILY CASH RECONCILIATION TAB
// -------------------------------------------------------------
function getPreviousShiftReconciliation(currentDateStr, excludeReconId = null) {
    if (!currentDateStr) return null;
    return getShiftCashContext(currentDateStr, excludeReconId).prevRecon;
}

function renderPreviousShiftInfo(dateStr, excludeReconId = null) {
    const container = document.getElementById("prevShiftInfoDetails");
    if (!container) return;

    const shiftCtx = getShiftCashContext(dateStr, excludeReconId);
    const prevRecon = shiftCtx.prevRecon;
    const availableCashBefore = shiftCtx.prevShiftCash;

    if (prevRecon) {
        const diffText = prevRecon.difference === 0 
            ? "متطابق" 
            : prevRecon.difference > 0 
                ? `زيادة (+${formatNumber(prevRecon.difference)} ${escapeHtml(state.settings.currencySymbol)})` 
                : `عجز (${formatNumber(prevRecon.difference)} ${escapeHtml(state.settings.currencySymbol)})`;
        
        const diffClass = prevRecon.difference === 0 
            ? "text-primary" 
            : prevRecon.difference > 0 
                ? "text-success" 
                : "text-danger";

        const prevTimeSuffix = prevRecon.time ? ` (${escapeHtml(prevRecon.time)})` : "";

        container.innerHTML = `
            <div class="prev-shift-info-item">
                <span class="label">تاريخ التسوية السابقة:</span>
                <span class="value font-bold">${escapeHtml(prevRecon.date)}${prevTimeSuffix}</span>
            </div>
            <div class="prev-shift-info-item">
                <span class="label">الرصيد الفعلي المغلق بالدرج:</span>
                <span class="value ${availableCashBefore < 0 ? 'text-danger' : 'text-success'} font-bold font-number">${formatNumber(availableCashBefore)} ${escapeHtml(state.settings.currencySymbol)}</span>
            </div>
            <div class="prev-shift-info-item">
                <span class="label">حالة التسوية السابقة:</span>
                <span class="value ${diffClass} font-bold">${diffText}</span>
            </div>
            <div class="prev-shift-info-item">
                <span class="label">المسؤول عن التسوية:</span>
                <span class="value font-bold" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeHtml(prevRecon.performedBy)}">${escapeHtml(prevRecon.performedBy)}</span>
            </div>
        `;
    } else {
        const startingBalance = shiftCtx.startingDrawer;
        container.innerHTML = `
            <div class="prev-shift-info-item" style="grid-column: span 2;">
                <span class="label">الرصيد الافتتاحي المرحل للشهر المالي / بداية الوردية:</span>
                <span class="value ${startingBalance < 0 ? 'text-danger' : 'text-success'} font-bold font-number" style="font-size: 16px;">${formatNumber(startingBalance)} ${escapeHtml(state.settings.currencySymbol)}</span>
                <small class="text-muted" style="font-size: 10px; margin-top: 4px;">(لا توجد تسويات سابقة مسجلة قبل هذا التاريخ، تم اعتماد الرصيد المرحل وصافي الإيداعات السابقة)</small>
            </div>
        `;
    }
}

// Populate month selector dropdown in cash tab
function populateReconMonthSelect() {
    const select = document.getElementById("reconMonthSelect");
    if (!select) return;
    
    const currentSelected = state.selectedReconMonth || state.activeMonth;
    
    const monthIds = new Set();
    monthIds.add(state.activeMonth);
    if (state.closedMonths) {
        state.closedMonths.forEach(m => {
            if (m.monthId) monthIds.add(m.monthId);
        });
    }
    state.reconciliations.forEach(r => {
        if (r.monthId) monthIds.add(r.monthId);
    });
    state.deposits.forEach(d => {
        if (d.monthId) monthIds.add(d.monthId);
    });
    state.expenses.forEach(e => {
        if (isDrawerPaidExpense(e) && e.date) monthIds.add(e.date.substring(0, 7));
    });
    
    const sortedMonths = Array.from(monthIds).sort((a, b) => b.localeCompare(a));
    
    let html = "";
    sortedMonths.forEach(mId => {
        const label = formatMonthArabic(mId);
        html += `<option value="${mId}" ${mId === currentSelected ? "selected" : ""}>${label}</option>`;
    });
    
    select.innerHTML = html;
}

function renderCashReconciliation() {
    const tableBody = document.getElementById("reconTableBody");
    if (!tableBody) return;

    populateReconMonthSelect();

    const selectedMonth = state.selectedReconMonth || state.activeMonth;
    const titleEl = document.getElementById("reconTableTitle");
    if (titleEl) {
        titleEl.textContent = `سجل التسويات اليومية لشهر (${formatMonthArabic(selectedMonth)})`;
    }

    const activeRecons = state.reconciliations.filter(r => r.monthId === selectedMonth);

    // Render Previous Shift Details based on current date
    const cashFormEl = document.getElementById("cashReconForm");
    const dateInputVal = document.getElementById("reconDate").value;
    renderPreviousShiftInfo(dateInputVal, cashFormEl ? cashFormEl._editingId : null);

    // Sort reconciliations by date & order descending
    activeRecons.sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return getRecordOrderTime(b, "recon-") - getRecordOrderTime(a, "recon-");
    });

    // Get search filter query
    const searchQuery = document.getElementById("reconSearch").value.toLowerCase().trim();

    // Filter reconciliations if search is set
    const filteredRecons = activeRecons.filter(r => {
        return r.date.includes(searchQuery) || 
               (r.notes && r.notes.toLowerCase().includes(searchQuery)) ||
               (r.performedBy && r.performedBy.toLowerCase().includes(searchQuery)) ||
               r.status.includes(searchQuery);
    });

    renderOpeningCounts(selectedMonth, searchQuery);

    if (filteredRecons.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="8" class="text-center text-muted py-20">
                    ${searchQuery ? "لم يتم العثور على تسويات مطابقة للبحث." : "لا توجد تسويات كاش مسجلة لهذا الشهر المالي بعد."}
                </td>
            </tr>
        `;
        return;
    }

    let html = "";
    filteredRecons.forEach(r => {
        let badgeClass = "status-gray";
        let diffColorClass = "";
        let diffPrefix = "";

        if (r.status === "متطابق") {
            badgeClass = "status-cyan";
        } else if (r.status === "زيادة") {
            badgeClass = "status-green";
            diffColorClass = "text-success font-bold";
            diffPrefix = "+";
        } else if (r.status === "عجز") {
            badgeClass = "status-red";
            diffColorClass = "text-danger font-bold";
        }

        const isMonthClosed = isCashMonthClosed(r.monthId);
        const canModify = !isMonthClosed && (isCurrentUserAdmin() || r.performedBy === state.currentUser);
        const disabledReason = isMonthClosed
            ? "الشهر مغلق - يجب إلغاء التقفيل أولاً للتعديل أو الحذف"
            : "لا يمكنك تعديل أو حذف تسوية مستخدم آخر";

        const editButton = canModify
            ? `<button class="btn-action-edit" onclick="editReconciliation('${r.id}')" title="تعديل هذه التسوية">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
               </button>`
            : `<button class="btn-action-edit" disabled style="opacity: 0.3; cursor: not-allowed;" title="${disabledReason}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
               </button>`;

        const deleteButton = canModify
            ? `<button class="btn-action-delete" onclick="deleteReconciliation('${r.id}')" title="حذف هذه التسوية">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
               </button>`
            : `<button class="btn-action-delete" disabled style="opacity: 0.3; cursor: not-allowed;" title="${disabledReason}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
               </button>`;

        const timeHtml = r.time ? `<br><span style="font-size: 11px; color: var(--text-muted); font-family: var(--font-num);">${escapeHtml(r.time)}</span>` : '';
        const sourceBadgeHtml = r.source === "juleb-pos"
            ? `<br><span class="status-badge status-cyan" style="font-size: 10px; padding: 1px 6px; margin-top: 3px; display: inline-block;">جوليب POS</span>`
            : '';
        const drawerTotalHtml = (r.closingCash !== undefined && r.closingCash !== null)
            ? `<br><span style="font-size: 11px; color: var(--text-muted); font-family: var(--font-num);">إجمالي الدرج: ${formatNumber(r.closingCash)} ${escapeHtml(state.settings.currencySymbol)}</span>`
            : '';

        html += `
            <tr>
                <td class="font-number">${escapeHtml(r.date)}${timeHtml}</td>
                <td class="font-number">${formatNumber(r.systemCash)} ${escapeHtml(state.settings.currencySymbol)}</td>
                <td class="font-number">${formatNumber(r.drawerCash)} ${escapeHtml(state.settings.currencySymbol)}${drawerTotalHtml}</td>
                <td class="font-number ${diffColorClass}">${diffPrefix}${formatNumber(r.difference)} ${escapeHtml(state.settings.currencySymbol)}</td>
                <td><span class="status-badge ${badgeClass}">${escapeHtml(r.status)}</span></td>
                <td class="font-bold">${escapeHtml(r.performedBy || 'غير معروف')}${sourceBadgeHtml}</td>
                <td style="max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(r.notes || '')}">
                    ${r.notes ? escapeHtml(r.notes) : '<span class="text-muted">-</span>'}
                </td>
                <td>
                    <div style="display:flex;gap:6px;justify-content:center;">
                        ${editButton}
                        ${deleteButton}
                    </div>
                </td>
            </tr>
        `;
    });

    tableBody.innerHTML = html;
}

function renderOpeningCounts(selectedMonth, searchQuery = "") {
    const tableBody = document.getElementById("openingCountsTableBody");
    const badgeEl = document.getElementById("openingCountsBadge");
    const titleEl = document.getElementById("openingCountsTitle");
    if (!tableBody) return;

    const targetMonth = selectedMonth || state.selectedReconMonth || state.activeMonth;
    if (titleEl) {
        titleEl.textContent = `سجل مطابقات فتح الدرج لشهر (${formatMonthArabic(targetMonth)})`;
    }

    const q = (searchQuery || "").toLowerCase().trim();
    const list = (Array.isArray(state.posOpeningCounts) ? state.posOpeningCounts : [])
        .filter(oc => oc && (oc.monthId === targetMonth || (oc.date && oc.date.startsWith(targetMonth))))
        .filter(oc => {
            if (!q) return true;
            return (oc.date && oc.date.includes(q)) ||
                (oc.notes && oc.notes.toLowerCase().includes(q)) ||
                (oc.cashierName && oc.cashierName.toLowerCase().includes(q)) ||
                (oc.posSessionName && oc.posSessionName.toLowerCase().includes(q)) ||
                (oc.status && oc.status.includes(q));
        })
        .sort((a, b) => {
            const da = a.date || "";
            const db = b.date || "";
            if (db !== da) return db.localeCompare(da);
            return getRecordOrderTime(b, "pos-open-") - getRecordOrderTime(a, "pos-open-");
        });

    if (badgeEl) {
        badgeEl.textContent = `${list.length} عملية`;
    }

    if (list.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="8" class="text-center text-muted py-20">
                    ${q ? "لم يتم العثور على مطابقات فتح مطابقة للبحث." : "لا توجد مطابقات فتح درج مسجلة لهذا الشهر بعد."}
                </td>
            </tr>
        `;
        return;
    }

    const currency = state.settings.currencySymbol || "ج.م";
    let html = "";
    list.forEach(oc => {
        const expected = Number(oc.expectedCash || 0);
        const actual = Number(oc.openingCash || 0);
        const diff = oc.difference !== undefined ? Number(oc.difference) : (actual - expected);
        const status = oc.status || (diff > 0.005 ? "زيادة" : (diff < -0.005 ? "عجز" : "متطابق"));

        let badgeClass = "status-cyan";
        let diffColorClass = "";
        let diffPrefix = "";
        if (status === "زيادة") {
            badgeClass = "status-green";
            diffColorClass = "text-success font-bold";
            diffPrefix = "+";
        } else if (status === "عجز") {
            badgeClass = "status-red";
            diffColorClass = "text-danger font-bold";
        }

        const mId = oc.monthId || (oc.date ? oc.date.substring(0, 7) : targetMonth);
        const isClosedMonth = isCashMonthClosed(mId);
        const canDelete = !isClosedMonth && (isCurrentUserAdmin() || oc.cashierName === state.currentUser || oc.source === "juleb-pos");
        const disabledReason = isClosedMonth
            ? "الشهر مغلق - يجب إلغاء التقفيل أولاً"
            : "لا تملك صلاحية حذف سجل مستخدم آخر";

        const cycleBadge = oc.closedReconId
            ? `<br><span class="status-badge status-gray" style="font-size:10px;padding:1px 6px;margin-top:3px;display:inline-block;">تم الغلق</span>`
            : `<br><span class="status-badge status-green" style="font-size:10px;padding:1px 6px;margin-top:3px;display:inline-block;">مفتوحة الآن</span>`;

        const deleteButton = canDelete
            ? `<button class="btn-action-delete" onclick="deleteOpeningCount('${oc.id}')" title="حذف مطابقة الفتح وإعادة إتاحة العدّ">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
               </button>`
            : `<button class="btn-action-delete" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
               </button>`;

        html += `
            <tr>
                <td class="font-number">${escapeHtml(oc.date || "-")}${oc.time ? `<br><span style="font-size:11px;color:var(--text-muted);">${escapeHtml(oc.time)}</span>` : ""}</td>
                <td class="font-number">${formatNumber(expected)} ${escapeHtml(currency)}</td>
                <td class="font-number font-bold">${formatNumber(actual)} ${escapeHtml(currency)}</td>
                <td class="font-number ${diffColorClass}">${diffPrefix}${formatNumber(diff)} ${escapeHtml(currency)}</td>
                <td><span class="status-badge ${badgeClass}">${escapeHtml(status)}</span>${cycleBadge}</td>
                <td class="font-bold">${escapeHtml(oc.cashierName || "كاشير جوليب")}${oc.posSessionName ? `<br><span style="font-size:11px;color:var(--text-muted);">${escapeHtml(oc.posSessionName)}</span>` : ""}</td>
                <td style="max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(oc.notes || "")}">
                    ${oc.notes ? escapeHtml(oc.notes) : '<span class="text-muted">-</span>'}
                </td>
                <td><div style="display:flex;justify-content:center;">${deleteButton}</div></td>
            </tr>
        `;
    });

    tableBody.innerHTML = html;
}

// -------------------------------------------------------------
// 3. BANK DEPOSITS & CLOSING TAB
// -------------------------------------------------------------
function populateDepositMonthSelect() {
    const select = document.getElementById("depositMonthSelect");
    if (!select) return;

    const currentSelected = state.selectedDepositMonth || state.activeMonth;
    const monthIds = new Set();
    if (state.activeMonth) monthIds.add(state.activeMonth);
    if (state.closedMonths) {
        state.closedMonths.forEach(m => {
            if (m.monthId) monthIds.add(m.monthId);
        });
    }
    state.reconciliations.forEach(r => {
        if (r.monthId) monthIds.add(r.monthId);
    });
    state.deposits.forEach(d => {
        if (d.monthId) monthIds.add(d.monthId);
    });
    state.expenses.forEach(e => {
        if (isDrawerPaidExpense(e) && e.date) monthIds.add(e.date.substring(0, 7));
    });

    const sortedMonths = Array.from(monthIds).sort((a, b) => b.localeCompare(a));
    select.innerHTML = sortedMonths.map(mId => `
        <option value="${mId}" ${mId === currentSelected ? "selected" : ""}>${formatMonthArabic(mId)}</option>
    `).join("");
}

window.updateDepositAmountConstraints = function() {
    const allowNonFifty = document.getElementById("allowNonFifty");
    const depositAmountInput = document.getElementById("depositAmount");
    if (!allowNonFifty || !depositAmountInput) return;
    
    if (allowNonFifty.checked) {
        depositAmountInput.setAttribute("step", "0.01");
        depositAmountInput.setAttribute("min", "0.01");
        depositAmountInput.setAttribute("placeholder", "0.00");
    } else {
        depositAmountInput.setAttribute("step", "50");
        depositAmountInput.setAttribute("min", "50");
        depositAmountInput.setAttribute("placeholder", "0 (من مضاعفات 50 فقط)");
    }
};

function renderDepositsAndClosing() {
    // 1. Update deposit max hint dynamically for target deposit date's month
    const depDateEl = document.getElementById("depositDate");
    const targetDepMonth = (depDateEl && depDateEl.value) ? depDateEl.value.substring(0, 7) : state.activeMonth;
    let availableCash = calculateAvailableCash(targetDepMonth);
    const depFormEl = document.getElementById("depositForm");
    if (depFormEl && depFormEl._editingId) {
        const editingDep = state.deposits.find(d => d.id === depFormEl._editingId);
        if (editingDep && editingDep.monthId === targetDepMonth) {
            availableCash += Number(editingDep.amount);
        }
    }

    const allowNonFifty = document.getElementById("allowNonFifty") && document.getElementById("allowNonFifty").checked;
    if (allowNonFifty) {
        document.getElementById("depositMaxHint").textContent = `أقصى كاش متاح بالدرج لشهر (${formatMonthArabic(targetDepMonth)}): ${formatNumber(availableCash)} ${state.settings.currencySymbol}`;
    } else {
        document.getElementById("depositMaxHint").textContent = `⚠️ يجب أن يكون المبلغ من مضاعفات الـ 50 — الكاش المتاح بالدرج: ${formatNumber(availableCash)} ${state.settings.currencySymbol}`;
    }

    // 2. Update Closing box
    const closeSelect = document.getElementById("closeMonthSelect");
    if (closeSelect) {
        const ledger = getCashLedger();
        const allMonths = Object.keys(ledger);
        const unclosedMonths = allMonths.filter(mId => !isCashMonthClosed(mId));
        
        const prevSelected = closeSelect.value;
        
        closeSelect.innerHTML = unclosedMonths.map(mId => `
            <option value="${mId}">${formatMonthArabic(mId)}</option>
        `).join("");
        
        if (unclosedMonths.includes(prevSelected)) {
            closeSelect.value = prevSelected;
        } else if (unclosedMonths.includes(state.activeMonth)) {
            closeSelect.value = state.activeMonth;
        } else if (unclosedMonths.length > 0) {
            closeSelect.value = unclosedMonths[0];
        }
        
        const selectedMonth = closeSelect.value;
        const closeDateEl = document.getElementById("closeMonthDate");
        const cutoffDate = (closeDateEl && closeDateEl.value) ? closeDateEl.value : null;
        
        if (selectedMonth) {
            let selectedData;
            if (cutoffDate) {
                selectedData = getCashLedgerUpToDate(selectedMonth, cutoffDate);
            } else {
                selectedData = ledger[selectedMonth] || { remainingDrawer: 0, remainingSystem: 0 };
            }
            document.getElementById("closeAvailableCash").textContent = `${formatNumber(selectedData.remainingDrawer)} ${state.settings.currencySymbol}`;
            document.getElementById("closeSystemCash").textContent = `${formatNumber(selectedData.remainingSystem)} ${state.settings.currencySymbol}`;
            document.getElementById("closeCarriedOverAmount").textContent = `${formatNumber(selectedData.remainingDrawer)} ${state.settings.currencySymbol}`;
        } else {
            document.getElementById("closeAvailableCash").textContent = `0.00 ${state.settings.currencySymbol}`;
            document.getElementById("closeSystemCash").textContent = `0.00 ${state.settings.currencySymbol}`;
            document.getElementById("closeCarriedOverAmount").textContent = `0.00 ${state.settings.currencySymbol}`;
        }
    }

    // 3. Render Deposit History (filtered by selected deposit month)
    populateDepositMonthSelect();
    const selectedDepMonth = state.selectedDepositMonth || state.activeMonth;
    const depTitleEl = document.getElementById("depositsTableTitle");
    if (depTitleEl) {
        depTitleEl.textContent = `سجل عمليات الإيداع البنكي لشهر (${formatMonthArabic(selectedDepMonth)})`;
    }

    const depTableBody = document.getElementById("depositsTableBody");
    const activeDeposits = state.deposits.filter(d => d.monthId === selectedDepMonth);
    activeDeposits.sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return getRecordOrderTime(b, "deposit-") - getRecordOrderTime(a, "deposit-");
    });

    if (activeDeposits.length === 0) {
        depTableBody.innerHTML = `
            <tr>
                <td colspan="5" class="text-center text-muted py-15">لا توجد إيداعات مسجلة لهذا الشهر بعد.</td>
            </tr>
        `;
    } else {
        let depHtml = "";
        activeDeposits.forEach(d => {
            const isOverdraft = Number(d.amount) < 0;
            const amountClass = isOverdraft ? "font-number font-bold text-danger" : "font-number font-bold text-success";
            const amountDisplay = isOverdraft
                ? `<span title="قيمة سالبة مسجلة سابقاً">${formatNumber(d.amount)} ${escapeHtml(state.settings.currencySymbol)} ⚠️</span>`
                : `${formatNumber(d.amount)} ${escapeHtml(state.settings.currencySymbol)}`;

            const monthClosed = isCashMonthClosed(d.monthId);
            const canModify = !monthClosed && (isCurrentUserAdmin() || d.performedBy === state.currentUser);
            const disabledReason = monthClosed
                ? "الشهر مغلق - يجب إلغاء التقفيل أولاً للتعديل أو الحذف"
                : "لا يمكنك تعديل أو حذف إيداع مستخدم آخر";

            const editBtn = canModify
                ? `<button class="btn-action-edit" onclick="editDeposit('${d.id}')" title="تعديل عملية الإيداع">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                    </svg>
                   </button>`
                : `<button class="btn-action-edit" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                    </svg>
                   </button>`;

            const delBtn = canModify
                ? `<button class="btn-action-delete" onclick="deleteDeposit('${d.id}')" title="حذف عملية الإيداع">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"/>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    </svg>
                   </button>`
                : `<button class="btn-action-delete" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"/>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    </svg>
                   </button>`;

            depHtml += `
                <tr>
                    <td class="font-number">${escapeHtml(d.date)}</td>
                    <td class="${amountClass}">${amountDisplay}</td>
                    <td>${escapeHtml(d.reference)}</td>
                    <td class="font-bold">${escapeHtml(d.performedBy || 'غير معروف')}</td>
                    <td>
                        <div style="display:flex;gap:6px;justify-content:center;">
                            ${editBtn}
                            ${delBtn}
                        </div>
                    </td>
                </tr>
            `;
        });
        depTableBody.innerHTML = depHtml;
    }

    // 4. Render Closed Months History
    const closedTableBody = document.getElementById("closedMonthsTableBody");
    
    if (!state.closedMonths || state.closedMonths.length === 0) {
        closedTableBody.innerHTML = `
            <tr>
                <td colspan="6" class="text-center text-muted py-15">لا توجد شهور مقفلة سابقة حتى الآن.</td>
            </tr>
        `;
    } else {
        let closedHtml = "";
        const sortedClosed = [...state.closedMonths].sort((a, b) => new Date(b.closeDate) - new Date(a.closeDate));
        
        sortedClosed.forEach(cm => {
            const displayDateStr = cm.cutoffDate
                ? new Date(cm.cutoffDate + "T00:00:00").toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' })
                : new Date(cm.closeDate).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' });
            const remainingSystem = cm.remainingSystemBalance !== undefined ? cm.remainingSystemBalance : cm.remainingBalance;
            let reopenBtn = "";
            if (isMainAdmin()) {
                reopenBtn = `
                    <button class="btn-action-edit" onclick="reopenMonth('${cm.monthId}')" title="إلغاء التقفيل وإعادة فتح الشهر للتعديل" style="padding: 2px 6px; font-size: 11px; margin-right: 6px; color: #fff; background: linear-gradient(135deg, #d97706, #b45309);">
                        إلغاء التقفيل
                    </button>
                `;
            }
            closedHtml += `
                <tr>
                    <td class="font-bold">${formatMonthArabic(cm.monthId)}</td>
                    <td class="font-number">${displayDateStr}</td>
                    <td class="font-number text-success">${formatNumber(cm.totalDeposits)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td class="font-number text-primary font-bold">${formatNumber(cm.remainingBalance)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td class="font-number text-info font-bold">${formatNumber(remainingSystem)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td>
                        <div style="display: flex; align-items: center; justify-content: center; gap: 4px;">
                            <span class="status-badge status-green">مغلق ومرحل</span>
                            ${reopenBtn}
                        </div>
                    </td>
                </tr>
            `;
        });
        closedTableBody.innerHTML = closedHtml;
    }
}

// -------------------------------------------------------------
// 4. CUSTODY / PETTY CASH TAB
// -------------------------------------------------------------
// Populate custody month dropdown
function populateCustodyMonthSelect() {
    const select = document.getElementById("custodyMonthSelect");
    if (!select) return;
    
    const activeCustMonth = state.activeCustodyMonth || state.activeMonth;
    const currentSelected = state.selectedCustodyMonth || activeCustMonth;
    
    const monthIds = new Set();
    monthIds.add(activeCustMonth);
    if (state.closedCustodyMonths) {
        state.closedCustodyMonths.forEach(m => {
            if (m.monthId) monthIds.add(m.monthId);
        });
    }
    state.custodyReceived.forEach(c => {
        if (c.date) monthIds.add(c.date.substring(0, 7));
    });
    state.expenses.forEach(e => {
        if (e.date) monthIds.add(e.date.substring(0, 7));
    });
    
    const sortedMonths = Array.from(monthIds).sort((a, b) => b.localeCompare(a));
    
    let html = "";
    sortedMonths.forEach(mId => {
        const label = formatMonthArabic(mId);
        html += `<option value="${mId}" ${mId === currentSelected ? "selected" : ""}>${label}</option>`;
    });
    
    select.innerHTML = html;
}

function renderCustody() {
    const expensesTableBody = document.getElementById("expensesTableBody");
    if (!expensesTableBody) return;

    populateCustodyMonthSelect();

    const activeCustMonth = state.activeCustodyMonth || state.activeMonth;
    const selectedCustMonth = state.selectedCustodyMonth || activeCustMonth;
    
    // Status text & close controls display
    const custodyCloseControls = document.getElementById("custodyCloseControls");
    const statusTextEl = document.getElementById("custodyMonthStatusText");
    const isClosed = isCustodyMonthClosed(selectedCustMonth);
    
    if (statusTextEl) {
        if (isClosed) {
            statusTextEl.innerHTML = `<span class="status-badge status-red">الشهر مغلق ومرحّل</span>`;
        } else if (selectedCustMonth === activeCustMonth) {
            statusTextEl.innerHTML = `<span class="status-badge status-green">الشهر مفتوح ونشط</span>`;
        } else {
            statusTextEl.innerHTML = `<span class="status-badge status-cyan">الشهر مفتوح للتعديل</span>`;
        }
    }

    if (custodyCloseControls) {
        custodyCloseControls.style.display = (isCurrentUserAdmin() && !isClosed) ? "flex" : "none";
    }

    // Totals calculations based on ledger chain
    const ledger = getCustodyLedger();
    const monthData = ledger[selectedCustMonth] || { starting: 0, received: 0, spent: 0, custodySpent: 0, drawerSpent: 0, tax: 0, remaining: 0 };

    // Sync payment source dropdown visibility in Expense Form
    if (window.syncExpensePaymentSourceUI) {
        const expFormEl = document.getElementById("custodyExpenseForm");
        const editingExp = (expFormEl && expFormEl._editingId) ? state.expenses.find(ex => ex.id === expFormEl._editingId) : null;
        window.syncExpensePaymentSourceUI(isDrawerPaidExpense(editingExp));
    }
    if (window.updateExpenseLivePreview) {
        window.updateExpenseLivePreview();
    }

    // Apply to metric cards
    document.getElementById("custodyTotalReceived").innerHTML = `${formatNumber(monthData.received)} <span class="unit">${escapeHtml(state.settings.currencySymbol)}</span>`;
    const openingInfoEl = document.getElementById("custodyOpeningInfo");
    if (openingInfoEl) {
        openingInfoEl.textContent = `مرحل من السابق: ${formatNumber(monthData.starting)} ${state.settings.currencySymbol}`;
    }
    document.getElementById("custodyTotalSpent").innerHTML = `${formatNumber(monthData.spent)} <span class="unit">${escapeHtml(state.settings.currencySymbol)}</span>`;
    const spentSourceInfoEl = document.getElementById("custodySpentSourceInfo");
    if (spentSourceInfoEl) {
        const drwSpent = Number(monthData.drawerSpent || 0);
        const custSpent = Number(monthData.custodySpent !== undefined ? monthData.custodySpent : monthData.spent);
        if (drwSpent > 0 || state.settings.allowCustodyFromDrawer) {
            spentSourceInfoEl.style.display = "block";
            spentSourceInfoEl.textContent = `من العهدة: ${formatNumber(custSpent)} | من الدرج: ${formatNumber(drwSpent)} ${state.settings.currencySymbol}`;
        } else {
            spentSourceInfoEl.style.display = "none";
        }
    }
    
    const remainingEl = document.getElementById("custodyRemaining");
    remainingEl.innerHTML = `${formatNumber(monthData.remaining)} <span class="unit">${escapeHtml(state.settings.currencySymbol)}</span>`;
    remainingEl.style.color = monthData.remaining < 0 ? 'var(--danger)' : '';
    document.getElementById("custodyTotalTax").innerHTML = `${formatNumber(monthData.tax)} <span class="unit">${escapeHtml(state.settings.currencySymbol)}</span>`;

    // 1. Render Expenses Table
    let sortedExpenses = [...state.expenses].sort((a, b) => {
        if (b.date !== a.date) return b.date.localeCompare(a.date);
        return getRecordOrderTime(b, "exp-") - getRecordOrderTime(a, "exp-");
    });

    const filterCat = document.getElementById("filterCategory").value;
    const searchVal = document.getElementById("searchExpense").value.toLowerCase().trim();

    let filteredExp = sortedExpenses.filter(e => {
        const matchesMonth = e.date && e.date.startsWith(selectedCustMonth);
        const matchesCategory = filterCat === "" || e.category === filterCat;
        const matchesSearch = searchVal === "" || 
                             (e.destination && e.destination.toLowerCase().includes(searchVal)) || 
                             (e.notes && e.notes.toLowerCase().includes(searchVal));
        return matchesMonth && matchesCategory && matchesSearch;
    });

    if (filteredExp.length === 0) {
        expensesTableBody.innerHTML = `
            <tr>
                <td colspan="9" class="text-center text-muted py-20">
                    ${(filterCat || searchVal) ? "لم يتم العثور على مصروفات تطابق تصفية البحث." : "لا توجد مصروفات مسجلة في هذا الشهر المالي."}
                </td>
            </tr>
        `;
    } else {
        let html = "";
        filteredExp.forEach(e => {
            const expMonthId = e.date ? e.date.substring(0, 7) : selectedCustMonth;
            const expMonthClosed = isCustodyMonthClosed(expMonthId);
            const expCashMonthClosed = isDrawerPaidExpense(e) && isCashMonthClosed(expMonthId);
            const canModify = !expMonthClosed && !expCashMonthClosed && (isCurrentUserAdmin() || e.performedBy === state.currentUser);
            const disabledReason = expMonthClosed
                ? "شهر العهدة مغلق - يجب إلغاء التقفيل أولاً"
                : expCashMonthClosed
                    ? "شهر الكاش مغلق والمصروف مخصوم من الدرج - يجب إلغاء تقفيل شهر الكاش أولاً"
                    : "لا يمكنك تعديل أو حذف مصروف مستخدم آخر";

            const editBtn = canModify
                ? `<button class="btn-action-edit" onclick="editExpense('${e.id}')" title="تعديل بند الصرف">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                    </svg>
                   </button>`
                : `<button class="btn-action-edit" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                    </svg>
                   </button>`;

            const delBtn = canModify
                ? `<button class="btn-action-delete" onclick="deleteExpense('${e.id}')" title="حذف بند الصرف">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"/>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    </svg>
                   </button>`
                : `<button class="btn-action-delete" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"/>
                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    </svg>
                   </button>`;

            const sourceBadgeHtml = isDrawerPaidExpense(e)
                ? `<br><span class="status-badge status-cyan" style="font-size:10px;padding:1px 6px;margin-top:3px;display:inline-block;">من الدرج</span>`
                : (state.settings.allowCustodyFromDrawer ? `<br><span class="status-badge status-gray" style="font-size:10px;padding:1px 6px;margin-top:3px;display:inline-block;">من العهدة</span>` : "");

            html += `
                <tr>
                    <td class="font-number">${escapeHtml(e.date)}</td>
                    <td class="font-bold">${escapeHtml(e.destination)}</td>
                    <td><span class="status-badge status-gray">${escapeHtml(e.category)}</span>${sourceBadgeHtml}</td>
                    <td class="font-number">${formatNumber(e.amount)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td class="font-number text-info">${formatNumber(e.taxAmount)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td class="font-number font-bold text-warning">${formatNumber(e.totalAmount)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td>${escapeHtml(e.performedBy || "غير معروف")}</td>
                    <td style="max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${escapeHtml(e.notes || '')}">${escapeHtml(e.notes || '')}</td>
                    <td>
                        <div style="display:flex;gap:6px;justify-content:center;">
                            ${editBtn}
                            ${delBtn}
                        </div>
                    </td>
                </tr>
            `;
        });
        expensesTableBody.innerHTML = html;
    }

    // 2. Render Custody Received Batches Table
    const custodyRecTableBody = document.getElementById("custodyReceivedTableBody");
    if (custodyRecTableBody) {
        const monthRecs = state.custodyReceived
            .filter(c => c.date && c.date.startsWith(selectedCustMonth))
            .sort((a, b) => {
                if (b.date !== a.date) return b.date.localeCompare(a.date);
                return getRecordOrderTime(b, "custody-rec-") - getRecordOrderTime(a, "custody-rec-");
            });

        if (monthRecs.length === 0) {
            custodyRecTableBody.innerHTML = `
                <tr>
                    <td colspan="5" class="text-center text-muted py-15">لا توجد دفعات عهدة مستلمة في هذا الشهر.</td>
                </tr>
            `;
        } else {
            custodyRecTableBody.innerHTML = monthRecs.map(c => {
                const recMonthClosed = isCustodyMonthClosed(c.date ? c.date.substring(0, 7) : selectedCustMonth);
                const canModify = !recMonthClosed && (isCurrentUserAdmin() || c.performedBy === state.currentUser);
                const disabledReason = recMonthClosed
                    ? "شهر العهدة مغلق - يجب إلغاء التقفيل أولاً"
                    : "لا يمكنك تعديل أو حذف دفعة عهدة لمستخدم آخر";

                const editBtn = canModify
                    ? `<button class="btn-action-edit" onclick="editCustodyReceived('${c.id}')" title="تعديل الدفعة">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                        </svg>
                       </button>`
                    : `<button class="btn-action-edit" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                        </svg>
                       </button>`;

                const delBtn = canModify
                    ? `<button class="btn-action-delete" onclick="deleteCustodyReceived('${c.id}')" title="حذف الدفعة">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"/>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                        </svg>
                       </button>`
                    : `<button class="btn-action-delete" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"/>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                        </svg>
                       </button>`;

                return `
                    <tr>
                        <td class="font-number">${escapeHtml(c.date)}</td>
                        <td class="font-number font-bold text-primary">${formatNumber(c.amount)} ${escapeHtml(state.settings.currencySymbol)}</td>
                        <td class="font-bold">${escapeHtml(c.recipient)}</td>
                        <td>${escapeHtml(c.performedBy || 'غير معروف')}</td>
                        <td>
                            <div style="display:flex;gap:6px;justify-content:center;">
                                ${editBtn}
                                ${delBtn}
                            </div>
                        </td>
                    </tr>
                `;
            }).join("");
        }
    }

    // 3. Render Closed Custody Months History Table
    const closedCustTableBody = document.getElementById("closedCustodyMonthsTableBody");
    if (closedCustTableBody) {
        if (!state.closedCustodyMonths || state.closedCustodyMonths.length === 0) {
            closedCustTableBody.innerHTML = `
                <tr>
                    <td colspan="6" class="text-center text-muted py-15">لا توجد شهور عهدة مقفلة سابقة حتى الآن.</td>
                </tr>
            `;
        } else {
            const sortedClosedCust = [...state.closedCustodyMonths].sort((a, b) => new Date(b.closeDate) - new Date(a.closeDate));
            closedCustTableBody.innerHTML = sortedClosedCust.map(cm => {
                const displayDate = cm.cutoffDate
                    ? new Date(cm.cutoffDate + "T00:00:00").toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' })
                    : new Date(cm.closeDate).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' });
                const reopenBtn = isMainAdmin()
                    ? `<button class="btn-action-edit" onclick="reopenCustodyMonth('${cm.monthId}')" title="إلغاء تقفيل شهر العهدة" style="padding: 2px 6px; font-size: 11px; margin-right: 6px; color: #fff; background: linear-gradient(135deg, #d97706, #b45309);">إلغاء التقفيل</button>`
                    : "";
                return `
                    <tr>
                        <td class="font-bold">${formatMonthArabic(cm.monthId)}</td>
                        <td class="font-number">${displayDate}</td>
                        <td class="font-number text-primary">${formatNumber(cm.received || 0)} ${escapeHtml(state.settings.currencySymbol)}</td>
                        <td class="font-number text-warning">${formatNumber(cm.spent || 0)} ${escapeHtml(state.settings.currencySymbol)}</td>
                        <td class="font-number font-bold ${Number(cm.remaining) < 0 ? 'text-danger' : 'text-success'}">${formatNumber(cm.remaining || 0)} ${escapeHtml(state.settings.currencySymbol)}</td>
                        <td>
                            <div style="display:flex;align-items:center;justify-content:center;gap:4px;">
                                <span class="status-badge status-green">مغلق ومرحل</span>
                                ${reopenBtn}
                            </div>
                        </td>
                    </tr>
                `;
            }).join("");
        }
    }
}


// -------------------------------------------------------------
// EVENT HANDLERS & BUSINESS LOGIC
// -------------------------------------------------------------
function setupEventHandlers() {

    // -------------------------------------------------------------
    // Auth & Theme & Users Events
    // -------------------------------------------------------------

    // Login Form Submit
    const loginForm = document.getElementById("loginForm");
    if (loginForm) {
        loginForm.addEventListener("submit", (e) => {
            e.preventDefault();
            const usernameInput = document.getElementById("loginUsername");
            const passwordInput = document.getElementById("loginPassword");
            const errorMsg = document.getElementById("loginErrorMsg");
            const errorText = document.getElementById("loginErrorText");

            const username = usernameInput.value.trim();
            const password = passwordInput.value.trim();

            const matchedUser = state.users.find(u => u.username === username);

            if (matchedUser && matchedUser.password === password) {
                state.currentUser = matchedUser.username;
                // حفظ الجلسة في sessionStorage لتبقى عند التحديث
                sessionStorage.setItem("pharmacy_session_user", state.currentUser);
                errorMsg.style.display = "none";
                
                logActivity("تسجيل الدخول", `قام المستخدم بتسجيل الدخول للنظام بنجاح.`);
                
                usernameInput.value = "";
                passwordInput.value = "";
                saveState();
                
                showToast(`مرحباً بك مجدداً يا ${state.currentUser}!`, "success");
                
                renderAll();
                switchTab("dashboard");
            } else {
                errorMsg.style.display = "flex";
                errorText.textContent = "اسم المستخدم أو كلمة المرور غير صحيحة.";
                showToast("بيانات الدخول خاطئة!", "danger");
            }
        });
    }

    // Logout Click
    const btnLogout = document.getElementById("btnLogout");
    if (btnLogout) {
        btnLogout.addEventListener("click", () => {
            if (confirm("هل أنت متأكد من رغبتك في تسجيل الخروج؟")) {
                logActivity("تسجيل الخروج", `قام المستخدم بتسجيل الخروج من النظام.`);
                state.currentUser = null;
                // مسح الجلسة من sessionStorage عند الخروج الفعلي
                sessionStorage.removeItem("pharmacy_session_user");
                saveState();
                
                showToast("تم تسجيل الخروج بنجاح.", "info");
                
                renderAll();
                switchTab("dashboard");
            }
        });
    }

    // Theme Toggle Click
    const themeToggleBtn = document.getElementById("themeToggleBtn");
    if (themeToggleBtn) {
        themeToggleBtn.addEventListener("click", () => {
            state.theme = state.theme === "light" ? "dark" : "light";
            applyTheme();
            saveState();
            showToast(`تم تفعيل الوضع ${state.theme === 'light' ? 'الفاتح' : 'الداكن'} بنجاح.`, "success");
        });
    }

    // Cancel User Edit
    const btnCancelUserEdit = document.getElementById("btnCancelUserEdit");
    if (btnCancelUserEdit) {
        btnCancelUserEdit.addEventListener("click", () => {
            resetUserForm();
        });
    }

    // User Form Submit (CRUD Add / Edit)
    const userForm = document.getElementById("userForm");
    if (userForm) {
        userForm.addEventListener("submit", (e) => {
            e.preventDefault();
            
            const userId = document.getElementById("userId").value;
            const username = document.getElementById("userUsername").value.trim();
            const password = document.getElementById("userPassword").value.trim();
            const role = document.getElementById("userRole").value;

            if (userId) {
                // Edit mode
                const targetUser = state.users.find(u => u.id === userId);
                if (targetUser) {
                    if (targetUser.username === "admin" && state.currentUser !== "admin") {
                        showToast("فشلت العملية! لا يمكنك تعديل بيانات الحساب الرئيسي.", "danger");
                        return;
                    }
                    
                    if (targetUser.username === "admin") {
                        targetUser.password = password;
                    } else {
                        targetUser.username = username;
                        targetUser.password = password;
                        targetUser.role = role;
                    }
                    
                    logActivity("تعديل مستخدم", `تم تعديل بيانات الحساب لـ ${targetUser.username}.`);
                    showToast(`تم تعديل الحساب (${targetUser.username}) بنجاح.`, "success");
                }
            } else {
                // Add mode
                const exists = state.users.some(u => u.username.toLowerCase() === username.toLowerCase());
                if (exists) {
                    showToast("فشلت العملية! اسم المستخدم هذا مسجل مسبقاً في النظام.", "danger");
                    return;
                }

                const newUser = {
                    id: "user-" + Date.now(),
                    username,
                    password,
                    role
                };
                state.users.push(newUser);
                
                logActivity("إضافة مستخدم", `تم إنشاء حساب جديد باسم (${username}) وصلاحية (${role === 'admin' ? 'مدير' : 'كاشير'}).`);
                showToast(`تم إنشاء حساب (${username}) بنجاح.`, "success");
            }

            saveState();
            resetUserForm();
            renderAll();
        });
    }

    // 1. Daily Cash Reconciliation Submission
    const cashForm = document.getElementById("cashReconForm");
    cashForm._editingId = null; // Initialize editing ID

    const cancelReconEditMode = () => {
        cashForm._editingId = null;
        cashForm.reset();
        document.querySelectorAll(".denom-input").forEach(input => {
            input.value = "";
            const denomId = input.getAttribute("data-denom");
            const subtotalEl = document.getElementById(`denom-total-${denomId}`);
            if (subtotalEl) subtotalEl.textContent = "0.00";
        });
        document.getElementById("denomCountedTotal").textContent = `0.00 ${state.settings.currencySymbol}`;
        document.getElementById("denomCounterSection").style.display = "none";
        document.getElementById("btnToggleDenom").textContent = "🧮 عدّ الفلوس";
        const submitBtn = document.querySelector("#cashReconForm button[type='submit']");
        if (submitBtn) {
            submitBtn.textContent = "حفظ التسوية اليومية";
            submitBtn.style.background = "";
        }
        const cancelBtn = document.getElementById("btnCancelReconEdit");
        if (cancelBtn) cancelBtn.style.display = "none";
        setDefaultDates();
        resetReconCalcBox();
        renderPreviousShiftInfo(document.getElementById("reconDate").value, null);
    };

    const btnCancelReconEdit = document.getElementById("btnCancelReconEdit");
    if (btnCancelReconEdit) {
        btnCancelReconEdit.addEventListener("click", cancelReconEditMode);
    }
    
    cashForm.addEventListener("submit", (e) => {
        e.preventDefault();
        
        const date = document.getElementById("reconDate").value;
        const timeStr = document.getElementById("reconTime") ? document.getElementById("reconTime").value : "00:00";
        const systemCash = Number(document.getElementById("systemCash").value);
        const drawerCashInputVal = Number(document.getElementById("drawerCash").value);
        const notes = document.getElementById("reconNotes").value.trim();

        const targetMonthId = date.substring(0, 7);
        if (isCashMonthClosed(targetMonthId)) {
            showToast(`عذراً! شهر (${formatMonthArabic(targetMonthId)}) مغلق ومرحّل. يجب إلغاء تقفيل الشهر أولاً قبل إضافة أو تعديل تسوية فيه.`, "danger");
            return;
        }

        const dateTimeStr = `${date}T${timeStr}`;
        const timestamp = new Date(dateTimeStr).getTime() || Date.now();

        // Calculate this shift's actual cash added to drawer using unified shift context
        const shiftCtx = getShiftCashContext(date, cashForm._editingId);
        const todayActualCash = drawerCashInputVal - shiftCtx.prevShiftCash + shiftCtx.shiftDeposits + (shiftCtx.shiftDrawerExpenses || 0);

        // Calculate differences
        const difference = todayActualCash - systemCash;
        let status = "متطابق";
        if (difference > 0) status = "زيادة";
        if (difference < 0) status = "عجز";

        const editingId = cashForm._editingId;
        
        if (editingId) {
            const existingIdx = state.reconciliations.findIndex(r => r.id === editingId);
            if (existingIdx !== -1) {
                const oldRecon = state.reconciliations[existingIdx];
                if (isCashMonthClosed(oldRecon.monthId)) {
                    showToast(`عذراً! شهر (${formatMonthArabic(oldRecon.monthId)}) مغلق ولا يمكن تعديله.`, "danger");
                    return;
                }
                state.reconciliations[existingIdx] = {
                    ...oldRecon,
                    monthId: targetMonthId,
                    date,
                    time: timeStr,
                    timestamp,
                    systemCash,
                    drawerCash: todayActualCash,
                    difference,
                    status,
                    notes,
                    performedBy: oldRecon.performedBy
                };
                logActivity("تعديل تسوية كاش", `تعديل تسوية يوم ${date} الساعة ${timeStr} بكاش سيستم ${systemCash} وكاش درج فعلي للوردية ${todayActualCash.toFixed(2)}.`);
                showToast("تم تحديث تسوية الكاش لليوم المالي المحدد بنجاح.", "info");
            }
        } else {
            const nowMs = Date.now();
            state.reconciliations.push({
                id: "recon-" + nowMs,
                createdAt: nowMs,
                monthId: targetMonthId,
                date,
                time: timeStr,
                timestamp,
                systemCash,
                drawerCash: todayActualCash,
                difference,
                status,
                notes,
                performedBy: state.currentUser || "غير معروف"
            });
            logActivity("تسجيل تسوية كاش", `تسجيل تسوية يوم ${date} الساعة ${timeStr} بكاش سيستم ${systemCash} وكاش درج فعلي للوردية ${todayActualCash.toFixed(2)}.`);
            showToast("تم حفظ تسوية مقارنة الكاش اليومية بنجاح.", "success");
        }

        saveState();
        cancelReconEditMode();
        renderAll();
    });

    // Reset editing ID on form reset
    cashForm.addEventListener("reset", () => {
        cashForm._editingId = null;
        const submitBtn = document.querySelector("#cashReconForm button[type='submit']");
        if (submitBtn) {
            submitBtn.textContent = "حفظ التسوية اليومية";
            submitBtn.style.background = "";
        }
        const cancelBtn = document.getElementById("btnCancelReconEdit");
        if (cancelBtn) cancelBtn.style.display = "none";
    });

    // Toggle Denomination Counter
    const btnToggleDenom = document.getElementById("btnToggleDenom");
    const denomCounterSection = document.getElementById("denomCounterSection");
    btnToggleDenom.addEventListener("click", () => {
        const isHidden = window.getComputedStyle(denomCounterSection).display === "none";
        if (isHidden) {
            denomCounterSection.style.display = "block";
            btnToggleDenom.textContent = "✖️ إغلاق الحاسبة";
        } else {
            denomCounterSection.style.display = "none";
            btnToggleDenom.textContent = "🧮 عدّ الفلوس";
        }
    });

    // Handle Denomination inputs changes
    const denomInputs = document.querySelectorAll(".denom-input");
    const calculateDenominations = () => {
        let total = 0;
        denomInputs.forEach(input => {
            const val = Number(input.value) || 0;
            const denom = Number(input.getAttribute("data-denom"));
            const subtotal = val * denom;
            total += subtotal;

            const subtotalEl = document.getElementById(`denom-total-${input.getAttribute("data-denom")}`);
            if (subtotalEl) {
                subtotalEl.textContent = formatNumber(subtotal);
            }
        });
        document.getElementById("denomCountedTotal").textContent = `${formatNumber(total)} ${state.settings.currencySymbol}`;
        
        const drawerCashInput = document.getElementById("drawerCash");
        drawerCashInput.value = total.toFixed(2);
        
        // Trigger input event to update live calculations preview
        drawerCashInput.dispatchEvent(new Event("input"));
    };

    denomInputs.forEach(input => {
        input.addEventListener("input", calculateDenominations);
    });

    // Clear Denominations button
    const btnClearDenoms = document.getElementById("btnClearDenoms");
    btnClearDenoms.addEventListener("click", () => {
        denomInputs.forEach(input => {
            input.value = "";
            const subtotalEl = document.getElementById(`denom-total-${input.getAttribute("data-denom")}`);
            if (subtotalEl) subtotalEl.textContent = "0.00";
        });
        document.getElementById("denomCountedTotal").textContent = `0.00 ${state.settings.currencySymbol}`;
        const drawerCashInput = document.getElementById("drawerCash");
        drawerCashInput.value = "";
        drawerCashInput.dispatchEvent(new Event("input"));
    });

    // Handle live input change in Cash Reconciliation form
    const systemCashInput = document.getElementById("systemCash");
    const drawerCashInput = document.getElementById("drawerCash");
    const reconDateInput = document.getElementById("reconDate");
    const reconTimeInput = document.getElementById("reconTime");
    
    window.updateReconLivePreview = () => {
        const sys = Number(systemCashInput.value) || 0;
        const drw = Number(drawerCashInput.value) || 0;

        if (systemCashInput.value === "" && drawerCashInput.value === "") {
            resetReconCalcBox();
            return;
        }

        const date = reconDateInput.value;
        const shiftCtx = getShiftCashContext(date, cashForm._editingId);
        const availableCashBefore = shiftCtx.prevShiftCash;
        const todayDeposits = shiftCtx.shiftDeposits;
        const todayDrawerExp = shiftCtx.shiftDrawerExpenses || 0;
        const todayActual = drw - availableCashBefore + todayDeposits + todayDrawerExp;

        const diff = todayActual - sys;
        const expectedDrawer = availableCashBefore + sys - todayDeposits - todayDrawerExp;

        // Set live breakdown details in UI
        document.getElementById("livePrevShiftCashVal").textContent = `${formatNumber(availableCashBefore)} ${state.settings.currencySymbol}`;
        document.getElementById("liveSystemCashVal").textContent = `${formatNumber(sys)} ${state.settings.currencySymbol}`;
        document.getElementById("liveTodayDepositsVal").textContent = `${formatNumber(todayDeposits)} ${state.settings.currencySymbol}`;
        const drawerExpRowEl = document.getElementById("liveTodayDrawerExpRow");
        const drawerExpValEl = document.getElementById("liveTodayDrawerExpVal");
        if (drawerExpRowEl && drawerExpValEl) {
            drawerExpRowEl.style.display = (todayDrawerExp > 0 || state.settings.allowCustodyFromDrawer) ? "flex" : "none";
            drawerExpValEl.textContent = `${formatNumber(todayDrawerExp)} ${state.settings.currencySymbol}`;
        }
        document.getElementById("liveExpectedDrawerCashVal").textContent = `${formatNumber(expectedDrawer)} ${state.settings.currencySymbol}`;

        const liveTodayActualEl = document.getElementById("liveTodayActualCashVal");
        const liveDiffEl = document.getElementById("liveDifferenceVal");
        const liveStatusEl = document.getElementById("liveStatusVal");

        liveTodayActualEl.textContent = `${todayActual.toFixed(2)} ${state.settings.currencySymbol}`;
        liveDiffEl.textContent = `${diff.toFixed(2)} ${state.settings.currencySymbol}`;

        if (diff === 0) {
            liveDiffEl.className = "font-number text-primary";
            liveStatusEl.textContent = "متطابق";
            liveStatusEl.className = "status-badge status-cyan";
        } else if (diff > 0) {
            liveDiffEl.className = "font-number text-success";
            liveStatusEl.textContent = `زيادة (+${diff.toFixed(2)})`;
            liveStatusEl.className = "status-badge status-green";
        } else {
            liveDiffEl.className = "font-number text-danger";
            liveStatusEl.textContent = `عجز (${diff.toFixed(2)})`;
            liveStatusEl.className = "status-badge status-red";
        }
    };

    systemCashInput.addEventListener("input", window.updateReconLivePreview);
    drawerCashInput.addEventListener("input", window.updateReconLivePreview);
    
    // Update previous shift info card when selected date or time changes
    reconDateInput.addEventListener("change", () => {
        renderPreviousShiftInfo(reconDateInput.value, cashForm._editingId);
        window.updateReconLivePreview();
    });
    if (reconTimeInput) {
        reconTimeInput.addEventListener("change", () => {
            renderPreviousShiftInfo(reconDateInput.value, cashForm._editingId);
            window.updateReconLivePreview();
        });
    }

    // Search fields
    document.getElementById("reconSearch").addEventListener("input", () => {
        renderCashReconciliation();
    });

    const reconMonthSelect = document.getElementById("reconMonthSelect");
    if (reconMonthSelect) {
        reconMonthSelect.addEventListener("change", (e) => {
            state.selectedReconMonth = e.target.value;
            const reconDateInput = document.getElementById("reconDate");
            if (reconDateInput && !cashForm._editingId) {
                if (state.selectedReconMonth === state.activeMonth) {
                    reconDateInput.value = getLocalDateString(new Date());
                } else {
                    reconDateInput.value = `${state.selectedReconMonth}-01`;
                }
            }
            renderPreviousShiftInfo(reconDateInput ? reconDateInput.value : "", cashForm._editingId);
            window.updateReconLivePreview();
            renderCashReconciliation();
        });
    }

    const allowNonFiftyEl = document.getElementById("allowNonFifty");
    if (allowNonFiftyEl) {
        allowNonFiftyEl.addEventListener("change", () => {
            window.updateDepositAmountConstraints();
            renderDepositsAndClosing();
        });
    }

    const depositDateEl = document.getElementById("depositDate");
    if (depositDateEl) {
        depositDateEl.addEventListener("change", () => {
            renderDepositsAndClosing();
        });
    }

    const depositMonthSelectEl = document.getElementById("depositMonthSelect");
    if (depositMonthSelectEl) {
        depositMonthSelectEl.addEventListener("change", (e) => {
            state.selectedDepositMonth = e.target.value;
            renderDepositsAndClosing();
        });
    }

    const closeMonthSelectEl = document.getElementById("closeMonthSelect");
    if (closeMonthSelectEl) {
        closeMonthSelectEl.addEventListener("change", () => {
            renderDepositsAndClosing();
        });
    }

    const closeMonthDateEl = document.getElementById("closeMonthDate");
    if (closeMonthDateEl) {
        closeMonthDateEl.addEventListener("change", () => {
            renderDepositsAndClosing();
        });
    }

    // 2. Bank Deposit Submission
    const depForm = document.getElementById("depositForm");
    depForm._editingId = null;

    const cancelDepositEditMode = () => {
        depForm._editingId = null;
        depForm.reset();
        const submitBtn = document.querySelector("#depositForm button[type='submit']");
        if (submitBtn) {
            submitBtn.textContent = "تأكيد عملية الإيداع";
            submitBtn.style.background = "";
        }
        const cancelBtn = document.getElementById("btnCancelDepositEdit");
        if (cancelBtn) cancelBtn.style.display = "none";
        window.updateDepositAmountConstraints();
        setDefaultDates();
        renderDepositsAndClosing();
    };

    const btnCancelDepositEdit = document.getElementById("btnCancelDepositEdit");
    if (btnCancelDepositEdit) {
        btnCancelDepositEdit.addEventListener("click", cancelDepositEditMode);
    }

    depForm.addEventListener("submit", (e) => {
        e.preventDefault();

        const date = document.getElementById("depositDate").value;
        const amount = Number(document.getElementById("depositAmount").value);
        const ref = document.getElementById("depositRef").value.trim();
        const targetMonthId = date.substring(0, 7);

        if (isCashMonthClosed(targetMonthId)) {
            showToast(`عذراً! شهر (${formatMonthArabic(targetMonthId)}) مغلق ومرحّل. يجب إلغاء تقفيل الشهر أولاً قبل إضافة أو تعديل إيداع فيه.`, "danger");
            return;
        }

        if (isNaN(amount) || amount <= 0) {
            showToast("خطأ: يرجى إدخال مبلغ إيداع صحيح أكبر من الصفر.", "danger");
            return;
        }

        // ── شرط 1: يجب أن يكون المبلغ من مضاعفات الـ 50 (ما لم يُفعّل خيار غير مضاعفات 50) ──
        const allowNonFifty = document.getElementById("allowNonFifty") && document.getElementById("allowNonFifty").checked;
        if (!allowNonFifty && amount % 50 !== 0) {
            showToast(`خطأ: مبلغ الإيداع (${amount} ${state.settings.currencySymbol}) يجب أن يكون من مضاعفات الـ 50 فقط (مثل: 50، 100، 150...).`, "danger");
            return;
        }

        // حساب الكاش المتاح بالدرج للشهر المستهدف (مع استرداد قيمة الإيداع القديم أثناء التعديل)
        let availableForDeposit = calculateAvailableCash(targetMonthId);
        if (depForm._editingId) {
            const existingDep = state.deposits.find(d => d.id === depForm._editingId);
            if (existingDep && existingDep.monthId === targetMonthId) {
                availableForDeposit += Number(existingDep.amount);
            }
        }

        if (amount > availableForDeposit) {
            const proceed = confirm(
                `تنبيه: مبلغ الإيداع (${formatNumber(amount)} ${state.settings.currencySymbol}) يتجاوز الكاش المتاح بالدرج حالياً (${formatNumber(availableForDeposit)} ${state.settings.currencySymbol})!\n\nهل تريد تأكيد تسجيل الإيداع بكامل قيمته (${formatNumber(amount)} ${state.settings.currencySymbol})؟ (سيظهر رصيد الدرج بالسالب لحين تسوية الفرق)`
            );
            if (!proceed) return;
        }

        // ── وضع التعديل ──
        if (depForm._editingId) {
            const idx = state.deposits.findIndex(d => d.id === depForm._editingId);
            if (idx !== -1) {
                const oldDep = state.deposits[idx];
                if (isCashMonthClosed(oldDep.monthId)) {
                    showToast(`عذراً! شهر (${formatMonthArabic(oldDep.monthId)}) مغلق ولا يمكن تعديله.`, "danger");
                    return;
                }
                const oldAmount = oldDep.amount;
                state.deposits[idx] = {
                    ...oldDep,
                    monthId: targetMonthId,
                    date,
                    amount,
                    reference: ref
                };
                logActivity("تعديل إيداع بنكي", `تعديل إيداع بتاريخ ${date} من ${oldAmount} إلى ${amount} ${state.settings.currencySymbol} - ${ref}.`);
                showToast(`تم تعديل عملية الإيداع بنجاح.`, "info");
            }
        } else {
            const nowMs = Date.now();
            state.deposits.push({
                id: "deposit-" + nowMs,
                createdAt: nowMs,
                monthId: targetMonthId,
                date,
                amount,
                reference: ref,
                performedBy: state.currentUser || "غير معروف"
            });

            logActivity("تسجيل إيداع بنكي", `إيداع مبلغ ${amount.toFixed(2)} ${state.settings.currencySymbol} بتاريخ ${date} في ${ref}.`);
            showToast(`تم إيداع مبلغ قدره ${amount.toFixed(2)} ${state.settings.currencySymbol} بنجاح وخصمه من الدرج.`, "success");
        }

        saveState();
        cancelDepositEditMode();
        renderAll();
    });

    // 3. Month End Closing & carry over
    const btnMonthClose = document.getElementById("btnMonthClose");
    btnMonthClose.addEventListener("click", () => {
        if (!isCurrentUserAdmin()) {
            showToast("عذراً! تقفيل الشهور المالية متاح لمدير النظام فقط.", "danger");
            return;
        }
        const select = document.getElementById("closeMonthSelect");
        if (!select || !select.value) {
            showToast("خطأ: لا يوجد شهر متاح للتقفيل.", "danger");
            return;
        }
        const targetMonth = select.value;
        
        // Determine cutoff date from the closing date field
        const closeDateInputEl = document.getElementById("closeMonthDate");
        const cutoffDate = (closeDateInputEl && closeDateInputEl.value) ? closeDateInputEl.value : null;
        
        // Calculate balances up to the selected closing date only
        let finalDrawerCash, finalSystemCash, startingDrawer, startingSystem, totalDepositsSum;
        if (cutoffDate) {
            const upToData = getCashLedgerUpToDate(targetMonth, cutoffDate);
            finalDrawerCash = upToData.remainingDrawer;
            finalSystemCash = upToData.remainingSystem;
            startingDrawer = upToData.startingDrawer;
            startingSystem = upToData.startingSystem;
            totalDepositsSum = upToData.deposits;
        } else {
            const ledger = getCashLedger();
            const monthData = ledger[targetMonth];
            if (!monthData) return;
            finalDrawerCash = monthData.remainingDrawer;
            finalSystemCash = monthData.remainingSystem;
            startingDrawer = monthData.startingDrawer;
            startingSystem = monthData.startingSystem;
            totalDepositsSum = monthData.deposits;
        }

        const closeDateLabel = cutoffDate ? ` حتى تاريخ ${cutoffDate}` : "";
        if (confirm(`هل أنت متأكد من تقفيل الشهر المالي (${formatMonthArabic(targetMonth)})${closeDateLabel}؟\n\nسيتم ترحيل رصيد الدرج (${finalDrawerCash.toFixed(2)} ${state.settings.currencySymbol}) ورصيد السيستم (${finalSystemCash.toFixed(2)} ${state.settings.currencySymbol}) كأرصدة افتتاحية للشهر التالي!`)) {
            const oldMonth = targetMonth;
            const closeDateVal = cutoffDate ? new Date(cutoffDate + "T00:00:00").toISOString() : new Date().toISOString();

            state.closedMonths.push({
                monthId: oldMonth,
                closeDate: closeDateVal,
                cutoffDate: cutoffDate || null,
                totalDeposits: totalDepositsSum,
                remainingBalance: finalDrawerCash,
                remainingSystemBalance: finalSystemCash,
                startingBalance: startingDrawer,
                startingSystemBalance: startingSystem
            });

            if (oldMonth === state.activeMonth) {
                const parts = oldMonth.split("-");
                let year = parseInt(parts[0]);
                let month = parseInt(parts[1]);
                month++;
                if (month > 12) {
                    month = 1;
                    year++;
                }
                const newMonthStr = `${year}-${String(month).padStart(2, '0')}`;
                state.activeMonth = newMonthStr;
                state.selectedReconMonth = newMonthStr;
                state.selectedDepositMonth = newMonthStr;
                
                state.carriedOverDrawerBalance = finalDrawerCash;
                state.carriedOverSystemBalance = finalSystemCash;
                state.carriedOverBalance = finalDrawerCash;
                
                showToast(`تم إغلاق شهر ${formatMonthArabic(oldMonth)} بنجاح وترحيل الأرصدة إلى شهر ${formatMonthArabic(newMonthStr)}!`, "success");
            } else {
                showToast(`تم تقفيل الشهر المالي ${formatMonthArabic(oldMonth)} بنجاح وترحيل أرصدته للشهور التالية.`, "success");
            }

            logActivity("تقفيل الشهر", `تقفيل شهر ${formatMonthArabic(oldMonth)}${closeDateLabel} وترحيل رصيد الدرج ${finalDrawerCash.toFixed(2)} ورصيد السيستم ${finalSystemCash.toFixed(2)} ${state.settings.currencySymbol} كافتتاحي للشهور التالية.`);
            saveState();
            renderAll();
            switchTab("dashboard");
        }
    });

    // 4. Petty Cash Received Batch (Add & Edit)
    const custodyRecForm = document.getElementById("custodyReceivedForm");
    custodyRecForm._editingId = null;

    const cancelCustodyRecEditMode = () => {
        custodyRecForm._editingId = null;
        custodyRecForm.reset();
        const submitBtn = document.getElementById("btnCustodyRecSubmit");
        if (submitBtn) {
            submitBtn.textContent = "حفظ دفعة العهدة";
            submitBtn.style.background = "";
        }
        const cancelBtn = document.getElementById("btnCancelCustodyRecEdit");
        if (cancelBtn) cancelBtn.style.display = "none";
        setDefaultDates();
    };

    const btnCancelCustodyRecEdit = document.getElementById("btnCancelCustodyRecEdit");
    if (btnCancelCustodyRecEdit) {
        btnCancelCustodyRecEdit.addEventListener("click", cancelCustodyRecEditMode);
    }

    custodyRecForm.addEventListener("submit", (e) => {
        e.preventDefault();

        const date = document.getElementById("custodyRecDate").value;
        const amount = Number(document.getElementById("custodyRecAmount").value);
        const person = document.getElementById("custodyRecPerson").value.trim();
        const targetMonth = date.substring(0, 7);

        if (isCustodyMonthClosed(targetMonth)) {
            showToast(`عذراً! شهر العهدة (${formatMonthArabic(targetMonth)}) مغلق ومرحّل. يجب إلغاء تقفيله أولاً قبل الإضافة أو التعديل.`, "danger");
            return;
        }

        if (isNaN(amount) || amount <= 0) {
            showToast("خطأ: يرجى إدخال مبلغ عهدة صحيح أكبر من الصفر.", "danger");
            return;
        }

        if (custodyRecForm._editingId) {
            const idx = state.custodyReceived.findIndex(c => c.id === custodyRecForm._editingId);
            if (idx !== -1) {
                const oldRec = state.custodyReceived[idx];
                const oldMonth = oldRec.date ? oldRec.date.substring(0, 7) : "";
                if (isCustodyMonthClosed(oldMonth)) {
                    showToast(`عذراً! شهر العهدة (${formatMonthArabic(oldMonth)}) مغلق ولا يمكن تعديله.`, "danger");
                    return;
                }
                state.custodyReceived[idx] = {
                    ...oldRec,
                    date,
                    amount,
                    recipient: person
                };
                logActivity("تعديل دفعة عهدة", `تعديل دفعة عهدة بتاريخ ${date} من ${oldRec.amount} إلى ${amount.toFixed(2)} ${state.settings.currencySymbol} للمستلم (${person}).`);
                showToast("تم تعديل دفعة العهدة المستلمة بنجاح.", "info");
            }
        } else {
            const nowMs = Date.now();
            state.custodyReceived.push({
                id: "custody-rec-" + nowMs,
                createdAt: nowMs,
                date,
                amount,
                recipient: person,
                performedBy: state.currentUser || "غير معروف"
            });
            logActivity("استلام دفعة عهدة", `تسجيل استلام دفعة عهدة بقيمة ${amount.toFixed(2)} ${state.settings.currencySymbol} للمستلم ${person}.`);
            showToast(`تم تسجيل دفعة العهدة بقيمة ${amount.toFixed(2)} ${state.settings.currencySymbol} المستلمة بنجاح.`, "success");
        }

        saveState();
        cancelCustodyRecEditMode();
        renderAll();
    });

    // 5. Custody Expense Submission (Add & Edit)
    const expForm = document.getElementById("custodyExpenseForm");
    expForm._editingId = null;

    const expAmountInput = document.getElementById("expAmount");
    const expTotalAmountInput = document.getElementById("expTotalAmount");
    const expTaxTypeInput = document.getElementById("expTaxType");
    const expTaxValueInput = document.getElementById("expTaxValue");
    let lastEditedField = "net";

    const cancelExpenseEditMode = () => {
        expForm._editingId = null;
        expForm.reset();
        lastEditedField = "net";
        const submitBtn = document.getElementById("btnExpenseSubmit");
        if (submitBtn) {
            submitBtn.textContent = "تأكيد تسجيل المصروف";
            submitBtn.style.background = "";
        }
        const cancelBtn = document.getElementById("btnCancelExpenseEdit");
        if (cancelBtn) cancelBtn.style.display = "none";
        if (window.syncExpensePaymentSourceUI) window.syncExpensePaymentSourceUI(false);
        setDefaultDates();
        resetExpenseLiveBox();
        if (window.updateExpenseLivePreview) window.updateExpenseLivePreview();
    };

    const btnCancelExpenseEdit = document.getElementById("btnCancelExpenseEdit");
    if (btnCancelExpenseEdit) {
        btnCancelExpenseEdit.addEventListener("click", cancelExpenseEditMode);
    }

    expForm.addEventListener("submit", (e) => {
        e.preventDefault();

        const date = document.getElementById("expDate").value;
        const amount = Number(document.getElementById("expAmount").value);
        const destination = document.getElementById("expDestination").value.trim();
        const category = document.getElementById("expCategory").value;
        const taxType = document.getElementById("expTaxType").value;
        const taxVal = Number(document.getElementById("expTaxValue").value) || 0;
        const notes = document.getElementById("expNotes").value.trim();
        const paymentSource = getActiveExpensePaymentSource();
        const targetMonth = date.substring(0, 7);

        if (isCustodyMonthClosed(targetMonth)) {
            showToast(`عذراً! شهر العهدة (${formatMonthArabic(targetMonth)}) مغلق ومرحّل. يجب إلغاء تقفيله أولاً قبل الإضافة أو التعديل.`, "danger");
            return;
        }
        if (paymentSource === "drawer" && isCashMonthClosed(targetMonth)) {
            showToast(`عذراً! لا يمكن الصرف من الدرج لأن شهر الكاش (${formatMonthArabic(targetMonth)}) مغلق ومرحّل.`, "danger");
            return;
        }

        // Calculate tax and total
        let taxAmount = 0;
        if (taxType === "percent") {
            taxAmount = amount * (taxVal / 100);
        } else if (taxType === "amount") {
            taxAmount = taxVal;
        }

        const totalAmount = amount + taxAmount;
        if (isNaN(totalAmount) || totalAmount <= 0) {
            showToast("خطأ: يرجى إدخال مبلغ مصروف صحيح أكبر من الصفر.", "danger");
            return;
        }

        // Validation against selected payment source (Custody vs Drawer Cash)
        if (paymentSource === "drawer") {
            let availableDrawer = calculateAvailableCash(targetMonth);
            if (expForm._editingId) {
                const oldExp = state.expenses.find(ex => ex.id === expForm._editingId);
                if (oldExp && isDrawerPaidExpense(oldExp) && oldExp.date && oldExp.date.startsWith(targetMonth)) {
                    availableDrawer += Number(oldExp.totalAmount);
                }
            }
            if (totalAmount > availableDrawer) {
                if (!confirm(`تنبيه: إجمالي الفاتورة (${totalAmount.toFixed(2)} ${state.settings.currencySymbol}) يتجاوز الكاش المتاح بالدرج حالياً لهذا الشهر (${availableDrawer.toFixed(2)} ${state.settings.currencySymbol})!\n\nهل تريد تسجيل المصروف من الدرج على أي حال؟`)) {
                    return;
                }
            }
        } else {
            const ledger = getCustodyLedger();
            const monthData = ledger[targetMonth] || { remaining: 0 };
            let remainingCustody = monthData.remaining;
            if (expForm._editingId) {
                const oldExp = state.expenses.find(ex => ex.id === expForm._editingId);
                if (oldExp && !isDrawerPaidExpense(oldExp) && oldExp.date && oldExp.date.startsWith(targetMonth)) {
                    remainingCustody += Number(oldExp.totalAmount);
                }
            }

            if (totalAmount > remainingCustody) {
                if (!confirm(`تنبيه: إجمالي مبلغ الفاتورة (${totalAmount.toFixed(2)} ${state.settings.currencySymbol}) يتجاوز رصيد العهدة المتوفر حالياً لهذا الشهر (${remainingCustody.toFixed(2)} ${state.settings.currencySymbol})!\n\nهل تريد تسجيل هذا البند على أي حال؟ (سينتج رصيد عهدة سالب)`)) {
                    return;
                }
            }
        }

        const sourceLabel = paymentSource === "drawer" ? "من الدرج" : "من العهدة";

        if (expForm._editingId) {
            const idx = state.expenses.findIndex(ex => ex.id === expForm._editingId);
            if (idx !== -1) {
                const oldExp = state.expenses[idx];
                const oldMonth = oldExp.date ? oldExp.date.substring(0, 7) : "";
                if (isCustodyMonthClosed(oldMonth)) {
                    showToast(`عذراً! شهر العهدة (${formatMonthArabic(oldMonth)}) مغلق ولا يمكن تعديله.`, "danger");
                    return;
                }
                if (isDrawerPaidExpense(oldExp) && isCashMonthClosed(oldMonth)) {
                    showToast(`عذراً! شهر الكاش (${formatMonthArabic(oldMonth)}) مغلق ولا يمكن تعديل مصروف سُحب من درجه.`, "danger");
                    return;
                }
                state.expenses[idx] = {
                    ...oldExp,
                    date,
                    amount,
                    destination,
                    category,
                    taxType,
                    taxValue: taxVal,
                    taxAmount,
                    totalAmount,
                    paymentSource,
                    notes
                };
                logActivity("تعديل مصروف عهدة", `تعديل مصروف (${sourceLabel}) بتاريخ ${date} بقيمة إجمالية ${totalAmount.toFixed(2)} ${state.settings.currencySymbol} إلى جهة (${destination}).`);
                showToast(`تم تعديل بند مصروف العهدة (${sourceLabel}) بنجاح.`, "info");
            }
        } else {
            const nowMs = Date.now();
            state.expenses.push({
                id: "exp-" + nowMs,
                createdAt: nowMs,
                date,
                amount,
                destination,
                category,
                taxType,
                taxValue: taxVal,
                taxAmount,
                totalAmount,
                paymentSource,
                notes,
                performedBy: state.currentUser || "غير معروف"
            });
            logActivity("تسجيل مصروف عهدة", `تسجيل مصروف (${sourceLabel}) بقيمة إجمالية ${totalAmount.toFixed(2)} ${state.settings.currencySymbol} إلى جهة (${destination}) فئة (${category}).`);
            showToast(`تم تسجيل مصروف العهدة (${sourceLabel}) بقيمة إجمالية ${totalAmount.toFixed(2)} ${state.settings.currencySymbol} بنجاح.`, "success");
        }

        saveState();
        cancelExpenseEditMode();
        renderAll();
    });

    // Live calculations for expense form
    window.updateExpenseLivePreview = (source = null) => {
        if (source === "net") lastEditedField = "net";
        if (source === "total") lastEditedField = "total";

        const type = expTaxTypeInput.value;
        const val = Number(expTaxValueInput.value) || 0;
        const valLabel = document.getElementById("expTaxValueLabel");
        
        if (type === "none") {
            expTaxValueInput.style.display = "none";
            valLabel.style.display = "none";
        } else {
            expTaxValueInput.style.display = "block";
            valLabel.style.display = "block";
            valLabel.textContent = type === "percent" ? "نسبة الضريبة (%)" : `قيمة الضريبة (${state.settings.currencySymbol})`;
        }

        const dateInput = document.getElementById("expDate");
        const targetMonth = (dateInput && dateInput.value) ? dateInput.value.substring(0, 7) : (state.activeCustodyMonth || state.activeMonth);
        const paymentSource = getActiveExpensePaymentSource();

        // Always update the available source balance hint
        let availableSourceBalance = 0;
        if (paymentSource === "drawer") {
            availableSourceBalance = calculateAvailableCash(targetMonth);
            if (expForm._editingId) {
                const oldExp = state.expenses.find(ex => ex.id === expForm._editingId);
                if (oldExp && isDrawerPaidExpense(oldExp) && oldExp.date && oldExp.date.startsWith(targetMonth)) {
                    availableSourceBalance += Number(oldExp.totalAmount);
                }
            }
        } else {
            const custodyLedger = getCustodyLedger();
            const monthData = custodyLedger[targetMonth] || { remaining: 0 };
            availableSourceBalance = monthData.remaining;
            if (expForm._editingId) {
                const oldExp = state.expenses.find(ex => ex.id === expForm._editingId);
                if (oldExp && !isDrawerPaidExpense(oldExp) && oldExp.date && oldExp.date.startsWith(targetMonth)) {
                    availableSourceBalance += Number(oldExp.totalAmount);
                }
            }
        }

        const sourceHintEl = document.getElementById("expSourceBalanceHint");
        if (sourceHintEl) {
            sourceHintEl.textContent = paymentSource === "drawer"
                ? `الكاش المتاح بالدرج لشهر (${formatMonthArabic(targetMonth)}): ${formatNumber(availableSourceBalance)} ${state.settings.currencySymbol}`
                : `المتاح في رصيد العهدة لشهر (${formatMonthArabic(targetMonth)}): ${formatNumber(availableSourceBalance)} ${state.settings.currencySymbol}`;
        }

        let net = 0;
        let total = 0;
        let tax = 0;

        if (lastEditedField === "net") {
            if (expAmountInput.value === "") {
                expTotalAmountInput.value = "";
                resetExpenseLiveBox();
                return;
            }
            net = Number(expAmountInput.value) || 0;
            if (type === "percent") {
                tax = net * (val / 100);
            } else if (type === "amount") {
                tax = val;
            }
            total = net + tax;
            expTotalAmountInput.value = total.toFixed(2);
        } else {
            if (expTotalAmountInput.value === "") {
                expAmountInput.value = "";
                resetExpenseLiveBox();
                return;
            }
            total = Number(expTotalAmountInput.value) || 0;
            if (type === "percent") {
                net = total / (1 + val / 100);
                tax = total - net;
            } else if (type === "amount") {
                net = Math.max(0, total - val);
                tax = val;
            } else {
                net = total;
                tax = 0;
            }
            expAmountInput.value = net.toFixed(2);
        }

        document.getElementById("expLiveTaxVal").textContent = `${tax.toFixed(2)} ${state.settings.currencySymbol}`;
        document.getElementById("expLiveTotalVal").textContent = `${total.toFixed(2)} ${state.settings.currencySymbol}`;

        const warnEl = document.getElementById("expenseLimitWarning");
        const warnTextEl = document.getElementById("expenseLimitWarningText");
        if (warnTextEl) {
            warnTextEl.textContent = paymentSource === "drawer"
                ? "تنبيه: المبلغ الإجمالي يتجاوز الكاش المتاح بالدرج!"
                : "تنبيه: المبلغ الإجمالي يتجاوز العهدة المتاحة!";
        }
        warnEl.style.display = total > availableSourceBalance ? "flex" : "none";
    };

    const expPaymentSourceSelect = document.getElementById("expPaymentSource");
    if (expPaymentSourceSelect) {
        expPaymentSourceSelect.addEventListener("change", () => window.updateExpenseLivePreview());
    }

    expAmountInput.addEventListener("input", () => window.updateExpenseLivePreview("net"));
    expTotalAmountInput.addEventListener("input", () => window.updateExpenseLivePreview("total"));
    expTaxTypeInput.addEventListener("change", () => window.updateExpenseLivePreview());
    expTaxValueInput.addEventListener("input", () => window.updateExpenseLivePreview());
    document.getElementById("expDate").addEventListener("change", () => window.updateExpenseLivePreview());

    // Filters for Expenses list
    document.getElementById("filterCategory").addEventListener("change", () => {
        renderCustody();
    });
    document.getElementById("searchExpense").addEventListener("input", () => {
        renderCustody();
    });

    const custodyMonthSelect = document.getElementById("custodyMonthSelect");
    if (custodyMonthSelect) {
        custodyMonthSelect.addEventListener("change", (e) => {
            state.selectedCustodyMonth = e.target.value;
            renderCustody();
        });
    }

    const btnCustodyMonthClose = document.getElementById("btnCustodyMonthClose");
    if (btnCustodyMonthClose) {
        btnCustodyMonthClose.addEventListener("click", () => {
            if (!isCurrentUserAdmin()) {
                showToast("عذراً! تقفيل شهور العهدة متاح لمدير النظام فقط.", "danger");
                return;
            }
            const activeCustMonth = state.activeCustodyMonth || state.activeMonth;
            const targetMonth = state.selectedCustodyMonth || activeCustMonth;
            if (isCustodyMonthClosed(targetMonth)) {
                showToast("هذا الشهر مقفل بالفعل.", "warning");
                return;
            }

            const closeDateEl = document.getElementById("custodyCloseDate");
            const cutoffDate = (closeDateEl && closeDateEl.value) ? closeDateEl.value : null;
            const monthData = cutoffDate
                ? getCustodyLedgerUpToDate(targetMonth, cutoffDate)
                : (getCustodyLedger()[targetMonth] || { starting: 0, received: 0, spent: 0, tax: 0, remaining: 0 });
            const closeDateLabel = cutoffDate ? ` حتى تاريخ ${cutoffDate}` : "";
            
            if (confirm(`هل أنت متأكد من تقفيل شهر العهدة (${formatMonthArabic(targetMonth)})${closeDateLabel}؟\n\nسيتم ترحيل رصيد العهدة المتبقي (${formatNumber(monthData.remaining)} ${state.settings.currencySymbol}) كرصيد افتتاحي للشهر التالي!`)) {
                if (!state.closedCustodyMonths) state.closedCustodyMonths = [];
                state.closedCustodyMonths.push({
                    monthId: targetMonth,
                    closeDate: cutoffDate ? new Date(cutoffDate + "T00:00:00").toISOString() : new Date().toISOString(),
                    cutoffDate: cutoffDate || null,
                    startingBalance: monthData.starting,
                    received: monthData.received,
                    spent: monthData.spent,
                    remaining: monthData.remaining,
                    tax: monthData.tax
                });
                
                if (targetMonth === activeCustMonth) {
                    const parts = targetMonth.split("-");
                    let year = parseInt(parts[0]);
                    let month = parseInt(parts[1]);
                    month++;
                    if (month > 12) {
                        month = 1;
                        year++;
                    }
                    const newMonthStr = `${year}-${String(month).padStart(2, '0')}`;
                    state.activeCustodyMonth = newMonthStr;
                    state.carriedOverCustodyBalance = monthData.remaining;
                    state.selectedCustodyMonth = newMonthStr;
                }
                
                logActivity("تقفيل شهر العهدة", `تقفيل شهر العهدة ${formatMonthArabic(targetMonth)}${closeDateLabel} وترحيل رصيد ${monthData.remaining.toFixed(2)} ${state.settings.currencySymbol}.`);
                saveState();
                showToast(`تم إغلاق شهر العهدة ${formatMonthArabic(targetMonth)} بنجاح وترحيل الرصيد!`, "success");
                renderAll();
            }
        });
    }

    // 6. Pharmacy Settings Submission
    const settingsForm = document.getElementById("settingsForm");
    settingsForm.addEventListener("submit", (e) => {
        e.preventDefault();
        if (!isCurrentUserAdmin()) {
            showToast("عذراً! تعديل إعدادات الصيدلية متاح لمدير النظام فقط.", "danger");
            return;
        }

        const name = document.getElementById("settingsPharmacyName").value.trim();
        const country = document.getElementById("settingsCountry").value;
        const currency = document.getElementById("settingsCurrency").value;
        const allowFromDrawerEl = document.getElementById("settingsAllowCustodyFromDrawer");
        const allowCustodyFromDrawer = Boolean(allowFromDrawerEl && allowFromDrawerEl.checked);
        const posLockModeEl = document.getElementById("settingsPosLockMode");
        const posLockMode = (posLockModeEl && ["daily", "shift", "unlimited"].includes(posLockModeEl.value))
            ? posLockModeEl.value
            : (state.settings.posLockMode || "daily");

        state.settings.pharmacyName = name;
        state.settings.country = country;
        state.settings.currencySymbol = currency;
        state.settings.allowCustodyFromDrawer = allowCustodyFromDrawer;
        state.settings.posLockMode = posLockMode;

        logActivity("تحديث الإعدادات", `تحديث إعدادات الصيدلية (${name} - العملة: ${currency} - الصرف من الدرج للعهدة: ${allowCustodyFromDrawer ? 'مفعل' : 'معطل'} - قفل فتح/غلق جوليب: ${posLockMode}).`);
        saveState();
        showToast("تم حفظ إعدادات الصيدلية وتحديث صلاحيات الصرف والعملات بنجاح.", "success");
        renderAll();
    });

    // Image upload handler for settings logo
    const logoFileInput = document.getElementById("logoFileInput");
    logoFileInput.addEventListener("change", (e) => {
        if (!isCurrentUserAdmin()) {
            showToast("عذراً! تغيير الشعار متاح لمدير النظام فقط.", "danger");
            return;
        }
        const file = e.target.files[0];
        if (!file) return;

        if (file.size > 2 * 1024 * 1024) {
            showToast("فشل التحميل! حجم الشعار كبير جداً، الحد الأقصى المسموح به هو 2 ميجابايت.", "danger");
            return;
        }

        const reader = new FileReader();
        reader.onload = (event) => {
            state.settings.pharmacyLogo = event.target.result;
            logActivity("تحديث الشعار", "تم رفع شعار جديد للصيدلية.");
            saveState();
            showToast("تم رفع وتثبيت شعار الصيدلية بنجاح.", "success");
            renderBranding();
        };
        reader.readAsDataURL(file);
    });

    // Reset logo
    const btnResetLogo = document.getElementById("btnResetLogo");
    btnResetLogo.addEventListener("click", () => {
        if (!isCurrentUserAdmin()) {
            showToast("عذراً! حذف الشعار متاح لمدير النظام فقط.", "danger");
            return;
        }
        state.settings.pharmacyLogo = null;
        logActivity("حذف الشعار", "تمت إزالة شعار الصيدلية والعودة للشعار الافتراضي.");
        saveState();
        showToast("تم إزالة شعار الصيدلية والعودة للشعار الافتراضي.", "info");
        renderBranding();
        logoFileInput.value = "";
    });

    // 7. Data backup export & import
    const btnExportBackup = document.getElementById("btnExportBackup");
    btnExportBackup.addEventListener("click", () => {
        if (!isCurrentUserAdmin()) {
            showToast("عذراً! تصدير النسخة الاحتياطية متاح لمدير النظام فقط.", "danger");
            return;
        }
        logActivity("تصدير نسخة احتياطية", "تم تصدير ملف النسخة الاحتياطية للنظام (JSON).");
        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(state, null, 2));
        const dlAnchorElem = document.createElement('a');
        dlAnchorElem.setAttribute("href", dataStr);
        dlAnchorElem.setAttribute("download", `نسخة_احتياطية_صيدلية_${(state.settings.pharmacyName || "الوفاء").replace(/\s+/g, '_')}_${getLocalDateString(new Date())}.json`);
        dlAnchorElem.click();
        showToast("تم إنشاء وتنزيل ملف النسخة الاحتياطية بنجاح.", "success");
    });

    const btnImportBackup = document.getElementById("btnImportBackup");
    const importBackupFileInput = document.getElementById("importBackupFileInput");
    if (btnImportBackup && importBackupFileInput) {
        btnImportBackup.addEventListener("click", () => {
            if (!isCurrentUserAdmin()) {
                showToast("عذراً! استيراد النسخة الاحتياطية متاح لمدير النظام فقط.", "danger");
                return;
            }
            importBackupFileInput.value = "";
            importBackupFileInput.click();
        });

        importBackupFileInput.addEventListener("change", (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = (event) => {
                try {
                    const parsedRaw = JSON.parse(event.target.result);
                    const imported = (parsedRaw && parsedRaw.state && typeof parsedRaw.state === "object") ? parsedRaw.state : parsedRaw;
                    const isValidBackup = imported && typeof imported === "object" && (
                        Array.isArray(imported.reconciliations) ||
                        Array.isArray(imported.deposits) ||
                        Array.isArray(imported.expenses) ||
                        imported.settings !== undefined
                    );
                    if (!isValidBackup) {
                        showToast("خطأ: الملف المختار ليس ملف نسخة احتياطية صالحاً لهذا البرنامج!", "danger");
                        return;
                    }

                    if (!confirm("هل أنت متأكد من استعادة بيانات النسخة الاحتياطية؟\n\nسيتم استبدال كافة البيانات الحالية بالبيانات الموجودة داخل الملف المختار ومزامنتها لجميع المتصفحات!")) {
                        return;
                    }

                    // Ensure primary admin account exists in imported data
                    if (!Array.isArray(imported.users) || imported.users.length === 0) {
                        imported.users = [{ id: "user-admin", username: "admin", password: "123", role: "admin" }];
                    } else {
                        const hasAdmin = imported.users.some(u => u.username === "admin");
                        if (!hasAdmin) {
                            const oldAyman = imported.users.find(u => u.username === "ايمن" || u.id === "user-admin");
                            if (oldAyman) {
                                oldAyman.username = "admin";
                                oldAyman.password = "123";
                                oldAyman.role = "admin";
                            } else {
                                imported.users.unshift({ id: "user-admin", username: "admin", password: "123", role: "admin" });
                            }
                        }
                    }
                    imported._adminAccountMigrated = true;
                    delete imported._isUntouchedDefault;

                    const activeSessionUser = state.currentUser || "admin";
                    const restoredUserExists = imported.users.some(u => u.username === activeSessionUser);
                    const finalSessionUser = restoredUserExists ? activeSessionUser : "admin";
                    sessionStorage.setItem("pharmacy_session_user", finalSessionUser);

                    state = imported;
                    normalizeStateStructure(state);
                    state.currentUser = finalSessionUser;
                    applyTheme();
                    logActivity("استيراد نسخة احتياطية", `تم استعادة نسخة احتياطية من الملف (${file.name}).`);
                    saveState();
                    setDefaultDates();
                    renderAll();
                    switchTab("dashboard");
                    showToast("تم استيراد واستعادة النسخة الاحتياطية ومزامنتها بنجاح!", "success");
                } catch (err) {
                    console.error("Backup import error:", err);
                    showToast("فشل استيراد الملف! تأكد من اختيار ملف JSON سليم غير تالف.", "danger");
                }
            };
            reader.readAsText(file, "utf-8");
        });
    }

    // 8. Hard Reset All Data
    const btnResetAllData = document.getElementById("btnResetAllData");
    btnResetAllData.addEventListener("click", () => {
        if (!isCurrentUserAdmin()) {
            showToast("عذراً! مسح البيانات وإعادة التهيئة متاح لمدير النظام فقط.", "danger");
            return;
        }
        if (confirm("تحذير هام جداً!\n\nهل أنت متأكد من مسح كافة البيانات المالية والعهد واللوجو المرفوع وإعادة تهيئة البرنامج بالكامل؟ لا يمكن التراجع عن هذا الإجراء!")) {
            localStorage.removeItem("pharmacy_financial_state");
            sessionStorage.removeItem("pharmacy_session_user");

            state.settings = {
                pharmacyName: "صيدلية الوفاء النموذجية",
                pharmacyLogo: null,
                country: "مصر",
                currencySymbol: "ج.م",
                allowCustodyFromDrawer: false,
                posLockMode: "daily"
            };
            state.activeMonth = getCurrentYearMonthString();
            state.carriedOverBalance = 0;
            state.carriedOverDrawerBalance = 0;
            state.carriedOverSystemBalance = 0;
            state.carriedOverCustodyBalance = 0;
            state.activeCustodyMonth = getCurrentYearMonthString();
            state.closedCustodyMonths = [];
            state.reconciliations = [];
            state.posOpeningCounts = [];
            state.posSessions = [];
            state.deposits = [];
            state.closedMonths = [];
            state.custodyReceived = [];
            state.expenses = [];
            state.employees = [];
            state.activeEmployeeId = null;
            state.selectedReconMonth = null;
            state.selectedDepositMonth = null;
            state.selectedCustodyMonth = null;
            state.selectedOvertimeMonth = null;
            state.selectedReportMonth = null;
            state._adminAccountMigrated = true;
            state.users = [
                { id: "user-admin", username: "admin", password: "123", role: "admin" }
            ];
            state.activityLogs = [];
            state.theme = "dark";
            state.currentUser = null;

            saveState();
            applyTheme();
            setDefaultDates();
            showToast("تم تهيئة البرنامج ومسح كافة البيانات بنجاح.", "danger");
            renderAll();
        }
    });

    // 9. PDF EXPORT BUTTON HANDLER
    const btnExportPDF = document.getElementById("btnExportPDF");
    btnExportPDF.addEventListener("click", generateCustodyPDF);

    // 10. Employee Form Submission
    const empForm = document.getElementById("employeeForm");
    if (empForm) {
        empForm.addEventListener("submit", (e) => {
            e.preventDefault();
            if (!isCurrentUserAdmin()) {
                showToast("عذراً! إدارة الموظفين متاحة لمدير النظام فقط.", "danger");
                return;
            }
            const id = document.getElementById("employeeId").value;
            const name = document.getElementById("employeeName").value.trim();

            if (id) {
                const emp = state.employees.find(e => e.id === id);
                if (emp) {
                    emp.name = name;
                    showToast("تم تحديث بيانات الموظف بنجاح.", "success");
                    logActivity("تعديل موظف", `تم تعديل بيانات الموظف ${name}.`);
                }
            } else {
                const newEmp = {
                    id: "emp-" + Date.now(),
                    name,
                    overtimeHours: {},
                    dayStatuses: {},
                    basicSalary: 0,
                    allowances: 0,
                    normalRate: 0,
                    fridayRate: 0
                };
                state.employees.push(newEmp);
                state.activeEmployeeId = newEmp.id;
                showToast("تم تسجيل الموظف الجديد بنجاح.", "success");
                logActivity("إضافة موظف", `تم تسجيل موظف جديد باسم ${name}.`);
            }
            saveState();
            resetEmployeeForm();
            renderOvertime();
        });
    }

    // Cancel Employee Edit Button
    const btnCancelEmployeeEdit = document.getElementById("btnCancelEmployeeEdit");
    if (btnCancelEmployeeEdit) {
        btnCancelEmployeeEdit.addEventListener("click", () => {
            resetEmployeeForm();
        });
    }

    const overtimeMonthSelect = document.getElementById("overtimeMonthSelect");
    if (overtimeMonthSelect) {
        overtimeMonthSelect.addEventListener("change", (e) => {
            state.selectedOvertimeMonth = e.target.value;
            renderOvertime();
        });
    }

    // Apply Bulk Overtime
    const btnApplyBulkOvertime = document.getElementById("btnApplyBulkOvertime");
    if (btnApplyBulkOvertime) {
        btnApplyBulkOvertime.addEventListener("click", () => {
            const bulkHoursInput = document.getElementById("bulkOvertimeHours");
            const hours = Number(bulkHoursInput.value);
            if (isNaN(hours) || hours < 0 || hours > 24) {
                showToast("الرجاء إدخال عدد ساعات صحيح بين 0 و 24.", "danger");
                return;
            }

            if (!state.activeEmployeeId) {
                showToast("يرجى اختيار موظف أولاً.", "warning");
                return;
            }
            const emp = state.employees.find(e => e.id === state.activeEmployeeId);
            if (!emp) return;

            const targetMonth = state.selectedOvertimeMonth || state.activeMonth;
            const parts = targetMonth.split("-");
            const year = parseInt(parts[0]);
            const monthNum = parseInt(parts[1]);
            const numDays = new Date(year, monthNum, 0).getDate();

            if (!emp.overtimeHours) emp.overtimeHours = {};

            for (let day = 1; day <= numDays; day++) {
                const dayStr = String(day).padStart(2, '0');
                const dayDate = `${targetMonth}-${dayStr}`;
                emp.overtimeHours[dayDate] = hours;
            }

            logActivity("تطبيق إضافي موحد", `تعيين ${hours} ساعة إضافية لجميع أيام شهر ${formatMonthArabic(targetMonth)} للموظف (${emp.name}).`);
            saveState();
            showToast(`تم تعيين ${hours} ساعة إضافية لجميع أيام شهر ${formatMonthArabic(targetMonth)} للموظف (${emp.name}).`, "success");
            renderOvertime();
        });
    }

    // Copy Excel Text
    const btnCopyExcelText = document.getElementById("btnCopyExcelText");
    if (btnCopyExcelText) {
        btnCopyExcelText.addEventListener("click", () => {
            const excelString = document.getElementById("excelOvertimeString").value;
            navigator.clipboard.writeText(excelString)
                .then(() => {
                    showToast("تم نسخ نص الإكسيل المختصر إلى الحافظة بنجاح!", "success");
                })
                .catch(err => {
                    console.error("Could not copy text: ", err);
                    showToast("فشل في نسخ النص تلقائياً، يرجى نسخه يدوياً.", "danger");
                });
        });
    }

    // Export Reconciliations PDF
    const btnExportReconsPDF = document.getElementById("btnExportReconsPDF");
    if (btnExportReconsPDF) {
        btnExportReconsPDF.addEventListener("click", generateReconciliationsPDF);
    }

    // Print Monthly Report PDF
    const btnPrintReportPDF = document.getElementById("btnPrintReportPDF");
    if (btnPrintReportPDF) {
        btnPrintReportPDF.addEventListener("click", generateMonthlyReportPDF);
    }

    const reportsMonthSelect = document.getElementById("reportsMonthSelect");
    if (reportsMonthSelect) {
        reportsMonthSelect.addEventListener("change", (e) => {
            state.selectedReportMonth = e.target.value;
            renderReports();
        });
    }

    // Persist & recalculate salary breakdown on input of basic salary, allowances or rates
    const salaryBasicInput = document.getElementById("salaryBasicInput");
    const salaryAllowancesInput = document.getElementById("salaryAllowancesInput");
    const salaryNormalRateInput = document.getElementById("salaryNormalRateInput");
    const salaryFridayRateInput = document.getElementById("salaryFridayRateInput");

    const handleSalaryInputsChange = () => {
        const activeEmp = state.employees.find(e => e.id === state.activeEmployeeId);
        if (activeEmp) {
            activeEmp.basicSalary = salaryBasicInput && salaryBasicInput.value !== "" ? Number(salaryBasicInput.value) : 0;
            activeEmp.allowances = salaryAllowancesInput && salaryAllowancesInput.value !== "" ? Number(salaryAllowancesInput.value) : 0;
            activeEmp.normalRate = salaryNormalRateInput && salaryNormalRateInput.value !== "" ? Number(salaryNormalRateInput.value) : 0;
            activeEmp.fridayRate = salaryFridayRateInput && salaryFridayRateInput.value !== "" ? Number(salaryFridayRateInput.value) : 0;
            saveState();
        }
        updateExpectedSalaryDisplay();
    };

    if (salaryBasicInput) salaryBasicInput.addEventListener("input", handleSalaryInputsChange);
    if (salaryAllowancesInput) salaryAllowancesInput.addEventListener("input", handleSalaryInputsChange);
    if (salaryNormalRateInput) salaryNormalRateInput.addEventListener("input", handleSalaryInputsChange);
    if (salaryFridayRateInput) salaryFridayRateInput.addEventListener("input", handleSalaryInputsChange);
}

// Helper to update the salary breakdown fields in UI
function updateSalaryUI(calc) {
    document.getElementById("salaryNormalHoursVal").textContent = `${calc.normalHours} ساعة`;
    document.getElementById("salaryNormalPayVal").textContent = `${formatNumber(calc.normalPay)}`;
    document.getElementById("salaryFridayHoursVal").textContent = `${calc.fridayHours} ساعة`;
    document.getElementById("salaryFridayPayVal").textContent = `${formatNumber(calc.fridayPay)}`;
    
    const holidayHoursEl = document.getElementById("salaryHolidayHoursVal");
    const holidayPayEl = document.getElementById("salaryHolidayPayVal");
    if (holidayHoursEl) {
        holidayHoursEl.textContent = `${calc.holidayHours} ساعة`;
    }
    if (holidayPayEl) {
        holidayPayEl.textContent = `${formatNumber(calc.holidayPay)}`;
    }
    
    const absenceDaysEl = document.getElementById("salaryAbsenceDaysVal");
    const absenceDeductionEl = document.getElementById("salaryAbsenceDeductionVal");
    if (absenceDaysEl) {
        absenceDaysEl.textContent = calc.absenceDaysCount || 0;
    }
    if (absenceDeductionEl) {
        absenceDeductionEl.textContent = `${formatNumber(calc.absenceDeduction || 0)}`;
    }
    
    document.getElementById("salaryTotalExpectedVal").textContent = `${formatNumber(calc.totalExpected)}`;
}

// Update expected salary breakdown display in real-time
function updateExpectedSalaryDisplay() {
    const activeEmp = state.employees.find(e => e.id === state.activeEmployeeId);
    if (!activeEmp) return;
    const targetMonth = state.selectedOvertimeMonth || state.activeMonth;
    const calc = calculateEmployeeSalary(activeEmp, targetMonth);
    updateSalaryUI(calc);
}

// -------------------------------------------------------------
// DELETION & EDIT CONTROLLERS
// -------------------------------------------------------------
window.deleteReconciliation = function(id) {
    const recon = state.reconciliations.find(r => r.id === id);
    if (!recon) return;

    if (isCashMonthClosed(recon.monthId)) {
        showToast(`عذراً! شهر (${formatMonthArabic(recon.monthId)}) مغلق ولا يمكن حذف تسوياته قبل إلغاء التقفيل.`, "danger");
        return;
    }

    if (!isCurrentUserAdmin() && recon.performedBy !== state.currentUser) {
        showToast("فشلت العملية! لا يمكنك حذف تسوية سجلها مستخدم آخر.", "danger");
        return;
    }

    if (confirm("هل تريد حذف عملية تسوية الكاش هذه من السجل؟")) {
        state.reconciliations = state.reconciliations.filter(r => r.id !== id);
        if (Array.isArray(state.posOpeningCounts)) {
            state.posOpeningCounts.forEach(oc => {
                if (oc && oc.closedReconId === id) {
                    oc.closedReconId = null;
                    oc.closedAt = null;
                }
            });
        }
        logActivity("حذف تسوية كاش", `حذف تسوية يوم ${recon.date} بقيمة سيستم ${recon.systemCash} ودرج ${recon.drawerCash.toFixed(2)} ${state.settings.currencySymbol}.`);
        saveState();
        showToast("تم حذف تسوية الكاش بنجاح.", "info");
        renderAll();
    }
};

window.deleteOpeningCount = function(id) {
    const list = Array.isArray(state.posOpeningCounts) ? state.posOpeningCounts : [];
    const oc = list.find(item => item.id === id);
    if (!oc) return;

    const mId = oc.monthId || (oc.date ? oc.date.substring(0, 7) : state.activeMonth);
    if (isCashMonthClosed(mId)) {
        showToast(`عذراً! شهر (${formatMonthArabic(mId)}) مغلق ولا يمكن حذف مطابقات الفتح قبل إلغاء التقفيل.`, "danger");
        return;
    }

    if (!isCurrentUserAdmin() && oc.cashierName !== state.currentUser && oc.source !== "juleb-pos") {
        showToast("فشلت العملية! لا يمكنك حذف سجل فتح لمستخدم آخر.", "danger");
        return;
    }

    if (!confirm(`هل تريد حذف مطابقة فتح الدرج بتاريخ ${oc.date} (${oc.time || ""})؟ سيتم فك قفل الفتح في الإضافة لتتمكن من إعادة العدّ.`)) {
        return;
    }

    state.posOpeningCounts = list.filter(item => item.id !== id);
    logActivity("حذف مطابقة فتح درج", `حذف مطابقة فتح يوم ${oc.date} ${oc.time || ""} بمبلغ معدود ${Number(oc.openingCash || 0).toFixed(2)} ${state.settings.currencySymbol}.`);
    saveState();

    if (!oc.closedReconId) {
        fetch(`${getSharedServerBaseUrl()}/api/pos/session-close`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ clearedByDelete: true, deletedOpeningId: id })
        }).catch(() => {});
    }

    showToast("تم حذف مطابقة فتح الدرج بنجاح وفك قفل العدّ الافتتاحي.", "info");
    renderAll();
};

window.reopenMonth = function(monthId) {
    if (!isMainAdmin()) {
        showToast("خطأ: إلغاء التقفيل متاح فقط لحساب المدير (admin).", "danger");
        return;
    }
    if (confirm(`هل أنت متأكد من إلغاء تقفيل الشهر المالي (${formatMonthArabic(monthId)}) وإعادة فتحه للتعديل؟`)) {
        state.closedMonths = state.closedMonths.filter(m => m.monthId !== monthId);
        logActivity("إلغاء تقفيل شهر", `إلغاء تقفيل الشهر المالي ${monthId} وإعادة فتحه للتعديل.`);
        showToast(`تم إلغاء تقفيل الشهر ${formatMonthArabic(monthId)} وإعادة فتحه بنجاح.`, "success");
        saveState();
        renderAll();
    }
};

window.editDeposit = function(id) {
    const dep = state.deposits.find(d => d.id === id);
    if (!dep) return;

    if (isCashMonthClosed(dep.monthId)) {
        showToast(`عذراً! شهر (${formatMonthArabic(dep.monthId)}) مغلق ولا يمكن تعديل إيداعاته قبل إلغاء التقفيل.`, "danger");
        return;
    }

    if (!isCurrentUserAdmin() && dep.performedBy !== state.currentUser) {
        showToast("فشلت العملية! لا يمكنك تعديل إيداع سجله مستخدم آخر.", "danger");
        return;
    }

    switchTab("deposits");

    const depForm = document.getElementById("depositForm");
    depForm._editingId = id;

    document.getElementById("depositDate").value = dep.date;
    const amt = Math.abs(Number(dep.amount));
    document.getElementById("depositAmount").value = amt;
    document.getElementById("depositRef").value = dep.reference;

    const allowNonFifty = document.getElementById("allowNonFifty");
    if (allowNonFifty) {
        allowNonFifty.checked = (amt % 50 !== 0);
        window.updateDepositAmountConstraints();
    }

    const submitBtn = document.querySelector("#depositForm button[type='submit']");
    submitBtn.textContent = "💾 حفظ التعديلات";
    submitBtn.style.background = "linear-gradient(135deg, #f59e0b, #d97706)";

    const cancelBtn = document.getElementById("btnCancelDepositEdit");
    if (cancelBtn) cancelBtn.style.display = "block";

    renderDepositsAndClosing();
    depForm.scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("تم تحميل بيانات الإيداع للتعديل. عدّل ما تريد ثم اضغط حفظ.", "info");
};

window.editReconciliation = function(id) {
    const recon = state.reconciliations.find(r => r.id === id);
    if (!recon) return;

    if (isCashMonthClosed(recon.monthId)) {
        showToast(`عذراً! شهر (${formatMonthArabic(recon.monthId)}) مغلق ولا يمكن تعديل تسوياته قبل إلغاء التقفيل.`, "danger");
        return;
    }

    if (!isCurrentUserAdmin() && recon.performedBy !== state.currentUser) {
        showToast("فشلت العملية! لا يمكنك تعديل تسوية سجلها مستخدم آخر.", "danger");
        return;
    }

    switchTab("cash");

    const cashForm = document.getElementById("cashReconForm");
    cashForm._editingId = id;

    document.getElementById("reconDate").value = recon.date;
    const timeEl = document.getElementById("reconTime");
    if (timeEl) {
        timeEl.value = recon.time || "00:00";
    }
    document.getElementById("systemCash").value = recon.systemCash;
    
    // حساب إجمالي كاش الدرج الفعلي وقت هذه الوردية بدقة
    const shiftCtx = getShiftCashContext(recon.date, recon.id);
    const totalCountedCash = Number(recon.drawerCash) + shiftCtx.prevShiftCash - shiftCtx.shiftDeposits - (shiftCtx.shiftDrawerExpenses || 0);
    
    document.getElementById("drawerCash").value = Number(totalCountedCash.toFixed(2));
    document.getElementById("reconNotes").value = recon.notes || "";

    document.querySelectorAll(".denom-input").forEach(input => {
        input.value = "";
        const denomId = input.getAttribute("data-denom");
        const subtotalEl = document.getElementById(`denom-total-${denomId}`);
        if (subtotalEl) subtotalEl.textContent = "0.00";
    });
    document.getElementById("denomCountedTotal").textContent = `0.00 ${state.settings.currencySymbol}`;
    document.getElementById("denomCounterSection").style.display = "none";
    document.getElementById("btnToggleDenom").textContent = "🧮 عدّ الفلوس";

    const submitBtn = document.querySelector("#cashReconForm button[type='submit']");
    submitBtn.textContent = "💾 حفظ التعديلات";
    submitBtn.style.background = "linear-gradient(135deg, #f59e0b, #d97706)";

    const cancelBtn = document.getElementById("btnCancelReconEdit");
    if (cancelBtn) cancelBtn.style.display = "block";

    renderPreviousShiftInfo(recon.date, recon.id);
    if (window.updateReconLivePreview) window.updateReconLivePreview();

    if (cashForm) {
        cashForm.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    showToast("تم تحميل بيانات التسوية للتعديل. عدّل ما تريد ثم اضغط حفظ.", "info");
};

window.deleteDeposit = function(id) {
    const dep = state.deposits.find(d => d.id === id);
    if (!dep) return;

    if (isCashMonthClosed(dep.monthId)) {
        showToast(`عذراً! شهر (${formatMonthArabic(dep.monthId)}) مغلق ولا يمكن حذف إيداعاته قبل إلغاء التقفيل.`, "danger");
        return;
    }

    if (!isCurrentUserAdmin() && dep.performedBy !== state.currentUser) {
        showToast("فشلت العملية! لا يمكنك حذف إيداع سجله مستخدم آخر.", "danger");
        return;
    }

    if (confirm("هل تريد حذف عملية الإيداع البنكي هذه؟ سيتم استرجاع المبلغ فوراً لكاش الدرج!")) {
        state.deposits = state.deposits.filter(d => d.id !== id);
        logActivity("حذف إيداع بنكي", `حذف إيداع بتاريخ ${dep.date} بقيمة ${dep.amount} ${state.settings.currencySymbol} (${dep.reference}).`);
        saveState();
        showToast("تم إلغاء عملية الإيداع البنكي بنجاح وإعادة الكاش للدرج.", "info");
        renderAll();
    }
};

window.reopenCustodyMonth = function(monthId) {
    if (!isMainAdmin()) {
        showToast("خطأ: إلغاء تقفيل شهر العهدة متاح فقط لحساب المدير (admin).", "danger");
        return;
    }
    if (confirm(`هل أنت متأكد من إلغاء تقفيل شهر العهدة (${formatMonthArabic(monthId)}) وإعادة فتحه للتعديل؟`)) {
        state.closedCustodyMonths = (state.closedCustodyMonths || []).filter(m => m.monthId !== monthId);
        logActivity("إلغاء تقفيل شهر عهدة", `إلغاء تقفيل شهر العهدة ${monthId} وإعادة فتحه للتعديل.`);
        saveState();
        showToast(`تم إلغاء تقفيل شهر العهدة (${formatMonthArabic(monthId)}) بنجاح.`, "success");
        renderAll();
    }
};

window.editCustodyReceived = function(id) {
    const rec = state.custodyReceived.find(c => c.id === id);
    if (!rec) return;

    const mId = rec.date ? rec.date.substring(0, 7) : "";
    if (isCustodyMonthClosed(mId)) {
        showToast(`عذراً! شهر العهدة (${formatMonthArabic(mId)}) مغلق ولا يمكن تعديله قبل إلغاء التقفيل.`, "danger");
        return;
    }
    if (!isCurrentUserAdmin() && rec.performedBy !== state.currentUser) {
        showToast("فشلت العملية! لا يمكنك تعديل دفعة عهدة سجلها مستخدم آخر.", "danger");
        return;
    }

    switchTab("custody");
    const custodyRecForm = document.getElementById("custodyReceivedForm");
    custodyRecForm._editingId = id;

    document.getElementById("custodyRecDate").value = rec.date;
    document.getElementById("custodyRecAmount").value = rec.amount;
    document.getElementById("custodyRecPerson").value = rec.recipient;

    const submitBtn = document.getElementById("btnCustodyRecSubmit");
    if (submitBtn) {
        submitBtn.textContent = "💾 حفظ تعديل الدفعة";
        submitBtn.style.background = "linear-gradient(135deg, #f59e0b, #d97706)";
    }
    const cancelBtn = document.getElementById("btnCancelCustodyRecEdit");
    if (cancelBtn) cancelBtn.style.display = "block";

    custodyRecForm.scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("تم تحميل دفعة العهدة للتعديل.", "info");
};

window.deleteCustodyReceived = function(id) {
    const rec = state.custodyReceived.find(c => c.id === id);
    if (!rec) return;

    const mId = rec.date ? rec.date.substring(0, 7) : "";
    if (isCustodyMonthClosed(mId)) {
        showToast(`عذراً! شهر العهدة (${formatMonthArabic(mId)}) مغلق ولا يمكن حذف دفعاته قبل إلغاء التقفيل.`, "danger");
        return;
    }
    if (!isCurrentUserAdmin() && rec.performedBy !== state.currentUser) {
        showToast("فشلت العملية! لا يمكنك حذف دفعة عهدة سجلها مستخدم آخر.", "danger");
        return;
    }

    if (confirm("هل تريد حذف دفعة العهدة المستلمة هذه من السجل؟")) {
        state.custodyReceived = state.custodyReceived.filter(c => c.id !== id);
        logActivity("حذف دفعة عهدة", `حذف دفعة عهدة بتاريخ ${rec.date} بقيمة ${rec.amount} ${state.settings.currencySymbol} (${rec.recipient}).`);
        saveState();
        showToast("تم حذف دفعة العهدة بنجاح.", "info");
        renderAll();
    }
};

window.editExpense = function(id) {
    const exp = state.expenses.find(e => e.id === id);
    if (!exp) return;

    const mId = exp.date ? exp.date.substring(0, 7) : "";
    if (isCustodyMonthClosed(mId)) {
        showToast(`عذراً! شهر العهدة (${formatMonthArabic(mId)}) مغلق ولا يمكن تعديل مصروفاته قبل إلغاء التقفيل.`, "danger");
        return;
    }
    if (isDrawerPaidExpense(exp) && isCashMonthClosed(mId)) {
        showToast(`عذراً! شهر الكاش (${formatMonthArabic(mId)}) مغلق ولا يمكن تعديل مصروف سُحب من درجه قبل إلغاء تقفيل الشهر.`, "danger");
        return;
    }
    if (!isCurrentUserAdmin() && exp.performedBy !== state.currentUser) {
        showToast("فشلت العملية! لا يمكنك تعديل مصروف سجله مستخدم آخر.", "danger");
        return;
    }

    switchTab("custody");
    const expForm = document.getElementById("custodyExpenseForm");
    expForm._editingId = id;

    if (window.syncExpensePaymentSourceUI) {
        window.syncExpensePaymentSourceUI(isDrawerPaidExpense(exp));
    }
    const sourceSelectEl = document.getElementById("expPaymentSource");
    if (sourceSelectEl) {
        sourceSelectEl.value = exp.paymentSource === "drawer" ? "drawer" : "custody";
    }

    document.getElementById("expDate").value = exp.date;
    document.getElementById("expAmount").value = Number(exp.amount).toFixed(2);
    document.getElementById("expTaxType").value = exp.taxType || "none";
    document.getElementById("expTaxValue").value = exp.taxValue !== undefined ? exp.taxValue : 0;
    document.getElementById("expTotalAmount").value = Number(exp.totalAmount).toFixed(2);
    document.getElementById("expDestination").value = exp.destination || "";
    document.getElementById("expCategory").value = exp.category || "أخرى";
    document.getElementById("expNotes").value = exp.notes || "";

    const submitBtn = document.getElementById("btnExpenseSubmit");
    if (submitBtn) {
        submitBtn.textContent = "💾 حفظ تعديل المصروف";
        submitBtn.style.background = "linear-gradient(135deg, #f59e0b, #d97706)";
    }
    const cancelBtn = document.getElementById("btnCancelExpenseEdit");
    if (cancelBtn) cancelBtn.style.display = "block";

    if (window.updateExpenseLivePreview) window.updateExpenseLivePreview("net");
    expForm.scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("تم تحميل بيانات المصروف للتعديل. عدّل ما تريد ثم اضغط حفظ.", "info");
};

window.deleteExpense = function(id) {
    const exp = state.expenses.find(e => e.id === id);
    if (!exp) return;

    const mId = exp.date ? exp.date.substring(0, 7) : "";
    if (isCustodyMonthClosed(mId)) {
        showToast(`عذراً! شهر العهدة (${formatMonthArabic(mId)}) مغلق ولا يمكن حذف مصروفاته قبل إلغاء التقفيل.`, "danger");
        return;
    }
    if (isDrawerPaidExpense(exp) && isCashMonthClosed(mId)) {
        showToast(`عذراً! شهر الكاش (${formatMonthArabic(mId)}) مغلق ولا يمكن حذف مصروف سُحب من درجه قبل إلغاء تقفيل الشهر.`, "danger");
        return;
    }
    if (!isCurrentUserAdmin() && exp.performedBy !== state.currentUser) {
        showToast("فشلت العملية! لا يمكنك حذف مصروف سجله مستخدم آخر.", "danger");
        return;
    }

    const refundTargetMsg = isDrawerPaidExpense(exp)
        ? "هل تريد حذف هذا المصروف؟ سيتم إرجاع المبلغ تلقائياً إلى الكاش المتاح بالدرج!"
        : "هل تريد حذف هذا المصروف؟ سيتم إرجاع المبلغ لعهدة الموظف!";

    if (confirm(refundTargetMsg)) {
        state.expenses = state.expenses.filter(e => e.id !== id);
        logActivity("حذف مصروف عهدة", `حذف مصروف (${isDrawerPaidExpense(exp) ? 'من الدرج' : 'من العهدة'}) بتاريخ ${exp.date} بقيمة إجمالية ${exp.totalAmount} ${state.settings.currencySymbol} (${exp.destination}).`);
        saveState();
        showToast(isDrawerPaidExpense(exp) ? "تم حذف المصروف واسترجاع المبلغ لكاش الدرج." : "تم حذف مصروف العهدة بنجاح واسترداد المبلغ.", "info");
        renderAll();
    }
};

// -------------------------------------------------------------
// STATE CLEANUP HELPERS
// -------------------------------------------------------------
function resetReconCalcBox() {
    document.getElementById("livePrevShiftCashVal").textContent = "0.00 " + state.settings.currencySymbol;
    document.getElementById("liveSystemCashVal").textContent = "0.00 " + state.settings.currencySymbol;
    document.getElementById("liveTodayDepositsVal").textContent = "0.00 " + state.settings.currencySymbol;
    const drawerExpRowEl = document.getElementById("liveTodayDrawerExpRow");
    const drawerExpValEl = document.getElementById("liveTodayDrawerExpVal");
    if (drawerExpRowEl && drawerExpValEl) {
        drawerExpValEl.textContent = "0.00 " + state.settings.currencySymbol;
        drawerExpRowEl.style.display = state.settings.allowCustodyFromDrawer ? "flex" : "none";
    }
    document.getElementById("liveExpectedDrawerCashVal").textContent = "0.00 " + state.settings.currencySymbol;
    document.getElementById("liveTodayActualCashVal").textContent = "0.00 " + state.settings.currencySymbol;
    document.getElementById("liveDifferenceVal").textContent = "0.00 " + state.settings.currencySymbol;
    document.getElementById("liveDifferenceVal").className = "font-number";
    document.getElementById("liveStatusVal").textContent = "في انتظار الإدخال";
    document.getElementById("liveStatusVal").className = "status-badge status-gray";
}

function resetExpenseLiveBox() {
    document.getElementById("expLiveTaxVal").textContent = "0.00 " + state.settings.currencySymbol;
    document.getElementById("expLiveTotalVal").textContent = "0.00 " + state.settings.currencySymbol;
    document.getElementById("expenseLimitWarning").style.display = "none";
}

// -------------------------------------------------------------
// PDF REPORT GENERATOR WITH HTML2PDF.JS
// -------------------------------------------------------------
function generateCustodyPDF() {
    const selectedMonth = state.selectedCustodyMonth || state.activeCustodyMonth || state.activeMonth;
    showToast("جاري إعداد تقرير العهدة والضرائب وتصدير الـ PDF...", "info");

    const template = document.getElementById("pdfReportTemplate");
    if (!template) return;
    
    // 1. Populate Branding & Meta in the PDF
    const pharmacyName = state.settings.pharmacyName || "صيدلية الوفاء النموذجية";
    const pharmacyLogo = state.settings.pharmacyLogo;

    document.getElementById("pdfPharmacyName").textContent = pharmacyName;
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    document.getElementById("pdfPrintDate").textContent = `date : ${dd}/${mm}/${yyyy}`;
    document.getElementById("pdfReportTitle").textContent = `تفاصيل عهدة شهر ${formatMonthArabic(selectedMonth)}`;

    const pdfLogoContainer = document.getElementById("pdfLogoContainer");
    pdfLogoContainer.innerHTML = pharmacyLogo 
        ? `<img src="${pharmacyLogo}" alt="لوجو" style="width: 100%; height: 100%; object-fit: cover;">`
        : `<svg style="width: 32px; height: 32px; color: #10b981;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
            <g transform="translate(8.2 10.2) rotate(-38)">
                <rect x="-3" y="-6.2" width="6" height="12.4" rx="3"/>
                <line x1="-3" y1="0" x2="3" y2="0"/>
            </g>
            <line x1="13" y1="19" x2="13" y2="14"/>
            <line x1="16.8" y1="19" x2="16.8" y2="10.5"/>
            <line x1="20.6" y1="19" x2="20.6" y2="6.5"/>
           </svg>`;

    // 2. Calculate Totals & Detailed Invoices for the PDF (filtered by selected month)
    const ledger = getCustodyLedger();
    const monthData = ledger[selectedMonth] || { starting: 0, received: 0, spent: 0, tax: 0, remaining: 0, effectiveExp: [] };
    const monthExpenses = monthData.effectiveExp || state.expenses.filter(e => e.date && e.date.startsWith(selectedMonth));

    const summaryByCategory = {};
    monthExpenses.forEach(e => {
        if (!summaryByCategory[e.category]) {
            summaryByCategory[e.category] = { total: 0, taxTotal: 0 };
        }
        summaryByCategory[e.category].total += Number(e.totalAmount);
        summaryByCategory[e.category].taxTotal += Number(e.taxAmount);
    });

    const pdfSummaryBody = document.getElementById("pdfSummaryBody");
    if (monthExpenses.length === 0) {
        pdfSummaryBody.innerHTML = `
            <tr>
                <td colspan="4" style="padding: 15px; text-align: center; color: #64748b; border: 1px solid #e2e8f0;">لا توجد أي مصروفات مسجلة في هذا الشهر لتضمينها في الكشف.</td>
            </tr>
        `;
    } else {
        let summaryRows = "";
        Object.entries(summaryByCategory).forEach(([cat, data]) => {
            summaryRows += `
                <tr style="border-bottom: 1.5px solid #000000 !important;">
                    <td style="padding: 10px; font-weight: 800; border: 1px solid #000000 !important;">${escapeHtml(cat)}</td>
                    <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important;">${formatNumber(data.total - data.taxTotal)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important;">${formatNumber(data.total)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important;">${formatNumber(data.taxTotal)} ${escapeHtml(state.settings.currencySymbol)}</td>
                </tr>
            `;
        });
        pdfSummaryBody.innerHTML = summaryRows;
    }

    // 3. Populate Detailed Expenses Invoices Table in PDF
    const pdfExpensesDetailBody = document.getElementById("pdfExpensesDetailBody");
    if (pdfExpensesDetailBody) {
        if (monthExpenses.length === 0) {
            pdfExpensesDetailBody.innerHTML = `
                <tr>
                    <td colspan="8" style="padding: 15px; text-align: center; color: #64748b; border: 1px solid #e2e8f0;">لا توجد فواتير تفصيلية مسجلة في هذا الشهر.</td>
                </tr>
            `;
        } else {
            const sortedExpAsc = [...monthExpenses].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
            pdfExpensesDetailBody.innerHTML = sortedExpAsc.map((e, idx) => `
                <tr style="border-bottom: 1px solid #000000 !important;">
                    <td style="padding: 7px; text-align: center; border: 1px solid #000000 !important;">${idx + 1}</td>
                    <td style="padding: 7px; border: 1px solid #000000 !important;">${escapeHtml(e.date)}</td>
                    <td style="padding: 7px; font-weight: 700; border: 1px solid #000000 !important;">${escapeHtml(e.destination)}</td>
                    <td style="padding: 7px; border: 1px solid #000000 !important;">${escapeHtml(e.category)}${isDrawerPaidExpense(e) ? ' (من الدرج)' : ''}</td>
                    <td style="padding: 7px; border: 1px solid #000000 !important; max-width: 150px; white-space: normal; word-break: break-word;">${escapeHtml(e.notes || '-')}</td>
                    <td style="padding: 7px; text-align: left; border: 1px solid #000000 !important;">${formatNumber(e.amount)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td style="padding: 7px; text-align: left; border: 1px solid #000000 !important;">${formatNumber(e.taxAmount)} ${escapeHtml(state.settings.currencySymbol)}</td>
                    <td style="padding: 7px; text-align: left; font-weight: 800; border: 1px solid #000000 !important;">${formatNumber(e.totalAmount)} ${escapeHtml(state.settings.currencySymbol)}</td>
                </tr>
            `).join("");
        }
    }

    const totalCustodyAvailable = Number(monthData.starting || 0) + Number(monthData.received || 0);
    document.getElementById("pdfTotalReceived").textContent = `${formatNumber(totalCustodyAvailable)} ${state.settings.currencySymbol}`;
    document.getElementById("pdfTotalSpent").textContent = `${formatNumber(monthData.spent)} ${state.settings.currencySymbol}`;
    document.getElementById("pdfTotalTax").textContent = `${formatNumber(monthData.tax)} ${state.settings.currencySymbol}`;
    const pdfRemainingEl = document.getElementById("pdfRemaining");
    pdfRemainingEl.textContent = `${formatNumber(monthData.remaining)} ${state.settings.currencySymbol}`;
    
    // color red if negative in PDF
    pdfRemainingEl.style.color = monthData.remaining < 0 ? '#dc2626' : '#000000';
    if (monthData.remaining < 0) {
        pdfRemainingEl.parentElement.style.background = '#fff5f5';
        pdfRemainingEl.parentElement.style.borderColor = '#dc2626';
    } else {
        pdfRemainingEl.parentElement.style.background = '#ffffff';
        pdfRemainingEl.parentElement.style.borderColor = '#000000';
    }

    // 4. Fire html2pdf compilation
    template.style.display = "block";

    const cleanPharmacyName = pharmacyName.replace(/\s+/g, '_');
    const opt = {
        margin:       [10, 10, 10, 10],
        filename:     `كشف_مصروفات_العهدة_صيدلية_${cleanPharmacyName}_${selectedMonth}.pdf`,
        image:        { type: 'jpeg', quality: 0.98 },
        html2canvas:  { scale: 2, useCORS: true, letterRendering: true },
        jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };

    html2pdf().from(template).set(opt).save()
        .then(() => {
            template.style.display = "none";
            showToast("تم تصدير وتنزيل تقرير العهدة المالي كـ PDF بنجاح!", "success");
        })
        .catch(err => {
            template.style.display = "none";
            console.error("PDF generation error: ", err);
            showToast("حدث خطأ غير متوقع أثناء إعداد وتصدير كشف الـ PDF.", "danger");
        });
}

// -------------------------------------------------------------
// UTILITY/FORMATTING FUNCTIONS
// -------------------------------------------------------------

// Get current date string as YYYY-MM
function getCurrentYearMonthString() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
}

// Format numbers nicely: 12500 -> 12,500.00
function formatNumber(num) {
    return Number(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Convert YYYY-MM into beautiful Arabic label (e.g. "2026-06" -> "يونيو 2026")
function formatMonthArabic(monthStr) {
    if (!monthStr) return "";
    const parts = monthStr.split("-");
    const year = parts[0];
    const monthNum = parseInt(parts[1]);

    const monthsArabic = [
        "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
        "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"
    ];

    return `${monthsArabic[monthNum - 1]} ${year}`;
}

// -------------------------------------------------------------
// TOAST NOTIFICATIONS CONTROLLER
// -------------------------------------------------------------
function showToast(message, type = "success") {
    const container = document.getElementById("toastContainer");
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;

    let iconSvg = "";
    if (type === "success") {
        iconSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>`;
    } else if (type === "danger") {
        iconSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`;
    } else if (type === "warning") {
        iconSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
    } else {
        iconSvg = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`;
    }

    toast.innerHTML = `
        <div class="toast-icon">${iconSvg}</div>
        <div class="toast-message">${message}</div>
    `;

    container.appendChild(toast);

    // Auto delete after 4 seconds
    setTimeout(() => {
        toast.classList.add("fade-out");
        setTimeout(() => {
            toast.remove();
        }, 300);
    }, 4000);
}

// -------------------------------------------------------------
// SECURITY & SESSION CORE FUNCTIONS
// -------------------------------------------------------------
function checkAuthSession() {
    const loginOverlay = document.getElementById("loginOverlay");
    const navItemUsers = document.getElementById("navItemUsers");
    const navItemSettings = document.getElementById("navItemSettings");
    const navItemOvertime = document.getElementById("navItemOvertime");
    const cashMonthClosingCard = document.getElementById("cashMonthClosingCard");
    const custodyCloseControls = document.getElementById("custodyCloseControls");

    if (!state.currentUser) {
        loginOverlay.style.display = "flex";
        
        // Hide sidebar navigation tabs and welcome message to maintain 100% security
        document.querySelectorAll(".sidebar-nav, .sidebar-footer, .main-content").forEach(el => {
            el.style.opacity = "0";
            el.style.pointerEvents = "none";
        });
        return;
    }

    // Hide Login overlay and restore visibility
    loginOverlay.style.display = "none";
    document.querySelectorAll(".sidebar-nav, .sidebar-footer, .main-content").forEach(el => {
        el.style.opacity = "1";
        el.style.pointerEvents = "auto";
    });

    // Role-based UI visibility (Admin vs Cashier)
    const adminAccess = isCurrentUserAdmin();
    if (navItemUsers) navItemUsers.style.display = adminAccess ? "flex" : "none";
    if (navItemSettings) navItemSettings.style.display = adminAccess ? "flex" : "none";
    if (navItemOvertime) navItemOvertime.style.display = adminAccess ? "flex" : "none";
    if (cashMonthClosingCard) cashMonthClosingCard.style.display = adminAccess ? "block" : "none";
    if (custodyCloseControls && !adminAccess) custodyCloseControls.style.display = "none";
}

// -------------------------------------------------------------
// THEME SWITCHER CONTROLLER
// -------------------------------------------------------------
function applyTheme() {
    const btn = document.getElementById("themeToggleBtn");
    if (!btn) return;
    
    if (state.theme === "light") {
        document.body.classList.add("light-mode");
        // Swap to Sun icon
        btn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" />
                <line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
        `;
    } else {
        document.body.classList.remove("light-mode");
        // Swap to Moon icon
        btn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
        `;
    }
}

// -------------------------------------------------------------
// USER MANAGEMENT & AUDIT LOG RENDERERS
// -------------------------------------------------------------
function renderUsers() {
    const tableBody = document.getElementById("usersTableBody");
    if (!tableBody) return;

    if (!state.users || state.users.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="3" class="text-center text-muted py-15">لا توجد حسابات مسجلة.</td>
            </tr>
        `;
        return;
    }

    let html = "";
    state.users.forEach(u => {
        const roleLabel = u.role === "admin" ? "مدير النظام" : "كاشير / صيدلي";
        const roleBadge = u.role === "admin" ? "status-cyan" : "status-gray";
        
        const isAyman = u.username === "admin";
        const isSelf = u.username === state.currentUser;
        
        const deleteButton = isAyman 
            ? `<button class="btn-action-delete" disabled style="opacity: 0.3; cursor: not-allowed;" title="لا يمكن حذف الحساب الرئيسي">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                </svg>
               </button>`
            : isSelf
                ? `<button class="btn-action-delete" disabled style="opacity: 0.3; cursor: not-allowed;" title="لا يمكنك حذف حسابك الحالي">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2 2v2"/>
                    </svg>
                   </button>`
                : `<button class="btn-action-delete" onclick="deleteUser('${u.id}')" title="حذف الحساب">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2 2v2"/>
                    </svg>
                   </button>`;

        const isEditAllowed = !isAyman || state.currentUser === "admin";
        const editButton = isEditAllowed
            ? `<button class="btn-action-delete" onclick="editUser('${u.id}')" style="color: var(--primary); margin-left: 8px;" title="تعديل الحساب">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
               </button>`
            : `<button class="btn-action-delete" disabled style="opacity: 0.3; cursor: not-allowed; margin-left: 8px;" title="لا تملك صلاحية تعديل الحساب الرئيسي">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
               </button>`;

        html += `
            <tr>
                <td class="font-bold">${escapeHtml(u.username)}</td>
                <td><span class="status-badge ${roleBadge}">${roleLabel}</span></td>
                <td>
                    ${editButton}
                    ${deleteButton}
                </td>
            </tr>
        `;
    });
    tableBody.innerHTML = html;
}

function renderOpeningCounts(selectedMonth, searchQuery = "") {
    const tableBody = document.getElementById("openingCountsTableBody");
    const badgeEl = document.getElementById("openingCountsBadge");
    const titleEl = document.getElementById("openingCountsTitle");
    if (!tableBody) return;

    const targetMonth = selectedMonth || state.selectedReconMonth || state.activeMonth;
    if (titleEl) {
        titleEl.textContent = `سجل مطابقات فتح الدرج لشهر (${formatMonthArabic(targetMonth)})`;
    }

    const q = (searchQuery || "").toLowerCase().trim();
    const list = (Array.isArray(state.posOpeningCounts) ? state.posOpeningCounts : [])
        .filter(oc => oc && (oc.monthId === targetMonth || (oc.date && oc.date.startsWith(targetMonth))))
        .filter(oc => {
            if (!q) return true;
            return (oc.date && oc.date.includes(q)) ||
                (oc.notes && oc.notes.toLowerCase().includes(q)) ||
                (oc.cashierName && oc.cashierName.toLowerCase().includes(q)) ||
                (oc.posSessionName && oc.posSessionName.toLowerCase().includes(q)) ||
                (oc.status && oc.status.includes(q));
        })
        .sort((a, b) => {
            const da = a.date || "";
            const db = b.date || "";
            if (db !== da) return db.localeCompare(da);
            return getRecordOrderTime(b, "pos-open-") - getRecordOrderTime(a, "pos-open-");
        });

    if (badgeEl) {
        badgeEl.textContent = `${list.length} عملية`;
    }

    if (list.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="8" class="text-center text-muted py-20">
                    ${q ? "لم يتم العثور على مطابقات فتح مطابقة للبحث." : "لا توجد مطابقات فتح درج مسجلة لهذا الشهر بعد."}
                </td>
            </tr>
        `;
        return;
    }

    const currency = state.settings.currencySymbol || "ج.م";
    let html = "";
    list.forEach(oc => {
        const expected = Number(oc.expectedCash || 0);
        const actual = Number(oc.openingCash || 0);
        const diff = oc.difference !== undefined ? Number(oc.difference) : (actual - expected);
        const status = oc.status || (diff > 0.005 ? "زيادة" : (diff < -0.005 ? "عجز" : "متطابق"));

        let badgeClass = "status-cyan";
        let diffColorClass = "";
        let diffPrefix = "";
        if (status === "زيادة") {
            badgeClass = "status-green";
            diffColorClass = "text-success font-bold";
            diffPrefix = "+";
        } else if (status === "عجز") {
            badgeClass = "status-red";
            diffColorClass = "text-danger font-bold";
        }

        const mId = oc.monthId || (oc.date ? oc.date.substring(0, 7) : targetMonth);
        const isClosedMonth = isCashMonthClosed(mId);
        const canDelete = !isClosedMonth && (isCurrentUserAdmin() || oc.cashierName === state.currentUser || oc.source === "juleb-pos");
        const disabledReason = isClosedMonth
            ? "الشهر مغلق - يجب إلغاء التقفيل أولاً"
            : "لا تملك صلاحية حذف سجل مستخدم آخر";

        const cycleBadge = oc.closedReconId
            ? `<br><span class="status-badge status-gray" style="font-size:10px;padding:1px 6px;margin-top:3px;display:inline-block;">تم الغلق</span>`
            : `<br><span class="status-badge status-green" style="font-size:10px;padding:1px 6px;margin-top:3px;display:inline-block;">مفتوحة الآن</span>`;

        const deleteButton = canDelete
            ? `<button class="btn-action-delete" onclick="deleteOpeningCount('${oc.id}')" title="حذف مطابقة الفتح وإعادة إتاحة العدّ">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
               </button>`
            : `<button class="btn-action-delete" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
               </button>`;

        html += `
            <tr>
                <td class="font-number">${escapeHtml(oc.date || "-")}${oc.time ? `<br><span style="font-size:11px;color:var(--text-muted);">${escapeHtml(oc.time)}</span>` : ""}</td>
                <td class="font-number">${formatNumber(expected)} ${escapeHtml(currency)}</td>
                <td class="font-number font-bold">${formatNumber(actual)} ${escapeHtml(currency)}</td>
                <td class="font-number ${diffColorClass}">${diffPrefix}${formatNumber(diff)} ${escapeHtml(currency)}</td>
                <td><span class="status-badge ${badgeClass}">${escapeHtml(status)}</span>${cycleBadge}</td>
                <td class="font-bold">${escapeHtml(oc.cashierName || "كاشير جوليب")}${oc.posSessionName ? `<br><span style="font-size:11px;color:var(--text-muted);">${escapeHtml(oc.posSessionName)}</span>` : ""}</td>
                <td style="max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(oc.notes || "")}">
                    ${oc.notes ? escapeHtml(oc.notes) : '<span class="text-muted">-</span>'}
                </td>
                <td><div style="display:flex;justify-content:center;">${deleteButton}</div></td>
            </tr>
        `;
    });

    tableBody.innerHTML = html;
}

function renderActivityLogs() {
    const sectionLogs = document.getElementById("sectionSystemLogs");
    const tableBody = document.getElementById("activityLogsTableBody");
    if (!sectionLogs || !tableBody) return;

    // Strictly visible ONLY to "admin"
    if (state.currentUser !== "admin") {
        sectionLogs.style.display = "none";
        return;
    }

    sectionLogs.style.display = "block";

    if (!state.activityLogs || state.activityLogs.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="4" class="text-center text-muted py-15">لا توجد عمليات مسجلة بالسجل بعد.</td>
            </tr>
        `;
        return;
    }

    // Sort by timestamp descending
    let sortedLogs = [...state.activityLogs].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    let html = "";
    sortedLogs.forEach(l => {
        const timeStr = new Date(l.timestamp).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + " " + new Date(l.timestamp).toLocaleDateString('ar-EG', { month: 'numeric', day: 'numeric' });
        
        let actionBadgeClass = "status-gray";
        if (l.action.includes("دخول") || l.action.includes("إضافة") || l.action.includes("تأكيد")) actionBadgeClass = "status-green";
        if (l.action.includes("خروج") || l.action.includes("حذف") || l.action.includes("إلغاء")) actionBadgeClass = "status-red";
        if (l.action.includes("تعديل") || l.action.includes("تسوية") || l.action.includes("تقفيل")) actionBadgeClass = "status-cyan";

        html += `
            <tr>
                <td class="font-number" style="font-size: 11px;">${timeStr}</td>
                <td class="font-bold">${escapeHtml(l.username)}</td>
                <td><span class="status-badge ${actionBadgeClass}">${escapeHtml(l.action)}</span></td>
                <td style="max-width: 250px; white-space: normal; word-break: break-word;">${escapeHtml(l.details)}</td>
            </tr>
        `;
    });
    tableBody.innerHTML = html;
}

function renderOpeningCounts(selectedMonth, searchQuery = "") {
    const tableBody = document.getElementById("openingCountsTableBody");
    const badgeEl = document.getElementById("openingCountsBadge");
    const titleEl = document.getElementById("openingCountsTitle");
    if (!tableBody) return;

    const targetMonth = selectedMonth || state.selectedReconMonth || state.activeMonth;
    if (titleEl) {
        titleEl.textContent = `سجل مطابقات فتح الدرج لشهر (${formatMonthArabic(targetMonth)})`;
    }

    const q = (searchQuery || "").toLowerCase().trim();
    const list = (Array.isArray(state.posOpeningCounts) ? state.posOpeningCounts : [])
        .filter(oc => oc && (oc.monthId === targetMonth || (oc.date && oc.date.startsWith(targetMonth))))
        .filter(oc => {
            if (!q) return true;
            return (oc.date && oc.date.includes(q)) ||
                (oc.notes && oc.notes.toLowerCase().includes(q)) ||
                (oc.cashierName && oc.cashierName.toLowerCase().includes(q)) ||
                (oc.posSessionName && oc.posSessionName.toLowerCase().includes(q)) ||
                (oc.status && oc.status.includes(q));
        })
        .sort((a, b) => {
            const da = a.date || "";
            const db = b.date || "";
            if (db !== da) return db.localeCompare(da);
            return getRecordOrderTime(b, "pos-open-") - getRecordOrderTime(a, "pos-open-");
        });

    if (badgeEl) {
        badgeEl.textContent = `${list.length} عملية`;
    }

    if (list.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="8" class="text-center text-muted py-20">
                    ${q ? "لم يتم العثور على مطابقات فتح مطابقة للبحث." : "لا توجد مطابقات فتح درج مسجلة لهذا الشهر بعد."}
                </td>
            </tr>
        `;
        return;
    }

    const currency = state.settings.currencySymbol || "ج.م";
    let html = "";
    list.forEach(oc => {
        const expected = Number(oc.expectedCash || 0);
        const actual = Number(oc.openingCash || 0);
        const diff = oc.difference !== undefined ? Number(oc.difference) : (actual - expected);
        const status = oc.status || (diff > 0.005 ? "زيادة" : (diff < -0.005 ? "عجز" : "متطابق"));

        let badgeClass = "status-cyan";
        let diffColorClass = "";
        let diffPrefix = "";
        if (status === "زيادة") {
            badgeClass = "status-green";
            diffColorClass = "text-success font-bold";
            diffPrefix = "+";
        } else if (status === "عجز") {
            badgeClass = "status-red";
            diffColorClass = "text-danger font-bold";
        }

        const mId = oc.monthId || (oc.date ? oc.date.substring(0, 7) : targetMonth);
        const isClosedMonth = isCashMonthClosed(mId);
        const canDelete = !isClosedMonth && (isCurrentUserAdmin() || oc.cashierName === state.currentUser || oc.source === "juleb-pos");
        const disabledReason = isClosedMonth
            ? "الشهر مغلق - يجب إلغاء التقفيل أولاً"
            : "لا تملك صلاحية حذف سجل مستخدم آخر";

        const cycleBadge = oc.closedReconId
            ? `<br><span class="status-badge status-gray" style="font-size:10px;padding:1px 6px;margin-top:3px;display:inline-block;">تم الغلق</span>`
            : `<br><span class="status-badge status-green" style="font-size:10px;padding:1px 6px;margin-top:3px;display:inline-block;">مفتوحة الآن</span>`;

        const deleteButton = canDelete
            ? `<button class="btn-action-delete" onclick="deleteOpeningCount('${oc.id}')" title="حذف مطابقة الفتح وإعادة إتاحة العدّ">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
               </button>`
            : `<button class="btn-action-delete" disabled style="opacity:0.3;cursor:not-allowed;" title="${disabledReason}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                    <line x1="10" y1="11" x2="10" y2="17"/>
                    <line x1="14" y1="11" x2="14" y2="17"/>
                </svg>
               </button>`;

        html += `
            <tr>
                <td class="font-number">${escapeHtml(oc.date || "-")}${oc.time ? `<br><span style="font-size:11px;color:var(--text-muted);">${escapeHtml(oc.time)}</span>` : ""}</td>
                <td class="font-number">${formatNumber(expected)} ${escapeHtml(currency)}</td>
                <td class="font-number font-bold">${formatNumber(actual)} ${escapeHtml(currency)}</td>
                <td class="font-number ${diffColorClass}">${diffPrefix}${formatNumber(diff)} ${escapeHtml(currency)}</td>
                <td><span class="status-badge ${badgeClass}">${escapeHtml(status)}</span>${cycleBadge}</td>
                <td class="font-bold">${escapeHtml(oc.cashierName || "كاشير جوليب")}${oc.posSessionName ? `<br><span style="font-size:11px;color:var(--text-muted);">${escapeHtml(oc.posSessionName)}</span>` : ""}</td>
                <td style="max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(oc.notes || "")}">
                    ${oc.notes ? escapeHtml(oc.notes) : '<span class="text-muted">-</span>'}
                </td>
                <td><div style="display:flex;justify-content:center;">${deleteButton}</div></td>
            </tr>
        `;
    });

    tableBody.innerHTML = html;
}

// -------------------------------------------------------------
// INTERNAL USER CRUD HELPERS
// -------------------------------------------------------------
function resetUserForm() {
    document.getElementById("userId").value = "";
    document.getElementById("userUsername").value = "";
    document.getElementById("userUsername").disabled = false;
    document.getElementById("userPassword").value = "";
    document.getElementById("userRole").value = "cashier";
    document.getElementById("userRole").disabled = false;
    
    document.getElementById("userFormTitle").textContent = "إضافة مستخدم جديد";
    document.getElementById("btnCancelUserEdit").style.display = "none";
}

window.editUser = function(id) {
    const user = state.users.find(u => u.id === id);
    if (!user) return;

    // Security: Only "admin" can edit himself
    if (user.username === "admin" && state.currentUser !== "admin") {
        showToast("فشلت العملية! لا يمكنك تعديل بيانات الحساب الرئيسي.", "danger");
        return;
    }

    document.getElementById("userId").value = user.id;
    document.getElementById("userUsername").value = user.username;
    document.getElementById("userPassword").value = user.password;
    document.getElementById("userRole").value = user.role;
    
    // Disable inputs for "admin" to protect key details
    if (user.username === "admin") {
        document.getElementById("userUsername").disabled = true;
        document.getElementById("userRole").disabled = true;
    } else {
        document.getElementById("userUsername").disabled = false;
        document.getElementById("userRole").disabled = false;
    }

    document.getElementById("userFormTitle").textContent = "تعديل بيانات الحساب";
    document.getElementById("btnCancelUserEdit").style.display = "block";
    
    // Scroll form into view if responsive
    document.getElementById("userUsername").focus();
};

window.deleteUser = function(id) {
    const user = state.users.find(u => u.id === id);
    if (!user) return;

    if (user.username === "admin") {
        showToast("فشلت العملية! لا يمكن حذف المستخدم الرئيسي (admin) نهائياً.", "danger");
        return;
    }

    if (user.username === state.currentUser) {
        showToast("فشلت العملية! لا يمكنك حذف حسابك الحالي أثناء تسجيل الدخول به.", "danger");
        return;
    }

    if (confirm(`هل أنت متأكد من رغبتك في حذف حساب المستخدم (${user.username}) نهائياً؟`)) {
        logActivity("حذف مستخدم", `تم حذف حساب المستخدم (${user.username}).`);
        state.users = state.users.filter(u => u.id !== id);
        saveState();
        showToast(`تم حذف حساب (${user.username}) بنجاح.`, "info");
        
        // If editing this user right now, reset form
        const currentEditId = document.getElementById("userId").value;
        if (currentEditId === id) {
            resetUserForm();
        }
        
        renderAll();
    }
};

// -------------------------------------------------------------
// INTERNAL AUDIT LOG WRITER
// -------------------------------------------------------------
function logActivity(action, details) {
    if (!state.activityLogs) state.activityLogs = [];
    state.activityLogs.push({
        id: "log-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
        timestamp: new Date().toISOString(),
        username: state.currentUser || "غير معروف",
        action: action,
        details: details
    });
    // Keep most recent 500 logs to prevent LocalStorage bloat
    if (state.activityLogs.length > 500) {
        state.activityLogs = state.activityLogs.slice(-500);
    }
    saveState();
}
// -------------------------------------------------------------
// APPLICATION CLOSE HANDLER
// -------------------------------------------------------------
// ملاحظة: لا حاجة لـ beforeunload handler لأن sessionStorage
// يُمسح تلقائياً عند إغلاق التبويب أو المتصفح بدون تسجيل خروج يدوي.


// -------------------------------------------------------------
// OVERTIME & EXPECTED SALARIES MODULE
// -------------------------------------------------------------

// Populate month selector dropdown in overtime tab
function populateOvertimeMonthSelect() {
    const select = document.getElementById("overtimeMonthSelect");
    if (!select) return;

    const currentSelected = state.selectedOvertimeMonth || state.activeMonth;
    const monthIds = new Set();
    if (state.activeMonth) monthIds.add(state.activeMonth);
    if (state.closedMonths) {
        state.closedMonths.forEach(m => {
            if (m.monthId) monthIds.add(m.monthId);
        });
    }
    state.reconciliations.forEach(r => {
        if (r.monthId) monthIds.add(r.monthId);
    });
    state.employees.forEach(emp => {
        if (emp.overtimeHours) {
            Object.keys(emp.overtimeHours).forEach(d => {
                if (d && d.length >= 7) monthIds.add(d.substring(0, 7));
            });
        }
        if (emp.dayStatuses) {
            Object.keys(emp.dayStatuses).forEach(d => {
                if (d && d.length >= 7) monthIds.add(d.substring(0, 7));
            });
        }
    });

    const sortedMonths = Array.from(monthIds).sort((a, b) => b.localeCompare(a));
    select.innerHTML = sortedMonths.map(mId => `
        <option value="${mId}" ${mId === currentSelected ? "selected" : ""}>${formatMonthArabic(mId)}</option>
    `).join("");
}

// Sync salary input boxes from employee stored fields (without interrupting active typing)
function syncSalaryInputsFromEmployee(emp) {
    const basicInput = document.getElementById("salaryBasicInput");
    const allowancesInput = document.getElementById("salaryAllowancesInput");
    const normalRateInput = document.getElementById("salaryNormalRateInput");
    const fridayRateInput = document.getElementById("salaryFridayRateInput");

    if (!emp) {
        if (basicInput) basicInput.value = "";
        if (allowancesInput) allowancesInput.value = "";
        if (normalRateInput) normalRateInput.value = "";
        if (fridayRateInput) fridayRateInput.value = "";
        return;
    }

    if (basicInput && document.activeElement !== basicInput) {
        basicInput.value = emp.basicSalary ? emp.basicSalary : "";
    }
    if (allowancesInput && document.activeElement !== allowancesInput) {
        allowancesInput.value = emp.allowances ? emp.allowances : "";
    }
    if (normalRateInput && document.activeElement !== normalRateInput) {
        normalRateInput.value = emp.normalRate ? emp.normalRate : "";
    }
    if (fridayRateInput && document.activeElement !== fridayRateInput) {
        fridayRateInput.value = emp.fridayRate ? emp.fridayRate : "";
    }
}

// Calculate expected salary breakdown for a single employee
function calculateEmployeeSalary(emp, monthId) {
    if (!emp) return { basic: 0, allowances: 0, normalHours: 0, normalPay: 0, fridayHours: 0, fridayPay: 0, holidayHours: 0, holidayPay: 0, otPay: 0, absenceDaysCount: 0, absenceDeduction: 0, totalExpected: 0 };
    
    const targetMonth = monthId || state.selectedOvertimeMonth || state.activeMonth;
    const parts = targetMonth.split("-");
    const year = parseInt(parts[0]);
    const monthNum = parseInt(parts[1]);
    const numDays = new Date(year, monthNum, 0).getDate();
    
    let normalHours = 0;
    let fridayHours = 0;
    let holidayHours = 0;
    let absenceDaysCount = 0;
    
    for (let day = 1; day <= numDays; day++) {
        const dayStr = String(day).padStart(2, '0');
        const dayDate = `${targetMonth}-${dayStr}`;
        const hours = emp.overtimeHours ? (emp.overtimeHours[dayDate] || 0) : 0;
        const status = emp.dayStatuses ? (emp.dayStatuses[dayDate] || "normal") : "normal";
        
        if (status === "absence") {
            absenceDaysCount++;
            continue;
        }
        
        if (status === "leave") {
            continue;
        }
        
        if (hours > 0) {
            const isFriday = new Date(year, monthNum - 1, day).getDay() === 5;
            const isHoliday = status === "holiday";
            
            if (isHoliday) {
                holidayHours += hours;
            } else if (isFriday) {
                fridayHours += hours;
            } else {
                normalHours += hours;
            }
        }
    }
    
    const basic = Number(emp.basicSalary) || 0;
    const allowances = Number(emp.allowances) || 0;
    const normalRate = Number(emp.normalRate) || 0;
    const fridayRate = Number(emp.fridayRate) || 0;
    
    const normalPay = normalHours * normalRate;
    const fridayPay = fridayHours * fridayRate;
    const holidayPay = holidayHours * fridayRate;
    const otPay = normalPay + fridayPay + holidayPay;
    
    const absenceDeduction = basic > 0 ? (basic / numDays) * absenceDaysCount : 0;
    const totalExpected = (basic - absenceDeduction) + allowances + otPay;
    
    return {
        basic,
        allowances,
        normalHours,
        normalPay,
        fridayHours,
        fridayPay,
        holidayHours,
        holidayPay,
        otPay,
        absenceDaysCount,
        absenceDeduction,
        totalExpected
    };
}

// Format days list by grouping consecutive days if they are more than 4 days
function formatDaysList(days) {
    if (!days || days.length === 0) return "";
    
    // Ensure sorted numerically
    days.sort((a, b) => a - b);
    
    const sequences = [];
    let currentSeq = [days[0]];
    
    for (let i = 1; i < days.length; i++) {
        if (days[i] === days[i - 1] + 1) {
            currentSeq.push(days[i]);
        } else {
            sequences.push(currentSeq);
            currentSeq = [days[i]];
        }
    }
    sequences.push(currentSeq);
    
    const formattedSeqs = sequences.map(seq => {
        if (seq.length > 4) {
            return `من يوم ${seq[0]} الي يوم ${seq[seq.length - 1]}`;
        } else {
            return seq.join("، ");
        }
    });
    
    return formattedSeqs.join("، ");
}

// Generate Excel-ready compact overtime text
function generateExcelOvertimeString(employee, monthId = null) {
    if (!employee || !employee.overtimeHours) return "لا يوجد إضافي";
    
    const targetMonth = monthId || state.selectedOvertimeMonth || state.activeMonth;
    const parts = targetMonth.split("-");
    const year = parseInt(parts[0]);
    const monthNum = parseInt(parts[1]);
    const numDays = new Date(year, monthNum, 0).getDate();
    
    const normalGroups = {}; // hours -> array of days (excluding Fridays and Holidays)
    const holidayGroups = {}; // hours -> array of days (Holidays only)
    
    let hasNormal = false;
    let hasHoliday = false;
    
    for (let day = 1; day <= numDays; day++) {
        const dayStr = String(day).padStart(2, '0');
        const dayDate = `${targetMonth}-${dayStr}`;
        const hours = employee.overtimeHours[dayDate] || 0;
        
        if (hours > 0) {
            const isFriday = new Date(year, monthNum - 1, day).getDay() === 5;
            const status = employee.dayStatuses ? (employee.dayStatuses[dayDate] || "normal") : "normal";
            const isHoliday = status === "holiday";
            
            // Absences and leaves ignore overtime hours in calculations and Excel text
            if (status === "absence" || status === "leave") {
                continue;
            }
            
            // Fridays are completely ignored in the Excel text
            if (isFriday && !isHoliday) {
                continue;
            }
            
            if (isHoliday) {
                if (!holidayGroups[hours]) holidayGroups[hours] = [];
                holidayGroups[hours].push(day);
                hasHoliday = true;
            } else {
                if (!normalGroups[hours]) normalGroups[hours] = [];
                normalGroups[hours].push(day);
                hasNormal = true;
            }
        }
    }
    
    let normalText = "";
    if (hasNormal) {
        const normalParts = Object.entries(normalGroups)
            .sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([hours, days]) => `${formatDaysList(days)} (${hours}س)`);
        normalText = normalParts.join(" | ");
    }
    
    let holidayText = "";
    if (hasHoliday) {
        const holidayParts = Object.entries(holidayGroups)
            .sort((a, b) => Number(a[0]) - Number(b[0]))
            .map(([hours, days]) => `${formatDaysList(days)} (${hours}س)`);
        holidayText = "أعياد: " + holidayParts.join(" | ");
    }
    
    if (!hasNormal && !hasHoliday) return "لا يوجد إضافي";
    
    const resultParts = [];
    if (normalText) resultParts.push(normalText);
    if (holidayText) resultParts.push(holidayText);
    
    return resultParts.join(" - ");
}

// Reset employee form fields
function resetEmployeeForm() {
    document.getElementById("employeeId").value = "";
    document.getElementById("employeeName").value = "";
    
    document.getElementById("employeeFormTitle").textContent = "إضافة موظف جديد";
    document.getElementById("btnEmployeeSubmit").textContent = "حفظ بيانات الموظف";
    document.getElementById("btnEmployeeSubmit").style.background = "";
    document.getElementById("btnCancelEmployeeEdit").style.display = "none";
}

// Edit employee details
window.editEmployee = function(id) {
    const emp = state.employees.find(e => e.id === id);
    if (!emp) return;
    
    document.getElementById("employeeId").value = emp.id;
    document.getElementById("employeeName").value = emp.name;
    
    document.getElementById("employeeFormTitle").textContent = "تعديل بيانات الموظف";
    document.getElementById("btnEmployeeSubmit").textContent = "حفظ التعديلات";
    document.getElementById("btnEmployeeSubmit").style.background = "linear-gradient(135deg, #f59e0b, #d97706)";
    document.getElementById("btnCancelEmployeeEdit").style.display = "block";
    
    document.getElementById("employeeName").focus();
};

// Delete employee
window.deleteEmployee = function(id) {
    const emp = state.employees.find(e => e.id === id);
    if (!emp) return;
    
    if (confirm(`هل أنت متأكد من حذف الموظف (${emp.name}) نهائياً؟ سيتم مسح كافة سجلات الإضافي الخاصة به!`)) {
        state.employees = state.employees.filter(e => e.id !== id);
        if (state.activeEmployeeId === id) {
            state.activeEmployeeId = null;
        }
        logActivity("حذف موظف", `تم حذف الموظف (${emp.name}) وسجل ساعاته.`);
        saveState();
        showToast(`تم حذف الموظف (${emp.name}) بنجاح.`, "info");
        renderOvertime();
    }
};

// Select active employee
window.selectEmployee = function(id) {
    state.activeEmployeeId = id;
    const emp = state.employees.find(e => e.id === id);
    syncSalaryInputsFromEmployee(emp);
    renderOvertime();
};

// Render Overtime & Salary management tab
function renderOvertime() {
    const container = document.getElementById("tab-overtime");
    if (!container || container.style.display === "none") return;

    populateOvertimeMonthSelect();
    const targetMonth = state.selectedOvertimeMonth || state.activeMonth;
    
    const tableBody = document.getElementById("employeesTableBody");
    if (!tableBody) return;
    
    if (state.employees.length === 0) {
        tableBody.innerHTML = `
            <tr>
                <td colspan="2" class="text-center text-muted py-15">لا يوجد موظفون مسجلون بعد.</td>
            </tr>
        `;
        document.getElementById("overtimeCalendarCard").style.display = "none";
        document.getElementById("salaryBreakdownCard").style.display = "none";
        document.getElementById("overtimeNoEmployeePlaceholder").style.display = "flex";
        return;
    }
    
    if (!state.activeEmployeeId && state.employees.length > 0) {
        state.activeEmployeeId = state.employees[0].id;
    }
    
    let tableHtml = "";
    state.employees.forEach(emp => {
        const isSelected = emp.id === state.activeEmployeeId;
        const rowStyle = isSelected ? "style='background: rgba(16, 185, 129, 0.08); border-right: 3px solid var(--primary);'" : "";
        
        tableHtml += `
            <tr ${rowStyle} onclick="selectEmployee('${emp.id}')" style="cursor: pointer;">
                <td class="font-bold">${escapeHtml(emp.name)}</td>
                <td>
                    <button class="btn-action-delete" onclick="event.stopPropagation(); editEmployee('${emp.id}')" style="color: var(--primary); margin-left: 8px;" title="تعديل">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px; height:14px;">
                            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                        </svg>
                    </button>
                    <button class="btn-action-delete" onclick="event.stopPropagation(); deleteEmployee('${emp.id}')" title="حذف">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px; height:14px;">
                            <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                        </svg>
                    </button>
                </td>
            </tr>
        `;
    });
    tableBody.innerHTML = tableHtml;
    
    const activeEmp = state.employees.find(e => e.id === state.activeEmployeeId);
    if (activeEmp) {
        document.getElementById("overtimeCalendarCard").style.display = "block";
        document.getElementById("salaryBreakdownCard").style.display = "block";
        document.getElementById("overtimeNoEmployeePlaceholder").style.display = "none";
        
        document.getElementById("activeEmployeeNameHeader").textContent = activeEmp.name;
        const salaryTitleEl = document.getElementById("salaryBreakdownTitle");
        if (salaryTitleEl) {
            salaryTitleEl.textContent = `تفاصيل الراتب المتوقع لشهر (${formatMonthArabic(targetMonth)})`;
        }

        syncSalaryInputsFromEmployee(activeEmp);
        
        const calc = calculateEmployeeSalary(activeEmp, targetMonth);
        updateSalaryUI(calc);
        
        const excelStr = generateExcelOvertimeString(activeEmp, targetMonth);
        document.getElementById("excelOvertimeString").value = excelStr;
        
        const parts = targetMonth.split("-");
        const year = parseInt(parts[0]);
        const monthNum = parseInt(parts[1]);
        const numDays = new Date(year, monthNum, 0).getDate();
        
        const daysArabic = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
        
        const calendarGrid = document.getElementById("overtimeCalendarGrid");
        let calendarHtml = "";
        
        for (let day = 1; day <= numDays; day++) {
            const dayStr = String(day).padStart(2, '0');
            const dayDate = `${targetMonth}-${dayStr}`;
            
            const dateObj = new Date(year, monthNum - 1, day);
            const weekdayName = daysArabic[dateObj.getDay()];
            const isFriday = dateObj.getDay() === 5;
            
            const statusVal = activeEmp.dayStatuses ? (activeEmp.dayStatuses[dayDate] || "normal") : "normal";
            
            let cardClass = isFriday ? "overtime-day-card is-friday" : "overtime-day-card";
            let cardStyle = "";
            if (statusVal === "absence") {
                cardStyle = "border: 1.5px solid #ef4444 !important; background: rgba(239, 68, 68, 0.08) !important;";
            } else if (statusVal === "leave") {
                cardStyle = "border: 1.5px solid #3b82f6 !important; background: rgba(59, 130, 246, 0.08) !important;";
            } else if (statusVal === "holiday") {
                cardStyle = "border: 1.5px solid #fbbf24 !important; background: rgba(251, 191, 36, 0.12) !important;";
            }
            
            const hoursVal = activeEmp.overtimeHours ? (activeEmp.overtimeHours[dayDate] || 0) : 0;
            
            calendarHtml += `
                <div class="${cardClass}" style="${cardStyle}">
                    <div class="day-header">
                        <span class="day-num">${day}</span>
                        <span class="day-name">${isFriday ? "الجمعة" : weekdayName}</span>
                    </div>
                    <div class="day-input-group">
                        <span>إضافي:</span>
                        <input type="number" class="day-hours-input" data-date="${dayDate}" min="0" max="24" step="0.5" value="${hoursVal}">
                        <span>ساعة</span>
                    </div>
                    <div class="day-status-group" style="margin-top: 5px; width: 100%;">
                        <select class="day-status-select" data-date="${dayDate}" style="width: 100%; padding: 4px; font-size: 11px; background: rgba(0,0,0,0.2); border: 1px solid var(--border-glass); border-radius: var(--radius-sm); color: var(--text-primary);">
                            <option value="normal" ${statusVal === "normal" ? "selected" : ""}>عمل</option>
                            <option value="absence" ${statusVal === "absence" ? "selected" : ""}>غياب</option>
                            <option value="leave" ${statusVal === "leave" ? "selected" : ""}>إجازة</option>
                            <option value="holiday" ${statusVal === "holiday" ? "selected" : ""}>عيد</option>
                        </select>
                    </div>
                </div>
            `;
        }
        calendarGrid.innerHTML = calendarHtml;
        
        calendarGrid.querySelectorAll(".day-hours-input").forEach(input => {
            input.addEventListener("change", (e) => {
                const dayDate = e.target.getAttribute("data-date");
                let hours = Number(e.target.value);
                if (isNaN(hours) || hours < 0) hours = 0;
                if (hours > 24) hours = 24;
                e.target.value = hours;
                
                if (!activeEmp.overtimeHours) activeEmp.overtimeHours = {};
                activeEmp.overtimeHours[dayDate] = hours;
                
                saveState();
                
                const freshCalc = calculateEmployeeSalary(activeEmp, targetMonth);
                updateSalaryUI(freshCalc);
                
                const freshExcelStr = generateExcelOvertimeString(activeEmp, targetMonth);
                document.getElementById("excelOvertimeString").value = freshExcelStr;
            });
        });

        calendarGrid.querySelectorAll(".day-status-select").forEach(select => {
            select.addEventListener("change", (e) => {
                const dayDate = e.target.getAttribute("data-date");
                const val = e.target.value;
                
                if (!activeEmp.dayStatuses) activeEmp.dayStatuses = {};
                activeEmp.dayStatuses[dayDate] = val;
                
                saveState();
                renderOvertime();
            });
        });
    }
}

// -------------------------------------------------------------
// FINANCIAL REPORTS MODULE
// -------------------------------------------------------------

// Populate month selector dropdown in reports tab
function populateReportsMonthSelect() {
    const select = document.getElementById("reportsMonthSelect");
    if (!select) return;
    
    const currentSelected = state.selectedReportMonth || state.activeMonth;
    
    const monthIds = new Set();
    monthIds.add(state.activeMonth);
    if (state.closedMonths) {
        state.closedMonths.forEach(m => {
            if (m.monthId) monthIds.add(m.monthId);
        });
    }
    if (state.closedCustodyMonths) {
        state.closedCustodyMonths.forEach(m => {
            if (m.monthId) monthIds.add(m.monthId);
        });
    }
    state.reconciliations.forEach(r => {
        if (r.monthId) monthIds.add(r.monthId);
    });
    state.deposits.forEach(d => {
        if (d.monthId) monthIds.add(d.monthId);
    });
    state.custodyReceived.forEach(c => {
        if (c.date) monthIds.add(c.date.substring(0, 7));
    });
    state.expenses.forEach(e => {
        if (e.date) monthIds.add(e.date.substring(0, 7));
    });
    
    const sortedMonths = Array.from(monthIds).sort((a, b) => b.localeCompare(a));
    
    let html = "";
    sortedMonths.forEach(mId => {
        const label = formatMonthArabic(mId);
        html += `<option value="${mId}" ${mId === currentSelected ? "selected" : ""}>${label}</option>`;
    });
    
    select.innerHTML = html;
}

// Render Reports Tab Content
function renderReports() {
    const container = document.getElementById("tab-reports");
    if (!container || container.style.display === "none") return;

    populateReportsMonthSelect();

    const selectedMonth = state.selectedReportMonth || state.activeMonth;

    const reportsTableTitle = document.getElementById("reportsTableTitle");
    if (reportsTableTitle) {
        reportsTableTitle.textContent = `الملخص والتقرير المالي الشامل لشهر (${formatMonthArabic(selectedMonth)})`;
    }

    const cashLedger = getCashLedger();
    const cashData = cashLedger[selectedMonth] || { startingDrawer: 0, startingSystem: 0, drawerCash: 0, systemCash: 0, deposits: 0, remainingDrawer: 0, remainingSystem: 0, effectiveRecons: [] };
    const custodyLedger = getCustodyLedger();
    const custData = custodyLedger[selectedMonth] || { starting: 0, received: 0, spent: 0, tax: 0, remaining: 0 };

    const recons = cashData.effectiveRecons || state.reconciliations.filter(r => r.monthId === selectedMonth);
    const sumSystem = cashData.systemCash;
    const sumActual = cashData.drawerCash;
    const sumDiff = recons.reduce((sum, r) => sum + Number(r.difference), 0);
    const cumulativeDiff = cashData.remainingDrawer - cashData.remainingSystem;
    const sumDeposits = cashData.deposits;
    const sumExpenses = custData.spent;
    
    const symbol = escapeHtml(state.settings.currencySymbol || "ج.م");
    const metricsGrid = document.getElementById("reportsMetricsGrid");
    if (!metricsGrid) return;
    
    let diffClass = sumDiff === 0 ? "card-primary" : sumDiff > 0 ? "card-success" : "card-warning";
    let diffStatus = sumDiff === 0 ? "متطابق ومتزن" : sumDiff > 0 ? `زيادة (+${formatNumber(sumDiff)})` : `عجز (${formatNumber(sumDiff)})`;
    
    metricsGrid.innerHTML = `
        <div class="metric-card card-system">
            <div class="card-glow"></div>
            <div class="card-info">
                <span class="card-label">إجمالي مبيعات السيستم</span>
                <h2 class="card-value font-number">${formatNumber(sumSystem)} <span class="currency">${symbol}</span></h2>
                <p class="card-subtext">ختامي السيستم: ${formatNumber(cashData.remainingSystem)} ${symbol}</p>
            </div>
        </div>
        <div class="metric-card card-primary">
            <div class="card-glow"></div>
            <div class="card-info">
                <span class="card-label">إجمالي الكاش المحصل</span>
                <h2 class="card-value font-number">${formatNumber(sumActual)} <span class="currency">${symbol}</span></h2>
                <p class="card-subtext">ختامي الدرج المتبقي: ${formatNumber(cashData.remainingDrawer)} ${symbol}</p>
            </div>
        </div>
        <div class="metric-card ${diffClass}">
            <div class="card-glow"></div>
            <div class="card-info">
                <span class="card-label">صافي فروقات الكاش</span>
                <h2 class="card-value font-number">${formatNumber(sumDiff)} <span class="currency">${symbol}</span></h2>
                <p class="card-subtext">الشهر: ${diffStatus} | تراكمي: ${formatNumber(cumulativeDiff)}</p>
            </div>
        </div>
        <div class="metric-card card-success">
            <div class="card-glow"></div>
            <div class="card-info">
                <span class="card-label">إجمالي الإيداعات البنكية</span>
                <h2 class="card-value font-number">${formatNumber(sumDeposits)} <span class="currency">${symbol}</span></h2>
                <p class="card-subtext">مجموع المبالغ المودعة رسمياً بالبنك</p>
            </div>
        </div>
        <div class="metric-card card-info-box">
            <div class="card-glow"></div>
            <div class="card-info">
                <span class="card-label">مصروفات العهدة النثرية</span>
                <h2 class="card-value font-number">${formatNumber(sumExpenses)} <span class="currency">${symbol}</span></h2>
                <p class="card-subtext">متبقي العهدة: ${formatNumber(custData.remaining)} ${symbol}</p>
            </div>
        </div>
    `;
    
    const tableBody = document.getElementById("reportsTableBody");
    if (!tableBody) return;
    
    tableBody.innerHTML = `
        <tr>
            <td class="font-bold">الرصيد الافتتاحي المرحّل (أول الشهر)</td>
            <td class="font-number font-bold text-primary">درج: ${formatNumber(cashData.startingDrawer)} ${symbol} | سيستم: ${formatNumber(cashData.startingSystem)} ${symbol}</td>
            <td class="text-muted">الرصيد الافتتاحي المرحّل من إغلاق الشهر السابق للدرج والسيستم.</td>
        </tr>
        <tr>
            <td class="font-bold">المبيعات المقدرة (كاش السيستم للشهر)</td>
            <td class="font-number font-bold text-info">${formatNumber(sumSystem)} ${symbol}</td>
            <td class="text-muted">مجموع المبيعات المدخلة في تسويات كاش الصيدلية خلال هذا الشهر.</td>
        </tr>
        <tr>
            <td class="font-bold">الكاش الفعلي المحصل (الزيادة بالدرج للشهر)</td>
            <td class="font-number font-bold text-success">${formatNumber(sumActual)} ${symbol}</td>
            <td class="text-muted">الكاش الفعلي الذي تم تحصيله وإضافته للدرج قبل خصم الإيداعات.</td>
        </tr>
        <tr>
            <td class="font-bold">صافي فروقات تسويات الشهر</td>
            <td class="font-number font-bold ${sumDiff < 0 ? 'text-danger' : 'text-primary'}">${formatNumber(sumDiff)} ${symbol}</td>
            <td class="text-muted">صافي العجز أو الزيادة لتسويات الشهر (الفرق التراكمي شاملاً المرحّل: ${formatNumber(cumulativeDiff)} ${symbol}).</td>
        </tr>
        <tr>
            <td class="font-bold">الإيداعات البنكية المكتملة</td>
            <td class="font-number font-bold text-success">${formatNumber(sumDeposits)} ${symbol}</td>
            <td class="text-muted">إجمالي المبالغ النقدية المودعة بالحسابات البنكية خلال الشهر.</td>
        </tr>
        ${Number(cashData.drawerExpenses || 0) > 0 ? `
        <tr>
            <td class="font-bold">مصروفات العهدة المسددة من الدرج</td>
            <td class="font-number font-bold text-warning">${formatNumber(cashData.drawerExpenses)} ${symbol}</td>
            <td class="text-muted">إجمالي الفواتير النثرية المسددة مباشرة من كاش الدرج خلال الشهر.</td>
        </tr>` : ''}
        <tr>
            <td class="font-bold">الرصيد الختامي المتبقي (آخر الشهر)</td>
            <td class="font-number font-bold ${cashData.remainingDrawer < 0 ? 'text-danger' : 'text-success'}">درج: ${formatNumber(cashData.remainingDrawer)} ${symbol} | سيستم: ${formatNumber(cashData.remainingSystem)} ${symbol}</td>
            <td class="text-muted">الرصيد الفعلي المتبقي في نهاية الفترة بعد إضافة المحصل وخصم الإيداعات.</td>
        </tr>
        <tr>
            <td class="font-bold">ملخص العهدة النثرية والضرائب</td>
            <td class="font-number font-bold text-warning">مصروف: ${formatNumber(sumExpenses)} ${symbol} | متبقي: ${formatNumber(custData.remaining)} ${symbol}</td>
            <td class="text-muted">افتتاحي ومستلم: ${formatNumber(custData.starting + custData.received)} ${symbol} — إجمالي ضريبة المشتريات: ${formatNumber(custData.tax)} ${symbol}.</td>
        </tr>
    `;
}

// -------------------------------------------------------------
// PDF PRINT MODULES (ADDITIONS)
// -------------------------------------------------------------

// Print all Daily Reconciliations as PDF
function generateReconciliationsPDF() {
    showToast("جاري إعداد كشف التسويات وتصدير الـ PDF...", "info");
    
    const template = document.getElementById("pdfReconTemplate");
    if (!template) return;
    
    const pharmacyName = state.settings.pharmacyName || "صيدلية الوفاء النموذجية";
    const pharmacyLogo = state.settings.pharmacyLogo;
    
    document.getElementById("pdfReconPharmacyName").textContent = pharmacyName;
    
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    document.getElementById("pdfReconPrintDate").textContent = `date : ${dd}/${mm}/${yyyy}`;
    
    const targetMonth = state.selectedReconMonth || state.activeMonth;
    document.getElementById("pdfReconTitle").textContent = `سجل تسوية كاش شهر ${formatMonthArabic(targetMonth)}`;
    
    const pdfLogoContainer = document.getElementById("pdfReconLogoContainer");
    pdfLogoContainer.innerHTML = pharmacyLogo 
        ? `<img src="${pharmacyLogo}" alt="لوجو" style="width: 100%; height: 100%; object-fit: cover;">`
        : `<svg style="width: 32px; height: 32px; color: #10b981;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
            <g transform="translate(8.2 10.2) rotate(-38)">
                <rect x="-3" y="-6.2" width="6" height="12.4" rx="3"/>
                <line x1="-3" y1="0" x2="3" y2="0"/>
            </g>
            <line x1="13" y1="19" x2="13" y2="14"/>
            <line x1="16.8" y1="19" x2="16.8" y2="10.5"/>
            <line x1="20.6" y1="19" x2="20.6" y2="6.5"/>
           </svg>`;
          
    const recons = state.reconciliations.filter(r => r.monthId === targetMonth);
    const sumSystem = recons.reduce((sum, r) => sum + Number(r.systemCash), 0);
    const sumActual = recons.reduce((sum, r) => sum + Number(r.drawerCash), 0);
    const sumDiff = recons.reduce((sum, r) => sum + Number(r.difference), 0);
    
    const symbol = escapeHtml(state.settings.currencySymbol || "ج.م");
    document.getElementById("pdfReconTotalSystem").textContent = `${formatNumber(sumSystem)} ${state.settings.currencySymbol || "ج.م"}`;
    document.getElementById("pdfReconTotalDrawer").textContent = `${formatNumber(sumActual)} ${state.settings.currencySymbol || "ج.م"}`;
    document.getElementById("pdfReconTotalDifference").textContent = `${formatNumber(sumDiff)} ${state.settings.currencySymbol || "ج.م"}`;
    
    const body = document.getElementById("pdfReconBody");
    if (recons.length === 0) {
        body.innerHTML = `
            <tr>
                <td colspan="7" style="padding: 15px; text-align: center; color: #64748b; border: 1px solid #e2e8f0;">لا توجد أي تسويات مسجلة لهذا الشهر.</td>
            </tr>
        `;
    } else {
        let rows = "";
        const sorted = [...recons].sort((a, b) => {
            if (a.date !== b.date) return (a.date || "").localeCompare(b.date || "");
            return getRecordOrderTime(a, "recon-") - getRecordOrderTime(b, "recon-");
        });
        sorted.forEach(r => {
            rows += `
                <tr style="border-bottom: 1.5px solid #000000 !important;">
                    <td style="padding: 8px; border: 1px solid #000000 !important;">${escapeHtml(r.date)} ${escapeHtml(r.time || '')}</td>
                    <td style="padding: 8px; text-align: left; border: 1px solid #000000 !important;">${formatNumber(r.systemCash)} ${symbol}</td>
                    <td style="padding: 8px; text-align: left; border: 1px solid #000000 !important;">${formatNumber(r.drawerCash)} ${symbol}</td>
                    <td style="padding: 8px; text-align: left; border: 1px solid #000000 !important; font-weight: bold; color: ${r.difference < 0 ? '#dc2626' : '#000000'};">${formatNumber(r.difference)} ${symbol}</td>
                    <td style="padding: 8px; border: 1px solid #000000 !important; text-align: center;">${escapeHtml(r.status)}</td>
                    <td style="padding: 8px; border: 1px solid #000000 !important;">${escapeHtml(r.performedBy || '-')}</td>
                    <td style="padding: 8px; border: 1px solid #000000 !important; max-width: 150px; white-space: normal; word-break: break-word;">${escapeHtml(r.notes || '-')}</td>
                </tr>
            `;
        });
        body.innerHTML = rows;
    }
    
    template.style.display = "block";
    
    const cleanName = pharmacyName.replace(/\s+/g, '_');
    const opt = {
        margin:       [10, 10, 10, 10],
        filename:     `سجل_تسويات_كاش_صيدلية_${cleanName}_${targetMonth}.pdf`,
        image:        { type: 'jpeg', quality: 0.98 },
        html2canvas:  { scale: 2, useCORS: true, letterRendering: true },
        jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };
    
    html2pdf().from(template).set(opt).save()
        .then(() => {
            template.style.display = "none";
            showToast("تم تصدير وتنزيل كشف تسويات الكاش بنجاح!", "success");
        })
        .catch(err => {
            template.style.display = "none";
            console.error("PDF generation error: ", err);
            showToast("حدث خطأ غير متوقع أثناء إعداد وتصدير كشف الـ PDF.", "danger");
        });
}

// Print Monthly Financial Report as PDF
function generateMonthlyReportPDF() {
    showToast("جاري إعداد التقرير المالي وتصدير الـ PDF...", "info");
    
    const template = document.getElementById("pdfMonthlyReportTemplate");
    if (!template) return;
    
    const pharmacyName = state.settings.pharmacyName || "صيدلية الوفاء النموذجية";
    const pharmacyLogo = state.settings.pharmacyLogo;
    
    document.getElementById("pdfReportPharmacyName").textContent = pharmacyName;
    
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    document.getElementById("pdfReportPrintDate").textContent = `date : ${dd}/${mm}/${yyyy}`;
    
    const targetMonth = state.selectedReportMonth || state.activeMonth;
    document.getElementById("pdfReportMonthlyTitle").textContent = `كشف الموقف المالي لشهر ${formatMonthArabic(targetMonth)}`;
    
    const pdfLogoContainer = document.getElementById("pdfReportLogoContainer");
    pdfLogoContainer.innerHTML = pharmacyLogo 
        ? `<img src="${pharmacyLogo}" alt="لوجو" style="width: 100%; height: 100%; object-fit: cover;">`
        : `<svg style="width: 32px; height: 32px; color: #10b981;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
            <g transform="translate(8.2 10.2) rotate(-38)">
                <rect x="-3" y="-6.2" width="6" height="12.4" rx="3"/>
                <line x1="-3" y1="0" x2="3" y2="0"/>
            </g>
            <line x1="13" y1="19" x2="13" y2="14"/>
            <line x1="16.8" y1="19" x2="16.8" y2="10.5"/>
            <line x1="20.6" y1="19" x2="20.6" y2="6.5"/>
           </svg>`;
          
    const cashLedger = getCashLedger();
    const cashData = cashLedger[targetMonth] || { startingDrawer: 0, startingSystem: 0, drawerCash: 0, systemCash: 0, deposits: 0, remainingDrawer: 0, remainingSystem: 0, effectiveRecons: [] };
    const custodyLedger = getCustodyLedger();
    const custData = custodyLedger[targetMonth] || { starting: 0, received: 0, spent: 0, tax: 0, remaining: 0 };

    const recons = cashData.effectiveRecons || state.reconciliations.filter(r => r.monthId === targetMonth);
    const sumSystem = cashData.systemCash;
    const sumActual = cashData.drawerCash;
    const sumDiff = recons.reduce((sum, r) => sum + Number(r.difference), 0);
    const cumulativeDiff = cashData.remainingDrawer - cashData.remainingSystem;
    const sumDeposits = cashData.deposits;
    const sumExpenses = custData.spent;
    
    const rawSymbol = state.settings.currencySymbol || "ج.م";
    const symbol = escapeHtml(rawSymbol);
    
    document.getElementById("pdfReportSales").textContent = `${formatNumber(sumSystem)} ${rawSymbol}`;
    document.getElementById("pdfReportDrawer").textContent = `${formatNumber(sumActual)} ${rawSymbol}`;
    document.getElementById("pdfReportDiscrepancies").textContent = `${formatNumber(sumDiff)} ${rawSymbol}`;
    document.getElementById("pdfReportDeposits").textContent = `${formatNumber(sumDeposits)} ${rawSymbol}`;
    document.getElementById("pdfReportExpenses").textContent = `${formatNumber(sumExpenses)} ${rawSymbol}`;
    
    const body = document.getElementById("pdfReportDetailedBody");
    body.innerHTML = `
        <tr style="border-bottom: 1.5px solid #000000 !important;">
            <td style="padding: 10px; font-weight: bold; border: 1px solid #000000 !important;">الرصيد الافتتاحي المرحّل (أول الشهر)</td>
            <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important; font-weight: bold;">درج: ${formatNumber(cashData.startingDrawer)} | سيستم: ${formatNumber(cashData.startingSystem)} ${symbol}</td>
            <td style="padding: 10px; border: 1px solid #000000 !important;">الرصيد المرحّل من إغلاق الشهر المالي السابق.</td>
        </tr>
        <tr style="border-bottom: 1.5px solid #000000 !important;">
            <td style="padding: 10px; font-weight: bold; border: 1px solid #000000 !important;">المبيعات المقدرة (كاش السيستم)</td>
            <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important; font-weight: bold;">${formatNumber(sumSystem)} ${symbol}</td>
            <td style="padding: 10px; border: 1px solid #000000 !important;">مجموع المبيعات المدخلة في تسويات كاش الصيدلية لهذا الشهر.</td>
        </tr>
        <tr style="border-bottom: 1.5px solid #000000 !important;">
            <td style="padding: 10px; font-weight: bold; border: 1px solid #000000 !important;">الكاش الفعلي المحصل (الزيادة بالدرج)</td>
            <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important; font-weight: bold;">${formatNumber(sumActual)} ${symbol}</td>
            <td style="padding: 10px; border: 1px solid #000000 !important;">الكاش الفعلي الذي تم تحصيله وإضافته للدرج قبل خصم الإيداعات.</td>
        </tr>
        <tr style="border-bottom: 1.5px solid #000000 !important;">
            <td style="padding: 10px; font-weight: bold; border: 1px solid #000000 !important;">صافي فروقات تسويات الشهر</td>
            <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important; font-weight: bold; color: ${sumDiff < 0 ? '#dc2626' : '#000000'};">${formatNumber(sumDiff)} ${symbol}</td>
            <td style="padding: 10px; border: 1px solid #000000 !important;">صافي العجز/الزيادة للشهر (التراكمي شاملاً المرحّل: ${formatNumber(cumulativeDiff)} ${symbol}).</td>
        </tr>
        <tr style="border-bottom: 1.5px solid #000000 !important;">
            <td style="padding: 10px; font-weight: bold; border: 1px solid #000000 !important;">الإيداعات البنكية المكتملة</td>
            <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important; font-weight: bold;">${formatNumber(sumDeposits)} ${symbol}</td>
            <td style="padding: 10px; border: 1px solid #000000 !important;">إجمالي المبالغ النقدية المودعة بالحسابات البنكية بطلب إيداع رسمي.</td>
        </tr>
        ${Number(cashData.drawerExpenses || 0) > 0 ? `
        <tr style="border-bottom: 1.5px solid #000000 !important;">
            <td style="padding: 10px; font-weight: bold; border: 1px solid #000000 !important;">مصروفات العهدة المسددة من الدرج</td>
            <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important; font-weight: bold;">${formatNumber(cashData.drawerExpenses)} ${symbol}</td>
            <td style="padding: 10px; border: 1px solid #000000 !important;">مجموع المصروفات النثرية التي سُددت مباشرة من الكاش المتاح بالدرج.</td>
        </tr>` : ''}
        <tr style="border-bottom: 1.5px solid #000000 !important;">
            <td style="padding: 10px; font-weight: bold; border: 1px solid #000000 !important;">الرصيد الختامي المتبقي (آخر الشهر)</td>
            <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important; font-weight: bold;">درج: ${formatNumber(cashData.remainingDrawer)} | سيستم: ${formatNumber(cashData.remainingSystem)} ${symbol}</td>
            <td style="padding: 10px; border: 1px solid #000000 !important;">الرصيد الفعلي المتبقي في نهاية الشهر للدرج والسيستم.</td>
        </tr>
        <tr style="border-bottom: 1.5px solid #000000 !important;">
            <td style="padding: 10px; font-weight: bold; border: 1px solid #000000 !important;">حركة العهدة النثرية والضرائب</td>
            <td style="padding: 10px; text-align: left; border: 1px solid #000000 !important; font-weight: bold;">مصروف: ${formatNumber(sumExpenses)} | متبقي: ${formatNumber(custData.remaining)} ${symbol}</td>
            <td style="padding: 10px; border: 1px solid #000000 !important;">متاح العهدة: ${formatNumber(custData.starting + custData.received)} ${symbol} — الضريبة المدفوعة: ${formatNumber(custData.tax)} ${symbol}.</td>
        </tr>
    `;
    
    template.style.display = "block";
    
    const cleanName = pharmacyName.replace(/\s+/g, '_');
    const opt = {
        margin:       [10, 10, 10, 10],
        filename:     `التقرير_المالي_الشهري_صيدلية_${cleanName}_${targetMonth}.pdf`,
        image:        { type: 'jpeg', quality: 0.98 },
        html2canvas:  { scale: 2, useCORS: true, letterRendering: true },
        jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };
    
    html2pdf().from(template).set(opt).save()
        .then(() => {
            template.style.display = "none";
            showToast("تم تصدير وتنزيل التقرير المالي كـ PDF بنجاح!", "success");
        })
        .catch(err => {
            template.style.display = "none";
            console.error("PDF generation error: ", err);
            showToast("حدث خطأ غير متوقع أثناء إعداد وتصدير كشف الـ PDF.", "danger");
        });
}
